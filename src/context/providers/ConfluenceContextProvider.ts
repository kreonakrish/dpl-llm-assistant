import * as vscode from 'vscode';
import { IContextProvider, ContextContent } from '../IContextProvider';
import { httpFetch } from '../../util/httpFetch';

/**
 * Fetches page content from Confluence.
 * Reference format: spaceKey/pageTitle or a page ID
 */
export class ConfluenceContextProvider implements IContextProvider {
  readonly type = 'confluence';
  readonly label = 'Confluence';

  validate(reference: string): boolean {
    return reference.length > 0;
  }

  private getConfig() {
    const config = vscode.workspace.getConfiguration('dpl-assistant');
    return {
      baseUrl: config.get<string>('contextProviders.confluence.baseUrl', ''),
    };
  }

  async fetch(reference: string): Promise<ContextContent> {
    const config = this.getConfig();
    if (!config.baseUrl) {
      throw new Error('Confluence base URL not configured. Set dpl-assistant.contextProviders.confluence.baseUrl');
    }

    let url: string;

    // Check if reference is a numeric page ID
    if (/^\d+$/.test(reference)) {
      url = `${config.baseUrl}/rest/api/content/${reference}?expand=body.storage,space`;
    } else {
      // Assume spaceKey/title format
      const parts = reference.split('/');
      const spaceKey = parts[0];
      const title = parts.slice(1).join('/');
      url = `${config.baseUrl}/rest/api/content?spaceKey=${encodeURIComponent(spaceKey)}&title=${encodeURIComponent(title)}&expand=body.storage`;
    }

    const response = await httpFetch(url, {
      headers: { 'Accept': 'application/json' },
    });

    if (!response.ok) {
      throw new Error(`Confluence API error ${response.status}: ${await response.text()}`);
    }

    const data = await response.json() as any;

    // Handle search result (returns results array)
    const page = data.results ? data.results[0] : data;

    if (!page) {
      throw new Error(`Confluence page not found: ${reference}`);
    }

    const htmlBody = page.body?.storage?.value || '';
    const textContent = this.stripHtml(htmlBody);

    return {
      source: `confluence:${reference}`,
      label: page.title || reference,
      content: textContent,
    };
  }

  private stripHtml(html: string): string {
    return html
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n\n')
      .replace(/<\/li>/gi, '\n')
      .replace(/<li[^>]*>/gi, '  - ')
      .replace(/<\/h[1-6]>/gi, '\n\n')
      .replace(/<h[1-6][^>]*>/gi, '## ')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
}
