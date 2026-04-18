import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { DiffProvider } from './DiffProvider';

export type PendingChangeKind = 'edit' | 'create' | 'overwrite';

export interface PendingChange {
  filePath: string;
  originalContent: string;
  originalExisted: boolean;
  kind: PendingChangeKind;
  tool: string;
  added: number;
  removed: number;
  timestamp: number;
}

export interface PendingChangeSummary {
  filePath: string;
  fileName: string;
  relPath: string;
  kind: PendingChangeKind;
  tool: string;
  added: number;
  removed: number;
}

type Listener = (changes: PendingChangeSummary[]) => void;

/**
 * Tracks file changes made by tools during a turn so the user can
 * review, accept, or reject them as a group after the agent finishes.
 *
 * Files are written to disk immediately (so the LLM can verify its work),
 * but the original content is held in memory. Reject restores the original;
 * accept discards the backup.
 */
export class PendingChangesManager {
  private changes = new Map<string, PendingChange>();
  private listeners: Listener[] = [];

  constructor(
    private workspaceRoot: string,
    private diffProvider?: DiffProvider,
  ) {}

  /**
   * Record that a file is about to change, capturing the original content.
   * If a change for this file already exists in the current batch, the
   * original content is preserved (so multiple edits collapse into one
   * pending change).
   */
  register(filePath: string, originalContent: string, originalExisted: boolean, kind: PendingChangeKind, tool: string, added: number, removed: number): void {
    const key = this.normalize(filePath);
    const existing = this.changes.get(key);
    if (existing) {
      existing.added += added;
      existing.removed += removed;
      existing.tool = tool;
      existing.kind = existing.kind === 'create' ? 'create' : kind;
      existing.timestamp = Date.now();
    } else {
      this.changes.set(key, {
        filePath,
        originalContent,
        originalExisted,
        kind,
        tool,
        added,
        removed,
        timestamp: Date.now(),
      });
    }
    this.notify();
  }

  list(): PendingChangeSummary[] {
    return Array.from(this.changes.values())
      .sort((a, b) => a.timestamp - b.timestamp)
      .map(c => this.summarize(c));
  }

  count(): number {
    return this.changes.size;
  }

  has(filePath: string): boolean {
    return this.changes.has(this.normalize(filePath));
  }

  get(filePath: string): PendingChange | undefined {
    return this.changes.get(this.normalize(filePath));
  }

  onChange(listener: Listener): vscode.Disposable {
    this.listeners.push(listener);
    return { dispose: () => { this.listeners = this.listeners.filter(l => l !== listener); } };
  }

  /**
   * Accept a single pending change — simply drop the backup.
   */
  accept(filePath: string): boolean {
    const key = this.normalize(filePath);
    const ok = this.changes.delete(key);
    if (ok) this.notify();
    return ok;
  }

  acceptAll(): number {
    const n = this.changes.size;
    this.changes.clear();
    this.notify();
    return n;
  }

  /**
   * Reject a single pending change — restore the original content (or
   * delete the file if it was newly created).
   */
  async reject(filePath: string): Promise<boolean> {
    const key = this.normalize(filePath);
    const change = this.changes.get(key);
    if (!change) return false;

    try {
      if (!change.originalExisted) {
        if (fs.existsSync(change.filePath)) {
          fs.unlinkSync(change.filePath);
        }
      } else {
        fs.writeFileSync(change.filePath, change.originalContent, 'utf-8');
      }
      this.changes.delete(key);
      this.notify();
      return true;
    } catch (err: any) {
      vscode.window.showErrorMessage(`Failed to reject change for ${change.filePath}: ${err.message}`);
      return false;
    }
  }

  async rejectAll(): Promise<number> {
    const keys = Array.from(this.changes.keys());
    let n = 0;
    for (const key of keys) {
      const change = this.changes.get(key)!;
      try {
        if (!change.originalExisted) {
          if (fs.existsSync(change.filePath)) fs.unlinkSync(change.filePath);
        } else {
          fs.writeFileSync(change.filePath, change.originalContent, 'utf-8');
        }
        this.changes.delete(key);
        n++;
      } catch {
        // continue with others
      }
    }
    this.notify();
    return n;
  }

  async showDiff(filePath: string): Promise<void> {
    const key = this.normalize(filePath);
    const change = this.changes.get(key);
    if (!change) {
      // no pending change — open the file
      try {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
        await vscode.window.showTextDocument(doc, { preview: true });
      } catch { /* ignore */ }
      return;
    }
    if (this.diffProvider) {
      if (change.originalExisted) {
        await this.diffProvider.showDiff(change.filePath, change.originalContent, change.tool);
      } else {
        await this.diffProvider.showNewFile(change.filePath);
      }
    }
  }

  /**
   * Clear all tracked changes without restoring files. Call this when
   * starting a fresh turn and you want to treat previously-staged
   * changes as accepted.
   */
  clearSilent(): void {
    this.changes.clear();
    this.notify();
  }

  private normalize(filePath: string): string {
    return path.resolve(filePath).replace(/\\/g, '/').toLowerCase();
  }

  private summarize(c: PendingChange): PendingChangeSummary {
    const rel = this.workspaceRoot
      ? path.relative(this.workspaceRoot, c.filePath).replace(/\\/g, '/') || c.filePath
      : c.filePath;
    return {
      filePath: c.filePath,
      fileName: path.basename(c.filePath),
      relPath: rel,
      kind: c.kind,
      tool: c.tool,
      added: c.added,
      removed: c.removed,
    };
  }

  private notify(): void {
    const snap = this.list();
    for (const l of this.listeners) {
      try { l(snap); } catch { /* ignore */ }
    }
  }
}
