import { exec } from 'child_process';
import { ITool, ToolResult } from './ToolRegistry';

export class BashTool implements ITool {
  definition = {
    name: 'bash',
    displayName: 'Run shell commands',
    category: 'execute' as const,
    description: 'Execute a shell command and return its output. Use for build, test, git, and other system commands. Commands run in the workspace root.',
    parameters: {
      command: { type: 'string', description: 'The shell command to execute' },
      timeout: { type: 'number', description: 'Timeout in milliseconds. Default: 30000' },
    },
    required: ['command'],
  };

  constructor(private workspaceRoot: string) {}

  async execute(args: Record<string, any>): Promise<ToolResult> {
    const command = args.command;
    const timeout = args.timeout || 30000;

    // Block dangerous commands
    const blocked = ['rm -rf /', 'format ', 'del /s /q', ':(){', 'mkfs'];
    for (const pattern of blocked) {
      if (command.includes(pattern)) {
        return {
          tool: 'bash',
          success: false,
          output: '',
          error: `Command blocked for safety: contains "${pattern}"`,
        };
      }
    }

    return new Promise((resolve) => {
      exec(command, {
        cwd: this.workspaceRoot,
        timeout,
        maxBuffer: 1024 * 1024,
        shell: process.platform === 'win32' ? 'cmd.exe' : '/bin/bash',
      }, (error, stdout, stderr) => {
        const output = [
          stdout ? `stdout:\n${stdout.slice(0, 10000)}` : '',
          stderr ? `stderr:\n${stderr.slice(0, 5000)}` : '',
        ].filter(Boolean).join('\n\n');

        if (error && error.killed) {
          resolve({ tool: 'bash', success: false, output, error: `Command timed out after ${timeout}ms` });
        } else if (error) {
          resolve({ tool: 'bash', success: false, output, error: `Exit code ${error.code}: ${error.message}` });
        } else {
          resolve({ tool: 'bash', success: true, output: output || '(no output)' });
        }
      });
    });
  }
}
