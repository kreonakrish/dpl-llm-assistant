import * as fs from 'fs';
import * as path from 'path';
import { ITool, ToolResult } from './ToolRegistry';

export class FileEditTool implements ITool {
  definition = {
    name: 'edit_file',
    description: 'Edit a file by replacing an exact string match with new content. The old_string must appear exactly once in the file. For creating new files, use write_file instead.',
    parameters: {
      path: { type: 'string', description: 'Absolute or workspace-relative file path' },
      old_string: { type: 'string', description: 'The exact string to find and replace (must be unique in the file)' },
      new_string: { type: 'string', description: 'The replacement string' },
    },
    required: ['path', 'old_string', 'new_string'],
  };

  constructor(private workspaceRoot: string) {}

  async execute(args: Record<string, any>): Promise<ToolResult> {
    const filePath = this.resolvePath(args.path);
    const oldString = args.old_string;
    const newString = args.new_string;

    if (!fs.existsSync(filePath)) {
      return { tool: 'edit_file', success: false, output: '', error: `File not found: ${filePath}` };
    }

    const content = fs.readFileSync(filePath, 'utf-8');
    const occurrences = content.split(oldString).length - 1;

    if (occurrences === 0) {
      return {
        tool: 'edit_file',
        success: false,
        output: '',
        error: `old_string not found in ${filePath}. Make sure it matches exactly (including whitespace and indentation).`,
      };
    }

    if (occurrences > 1) {
      return {
        tool: 'edit_file',
        success: false,
        output: '',
        error: `old_string found ${occurrences} times in ${filePath}. It must be unique — provide more surrounding context.`,
      };
    }

    const newContent = content.replace(oldString, newString);
    fs.writeFileSync(filePath, newContent, 'utf-8');

    // Show a small diff context
    const oldLines = oldString.split('\n').length;
    const newLines = newString.split('\n').length;

    return {
      tool: 'edit_file',
      success: true,
      output: `Edited ${filePath}: replaced ${oldLines} line(s) with ${newLines} line(s).`,
    };
  }

  private resolvePath(p: string): string {
    if (path.isAbsolute(p)) { return p; }
    return path.join(this.workspaceRoot, p);
  }
}
