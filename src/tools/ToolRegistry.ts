export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, ToolParameter>;
  required: string[];
}

export interface ToolParameter {
  type: string;
  description: string;
  enum?: string[];
}

export interface ToolCall {
  tool: string;
  args: Record<string, any>;
}

export interface ToolResult {
  tool: string;
  success: boolean;
  output: string;
  error?: string;
}

export interface ITool {
  definition: ToolDefinition;
  execute(args: Record<string, any>): Promise<ToolResult>;
}

export class ToolRegistry {
  private tools = new Map<string, ITool>();

  register(tool: ITool): void {
    this.tools.set(tool.definition.name, tool);
  }

  unregister(name: string): void {
    this.tools.delete(name);
  }

  get(name: string): ITool | undefined {
    return this.tools.get(name);
  }

  getAll(): ITool[] {
    return Array.from(this.tools.values());
  }

  getDefinitions(): ToolDefinition[] {
    return this.getAll().map(t => t.definition);
  }

  async execute(call: ToolCall): Promise<ToolResult> {
    const tool = this.tools.get(call.tool);
    if (!tool) {
      return {
        tool: call.tool,
        success: false,
        output: '',
        error: `Unknown tool: ${call.tool}`,
      };
    }
    try {
      return await tool.execute(call.args);
    } catch (err: any) {
      return {
        tool: call.tool,
        success: false,
        output: '',
        error: err.message || String(err),
      };
    }
  }

  async executeParallel(calls: ToolCall[]): Promise<ToolResult[]> {
    // Separate read-only operations from write operations
    const readOps = ['read_file', 'grep', 'glob', 'list_files'];
    const reads: ToolCall[] = [];
    const writes: ToolCall[] = [];

    for (const call of calls) {
      if (readOps.includes(call.tool)) {
        reads.push(call);
      } else {
        writes.push(call);
      }
    }

    // Execute all reads in parallel
    const readResults = await Promise.all(reads.map(c => this.execute(c)));

    // Execute writes sequentially to avoid conflicts
    const writeResults: ToolResult[] = [];
    for (const call of writes) {
      writeResults.push(await this.execute(call));
    }

    // Combine results in original order
    const resultMap = new Map<ToolCall, ToolResult>();
    reads.forEach((c, i) => resultMap.set(c, readResults[i]));
    writes.forEach((c, i) => resultMap.set(c, writeResults[i]));

    return calls.map(c => resultMap.get(c)!);
  }

  getToolDescriptionBlock(): string {
    const defs = this.getDefinitions();
    let block = 'You have access to the following tools:\n\n';
    for (const def of defs) {
      block += `### ${def.name}\n${def.description}\nParameters:\n`;
      for (const [name, param] of Object.entries(def.parameters)) {
        const req = def.required.includes(name) ? ' (required)' : ' (optional)';
        block += `  - ${name}: ${param.type}${req} — ${param.description}\n`;
      }
      block += '\n';
    }
    return block;
  }
}
