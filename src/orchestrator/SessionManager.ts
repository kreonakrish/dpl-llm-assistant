import * as vscode from 'vscode';
import { ChatHistoryStore } from '../history/ChatHistoryStore';
import { AgentMode, SessionEvent, SessionSummary } from '../types';

interface BackgroundTask {
  taskId: string;
  sessionId: string;
  title: string;
  startedAt: number;
  status: 'running' | 'completed' | 'error';
}

export class SessionManager {
  private currentSessionId: string | undefined;
  private backgroundTasks: BackgroundTask[] = [];

  private _onDidChangeSession = new vscode.EventEmitter<string | undefined>();
  readonly onDidChangeSession = this._onDidChangeSession.event;

  constructor(private historyStore: ChatHistoryStore) {}

  get sessionId(): string | undefined {
    return this.currentSessionId;
  }

  startSession(mode: AgentMode, provider: string, model: string): string {
    this.currentSessionId = this.historyStore.createSession(mode, provider, model);
    this._onDidChangeSession.fire(this.currentSessionId);
    return this.currentSessionId;
  }

  recordEvent(event: Omit<SessionEvent, 'ts'>): void {
    if (!this.currentSessionId) { return; }
    this.historyStore.appendEvent(this.currentSessionId, {
      ...event,
      ts: Date.now(),
    });
  }

  endSession(): void {
    this.currentSessionId = undefined;
    this._onDidChangeSession.fire(undefined);
  }

  restoreSession(sessionId: string): SessionEvent[] {
    this.currentSessionId = sessionId;
    this._onDidChangeSession.fire(sessionId);
    return this.historyStore.loadSession(sessionId);
  }

  listSessions(): SessionSummary[] {
    return this.historyStore.listSessions();
  }

  deleteSession(sessionId: string): void {
    this.historyStore.deleteSession(sessionId);
    if (this.currentSessionId === sessionId) {
      this.currentSessionId = undefined;
      this._onDidChangeSession.fire(undefined);
    }
  }

  // Background task management
  startBackgroundTask(sessionId: string, title: string): string {
    const taskId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    this.backgroundTasks.push({
      taskId,
      sessionId,
      title,
      startedAt: Date.now(),
      status: 'running',
    });
    return taskId;
  }

  completeBackgroundTask(taskId: string, error?: string): void {
    const task = this.backgroundTasks.find(t => t.taskId === taskId);
    if (task) {
      task.status = error ? 'error' : 'completed';
      vscode.window.showInformationMessage(
        error
          ? `Background task "${task.title}" failed: ${error}`
          : `Background task "${task.title}" completed.`,
        'View Results',
      ).then(action => {
        if (action === 'View Results') {
          vscode.commands.executeCommand('dpl-assistant.openChat');
        }
      });
    }
  }

  getBackgroundTasks(): BackgroundTask[] {
    return [...this.backgroundTasks];
  }

  dispose(): void {
    this._onDidChangeSession.dispose();
  }
}
