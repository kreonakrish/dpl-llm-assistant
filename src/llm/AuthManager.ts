import * as vscode from 'vscode';

export class AuthManager {
  private static readonly TOKEN_KEY = 'dpl-assistant.bearerToken';

  constructor(private context: vscode.ExtensionContext) {}

  async getToken(): Promise<string> {
    const token = await this.context.secrets.get(AuthManager.TOKEN_KEY);
    if (!token) {
      const action = await vscode.window.showWarningMessage(
        'DPL: No API token configured.',
        'Set Token'
      );
      if (action === 'Set Token') {
        await vscode.commands.executeCommand('dpl-assistant.setToken');
        return (await this.context.secrets.get(AuthManager.TOKEN_KEY)) || '';
      }
      return '';
    }
    return token;
  }

  async setToken(token: string): Promise<void> {
    await this.context.secrets.store(AuthManager.TOKEN_KEY, token);
  }

  async clearToken(): Promise<void> {
    await this.context.secrets.delete(AuthManager.TOKEN_KEY);
  }

  async hasToken(): Promise<boolean> {
    const token = await this.context.secrets.get(AuthManager.TOKEN_KEY);
    return !!token;
  }
}
