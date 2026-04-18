import * as fs from 'fs';
import * as path from 'path';
import { ITool, ToolResult } from './ToolRegistry';

export class GlobTool implements ITool {
  definition = {
    name: 'glob',
    displayName: 'Find files (glob)',
    category: 'search' as const,
    description: 'Find files matching a glob pattern in the workspace. Returns file paths sorted by modification time.',
    parameters: {
      pattern: { type: 'string', description: 'Glob pattern (e.g. "**/*.ts", "src/**/*.java", "*.json")' },
      path: { type: 'string', description: 'Directory to search in (default: workspace root)' },
      maxResults: { type: 'number', description: 'Maximum files to return. Default: 100' },
    },
    required: ['pattern'],
  };

  constructor(private workspaceRoot: string) {}

  async execute(args: Record<string, any>): Promise<ToolResult> {
    const globPattern = args.pattern;
    const searchPath = args.path ? this.resolvePath(args.path) : this.workspaceRoot;
    const maxResults = args.maxResults || 100;

    const files: { path: string; mtime: number }[] = [];
    this.findFiles(searchPath, globPattern, files, maxResults * 2);

    // Sort by modification time, most recent first
    files.sort((a, b) => b.mtime - a.mtime);
    const limited = files.slice(0, maxResults);

    if (limited.length === 0) {
      return { tool: 'glob', success: true, output: `No files matching: ${globPattern}` };
    }

    const output = limited.map(f => f.path).join('\n');
    const truncated = files.length > maxResults ? `\n(showing ${maxResults} of ${files.length} matches)` : '';
    return { tool: 'glob', success: true, output: output + truncated };
  }

  private findFiles(dir: string, pattern: string, results: { path: string; mtime: number }[], max: number): void {
    if (results.length >= max) { return; }
    if (!fs.existsSync(dir)) { return; }

    const skipDirs = new Set(['node_modules', '.git', 'dist', 'build', '.next', '__pycache__', '.venv', 'target']);

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (results.length >= max) { return; }
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) { continue; }
        this.findFiles(fullPath, pattern, results, max);
      } else if (entry.isFile()) {
        if (this.matchPattern(entry.name, fullPath, pattern)) {
          try {
            const stat = fs.statSync(fullPath);
            results.push({ path: fullPath, mtime: stat.mtimeMs });
          } catch {
            results.push({ path: fullPath, mtime: 0 });
          }
        }
      }
    }
  }

  private matchPattern(filename: string, fullPath: string, pattern: string): boolean {
    // Handle common glob patterns
    // "**/*.ts" -> match any .ts file
    // "*.json" -> match .json files
    // "src/**/*.java" -> match .java files under src/

    if (pattern.includes('**/')) {
      const suffix = pattern.split('**/').pop() || '';
      return this.matchSimple(filename, suffix);
    }

    if (pattern.startsWith('*.')) {
      const ext = pattern.slice(1);
      return filename.endsWith(ext);
    }

    // Exact match
    return filename === pattern || fullPath.endsWith(pattern);
  }

  private matchSimple(filename: string, pattern: string): boolean {
    if (pattern.startsWith('*.')) {
      return filename.endsWith(pattern.slice(1));
    }
    if (pattern.startsWith('*')) {
      return filename.endsWith(pattern.slice(1));
    }
    return filename === pattern;
  }

  private resolvePath(p: string): string {
    if (path.isAbsolute(p)) { return p; }
    return path.join(this.workspaceRoot, p);
  }
}
