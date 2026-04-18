import * as fs from 'fs';
import * as path from 'path';
import { IContextProvider, ContextContent } from '../IContextProvider';

export class FileContextProvider implements IContextProvider {
  readonly type = 'file';
  readonly label = 'File / Folder';

  validate(reference: string): boolean {
    return fs.existsSync(reference);
  }

  async fetch(reference: string): Promise<ContextContent> {
    const stat = fs.statSync(reference);

    if (stat.isDirectory()) {
      return this.fetchDirectory(reference);
    }

    const content = fs.readFileSync(reference, 'utf-8');
    const lines = content.split('\n');
    const truncated = lines.length > 300
      ? lines.slice(0, 300).join('\n') + `\n... (truncated, ${lines.length} total lines)`
      : content;

    return {
      source: reference,
      label: path.basename(reference),
      content: truncated,
    };
  }

  private async fetchDirectory(dirPath: string): Promise<ContextContent> {
    const entries = this.listDir(dirPath, '', 0, 3);
    return {
      source: dirPath,
      label: path.basename(dirPath) + '/',
      content: `Directory: ${dirPath}\n\n${entries.join('\n')}`,
    };
  }

  private listDir(dirPath: string, prefix: string, depth: number, maxDepth: number): string[] {
    if (depth >= maxDepth) { return []; }

    const skipDirs = new Set(['node_modules', '.git', 'dist', 'build', '.next', '__pycache__', '.venv', 'target']);
    const results: string[] = [];

    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      for (const entry of entries) {
        if (skipDirs.has(entry.name)) { continue; }
        const fullPath = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
          results.push(`${prefix}${entry.name}/`);
          results.push(...this.listDir(fullPath, prefix + '  ', depth + 1, maxDepth));
        } else {
          const stat = fs.statSync(fullPath);
          const size = stat.size < 1024 ? `${stat.size}B` : `${Math.round(stat.size / 1024)}KB`;
          results.push(`${prefix}${entry.name} (${size})`);
        }
      }
    } catch {
      // skip unreadable directories
    }

    return results;
  }
}
