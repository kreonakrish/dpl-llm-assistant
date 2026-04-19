import * as vscode from 'vscode';
import { ProviderRegistry } from '../providers/ProviderRegistry';
import { ToolRegistry, ToolResult } from '../tools/ToolRegistry';
import { MemoryStore } from '../memory/MemoryStore';
import { ContextManager } from '../context/ContextManager';
import { ToolParser } from './ToolParser';
import { StreamingParser } from './StreamingParser';
import { buildSystemPrompt } from './SystemPrompt';
import { AgentMode, ChatMessage } from '../types';
import { AgentDefinition } from '../agents/AgentDefinition';
import { SessionState } from './SessionState';
import { Compactor } from './Compactor';
import { PlanStore, formatPlanForPrompt } from './PlanStore';

export { AgentMode };

export interface AgentEvent {
  type: 'thinking' | 'text' | 'tool_call' | 'tool_result' | 'error' | 'done' | 'streaming' | 'note';
  content: string;
  toolName?: string;
  toolArgs?: Record<string, any>;
  toolResult?: ToolResult;
}

export type AgentEventCallback = (event: AgentEvent) => void;

/**
 * Stateless orchestration loop. All per-session state lives on the passed-in
 * SessionState — AgentLoop itself holds no conversation memory. This makes
 * session switching / rehydration straightforward.
 */
export class AgentLoop {
  private abortController?: AbortController;

  constructor(
    private providerRegistry: ProviderRegistry,
    private toolRegistry: ToolRegistry,
    private memoryStore: MemoryStore,
    private contextManager: ContextManager,
    private compactor: Compactor,
    private planStore: PlanStore,
  ) {}

