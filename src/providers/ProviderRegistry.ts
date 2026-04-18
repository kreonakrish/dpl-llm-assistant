import * as vscode from 'vscode';
import { ILLMProvider } from './ILLMProvider';

export class ProviderRegistry {
  private providers = new Map<string, ILLMProvider>();
  private activeProviderId: string = '';

  private _onDidChangeProvider = new vscode.EventEmitter<ILLMProvider>();
  readonly onDidChangeProvider = this._onDidChangeProvider.event;

  private _onDidChangeModel = new vscode.EventEmitter<string>();
  readonly onDidChangeModel = this._onDidChangeModel.event;

  private _selectedModel: string = '';

  register(provider: ILLMProvider): void {
    this.providers.set(provider.id, provider);
    if (!this.activeProviderId) {
      this.activeProviderId = provider.id;
    }
  }

  getActive(): ILLMProvider {
    const provider = this.providers.get(this.activeProviderId);
    if (!provider) {
      throw new Error(`No active LLM provider. Configure one in settings.`);
    }
    return provider;
  }

  setActive(id: string): void {
    const provider = this.providers.get(id);
    if (!provider) {
      throw new Error(`Unknown provider: ${id}`);
    }
    this.activeProviderId = id;
    this._selectedModel = '';
    this._onDidChangeProvider.fire(provider);
  }

  getActiveId(): string {
    return this.activeProviderId;
  }

  get selectedModel(): string {
    return this._selectedModel;
  }

  set selectedModel(modelId: string) {
    this._selectedModel = modelId;
    this._onDidChangeModel.fire(modelId);
  }

  getAll(): ILLMProvider[] {
    return Array.from(this.providers.values());
  }

  get(id: string): ILLMProvider | undefined {
    return this.providers.get(id);
  }

  dispose(): void {
    this._onDidChangeProvider.dispose();
    this._onDidChangeModel.dispose();
  }
}
