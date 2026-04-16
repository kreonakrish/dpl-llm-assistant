import * as vscode from 'vscode';
import { AgentLoop, AgentMode, AgentEvent } from '../orchestrator/AgentLoop';
import { ContextManager } from '../context/ContextManager';

export class ChatViewProvider implements vscode.WebviewViewProvider {
  private webviewView?: vscode.WebviewView;

  constructor(
    private extensionUri: vscode.Uri,
    private agentLoop: AgentLoop,
    private contextManager: ContextManager,
  ) {}

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this.webviewView = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    webviewView.webview.html = this.getHtml(webviewView.webview);

    webviewView.webview.onDidReceiveMessage(async (message) => {
      switch (message.type) {
        case 'sendMessage':
          await this.handleUserMessage(message.text, message.mode);
          break;
        case 'abort':
          this.agentLoop.abort();
          break;
        case 'clearChat':
          this.agentLoop.clearHistory();
          this.contextManager.clear();
          break;
        case 'removeContext':
          this.contextManager.removeItem(message.index);
          this.refreshContext();
          break;
      }
    });
  }

  refreshContext(): void {
    const items = this.contextManager.getItems();
    this.webviewView?.webview.postMessage({
      type: 'contextUpdate',
      items: items.map((item, i) => ({
        index: i,
        label: item.type === 'file'
          ? item.path.split(/[\\/]/).pop()
          : `${item.path.split(/[\\/]/).pop()}:${(item as any).startLine}`,
        path: item.path,
        type: item.type,
      })),
    });
  }

  private async handleUserMessage(text: string, mode: AgentMode): Promise<void> {
    this.postToWebview({ type: 'startResponse' });

    await this.agentLoop.run(text, mode, (event: AgentEvent) => {
      this.postToWebview({
        type: 'agentEvent',
        event: {
          type: event.type,
          content: event.content,
          toolName: event.toolName,
          toolArgs: event.toolArgs ? JSON.stringify(event.toolArgs, null, 2) : undefined,
        },
      });
    });

    this.postToWebview({ type: 'endResponse' });
  }

  private postToWebview(message: any): void {
    this.webviewView?.webview.postMessage(message);
  }

  private getHtml(webview: vscode.Webview): string {
    return /*html*/ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>DPL Assistant</title>
<style>
  :root {
    --bg: var(--vscode-editor-background);
    --fg: var(--vscode-editor-foreground);
    --input-bg: var(--vscode-input-background);
    --input-border: var(--vscode-input-border);
    --input-fg: var(--vscode-input-foreground);
    --button-bg: var(--vscode-button-background);
    --button-fg: var(--vscode-button-foreground);
    --button-hover: var(--vscode-button-hoverBackground);
    --border: var(--vscode-panel-border);
    --accent: var(--vscode-textLink-foreground);
    --muted: var(--vscode-descriptionForeground);
    --badge-bg: var(--vscode-badge-background);
    --badge-fg: var(--vscode-badge-foreground);
  }

  * { box-sizing: border-box; margin: 0; padding: 0; }

  body {
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--fg);
    background: var(--bg);
    height: 100vh;
    display: flex;
    flex-direction: column;
  }

  /* Mode selector */
  .mode-bar {
    display: flex;
    gap: 4px;
    padding: 8px;
    border-bottom: 1px solid var(--border);
  }

  .mode-btn {
    padding: 4px 12px;
    border: 1px solid var(--border);
    background: transparent;
    color: var(--fg);
    border-radius: 4px;
    cursor: pointer;
    font-size: 12px;
  }

  .mode-btn.active {
    background: var(--button-bg);
    color: var(--button-fg);
    border-color: var(--button-bg);
  }

  .mode-btn:hover:not(.active) {
    background: var(--vscode-toolbar-hoverBackground);
  }

  /* Context chips */
  .context-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    padding: 4px 8px;
    border-bottom: 1px solid var(--border);
    min-height: 0;
  }

  .context-bar:empty { display: none; }

  .context-chip {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    background: var(--badge-bg);
    color: var(--badge-fg);
    border-radius: 10px;
    font-size: 11px;
  }

  .context-chip .remove {
    cursor: pointer;
    opacity: 0.7;
    font-size: 14px;
    line-height: 1;
  }

  .context-chip .remove:hover { opacity: 1; }

  /* Chat messages */
  .messages {
    flex: 1;
    overflow-y: auto;
    padding: 8px;
  }

  .message {
    margin-bottom: 12px;
    line-height: 1.5;
  }

  .message.user {
    padding: 8px 12px;
    background: var(--vscode-textBlockQuote-background);
    border-radius: 8px;
    border-left: 3px solid var(--accent);
  }

  .message.assistant {
    padding: 4px 0;
  }

  .message.assistant pre {
    background: var(--vscode-textCodeBlock-background);
    padding: 8px;
    border-radius: 4px;
    overflow-x: auto;
    margin: 4px 0;
    font-size: 12px;
  }

  .message.assistant code {
    font-family: var(--vscode-editor-font-family);
    font-size: 12px;
  }

  /* Tool call display */
  .tool-call {
    margin: 6px 0;
    border: 1px solid var(--border);
    border-radius: 6px;
    overflow: hidden;
  }

  .tool-call-header {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    background: var(--vscode-toolbar-hoverBackground);
    font-size: 12px;
    cursor: pointer;
  }

  .tool-call-header .icon { font-size: 14px; }

  .tool-call-body {
    padding: 8px 10px;
    font-size: 11px;
    max-height: 200px;
    overflow-y: auto;
    display: none;
  }

  .tool-call-body.open { display: block; }

  .tool-call-body pre {
    white-space: pre-wrap;
    word-break: break-all;
  }

  .tool-status-success { color: var(--vscode-testing-iconPassed); }
  .tool-status-error { color: var(--vscode-testing-iconFailed); }

  /* Thinking block */
  .thinking {
    margin: 6px 0;
    padding: 6px 10px;
    border-left: 2px solid var(--muted);
    color: var(--muted);
    font-style: italic;
    font-size: 12px;
  }

  /* Input area */
  .input-area {
    border-top: 1px solid var(--border);
    padding: 8px;
  }

  .input-row {
    display: flex;
    gap: 6px;
  }

  .input-area textarea {
    flex: 1;
    padding: 8px;
    border: 1px solid var(--input-border);
    background: var(--input-bg);
    color: var(--input-fg);
    border-radius: 6px;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    resize: none;
    min-height: 60px;
    max-height: 200px;
  }

  .input-area textarea:focus {
    outline: 1px solid var(--accent);
    border-color: var(--accent);
  }

  .input-actions {
    display: flex;
    justify-content: space-between;
    margin-top: 6px;
  }

  .send-btn, .abort-btn, .clear-btn {
    padding: 4px 14px;
    border: none;
    border-radius: 4px;
    cursor: pointer;
    font-size: 12px;
  }

  .send-btn {
    background: var(--button-bg);
    color: var(--button-fg);
  }
  .send-btn:hover { background: var(--button-hover); }
  .send-btn:disabled { opacity: 0.5; cursor: default; }

  .abort-btn {
    background: var(--vscode-inputValidation-errorBackground);
    color: var(--fg);
    display: none;
  }

  .clear-btn {
    background: transparent;
    color: var(--muted);
    border: 1px solid var(--border);
  }

  .loading-dots::after {
    content: '';
    animation: dots 1.5s infinite;
  }

  @keyframes dots {
    0%, 20% { content: '.'; }
    40% { content: '..'; }
    60%, 100% { content: '...'; }
  }
