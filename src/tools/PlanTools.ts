import { ITool, ToolResult } from './ToolRegistry';
import { PlanStore } from '../orchestrator/PlanStore';
import { PlanStepStatus } from '../orchestrator/SessionState';

const STATUSES: ReadonlyArray<PlanStepStatus> = ['pending', 'in_progress', 'completed', 'cancelled'];

/**
 * Create or replace the task plan for the current session.
 * Emits a stable, human-readable plan that is rendered as a live checklist
 * in the chat UI and included in the system prompt on subsequent turns.
 */
export class PlanSetTool implements ITool {
  definition = {
    name: 'plan_set',
    displayName: 'Create plan',
    category: 'todo' as const,
    description:
      'Create or replace the task plan for this session. Use at the start of any non-trivial request to outline ' +
      'what you intend to do, then call plan_update_step as you progress. Pass `steps` as an array of step description ' +
      'strings. Each step starts as "pending". Keep steps outcome-oriented (e.g. "Add retry to HTTP client", not "Open file.ts").',
    parameters: {
      steps: { type: 'array', description: 'Array of step description strings (plain text, no numbering).' },
    },
    required: ['steps'],
  };

  constructor(private planStore: PlanStore) {}

  async execute(args: Record<string, any>): Promise<ToolResult> {
    const raw = args.steps;
    if (!Array.isArray(raw)) {
      return { tool: 'plan_set', success: false, output: '', error: '`steps` must be an array of strings.' };
    }
    try {
      const plan = this.planStore.setPlan(raw.map(s => String(s)));
      if (plan.steps.length === 0) {
        return { tool: 'plan_set', success: false, output: '', error: 'No valid steps provided.' };
      }
      const summary = plan.steps.map((s, i) => `${i + 1}. [ ] ${s.text}`).join('\n');
      return { tool: 'plan_set', success: true, output: `Plan created with ${plan.steps.length} step(s):\n${summary}` };
    } catch (err: any) {
      return { tool: 'plan_set', success: false, output: '', error: err.message };
    }
  }
}

/**
 * Update the status of a specific plan step. Call this as you progress:
 * start work → in_progress, finish → completed. Use cancelled if a step
 * becomes unnecessary.
 */
export class PlanUpdateStepTool implements ITool {
  definition = {
    name: 'plan_update_step',
    displayName: 'Update plan step',
    category: 'todo' as const,
    description:
      'Update a plan step. `index` is 1-based. `status` must be one of: pending, in_progress, completed, cancelled. ' +
      'Optional `text` replaces the step description. Call this whenever the state of a step changes so the user sees ' +
      'live progress. Only one step should be in_progress at a time.',
    parameters: {
      index: { type: 'number', description: '1-based step index.' },
      status: { type: 'string', description: 'New status: pending | in_progress | completed | cancelled' },
      text: { type: 'string', description: 'Optional new step description.' },
    },
    required: ['index', 'status'],
  };

  constructor(private planStore: PlanStore) {}

  async execute(args: Record<string, any>): Promise<ToolResult> {
    const index = Number(args.index);
    const status = String(args.status || '').trim() as PlanStepStatus;
    const text = typeof args.text === 'string' ? args.text : undefined;

    if (!Number.isFinite(index) || index < 1) {
      return { tool: 'plan_update_step', success: false, output: '', error: '`index` must be a 1-based positive integer.' };
    }
    if (!STATUSES.includes(status)) {
      return {
        tool: 'plan_update_step', success: false, output: '',
        error: `\`status\` must be one of: ${STATUSES.join(', ')}. Got: "${status}".`,
      };
    }

    try {
      const plan = this.planStore.updateStep(index, status, text);
      const step = plan.steps[index - 1];
      return {
        tool: 'plan_update_step',
        success: true,
        output: `Step ${index} → ${status}: ${step.text}`,
      };
    } catch (err: any) {
      return { tool: 'plan_update_step', success: false, output: '', error: err.message };
    }
  }
}
