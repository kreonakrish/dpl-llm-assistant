import { AgentMode } from '../types';

export interface AgentDefinition {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  model?: string;
  provider?: string;
  tools?: string[];      // whitelist of tool names; undefined = all
  maxIterations?: number;
}

export interface SkillDefinition {
  id: string;
  name: string;
  description: string;
  prompt: string;        // template with {{input}} placeholder
  mode?: AgentMode;
  tools?: string[];
}
