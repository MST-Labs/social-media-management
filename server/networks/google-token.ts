// Google access keys. They live in memory only and are never stored or logged.
import { createHash } from 'node:crypto';
import { request } from './http.ts';
import { type Credentials, type FetchLike, NetworkError } from './types.ts';

export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const ENDED = 'Google ended the sign-in. While your Google project is in Testing this happens after 7 days. Press Reconnect.';

export async function tokenCall(fetch: FetchLike, params: Record<string, string>, secrets: string[]) {
  return (
    await request(fetch, TOKEN_URL, {
      provider: 'Google',
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      secrets,
      classify: (_status, data) =>
        ['invalid_grant', 'invalid_client', 'deleted_client', 'unauthorized_client'].includes(data?.error)
          ? new NetworkError('auth', ENDED)
          : undefined,
    })
  ).data;
}

const cache = new Map<string, { token: string; until: number }>(),
  running = new Map<string, Promise<string>>();
const keyOf = (cred: Credentials) => createHash('sha256').update(`${cred.clientId}|${cred.refreshToken}`).digest('hex');
export const dropToken = (cred: Credentials) => {
  cache.delete(keyOf(cred));
};
/** Cached until a minute before it ends. One renewal at a time for each sign-in. */
export function accessToken(cred: Credentials, fetch: FetchLike): Promise<string> {
  const key = keyOf(cred),
    hit = cache.get(key);
  if (hit && hit.until > Date.now()) return Promise.resolve(hit.token);
  let p = running.get(key);
  if (!p) {
    p = tokenCall(
      fetch,
      { client_id: cred.clientId!, client_secret: cred.clientSecret!, refresh_token: cred.refreshToken!, grant_type: 'refresh_token' },
      [cred.clientSecret!, cred.refreshToken!],
    )
      .then(d => {
        if (typeof d?.access_token !== 'string') throw new NetworkError('transient', 'Google sent a reply that could not be used.');
        cache.set(key, { token: d.access_token, until: Date.now() + (Number(d.expires_in ?? 3600) - 60) * 1000 });
        return d.access_token as string;
      })
      .finally(() => running.delete(key));
    running.set(key, p);
  }
  return p;
}
