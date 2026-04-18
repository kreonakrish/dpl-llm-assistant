import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { SessionEvent, SessionSummary, AgentMode } from '../types';

export class ChatHistoryStore {
  private historyDir: string;
  private indexPath: string;
  private index: SessionSummary[] = [];

  constructor(private context: vscode.ExtensionContext) {
    this.historyDir = path.join(context.globalStorageUri.fsPath, 'history');
    this.indexPath = path.join(this.historyDir, 'index.json');
    this.ensureDir();
    this.loadIndex();
  }

  private ensureDir(): void {
    if (!fs.existsSync(this.historyDir)) {
      fs.mkdirSync(this.historyDir, { recursive: true });
    }
  }

  private loadIndex(): void {
    if (fs.existsSync(this.indexPath)) {
      try {
        this.index = JSON.parse(fs.readFileSync(this.indexPath, 'utf-8'));
      } catch {
        this.index = [];
      }
    }
  }

  private saveIndex(): void {
    fs.writeFileSync(this.indexPath, JSON.stringify(this.index, null, 2), 'utf-8');
  }

  private sessionFilePath(sessionId: string): string {
    return path.join(this.historyDir, `${sessionId}.jsonl`);
  }

  createSession(mode: AgentMode, provider: string, model: string): string {
    const sessionId = this.generateId();
    const now = Date.now();

    const summary: SessionSummary = {
      sessionId,
      title: 'New Chat',
      mode,
      provider,
      model,
      created: now,
      lastUpdated: now,
      messageCount: 0,
    };

    this.index.unshift(summary);
    this.saveIndex();

    // Write initial meta event
    const metaEvent: SessionEvent = {
      ts: now,
      type: 'meta',
      sessionId,
      mode,
      provider,
      model,
    };
    fs.writeFileSync(this.sessionFilePath(sessionId), JSON.stringify(metaEvent) + '\n', 'utf-8');

    return sessionId;
  }

  appendEvent(sessionId: string, event: SessionEvent): void {
    const filePath = this.sessionFilePath(sessionId);
    fs.appendFileSync(filePath, JSON.stringify(event) + '\n', 'utf-8');

    // Update index
    const entry = this.index.find(s => s.sessionId === sessionId);
    if (entry) {
      entry.lastUpdated = event.ts;
      if (event.type === 'user' || event.type === 'assistant') {
        entry.messageCount++;
      }
      // Auto-title from first user message
      if (event.type === 'user' && entry.title === 'New Chat' && event.content) {
        entry.title = event.content.slice(0, 60).replace(/\n/g, ' ');
        if (event.content.length > 60) { entry.title += '...'; }
      }
      this.saveIndex();
    }
  }

  listSessions(): SessionSummary[] {
    return [...this.index];
  }

  loadSession(sessionId: string): SessionEvent[] {
    const filePath = this.sessionFilePath(sessionId);
    if (!fs.existsSync(filePath)) { return []; }

    const content = fs.readFileSync(filePath, 'utf-8');
    const lines = content.trim().split('\n').filter(Boolean);
    const events: SessionEvent[] = [];

    for (const line of lines) {
      try {
        events.push(JSON.parse(line));
      } catch {
        // skip malformed lines
      }
    }

    return events;
  }

  deleteSession(sessionId: string): void {
    this.index = this.index.filter(s => s.sessionId !== sessionId);
    this.saveIndex();

    const filePath = this.sessionFilePath(sessionId);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }

  updateTitle(sessionId: string, title: string): void {
    const entry = this.index.find(s => s.sessionId === sessionId);
    if (entry) {
      entry.title = title;
      this.saveIndex();
    }
  }

  private generateId(): string {
    const now = new Date();
    const datePart = now.toISOString().slice(0, 19).replace(/[T:]/g, '-');
    const rand = Math.random().toString(36).slice(2, 8);
    return `${datePart}-${rand}`;
  }
}
