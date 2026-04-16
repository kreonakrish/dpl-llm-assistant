import * as vscode from 'vscode';
import { LLMClient, ChatMessage } from '../llm/LLMClient';
import { ToolRegistry, ToolResult } from '../tools/ToolRegistry';
import { MemoryStore } from '../memory/MemoryStore';
import { ContextManager } from '../context/ContextManager';
import { ToolParser } from './ToolParser';
import { buildSystemPrompt } from './SystemPrompt';

export type AgentMode = 'ask' | 'agent' | 'plan';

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
  private conversationId?: string;
  private abortController?: AbortController;

  constructor(
    private llmClient: LLMClient,
    private toolRegistry: ToolRegistry,
    private memoryStore: MemoryStore,
    private contextManager: ContextManager,
  ) {}

  async run(
    userMessage: string,
    mode: AgentMode,
    onEvent: AgentEventCallback,
  ): Promise<void> {
    const maxIterations = vscode.workspace.getConfiguration('dpl-assistant').get<number>('maxIterations', 15);
    const streaming = vscode.workspace.getConfiguration('dpl-assistant').get<boolean>('streamingEnabled', true);

    // Build system prompt with tools
    const systemPrompt = buildSystemPrompt(this.toolRegistry, mode);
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

        if (streaming) {
          fullResponse = '';
          await this.llmClient.chatStream(
            { messages: this.conversationHistory, conversationId: this.conversationId },
            (chunk, done) => {
              if (!done) {
                fullResponse += chunk;
                onEvent({ type: 'streaming', content: chunk });
              }
            },
            this.abortController,
          );
        } else {
          const response = await this.llmClient.chat({
            messages: this.conversationHistory,
            conversationId: this.conversationId,
          });
          fullResponse = response.content;
          this.conversationId = response.conversationId;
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
          // Add assistant response to history
          this.conversationHistory.push({ role: 'assistant', content: fullResponse });
          onEvent({ type: 'done', content: textContent || fullResponse });
          return;
        }

        // Add assistant response (with tool calls) to history
        this.conversationHistory.push({ role: 'assistant', content: fullResponse });

        // Execute tool calls
        const toolResultParts: string[] = [];

        // Notify UI about each tool call
        for (const call of toolCalls) {
          onEvent({
            type: 'tool_call',
            content: `Calling ${call.tool}...`,
            toolName: call.tool,
            toolArgs: call.args,
          });
        }

        // Execute tools (parallel reads, sequential writes)
        const results = await this.toolRegistry.executeParallel(toolCalls);

        // Process results
        for (let i = 0; i < results.length; i++) {
          const result = results[i];
          onEvent({
            type: 'tool_result',
            content: result.success ? result.output : `Error: ${result.error}`,
            toolName: toolCalls[i].tool,
            toolResult: result,
          });

          toolResultParts.push(
            `<tool_result>\n<tool>${toolCalls[i].tool}</tool>\n<status>${result.success ? 'success' : 'error'}</status>\n<output>\n${result.success ? result.output : result.error}\n</output>\n</tool_result>`
          );
        }

        // Add tool results as a user message (since API only supports chat)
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
    this.conversationId = undefined;
  }

  getHistory(): ChatMessage[] {
    return [...this.conversationHistory];
  }

  /**
   * Compact conversation history to stay within context limits.
   * Keeps system prompt and recent messages, summarizes old ones.
   */
  compactHistory(keepRecent: number = 10): void {
    if (this.conversationHistory.length <= keepRecent + 1) { return; }

    const system = this.conversationHistory[0];
    const recent = this.conversationHistory.slice(-keepRecent);

    // Summarize dropped messages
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
