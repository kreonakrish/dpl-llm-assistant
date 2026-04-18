import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { MCPClient } from './MCPClient';
import { MCPToolAdapter } from './MCPToolAdapter';
import { ToolRegistry } from '../tools/ToolRegistry';

interface MCPServerConfig {
  transport: 'stdio' | 'sse';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
}

export class MCPManager {
  private clients = new Map<string, MCPClient>();
  private registeredTools = new Map<string, string[]>(); // serverName -> tool names

  constructor(private toolRegistry: ToolRegistry) {}

  async initialize(workspaceRoot: string): Promise<void> {
    const configs = this.loadConfigs(workspaceRoot);

    for (const [serverName, config] of Object.entries(configs)) {
      try {
        await this.connectServer(serverName, config);
      } catch (err: any) {
        vscode.window.showWarningMessage(
          `MCP server "${serverName}" failed to connect: ${err.message}`,
        );
      }
    }
  }

  private loadConfigs(workspaceRoot: string): Record<string, MCPServerConfig> {
    const configs: Record<string, MCPServerConfig> = {};

    // Load from VS Code settings
    const settingsServers = vscode.workspace.getConfiguration('dpl-assistant')
      .get<Record<string, MCPServerConfig>>('mcpServers', {});
    Object.assign(configs, settingsServers);

    // Load from workspace .dpl/mcp.json
    const workspaceConfigPath = path.join(workspaceRoot, '.dpl', 'mcp.json');
    if (fs.existsSync(workspaceConfigPath)) {
      try {
        const fileConfig = JSON.parse(fs.readFileSync(workspaceConfigPath, 'utf-8'));
        if (fileConfig.servers) {
          Object.assign(configs, fileConfig.servers);
        }
      } catch {
        // skip malformed config
      }
    }

    return configs;
  }

  async connectServer(serverName: string, config: MCPServerConfig): Promise<void> {
    // Disconnect existing connection if any
    await this.disconnectServer(serverName);

    const client = new MCPClient(config);

    client.on('error', (err: Error) => {
      console.error(`MCP [${serverName}]:`, err.message);
    });

    client.on('disconnect', () => {
      console.log(`MCP [${serverName}] disconnected`);
      this.unregisterTools(serverName);
    });

    await client.connect();
    this.clients.set(serverName, client);

    // Discover and register tools
    const tools = await client.listTools();
    const toolNames: string[] = [];

    for (const mcpTool of tools) {
      const adapter = new MCPToolAdapter(client, serverName, mcpTool);
      this.toolRegistry.register(adapter);
      toolNames.push(adapter.definition.name);
    }

    this.registeredTools.set(serverName, toolNames);

    if (tools.length > 0) {
      vscode.window.showInformationMessage(
        `MCP "${serverName}": registered ${tools.length} tool(s)`,
      );
    }
  }

  async disconnectServer(serverName: string): Promise<void> {
    const client = this.clients.get(serverName);
    if (client) {
      await client.disconnect();
      this.clients.delete(serverName);
      this.unregisterTools(serverName);
    }
  }

  private unregisterTools(serverName: string): void {
    const toolNames = this.registeredTools.get(serverName);
    if (toolNames) {
      for (const name of toolNames) {
        this.toolRegistry.unregister(name);
      }
      this.registeredTools.delete(serverName);
    }
  }

  getConnectedServers(): string[] {
    return Array.from(this.clients.keys()).filter(name =>
      this.clients.get(name)?.isConnected(),
    );
  }

  async dispose(): Promise<void> {
    for (const [name] of this.clients) {
      await this.disconnectServer(name);
    }
  }
}
