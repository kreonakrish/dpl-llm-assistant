import * as vscode from 'vscode';
import { AuthManager } from './AuthManager';
import { httpFetch } from '../util/httpFetch';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  messages: ChatMessage[];
  conversationId?: string;
  temperature?: number;
  maxTokens?: number;
}

export interface ChatResponse {
  content: string;
  conversationId?: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

export type StreamCallback = (chunk: string, done: boolean) => void;

export class LLMClient {
  constructor(private authManager: AuthManager) {}

  private getConfig() {
    const config = vscode.workspace.getConfiguration('dpl-assistant');
    return {
      baseUrl: config.get<string>('apiBaseUrl', ''),
      deploymentId: config.get<string>('deploymentId', ''),
      modelName: config.get<string>('modelName', 'gpt-4'),
      streaming: config.get<boolean>('streamingEnabled', true),
    };
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const config = this.getConfig();
    const token = await this.authManager.getToken();

    if (!config.baseUrl) {
      throw new Error('API base URL not configured. Run "DPL: Configure API Endpoint".');
    }
    if (!token) {
      throw new Error('API token not set. Run "DPL: Set API Token".');
    }

    const url = `${config.baseUrl}/chat/completions`;
    const body = {
      model: config.modelName,
      deployment_id: config.deploymentId,
      messages: request.messages,
      temperature: request.temperature ?? 0.2,
      max_tokens: request.maxTokens ?? 4096,
      ...(request.conversationId && { conversation_id: request.conversationId }),
    };

    const response = await httpFetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      if (response.status === 401) {
        throw new Error('Authentication failed. Token may be expired — run "DPL: Set API Token" to refresh.');
      }
      const errorText = await response.text();
      throw new Error(`API error ${response.status}: ${errorText}`);
    }

    const data = await response.json() as any;
    return {
      content: data.choices?.[0]?.message?.content || '',
      conversationId: data.conversation_id || data.id,
      usage: data.usage ? {
        promptTokens: data.usage.prompt_tokens,
        completionTokens: data.usage.completion_tokens,
        totalTokens: data.usage.total_tokens,
      } : undefined,
    };
  }

  async chatStream(request: ChatRequest, onChunk: StreamCallback, abort?: AbortController): Promise<ChatResponse> {
    const config = this.getConfig();
    const token = await this.authManager.getToken();

    if (!config.baseUrl) {
      throw new Error('API base URL not configured. Run "DPL: Configure API Endpoint".');
    }
    if (!token) {
      throw new Error('API token not set. Run "DPL: Set API Token".');
    }

    const url = `${config.baseUrl}/chat/completions`;
    const body = {
      model: config.modelName,
      deployment_id: config.deploymentId,
      messages: request.messages,
      temperature: request.temperature ?? 0.2,
      max_tokens: request.maxTokens ?? 4096,
      stream: true,
      ...(request.conversationId && { conversation_id: request.conversationId }),
    };

    const response = await httpFetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: abort?.signal,
    });

    if (!response.ok) {
      if (response.status === 401) {
        throw new Error('Authentication failed. Token may be expired — run "DPL: Set API Token" to refresh.');
      }
      const errorText = await response.text();
      throw new Error(`API error ${response.status}: ${errorText}`);
    }

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('No response stream available');
    }

    const decoder = new TextDecoder();
    let fullContent = '';
    let conversationId: string | undefined;
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) { break; }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data: ')) { continue; }

        const data = trimmed.slice(6);
        if (data === '[DONE]') {
          onChunk('', true);
          break;
        }

        try {
          const parsed = JSON.parse(data);
          const delta = parsed.choices?.[0]?.delta?.content || '';
          if (delta) {
            fullContent += delta;
            onChunk(delta, false);
          }
          if (parsed.conversation_id) {
            conversationId = parsed.conversation_id;
          }
        } catch {
          // skip malformed chunks
        }
      }
    }

    onChunk('', true);
    return { content: fullContent, conversationId };
  }
}
