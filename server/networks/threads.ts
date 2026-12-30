// Threads: https://developers.facebook.com/docs/threads/posts, /insights and /get-started/long-lived-tokens (read 2026-12-29)

import { entry, textLength } from './catalog.ts';
import { exists, graph } from './graph.ts';
import { limits, permanent, sleep, unclear, withLink } from './http.ts';
import type { Adapter, Credentials, FetchLike, Metric, PublishInput, PublishResult } from './types.ts';

const call = graph('Threads', 'https://graph.threads.com/v1.0'),
  root = graph('Threads', 'https://graph.threads.com');
async function publish(cred: Credentials, input: PublishInput, fetch: FetchLike): Promise<PublishResult> {
  const text = withLink(input);
  // Threads fetches pictures from a public web address. Files on this computer have none.
  if (input.media.length)
    throw permanent('Threads accepts pictures and video only from a public web address, so this app can send text and links only.');
  if (!text.trim()) throw permanent('This post has no text.');
  if (textLength(entry('threads'), text) > 500)
    throw permanent('This text is too long for Threads: the limit is 500 characters, and an emoji counts as several.');
  const made = await call(
      cred,
      fetch,
      '/me/threads',
      {},
      { method: 'POST', json: { media_type: 'TEXT', text, ...(input.link ? { link_attachment: input.link } : {}) } },
    ),
    box = made.data?.id;
  if (!box) throw unclear('Threads', 'read', 'did not prepare the post');
  for (let i = 0; i < limits.pollTries; i++) {
    const { data } = await call(cred, fetch, `/${encodeURIComponent(box)}`, { fields: 'status,error_message' });
    if (data?.status === 'FINISHED') break;
    if (data?.status === 'ERROR' || data?.status === 'EXPIRED')
      throw permanent(`Threads could not prepare the post. ${String(data.error_message ?? '').slice(0, 150)}`.trim());
    if (i === limits.pollTries - 1) throw unclear('Threads', 'read', 'took too long to prepare the post');
    await sleep(limits.pollMs);
  }
  const { data } = await call(cred, fetch, '/me/threads_publish', { creation_id: String(box) }, { step: 'create', method: 'POST' });
  if (!data?.id) throw unclear('Threads', 'create', 'did not say which post it created');
  // The post exists now. A missing link must not turn that into a failure.
  const url = await call(cred, fetch, `/${encodeURIComponent(data.id)}`, { fields: 'permalink' }).then(
    r => r.data?.permalink as string | undefined,
    () => undefined,
  );
  return { remoteId: String(data.id), ...(url ? { url } : {}) };
}
const read = (list: any): Record<string, number> =>
  Object.fromEntries(
    (Array.isArray(list) ? list : []).flatMap((m: any) => {
      const v = m?.total_value?.value ?? m?.values?.at(-1)?.value;
      return typeof v === 'number' ? [[m.name, v]] : [];
    }),
  );
export const adapter: Adapter = {
  network: 'threads',
  publish,
  async verify(cred, fetch) {
    const { data } = await call(cred, fetch, '/me', { fields: 'id,username,name' });
    if (!data?.id) throw unclear('Threads', 'read', 'sent an unexpected reply');
    return { remoteAccountId: String(data.id), handle: `@${data.username}`, displayName: data.name ?? data.username };
  },
  confirm: (cred, id, fetch) => exists(call(cred, fetch, `/${encodeURIComponent(id)}`, { fields: 'id' }), 'Threads'),
  async postMetrics(cred, id, fetch) {
    const v = read(
        (await call(cred, fetch, `/${encodeURIComponent(id)}/insights`, { metric: 'views,likes,replies,reposts,quotes' })).data?.data,
      ),
      names: [string, Metric['name']][] = [
        ['views', 'views'],
        ['likes', 'likes'],
        ['replies', 'comments'],
        ['reposts', 'shares'],
        ['quotes', 'quotes'],
      ];
    return names.flatMap(([from, name]) => (v[from] === undefined ? [] : [{ name, value: v[from] }]));
  },
  async accountMetrics(cred, fetch) {
    const n = read((await call(cred, fetch, '/me/threads_insights', { metric: 'followers_count' })).data?.data).followers_count;
    return n === undefined ? [] : [{ name: 'followers', value: n }];
  },
  /** A key lives 60 days and can be renewed once it is a day old. */
  async refresh(cred, fetch) {
    const { data } = await root(cred, fetch, '/refresh_access_token', { grant_type: 'th_refresh_token' });
    return data?.access_token ? { ...cred, accessToken: data.access_token } : null;
  },
};
