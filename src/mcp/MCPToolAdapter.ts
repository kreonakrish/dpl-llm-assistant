import { ITool, ToolDefinition, ToolResult, ToolParameter } from '../tools/ToolRegistry';
import { MCPClient, MCPToolDefinition } from './MCPClient';

/**
 * Wraps an MCP tool as an ITool for use in the ToolRegistry.
 */
export class MCPToolAdapter implements ITool {
  readonly definition: ToolDefinition;
  readonly source: string;

  constructor(
    private client: MCPClient,
    private serverName: string,
    private mcpTool: MCPToolDefinition,
  ) {
    this.source = `mcp:${serverName}`;
    this.definition = this.convertDefinition(mcpTool);
  }

  private convertDefinition(tool: MCPToolDefinition): ToolDefinition {
    const parameters: Record<string, ToolParameter> = {};
    const required: string[] = [];

    const schema = tool.inputSchema;
    if (schema && schema.properties) {
      for (const [name, prop] of Object.entries(schema.properties as Record<string, any>)) {
        parameters[name] = {
          type: prop.type || 'string',
          description: prop.description || '',
          enum: prop.enum,
        };
      }
    }
    if (schema?.required) {
      required.push(...schema.required);
    }

    return {
      name: `mcp_${this.serverName}_${tool.name}`,
      displayName: tool.name,
      category: 'mcp',
      description: `[MCP: ${this.serverName}] ${tool.description || ''}`,
      parameters,
      required,
    };
  }

  async execute(args: Record<string, any>): Promise<ToolResult> {
    try {
      const result = await this.client.callTool(this.mcpTool.name, args);

      const output = result.content
        .map(c => c.text || '')
        .filter(Boolean)
        .join('\n');

      return {
        tool: this.definition.name,
        success: !result.isError,
        output: output || '(no output)',
        error: result.isError ? output : undefined,
      };
    } catch (err: any) {
      return {
        tool: this.definition.name,
        success: false,
        output: '',
        error: err.message || String(err),
      };
    }
  }
}
