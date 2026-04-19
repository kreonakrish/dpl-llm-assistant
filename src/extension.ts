import * as vscode from 'vscode';
import { ChatViewProvider } from './chat/ChatViewProvider';
import { ToolRegistry } from './tools/ToolRegistry';
import { FileReadTool } from './tools/FileReadTool';
import { FileEditTool } from './tools/FileEditTool';
import { FileEditMultiTool } from './tools/FileEditMultiTool';
import { FileWriteTool } from './tools/FileWriteTool';
import { GrepTool } from './tools/GrepTool';
import { GlobTool } from './tools/GlobTool';
import { ListFilesTool } from './tools/ListFilesTool';
import { BashTool } from './tools/BashTool';
import { AgentLoop } from './orchestrator/AgentLoop';
import { MemoryStore } from './memory/MemoryStore';
import { ContextManager } from './context/ContextManager';
import { ProviderRegistry } from './providers/ProviderRegistry';
import { LLMSuiteAuth } from './providers/llmsuite/LLMSuiteAuth';
import { LLMSuiteProvider } from './providers/llmsuite/LLMSuiteProvider';
import { GitHubDeviceAuth } from './providers/github/GitHubDeviceAuth';
import { GitHubCopilotProvider } from './providers/github/GitHubCopilotProvider';
import { ChatHistoryStore } from './history/ChatHistoryStore';
import { SessionManager } from './orchestrator/SessionManager';
import { AgentRegistry } from './agents/AgentRegistry';
import { SkillRegistry } from './agents/SkillRegistry';
import { MCPManager } from './mcp/MCPManager';
import { FileContextProvider } from './context/providers/FileContextProvider';
import { GitHubContextProvider } from './context/providers/GitHubContextProvider';
import { BitbucketContextProvider } from './context/providers/BitbucketContextProvider';
import { ConfluenceContextProvider } from './context/providers/ConfluenceContextProvider';
import { WebContextProvider } from './context/providers/WebContextProvider';
import { DiffProvider } from './tools/DiffProvider';
import { PendingChangesManager } from './tools/PendingChangesManager';
import { ToolConfigPanel } from './tools/ToolConfigPanel';
import { Compactor } from './orchestrator/Compactor';
import { PlanStore } from './orchestrator/PlanStore';
import { PlanSetTool, PlanUpdateStepTool } from './tools/PlanTools';

let chatViewProvider: ChatViewProvider;
let mcpManager: MCPManager;

