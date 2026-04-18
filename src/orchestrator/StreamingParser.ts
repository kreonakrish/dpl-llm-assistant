export type StreamEventType = 'text' | 'thinking_chunk' | 'thinking_end';

export interface StreamEvent {
  type: StreamEventType;
  content: string;
}

/**
 * Incremental parser that routes streaming text into text vs. thinking events.
 *
 * Maintains state across feed() calls so <thinking>…</thinking> tags can span
 * arbitrary chunk boundaries. Keeps a small look-behind buffer (≥ longest tag
 * length) so we never emit text that turns out to be the start of a tag.
 *
 * This runs alongside the existing post-hoc ToolParser — tool_call blocks are
 * still parsed at the end of each LLM response; the streaming parser only
 * separates thinking from visible text during the stream for live UX.
 */
export class StreamingParser {
  private static readonly OPEN = '<thinking>';
  private static readonly CLOSE = '</thinking>';

  private buffer = '';
  private mode: 'text' | 'thinking' = 'text';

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
    // We repeatedly look for the next tag switch. Anything emittable before
    // the boundary flushes as the current mode.
    while (this.buffer.length > 0) {
      if (this.mode === 'text') {
        const idx = this.buffer.indexOf(StreamingParser.OPEN);
        if (idx === -1) {
          const safeLen = final
            ? this.buffer.length
            : Math.max(0, this.buffer.length - (StreamingParser.OPEN.length - 1));
          if (safeLen > 0) {
            const out = this.buffer.slice(0, safeLen);
            if (out) events.push({ type: 'text', content: out });
            this.buffer = this.buffer.slice(safeLen);
          }
          return;
        }
        if (idx > 0) {
          events.push({ type: 'text', content: this.buffer.slice(0, idx) });
        }
        this.buffer = this.buffer.slice(idx + StreamingParser.OPEN.length);
        this.mode = 'thinking';
      } else {
        const idx = this.buffer.indexOf(StreamingParser.CLOSE);
        if (idx === -1) {
          const safeLen = final
            ? this.buffer.length
            : Math.max(0, this.buffer.length - (StreamingParser.CLOSE.length - 1));
          if (safeLen > 0) {
            const out = this.buffer.slice(0, safeLen);
            if (out) events.push({ type: 'thinking_chunk', content: out });
            this.buffer = this.buffer.slice(safeLen);
          }
          return;
        }
        if (idx > 0) {
          events.push({ type: 'thinking_chunk', content: this.buffer.slice(0, idx) });
        }
        events.push({ type: 'thinking_end', content: '' });
        this.buffer = this.buffer.slice(idx + StreamingParser.CLOSE.length);
        this.mode = 'text';
      }
    }
  }
}
