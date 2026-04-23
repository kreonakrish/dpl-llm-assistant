import { IContextProvider, ContextContent } from '../IContextProvider';
import { httpFetch } from '../../util/httpFetch';

/**
 * Fetches content from web URLs.
 * Reference format: https://example.com/page
 */
export class WebContextProvider implements IContextProvider {
  readonly type = 'url';
  readonly label = 'Web URL';

  validate(reference: string): boolean {
    try {
      new URL(reference);
      return true;
    } catch {
      return false;
    }
  }

  async fetch(reference: string): Promise<ContextContent> {
    const response = await httpFetch(reference, {
      headers: {
        'User-Agent': 'DPL-LLM-Assistant/0.1.0',
        'Accept': 'text/html, text/plain, application/json, */*',
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP error ${response.status} fetching ${reference}`);
    }

    const contentType = response.headers.get('content-type') || '';
    const body = await response.text();

    let content: string;
    if (contentType.includes('text/html')) {
      content = this.stripHtml(body);
    } else if (contentType.includes('application/json')) {
      try {
        content = JSON.stringify(JSON.parse(body), null, 2);
      } catch {
        content = body;
      }
    } else {
      content = body;
    }

    // Truncate very large pages
    if (content.length > 50000) {
      content = content.slice(0, 50000) + '\n\n... (truncated)';
    }

    const url = new URL(reference);
    return {
      source: reference,
      label: url.hostname + url.pathname.slice(0, 40),
      content,
      mimeType: contentType.split(';')[0],
    };
  }

  private stripHtml(html: string): string {
    return html
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<nav[^>]*>[\s\S]*?<\/nav>/gi, '')
      .replace(/<header[^>]*>[\s\S]*?<\/header>/gi, '')
      .replace(/<footer[^>]*>[\s\S]*?<\/footer>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n\n')
      .replace(/<\/div>/gi, '\n')
      .replace(/<\/li>/gi, '\n')
      .replace(/<li[^>]*>/gi, '  - ')
      .replace(/<\/h[1-6]>/gi, '\n')
      .replace(/<h[1-6][^>]*>/gi, '\n## ')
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
