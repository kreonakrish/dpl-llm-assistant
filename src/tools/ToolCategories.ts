import { ToolCategory, ToolDefinition } from './ToolRegistry';

export interface CategoryInfo {
  id: ToolCategory;
  label: string;
  description: string;
  icon: string;
}

export const CATEGORY_ORDER: ToolCategory[] = [
  'agent', 'edit', 'execute', 'read', 'search', 'web', 'vscode', 'todo', 'mcp', 'other',
];

export const CATEGORIES: Record<ToolCategory, CategoryInfo> = {
  agent:   { id: 'agent',   label: 'agent',   description: 'Delegate tasks to other agents',       icon: 'person' },
  edit:    { id: 'edit',    label: 'edit',    description: 'Edit files in your workspace',          icon: 'edit' },
  execute: { id: 'execute', label: 'execute', description: 'Execute code and applications',         icon: 'terminal' },
  read:    { id: 'read',    label: 'read',    description: 'Read files in your workspace',          icon: 'book' },
  search:  { id: 'search',  label: 'search',  description: 'Search files in your workspace',        icon: 'search' },
  web:     { id: 'web',     label: 'web',     description: 'Fetch information from the web',        icon: 'globe' },
  vscode:  { id: 'vscode',  label: 'vscode',  description: 'Use VS Code features',                  icon: 'gear' },
  todo:    { id: 'todo',    label: 'todo',    description: 'Manage and track todo items',           icon: 'checklist' },
  mcp:     { id: 'mcp',     label: 'MCP',     description: 'Model Context Protocol tools',          icon: 'plug' },
  other:   { id: 'other',   label: 'other',   description: 'Other tools',                           icon: 'tools' },
};

export function categoryOf(def: ToolDefinition): ToolCategory {
  return (def.category as ToolCategory) || 'other';
}

export interface CategorizedTool {
  name: string;
  displayName: string;
  description: string;
}

export interface CategoryGroup {
  info: CategoryInfo;
  tools: CategorizedTool[];
}

export function groupByCategory(defs: ToolDefinition[]): CategoryGroup[] {
  const map = new Map<ToolCategory, CategorizedTool[]>();
  for (const def of defs) {
    const cat = categoryOf(def);
    if (!map.has(cat)) map.set(cat, []);
    map.get(cat)!.push({
      name: def.name,
      displayName: def.displayName || def.name,
      description: def.description,
    });
  }
  const groups: CategoryGroup[] = [];
  for (const cat of CATEGORY_ORDER) {
    const tools = map.get(cat);
    if (tools && tools.length) {
      tools.sort((a, b) => a.displayName.localeCompare(b.displayName));
      groups.push({ info: CATEGORIES[cat], tools });
    }
  }
  return groups;
}
