import * as vscode from 'vscode';

export class LLMSuiteAuth {
  private static readonly TOKEN_KEY = 'dpl-assistant.bearerToken';

  constructor(private context: vscode.ExtensionContext) {}

  async getToken(): Promise<string> {
    const token = await this.context.secrets.get(LLMSuiteAuth.TOKEN_KEY);
    return token || '';
  }

  async setToken(token: string): Promise<void> {
    await this.context.secrets.store(LLMSuiteAuth.TOKEN_KEY, token);
  }

  async clearToken(): Promise<void> {
    await this.context.secrets.delete(LLMSuiteAuth.TOKEN_KEY);
  }

  async hasToken(): Promise<boolean> {
    const token = await this.context.secrets.get(LLMSuiteAuth.TOKEN_KEY);
    return !!token;
  }

  async promptForToken(): Promise<string> {
    const token = await vscode.window.showInputBox({
      prompt: 'Enter your LLM Suite API bearer token',
      password: true,
      placeHolder: 'Bearer token from idanywhere',
    });
    if (token) {
      await this.setToken(token);
      return token;
    }
    return '';
  }
}
