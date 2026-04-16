import * as fs from 'fs';

export interface FileContext {
  type: 'file';
  path: string;
  content?: string;
}

export interface SelectionContext {
  type: 'selection';
  path: string;
  startLine: number;
  content: string;
}

export type ContextItem = FileContext | SelectionContext;

export class ContextManager {
  private items: ContextItem[] = [];

  addFile(filePath: string): void {
    // Avoid duplicates
    if (this.items.some(i => i.type === 'file' && i.path === filePath)) { return; }
    this.items.push({ type: 'file', path: filePath });
  }

  addSelection(filePath: string, startLine: number, content: string): void {
    this.items.push({ type: 'selection', path: filePath, startLine, content });
  }

  removeItem(index: number): void {
    this.items.splice(index, 1);
  }

  clear(): void {
    this.items = [];
  }

  getItems(): ContextItem[] {
    return [...this.items];
  }

  buildContextBlock(): string {
    if (this.items.length === 0) { return ''; }

    const parts: string[] = ['## Attached Context\n'];

    for (const item of this.items) {
      if (item.type === 'file') {
        try {
          const content = fs.readFileSync(item.path, 'utf-8');
          const lines = content.split('\n');
          // Truncate very large files
          const truncated = lines.length > 300
            ? lines.slice(0, 300).join('\n') + `\n... (truncated, ${lines.length} total lines)`
            : content;
          parts.push(`### File: ${item.path}\n\`\`\`\n${truncated}\n\`\`\`\n`);
        } catch {
          parts.push(`### File: ${item.path}\n(could not read file)\n`);
        }
      } else {
        parts.push(`### Selection from ${item.path}:${item.startLine}\n\`\`\`\n${item.content}\n\`\`\`\n`);
      }
    }

    return parts.join('\n');
  }
}
