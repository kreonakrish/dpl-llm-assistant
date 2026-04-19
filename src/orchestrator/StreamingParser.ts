export type StreamEventType = 'text' | 'thinking_chunk' | 'thinking_end' | 'tool_fence_start' | 'tool_fence_end';

export interface StreamEvent {
  type: StreamEventType;
  content: string;
}

/**
 * Incremental parser that routes streaming text into text vs. thinking vs. tool_call regions.
 *
 * Three modes, one state:
 *   - `text`     → emits `text` chunks (goes to the chat bubble)
 *   - `thinking` → emits `thinking_chunk` (goes to the reasoning UI, collapsed by default)
 *   - `tool_call`→ SILENT (raw XML should never reach the user). We also emit a single
 *                  `tool_fence_start` / `tool_fence_end` pair so the UI can show a subtle
 *                  "composing…" indicator if it wants; otherwise it's pure suppression.
 *
 * Tags can span chunk boundaries. We keep a look-behind buffer equal to the longest tag
 * so a partial tag at the end of a chunk is never mis-emitted.
 */
export class StreamingParser {
  private static readonly OPEN_THINK = '<thinking>';
  private static readonly CLOSE_THINK = '</thinking>';
  private static readonly OPEN_TOOL = '<tool_call>';
  private static readonly CLOSE_TOOL = '</tool_call>';
  private static readonly LONGEST_TAG = Math.max(
    StreamingParser.OPEN_THINK.length,
    StreamingParser.CLOSE_THINK.length,
    StreamingParser.OPEN_TOOL.length,
    StreamingParser.CLOSE_TOOL.length,
  );

  private buffer = '';
  private mode: 'text' | 'thinking' | 'tool_call' = 'text';

  feed(chunk: string): StreamEvent[] {
    const events: StreamEvent[] = [];
    this.buffer += chunk;
    this.drain(events, /*final*/ false);
    return events;
  }

  flush(): StreamEvent[] {
    const events: StreamEvent[] = [];
    this.drain(events, /*final*/ true);
    return events;
  }

  reset(): void {
    this.buffer = '';
    this.mode = 'text';
  }

  private drain(events: StreamEvent[], final: boolean): void {
    while (this.buffer.length > 0) {
      if (this.mode === 'text') {
        if (!this.processTextMode(events, final)) return;
      } else if (this.mode === 'thinking') {
        if (!this.processThinkingMode(events, final)) return;
      } else {
        if (!this.processToolMode(events, final)) return;
      }
    }
  }

  /** Returns true if we should keep draining; false if we need more input. */
  private processTextMode(events: StreamEvent[], final: boolean): boolean {
    // Find the earliest opening tag (thinking or tool_call).
    const tIdx = this.buffer.indexOf(StreamingParser.OPEN_THINK);
    const xIdx = this.buffer.indexOf(StreamingParser.OPEN_TOOL);

    let earliest = -1;
    let openTag = '';
    let nextMode: 'thinking' | 'tool_call' = 'thinking';

    if (tIdx !== -1 && (xIdx === -1 || tIdx < xIdx)) {
      earliest = tIdx; openTag = StreamingParser.OPEN_THINK; nextMode = 'thinking';
    } else if (xIdx !== -1) {
      earliest = xIdx; openTag = StreamingParser.OPEN_TOOL; nextMode = 'tool_call';
    }

    if (earliest === -1) {
      // No tag found — flush text up to a boundary that is safely past any partial tag.
      const safeLen = final
        ? this.buffer.length
        : Math.max(0, this.buffer.length - (StreamingParser.LONGEST_TAG - 1));
      if (safeLen > 0) {
        const out = this.buffer.slice(0, safeLen);
        if (out) events.push({ type: 'text', content: out });
        this.buffer = this.buffer.slice(safeLen);
      }
      return false;
    }

    if (earliest > 0) {
      events.push({ type: 'text', content: this.buffer.slice(0, earliest) });
    }
    this.buffer = this.buffer.slice(earliest + openTag.length);
    this.mode = nextMode;
    if (nextMode === 'tool_call') {
      events.push({ type: 'tool_fence_start', content: '' });
    }
    return true;
  }

  private processThinkingMode(events: StreamEvent[], final: boolean): boolean {
    const idx = this.buffer.indexOf(StreamingParser.CLOSE_THINK);
    if (idx === -1) {
      const safeLen = final
        ? this.buffer.length
        : Math.max(0, this.buffer.length - (StreamingParser.CLOSE_THINK.length - 1));
      if (safeLen > 0) {
        const out = this.buffer.slice(0, safeLen);
        if (out) events.push({ type: 'thinking_chunk', content: out });
        this.buffer = this.buffer.slice(safeLen);
      }
      return false;
    }
    if (idx > 0) {
      events.push({ type: 'thinking_chunk', content: this.buffer.slice(0, idx) });
    }
    events.push({ type: 'thinking_end', content: '' });
    this.buffer = this.buffer.slice(idx + StreamingParser.CLOSE_THINK.length);
    this.mode = 'text';
    return true;
  }

  /** Silent — swallow everything inside <tool_call>…</tool_call>. */
  private processToolMode(events: StreamEvent[], final: boolean): boolean {
    const idx = this.buffer.indexOf(StreamingParser.CLOSE_TOOL);
    if (idx === -1) {
      const safeLen = final
        ? this.buffer.length
        : Math.max(0, this.buffer.length - (StreamingParser.CLOSE_TOOL.length - 1));
      // Silent — drop the content instead of emitting it.
      this.buffer = this.buffer.slice(safeLen);
      return false;
    }
    // Drop the block body + closing tag.
    this.buffer = this.buffer.slice(idx + StreamingParser.CLOSE_TOOL.length);
    this.mode = 'text';
    events.push({ type: 'tool_fence_end', content: '' });
    return true;
  }
}
