import { ModelInfo, ChatRequest, ChatResponse, StreamCallback } from '../types';

export interface ILLMProvider {
  readonly id: string;
  readonly displayName: string;

  isAuthenticated(): Promise<boolean>;
  authenticate(): Promise<void>;
  logout(): Promise<void>;

  getModels(): Promise<ModelInfo[]>;

  chat(request: ChatRequest): Promise<ChatResponse>;
  chatStream(request: ChatRequest, onChunk: StreamCallback): Promise<ChatResponse>;
}
