import * as fs from 'fs';
import { IContextProvider, ContextContent } from './IContextProvider';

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

export interface ExternalContext {
  type: 'external';
  providerType: string;
  reference: string;
  label: string;
  content?: string;
}

export type ContextItem = FileContext | SelectionContext | ExternalContext;

export class ContextManager {
  private items: ContextItem[] = [];
  private providers = new Map<string, IContextProvider>();

  registerProvider(provider: IContextProvider): void {
    this.providers.set(provider.type, provider);
  }

  getProvider(type: string): IContextProvider | undefined {
    return this.providers.get(type);
  }

  getProviders(): IContextProvider[] {
    return Array.from(this.providers.values());
  }

  addFile(filePath: string): void {
    if (this.items.some(i => i.type === 'file' && i.path === filePath)) { return; }
    this.items.push({ type: 'file', path: filePath });
  }

  addSelection(filePath: string, startLine: number, content: string): void {
    this.items.push({ type: 'selection', path: filePath, startLine, content });
  }

  async addExternal(providerType: string, reference: string): Promise<void> {
    const provider = this.providers.get(providerType);
    if (!provider) {
      throw new Error(`Unknown context provider: ${providerType}`);
    }
    if (!provider.validate(reference)) {
      throw new Error(`Invalid reference for ${providerType}: ${reference}`);
    }

    const fetched = await provider.fetch(reference);
    this.items.push({
      type: 'external',
      providerType,
      reference,
      label: fetched.label,
      content: fetched.content,
    });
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
          const truncated = lines.length > 300
            ? lines.slice(0, 300).join('\n') + `\n... (truncated, ${lines.length} total lines)`
            : content;
          parts.push(`### File: ${item.path}\n\`\`\`\n${truncated}\n\`\`\`\n`);
        } catch {
          parts.push(`### File: ${item.path}\n(could not read file)\n`);
        }
      } else if (item.type === 'selection') {
        parts.push(`### Selection from ${item.path}:${item.startLine}\n\`\`\`\n${item.content}\n\`\`\`\n`);
      } else if (item.type === 'external') {
        parts.push(`### ${item.providerType}: ${item.label}\n\`\`\`\n${item.content || '(no content)'}\n\`\`\`\n`);
      }
    }

    return parts.join('\n');
  }
}
