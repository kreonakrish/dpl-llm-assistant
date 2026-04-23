import { IContextProvider, ContextContent } from '../IContextProvider';
import { httpFetch } from '../../util/httpFetch';

/**
 * Fetches file/folder content from GitHub repositories.
 * Reference format: owner/repo/path/to/file or owner/repo
 */
export class GitHubContextProvider implements IContextProvider {
  readonly type = 'github';
  readonly label = 'GitHub';

  private token?: string;

  setToken(token: string): void {
    this.token = token;
  }

  validate(reference: string): boolean {
    // Must have at least owner/repo
    return /^[^/]+\/[^/]+/.test(reference);
  }

  async fetch(reference: string): Promise<ContextContent> {
    const parts = reference.split('/');
    const owner = parts[0];
    const repo = parts[1];
    const filePath = parts.slice(2).join('/');

    const url = filePath
      ? `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`
      : `https://api.github.com/repos/${owner}/${repo}/contents/`;

    const headers: Record<string, string> = {
      'Accept': 'application/vnd.github.v3+json',
      'User-Agent': 'DPL-LLM-Assistant/0.1.0',
    };
    if (this.token) {
      headers['Authorization'] = `token ${this.token}`;
    }

    const response = await httpFetch(url, { headers });

    if (!response.ok) {
      throw new Error(`GitHub API error ${response.status}: ${await response.text()}`);
    }

    const data = await response.json() as any;

    // Directory listing
    if (Array.isArray(data)) {
      const listing = data.map((item: any) => {
        const icon = item.type === 'dir' ? '/' : '';
        return `  ${item.name}${icon}`;
      }).join('\n');
      return {
        source: `github:${reference}`,
        label: `${owner}/${repo}${filePath ? '/' + filePath : ''}`,
        content: `GitHub: ${owner}/${repo}/${filePath || ''}\n\n${listing}`,
      };
    }

    // Single file
    if (data.encoding === 'base64' && data.content) {
      const content = Buffer.from(data.content, 'base64').toString('utf-8');
      const lines = content.split('\n');
      const truncated = lines.length > 300
        ? lines.slice(0, 300).join('\n') + `\n... (truncated, ${lines.length} total lines)`
        : content;
      return {
        source: `github:${reference}`,
        label: `${owner}/${repo}/${filePath}`,
        content: truncated,
      };
    }

    return {
      source: `github:${reference}`,
      label: reference,
      content: '(Unable to decode file content)',
    };
  }
}
