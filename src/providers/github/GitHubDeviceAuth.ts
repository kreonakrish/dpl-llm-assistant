import * as vscode from 'vscode';
import { httpFetch } from '../../util/httpFetch';

interface DeviceCodeResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
}

interface CopilotToken {
  token: string;
  expires_at: number;
}

type AuthSource = 'vscode' | 'device';

export class GitHubDeviceAuth {
  private static readonly OAUTH_TOKEN_KEY = 'dpl-assistant.github.oauthToken';
  private static readonly AUTH_SOURCE_KEY = 'dpl-assistant.github.authSource';
  private static readonly DEFAULT_CLIENT_ID = 'Iv1.b507a08c87ecfe98'; // VS Code GitHub Auth client ID
  private static readonly VSCODE_AUTH_SCOPES = ['read:user'];

  private copilotToken?: CopilotToken;

  constructor(private context: vscode.ExtensionContext) {
    // Invalidate our cached Copilot token if the user signs out of GitHub in VS Code —
    // otherwise we'd keep using a token derived from a revoked OAuth session.
    context.subscriptions.push(
      vscode.authentication.onDidChangeSessions(async (e) => {
        if (e.provider.id !== 'github') return;
        const source = await this.context.secrets.get(GitHubDeviceAuth.AUTH_SOURCE_KEY);
        if (source === 'vscode') this.copilotToken = undefined;
      }),
    );
  }

  private getClientId(): string {
    const config = vscode.workspace.getConfiguration('dpl-assistant');
    return config.get<string>('github.clientId', '') || GitHubDeviceAuth.DEFAULT_CLIENT_ID;
  }

  async hasToken(): Promise<boolean> {
    const token = await this.context.secrets.get(GitHubDeviceAuth.OAUTH_TOKEN_KEY);
    return !!token;
  }

  async getOAuthToken(): Promise<string> {
    const source = (await this.context.secrets.get(GitHubDeviceAuth.AUTH_SOURCE_KEY)) as AuthSource | undefined;

    // When the user signed in via VS Code's GitHub provider, refresh the token from
    // the live session so we pick up any rotation VS Code has done silently.
    if (source === 'vscode') {
      try {
        const session = await vscode.authentication.getSession(
          'github',
          GitHubDeviceAuth.VSCODE_AUTH_SCOPES,
          { createIfNone: false, silent: true },
        );
        if (session?.accessToken) {
          await this.context.secrets.store(GitHubDeviceAuth.OAUTH_TOKEN_KEY, session.accessToken);
          return session.accessToken;
        }
      } catch {
        // Fall through to stored token.
      }
    }

    return (await this.context.secrets.get(GitHubDeviceAuth.OAUTH_TOKEN_KEY)) || '';
  }

  /**
   * Get a valid Copilot API token. Refreshes if expired.
   */
  async getCopilotToken(): Promise<string> {
    const oauthToken = await this.getOAuthToken();
    if (!oauthToken) {
      throw new Error('Not authenticated with GitHub. Please sign in first.');
    }

    // Return cached token if still valid (with 60s buffer)
    if (this.copilotToken && Date.now() / 1000 < this.copilotToken.expires_at - 60) {
      return this.copilotToken.token;
    }

    // Exchange OAuth token for Copilot session token
    const response = await httpFetch('https://api.github.com/copilot_internal/v2/token', {
      headers: {
        'Authorization': `token ${oauthToken}`,
        'Accept': 'application/json',
        'User-Agent': 'DPL-LLM-Assistant/0.1.0',
      },
    });

    if (!response.ok) {
      if (response.status === 401) {
        await this.clearToken();
        throw new Error('GitHub OAuth token is invalid or expired. Please sign in again.');
      }
      throw new Error(`Failed to get Copilot token: ${response.status}`);
    }

    const data = await response.json() as any;
    this.copilotToken = {
      token: data.token,
      expires_at: data.expires_at,
    };

    return this.copilotToken.token;
  }

