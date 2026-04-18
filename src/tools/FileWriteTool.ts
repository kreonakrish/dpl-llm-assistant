import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { ITool, ToolResult } from './ToolRegistry';
import { DiffProvider } from './DiffProvider';
import { PendingChangesManager } from './PendingChangesManager';

export class FileWriteTool implements ITool {
  definition = {
    name: 'write_file',
    displayName: 'Write / create files',
    category: 'edit' as const,
    description: 'Create a new file or completely overwrite an existing file with new content.',
    parameters: {
      path: { type: 'string', description: 'Absolute or workspace-relative file path' },
      content: { type: 'string', description: 'The full content to write to the file' },
    },
    required: ['path', 'content'],
  };

  constructor(
    private workspaceRoot: string,
    private diffProvider?: DiffProvider,
    private pendingChanges?: PendingChangesManager,
  ) {}

  async execute(args: Record<string, any>): Promise<ToolResult> {
    const filePath = this.resolvePath(args.path);
    const content = args.content;

    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const existed = fs.existsSync(filePath);
    const originalContent = existed ? fs.readFileSync(filePath, 'utf-8') : '';

    // If a prior pending change already exists for this file, preserve
    // its original content / existence (so reject returns fully to square one).
    const prior = this.pendingChanges?.get(filePath);
    const backupContent = prior ? prior.originalContent : originalContent;
    const backupExisted = prior ? prior.originalExisted : existed;

    fs.writeFileSync(filePath, content, 'utf-8');

    const newLines = content.split('\n').length;
    const oldLines = existed ? originalContent.split('\n').length : 0;
    const added = newLines;
    const removed = existed ? oldLines : 0;
    const action = existed ? 'Overwrote' : 'Created';

    if (this.pendingChanges) {
      this.pendingChanges.register(
        filePath,
        backupContent,
        backupExisted,
        backupExisted ? 'overwrite' : 'create',
        'write_file',
        added,
        removed,
      );
    }

    // Show in editor
    try {
      if (this.diffProvider) {
        if (backupExisted && backupContent !== content) {
          await this.diffProvider.showDiff(filePath, backupContent, 'write_file');
        } else {
          await this.diffProvider.showNewFile(filePath);
        }
      }
    } catch { /* non-critical */ }

    return { tool: 'write_file', success: true, output: `${action} ${filePath} (${newLines} lines). [STATS:${filePath}:+${added}:-${removed}]` };
  }

  private resolvePath(p: string): string {
    if (path.isAbsolute(p)) return p;
    const root = this.workspaceRoot || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
    return path.join(root, p);
  }
}
