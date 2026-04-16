import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

export interface MemoryEntry {
  id: string;
  type: 'user' | 'project' | 'feedback' | 'codebase';
  title: string;
  content: string;
  timestamp: number;
}

export class MemoryStore {
  private memoryDir: string;
  private entries: MemoryEntry[] = [];

  constructor(private context: vscode.ExtensionContext) {
    this.memoryDir = path.join(context.globalStorageUri.fsPath, 'memory');
    this.ensureDir();
    this.load();
  }

  private ensureDir(): void {
    if (!fs.existsSync(this.memoryDir)) {
      fs.mkdirSync(this.memoryDir, { recursive: true });
    }
  }

  private load(): void {
    const indexPath = path.join(this.memoryDir, 'index.json');
    if (fs.existsSync(indexPath)) {
      try {
        this.entries = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
      } catch {
        this.entries = [];
      }
    }
  }

  private save(): void {
    const indexPath = path.join(this.memoryDir, 'index.json');
    fs.writeFileSync(indexPath, JSON.stringify(this.entries, null, 2), 'utf-8');
  }

  add(type: MemoryEntry['type'], title: string, content: string): MemoryEntry {
    const entry: MemoryEntry = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      type,
      title,
      content,
      timestamp: Date.now(),
    };
    this.entries.push(entry);
    this.save();
    return entry;
  }

  remove(id: string): void {
    this.entries = this.entries.filter(e => e.id !== id);
    this.save();
  }

  getAll(): MemoryEntry[] {
    return [...this.entries];
  }

  getByType(type: MemoryEntry['type']): MemoryEntry[] {
    return this.entries.filter(e => e.type === type);
  }

  search(query: string): MemoryEntry[] {
    const lower = query.toLowerCase();
    return this.entries.filter(e =>
      e.title.toLowerCase().includes(lower) ||
      e.content.toLowerCase().includes(lower)
    );
  }

  buildMemoryBlock(): string {
    if (this.entries.length === 0) { return ''; }

    const parts = ['## Relevant Memories\n'];
    // Include most recent entries, prioritize feedback
    const sorted = [...this.entries].sort((a, b) => {
      if (a.type === 'feedback' && b.type !== 'feedback') { return -1; }
      if (a.type !== 'feedback' && b.type === 'feedback') { return 1; }
      return b.timestamp - a.timestamp;
    });

    const limited = sorted.slice(0, 10);
    for (const entry of limited) {
      parts.push(`- **[${entry.type}]** ${entry.title}: ${entry.content}`);
    }

    return parts.join('\n');
  }
}