  /**
   * Authenticate with GitHub. Tries VS Code's built-in GitHub auth provider first
   * (EMU / SAML-SSO aware, no code-entry UX), then falls back to the device code
   * flow if that path is unavailable or the user cancels.
   */
  async authenticate(): Promise<void> {
    try {
      const session = await vscode.authentication.getSession(
        'github',
        GitHubDeviceAuth.VSCODE_AUTH_SCOPES,
        { createIfNone: true },
      );
      if (session?.accessToken) {
        await this.context.secrets.store(GitHubDeviceAuth.OAUTH_TOKEN_KEY, session.accessToken);
        await this.context.secrets.store(GitHubDeviceAuth.AUTH_SOURCE_KEY, 'vscode');
        this.copilotToken = undefined;
        vscode.window.showInformationMessage('Signed in to GitHub via VS Code.');
        return;
      }
    } catch (err: any) {
      const msg = err?.message || String(err);
      // User cancelled the VS Code prompt — respect that, don't silently fall back.
      if (/cancel/i.test(msg)) throw new Error('GitHub sign-in cancelled.');
      console.log(`[dpl] VS Code GitHub auth failed, falling back to device flow: ${msg}`);
    }

    await this.authenticateDeviceFlow();
  }

  /**
   * GitHub OAuth Device Authorization Flow. Kept as a fallback for environments
   * where VS Code's built-in provider is unavailable (e.g. future IntelliJ port,
   * standalone CLI, or org policies that block the provider).
   */
  async authenticateDeviceFlow(): Promise<void> {
    const clientId = this.getClientId();

    // Step 1: Request device code
    const deviceResponse = await httpFetch('https://github.com/login/device/code', {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: clientId,
        scope: 'read:user',
      }),
    });

    if (!deviceResponse.ok) {
      throw new Error(`Failed to start device flow: ${deviceResponse.status}`);
    }

    const deviceData = await deviceResponse.json() as DeviceCodeResponse;

    // Step 2: Show user code and open browser
    await vscode.env.clipboard.writeText(deviceData.user_code);

    const action = await vscode.window.showInformationMessage(
      `GitHub sign-in: Enter code ${deviceData.user_code} in your browser. (Copied to clipboard)`,
      'Open Browser',
    );

    if (action === 'Open Browser') {
      await vscode.env.openExternal(vscode.Uri.parse(deviceData.verification_uri));
    }

    // Step 3: Poll for authorization
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Waiting for GitHub authorization...',
        cancellable: true,
      },
      async (progress, cancelToken) => {
        let interval = deviceData.interval || 5;
        const deadline = Date.now() + deviceData.expires_in * 1000;

        while (Date.now() < deadline) {
          if (cancelToken.isCancellationRequested) {
            throw new Error('Authentication cancelled.');
          }

          await this.sleep(interval * 1000);

          const tokenResponse = await httpFetch('https://github.com/login/oauth/access_token', {
            method: 'POST',
            headers: {
              'Accept': 'application/json',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              client_id: clientId,
              device_code: deviceData.device_code,
              grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
            }),
          });

          const tokenData = await tokenResponse.json() as any;

          if (tokenData.access_token) {
            // Success! Store the OAuth token
            await this.context.secrets.store(
              GitHubDeviceAuth.OAUTH_TOKEN_KEY,
              tokenData.access_token,
            );
            await this.context.secrets.store(GitHubDeviceAuth.AUTH_SOURCE_KEY, 'device');
            this.copilotToken = undefined; // Force refresh
            vscode.window.showInformationMessage('Successfully signed in to GitHub!');
            return;
          }

          switch (tokenData.error) {
            case 'authorization_pending':
              // Keep polling
              break;
            case 'slow_down':
              interval += 5;
              break;
            case 'expired_token':
              throw new Error('Authentication expired. Please try again.');
            case 'access_denied':
              throw new Error('Authentication was denied.');
            default:
              throw new Error(`Authentication error: ${tokenData.error_description || tokenData.error}`);
          }
        }

        throw new Error('Authentication timed out. Please try again.');
      },
    );
  }

  async clearToken(): Promise<void> {
    await this.context.secrets.delete(GitHubDeviceAuth.OAUTH_TOKEN_KEY);
    await this.context.secrets.delete(GitHubDeviceAuth.AUTH_SOURCE_KEY);
    this.copilotToken = undefined;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
