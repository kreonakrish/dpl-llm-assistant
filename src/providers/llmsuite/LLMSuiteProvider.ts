import * as vscode from 'vscode';
import { ILLMProvider } from '../ILLMProvider';
import { LLMSuiteAuth } from './LLMSuiteAuth';
import { parseSSEStream } from '../sseParser';
import { httpFetch } from '../../util/httpFetch';
import { ModelInfo, ChatRequest, ChatResponse, StreamCallback } from '../../types';

const MODELS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export class LLMSuiteProvider implements ILLMProvider {
  readonly id = 'llmsuite';
  readonly displayName = 'LLM Suite';

  private modelsCache?: { models: ModelInfo[]; ts: number; baseUrl: string };

  constructor(private auth: LLMSuiteAuth) {}

  private getConfig() {
    const config = vscode.workspace.getConfiguration('dpl-assistant');
    return {
      baseUrl: config.get<string>('apiBaseUrl', ''),
      deploymentId: config.get<string>('deploymentId', ''),
    };
  }

  async isAuthenticated(): Promise<boolean> {
    return this.auth.hasToken();
  }

  async authenticate(): Promise<void> {
    await this.auth.promptForToken();
    this.modelsCache = undefined;
  }

  async logout(): Promise<void> {
    await this.auth.clearToken();
    this.modelsCache = undefined;
  }

  refreshModels(): void {
    this.modelsCache = undefined;
  }

  async getModels(): Promise<ModelInfo[]> {
    const { baseUrl } = this.getConfig();

    const cached = this.modelsCache;
    if (cached && cached.baseUrl === baseUrl && Date.now() - cached.ts < MODELS_CACHE_TTL_MS) {
      return cached.models;
    }

    try {
      const models = await this.fetchLiveModels(baseUrl);
      this.modelsCache = { models, ts: Date.now(), baseUrl };
      return models;
    } catch {
      return this.staticFallbackModels();
    }
  }

  private async fetchLiveModels(baseUrl: string): Promise<ModelInfo[]> {
    if (!baseUrl) throw new Error('No baseUrl configured');
    const token = await this.auth.getToken();
    if (!token) throw new Error('No token');

    const url = `${baseUrl.replace(/\/$/, '')}/models`;
    const response = await httpFetch(url, {
      method: 'GET',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
    if (!response.ok) throw new Error(`${url} returned ${response.status}`);

    const body = await response.json() as any;
    const entries: any[] = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : [];
    const models: ModelInfo[] = [];
    for (const e of entries) {
      if (!e || typeof e.id !== 'string') continue;
      models.push({
        id: e.id,
        name: e.name || e.display_name || e.id,
        provider: this.id,
        contextWindow: typeof e.context_window === 'number' ? e.context_window : undefined,
      });
    }
    if (models.length === 0) throw new Error('No models returned');
    models.sort((a, b) => a.name.localeCompare(b.name));
    return models;
  }

  private staticFallbackModels(): ModelInfo[] {
    return [
      { id: 'gpt-4', name: 'GPT-4', provider: this.id },
      { id: 'gpt-4o', name: 'GPT-4o', provider: this.id },
      { id: 'gpt-4-turbo', name: 'GPT-4 Turbo', provider: this.id },
      { id: 'gpt-4.1', name: 'GPT-4.1', provider: this.id },
      { id: 'sonnet-4', name: 'Claude Sonnet 4', provider: this.id },
      { id: 'sonnet-3.5', name: 'Claude Sonnet 3.5', provider: this.id },
    ];
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const config = this.getConfig();
    const token = await this.auth.getToken();

    if (!config.baseUrl) {
      throw new Error('API base URL not configured. Run "DPL: Configure API Endpoint".');
    }
    if (!token) {
      throw new Error('API token not set. Use the authenticate button or run "DPL: Set API Token".');
    }

    const url = `${config.baseUrl}/chat/completions`;
    const body = {
      model: request.model || 'gpt-4',
      deployment_id: config.deploymentId,
      messages: request.messages,
      temperature: request.temperature ?? 0.2,
      max_tokens: request.maxTokens ?? 4096,
    };

    const response = await httpFetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: request.signal,
    });

    if (!response.ok) {
      if (response.status === 401) {
        throw new Error('Authentication failed. Token may be expired.');
      }
      const errorText = await response.text();
      throw new Error(`API error ${response.status}: ${errorText}`);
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
    const config = this.getConfig();
    const token = await this.auth.getToken();

    if (!config.baseUrl) {
      throw new Error('API base URL not configured. Run "DPL: Configure API Endpoint".');
    }
    if (!token) {
      throw new Error('API token not set. Use the authenticate button or run "DPL: Set API Token".');
    }

    const url = `${config.baseUrl}/chat/completions`;
    const body = {
      model: request.model || 'gpt-4',
      deployment_id: config.deploymentId,
      messages: request.messages,
      temperature: request.temperature ?? 0.2,
      max_tokens: request.maxTokens ?? 4096,
      stream: true,
    };

    const response = await httpFetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: request.signal,
    });

    if (!response.ok) {
      if (response.status === 401) {
        throw new Error('Authentication failed. Token may be expired.');
      }
      const errorText = await response.text();
      throw new Error(`API error ${response.status}: ${errorText}`);
    }

    const content = await parseSSEStream(response, onChunk);
    return { content };
  }
}
