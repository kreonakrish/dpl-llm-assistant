import * as fs from 'fs';
import * as path from 'path';
import { ITool, ToolResult } from './ToolRegistry';

export class ListFilesTool implements ITool {
  definition = {
    name: 'list_files',
    displayName: 'List files',
    category: 'search' as const,
    description: 'List files and directories in a given path. Shows file sizes and types.',
    parameters: {
      path: { type: 'string', description: 'Directory path to list (default: workspace root)' },
      recursive: { type: 'boolean', description: 'List recursively (max 3 levels deep). Default: false' },
    },
    required: [],
  };

  constructor(private workspaceRoot: string) {}

  async execute(args: Record<string, any>): Promise<ToolResult> {
    const dirPath = args.path ? this.resolvePath(args.path) : this.workspaceRoot;
    const recursive = args.recursive || false;

    if (!fs.existsSync(dirPath)) {
      return { tool: 'list_files', success: false, output: '', error: `Directory not found: ${dirPath}` };
    }

    const lines: string[] = [];
    this.listDir(dirPath, '', recursive ? 3 : 1, 0, lines, 200);

    return { tool: 'list_files', success: true, output: lines.join('\n') };
  }

  private listDir(dir: string, prefix: string, maxDepth: number, depth: number, lines: string[], maxLines: number): void {
    if (depth >= maxDepth || lines.length >= maxLines) { return; }

    const skipDirs = new Set(['node_modules', '.git', 'dist', 'build', '.next', '__pycache__', '.venv']);

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => {
      if (a.isDirectory() && !b.isDirectory()) { return -1; }
      if (!a.isDirectory() && b.isDirectory()) { return 1; }
      return a.name.localeCompare(b.name);
    });

    for (const entry of entries) {
      if (lines.length >= maxLines) { return; }

      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) { continue; }
        lines.push(`${prefix}${entry.name}/`);
        this.listDir(path.join(dir, entry.name), prefix + '  ', maxDepth, depth + 1, lines, maxLines);
      } else {
        try {
          const stat = fs.statSync(path.join(dir, entry.name));
          const size = this.formatSize(stat.size);
          lines.push(`${prefix}${entry.name} (${size})`);
        } catch {
          lines.push(`${prefix}${entry.name}`);
        }
      }
    }
  }

  private formatSize(bytes: number): string {
    if (bytes < 1024) { return `${bytes}B`; }
    if (bytes < 1024 * 1024) { return `${(bytes / 1024).toFixed(1)}KB`; }
    return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  }

  private resolvePath(p: string): string {
    if (path.isAbsolute(p)) { return p; }
    return path.join(this.workspaceRoot, p);
  }
}
