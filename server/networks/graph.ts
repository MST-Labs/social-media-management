// What Facebook and Threads have in common: Meta's error codes.
// https://developers.facebook.com/docs/graph-api/guides/error-handling/ (read 2026-12-29)

import type { HttpResult, RequestOptions } from './http.ts';
import { need, permanent, request, unclear } from './http.ts';
import type { Credentials, FetchLike } from './types.ts';
import { NetworkError } from './types.ts';

const GONE = 'this post can no longer be found.';

export function graph(provider: string, base: string) {
  return (cred: Credentials, fetch: FetchLike, path: string, query: Record<string, string> = {}, o: Partial<RequestOptions> = {}) => {
    const token = need(cred, 'accessToken', provider);
    return request(fetch, `${base}${path}?${new URLSearchParams({ ...query, access_token: token })}`, {
      provider,
      secrets: [token],
      ...o,
      classify: (_status, data) => {
        const e = data?.error;
        if (!e || typeof e !== 'object') return undefined;
        const code = Number(e.code);
        // Code 100 with subcode 33: the item does not exist or is hidden from this key.
        if (code === 100 && e.error_subcode === 33) return permanent(`${provider}: ${GONE}`);
        if (code === 190 || code === 102)
          return new NetworkError('auth', `The ${provider} key has expired or was cancelled. Make a new key and reconnect the account.`);
        if (code === 10 || (code >= 200 && code <= 299))
          return new NetworkError(
            'auth',
            `The ${provider} key does not have the permission this needs. Make a new key with all permissions from the instructions.`,
          );
        if ([4, 17, 32, 341, 613, 80001].includes(code))
          return new NetworkError('rate', `${provider} says there were too many requests. It will be tried again later.`, 900);
        if (code === 506)
          return new NetworkError(
            'permanent',
            `${provider} says this is the same as your previous post, so it was refused. Look at your page first: an earlier try may have worked.`,
          );
        if (code === 368)
          return new NetworkError(
            'permanent',
            `${provider} has temporarily blocked posting for this account. Open ${provider} to see why.`,
          );
        if (code === 1 || code === 2) return unclear(provider, o.step, 'had a problem on its side');
        return undefined;
      },
    });
  };
}
/** true or false for "is it still there"; every other problem stays an error. */
export const exists = (call: Promise<HttpResult>, provider: string): Promise<boolean> =>
  call.then(
    r => {
      if (r.data?.id) return true;
      throw unclear(provider, 'read', 'could not look up the post');
    },
    e => {
      if (e instanceof NetworkError && e.message.endsWith(GONE)) return false;
      throw e;
    },
  );