  async run(
    userMessage: string,
    mode: AgentMode,
    state: SessionState,
    onEvent: AgentEventCallback,
    agentDef?: AgentDefinition,
  ): Promise<void> {
    const config = vscode.workspace.getConfiguration('dpl-assistant');
    const maxIterations = agentDef?.maxIterations || config.get<number>('maxIterations', 15);
    const streaming = config.get<boolean>('streamingEnabled', true);

    const provider = this.providerRegistry.getActive();
    const selectedModel = this.providerRegistry.selectedModel;

    // Make this session the active one for plan tools.
    this.planStore.setActiveSession(state);

    // Build system prompt (with optional agent override)
    const systemPrompt = buildSystemPrompt(
      this.toolRegistry,
      mode,
      agentDef?.systemPrompt || undefined,
    );
    const memoryBlock = this.memoryStore.buildMemoryBlock();
    const contextBlock = this.contextManager.buildContextBlock();
    const planBlock = formatPlanForPrompt(state.plan);

    // Initialize conversation on first user message of a fresh session.
    if (state.conversationHistory.length === 0) {
      state.conversationHistory.push({
        role: 'system',
        content: [systemPrompt, memoryBlock, contextBlock].filter(Boolean).join('\n\n'),
      });
    } else {
      // For subsequent turns, refresh the system message so memory/context/plan
      // updates are visible without forcing a new session.
      state.conversationHistory[0] = {
        role: 'system',
        content: [systemPrompt, memoryBlock, contextBlock, planBlock].filter(Boolean).join('\n\n'),
      };
    }

    // Add user message
    state.conversationHistory.push({ role: 'user', content: userMessage });
    state.turnCount++;

    this.abortController = new AbortController();

    let iteration = 0;
    let nudgedThisTurn = false;

    while (iteration < maxIterations) {
      iteration++;

      // Auto-compact if we're approaching the context budget.
      try {
        const res = await this.compactor.maybeCompact(state, note => onEvent({ type: 'note', content: note }));
        if (res.didCompact) {
          onEvent({
            type: 'note',
            content: `Context compacted: ${res.beforeTokens} → ${res.afterTokens} tokens (dropped ${res.droppedMessages} msg).`,
          });
        }
      } catch { /* don't block the turn on compaction failure */ }

      try {
        let fullResponse: string;

        const request = {
          messages: state.conversationHistory,
          model: selectedModel || undefined,
          signal: this.abortController.signal,
        };

        if (streaming) {
          fullResponse = '';
          const parser = new StreamingParser();
          await provider.chatStream(request, (chunk, done) => {
            if (!done) {
              fullResponse += chunk;
              const events = parser.feed(chunk);
              for (const ev of events) {
                if (ev.type === 'text') onEvent({ type: 'streaming', content: ev.content });
                else if (ev.type === 'thinking_chunk') onEvent({ type: 'thinking', content: ev.content });
                // thinking_end is internal bookkeeping; no UI event needed.
              }
            }
          });
          // Flush any buffered fragment at the end of the stream.
          for (const ev of parser.flush()) {
            if (ev.type === 'text') onEvent({ type: 'streaming', content: ev.content });
            else if (ev.type === 'thinking_chunk') onEvent({ type: 'thinking', content: ev.content });
          }
        } else {
          const response = await provider.chat(request);
          fullResponse = response.content;
        }

        // Extract all thinking blocks (multi-block support).
        const { blocks: thinkBlocks, rest } = ToolParser.extractThinkingAll(fullResponse);
        if (!streaming) {
          // Non-streaming path: emit thinking events now (streaming path already did).
          for (const b of thinkBlocks) onEvent({ type: 'thinking', content: b });
        }

        // Parse tool calls from the response
        const { toolCalls, textContent } = ToolParser.parse(rest);

        // Emit any text content (non-streaming)
        if (textContent && !streaming) {
          onEvent({ type: 'text', content: textContent });
        }

        // If no tool calls, decide whether we're truly done or the model
        // just narrated a promise without emitting a tool_call (common GPT-4o
        // failure with XML prompting). Nudge once per turn.
        if (toolCalls.length === 0) {
          const actable = mode === 'agent' || mode === 'debug';
          const looksLikePromise = actable && !nudgedThisTurn && this.looksLikeUnfulfilledPromise(textContent || rest);

          if (looksLikePromise) {
            nudgedThisTurn = true;
            state.conversationHistory.push({ role: 'assistant', content: fullResponse });
            state.conversationHistory.push({
              role: 'user',
              content:
                'You described what you will do but did NOT emit any <tool_call> block. Prose is not action. ' +
                'Emit the required <tool_call> blocks RIGHT NOW to actually perform the work. ' +
                'Do not narrate, do not restate the plan — just emit the tool_call blocks.',
            });
            onEvent({ type: 'note', content: 'Nudging: assistant described but did not act; retrying.' });
            continue; // skip "done" exit; loop again with the nudge in place
          }

          state.conversationHistory.push({ role: 'assistant', content: fullResponse });
          onEvent({ type: 'done', content: textContent || fullResponse });
          return;
        }

        // Add assistant response (with tool calls) to history
        state.conversationHistory.push({ role: 'assistant', content: fullResponse });

        // Filter tools by agent whitelist if applicable
        const allowedTools = agentDef?.tools;

        // Execute tool calls
        const toolResultParts: string[] = [];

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

        const validCalls = allowedTools
          ? toolCalls.filter(c => allowedTools.includes(c.tool))
          : toolCalls;

        const results = await this.toolRegistry.executeParallel(validCalls);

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

        state.conversationHistory.push({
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

  /**
   * Heuristic: did the assistant describe a future action without emitting a tool_call?
   *
   * Looks for first-person future-tense commitment phrases ("I'll create", "Let me",
   * "I will proceed", "I'll now begin", …) that typically precede work but, in this
   * turn, were not followed by any <tool_call>. Only checked in agent/debug modes.
   */
  private looksLikeUnfulfilledPromise(text: string): boolean {
    if (!text || text.length < 3) return false;
    // If the text already contains a tool_call tag the parser should have caught it;
    // if we got here there's none. Proceed with pattern match.
    const promisePatterns = [
      /\bI[' ]?ll\b/i,                      // I'll / Ill
      /\bI will\b/i,
      /\bI[' ]?m going to\b/i,
      /\blet me\b/i,
      /\bwe[' ]?ll\b/i,                     // we'll
      /\bi[' ]?ll (start|begin|proceed|now|create|write|build|make|add|fix|update)\b/i,
      /\bstarting (now|with|by)\b/i,
      /\bnext,? i[' ]?ll\b/i,
      /\bmoving (on|forward|ahead)\b/i,
      /\bi[' ]?ll (outline|plan|prepare)\b/i,
    ];
    return promisePatterns.some(re => re.test(text));
  }
}

// Re-exports for back-compat with any external caller; these helpers now live on SessionState.
export function getHistory(state: SessionState): ChatMessage[] {
  return [...state.conversationHistory];
}

export function clearHistory(state: SessionState): void {
  state.conversationHistory = [];
  state.turnCount = 0;
}
