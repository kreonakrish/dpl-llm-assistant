import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { ITool, ToolResult } from './ToolRegistry';
import { DiffProvider } from './DiffProvider';

export class FileEditTool implements ITool {
  definition = {
    name: 'edit_file',
    description: 'Edit a file by replacing an exact string match with new content. The old_string must appear exactly once in the file.',
    parameters: {
      path: { type: 'string', description: 'Absolute or workspace-relative file path' },
      old_string: { type: 'string', description: 'The exact string to find and replace (must be unique in the file)' },
      new_string: { type: 'string', description: 'The replacement string' },
    },
    required: ['path', 'old_string', 'new_string'],
  };

  constructor(private workspaceRoot: string, private diffProvider?: DiffProvider) {}

  async execute(args: Record<string, any>): Promise<ToolResult> {
    const filePath = this.resolvePath(args.path);
    const oldString = args.old_string;
    const newString = args.new_string;

    if (!fs.existsSync(filePath)) {
      return { tool: 'edit_file', success: false, output: '', error: `File not found: ${filePath}` };
    }

    const originalContent = fs.readFileSync(filePath, 'utf-8');
    const occurrences = originalContent.split(oldString).length - 1;

    if (occurrences === 0) {
      return { tool: 'edit_file', success: false, output: '', error: `old_string not found in ${filePath}. Make sure it matches exactly.` };
    }
    if (occurrences > 1) {
      return { tool: 'edit_file', success: false, output: '', error: `old_string found ${occurrences} times. Provide more context to make it unique.` };
    }

    const newContent = originalContent.replace(oldString, newString);
    fs.writeFileSync(filePath, newContent, 'utf-8');

    const oldLines = oldString.split('\n').length;
    const newLines = newString.split('\n').length;

    // Show diff
    try {
      if (this.diffProvider) {
        await this.diffProvider.showDiff(filePath, originalContent, 'edit_file');
      }
    } catch { /* non-critical */ }

    const added = newLines;
    const removed = oldLines;
    return { tool: 'edit_file', success: true, output: `Edited ${filePath}: replaced ${oldLines} line(s) with ${newLines} line(s). [STATS:${filePath}:+${added}:-${removed}]` };
  }

  private resolvePath(p: string): string {
    if (path.isAbsolute(p)) return p;
    const root = this.workspaceRoot || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
    return path.join(root, p);
  }
}
