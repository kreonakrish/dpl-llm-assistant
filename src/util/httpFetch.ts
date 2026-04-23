import * as vscode from 'vscode';
import { fetch as undiciFetch, ProxyAgent, Dispatcher } from 'undici';

interface ProxyConfig {
  proxy: string;
  strictSSL: boolean;
}

let cached: { key: string; dispatcher: Dispatcher } | null = null;

function getProxyConfig(): ProxyConfig | null {
  let proxy = '';
  let strictSSL = true;
  try {
    const httpCfg = vscode.workspace.getConfiguration('http');
    proxy = (httpCfg.get<string>('proxy') || '').trim();
    strictSSL = httpCfg.get<boolean>('proxyStrictSSL', true);
  } catch {
    // vscode API may be unavailable in some contexts (tests, child processes)
  }
  if (!proxy) {
    proxy = process.env.HTTPS_PROXY || process.env.https_proxy
         || process.env.HTTP_PROXY  || process.env.http_proxy
         || '';
  }
  return proxy ? { proxy, strictSSL } : null;
}

function isBypassed(targetUrl: string): boolean {
  const noProxy = (process.env.NO_PROXY || process.env.no_proxy || '').trim();
  if (!noProxy) return false;
  let host: string;
  try {
    host = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  for (const raw of noProxy.split(',')) {
    const pattern = raw.trim().toLowerCase().replace(/^\*\./, '.');
    if (!pattern) continue;
    if (pattern === '*') return true;
    if (pattern.startsWith('.')) {
      if (host === pattern.slice(1) || host.endsWith(pattern)) return true;
    } else if (host === pattern || host.endsWith('.' + pattern)) {
      return true;
    }
  }
  return false;
}

function getDispatcher(): Dispatcher | null {
  const cfg = getProxyConfig();
  if (!cfg) {
    cached = null;
    return null;
  }
  const key = `${cfg.proxy}|${cfg.strictSSL}`;
  if (cached && cached.key === key) return cached.dispatcher;
  const tlsOpts = cfg.strictSSL ? undefined : { rejectUnauthorized: false };
  const dispatcher = new ProxyAgent({
    uri: cfg.proxy,
    requestTls: tlsOpts,
    proxyTls: tlsOpts,
  });
  cached = { key, dispatcher };
  return dispatcher;
}

/**
 * Drop-in replacement for the global `fetch` that routes through a corporate
 * HTTP/HTTPS proxy when one is configured. Resolution order:
 *   1. VS Code setting `http.proxy`
 *   2. HTTPS_PROXY / HTTP_PROXY environment variables (case-insensitive)
 * Honors `http.proxyStrictSSL` and the `NO_PROXY` env var.
 */
export async function httpFetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const url = typeof input === 'string'
    ? input
    : input instanceof URL ? input.toString() : input.url;

  if (isBypassed(url)) {
    return fetch(input as any, init);
  }
  const dispatcher = getDispatcher();
  if (!dispatcher) {
    return fetch(input as any, init);
  }
  return undiciFetch(input as any, { ...(init as any), dispatcher }) as unknown as Response;
}
