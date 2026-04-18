import * as vscode from 'vscode';
import { ProviderRegistry } from '../providers/ProviderRegistry';
import { ToolRegistry, ToolResult } from '../tools/ToolRegistry';
import { MemoryStore } from '../memory/MemoryStore';
import { ContextManager } from '../context/ContextManager';
import { ToolParser } from './ToolParser';
import { buildSystemPrompt } from './SystemPrompt';
import { AgentMode, ChatMessage } from '../types';
import { AgentDefinition } from '../agents/AgentDefinition';

export { AgentMode };

export interface AgentEvent {
  type: 'thinking' | 'text' | 'tool_call' | 'tool_result' | 'error' | 'done' | 'streaming';
  content: string;
  toolName?: string;
  toolArgs?: Record<string, any>;
  toolResult?: ToolResult;
}

export type AgentEventCallback = (event: AgentEvent) => void;

export class AgentLoop {
  private conversationHistory: ChatMessage[] = [];
  private abortController?: AbortController;

  constructor(
    private providerRegistry: ProviderRegistry,
    private toolRegistry: ToolRegistry,
    private memoryStore: MemoryStore,
    private contextManager: ContextManager,
  ) {}

  async run(
    userMessage: string,
    mode: AgentMode,
    onEvent: AgentEventCallback,
    agentDef?: AgentDefinition,
  ): Promise<void> {
    const config = vscode.workspace.getConfiguration('dpl-assistant');
    const maxIterations = agentDef?.maxIterations || config.get<number>('maxIterations', 15);
    const streaming = config.get<boolean>('streamingEnabled', true);

    const provider = this.providerRegistry.getActive();
    const selectedModel = this.providerRegistry.selectedModel;

    // Build system prompt (with optional agent override)
    const systemPrompt = buildSystemPrompt(
      this.toolRegistry,
      mode,
      agentDef?.systemPrompt || undefined,
    );
    const memoryBlock = this.memoryStore.buildMemoryBlock();
    const contextBlock = this.contextManager.buildContextBlock();

    // Initialize conversation if empty
    if (this.conversationHistory.length === 0) {
      this.conversationHistory.push({
        role: 'system',
        content: [systemPrompt, memoryBlock, contextBlock].filter(Boolean).join('\n\n'),
      });
    }

    // Add user message
    this.conversationHistory.push({ role: 'user', content: userMessage });

    this.abortController = new AbortController();

    let iteration = 0;

    while (iteration < maxIterations) {
      iteration++;

      try {
        let fullResponse: string;

        const request = {
          messages: this.conversationHistory,
          model: selectedModel || undefined,
          signal: this.abortController.signal,
        };

        if (streaming) {
          fullResponse = '';
          await provider.chatStream(
            request,
            (chunk, done) => {
              if (!done) {
                fullResponse += chunk;
                onEvent({ type: 'streaming', content: chunk });
              }
            },
          );
        } else {
          const response = await provider.chat(request);
          fullResponse = response.content;
        }

        // Parse thinking blocks
        const { thinking, rest } = ToolParser.extractThinking(fullResponse);
        if (thinking) {
          onEvent({ type: 'thinking', content: thinking });
        }

        // Parse tool calls from the response
        const { toolCalls, textContent } = ToolParser.parse(rest);

        // Emit any text content
        if (textContent && !streaming) {
          onEvent({ type: 'text', content: textContent });
        }

        // If no tool calls, we're done
        if (toolCalls.length === 0) {
          this.conversationHistory.push({ role: 'assistant', content: fullResponse });
          onEvent({ type: 'done', content: textContent || fullResponse });
          return;
        }

        // Add assistant response (with tool calls) to history
        this.conversationHistory.push({ role: 'assistant', content: fullResponse });

        // Filter tools by agent whitelist if applicable
        const allowedTools = agentDef?.tools;

        // Execute tool calls
        const toolResultParts: string[] = [];

        // Notify UI about each tool call
        for (const call of toolCalls) {
          if (allowedTools && !allowedTools.includes(call.tool)) {
            onEvent({
              type: 'tool_result',
              content: `Error: Tool "${call.tool}" is not available in this agent.`,
              toolName: call.tool,
            });
            toolResultParts.push(
              `<tool_result>\n<tool>${call.tool}</tool>\n<status>error</status>\n<output>Tool not available in this agent configuration.</output>\n</tool_result>`,
            );
            continue;
          }

          onEvent({
            type: 'tool_call',
            content: `Calling ${call.tool}...`,
            toolName: call.tool,
            toolArgs: call.args,
          });
        }

        // Execute tools (parallel reads, sequential writes)
        const validCalls = allowedTools
          ? toolCalls.filter(c => allowedTools.includes(c.tool))
          : toolCalls;

        const results = await this.toolRegistry.executeParallel(validCalls);

        // Process results
        for (let i = 0; i < results.length; i++) {
          const result = results[i];
          onEvent({
            type: 'tool_result',
            content: result.success ? result.output : `Error: ${result.error}`,
            toolName: validCalls[i].tool,
            toolResult: result,
          });

          toolResultParts.push(
            `<tool_result>\n<tool>${validCalls[i].tool}</tool>\n<status>${result.success ? 'success' : 'error'}</status>\n<output>\n${result.success ? result.output : result.error}\n</output>\n</tool_result>`,
          );
        }

        // Add tool results as a user message
        this.conversationHistory.push({
          role: 'user',
          content: `Tool execution results:\n\n${toolResultParts.join('\n\n')}`,
        });

      } catch (err: any) {
        if (err.name === 'AbortError') {
          onEvent({ type: 'error', content: 'Request cancelled.' });
          return;
        }
        onEvent({ type: 'error', content: err.message });
        return;
      }
    }

    onEvent({
      type: 'error',
      content: `Reached maximum iterations (${maxIterations}). The task may be incomplete.`,
    });
  }

  abort(): void {
    this.abortController?.abort();
  }

  clearHistory(): void {
    this.conversationHistory = [];
  }

  getHistory(): ChatMessage[] {
    return [...this.conversationHistory];
  }

  setHistory(history: ChatMessage[]): void {
    this.conversationHistory = [...history];
  }

  compactHistory(keepRecent: number = 10): void {
    if (this.conversationHistory.length <= keepRecent + 1) { return; }

    const system = this.conversationHistory[0];
    const recent = this.conversationHistory.slice(-keepRecent);

    const dropped = this.conversationHistory.slice(1, -keepRecent);
    const summary = dropped.map(m => {
      const prefix = m.role === 'user' ? 'User' : 'Assistant';
      return `${prefix}: ${m.content.slice(0, 200)}...`;
    }).join('\n');

    this.conversationHistory = [
      system,
      { role: 'user', content: `[Previous conversation summary]\n${summary}` },
      ...recent,
    ];
  }
}
