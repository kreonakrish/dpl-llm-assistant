import { StreamCallback } from '../types';

/**
 * Parse an SSE stream from an OpenAI-compatible API response.
 * Returns the full accumulated content string.
 */
export async function parseSSEStream(
  response: Response,
  onChunk: StreamCallback,
): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('No response stream available');
  }

  const decoder = new TextDecoder();
  let fullContent = '';
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) { break; }

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('data: ')) { continue; }

      const data = trimmed.slice(6);
      if (data === '[DONE]') {
        onChunk('', true);
        return fullContent;
      }

      try {
        const parsed = JSON.parse(data);
        const delta = parsed.choices?.[0]?.delta?.content || '';
        if (delta) {
          fullContent += delta;
          onChunk(delta, false);
        }
      } catch {
        // skip malformed chunks
      }
    }
  }

  onChunk('', true);
  return fullContent;
}
