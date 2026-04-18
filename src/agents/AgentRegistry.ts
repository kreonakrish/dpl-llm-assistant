import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { AgentDefinition } from './AgentDefinition';

const BUILT_IN_AGENTS: AgentDefinition[] = [
  {
    id: 'default',
    name: 'Default Agent',
    description: 'General-purpose coding assistant',
    systemPrompt: '', // Uses the default system prompt
  },
  {
    id: 'code-reviewer',
    name: 'Code Reviewer',
    description: 'Reviews code for bugs, style, and best practices',
    systemPrompt: `You are a thorough code reviewer. Analyze the code for:
1. Bugs and logical errors
2. Security vulnerabilities
3. Performance issues
4. Code style and readability
5. Best practices violations

Provide specific, actionable feedback with code examples.`,
    tools: ['read_file', 'grep', 'glob', 'list_files'],
  },
  {
    id: 'debugger',
    name: 'Debugger',
    description: 'Analyzes errors, stack traces, and diagnostic info',
    systemPrompt: `You are a debugging expert. When analyzing issues:
1. Read the error message and stack trace carefully
2. Identify the root cause, not just the symptom
3. Read the relevant source files
4. Suggest a targeted fix
5. Explain why the error occurred

Focus on finding the root cause efficiently.`,
  },
];

export class AgentRegistry {
  private agents = new Map<string, AgentDefinition>();

  constructor(private context: vscode.ExtensionContext) {
    this.loadBuiltInAgents();
  }

  private loadBuiltInAgents(): void {
    for (const agent of BUILT_IN_AGENTS) {
      this.agents.set(agent.id, agent);
    }
  }

  loadFromWorkspace(workspaceRoot: string): void {
    const configPath = path.join(workspaceRoot, '.dpl', 'agents.json');
    if (fs.existsSync(configPath)) {
      try {
        const data = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        const agents: AgentDefinition[] = Array.isArray(data) ? data : data.agents || [];
        for (const agent of agents) {
          if (agent.id && agent.name) {
            this.agents.set(agent.id, agent);
          }
        }
      } catch {
        // skip malformed config
      }
    }

    // Also load from global storage
    const globalPath = path.join(this.context.globalStorageUri.fsPath, 'agents.json');
    if (fs.existsSync(globalPath)) {
      try {
        const data = JSON.parse(fs.readFileSync(globalPath, 'utf-8'));
        const agents: AgentDefinition[] = Array.isArray(data) ? data : data.agents || [];
        for (const agent of agents) {
          if (agent.id && agent.name) {
            this.agents.set(agent.id, agent);
          }
        }
      } catch {
        // skip malformed config
      }
    }
  }

  get(id: string): AgentDefinition | undefined {
    return this.agents.get(id);
  }

  getAll(): AgentDefinition[] {
    return Array.from(this.agents.values());
  }

  register(agent: AgentDefinition): void {
    this.agents.set(agent.id, agent);
  }
}
