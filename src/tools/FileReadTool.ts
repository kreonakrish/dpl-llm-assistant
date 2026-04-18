import * as fs from 'fs';
import { promises as fsp } from 'fs';
import * as path from 'path';
import { ITool, ToolResult } from './ToolRegistry';

export class FileReadTool implements ITool {
  definition = {
    name: 'read_file',
    displayName: 'Read files',
    category: 'read' as const,
    description: 'Read the contents of a file. Returns the file content with line numbers. Use offset and limit for large files.',
    parameters: {
      path: { type: 'string', description: 'Absolute or workspace-relative file path' },
      offset: { type: 'number', description: 'Line number to start reading from (0-based). Default: 0' },
      limit: { type: 'number', description: 'Maximum number of lines to read. Default: 500' },
    },
    required: ['path'],
  };

  constructor(private workspaceRoot: string) {}

  async execute(args: Record<string, any>): Promise<ToolResult> {
    const filePath = this.resolvePath(args.path);
    const offset = args.offset || 0;
    const limit = args.limit || 500;

    let stat: fs.Stats;
    try {
      stat = await fsp.stat(filePath);
    } catch {
      return { tool: 'read_file', success: false, output: '', error: `File not found: ${filePath}` };
    }

    if (stat.isDirectory()) {
      return { tool: 'read_file', success: false, output: '', error: `Path is a directory: ${filePath}` };
    }

    if (stat.size > 5 * 1024 * 1024) {
      return { tool: 'read_file', success: false, output: '', error: `File too large (${(stat.size / 1024 / 1024).toFixed(1)}MB). Use offset/limit.` };
    }

    const content = await fsp.readFile(filePath, 'utf-8');
    const lines = content.split('\n');
    const totalLines = lines.length;
    const sliced = lines.slice(offset, offset + limit);

    const numbered = sliced.map((line, i) => `${offset + i + 1}\t${line}`).join('\n');

    const header = `File: ${filePath} (${totalLines} lines total, showing ${offset + 1}-${offset + sliced.length})`;
    return { tool: 'read_file', success: true, output: `${header}\n${numbered}` };
  }

  private resolvePath(p: string): string {
    if (path.isAbsolute(p)) { return p; }
    return path.join(this.workspaceRoot, p);
  }
}
