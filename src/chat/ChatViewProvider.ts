import * as vscode from 'vscode';
import { AgentLoop, AgentEvent } from '../orchestrator/AgentLoop';
import { ContextManager } from '../context/ContextManager';
import { ProviderRegistry } from '../providers/ProviderRegistry';
import { SessionManager } from '../orchestrator/SessionManager';
import { AgentRegistry } from '../agents/AgentRegistry';
import { SkillRegistry } from '../agents/SkillRegistry';
import { PendingChangesManager } from '../tools/PendingChangesManager';
import { PlanStore } from '../orchestrator/PlanStore';
import { AgentMode } from '../types';

export class ChatViewProvider implements vscode.WebviewViewProvider {
  private webviewView?: vscode.WebviewView;
  private pendingDisposable?: vscode.Disposable;
  private planDisposable?: vscode.Disposable;

  constructor(
    private extensionUri: vscode.Uri,
    private agentLoop: AgentLoop,
    private contextManager: ContextManager,
    private providerRegistry: ProviderRegistry,
    private sessionManager: SessionManager,
    private agentRegistry: AgentRegistry,
    private skillRegistry: SkillRegistry,
    private pendingChanges: PendingChangesManager,
    private planStore: PlanStore,
  ) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.webviewView = webviewView;
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.html = this.getHtml();

    webviewView.webview.onDidReceiveMessage(async (msg: any) => {
      try {
        switch (msg.command) {
          case 'send':
            await this.handleSend(msg.text, msg.mode as AgentMode);
            break;
          case 'abort':
            this.agentLoop.abort();
            break;
          case 'newChat':
            this.planStore.setActiveSession(undefined);
            this.contextManager.clear();
            this.sessionManager.endSession();
            this.pendingChanges.clearSilent();
            this.post('plan', { plan: { steps: [], updatedAt: Date.now() } });
            this.post('clear', {});
            break;
          case 'changeProvider': {
            try {
              this.providerRegistry.setActive(msg.value);
              const p = this.providerRegistry.getActive();
              const authed = await p.isAuthenticated();
              if (!authed) { await p.authenticate(); }
            } catch (err: any) {
              vscode.window.showErrorMessage('Sign-in failed: ' + err.message);
            }
            await this.sendState();
            break;
          }
          case 'changeModel':
            this.providerRegistry.selectedModel = msg.value;
            break;
          case 'addContext':
            await this.pickContext();
            break;
          case 'removeContext':
            this.contextManager.removeItem(msg.index);
            this.refreshContext();
            break;
          case 'showHistory':
            this.showHistory();
            break;
          case 'restoreSession': {
            const events = this.sessionManager.restoreSession(msg.id);
            const state = this.sessionManager.getCurrentState();
            this.planStore.setActiveSession(state);
            this.post('plan', { plan: state?.plan || { steps: [], updatedAt: 0 } });
            this.post('restore', { events });
            break;
          }
          case 'deleteSession':
            this.sessionManager.deleteSession(msg.id);
            this.showHistory();
            break;
          case 'requestState':
            await this.sendState();
            break;
          case 'refreshModels':
            vscode.commands.executeCommand('dpl-assistant.refreshModels');
            break;
          case 'configureTools':
            vscode.commands.executeCommand('dpl-assistant.configureTools');
            break;
          case 'acceptChange':
            this.pendingChanges.accept(msg.filePath);
            break;
          case 'rejectChange':
            await this.pendingChanges.reject(msg.filePath);
            break;
          case 'acceptAllChanges':
            this.pendingChanges.acceptAll();
            break;
          case 'rejectAllChanges':
            await this.pendingChanges.rejectAll();
            break;
          case 'viewDiff':
            await this.pendingChanges.showDiff(msg.filePath);
            break;
        }
      } catch (err: any) {
        this.post('error', { text: err.message });
      }
    });

    // Live-update the review panel as changes are registered/accepted/rejected
    this.pendingDisposable?.dispose();
    this.pendingDisposable = this.pendingChanges.onChange(changes => {
      this.post('pendingChanges', { changes });
    });

    // Live-update the plan widget as the agent calls plan_set / plan_update_step
    this.planDisposable?.dispose();
    this.planDisposable = this.planStore.onChange((_sid, plan) => {
      this.post('plan', { plan });
    });

