import * as vscode from 'vscode';
import { ChatMessage } from '../types';
import { ProviderRegistry } from '../providers/ProviderRegistry';
import { SessionState } from './SessionState';

export interface CompactionResult {
  didCompact: boolean;
  beforeTokens: number;
  afterTokens: number;
  droppedMessages: number;
}

/**
 * Keeps session conversation history within a configurable token budget.
 *
 * Strategy (matches industry patterns in Claude / Copilot):
 *   1. Rough token estimate (chars / 4) — cheap, no tokenizer dependency.
 *   2. If under 75% of budget: no-op.
 *   3. If over: preserve the system prompt + first user turn (original intent)
 *      + last N turns verbatim. Summarize the middle via one LLM round-trip.
 *   4. Also "shrink" older tool-result outputs in the kept-verbatim region —
 *      long file reads collapse to 3-line previews with a "(N more lines)" note.
 *      The agent can re-issue the tool call if it needs the full content.
 */
export class Compactor {
  constructor(private providerRegistry: ProviderRegistry) {}

  getBudget(): number {
    const cfg = vscode.workspace.getConfiguration('dpl-assistant');
    return cfg.get<number>('compactionBudgetTokens', 32000);
  }

  getKeepRecent(): number {
    const cfg = vscode.workspace.getConfiguration('dpl-assistant');
    return cfg.get<number>('compactionKeepRecent', 10);
  }

  estimateTokens(msgs: ChatMessage[]): number {
    let total = 0;
    for (const m of msgs) total += Math.ceil((m.content?.length || 0) / 4) + 4;
    return total;
  }

  /** Shrink long tool_result output blocks in-place. Safe to call anytime. */
  shrinkToolResults(msgs: ChatMessage[], keepRecent: number, maxLinesPerBlock = 4): number {
    let shrunk = 0;
    const cutoff = Math.max(0, msgs.length - keepRecent);
    for (let i = 0; i < cutoff; i++) {
      const m = msgs[i];
      if (m.role !== 'user' || !m.content.includes('<tool_result>')) continue;
      const replaced = m.content.replace(
        /<output>([\s\S]*?)<\/output>/g,
        (_full, body: string) => {
          const stripped = body.trim();
          if (!stripped) return `<output></output>`;
          const lines = stripped.split('\n');
          if (lines.length <= maxLinesPerBlock + 1) return `<output>\n${stripped}\n</output>`;
          const head = lines.slice(0, maxLinesPerBlock).join('\n');
          shrunk++;
          return `<output>\n${head}\n… (${lines.length - maxLinesPerBlock} more lines, compressed by Compactor)\n</output>`;
        },
      );
      if (replaced !== m.content) m.content = replaced;
    }
    return shrunk;
  }

  async maybeCompact(state: SessionState, onNote?: (note: string) => void): Promise<CompactionResult> {
    const budget = this.getBudget();
    const keepRecent = this.getKeepRecent();
    const msgs = state.conversationHistory;
    const beforeTokens = this.estimateTokens(msgs);

    const result: CompactionResult = {
      didCompact: false,
      beforeTokens,
      afterTokens: beforeTokens,
      droppedMessages: 0,
    };

    if (beforeTokens < Math.floor(budget * 0.75)) return result;

    // First attempt: shrink older tool_result blocks — often enough.
    const shrunk = this.shrinkToolResults(msgs, keepRecent);
    if (shrunk > 0) {
      const afterShrink = this.estimateTokens(msgs);
      onNote?.(`Compactor: shrank ${shrunk} old tool output(s), ${beforeTokens}→${afterShrink} tokens.`);
      if (afterShrink < Math.floor(budget * 0.75)) {
        result.didCompact = true;
        result.afterTokens = afterShrink;
        return result;
      }
    }

    // Still over budget: do a full summarize-the-middle pass.
    if (msgs.length <= keepRecent + 2) {
      result.afterTokens = this.estimateTokens(msgs);
      return result;
    }

    const system = msgs[0];
    const firstUser = msgs[1];
    const recent = msgs.slice(-keepRecent);
    const middle = msgs.slice(2, -keepRecent);
    if (middle.length === 0) {
      result.afterTokens = this.estimateTokens(msgs);
      return result;
    }

    let summary: string;
    try {
      summary = await this.summarize(middle);
    } catch (err: any) {
      onNote?.(`Compactor: summarization failed (${err.message}); falling back to truncation.`);
      summary = this.truncateFallback(middle);
    }

    state.conversationHistory = [
      system,
      firstUser,
      {
        role: 'user',
        content: `[Earlier conversation summary — ${middle.length} message(s) compacted]\n${summary}`,
      },
      ...recent,
    ];
    state.compactionCount++;

    result.didCompact = true;
    result.droppedMessages = middle.length;
    result.afterTokens = this.estimateTokens(state.conversationHistory);
    onNote?.(`Compactor: summarized ${middle.length} message(s), ${beforeTokens}→${result.afterTokens} tokens.`);
    return result;
  }

  private async summarize(msgs: ChatMessage[]): Promise<string> {
    const provider = this.providerRegistry.getActive();
    const authed = await provider.isAuthenticated();
    if (!authed) throw new Error('Provider not authenticated');

    const selectedModel = this.providerRegistry.selectedModel;
    const transcript = msgs
      .map(m => `### ${m.role.toUpperCase()}\n${this.clip(m.content, 4000)}`)
      .join('\n\n');

    const messages: ChatMessage[] = [
      {
        role: 'system',
        content:
          'You are a conversation summarizer for a coding agent. Given a transcript, produce a concise bullet list ' +
          '(10-15 bullets max) capturing: user intent, decisions taken, files/paths touched, errors encountered, ' +
          'tool outputs that matter for future turns, and any unresolved questions. Skip pleasantries. Preserve exact ' +
          'identifiers (file paths, function names, commit hashes). Do NOT invent details.',
      },
      { role: 'user', content: `Summarize this conversation segment:\n\n${transcript}` },
    ];

    const response = await provider.chat({ messages, model: selectedModel || undefined });
    return (response.content || '').trim() || '(summarizer returned empty)';
  }

  private truncateFallback(msgs: ChatMessage[]): string {
    return msgs
      .map(m => {
        const prefix = m.role === 'user' ? 'User' : 'Assistant';
        return `- ${prefix}: ${this.clip(m.content, 200)}`;
      })
      .join('\n');
  }

  private clip(s: string, max: number): string {
    if (s.length <= max) return s;
    return s.slice(0, max) + ` … [+${s.length - max} chars]`;
  }
}
