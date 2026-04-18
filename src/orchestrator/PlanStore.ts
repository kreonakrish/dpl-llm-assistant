import * as vscode from 'vscode';
import { Plan, PlanStep, PlanStepStatus, SessionState } from './SessionState';

type Listener = (sessionId: string, plan: Plan) => void;

/**
 * Central store for per-session plans.
 *
 * The orchestrator calls `setActiveSession(state)` before tool execution so
 * that plan_set / plan_update_step tools mutate the right session's plan.
 * UI listeners get notified of changes via `onChange`.
 */
export class PlanStore {
  private active?: SessionState;
  private listeners: Listener[] = [];

  setActiveSession(state?: SessionState): void {
    this.active = state;
  }

  getActive(): Plan | undefined {
    return this.active?.plan;
  }

  setPlan(steps: string[]): Plan {
    if (!this.active) throw new Error('No active session. Start a chat first.');
    this.active.plan = {
      steps: steps.map(s => ({ text: String(s || '').trim(), status: 'pending' as PlanStepStatus }))
        .filter(s => s.text.length > 0),
      updatedAt: Date.now(),
    };
    this.notify();
    return this.active.plan;
  }

  updateStep(index: number, status: PlanStepStatus, newText?: string): Plan {
    if (!this.active) throw new Error('No active session.');
    const plan = this.active.plan;
    // Model emits 1-based indices
    const i = index - 1;
    if (i < 0 || i >= plan.steps.length) {
      throw new Error(`Step index out of range: got ${index}, plan has ${plan.steps.length} step(s).`);
    }
    plan.steps[i].status = status;
    if (typeof newText === 'string' && newText.trim()) plan.steps[i].text = newText.trim();
    plan.updatedAt = Date.now();
    this.notify();
    return plan;
  }

  clear(): void {
    if (!this.active) return;
    this.active.plan = { steps: [], updatedAt: Date.now() };
    this.notify();
  }

  onChange(listener: Listener): vscode.Disposable {
    this.listeners.push(listener);
    return { dispose: () => { this.listeners = this.listeners.filter(l => l !== listener); } };
  }

  private notify(): void {
    if (!this.active) return;
    const sid = this.active.sessionId;
    const plan = this.active.plan;
    for (const l of this.listeners) {
      try { l(sid, plan); } catch { /* ignore */ }
    }
  }
}

export function summarizePlan(plan: Plan): string {
  if (!plan.steps.length) return '';
  const done = plan.steps.filter(s => s.status === 'completed').length;
  return `${done}/${plan.steps.length} steps complete`;
}

export function formatPlanForPrompt(plan: Plan): string {
  if (!plan.steps.length) return '';
  const glyph: Record<PlanStep['status'], string> = {
    pending: '[ ]',
    in_progress: '[>]',
    completed: '[x]',
    cancelled: '[-]',
  };
  return 'Current plan:\n' + plan.steps.map((s, i) => `${glyph[s.status]} ${i + 1}. ${s.text}`).join('\n');
}