export function activate(context: vscode.ExtensionContext) {
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';

  // ===== Providers =====
  const providerRegistry = new ProviderRegistry();
  const llmSuiteAuth = new LLMSuiteAuth(context);
  providerRegistry.register(new LLMSuiteProvider(llmSuiteAuth));
  const githubAuth = new GitHubDeviceAuth(context);
  const githubProvider = new GitHubCopilotProvider(githubAuth);
  providerRegistry.register(githubProvider);

  const lastProvider = context.globalState.get<string>('activeProvider', 'llmsuite');
  try { providerRegistry.setActive(lastProvider); } catch { providerRegistry.setActive('llmsuite'); }
  providerRegistry.onDidChangeProvider(p => context.globalState.update('activeProvider', p.id));

  // ===== Memory =====
  const memoryStore = new MemoryStore(context);

  // ===== Context =====
  const contextManager = new ContextManager();
  contextManager.registerProvider(new FileContextProvider());
  contextManager.registerProvider(new GitHubContextProvider());
  contextManager.registerProvider(new BitbucketContextProvider());
  contextManager.registerProvider(new ConfluenceContextProvider());
  contextManager.registerProvider(new WebContextProvider());

  // ===== Diff Provider =====
  const diffProvider = DiffProvider.register(context);

  // ===== Pending changes (review/accept/reject) =====
  const pendingChanges = new PendingChangesManager(workspaceRoot, diffProvider);

  // ===== Tools =====
  const toolRegistry = new ToolRegistry();
  toolRegistry.register(new FileReadTool(workspaceRoot));
  toolRegistry.register(new FileEditTool(workspaceRoot, diffProvider, pendingChanges));
  toolRegistry.register(new FileEditMultiTool(workspaceRoot, diffProvider, pendingChanges));
  toolRegistry.register(new FileWriteTool(workspaceRoot, diffProvider, pendingChanges));
  toolRegistry.register(new GrepTool(workspaceRoot));
  toolRegistry.register(new GlobTool(workspaceRoot));
  toolRegistry.register(new ListFilesTool(workspaceRoot));
  toolRegistry.register(new BashTool(workspaceRoot));

  // Plan tools (todo/checklist)
  const planStore = new PlanStore();
  toolRegistry.register(new PlanSetTool(planStore));
  toolRegistry.register(new PlanUpdateStepTool(planStore));

  // Apply enabled-tools filter from user settings
  function applyEnabledToolsFromConfig(): void {
    const raw = vscode.workspace.getConfiguration('dpl-assistant').get<string[] | null>('enabledTools', null);
    toolRegistry.setEnabledTools(Array.isArray(raw) ? raw : null);
  }
  applyEnabledToolsFromConfig();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('dpl-assistant.enabledTools')) {
        applyEnabledToolsFromConfig();
      }
    }),
  );

  // ===== MCP =====
  mcpManager = new MCPManager(toolRegistry);
  mcpManager.initialize(workspaceRoot).catch(() => {});

  // ===== Agents & Skills =====
  const agentRegistry = new AgentRegistry(context);
  agentRegistry.loadFromWorkspace(workspaceRoot);
  const skillRegistry = new SkillRegistry(context);
  skillRegistry.loadFromWorkspace(workspaceRoot);

  // ===== History + Compactor + Session =====
  const historyStore = new ChatHistoryStore(context);
  const sessionManager = new SessionManager(historyStore, context);
  const compactor = new Compactor(providerRegistry);

  // ===== Orchestrator =====
  const agentLoop = new AgentLoop(
    providerRegistry, toolRegistry, memoryStore, contextManager,
    compactor, planStore,
  );

  // ===== Status Bar Items =====
  const providerStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  providerStatusBar.command = 'dpl-assistant.switchProvider';
  providerStatusBar.tooltip = 'DPL: Switch LLM System';
  context.subscriptions.push(providerStatusBar);

  const modelStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
  modelStatusBar.command = 'dpl-assistant.switchModel';
  modelStatusBar.tooltip = 'DPL: Switch Model';
  context.subscriptions.push(modelStatusBar);

  async function updateStatusBar() {
    const p = providerRegistry.getActive();
    const authed = await p.isAuthenticated();
    providerStatusBar.text = `$(plug) ${p.displayName}` + (authed ? '' : ' (sign in)');
    providerStatusBar.show();

    try {
      const models = await p.getModels();
      const sel = providerRegistry.selectedModel;
      const found = models.find(m => m.id === sel);
      modelStatusBar.text = `$(symbol-enum) ${found ? found.name : models[0]?.name || 'No models'}`;
      if (!sel && models.length > 0) providerRegistry.selectedModel = models[0].id;
    } catch {
      modelStatusBar.text = '$(symbol-enum) No models';
    }
    modelStatusBar.show();
  }
  updateStatusBar();
  providerRegistry.onDidChangeProvider(() => updateStatusBar());
  providerRegistry.onDidChangeModel(() => updateStatusBar());

  // ===== Chat View =====
  chatViewProvider = new ChatViewProvider(
    context.extensionUri, agentLoop, contextManager, providerRegistry,
    sessionManager, agentRegistry, skillRegistry, pendingChanges, planStore,
  );
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('dpl-assistant.chat', chatViewProvider),
  );

  // ===== Commands =====
  context.subscriptions.push(
    vscode.commands.registerCommand('dpl-assistant.openChat', () => {
      vscode.commands.executeCommand('dpl-assistant.chat.focus');
    }),

    vscode.commands.registerCommand('dpl-assistant.switchProvider', async () => {
      const providers = providerRegistry.getAll();
      const activeId = providerRegistry.getActiveId();
      const items: (vscode.QuickPickItem & { pid: string })[] = [];
      for (const p of providers) {
        const authed = await p.isAuthenticated();
        items.push({
          label: p.displayName,
          description: authed ? '$(check) Signed in' : '$(circle-slash) Not signed in',
          detail: p.id === 'github-copilot'
            ? 'GitHub Copilot models via your GitHub account'
            : 'Your custom LLM deployment with IDA auth',
          pid: p.id,
          picked: p.id === activeId,
        });
      }
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: 'Select LLM System',
        title: 'LLM System Provider',
      });
      if (picked) {
        providerRegistry.setActive(picked.pid);
        const p = providerRegistry.getActive();
        const authed = await p.isAuthenticated();
        if (!authed) {
          try {
            await p.authenticate();
          } catch (err: any) {
            vscode.window.showErrorMessage(`Sign-in failed: ${err.message}`);
          }
        }
        await updateStatusBar();
      }
    }),

    vscode.commands.registerCommand('dpl-assistant.switchModel', async () => {
      const p = providerRegistry.getActive();
      const authed = await p.isAuthenticated();
      if (!authed) {
        vscode.window.showWarningMessage(`Sign in to ${p.displayName} first.`, 'Sign In').then(action => {
          if (action === 'Sign In') vscode.commands.executeCommand('dpl-assistant.switchProvider');
        });
        return;
      }
      const models = await p.getModels();
      const currentModel = providerRegistry.selectedModel;
      const items = models.map(m => ({
        label: m.name,
        description: m.id === currentModel ? '$(check) Current' : '',
        mid: m.id,
      }));
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: 'Select Model',
        title: `Models — ${p.displayName}`,
      });
      if (picked) {
        providerRegistry.selectedModel = (picked as any).mid;
        await updateStatusBar();
      }
    }),

    vscode.commands.registerCommand('dpl-assistant.setToken', async () => {
      const token = await vscode.window.showInputBox({
        prompt: 'Enter your LLM Suite API bearer token',
        password: true,
        placeHolder: 'Bearer token from idanywhere',
      });
      if (token) {
        await llmSuiteAuth.setToken(token);
        vscode.window.showInformationMessage('DPL: API token saved.');
        await updateStatusBar();
      }
    }),

    vscode.commands.registerCommand('dpl-assistant.configure', async () => {
      const baseUrl = await vscode.window.showInputBox({
        prompt: 'Enter the API base URL',
        placeHolder: 'https://your-api-host.com/v1',
        value: vscode.workspace.getConfiguration('dpl-assistant').get('apiBaseUrl', ''),
      });
      if (baseUrl) await vscode.workspace.getConfiguration('dpl-assistant').update('apiBaseUrl', baseUrl, true);
      const deploymentId = await vscode.window.showInputBox({
        prompt: 'Enter the deployment ID',
        placeHolder: 'your-deployment-id',
        value: vscode.workspace.getConfiguration('dpl-assistant').get('deploymentId', ''),
      });
      if (deploymentId) await vscode.workspace.getConfiguration('dpl-assistant').update('deploymentId', deploymentId, true);
      vscode.window.showInformationMessage('DPL: Configuration saved.');
    }),

    vscode.commands.registerCommand('dpl-assistant.githubAuth', async () => {
      try { await githubAuth.authenticate(); await updateStatusBar(); }
      catch (err: any) { vscode.window.showErrorMessage(`GitHub auth failed: ${err.message}`); }
    }),

    vscode.commands.registerCommand('dpl-assistant.githubLogout', async () => {
      await githubAuth.clearToken();
      vscode.window.showInformationMessage('DPL: Logged out from GitHub.');
      await updateStatusBar();
    }),

    vscode.commands.registerCommand('dpl-assistant.newChat', () => {
      contextManager.clear();
      sessionManager.endSession();
    }),

    vscode.commands.registerCommand('dpl-assistant.addFileContext', async () => {
      const editor = vscode.window.activeTextEditor;
      if (editor) {
        contextManager.addFile(editor.document.uri.fsPath);
        chatViewProvider.refreshContext();
      }
    }),

    vscode.commands.registerCommand('dpl-assistant.addSelectionContext', async () => {
      const editor = vscode.window.activeTextEditor;
      if (editor && !editor.selection.isEmpty) {
        contextManager.addSelection(editor.document.uri.fsPath, editor.selection.start.line + 1, editor.document.getText(editor.selection));
        chatViewProvider.refreshContext();
      }
    }),

    vscode.commands.registerCommand('dpl-assistant.configureTools', () => {
      ToolConfigPanel.show(context, toolRegistry);
    }),

    vscode.commands.registerCommand('dpl-assistant.refreshModels', async () => {
      for (const p of providerRegistry.getAll()) {
        p.refreshModels?.();
      }
      await updateStatusBar();
      chatViewProvider?.refreshState();
      vscode.window.showInformationMessage('DPL: Model list refreshed.');
    }),

    vscode.commands.registerCommand('dpl-assistant.configureMCP', async () => {
      const action = await vscode.window.showQuickPick(
        ['Open MCP Settings', 'Reconnect All Servers'],
        { placeHolder: 'MCP Server Configuration' },
      );
      if (action === 'Open MCP Settings') vscode.commands.executeCommand('workbench.action.openSettings', 'dpl-assistant.mcpServers');
      else if (action === 'Reconnect All Servers') { await mcpManager.dispose(); await mcpManager.initialize(workspaceRoot); }
    }),
  );
}

export function deactivate() {
  mcpManager?.dispose();
}
