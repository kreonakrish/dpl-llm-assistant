import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { ITool, ToolResult } from './ToolRegistry';
import { DiffProvider } from './DiffProvider';
import { PendingChangesManager } from './PendingChangesManager';

interface SingleEdit {
  old_string: string;
  new_string: string;
}

/**
 * Applies multiple edits to one file atomically.
 *
 * Semantics — same as Claude's / Cursor's multi-edit:
 *   - Each edit's old_string must appear exactly once in the buffer *at the
 *     moment the edit is applied* (i.e. after all prior edits in the same call).
 *   - Edits are applied sequentially in list order against an in-memory buffer.
 *   - If any edit fails (not found, ambiguous, or old_string === new_string),
 *     the whole call is rejected and the file on disk is untouched.
 *   - On success, a single write happens. Dual edits on the same file produce
 *     one pending-change entry (not two), and reject restores the pre-call
 *     original content.
 *
 * Use this whenever you'd otherwise emit 2+ edit_file calls against the same
 * path — it eliminates the read-edit-read-edit-read-edit cycle and avoids
 * "old_string not found" errors from line-shift after earlier edits.
 */
export class FileEditMultiTool implements ITool {
  definition = {
    name: 'edit_file_multi',
    displayName: 'Multi-edit a file',
    category: 'edit' as const,
    description:
      'Apply multiple edits to a single file atomically. Pass `edits` as an array of {old_string, new_string} objects. ' +
      'Each old_string must appear exactly once in the file at the moment its edit is applied (i.e. after any prior ' +
      'edits in the same call). If any edit cannot be applied, the whole call fails and the file is not modified. ' +
      'Prefer this over multiple edit_file calls on the same path in one turn.',
    parameters: {
      path: { type: 'string', description: 'Absolute or workspace-relative file path' },
      edits: {
        type: 'array',
        description:
          'Array of edit objects applied in order. Each item: ' +
          '{"old_string": "<exact text to find — must be unique in the file at the time this edit runs>", ' +
          '"new_string": "<replacement text>"}',
      },
    },
    required: ['path', 'edits'],
  };

  constructor(
    private workspaceRoot: string,
    private diffProvider?: DiffProvider,
    private pendingChanges?: PendingChangesManager,
  ) {}

  async execute(args: Record<string, any>): Promise<ToolResult> {
    const filePath = this.resolvePath(args.path);
    const edits = args.edits;

    if (!Array.isArray(edits) || edits.length === 0) {
      return { tool: 'edit_file_multi', success: false, output: '', error: '`edits` must be a non-empty array of {old_string, new_string} objects.' };
    }

    if (!fs.existsSync(filePath)) {
      return { tool: 'edit_file_multi', success: false, output: '', error: `File not found: ${filePath}` };
    }

    // Validate shape
    for (let i = 0; i < edits.length; i++) {
      const e = edits[i] as SingleEdit;
      if (!e || typeof e.old_string !== 'string' || typeof e.new_string !== 'string') {
        return {
          tool: 'edit_file_multi', success: false, output: '',
          error: `edits[${i}] must be an object with string fields "old_string" and "new_string".`,
        };
      }
      if (e.old_string === e.new_string) {
        return {
          tool: 'edit_file_multi', success: false, output: '',
          error: `edits[${i}]: old_string and new_string are identical — this edit is a no-op.`,
        };
      }
    }

    const originalContent = fs.readFileSync(filePath, 'utf-8');

    // Apply edits against an in-memory buffer. Fail atomically on any mismatch.
    let buffer = originalContent;
    let totalAdded = 0;
    let totalRemoved = 0;
    const perEditStats: string[] = [];

    for (let i = 0; i < edits.length; i++) {
      const { old_string, new_string } = edits[i] as SingleEdit;
      const occurrences = this.countOccurrences(buffer, old_string);

      if (occurrences === 0) {
        return {
          tool: 'edit_file_multi', success: false, output: '',
          error: `edits[${i}]: old_string not found in file (after applying ${i} prior edit${i === 1 ? '' : 's'}). Make sure it matches the buffer at this point exactly, including indentation and any changes from earlier edits in this call.`,
        };
      }
      if (occurrences > 1) {
        return {
          tool: 'edit_file_multi', success: false, output: '',
          error: `edits[${i}]: old_string found ${occurrences} times (after applying ${i} prior edit${i === 1 ? '' : 's'}). Provide more surrounding context so the match is unique.`,
        };
      }

      buffer = buffer.replace(old_string, new_string);
      const oldLines = old_string.split('\n').length;
      const newLines = new_string.split('\n').length;
      totalAdded += newLines;
      totalRemoved += oldLines;
      perEditStats.push(`#${i + 1}: -${oldLines}/+${newLines}`);
    }

    if (buffer === originalContent) {
      // Shouldn't happen given no-op validation above, but defend anyway.
      return { tool: 'edit_file_multi', success: true, output: `No changes applied to ${filePath}.` };
    }

    // Preserve pre-turn original if this file was already touched in the same turn.
    const backupContent = this.pendingChanges?.get(filePath)?.originalContent ?? originalContent;

    fs.writeFileSync(filePath, buffer, 'utf-8');

    if (this.pendingChanges) {
      this.pendingChanges.register(
        filePath,
        backupContent,
        true,
        'edit',
        'edit_file_multi',
        totalAdded,
        totalRemoved,
      );
    }

    try {
      if (this.diffProvider) {
        await this.diffProvider.showDiff(filePath, backupContent, `edit_file_multi (${edits.length} edits)`);
      }
    } catch { /* non-critical */ }

    return {
      tool: 'edit_file_multi',
      success: true,
      output: `Applied ${edits.length} edit${edits.length === 1 ? '' : 's'} to ${filePath} [${perEditStats.join(', ')}]. [STATS:${filePath}:+${totalAdded}:-${totalRemoved}]`,
    };
  }

  private countOccurrences(haystack: string, needle: string): number {
    if (needle.length === 0) return 0;
    let count = 0;
    let idx = 0;
    while ((idx = haystack.indexOf(needle, idx)) !== -1) {
      count++;
      idx += needle.length;
    }
    return count;
  }

  private resolvePath(p: string): string {
    if (path.isAbsolute(p)) return p;
    const root = this.workspaceRoot || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
    return path.join(root, p);
  }
}
