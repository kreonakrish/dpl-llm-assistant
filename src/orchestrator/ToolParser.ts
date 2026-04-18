import { ToolCall } from '../tools/ToolRegistry';

/**
 * Parses tool calls from the LLM's plain text output.
 *
 * Since our API doesn't support native function calling, we instruct the model
 * to emit tool calls in XML-style blocks that we parse client-side.
 *
 * Format the model is instructed to use:
 *
 * <tool_call>
 * <tool>tool_name</tool>
 * <args>
 * {
 *   "param1": "value1",
 *   "param2": "value2"
 * }
 * </args>
 * </tool_call>
 */
export class ToolParser {
  private static readonly TOOL_CALL_REGEX = /<tool_call>\s*<tool>([\s\S]*?)<\/tool>\s*<args>([\s\S]*?)<\/args>\s*<\/tool_call>/g;

  /**
   * Parse all tool calls from model output text.
   * Returns the parsed calls and the text content outside of tool calls.
   */
  static parse(text: string): { toolCalls: ToolCall[]; textContent: string } {
    const toolCalls: ToolCall[] = [];
    let textContent = text;

    let match: RegExpExecArray | null;
    const regex = new RegExp(ToolParser.TOOL_CALL_REGEX.source, 'g');

    while ((match = regex.exec(text)) !== null) {
      const toolName = match[1].trim();
      const argsStr = match[2].trim();

      try {
        const args = JSON.parse(argsStr);
        toolCalls.push({ tool: toolName, args });
      } catch {
        // Try to fix common JSON issues
        const fixed = ToolParser.fixJson(argsStr);
        if (fixed) {
          toolCalls.push({ tool: toolName, args: fixed });
        }
        // else skip malformed tool call
      }

      // Remove tool call blocks from text content
      textContent = textContent.replace(match[0], '');
    }

    textContent = textContent.trim();

    return { toolCalls, textContent };
  }

  /**
   * Check if the response contains any tool calls.
   */
  static hasToolCalls(text: string): boolean {
    return /<tool_call>/.test(text);
  }

  /**
   * Try to fix common JSON formatting issues from LLM output.
   */
  private static fixJson(str: string): Record<string, any> | null {
    try {
      // Try removing trailing commas
      const cleaned = str.replace(/,\s*([\]}])/g, '$1');
      return JSON.parse(cleaned);
    } catch {
      // noop
    }

    try {
      // Try wrapping in object if it looks like key-value pairs
      if (!str.startsWith('{')) {
        return JSON.parse(`{${str}}`);
      }
    } catch {
      // noop
    }

    return null;
  }

  /**
   * Check if the response from the model indicates it's done (no more tool calls needed).
   */
  static isComplete(text: string): boolean {
    return !ToolParser.hasToolCalls(text);
  }

  /**
   * Extract every <thinking>...</thinking> block from the text.
   * Returns each block separately plus the text with all blocks stripped.
   */
  static extractThinkingAll(text: string): { blocks: string[]; rest: string } {
    const regex = /<thinking>([\s\S]*?)<\/thinking>/g;
    const blocks: string[] = [];
    let rest = text;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const body = match[1].trim();
      if (body) blocks.push(body);
    }
    rest = rest.replace(regex, '').trim();
    return { blocks, rest };
  }

  /**
   * Extract the first thinking block (back-compat). Prefer extractThinkingAll.
   */
  static extractThinking(text: string): { thinking: string; rest: string } {
    const { blocks, rest } = ToolParser.extractThinkingAll(text);
    return { thinking: blocks.join('\n\n'), rest };
  }
}
