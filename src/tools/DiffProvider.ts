import * as vscode from 'vscode';

/**
 * Provides "before" content for diff views.
 * Registers a virtual document scheme so VS Code can show clean diffs.
 */
export class DiffProvider implements vscode.TextDocumentContentProvider {
  private static readonly SCHEME = 'dpl-diff';
  private contents = new Map<string, string>();
  private _onDidChange = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this._onDidChange.event;

  static register(context: vscode.ExtensionContext): DiffProvider {
    const provider = new DiffProvider();
    context.subscriptions.push(
      vscode.workspace.registerTextDocumentContentProvider(DiffProvider.SCHEME, provider),
    );
    return provider;
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.contents.get(uri.path) || '';
  }

  /**
   * Show a diff between original content and the current file on disk.
   * Returns a disposable "Accept" action.
   */
  async showDiff(filePath: string, originalContent: string, label?: string): Promise<void> {
    const fileName = filePath.replace(/\\/g, '/').split('/').pop() || filePath;
    const key = filePath.replace(/\\/g, '/');

    // Store original content for the virtual document
    this.contents.set(key, originalContent);

    const originalUri = vscode.Uri.parse(`${DiffProvider.SCHEME}:${key}`);
    const modifiedUri = vscode.Uri.file(filePath);

    this._onDidChange.fire(originalUri);

    await vscode.commands.executeCommand('vscode.diff',
      originalUri,
      modifiedUri,
      `${fileName} — ${label || 'DPL Change'}`,
      { preview: true, preserveFocus: true },
    );
  }

  /**
   * Show a new file (no original) in the editor.
   */
  async showNewFile(filePath: string): Promise<void> {
    const uri = vscode.Uri.file(filePath);
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: true });
  }
}
