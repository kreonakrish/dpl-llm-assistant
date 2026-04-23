import { ChildProcess, spawn } from 'child_process';
import { EventEmitter } from 'events';
import { httpFetch } from '../util/httpFetch';

export interface MCPToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, any>;
}

export interface MCPToolResult {
  content: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: any;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number;
  result?: any;
  error?: { code: number; message: string };
}

export class MCPClient extends EventEmitter {
  private process?: ChildProcess;
  private nextId = 1;
  private pendingRequests = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private buffer = '';
  private connected = false;
  private sseUrl?: string;
  private sseMessageUrl?: string;

  constructor(
    private config: {
      transport: 'stdio' | 'sse';
      command?: string;
      args?: string[];
      env?: Record<string, string>;
      url?: string;
    },
  ) {
    super();
  }

  async connect(): Promise<void> {
    if (this.config.transport === 'stdio') {
      await this.connectStdio();
    } else {
      await this.connectSSE();
    }
  }

  private async connectStdio(): Promise<void> {
    if (!this.config.command) {
      throw new Error('MCP stdio transport requires a command');
    }

    this.process = spawn(this.config.command, this.config.args || [], {
      env: { ...process.env, ...this.config.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: true,
    });

    this.process.stdout?.on('data', (data: Buffer) => {
      this.buffer += data.toString();
      this.processBuffer();
    });

    this.process.stderr?.on('data', (data: Buffer) => {
      this.emit('error', new Error(`MCP stderr: ${data.toString()}`));
    });

    this.process.on('exit', (code) => {
      this.connected = false;
      this.emit('disconnect', code);
    });

    // Initialize the MCP connection
    await this.initialize();
  }

  private async connectSSE(): Promise<void> {
    if (!this.config.url) {
      throw new Error('MCP SSE transport requires a url');
    }

    this.sseUrl = this.config.url;

    // Connect to SSE endpoint to get the message URL
    const response = await httpFetch(this.sseUrl, {
      headers: { 'Accept': 'text/event-stream' },
    });

    if (!response.ok) {
      throw new Error(`MCP SSE connection failed: ${response.status}`);
    }

    // Read the SSE stream in background to process notifications
    const reader = response.body?.getReader();
    if (reader) {
      this.readSSEStream(reader);
    }

    // The SSE endpoint typically sends an 'endpoint' event with the message URL
    // For now, assume it's at /message relative to the SSE URL
    const url = new URL(this.sseUrl);
    this.sseMessageUrl = `${url.origin}${url.pathname.replace(/\/sse$/, '/message')}`;

    await this.initialize();
  }

  private async readSSEStream(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) { break; }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              const data = JSON.parse(line.slice(6));
              this.handleResponse(data);
            } catch {
              // skip
            }
          } else if (line.startsWith('event: endpoint')) {
            // Next data line has the message URL
          }
        }
      }
    } catch {
      this.connected = false;
      this.emit('disconnect');
    }
  }

  private processBuffer(): void {
    // JSON-RPC messages are newline-delimited
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) { continue; }
      try {
        const msg = JSON.parse(trimmed);
        this.handleResponse(msg);
      } catch {
        // skip malformed
      }
    }
  }

  private handleResponse(msg: any): void {
    if (msg.id !== undefined && this.pendingRequests.has(msg.id)) {
      const pending = this.pendingRequests.get(msg.id)!;
      this.pendingRequests.delete(msg.id);
      if (msg.error) {
        pending.reject(new Error(msg.error.message));
      } else {
        pending.resolve(msg.result);
      }
    } else if (msg.method) {
      // Notification
      this.emit('notification', msg);
    }
  }

  private async sendRequest(method: string, params?: any): Promise<any> {
    const id = this.nextId++;
    const request: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      params,
    };

    return new Promise((resolve, reject) => {
      this.pendingRequests.set(id, { resolve, reject });

      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`MCP request timed out: ${method}`));
      }, 30000);

      const originalResolve = resolve;
      const originalReject = reject;

      this.pendingRequests.set(id, {
        resolve: (value) => { clearTimeout(timeout); originalResolve(value); },
        reject: (error) => { clearTimeout(timeout); originalReject(error); },
      });

      if (this.config.transport === 'stdio' && this.process?.stdin) {
        this.process.stdin.write(JSON.stringify(request) + '\n');
      } else if (this.config.transport === 'sse' && this.sseMessageUrl) {
        httpFetch(this.sseMessageUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        }).catch(err => {
          this.pendingRequests.delete(id);
          reject(err);
        });
      }
    });
  }

  private async initialize(): Promise<void> {
    const result = await this.sendRequest('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: {
        name: 'dpl-llm-assistant',
        version: '0.1.0',
      },
    });

    // Send initialized notification
    const notification = {
      jsonrpc: '2.0' as const,
      method: 'notifications/initialized',
    };

    if (this.config.transport === 'stdio' && this.process?.stdin) {
      this.process.stdin.write(JSON.stringify(notification) + '\n');
    } else if (this.config.transport === 'sse' && this.sseMessageUrl) {
      await httpFetch(this.sseMessageUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(notification),
      });
    }

    this.connected = true;
    this.emit('connected', result);
  }

  async listTools(): Promise<MCPToolDefinition[]> {
    const result = await this.sendRequest('tools/list');
    return result.tools || [];
  }

  async callTool(name: string, args: Record<string, any>): Promise<MCPToolResult> {
    return await this.sendRequest('tools/call', { name, arguments: args });
  }

  isConnected(): boolean {
    return this.connected;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    if (this.process) {
      this.process.kill();
      this.process = undefined;
    }
    this.pendingRequests.clear();
  }
}
