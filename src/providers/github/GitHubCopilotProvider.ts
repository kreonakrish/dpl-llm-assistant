import { ILLMProvider } from '../ILLMProvider';
import { GitHubDeviceAuth } from './GitHubDeviceAuth';
import { parseSSEStream } from '../sseParser';
import { ModelInfo, ChatRequest, ChatResponse, StreamCallback } from '../../types';

const COPILOT_CHAT_URL = 'https://api.githubcopilot.com/chat/completions';

export class GitHubCopilotProvider implements ILLMProvider {
  readonly id = 'github-copilot';
  readonly displayName = 'GitHub Copilot';

  constructor(private auth: GitHubDeviceAuth) {}

  async isAuthenticated(): Promise<boolean> {
    return this.auth.hasToken();
  }

  async authenticate(): Promise<void> {
    await this.auth.authenticate();
  }

  async logout(): Promise<void> {
    await this.auth.clearToken();
  }

  async getModels(): Promise<ModelInfo[]> {
    return [
      { id: 'gpt-4o', name: 'GPT-4o', provider: this.id },
      { id: 'gpt-4.1', name: 'GPT-4.1', provider: this.id },
      { id: 'gpt-4.1-mini', name: 'GPT-4.1 Mini', provider: this.id },
      { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', provider: this.id },
      { id: 'claude-3.5-sonnet', name: 'Claude 3.5 Sonnet', provider: this.id },
      { id: 'o4-mini', name: 'o4-mini', provider: this.id },
      { id: 'o3-mini', name: 'o3-mini', provider: this.id },
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', provider: this.id },
    ];
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const token = await this.auth.getCopilotToken();

    const body = {
      model: request.model || 'gpt-4o',
      messages: request.messages,
      temperature: request.temperature ?? 0.2,
      max_tokens: request.maxTokens ?? 4096,
    };

    const response = await fetch(COPILOT_CHAT_URL, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Editor-Version': 'vscode/1.85.0',
        'Editor-Plugin-Version': 'dpl-llm-assistant/0.1.0',
        'Copilot-Integration-Id': 'vscode-chat',
        'Openai-Intent': 'conversation-panel',
      },
      body: JSON.stringify(body),
      signal: request.signal,
    });

    if (!response.ok) {
      if (response.status === 401) {
        throw new Error('Copilot authentication failed. Please sign in again.');
      }
      const errorText = await response.text();
      throw new Error(`Copilot API error ${response.status}: ${errorText}`);
    }

    const data = await response.json() as any;
    return {
      content: data.choices?.[0]?.message?.content || '',
      usage: data.usage ? {
        promptTokens: data.usage.prompt_tokens,
        completionTokens: data.usage.completion_tokens,
        totalTokens: data.usage.total_tokens,
      } : undefined,
    };
  }

  async chatStream(request: ChatRequest, onChunk: StreamCallback): Promise<ChatResponse> {
    const token = await this.auth.getCopilotToken();

    const body = {
      model: request.model || 'gpt-4o',
      messages: request.messages,
      temperature: request.temperature ?? 0.2,
      max_tokens: request.maxTokens ?? 4096,
      stream: true,
    };

    const response = await fetch(COPILOT_CHAT_URL, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Editor-Version': 'vscode/1.85.0',
        'Editor-Plugin-Version': 'dpl-llm-assistant/0.1.0',
        'Copilot-Integration-Id': 'vscode-chat',
        'Openai-Intent': 'conversation-panel',
      },
      body: JSON.stringify(body),
      signal: request.signal,
    });

    if (!response.ok) {
      if (response.status === 401) {
        throw new Error('Copilot authentication failed. Please sign in again.');
      }
      const errorText = await response.text();
      throw new Error(`Copilot API error ${response.status}: ${errorText}`);
    }

    const content = await parseSSEStream(response, onChunk);
    return { content };
  }
}
