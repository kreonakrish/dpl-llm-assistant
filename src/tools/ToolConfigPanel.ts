import * as vscode from 'vscode';
import { ToolRegistry } from './ToolRegistry';
import { CATEGORIES, CATEGORY_ORDER, categoryOf } from './ToolCategories';

/**
 * Copilot-style "Configure Tools" picker.
 * Shows all registered tools grouped by category with checkboxes and an OK button.
 * Persists the selected tool names to the `dpl-assistant.enabledTools` setting
 * (empty array = none enabled; unset/null = all enabled by default).
 */
export class ToolConfigPanel {
  private static current?: ToolConfigPanel;
  private panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];

  static show(context: vscode.ExtensionContext, registry: ToolRegistry): void {
    if (ToolConfigPanel.current) {
      ToolConfigPanel.current.panel.reveal(vscode.ViewColumn.Active);
      ToolConfigPanel.current.render();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'dpl-assistant.configureTools',
      'Configure Tools',
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    ToolConfigPanel.current = new ToolConfigPanel(panel, context, registry);
  }

  private constructor(
    panel: vscode.WebviewPanel,
    private context: vscode.ExtensionContext,
    private registry: ToolRegistry,
  ) {
    this.panel = panel;
    this.panel.webview.html = this.buildHtml();
    this.render();

    this.panel.webview.onDidReceiveMessage(async msg => {
      if (msg.command === 'save') {
        await vscode.workspace.getConfiguration('dpl-assistant').update(
          'enabledTools',
          msg.names,
          vscode.ConfigurationTarget.Global,
        );
        vscode.window.showInformationMessage(`DPL: ${msg.names.length} tool${msg.names.length === 1 ? '' : 's'} enabled.`);
        this.panel.dispose();
      } else if (msg.command === 'cancel') {
        this.panel.dispose();
      } else if (msg.command === 'refresh') {
        this.render();
      }
    }, null, this.disposables);

    this.panel.onDidDispose(() => {
      ToolConfigPanel.current = undefined;
      for (const d of this.disposables) d.dispose();
    }, null, this.disposables);
  }

  private render(): void {
    const defs = this.registry.getAllDefinitions();
    const enabled = this.loadEnabled();

    const groups: Array<{ id: string; label: string; description: string; tools: Array<{ name: string; displayName: string; description: string; enabled: boolean }> }> = [];
    const byCat = new Map<string, typeof defs>();
    for (const def of defs) {
      const cat = categoryOf(def);
      if (!byCat.has(cat)) byCat.set(cat, []);
      byCat.get(cat)!.push(def);
    }
    for (const cat of CATEGORY_ORDER) {
      const info = CATEGORIES[cat];
      const list = byCat.get(cat) || [];
      if (!list.length) continue;
      list.sort((a, b) => (a.displayName || a.name).localeCompare(b.displayName || b.name));
      groups.push({
        id: info.id,
        label: info.label,
        description: info.description,
        tools: list.map(d => ({
          name: d.name,
          displayName: d.displayName || d.name,
          description: d.description,
          enabled: enabled ? enabled.has(d.name) : true,
        })),
      });
    }

    const totalSelected = groups.reduce((n, g) => n + g.tools.filter(t => t.enabled).length, 0);
    const totalAll = groups.reduce((n, g) => n + g.tools.length, 0);

    this.panel.webview.postMessage({ type: 'data', groups, totalSelected, totalAll });
  }

  private loadEnabled(): Set<string> | null {
    const cfg = vscode.workspace.getConfiguration('dpl-assistant');
    const raw = cfg.get<string[] | null>('enabledTools', null);
    if (!Array.isArray(raw)) return null;
    return new Set(raw);
  }

  private buildHtml(): string {
    return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  font-family: var(--vscode-font-family, sans-serif);
  font-size: 13px;
  color: var(--vscode-foreground);
  background: var(--vscode-editor-background);
  padding: 0;
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.header {
  padding: 12px 16px 8px;
  border-bottom: 1px solid var(--vscode-panel-border);
  display: flex;
  align-items: center;
  gap: 8px;
}
.header h1 {
  font-size: 14px;
  font-weight: 600;
  flex: 1;
}
.header .count {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 10px;
  background: var(--vscode-badge-background);
  color: var(--vscode-badge-foreground);
}
.subheader {
  padding: 6px 16px;
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
  border-bottom: 1px solid var(--vscode-panel-border);
}
.toolbar {
  padding: 6px 16px;
  display: flex;
  gap: 6px;
  border-bottom: 1px solid var(--vscode-panel-border);
  flex-wrap: wrap;
}
.filter {
  flex: 1;
  min-width: 120px;
  padding: 4px 8px;
  background: var(--vscode-input-background);
  color: var(--vscode-input-foreground);
  border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
  border-radius: 3px;
  font-family: inherit;
  font-size: 12px;
  outline: none;
}
.filter:focus { border-color: var(--vscode-focusBorder); }
.link-btn {
  background: none;
  border: none;
  color: var(--vscode-textLink-foreground);
  cursor: pointer;
  font-size: 11px;
  font-family: inherit;
  padding: 2px 6px;
}
.link-btn:hover { text-decoration: underline; }
.body {
  flex: 1;
  overflow-y: auto;
  padding: 6px 0;
}
.group {
  margin: 0 0 2px;
}
.group-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 16px;
  cursor: pointer;
  user-select: none;
}
.group-header:hover { background: var(--vscode-list-hoverBackground); }
.group-caret {
  width: 10px;
  display: inline-block;
  transition: transform 0.12s;
  font-size: 9px;
  opacity: 0.6;
}
.group.collapsed .group-caret { transform: rotate(-90deg); }
.group-check {
  cursor: pointer;
  width: 13px;
  height: 13px;
  accent-color: var(--vscode-textLink-foreground);
}
.group-name {
  font-weight: 500;
  font-size: 12px;
  flex: 1;
}
.group-desc {
  font-size: 11px;
  color: var(--vscode-descriptionForeground);
  font-weight: normal;
  margin-left: 6px;
}
.group-count {
  font-size: 10px;
  color: var(--vscode-descriptionForeground);
  padding-right: 2px;
}
.tool-list {
  padding: 0 16px 4px 40px;
}
.group.collapsed .tool-list { display: none; }
.tool {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 2px 6px;
  border-radius: 3px;
  cursor: pointer;
}
.tool:hover { background: var(--vscode-list-hoverBackground); }
.tool input {
  cursor: pointer;
  margin-top: 2px;
  width: 13px;
  height: 13px;
  accent-color: var(--vscode-textLink-foreground);
  flex-shrink: 0;
}
.tool-body { flex: 1; }
.tool-name { font-size: 12px; }
.tool-desc {
  font-size: 11px;
  color: var(--vscode-descriptionForeground);
  margin-top: 1px;
  line-height: 1.35;
}
.footer {
  padding: 8px 16px;
  border-top: 1px solid var(--vscode-panel-border);
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.btn {
  padding: 4px 14px;
  border-radius: 3px;
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  border: 1px solid transparent;
}
.btn-primary {
  background: var(--vscode-button-background);
  color: var(--vscode-button-foreground);
}
.btn-primary:hover { background: var(--vscode-button-hoverBackground); }
.btn-secondary {
  background: var(--vscode-button-secondaryBackground, transparent);
  color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
  border-color: var(--vscode-panel-border);
}
.btn-secondary:hover { background: var(--vscode-toolbar-hoverBackground); }
.empty {
  padding: 32px 16px;
  text-align: center;
  color: var(--vscode-descriptionForeground);
  font-size: 12px;
}
</style>
</head>
<body>
  <div class="header">
    <h1>Configure Tools</h1>
    <span class="count" id="count">0 Selected</span>
  </div>
  <div class="subheader">The selected tools will be applied globally for all chat sessions that use the default agent.</div>
  <div class="toolbar">
    <input type="text" class="filter" id="filter" placeholder="Search tools..." />
    <button class="link-btn" id="selectAll">Select all</button>
    <button class="link-btn" id="deselectAll">Deselect all</button>
  </div>
  <div class="body" id="body"><div class="empty">Loading...</div></div>
  <div class="footer">
    <button class="btn btn-secondary" id="cancelBtn">Cancel</button>
    <button class="btn btn-primary" id="okBtn">OK</button>
  </div>
<script>
(function() {
  var vscode = acquireVsCodeApi();
  var state = { groups: [], collapsed: new Set(), enabled: new Set(), filter: '' };
  var body = document.getElementById('body');
  var countEl = document.getElementById('count');
  var filterEl = document.getElementById('filter');

  function esc(s) { return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

  function render() {
    var q = state.filter.trim().toLowerCase();
    var html = '';
    var total = 0, anyShown = false;
    state.groups.forEach(function(g) {
      var visible = g.tools.filter(function(t) {
        if (!q) return true;
        return t.displayName.toLowerCase().indexOf(q) !== -1
          || t.name.toLowerCase().indexOf(q) !== -1
          || (t.description || '').toLowerCase().indexOf(q) !== -1;
      });
      total += visible.length;
      if (visible.length === 0) return;
      anyShown = true;
      var enabledCount = visible.filter(function(t) { return state.enabled.has(t.name); }).length;
      var allChecked = enabledCount === visible.length;
      var someChecked = enabledCount > 0 && enabledCount < visible.length;
      var collapsed = state.collapsed.has(g.id);
      html += '<div class="group' + (collapsed ? ' collapsed' : '') + '" data-gid="' + esc(g.id) + '">';
      html += '  <div class="group-header">';
      html += '    <span class="group-caret">\u25BE</span>';
      html += '    <input type="checkbox" class="group-check" data-gid="' + esc(g.id) + '" ' + (allChecked ? 'checked' : '') + ' />';
      html += '    <span class="group-name">' + esc(g.label) + '</span>';
      html += '    <span class="group-desc">' + esc(g.description) + '</span>';
      html += '    <span class="group-count">' + enabledCount + '/' + visible.length + '</span>';
      html += '  </div>';
      html += '  <div class="tool-list">';
      visible.forEach(function(t) {
        var on = state.enabled.has(t.name);
        html += '<label class="tool">';
        html += '  <input type="checkbox" data-tool="' + esc(t.name) + '" ' + (on ? 'checked' : '') + ' />';
        html += '  <span class="tool-body">';
        html += '    <div class="tool-name">' + esc(t.displayName) + '</div>';
        html += '    <div class="tool-desc">' + esc(t.description) + '</div>';
        html += '  </span>';
        html += '</label>';
      });
      html += '  </div>';
      html += '</div>';
    });
    if (!anyShown) html = '<div class="empty">No tools match your search.</div>';
    body.innerHTML = html;

    // Apply partial state on group checkboxes
    state.groups.forEach(function(g) {
      var visible = g.tools.filter(function(t) {
        if (!q) return true;
        return t.displayName.toLowerCase().indexOf(q) !== -1
          || t.name.toLowerCase().indexOf(q) !== -1
          || (t.description || '').toLowerCase().indexOf(q) !== -1;
      });
      if (visible.length === 0) return;
      var enabledCount = visible.filter(function(t) { return state.enabled.has(t.name); }).length;
      var cb = body.querySelector('.group-check[data-gid="' + g.id + '"]');
      if (cb) cb.indeterminate = enabledCount > 0 && enabledCount < visible.length;
    });

    countEl.textContent = state.enabled.size + ' Selected';
  }

  body.addEventListener('click', function(e) {
    var tgt = e.target;
    if (tgt.matches && tgt.matches('.group-check')) {
      e.stopPropagation();
      var gid = tgt.getAttribute('data-gid');
      var grp = state.groups.find(function(x) { return x.id === gid; });
      if (!grp) return;
      var q = state.filter.trim().toLowerCase();
      var visible = grp.tools.filter(function(t) {
        if (!q) return true;
        return t.displayName.toLowerCase().indexOf(q) !== -1
          || t.name.toLowerCase().indexOf(q) !== -1
          || (t.description || '').toLowerCase().indexOf(q) !== -1;
      });
      if (tgt.checked) visible.forEach(function(t) { state.enabled.add(t.name); });
      else visible.forEach(function(t) { state.enabled.delete(t.name); });
      render();
      return;
    }
    if (tgt.matches && tgt.matches('.tool input')) {
      var name = tgt.getAttribute('data-tool');
      if (tgt.checked) state.enabled.add(name);
      else state.enabled.delete(name);
      render();
      return;
    }
    var header = tgt.closest && tgt.closest('.group-header');
    if (header && !tgt.matches('input')) {
      var g = header.parentElement;
      var gid = g.getAttribute('data-gid');
      if (state.collapsed.has(gid)) state.collapsed.delete(gid);
      else state.collapsed.add(gid);
      render();
    }
  });

  filterEl.addEventListener('input', function() { state.filter = filterEl.value; render(); });

  document.getElementById('selectAll').onclick = function() {
    state.groups.forEach(function(g) { g.tools.forEach(function(t) { state.enabled.add(t.name); }); });
    render();
  };
  document.getElementById('deselectAll').onclick = function() {
    state.enabled.clear();
    render();
  };
  document.getElementById('okBtn').onclick = function() {
    vscode.postMessage({ command: 'save', names: Array.from(state.enabled) });
  };
  document.getElementById('cancelBtn').onclick = function() {
    vscode.postMessage({ command: 'cancel' });
  };

  window.addEventListener('message', function(e) {
    var msg = e.data;
    if (msg.type === 'data') {
      state.groups = msg.groups;
      state.enabled = new Set();
      msg.groups.forEach(function(g) {
        g.tools.forEach(function(t) { if (t.enabled) state.enabled.add(t.name); });
      });
      render();
    }
  });

  vscode.postMessage({ command: 'refresh' });
})();
</script>
</body>
</html>`;
  }
}
