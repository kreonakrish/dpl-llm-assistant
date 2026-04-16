import * as vscode from 'vscode';
import { ChatViewProvider } from './chat/ChatViewProvider';
import { LLMClient } from './llm/LLMClient';
import { AuthManager } from './llm/AuthManager';
import { ToolRegistry } from './tools/ToolRegistry';
import { FileReadTool } from './tools/FileReadTool';
import { FileEditTool } from './tools/FileEditTool';
import { FileWriteTool } from './tools/FileWriteTool';
import { GrepTool } from './tools/GrepTool';
import { GlobTool } from './tools/GlobTool';
import { ListFilesTool } from './tools/ListFilesTool';
import { BashTool } from './tools/BashTool';
import { AgentLoop } from './orchestrator/AgentLoop';
import { MemoryStore } from './memory/MemoryStore';
import { ContextManager } from './context/ContextManager';

let chatViewProvider: ChatViewProvider;

export function activate(context: vscode.ExtensionContext) {
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';

  const authManager = new AuthManager(context);
  const llmClient = new LLMClient(authManager);
  const memoryStore = new MemoryStore(context);
  const contextManager = new ContextManager();

  // Register all native tools
  const toolRegistry = new ToolRegistry();
  toolRegistry.register(new FileReadTool(workspaceRoot));
  toolRegistry.register(new FileEditTool(workspaceRoot));
  toolRegistry.register(new FileWriteTool(workspaceRoot));
  toolRegistry.register(new GrepTool(workspaceRoot));
  toolRegistry.register(new GlobTool(workspaceRoot));
  toolRegistry.register(new ListFilesTool(workspaceRoot));
  toolRegistry.register(new BashTool(workspaceRoot));

  const agentLoop = new AgentLoop(llmClient, toolRegistry, memoryStore, contextManager);

  chatViewProvider = new ChatViewProvider(
    context.extensionUri,
    agentLoop,
    contextManager
  );

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('dpl-assistant.chat', chatViewProvider)
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('dpl-assistant.openChat', () => {
      vscode.commands.executeCommand('dpl-assistant.chat.focus');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('dpl-assistant.setToken', async () => {
      const token = await vscode.window.showInputBox({
        prompt: 'Enter your API bearer token',
        password: true,
        placeHolder: 'Bearer token from idanywhere',
      });
      if (token) {
        await authManager.setToken(token);
        vscode.window.showInformationMessage('DPL: API token saved.');
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('dpl-assistant.configure', async () => {
      const baseUrl = await vscode.window.showInputBox({
        prompt: 'Enter the API base URL',
        placeHolder: 'https://your-api-host.com/v1',
        value: vscode.workspace.getConfiguration('dpl-assistant').get('apiBaseUrl', ''),
      });
      if (baseUrl) {
        await vscode.workspace.getConfiguration('dpl-assistant').update('apiBaseUrl', baseUrl, true);
      }

      const deploymentId = await vscode.window.showInputBox({
        prompt: 'Enter the deployment ID',
        placeHolder: 'your-deployment-id',
        value: vscode.workspace.getConfiguration('dpl-assistant').get('deploymentId', ''),
      });
      if (deploymentId) {
        await vscode.workspace.getConfiguration('dpl-assistant').update('deploymentId', deploymentId, true);
      }

      vscode.window.showInformationMessage('DPL: Configuration saved.');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('dpl-assistant.addFileContext', async () => {
      const editor = vscode.window.activeTextEditor;
      if (editor) {
        contextManager.addFile(editor.document.uri.fsPath);
        chatViewProvider.refreshContext();
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('dpl-assistant.addSelectionContext', async () => {
      const editor = vscode.window.activeTextEditor;
      if (editor && !editor.selection.isEmpty) {
        const text = editor.document.getText(editor.selection);
        const filePath = editor.document.uri.fsPath;
        const startLine = editor.selection.start.line + 1;
        contextManager.addSelection(filePath, startLine, text);
        chatViewProvider.refreshContext();
      }
    })
  );
}

export function deactivate() {}