</style>
</head>
<body>
  <div class="mode-bar">
    <button class="mode-btn active" data-mode="agent">Agent</button>
    <button class="mode-btn" data-mode="ask">Ask</button>
    <button class="mode-btn" data-mode="plan">Plan</button>
  </div>

  <div class="context-bar" id="contextBar"></div>

  <div class="messages" id="messages">
    <div class="message assistant">
      <p>Ready. Configure your API endpoint and token to get started.</p>
    </div>
  </div>

  <div class="input-area">
    <div class="input-row">
      <textarea id="input" placeholder="Ask anything or describe a task..." rows="3"></textarea>
    </div>
    <div class="input-actions">
      <button class="clear-btn" id="clearBtn">Clear</button>
      <div>
        <button class="abort-btn" id="abortBtn">Stop</button>
        <button class="send-btn" id="sendBtn">Send</button>
      </div>
    </div>
  </div>

<script>
  const vscode = acquireVsCodeApi();
  const messagesEl = document.getElementById('messages');
  const inputEl = document.getElementById('input');
  const sendBtn = document.getElementById('sendBtn');
  const abortBtn = document.getElementById('abortBtn');
  const clearBtn = document.getElementById('clearBtn');
  const contextBar = document.getElementById('contextBar');

  let currentMode = 'agent';
  let isRunning = false;
  let currentStreamEl = null;
  let streamBuffer = '';

  // Mode buttons
  document.querySelectorAll('.mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentMode = btn.dataset.mode;
    });
  });

  // Send message
  sendBtn.addEventListener('click', sendMessage);
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      sendMessage();
    }
  });

  abortBtn.addEventListener('click', () => {
    vscode.postMessage({ type: 'abort' });
  });

  clearBtn.addEventListener('click', () => {
    messagesEl.innerHTML = '';
    vscode.postMessage({ type: 'clearChat' });
  });

  function sendMessage() {
    const text = inputEl.value.trim();
    if (!text || isRunning) return;

    appendMessage('user', text);
    vscode.postMessage({ type: 'sendMessage', text, mode: currentMode });
    inputEl.value = '';
    inputEl.style.height = 'auto';
  }

  function setRunning(running) {
    isRunning = running;
    sendBtn.disabled = running;
    abortBtn.style.display = running ? 'inline-block' : 'none';
    sendBtn.style.display = running ? 'none' : 'inline-block';
  }

  function appendMessage(role, content) {
    const div = document.createElement('div');
    div.className = 'message ' + role;
    if (role === 'assistant') {
      div.innerHTML = renderMarkdown(content);
    } else {
      div.textContent = content;
    }
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return div;
  }

  function appendToolCall(toolName, args) {
    const div = document.createElement('div');
    div.className = 'tool-call';
    div.innerHTML =
      '<div class="tool-call-header" onclick="this.nextElementSibling.classList.toggle(\'open\')">' +
        '<span class="icon">&#9881;</span> ' +
        '<strong>' + escapeHtml(toolName) + '</strong>' +
        '<span class="loading-dots"></span>' +
      '</div>' +
      '<div class="tool-call-body">' +
        '<pre>' + escapeHtml(args || '') + '</pre>' +
      '</div>';
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return div;
  }

  function appendToolResult(toolName, content, success) {
    // Find the last tool call element for this tool and update it
    const toolCalls = messagesEl.querySelectorAll('.tool-call');
    for (let i = toolCalls.length - 1; i >= 0; i--) {
      const header = toolCalls[i].querySelector('.tool-call-header strong');
      if (header && header.textContent === toolName) {
        const dots = toolCalls[i].querySelector('.loading-dots');
        if (dots) dots.remove();

        const statusSpan = document.createElement('span');
        statusSpan.className = success ? 'tool-status-success' : 'tool-status-error';
        statusSpan.textContent = success ? ' ✓' : ' ✗';
        toolCalls[i].querySelector('.tool-call-header').appendChild(statusSpan);

        const body = toolCalls[i].querySelector('.tool-call-body pre');
        if (body) {
          body.textContent += '\\n---\\nResult:\\n' + content;
        }
        break;
      }
    }
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function appendThinking(content) {
    const div = document.createElement('div');
    div.className = 'thinking';
    div.textContent = content;
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  // Handle messages from extension
  window.addEventListener('message', (event) => {
    const msg = event.data;
    switch (msg.type) {
      case 'startResponse':
        setRunning(true);
        currentStreamEl = null;
        streamBuffer = '';
        break;

      case 'endResponse':
        if (currentStreamEl && streamBuffer) {
          currentStreamEl.innerHTML = renderMarkdown(streamBuffer);
        }
        setRunning(false);
        currentStreamEl = null;
        streamBuffer = '';
        break;

      case 'agentEvent': {
        const ev = msg.event;
        switch (ev.type) {
          case 'streaming':
            if (!currentStreamEl) {
              currentStreamEl = appendMessage('assistant', '');
            }
            streamBuffer += ev.content;
            // Update periodically (every 100 chars)
            currentStreamEl.innerHTML = renderMarkdown(streamBuffer);
            messagesEl.scrollTop = messagesEl.scrollHeight;
            break;

          case 'text':
            if (currentStreamEl) {
              currentStreamEl.innerHTML = renderMarkdown(streamBuffer + ev.content);
              currentStreamEl = null;
              streamBuffer = '';
            } else {
              appendMessage('assistant', ev.content);
            }
            break;

          case 'thinking':
            if (currentStreamEl) {
              currentStreamEl.innerHTML = renderMarkdown(streamBuffer);
              currentStreamEl = null;
              streamBuffer = '';
            }
            appendThinking(ev.content);
            break;

          case 'tool_call':
            if (currentStreamEl) {
              currentStreamEl.innerHTML = renderMarkdown(streamBuffer);
              currentStreamEl = null;
              streamBuffer = '';
            }
            appendToolCall(ev.toolName, ev.toolArgs);
            break;

          case 'tool_result':
            appendToolResult(ev.toolName, ev.content, !ev.content.startsWith('Error:'));
            break;

          case 'error':
            appendMessage('assistant', '**Error:** ' + ev.content);
            break;

          case 'done':
            // Final content already handled via streaming or text events
            break;
        }
        break;
      }

      case 'contextUpdate': {
        contextBar.innerHTML = '';
        for (const item of msg.items) {
          const chip = document.createElement('span');
          chip.className = 'context-chip';
          chip.innerHTML =
            (item.type === 'file' ? '&#128196; ' : '&#9998; ') +
            escapeHtml(item.label) +
            '<span class="remove" data-index="' + item.index + '">&times;</span>';
          contextBar.appendChild(chip);
        }

        contextBar.querySelectorAll('.remove').forEach(btn => {
          btn.addEventListener('click', () => {
            vscode.postMessage({ type: 'removeContext', index: parseInt(btn.dataset.index) });
          });
        });
        break;
      }
    }
  });

  // Auto-resize textarea
  inputEl.addEventListener('input', () => {
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 200) + 'px';
  });

  // Simple markdown renderer
  function renderMarkdown(text) {
    if (!text) return '';
    let html = escapeHtml(text);

    // Code blocks (triple backtick)
    var codeBlockRe = new RegExp('\\x60\\x60\\x60(\\\\w*)\\\\n([\\\\s\\\\S]*?)\\x60\\x60\\x60', 'g');
    html = html.replace(codeBlockRe, '<pre><code>$2</code></pre>');
    // Inline code (single backtick)
    var inlineCodeRe = new RegExp('\\x60([^\\x60]+)\\x60', 'g');
    html = html.replace(inlineCodeRe, '<code>$1</code>');
    // Bold
    html = html.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
    // Italic
    html = html.replace(/\\*([^*]+)\\*/g, '<em>$1</em>');
    // Line breaks
    html = html.replace(/\\n/g, '<br>');

    return html;
  }

  function escapeHtml(str) {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
</script>
</body>
</html>`;
  }
}
