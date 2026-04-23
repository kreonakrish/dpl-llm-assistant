import { ILLMProvider } from '../ILLMProvider';
import { GitHubDeviceAuth } from './GitHubDeviceAuth';
import { parseSSEStream } from '../sseParser';
import { httpFetch } from '../../util/httpFetch';
import { ModelInfo, ChatRequest, ChatResponse, StreamCallback } from '../../types';

const COPILOT_CHAT_URL = 'https://api.githubcopilot.com/chat/completions';
const COPILOT_MODELS_URL = 'https://api.githubcopilot.com/models';
const MODELS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export class GitHubCopilotProvider implements ILLMProvider {
  readonly id = 'github-copilot';
  readonly displayName = 'GitHub Copilot';

  private modelsCache?: { models: ModelInfo[]; ts: number };

  constructor(private auth: GitHubDeviceAuth) {}

  async isAuthenticated(): Promise<boolean> {
    return this.auth.hasToken();
  }

  async authenticate(): Promise<void> {
    await this.auth.authenticate();
    this.modelsCache = undefined; // force refresh after auth
  }

  async logout(): Promise<void> {
    await this.auth.clearToken();
    this.modelsCache = undefined;
  }

  /** Clear the cached model list so the next getModels() call fetches fresh. */
  refreshModels(): void {
    this.modelsCache = undefined;
  }

  async getModels(): Promise<ModelInfo[]> {
    const cached = this.modelsCache;
    if (cached && Date.now() - cached.ts < MODELS_CACHE_TTL_MS) {
      return cached.models;
    }

    // Try the live /models endpoint first; fall back to a known-good static
    // list if the call fails (no token, offline, endpoint change, etc.).
    try {
      const models = await this.fetchLiveModels();
      this.modelsCache = { models, ts: Date.now() };
      return models;
    } catch {
      return this.staticFallbackModels();
    }
  }

  private async fetchLiveModels(): Promise<ModelInfo[]> {
    const token = await this.auth.getCopilotToken();
    const response = await httpFetch(COPILOT_MODELS_URL, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Editor-Version': 'vscode/1.85.0',
        'Editor-Plugin-Version': 'dpl-llm-assistant/0.2.5',
        'Copilot-Integration-Id': 'vscode-chat',
      },
    });
    if (!response.ok) {
      throw new Error(`Copilot /models returned ${response.status}`);
    }
    const body = await response.json() as any;
    const entries: any[] = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : [];

    const models: ModelInfo[] = [];
    for (const e of entries) {
      if (!e || typeof e.id !== 'string') continue;
      // Only include user-pickable chat models when that flag is present.
      const pickerEnabled = e.model_picker_enabled ?? e.picker_enabled ?? true;
      const capability = e.capabilities?.type || e.type || 'chat';
      if (pickerEnabled === false) continue;
      if (capability && capability !== 'chat') continue;
      const name: string = e.name || e.display_name || e.id;
      const ctx = e.capabilities?.limits?.max_context_window_tokens
        || e.capabilities?.limits?.max_prompt_tokens
        || e.context_window;
      models.push({
        id: e.id,
        name,
        provider: this.id,
        contextWindow: typeof ctx === 'number' ? ctx : undefined,
      });
    }

    if (models.length === 0) throw new Error('Copilot /models returned no usable entries');

    // Stable sort: vendor-preferred families first, then name.
    models.sort((a, b) => a.name.localeCompare(b.name));
    return models;
  }

  private staticFallbackModels(): ModelInfo[] {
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

    const response = await httpFetch(COPILOT_CHAT_URL, {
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

    const response = await httpFetch(COPILOT_CHAT_URL, {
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
