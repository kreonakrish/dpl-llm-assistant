import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { ChatHistoryStore } from '../history/ChatHistoryStore';
import { AgentMode, SessionEvent, SessionSummary } from '../types';
import { SessionState, SerializedSessionState } from './SessionState';

interface BackgroundTask {
  taskId: string;
  sessionId: string;
  title: string;
  startedAt: number;
  status: 'running' | 'completed' | 'error';
}

/**
 * Owns the lifecycle of a chat session — which one is active, the in-memory
 * LLM-facing state (SessionState), persistence to disk for rehydration, and
 * the event-stream index used by the UI (ChatHistoryStore).
 *
 * Two persistence lanes, intentionally:
 *   - `ChatHistoryStore` writes one .jsonl per session for UI repaint.
 *   - SessionManager writes `<sessionId>.state.json` for the LLM context so
 *     restoreSession() gives the model its full memory back, not just the UI.
 */
export class SessionManager {
  private currentSessionId: string | undefined;
  private states = new Map<string, SessionState>();
  private backgroundTasks: BackgroundTask[] = [];
  private stateDir: string;

  private _onDidChangeSession = new vscode.EventEmitter<string | undefined>();
  readonly onDidChangeSession = this._onDidChangeSession.event;

  constructor(
    private historyStore: ChatHistoryStore,
    context: vscode.ExtensionContext,
  ) {
    this.stateDir = path.join(context.globalStorageUri.fsPath, 'state');
    if (!fs.existsSync(this.stateDir)) fs.mkdirSync(this.stateDir, { recursive: true });
  }

  get sessionId(): string | undefined {
    return this.currentSessionId;
  }

  getCurrentState(): SessionState | undefined {
    if (!this.currentSessionId) return undefined;
    return this.states.get(this.currentSessionId);
  }

  /** Lazily create state for the current session (or a given sessionId). */
  ensureState(sessionId?: string): SessionState {
    const sid = sessionId || this.currentSessionId;
    if (!sid) throw new Error('No active session.');
    let state = this.states.get(sid);
    if (!state) {
      state = new SessionState(sid);
      this.states.set(sid, state);
    }
    return state;
  }

  startSession(mode: AgentMode, provider: string, model: string): string {
    this.currentSessionId = this.historyStore.createSession(mode, provider, model);
    this.states.set(this.currentSessionId, new SessionState(this.currentSessionId));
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

  /** Serialize the current session's LLM state to disk for future rehydration. */
  persistState(): void {
    const state = this.getCurrentState();
    if (!state) return;
    try {
      const raw = JSON.stringify(state.toJSON());
      fs.writeFileSync(this.stateFilePath(state.sessionId), raw, 'utf-8');
    } catch {
      // best-effort; a write failure shouldn't break the turn
    }
  }

  endSession(): void {
    if (this.currentSessionId) this.persistState();
    this.currentSessionId = undefined;
    this._onDidChangeSession.fire(undefined);
  }

  restoreSession(sessionId: string): SessionEvent[] {
    this.currentSessionId = sessionId;

    // Load (or reconstruct) the LLM-facing state.
    const state = this.loadState(sessionId);
    this.states.set(sessionId, state);

    this._onDidChangeSession.fire(sessionId);
    return this.historyStore.loadSession(sessionId);
  }

  listSessions(): SessionSummary[] {
    return this.historyStore.listSessions();
  }

  deleteSession(sessionId: string): void {
    this.historyStore.deleteSession(sessionId);
    this.states.delete(sessionId);
    const sf = this.stateFilePath(sessionId);
    try { if (fs.existsSync(sf)) fs.unlinkSync(sf); } catch { /* ignore */ }

    if (this.currentSessionId === sessionId) {
      this.currentSessionId = undefined;
      this._onDidChangeSession.fire(undefined);
    }
  }

  // Background task management (unchanged from before)
  startBackgroundTask(sessionId: string, title: string): string {
    const taskId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    this.backgroundTasks.push({ taskId, sessionId, title, startedAt: Date.now(), status: 'running' });
    return taskId;
  }

  completeBackgroundTask(taskId: string, error?: string): void {
    const task = this.backgroundTasks.find(t => t.taskId === taskId);
    if (task) {
      task.status = error ? 'error' : 'completed';
      vscode.window.showInformationMessage(
        error ? `Background task "${task.title}" failed: ${error}` : `Background task "${task.title}" completed.`,
        'View Results',
      ).then(action => {
        if (action === 'View Results') vscode.commands.executeCommand('dpl-assistant.openChat');
      });
    }
  }

  getBackgroundTasks(): BackgroundTask[] {
    return [...this.backgroundTasks];
  }

  dispose(): void {
    this._onDidChangeSession.dispose();
  }

  private stateFilePath(sessionId: string): string {
    return path.join(this.stateDir, `${sessionId}.state.json`);
  }

  /** Load persisted state; if absent, rebuild a best-effort ChatMessage[] from the event log. */
  private loadState(sessionId: string): SessionState {
    const sf = this.stateFilePath(sessionId);
    if (fs.existsSync(sf)) {
      try {
        const raw = JSON.parse(fs.readFileSync(sf, 'utf-8')) as SerializedSessionState;
        return SessionState.fromJSON(raw);
      } catch {
        // fall through to reconstruction
      }
    }
    return this.reconstructStateFromEvents(sessionId);
  }

  private reconstructStateFromEvents(sessionId: string): SessionState {
    const state = new SessionState(sessionId);
    const events = this.historyStore.loadSession(sessionId);

    // Approximate reconstruction: every user event is a user message, every
    // assistant event is an assistant message. Tool calls/results are folded
    // into a single synthesized user "Tool execution results" message per
    // cluster. This won't match the original XML exactly but is adequate for
    // the model to pick up context. New turns will persist properly going forward.
    const toolBuffer: string[] = [];
    for (const ev of events) {
      if (ev.type === 'user' && ev.content) {
        if (toolBuffer.length) {
          state.conversationHistory.push({ role: 'user', content: `Tool execution results:\n\n${toolBuffer.join('\n\n')}` });
          toolBuffer.length = 0;
        }
        state.conversationHistory.push({ role: 'user', content: ev.content });
      } else if (ev.type === 'assistant' && ev.content) {
        if (toolBuffer.length) {
          state.conversationHistory.push({ role: 'user', content: `Tool execution results:\n\n${toolBuffer.join('\n\n')}` });
          toolBuffer.length = 0;
        }
        state.conversationHistory.push({ role: 'assistant', content: ev.content });
        state.turnCount++;
      } else if (ev.type === 'tool_call' && ev.tool) {
        // Nothing to add to history here — the tool_call XML lives inside the
        // assistant message already. We only care about the matching result.
      } else if (ev.type === 'tool_result' && ev.tool) {
        const output = ev.content || '';
        toolBuffer.push(
          `<tool_result>\n<tool>${ev.tool}</tool>\n<status>${ev.success === false ? 'error' : 'success'}</status>\n<output>\n${output}\n</output>\n</tool_result>`,
        );
      }
    }
    if (toolBuffer.length) {
      state.conversationHistory.push({ role: 'user', content: `Tool execution results:\n\n${toolBuffer.join('\n\n')}` });
    }
    return state;
  }
}
