import * as vscode from 'vscode';
import { IContextProvider, ContextContent } from '../IContextProvider';
import { httpFetch } from '../../util/httpFetch';

/**
 * Fetches file content from Bitbucket Server/Data Center.
 * Reference format: project/repo/path/to/file
 */
export class BitbucketContextProvider implements IContextProvider {
  readonly type = 'bitbucket';
  readonly label = 'Bitbucket';

  validate(reference: string): boolean {
    return /^[^/]+\/[^/]+/.test(reference);
  }

  private getConfig() {
    const config = vscode.workspace.getConfiguration('dpl-assistant');
    return {
      baseUrl: config.get<string>('contextProviders.bitbucket.baseUrl', ''),
    };
  }

  async fetch(reference: string): Promise<ContextContent> {
    const config = this.getConfig();
    if (!config.baseUrl) {
      throw new Error('Bitbucket base URL not configured. Set dpl-assistant.contextProviders.bitbucket.baseUrl');
    }

    const parts = reference.split('/');
    const project = parts[0];
    const repo = parts[1];
    const filePath = parts.slice(2).join('/');

    const url = filePath
      ? `${config.baseUrl}/rest/api/1.0/projects/${project}/repos/${repo}/browse/${filePath}`
      : `${config.baseUrl}/rest/api/1.0/projects/${project}/repos/${repo}/files/`;

    const response = await httpFetch(url, {
      headers: { 'Accept': 'application/json' },
    });

    if (!response.ok) {
      throw new Error(`Bitbucket API error ${response.status}: ${await response.text()}`);
    }

    const data = await response.json() as any;

    // File browse response has lines array
    if (data.lines) {
      const content = data.lines.map((l: any) => l.text).join('\n');
      return {
        source: `bitbucket:${reference}`,
        label: `${project}/${repo}/${filePath}`,
        content,
      };
    }

    // File listing
    if (data.values) {
      const listing = data.values.join('\n');
      return {
        source: `bitbucket:${reference}`,
        label: `${project}/${repo}`,
        content: `Bitbucket: ${project}/${repo}\n\n${listing}`,
      };
    }

    return {
      source: `bitbucket:${reference}`,
      label: reference,
      content: JSON.stringify(data, null, 2),
    };
  }
}
