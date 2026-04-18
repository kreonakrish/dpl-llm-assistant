import { ChatMessage } from '../types';

export type PlanStepStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';

export interface PlanStep {
  text: string;
  status: PlanStepStatus;
}

export interface Plan {
  steps: PlanStep[];
  updatedAt: number;
}

/**
 * Per-session orchestrator state that persists across turns.
 * Kept in memory while the session is active and serialized to
 * `<sessionId>.state.json` between turns so that restoreSession()
 * can rehydrate the full LLM context, not just the UI.
 */
export class SessionState {
  /** The full LLM conversation: system + user + assistant (with tool-call XML) + user (with tool results). */
  conversationHistory: ChatMessage[] = [];

  /** Running todo plan that the agent maintains via plan_set / plan_update_step. */
  plan: Plan = { steps: [], updatedAt: 0 };

  /** Number of user→assistant cycles completed in this session. */
  turnCount = 0;

  /** Number of times the compactor has run on this session. */
  compactionCount = 0;

  constructor(public readonly sessionId: string) {}

  toJSON(): SerializedSessionState {
    return {
      sessionId: this.sessionId,
      conversationHistory: this.conversationHistory,
      plan: this.plan,
      turnCount: this.turnCount,
      compactionCount: this.compactionCount,
    };
  }

  static fromJSON(raw: SerializedSessionState): SessionState {
    const s = new SessionState(raw.sessionId);
    s.conversationHistory = Array.isArray(raw.conversationHistory) ? raw.conversationHistory : [];
    s.plan = raw.plan || { steps: [], updatedAt: 0 };
    s.turnCount = raw.turnCount || 0;
    s.compactionCount = raw.compactionCount || 0;
    return s;
  }
}

export interface SerializedSessionState {
  sessionId: string;
  conversationHistory: ChatMessage[];
  plan: Plan;
  turnCount: number;
  compactionCount: number;
}
