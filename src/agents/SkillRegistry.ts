import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { SkillDefinition } from './AgentDefinition';

const BUILT_IN_SKILLS: SkillDefinition[] = [
  {
    id: 'explain',
    name: 'Explain',
    description: 'Explain how code works',
    prompt: 'Explain this code in detail. Focus on what it does, how it works, and any important design decisions:\n\n{{input}}',
    mode: 'ask',
    tools: ['read_file', 'grep', 'glob', 'list_files'],
  },
  {
    id: 'review',
    name: 'Code Review',
    description: 'Review code for issues and improvements',
    prompt: 'Review this code for bugs, security issues, performance problems, and style. Provide specific actionable feedback:\n\n{{input}}',
    mode: 'ask',
    tools: ['read_file', 'grep', 'glob', 'list_files'],
  },
  {
    id: 'commit-msg',
    name: 'Commit Message',
    description: 'Generate a commit message for staged changes',
    prompt: 'Analyze the staged git changes and generate a clear, concise commit message following conventional commit format. Run `git diff --staged` to see the changes.\n\n{{input}}',
    mode: 'agent',
  },
  {
    id: 'refactor',
    name: 'Refactor',
    description: 'Refactor code for better quality',
    prompt: 'Refactor the following code to improve readability, maintainability, and adherence to best practices. Preserve existing behavior:\n\n{{input}}',
    mode: 'agent',
  },
  {
    id: 'test-gen',
    name: 'Generate Tests',
    description: 'Generate test cases for code',
    prompt: 'Generate comprehensive test cases for the following code. Include edge cases, error scenarios, and happy path tests:\n\n{{input}}',
    mode: 'agent',
  },
  {
    id: 'fix',
    name: 'Fix Issue',
    description: 'Fix a bug or error',
    prompt: 'Analyze and fix the following issue. Find the root cause, implement a fix, and verify it works:\n\n{{input}}',
    mode: 'agent',
  },
  {
    id: 'doc',
    name: 'Document',
    description: 'Add documentation to code',
    prompt: 'Add clear, helpful documentation to the following code. Include function docs, parameter descriptions, and usage examples where appropriate:\n\n{{input}}',
    mode: 'agent',
  },
];

export class SkillRegistry {
  private skills = new Map<string, SkillDefinition>();

  constructor(private context: vscode.ExtensionContext) {
    this.loadBuiltInSkills();
  }

  private loadBuiltInSkills(): void {
    for (const skill of BUILT_IN_SKILLS) {
      this.skills.set(skill.id, skill);
    }
  }

  loadFromWorkspace(workspaceRoot: string): void {
    const configPath = path.join(workspaceRoot, '.dpl', 'skills.json');
    if (fs.existsSync(configPath)) {
      try {
        const data = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        const skills: SkillDefinition[] = Array.isArray(data) ? data : data.skills || [];
        for (const skill of skills) {
          if (skill.id && skill.name) {
            this.skills.set(skill.id, skill);
          }
        }
      } catch {
        // skip malformed config
      }
    }

    const globalPath = path.join(this.context.globalStorageUri.fsPath, 'skills.json');
    if (fs.existsSync(globalPath)) {
      try {
        const data = JSON.parse(fs.readFileSync(globalPath, 'utf-8'));
        const skills: SkillDefinition[] = Array.isArray(data) ? data : data.skills || [];
        for (const skill of skills) {
          if (skill.id && skill.name) {
            this.skills.set(skill.id, skill);
          }
        }
      } catch {
        // skip malformed config
      }
    }
  }

  get(id: string): SkillDefinition | undefined {
    return this.skills.get(id);
  }

  getAll(): SkillDefinition[] {
    return Array.from(this.skills.values());
  }

  /**
   * Try to match a /command in user input.
   * Returns the skill and the remaining input, or null if no match.
   */
  matchCommand(input: string): { skill: SkillDefinition; userInput: string } | null {
    const match = input.match(/^\/(\S+)\s*([\s\S]*)$/);
    if (!match) { return null; }

    const commandName = match[1];
    const userInput = match[2].trim();

    const skill = this.skills.get(commandName);
    if (!skill) { return null; }

    return { skill, userInput };
  }

  /**
   * Expand a skill's prompt template with the user input.
   */
  expandPrompt(skill: SkillDefinition, userInput: string): string {
    return skill.prompt.replace(/\{\{input\}\}/g, userInput);
  }
}