    setTimeout(() => this.sendState(), 150);
  }

  /** Called externally (e.g. by the refreshModels command) to re-send state. */
  refreshState(): void {
    void this.sendState();
  }

  refreshContext(): void {
    const items = this.contextManager.getItems().map((item, i) => {
      let label: string;
      if (item.type === 'file') label = item.path.split(/[\\/]/).pop() || item.path;
      else if (item.type === 'selection') label = `${item.path.split(/[\\/]/).pop()}:${item.startLine}`;
      else label = item.label;
      return { index: i, label };
    });
    this.post('context', { items });
  }

  private async pickContext(): Promise<void> {
    const options = [
      { label: 'File / Folder', type: 'file' },
      { label: 'GitHub (owner/repo/path)', type: 'github' },
      { label: 'Bitbucket (project/repo/path)', type: 'bitbucket' },
      { label: 'Confluence (spaceKey/title)', type: 'confluence' },
      { label: 'Web URL', type: 'url' },
    ];
    const picked = await vscode.window.showQuickPick(options, { placeHolder: 'Add Context' });
    if (!picked) return;
    const t = (picked as any).type;
    if (t === 'file') {
      const uris = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: true });
      if (uris?.[0]) { this.contextManager.addFile(uris[0].fsPath); this.refreshContext(); }
    } else {
      const ref = await vscode.window.showInputBox({ prompt: `Enter ${t} reference` });
      if (ref) { await this.contextManager.addExternal(t, ref); this.refreshContext(); }
    }
  }

  private showHistory(): void {
    const sessions = this.sessionManager.listSessions().map(s => ({
      id: s.sessionId,
      title: s.title,
      mode: s.mode,
      date: new Date(s.created).toLocaleString(),
      ago: this.timeAgo(s.created),
    }));
    this.post('sessions', { sessions });
  }

  private timeAgo(ts: number): string {
    const d = Date.now() - ts;
    const m = Math.floor(d / 60000);
    if (m < 1) return 'now';
    if (m < 60) return m + 'm ago';
    const h = Math.floor(m / 60);
    if (h < 24) return h + 'h ago';
    return Math.floor(h / 24) + 'd ago';
  }

  private async sendState(): Promise<void> {
    const providers = this.providerRegistry.getAll();
    const activeId = this.providerRegistry.getActiveId();
    const activeProvider = this.providerRegistry.getActive();
    const authed = await activeProvider.isAuthenticated();

    const providerItems = [];
    for (const p of providers) {
      providerItems.push({ id: p.id, name: p.displayName });
    }

    let modelItems: { id: string; name: string }[] = [];
    try {
      const models = await activeProvider.getModels();
      modelItems = models.map(m => ({ id: m.id, name: m.name }));
      if (!this.providerRegistry.selectedModel && models.length > 0) {
        this.providerRegistry.selectedModel = models[0].id;
      }
    } catch { /* ignore */ }

    this.post('state', {
      providers: providerItems,
      activeProvider: activeId,
      models: modelItems,
      selectedModel: this.providerRegistry.selectedModel,
      authenticated: authed,
    });
    const state = this.sessionManager.getCurrentState();
    if (state) this.post('plan', { plan: state.plan });
  }

  private async handleSend(text: string, mode: AgentMode): Promise<void> {
    const provider = this.providerRegistry.getActive();
    const authed = await provider.isAuthenticated();
    if (!authed) {
      this.post('assistantMsg', { text: 'Not signed in to ' + provider.displayName + '. Select a provider and sign in using the dropdown at the bottom of the chat.' });
      return;
    }

    const skillMatch = this.skillRegistry.matchCommand(text);
    let actualMessage = text;
    let actualMode = mode;
    if (skillMatch) {
      actualMessage = this.skillRegistry.expandPrompt(skillMatch.skill, skillMatch.userInput);
      if (skillMatch.skill.mode) actualMode = skillMatch.skill.mode;
    }

    if (!this.sessionManager.sessionId) {
      this.sessionManager.startSession(actualMode, this.providerRegistry.getActiveId(), this.providerRegistry.selectedModel || 'default');
    }
    const state = this.sessionManager.ensureState();
    this.planStore.setActiveSession(state);
    this.sessionManager.recordEvent({ type: 'user', content: text });
    this.post('startResponse', {});
    // Clear any leftover stats UI from the previous turn; pending changes
    // from prior turns are kept until the user explicitly accepts/rejects.
    this.post('stats', { files: [] });

    // Track file change stats
    const fileStats = new Map<string, { added: number; removed: number }>();

    try {
      await this.agentLoop.run(actualMessage, actualMode, state, (event: AgentEvent) => {
        if (event.type === 'tool_call') this.sessionManager.recordEvent({ type: 'tool_call', tool: event.toolName, args: event.toolArgs });
        else if (event.type === 'tool_result') {
          this.sessionManager.recordEvent({ type: 'tool_result', tool: event.toolName, content: event.content, success: !event.content.startsWith('Error:') });

          // Parse stats from tool output: [STATS:filepath:+N:-M]
          const statsMatch = event.content.match(/\[STATS:(.+?):\+(\d+):-(\d+)\]/);
          if (statsMatch) {
            const fp = statsMatch[1].replace(/\\/g, '/').split('/').pop() || statsMatch[1];
            const added = parseInt(statsMatch[2]);
            const removed = parseInt(statsMatch[3]);
            const existing = fileStats.get(fp) || { added: 0, removed: 0 };
            fileStats.set(fp, { added: existing.added + added, removed: existing.removed + removed });

            // Send updated stats to webview
            const files: { name: string; added: number; removed: number }[] = [];
            fileStats.forEach((v, k) => files.push({ name: k, added: v.added, removed: v.removed }));
            this.post('stats', { files });
          }
        }
        else if (event.type === 'done' || event.type === 'text') this.sessionManager.recordEvent({ type: 'assistant', content: event.content });
        else if (event.type === 'thinking') this.sessionManager.recordEvent({ type: 'thinking', content: event.content });
        else if (event.type === 'error') this.sessionManager.recordEvent({ type: 'error', content: event.content });

        this.post('event', {
          eventType: event.type,
          content: event.content,
          toolName: event.toolName,
          toolArgs: event.toolArgs ? JSON.stringify(event.toolArgs, null, 2) : undefined,
        });
      }, undefined);
    } catch (err: any) {
      this.post('event', { eventType: 'error', content: err.message });
    }

    // If auto-approve is on, silently accept any changes made this turn.
    const autoApprove = vscode.workspace.getConfiguration('dpl-assistant').get<boolean>('autoApproveChanges', false);
    if (autoApprove && this.pendingChanges.count() > 0) {
      this.pendingChanges.acceptAll();
    }

    // Persist LLM state so restoreSession() can rehydrate full context.
    this.sessionManager.persistState();

    this.post('endResponse', { pendingChanges: this.pendingChanges.list() });
  }

  private post(type: string, data: any): void {
    this.webviewView?.webview.postMessage({ type, ...data });
  }

  private getHtml(): string {
    const h = [
      '<!DOCTYPE html><html><head><meta charset="UTF-8"><style>',
      '*{box-sizing:border-box;margin:0;padding:0}',
      'body{font-family:var(--vscode-font-family,sans-serif);font-size:13px;color:var(--vscode-foreground);background:var(--vscode-sideBar-background,var(--vscode-editor-background));height:100vh;display:flex;flex-direction:column;overflow:hidden}',
      // Header
      '.hdr{display:flex;align-items:center;padding:5px 10px;gap:5px;border-bottom:1px solid var(--vscode-panel-border)}',
      '.hdr b{font-size:11px;text-transform:uppercase;letter-spacing:.5px}',
      '.hdr .sp{flex:1}',
      '.ib{background:none;border:none;cursor:pointer;color:var(--vscode-foreground);padding:2px 5px;border-radius:3px;font-size:14px;opacity:.6}',
      '.ib:hover{opacity:1;background:var(--vscode-toolbar-hoverBackground)}',
      // Messages
      '#msgs{flex:1;overflow-y:auto;padding:10px 12px}',
      '.welcome{text-align:center;padding:40px 16px}',
      '.wav{width:32px;height:32px;border-radius:50%;background:var(--vscode-button-background);display:inline-flex;align-items:center;justify-content:center;color:var(--vscode-button-foreground);font-size:16px;font-weight:bold;margin-bottom:12px}',
      '.m{margin-bottom:12px;line-height:1.5}',
      '.m.user{padding:8px 12px;background:var(--vscode-input-background);border-radius:8px;border-left:3px solid var(--vscode-textLink-foreground)}',
      '.m.assistant{padding:4px 0}',
      '.m.assistant pre{background:var(--vscode-textCodeBlock-background);padding:8px;border-radius:4px;overflow-x:auto;margin:4px 0;font-size:12px}',
      '.m.assistant code{font-family:var(--vscode-editor-font-family,monospace);font-size:12px}',
      // Turn wrapper + activity (Copilot-style collapsible reasoning)
      '.turn{margin-bottom:14px}',
      '.act{margin:2px 0 6px;border:1px solid var(--vscode-panel-border);border-radius:6px;background:transparent;overflow:hidden}',
      '.act.empty{display:none}',
      '.act-hdr{display:flex;align-items:center;gap:6px;padding:4px 10px;cursor:pointer;font-size:11px;color:var(--vscode-descriptionForeground);user-select:none}',
      '.act-hdr:hover{background:var(--vscode-toolbar-hoverBackground)}',
      '.act-caret{display:inline-block;width:10px;font-size:9px;transition:transform .12s;opacity:.7}',
      '.act.open .act-caret{transform:rotate(90deg)}',
      '.act-sum{flex:1;display:flex;align-items:center;gap:6px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
      '.act-sum .dot{display:inline-block;width:4px;height:4px;border-radius:50%;background:var(--vscode-descriptionForeground);opacity:.5}',
      '.act-sum b{color:var(--vscode-foreground);font-weight:500}',
      '.act-sum .spin{display:inline-block;width:10px;height:10px;border:1.5px solid var(--vscode-descriptionForeground);border-top-color:transparent;border-radius:50%;animation:sp 1s linear infinite}',
      '@keyframes sp{to{transform:rotate(360deg)}}',
      '.act-body{display:none;padding:4px 8px 6px;border-top:1px solid var(--vscode-panel-border);background:var(--vscode-editor-background)}',
      '.act.open .act-body{display:block}',
      '.act-body .m.assistant{font-size:12px;opacity:.85;padding:2px 2px;margin-bottom:6px;border-left:2px solid var(--vscode-panel-border);padding-left:8px}',
      '.act-body .tc{margin:4px 0}',
      '.act-body .think{margin:4px 0}',
      // Tool calls
      '.tc{margin:4px 0;border:1px solid var(--vscode-panel-border);border-radius:4px;overflow:hidden}',
      '.tch{display:flex;align-items:center;gap:4px;padding:5px 8px;font-size:12px;cursor:pointer;color:var(--vscode-descriptionForeground)}',
      '.tch:hover{background:var(--vscode-toolbar-hoverBackground)}',
      '.tch b{color:var(--vscode-foreground);font-weight:500}',
      '.tcb{padding:6px 8px;font-size:11px;max-height:150px;overflow-y:auto;display:none;border-top:1px solid var(--vscode-panel-border)}',
      '.tcb.open{display:block}',
      '.tcb pre{white-space:pre-wrap;word-break:break-all}',
      '.tok{color:var(--vscode-testing-iconPassed);margin-left:auto}',
      '.ter{color:var(--vscode-testing-iconFailed);margin-left:auto}',
      '.think{margin:4px 0;padding:4px 8px;border-left:2px solid var(--vscode-descriptionForeground);color:var(--vscode-descriptionForeground);font-style:italic;font-size:12px}',
      '.ldots::after{content:"";animation:dt 1.5s infinite}',
      '@keyframes dt{0%,20%{content:"."}40%{content:".."}60%,100%{content:"..."}}',
      // Context chips
      '.ctx{display:flex;flex-wrap:wrap;gap:3px;padding:2px 12px}',
      '.ctx:empty{display:none}',
      '.chip{display:inline-flex;align-items:center;gap:3px;padding:1px 6px;background:var(--vscode-badge-background);color:var(--vscode-badge-foreground);border-radius:8px;font-size:10px}',
      '.chip .x{cursor:pointer;opacity:.6;font-size:11px}',
      '.chip .x:hover{opacity:1}',
      // Input section
      '.bottom{border-top:1px solid var(--vscode-panel-border);padding:8px 12px 4px;flex-shrink:0}',
      '.iw{border:1px solid var(--vscode-input-border,var(--vscode-panel-border));border-radius:6px;background:var(--vscode-input-background)}',
      '.iw:focus-within{border-color:var(--vscode-focusBorder)}',
      '.iw textarea{width:100%;padding:6px 8px;border:none;background:transparent;color:var(--vscode-input-foreground);font-family:var(--vscode-font-family,sans-serif);font-size:13px;resize:none;min-height:36px;max-height:140px;outline:none}',
      '.iw textarea::placeholder{color:var(--vscode-input-placeholderForeground)}',
      '.isr{display:flex;justify-content:flex-end;padding:0 4px 3px}',
      '.ctrls{display:flex;align-items:center;gap:4px;padding:4px 0 0;flex-wrap:wrap}',
      '.pill{display:inline-flex;align-items:center;gap:3px;padding:2px 8px;border-radius:10px;font-size:11px;cursor:pointer;border:1px solid var(--vscode-panel-border);background:transparent;color:var(--vscode-foreground);font-family:inherit}',
      '.pill:hover{background:var(--vscode-toolbar-hoverBackground)}',
      // Select dropdowns — native HTML selects styled to match VS Code
      '.sel{background:var(--vscode-dropdown-background,var(--vscode-input-background));color:var(--vscode-dropdown-foreground,var(--vscode-foreground));border:1px solid var(--vscode-dropdown-border,var(--vscode-panel-border));border-radius:4px;padding:2px 4px;font-size:11px;font-family:inherit;cursor:pointer;outline:none;max-width:120px}',
      '.sel:focus{border-color:var(--vscode-focusBorder)}',
      // Status row
      '.sbar{display:flex;align-items:center;gap:4px;padding:3px 10px 5px;font-size:11px;color:var(--vscode-descriptionForeground);flex-wrap:wrap}',
      '.sdot{width:6px;height:6px;border-radius:50%;flex-shrink:0}',
      '.sdot.on{background:var(--vscode-testing-iconPassed)}',
      '.sdot.off{background:var(--vscode-testing-iconFailed)}',
      '.sbar .sp{flex:1}',
      // Sessions panel
      '.spanel{display:none;border-bottom:1px solid var(--vscode-panel-border);max-height:220px;overflow-y:auto;flex-shrink:0}',
      '.spanel.open{display:block}',
      '.sphdr{display:flex;align-items:center;padding:6px 10px;font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--vscode-descriptionForeground);border-bottom:1px solid var(--vscode-panel-border)}',
      '.sphdr .sp{flex:1}',
      '.sitem{padding:6px 10px;cursor:pointer;border-bottom:1px solid var(--vscode-panel-border)}',
      '.sitem:hover{background:var(--vscode-list-hoverBackground)}',
      '.sitem .st{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.sitem .sm{font-size:10px;color:var(--vscode-descriptionForeground);display:flex;justify-content:space-between;margin-top:2px}',
      '.sitem .sdel{opacity:0;background:none;border:none;color:var(--vscode-testing-iconFailed);cursor:pointer;font-size:12px}',
      '.sitem:hover .sdel{opacity:.6}',
      '.sitem .sdel:hover{opacity:1}',
      '.sempty{padding:20px;text-align:center;color:var(--vscode-descriptionForeground);font-size:11px}',
      // Stats bar
      '.statsbar{display:none;padding:4px 10px;border-bottom:1px solid var(--vscode-panel-border);font-size:11px;color:var(--vscode-descriptionForeground);flex-shrink:0;overflow-x:auto;white-space:nowrap}',
      '.statsbar.show{display:flex;align-items:center;gap:6px}',
      '.sf{display:inline-flex;align-items:center;gap:3px;padding:1px 6px;background:var(--vscode-editor-background);border-radius:3px;border:1px solid var(--vscode-panel-border)}',
      '.sf .fn{color:var(--vscode-foreground);font-weight:500}',
      '.sf .plus{color:var(--vscode-testing-iconPassed)}',
      '.sf .minus{color:var(--vscode-testing-iconFailed)}',
      '.stats-summary{font-weight:600;color:var(--vscode-foreground);margin-right:4px}',
      // Review-changes panel
      '.review{margin:8px 0;border:1px solid var(--vscode-panel-border);border-radius:6px;background:var(--vscode-editor-background);overflow:hidden}',
      '.review-hdr{display:flex;align-items:center;gap:6px;padding:6px 10px;font-size:12px;font-weight:600;background:var(--vscode-sideBarSectionHeader-background,var(--vscode-editor-background));border-bottom:1px solid var(--vscode-panel-border)}',
      '.review-hdr .sp{flex:1}',
      '.review-hdr .mini{font-size:11px;font-weight:500;padding:2px 8px;border-radius:3px;cursor:pointer;border:1px solid var(--vscode-panel-border);background:transparent;color:var(--vscode-foreground);font-family:inherit}',
      '.review-hdr .mini:hover{background:var(--vscode-toolbar-hoverBackground)}',
      '.review-hdr .mini.accept{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border-color:transparent}',
      '.review-hdr .mini.accept:hover{background:var(--vscode-button-hoverBackground)}',
      '.review-hdr .mini.reject{color:var(--vscode-errorForeground)}',
      '.rfile{display:flex;align-items:center;gap:6px;padding:5px 10px;border-top:1px solid var(--vscode-panel-border);font-size:12px}',
      '.rfile:first-of-type{border-top:none}',
      '.rfile:hover{background:var(--vscode-list-hoverBackground)}',
      '.rfile .rname{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}',
      '.rfile .rname:hover{text-decoration:underline}',
      '.rfile .rkind{font-size:10px;padding:1px 5px;border-radius:3px;background:var(--vscode-badge-background);color:var(--vscode-badge-foreground);text-transform:uppercase}',
      '.rfile .rstats{font-size:11px}',
      '.rfile .rstats .plus{color:var(--vscode-testing-iconPassed)}',
      '.rfile .rstats .minus{color:var(--vscode-testing-iconFailed)}',
      '.rfile .rbtn{background:none;border:none;cursor:pointer;padding:2px 5px;border-radius:3px;color:var(--vscode-foreground);font-size:13px;opacity:.7;font-family:inherit}',
      '.rfile .rbtn:hover{background:var(--vscode-toolbar-hoverBackground);opacity:1}',
      '.rfile .rbtn.ok{color:var(--vscode-testing-iconPassed)}',
      '.rfile .rbtn.no{color:var(--vscode-errorForeground)}',
      // Plan widget (todo checklist) — pinned between messages and input
      '.plan{display:none;border-top:1px solid var(--vscode-panel-border);background:var(--vscode-sideBarSectionHeader-background,var(--vscode-editor-background));flex-shrink:0;font-size:12px;max-height:240px;overflow-y:auto}',
      '.plan.show{display:block}',
      '.plan-hdr{display:flex;align-items:center;gap:6px;padding:5px 10px;cursor:pointer;user-select:none}',
      '.plan-hdr:hover{background:var(--vscode-toolbar-hoverBackground)}',
      '.plan-caret{display:inline-block;width:10px;font-size:9px;transition:transform .12s;opacity:.7}',
      '.plan.open .plan-caret{transform:rotate(90deg)}',
      '.plan-title{font-weight:600;font-size:11px;text-transform:uppercase;letter-spacing:.4px;color:var(--vscode-descriptionForeground)}',
      '.plan-sum{flex:1;color:var(--vscode-foreground);font-size:11px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
      '.plan-bar{flex-shrink:0;width:60px;height:4px;background:var(--vscode-panel-border);border-radius:2px;overflow:hidden}',
      '.plan-bar-fill{height:100%;background:var(--vscode-progressBar-background,var(--vscode-textLink-foreground));transition:width .2s}',
      '.plan-body{display:none;padding:2px 10px 6px}',
      '.plan.open .plan-body{display:block}',
      '.pstep{display:flex;align-items:flex-start;gap:6px;padding:3px 2px;font-size:12px;line-height:1.35}',
      '.pstep .pi{flex-shrink:0;width:14px;display:inline-flex;align-items:center;justify-content:center;margin-top:1px}',
      '.pstep.done{opacity:.6;text-decoration:line-through}',
      '.pstep.prog{color:var(--vscode-foreground)}',
      '.pstep.prog .pi{color:var(--vscode-textLink-foreground)}',
      '.pstep.cancel{opacity:.5;text-decoration:line-through;color:var(--vscode-errorForeground)}',
      '.pstep.prog{animation:pstep-pulse 1.4s ease-in-out infinite}',
      '@keyframes pstep-pulse{0%,100%{opacity:1}50%{opacity:.65}}',
      // Notes (compactor etc.)
      '.note{margin:6px 0;padding:4px 8px;font-size:11px;color:var(--vscode-descriptionForeground);background:var(--vscode-editor-background);border-left:2px solid var(--vscode-textLink-foreground);border-radius:3px;opacity:.85}',
      // Live thinking stream
      '.think.live::after{content:"\u258C";animation:blink 1s steps(2) infinite;margin-left:2px}',
      '@keyframes blink{50%{opacity:0}}',
      '</style></head><body>',

      // Header
      '<div class="hdr">',
      '  <b>Chat</b><span class="sp"></span>',
      '  <button class="ib" id="toolsBtn" title="Configure Tools">&#9881;</button>',
      '  <button class="ib" id="histBtn" title="History">&#9776;</button>',
      '  <button class="ib" id="newBtn" title="New Chat" style="font-size:16px">+</button>',
      '</div>',

      // Sessions panel (collapsible, in-panel)
      '<div class="spanel" id="spanel">',
      '  <div class="sphdr">Sessions <span class="sp"></span> <button class="ib" id="closeHist" style="font-size:12px;opacity:.5" title="Close">&times;</button></div>',
      '  <div id="slist"></div>',
      '</div>',

      // Stats bar
      '<div class="statsbar" id="statsbar"></div>',

      // Messages
      '<div id="msgs">',
      '  <div class="welcome"><div class="wav">D</div><div>Hi! How can I help you today?</div></div>',
      '</div>',

      // Plan widget (pinned between messages and input — above context chips)
      '<div class="plan" id="plan">',
      '  <div class="plan-hdr" id="planHdr">',
      '    <span class="plan-caret">\u25B8</span>',
      '    <span class="plan-title">Plan</span>',
      '    <span class="plan-sum" id="planSum"></span>',
      '    <span class="plan-bar"><span class="plan-bar-fill" id="planBar"></span></span>',
      '  </div>',
      '  <div class="plan-body" id="planBody"></div>',
      '</div>',

      // Context chips
      '<div class="ctx" id="ctx"></div>',

      // Input section
      '<div class="bottom">',
      '  <div class="iw">',
      '    <textarea id="inp" placeholder="Describe what to build" rows="1"></textarea>',
      '    <div class="isr">',
      '      <button class="ib" id="stopBtn" style="display:none" title="Stop">&#9632;</button>',
      '      <button class="ib" id="sendBtn" title="Send (Ctrl+Enter)">&#10148;</button>',
      '    </div>',
      '  </div>',
      '  <div class="ctrls">',
      '    <button class="pill" id="ctxBtn" title="Add context">+</button>',
      '    <select class="sel" id="modeSelect" title="Mode">',
      '      <option value="agent">Agent</option>',
      '      <option value="ask">Ask</option>',
      '      <option value="plan">Plan</option>',
      '      <option value="debug">Debug</option>',
      '    </select>',
      '    <button class="pill" id="toolsPill" title="Configure Tools">&#128295; Tools</button>',
      '  </div>',
      '</div>',

      // Status bar with provider and model dropdowns
      '<div class="sbar">',
      '  <span class="sdot off" id="sdot"></span>',
      '  <select class="sel" id="provSelect" title="LLM System"></select>',
      '  <span style="opacity:.3">&#8226;</span>',
      '  <select class="sel" id="modelSelect" title="Model"></select>',
      '  <button class="ib" id="refreshModelsBtn" title="Refresh models" style="font-size:11px;padding:1px 4px">&#8635;</button>',
      '  <span class="sp"></span>',
      '</div>',

      '<script>',
      'var V=acquireVsCodeApi();',
      'var msgs=document.getElementById("msgs");',
      'var inp=document.getElementById("inp");',
      'var sendBtn=document.getElementById("sendBtn");',
      'var stopBtn=document.getElementById("stopBtn");',
      'var ctxEl=document.getElementById("ctx");',
      'var provSelect=document.getElementById("provSelect");',
      'var modelSelect=document.getElementById("modelSelect");',
      'var modeSelect=document.getElementById("modeSelect");',
      'var sdot=document.getElementById("sdot");',
      'var statsbar=document.getElementById("statsbar");',
      'var planEl=document.getElementById("plan");',
      'var planHdr=document.getElementById("planHdr");',
      'var planSum=document.getElementById("planSum");',
      'var planBar=document.getElementById("planBar");',
      'var planBody=document.getElementById("planBody");',
      'var running=false,curS=null,sBuf="";',
      'var curTurn=null;',
      'var liveThink=null;',
      '',
      // Request initial state
      'V.postMessage({command:"requestState"});',
      '',
      // Event handlers
      'var spanel=document.getElementById("spanel");',
      'var slist=document.getElementById("slist");',
      'document.getElementById("histBtn").onclick=function(){spanel.classList.toggle("open");if(spanel.classList.contains("open"))V.postMessage({command:"showHistory"})};',
      'document.getElementById("closeHist").onclick=function(){spanel.classList.remove("open")};',
      'document.getElementById("newBtn").onclick=function(){V.postMessage({command:"newChat"})};',
      'document.getElementById("ctxBtn").onclick=function(){V.postMessage({command:"addContext"})};',
      'document.getElementById("toolsBtn").onclick=function(){V.postMessage({command:"configureTools"})};',
      'document.getElementById("toolsPill").onclick=function(){V.postMessage({command:"configureTools"})};',
      'sendBtn.onclick=doSend;',
      'stopBtn.onclick=function(){V.postMessage({command:"abort"})};',
      'inp.onkeydown=function(e){if(e.key==="Enter"&&(e.ctrlKey||e.metaKey))doSend()};',
      'inp.oninput=function(){inp.style.height="auto";inp.style.height=Math.min(inp.scrollHeight,140)+"px"};',
      '',
      // Provider and model change handlers
      'provSelect.onchange=function(){V.postMessage({command:"changeProvider",value:provSelect.value})};',
      'modelSelect.onchange=function(){V.postMessage({command:"changeModel",value:modelSelect.value})};',
      'document.getElementById("refreshModelsBtn").onclick=function(){V.postMessage({command:"refreshModels"})};',
      '',
      'function doSend(){',
      '  var t=inp.value.trim();if(!t||running)return;',
      '  var w=msgs.querySelector(".welcome");if(w)w.remove();',
      '  addMsg("user",t);',
      '  V.postMessage({command:"send",text:t,mode:modeSelect.value});',
      '  inp.value="";inp.style.height="auto";',
      '}',
      '',
      'function setRun(r){running=r;sendBtn.disabled=r;sendBtn.style.display=r?"none":"inline";stopBtn.style.display=r?"inline":"none"}',
      '',
      'function addMsg(r,c){var d=document.createElement("div");d.className="m "+r;if(r==="assistant")d.innerHTML=md(c);else d.textContent=c;msgs.appendChild(d);msgs.scrollTop=msgs.scrollHeight;return d}',
      '',
      // ===== Turn + Activity helpers =====
      'function startTurn(){',
      '  var t=document.createElement("div");t.className="turn";',
      '  var act=document.createElement("div");act.className="act empty";',
      '  var hdr=document.createElement("div");hdr.className="act-hdr";',
      '  hdr.innerHTML=\'<span class="act-caret">\u25B8</span><span class="act-sum"><span class="spin"></span> <b>Working</b></span>\';',
      '  hdr.onclick=function(){act.classList.toggle("open")};',
      '  var body=document.createElement("div");body.className="act-body";',
      '  act.appendChild(hdr);act.appendChild(body);t.appendChild(act);',
      '  msgs.appendChild(t);',
      '  var turn={el:t,act:act,hdr:hdr,body:body,sum:hdr.querySelector(".act-sum"),toolCount:0,toolNames:[],thinkCount:0,narrCount:0,start:Date.now(),done:false};',
      '  return turn;',
      '}',
      '',
      'function ensureTurn(){if(!curTurn)curTurn=startTurn();return curTurn}',
      '',
      'function activityShow(t){t.act.classList.remove("empty")}',
      '',
      'function updateActSummary(t){',
      '  if(!t)return;',
      '  var parts=[];',
      '  if(t.toolCount>0){var uniq=[];t.toolNames.forEach(function(n){if(uniq.indexOf(n)===-1)uniq.push(n)});',
      '    parts.push("Used "+t.toolCount+" tool"+(t.toolCount>1?"s":"")+(uniq.length?" ("+uniq.slice(0,3).join(", ")+(uniq.length>3?", \u2026":"")+")":""));}',
      '  if(t.thinkCount>0)parts.push("Thought "+t.thinkCount+"\u00d7");',
      '  var dur=Math.max(0,Math.round((Date.now()-t.start)/1000));',
      '  if(dur>0)parts.push(dur+"s");',
      '  var html=t.done?\'<b>\u2713 \'+(parts.length?esc(parts.join(" \u00b7 ")):"Done")+\'</b>\':\'<span class="spin"></span> <b>Working\u2026</b>\'+(parts.length?\' <span class="dot"></span> <span>\'+esc(parts.join(" \u00b7 "))+\'</span>\':\'\');',
      '  t.sum.innerHTML=html;',
      '}',
      '',
      'function finalizeTurn(t){if(!t||t.done)return;t.done=true;updateActSummary(t)}',
      '',
      'function addTC(n,a){',
      '  var t=ensureTurn();',
      '  var d=document.createElement("div");d.className="tc";',
      '  var hdr=document.createElement("div");hdr.className="tch";',
      '  hdr.innerHTML="<b>"+esc(n)+"</b> <span class=\\"ldots\\"></span>";',
      '  var body=document.createElement("div");body.className="tcb";',
      '  body.innerHTML="<pre>"+esc(a||"")+"</pre>";',
      '  hdr.onclick=function(e){e.stopPropagation();body.classList.toggle("open")};',
      '  d.appendChild(hdr);d.appendChild(body);',
      '  t.body.appendChild(d);',
      '  t.toolCount++;t.toolNames.push(n);',
      '  activityShow(t);updateActSummary(t);',
      '  msgs.scrollTop=msgs.scrollHeight;',
      '}',
      '',
      'function addTR(n,c,ok){',
      '  var root=curTurn?curTurn.body:msgs;',
      '  var cs=root.querySelectorAll(".tc");',
      '  for(var i=cs.length-1;i>=0;i--){',
      '    var b=cs[i].querySelector(".tch b");',
      '    if(b&&b.textContent===n){',
      '      var ld=cs[i].querySelector(".ldots");if(ld)ld.remove();',
      '      var s=document.createElement("span");s.className=ok?"tok":"ter";s.textContent=ok?"\\u2713":"\\u2717";',
      '      cs[i].querySelector(".tch").appendChild(s);',
      '      var p=cs[i].querySelector(".tcb pre");if(p)p.textContent+="\\n---\\n"+c;',
      '      break;',
      '    }',
      '  }',
      '  msgs.scrollTop=msgs.scrollHeight;',
      '}',
      '',
      'function addThink(c){',
      '  var t=ensureTurn();',
      '  var d=document.createElement("div");d.className="think";d.textContent=c;',
      '  t.body.appendChild(d);',
      '  t.thinkCount++;activityShow(t);updateActSummary(t);',
      '  msgs.scrollTop=msgs.scrollHeight;',
      '}',
      '',
      // Plan widget (pinned top) + inline plan card (per-turn)
      'planHdr.onclick=function(){planEl.classList.toggle("open")};',
      'function stepsHtml(steps){',
      '  var html="";',
      '  steps.forEach(function(s,i){',
      '    var cls=s.status==="completed"?"done":s.status==="in_progress"?"prog":s.status==="cancelled"?"cancel":"";',
      '    var icon=s.status==="completed"?"\u2713":s.status==="in_progress"?"\u25B6":s.status==="cancelled"?"\u2717":"\u25CB";',
      '    html+="<div class=\\"pstep "+cls+"\\"><span class=\\"pi\\">"+icon+"</span><span>"+(i+1)+". "+esc(s.text)+"</span></div>";',
      '  });',
      '  return html;',
      '}',
      '',
      'function renderPlan(plan){',
      '  if(!plan||!plan.steps||plan.steps.length===0){planEl.classList.remove("show","open");planBody.innerHTML="";planSum.textContent="";planBar.style.width="0%";return}',
      '  var steps=plan.steps;',
      '  var done=0;',
      '  steps.forEach(function(s){if(s.status==="completed")done++});',
      '  var pct=steps.length?Math.round((done/steps.length)*100):0;',
      '  planBar.style.width=pct+"%";',
      '  var active=steps.find(function(s){return s.status==="in_progress"});',
      '  planSum.textContent=(active?active.text:(done===steps.length?"All steps complete":steps.length+" step"+(steps.length>1?"s":"")))+" \u00b7 "+done+"/"+steps.length;',
      '  planBody.innerHTML=stepsHtml(steps);',
      '  planEl.classList.add("show","open");',
      '}',
      '',
      'function addNote(c){var d=document.createElement("div");d.className="note";d.textContent=c;msgs.appendChild(d);msgs.scrollTop=msgs.scrollHeight}',
      '',
      // When a tool call or thinking interrupts streaming, demote the in-flight
      // streaming bubble to "narration" inside the activity so only the final
      // summary stays in the main chat area.
      'function demoteCurStream(){',
      '  if(!curS)return;',
      '  if(sBuf&&sBuf.trim().length>0){',
      '    var t=ensureTurn();',
      '    curS.classList.add("narration");',
      '    t.body.appendChild(curS);',
      '    t.narrCount++;activityShow(t);updateActSummary(t);',
      '  }else{',
      '    if(curS.parentNode)curS.parentNode.removeChild(curS);',
      '  }',
      '  curS=null;sBuf="";',
      '}',
      '',
      // Review-changes panel
      'var reviewEl=null;',
      'function renderReview(changes){',
      '  if(!changes||changes.length===0){if(reviewEl){reviewEl.remove();reviewEl=null}return}',
      '  if(!reviewEl){reviewEl=document.createElement("div");reviewEl.className="review";msgs.appendChild(reviewEl)}',
      '  var totalA=0,totalR=0;changes.forEach(function(c){totalA+=c.added;totalR+=c.removed});',
      '  var html=\'<div class="review-hdr"><span>Review changes</span> <span style="font-size:11px;opacity:.7">\'+changes.length+" file"+(changes.length>1?"s":"")+\' \u00b7 <span style="color:var(--vscode-testing-iconPassed)">+\'+totalA+\'</span> <span style="color:var(--vscode-testing-iconFailed)">-\'+totalR+\'</span></span><span class="sp"></span>\';',
      '  html+=\'<button class="mini reject" data-act="rejectAll">Reject all</button>\';',
      '  html+=\'<button class="mini accept" data-act="acceptAll">Accept all</button></div>\';',
      '  changes.forEach(function(c){',
      '    html+=\'<div class="rfile" data-fp="\'+esc(c.filePath)+\'">\';',
      '    html+=\'<span class="rkind">\'+esc(c.kind)+\'</span>\';',
      '    html+=\'<span class="rname" data-act="viewDiff" title="View diff">\'+esc(c.relPath||c.fileName)+\'</span>\';',
      '    html+=\'<span class="rstats"><span class="plus">+\'+c.added+\'</span> <span class="minus">-\'+c.removed+\'</span></span>\';',
      '    html+=\'<button class="rbtn" data-act="viewDiff" title="View diff">\u25A6</button>\';',
      '    html+=\'<button class="rbtn no" data-act="reject" title="Reject">\u2717</button>\';',
      '    html+=\'<button class="rbtn ok" data-act="accept" title="Accept">\u2713</button>\';',
      '    html+=\'</div>\';',
      '  });',
      '  reviewEl.innerHTML=html;',
      '  reviewEl.querySelectorAll("[data-act]").forEach(function(el){',
      '    el.onclick=function(e){',
      '      e.stopPropagation();',
      '      var act=el.getAttribute("data-act");',
      '      var row=el.closest(".rfile");',
      '      var fp=row?row.getAttribute("data-fp"):null;',
      '      if(act==="acceptAll")V.postMessage({command:"acceptAllChanges"});',
      '      else if(act==="rejectAll")V.postMessage({command:"rejectAllChanges"});',
      '      else if(act==="accept"&&fp)V.postMessage({command:"acceptChange",filePath:fp});',
      '      else if(act==="reject"&&fp)V.postMessage({command:"rejectChange",filePath:fp});',
      '      else if(act==="viewDiff"&&fp)V.postMessage({command:"viewDiff",filePath:fp});',
      '    };',
      '  });',
      '  msgs.scrollTop=msgs.scrollHeight;',
      '}',
      '',
      // Message handler
      'window.onmessage=function(e){',
      '  var m=e.data;if(!m||!m.type)return;',
      '  switch(m.type){',
      '    case "startResponse":setRun(true);curS=null;sBuf="";liveThink=null;curTurn=startTurn();break;',
      '    case "endResponse":if(curS&&sBuf)curS.innerHTML=md(sBuf);if(liveThink){liveThink.classList.remove("live");liveThink=null}finalizeTurn(curTurn);setRun(false);curS=null;sBuf="";curTurn=null;renderReview(m.pendingChanges||[]);break;',
      '    case "pendingChanges":renderReview(m.changes||[]);break;',
      '    case "plan":renderPlan(m.plan);break;',
      '    case "clear":msgs.innerHTML=\'<div class="welcome"><div class="wav">D</div><div>Hi! How can I help you today?</div></div>\';statsbar.innerHTML="";statsbar.classList.remove("show");reviewEl=null;curTurn=null;curS=null;sBuf="";liveThink=null;renderPlan({steps:[]});break;',
      '    case "assistantMsg":addMsg("assistant",m.text);break;',
      '    case "error":addMsg("assistant","Error: "+m.text);break;',
      '',
      '    case "stats":{',
      '      var totalF=m.files.length,totalA=0,totalR=0;',
      '      var parts=[];',
      '      m.files.forEach(function(f){totalA+=f.added;totalR+=f.removed;',
      '        parts.push(\'<span class="sf"><span class="fn">\'+esc(f.name)+\'</span> <span class="plus">+\'+f.added+\'</span> <span class="minus">-\'+f.removed+"</span></span>");',
      '      });',
      '      statsbar.innerHTML=\'<span class="stats-summary">\'+totalF+" file"+(totalF>1?"s":"")+" changed</span> "+parts.join(" ");',
      '      statsbar.classList.add("show");',
      '      break;',
      '    }',
      '',
      '    case "state":{',
      '      provSelect.innerHTML="";',
      '      m.providers.forEach(function(p){',
      '        var o=document.createElement("option");o.value=p.id;o.textContent=p.name;',
      '        if(p.id===m.activeProvider)o.selected=true;',
      '        provSelect.appendChild(o);',
      '      });',
      '      modelSelect.innerHTML="";',
      '      m.models.forEach(function(mdl){',
      '        var o=document.createElement("option");o.value=mdl.id;o.textContent=mdl.name;',
      '        if(mdl.id===m.selectedModel)o.selected=true;',
      '        modelSelect.appendChild(o);',
      '      });',
      '      sdot.className="sdot "+(m.authenticated?"on":"off");',
      '      break;',
      '    }',
      '',
      '    case "context":{',
      '      ctxEl.innerHTML="";',
      '      m.items.forEach(function(it){',
      '        var c=document.createElement("span");c.className="chip";',
      '        c.innerHTML=esc(it.label)+\' <span class="x" data-i="\'+it.index+\'">\\u00d7</span>\';',
      '        c.querySelector(".x").onclick=function(){V.postMessage({command:"removeContext",index:it.index})};',
      '        ctxEl.appendChild(c);',
      '      });',
      '      break;',
      '    }',
      '',
      '    case "sessions":{',
      '      slist.innerHTML="";',
      '      if(!m.sessions||m.sessions.length===0){slist.innerHTML=\'<div class="sempty">No sessions yet</div>\';break}',
      '      m.sessions.forEach(function(s){',
      '        var d=document.createElement("div");d.className="sitem";',
      '        d.innerHTML=\'<div class="st">\'+esc(s.title)+\'</div><div class="sm"><span>\'+esc(s.mode)+" \\u00b7 "+esc(s.ago)+\'</span><button class="sdel" data-id="\'+s.id+\'">&times;</button></div>\';',
      '        d.onclick=function(e){',
      '          if(e.target.classList.contains("sdel")){V.postMessage({command:"deleteSession",id:e.target.dataset.id});return}',
      '          V.postMessage({command:"restoreSession",id:s.id});spanel.classList.remove("open");',
      '        };',
      '        slist.appendChild(d);',
      '      });',
      '      break;',
      '    }',
      '',
      '    case "restore":{',
      '      msgs.innerHTML="";curTurn=null;curS=null;sBuf="";',
      '      m.events.forEach(function(ev){',
      '        if(ev.type==="user"){finalizeTurn(curTurn);curTurn=null;addMsg("user",ev.content)}',
      '        else if(ev.type==="assistant"){ensureTurn();var d=document.createElement("div");d.className="m assistant";d.innerHTML=md(ev.content);curTurn.el.appendChild(d)}',
      '        else if(ev.type==="thinking")addThink(ev.content);',
      '        else if(ev.type==="tool_call")addTC(ev.tool,JSON.stringify(ev.args,null,2));',
      '        else if(ev.type==="tool_result")addTR(ev.tool,ev.content,ev.success!==false);',
      '        else if(ev.type==="error"){ensureTurn();var er=document.createElement("div");er.className="m assistant";er.textContent="Error: "+ev.content;curTurn.el.appendChild(er)}',
      '      });',
      '      finalizeTurn(curTurn);curTurn=null;',
      '      break;',
      '    }',
      '',
      '    case "event":{',
      '      var et=m.eventType;',
      '      if(et==="streaming"){',
      '        if(liveThink){liveThink.classList.remove("live");liveThink=null}',
      '        if(!curS){curS=document.createElement("div");curS.className="m assistant";ensureTurn().el.appendChild(curS)}',
      '        sBuf+=m.content;curS.innerHTML=md(sBuf);msgs.scrollTop=msgs.scrollHeight;',
      '      }',
      '      else if(et==="text"){if(curS){curS.innerHTML=md(sBuf+(m.content||""));curS=null;sBuf=""}else{ensureTurn();var d=document.createElement("div");d.className="m assistant";d.innerHTML=md(m.content||"");curTurn.el.appendChild(d)}}',
      '      else if(et==="thinking"){',
      '        demoteCurStream();',
      '        if(liveThink){liveThink.textContent+=m.content}',
      '        else{var t=ensureTurn();var d=document.createElement("div");d.className="think live";d.textContent=m.content;t.body.appendChild(d);t.thinkCount++;activityShow(t);updateActSummary(t);liveThink=d;msgs.scrollTop=msgs.scrollHeight;}',
      '      }',
      '      else if(et==="tool_call"){if(liveThink){liveThink.classList.remove("live");liveThink=null}demoteCurStream();addTC(m.toolName,m.toolArgs)}',
      '      else if(et==="tool_result"){addTR(m.toolName,m.content,!(m.content||"").startsWith("Error:"))}',
      '      else if(et==="error"){addMsg("assistant","Error: "+m.content)}',
      '      else if(et==="note"){addNote(m.content)}',
      '      else if(et==="done"){if(curS&&sBuf){curS.innerHTML=md(sBuf);curS=null;sBuf=""}if(liveThink){liveThink.classList.remove("live");liveThink=null}}',
      '      break;',
      '    }',
      '  }',
      '};',
      '',
      // Helpers
      'function esc(s){if(!s)return"";return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")}',
      'function md(s){if(!s)return"";var h=esc(s);h=h.replace(/\\*\\*(.+?)\\*\\*/g,"<b>$1</b>");h=h.replace(/\\n/g,"<br>");return h}',
      '</script></body></html>',
    ];
    return h.join('\n');
  }
}
