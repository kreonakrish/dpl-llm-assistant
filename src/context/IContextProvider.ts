export interface ContextContent {
  source: string;
  label: string;
  content: string;
  mimeType?: string;
}

export interface IContextProvider {
  readonly type: string;
  readonly label: string;

  fetch(reference: string): Promise<ContextContent>;
  validate(reference: string): boolean;
}
