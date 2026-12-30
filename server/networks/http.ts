// Shared helpers for the network adapters: timeouts, error classification, JSON, text and files.
import { readFile } from 'node:fs/promises';
import type { FetchLike, MediaFile, PublishInput } from './types.ts';
import { NetworkError } from './types.ts';

/** Mutable so tests can shorten the waits. */
export const limits = { requestMs: 30_000, uploadMs: 120_000, pollMs: 2_000, pollTries: 60 };

export interface RequestOptions {
  provider: string;
  /** create = the call that publishes. Anything unclear there is "ambiguous" instead of "transient". */
  step?: 'create' | 'read';
  method?: string;
  headers?: Record<string, string>;
  json?: unknown;
  body?: RequestInit['body'];
  timeoutMs?: number;
  /** Values that must never appear in an error message. */
  secrets?: string[];
  /** Error statuses the caller wants returned instead of thrown. */
  allow?: number[];
  classify?: (status: number, data: any) => NetworkError | undefined;
}
export interface HttpResult {
  status: number;
  headers: Headers;
  data: any;
}

const NEVER_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

export function unclear(provider: string, step: 'create' | 'read' | undefined, what: string): NetworkError {
  return step === 'create'
    ? new NetworkError(
        'ambiguous',
        `${provider} ${what}. The post may or may not have gone out, so please check ${provider} before sending it again.`,
      )
    : new NetworkError('transient', `${provider} ${what}. Nothing was posted; it is safe to try again.`);
}

function retryAfter(headers: Headers, data: any): number | undefined {
  const direct = Number(data?.parameters?.retry_after ?? headers.get('retry-after') ?? NaN);
  if (Number.isFinite(direct)) return Math.max(1, Math.ceil(direct));
  const reset = headers.get('ratelimit-reset') ?? headers.get('x-ratelimit-reset');
  if (!reset) return undefined;
  const at = /^\d+$/.test(reset) ? Number(reset) * 1000 : Date.parse(reset);
  return Number.isFinite(at) ? Math.max(1, Math.ceil((at - Date.now()) / 1000)) : undefined;
}

function detail(data: any, secrets: string[]): string {
  let text = String(data?.description ?? data?.message ?? data?.error_description ?? data?.error?.message ?? data?.error ?? '');
  for (const s of secrets) if (s) text = text.split(s).join('[hidden]');
  text = plainText(text).slice(0, 200);
  return text ? ` It said: "${text}"` : '';
}

export async function request(fetch: FetchLike, url: string, o: RequestOptions): Promise<HttpResult> {
  const headers: Record<string, string> = { ...o.headers };
  let body = o.body;
  if (o.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(o.json);
  }
  let res: Response, raw: string;
  try {
    res = await fetch(url, {
      method: o.method ?? 'GET',
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(o.timeoutMs ?? limits.requestMs),
    });
    raw = await res.text();
  } catch (e) {
    if (e instanceof NetworkError) throw e;
    // The original error is deliberately dropped: it can contain the address, and Telegram addresses contain the token.
    const err = e as { name?: string; code?: string; cause?: { code?: string } };
    if (NEVER_SENT.has(err.cause?.code ?? err.code ?? ''))
      throw new NetworkError(
        'transient',
        `Could not reach ${o.provider}. Check the internet connection and the address. Nothing was posted.`,
      );
    throw unclear(o.provider, o.step, err.name === 'TimeoutError' ? 'did not answer in time' : 'dropped the connection');
  }
  let data: any;
  try {
    data = raw ? JSON.parse(raw) : undefined;
  } catch {
    data = undefined;
  }
  const status = res.status;
  if (o.allow?.includes(status)) return { status, headers: res.headers, data };
  if (status >= 200 && status < 300) {
    if (data === undefined) throw unclear(o.provider, o.step, 'sent a reply that could not be read');
    return { status, headers: res.headers, data };
  }
  const special = o.classify?.(status, data);
  if (special) throw special;
  const said = detail(data, o.secrets ?? []);
  if (status === 401 || status === 403)
    throw new NetworkError('auth', `${o.provider} refused the sign-in details or permissions. Reconnect the account.${said}`);
  if (status === 429)
    throw new NetworkError(
      'rate',
      `${o.provider} says there were too many requests. It will be tried again later.`,
      retryAfter(res.headers, data),
    );
  if (status >= 500 || status === 408) throw unclear(o.provider, o.step, `had a problem on its side (error ${status})`);
  if (status >= 300 && status < 400)
    throw new NetworkError('permanent', `${o.provider} redirected to another address. Check the address saved for this account.`);
  throw new NetworkError('permanent', `${o.provider} rejected the request (error ${status}).${said}`);
}

export const permanent = (message: string): NetworkError => new NetworkError('permanent', message);

export function need(cred: Record<string, string>, name: string, provider: string): string {
  const v = cred[name]?.trim();
  if (!v) throw new NetworkError('auth', `The ${provider} account is missing "${name}". Reconnect the account.`);
  return v;
}

/** A user-typed site address, forced to https so passwords are never sent unprotected. */
export function siteBase(value: string, provider: string): string {
  let u: URL;
  try {
    u = new URL(value.includes('://') ? value : `https://${value}`);
  } catch {
    throw permanent(`The ${provider} address is not a valid web address.`);
  }
  if (u.protocol !== 'https:' || u.username || u.password)
    throw permanent(`The ${provider} address must start with https:// and contain no username or password.`);
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

export async function fileBlob(m: MediaFile): Promise<Blob> {
  try {
    return new Blob([new Uint8Array(await readFile(m.path))], { type: m.mime });
  } catch {
    throw permanent('A media file for this post could not be read from disk.');
  }
}

export const fileName = (m: MediaFile): string =>
  m.path
    .split(/[\\/]/)
    .pop()!
    .replace(/[^\w.-]/g, '_');

export function withLink(input: PublishInput): string {
  if (!input.link || input.text.includes(input.link)) return input.text;
  return input.text ? `${input.text}\n\n${input.link}` : input.link;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '\u2026' };

/** HTML from a provider to plain text. */
export function plainText(html: string): string {
  return String(html)
    .slice(0, 20_000)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s{0,20}<p[^<>]*>/gi, '\n\n')
    .replace(/<[^<>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
      if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? all;
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return n <= 0x10ffff ? String.fromCodePoint(n) : all;
    })
    .trim();
}

export const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
