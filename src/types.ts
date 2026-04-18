export type AgentMode = 'ask' | 'agent' | 'plan' | 'debug';

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  contextWindow?: number;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  messages: ChatMessage[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface ChatResponse {
  content: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

export type StreamCallback = (chunk: string, done: boolean) => void;

export interface SessionEvent {
  ts: number;
  type: 'meta' | 'user' | 'assistant' | 'tool_call' | 'tool_result' | 'thinking' | 'error';
  content?: string;
  sessionId?: string;
  title?: string;
  mode?: AgentMode;
  provider?: string;
  model?: string;
  tool?: string;
  args?: Record<string, any>;
  success?: boolean;
}

export interface SessionSummary {
  sessionId: string;
  title: string;
  mode: AgentMode;
  provider: string;
  model: string;
  created: number;
  lastUpdated: number;
  messageCount: number;
}
