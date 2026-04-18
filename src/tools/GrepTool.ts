import * as fs from 'fs';
import * as path from 'path';
import { ITool, ToolResult } from './ToolRegistry';

export class GrepTool implements ITool {
  definition = {
    name: 'grep',
    displayName: 'Search text (grep)',
    category: 'search' as const,
    description: 'Search for a regex pattern across files in the workspace. Returns matching lines with file paths and line numbers.',
    parameters: {
      pattern: { type: 'string', description: 'Regex pattern to search for' },
      path: { type: 'string', description: 'Directory or file to search in (default: workspace root)' },
      glob: { type: 'string', description: 'File glob pattern to filter (e.g. "*.ts", "**/*.java")' },
      maxResults: { type: 'number', description: 'Maximum number of matches to return. Default: 50' },
      caseSensitive: { type: 'boolean', description: 'Case sensitive search. Default: true' },
    },
    required: ['pattern'],
  };

  constructor(private workspaceRoot: string) {}

  async execute(args: Record<string, any>): Promise<ToolResult> {
    const pattern = args.pattern;
    const searchPath = args.path ? this.resolvePath(args.path) : this.workspaceRoot;
    const maxResults = args.maxResults || 50;
    const caseSensitive = args.caseSensitive !== false;
    const globPattern = args.glob;

    const flags = caseSensitive ? 'g' : 'gi';
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, flags);
    } catch (e: any) {
      return { tool: 'grep', success: false, output: '', error: `Invalid regex: ${e.message}` };
    }

    const results: string[] = [];
    this.searchDir(searchPath, regex, globPattern, results, maxResults);

    if (results.length === 0) {
      return { tool: 'grep', success: true, output: `No matches found for pattern: ${pattern}` };
    }

    const truncated = results.length >= maxResults ? `\n(truncated at ${maxResults} results)` : '';
    return { tool: 'grep', success: true, output: results.join('\n') + truncated };
  }

  private searchDir(dir: string, regex: RegExp, glob: string | undefined, results: string[], max: number): void {
    if (results.length >= max) { return; }
    if (!fs.existsSync(dir)) { return; }

    const stat = fs.statSync(dir);
    if (stat.isFile()) {
      this.searchFile(dir, regex, results, max);
      return;
    }

    const skipDirs = new Set(['node_modules', '.git', 'dist', 'build', '.next', '__pycache__', '.venv', 'target']);

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (results.length >= max) { return; }

      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) { continue; }
        this.searchDir(path.join(dir, entry.name), regex, glob, results, max);
      } else if (entry.isFile()) {
        const filePath = path.join(dir, entry.name);
        if (glob && !this.matchGlob(entry.name, glob)) { continue; }
        if (this.isBinary(entry.name)) { continue; }
        this.searchFile(filePath, regex, results, max);
      }
    }
  }

  private searchFile(filePath: string, regex: RegExp, results: string[], max: number): void {
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > 2 * 1024 * 1024) { return; } // skip files > 2MB

      const content = fs.readFileSync(filePath, 'utf-8');
      const lines = content.split('\n');
      for (let i = 0; i < lines.length && results.length < max; i++) {
        regex.lastIndex = 0;
        if (regex.test(lines[i])) {
          results.push(`${filePath}:${i + 1}: ${lines[i].trimEnd()}`);
        }
      }
    } catch {
      // skip unreadable files
    }
  }

  private matchGlob(filename: string, glob: string): boolean {
    // Simple glob matching — supports *.ext and **/*.ext
    const ext = glob.replace(/^\*+\.?/, '');
    if (ext) { return filename.endsWith(`.${ext}`) || filename.endsWith(ext); }
    return true;
  }

  private isBinary(filename: string): boolean {
    const binaryExts = new Set([
      '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.svg',
      '.pdf', '.zip', '.tar', '.gz', '.rar', '.7z',
      '.exe', '.dll', '.so', '.dylib', '.bin',
      '.woff', '.woff2', '.ttf', '.eot',
      '.mp3', '.mp4', '.avi', '.mov', '.wav',
      '.pyc', '.class', '.o', '.obj',
      '.lock',
    ]);
    return binaryExts.has(path.extname(filename).toLowerCase());
  }

  private resolvePath(p: string): string {
    if (path.isAbsolute(p)) { return p; }
    return path.join(this.workspaceRoot, p);
  }
}
