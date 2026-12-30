// Mastodon: https://docs.joinmastodon.org/methods/statuses/ and /methods/media/

import type { RequestOptions } from './http.ts';
import { fileBlob, fileName, limits, need, permanent, plainText, request, siteBase, sleep, unclear, withLink } from './http.ts';
import type { Adapter, Credentials, FetchLike, InboxMessage, Metric, PublishResult } from './types.ts';
import { NetworkError } from './types.ts';

function api(cred: Credentials, fetch: FetchLike, path: string, o: Partial<RequestOptions> = {}) {
  const token = need(cred, 'accessToken', 'Mastodon');
  return request(fetch, siteBase(need(cred, 'instanceUrl', 'Mastodon'), 'Mastodon') + path, {
    provider: 'Mastodon',
    secrets: [token],
    ...o,
    headers: { authorization: `Bearer ${token}`, ...o.headers },
  });
}

const me = async (cred: Credentials, fetch: FetchLike) => (await api(cred, fetch, '/api/v1/accounts/verify_credentials')).data;

async function upload(cred: Credentials, fetch: FetchLike, file: FormData): Promise<string> {
  const sent = await api(cred, fetch, '/api/v2/media', { method: 'POST', body: file, timeoutMs: limits.uploadMs });
  const id = sent.data?.id;
  if (!id) throw unclear('Mastodon', 'read', 'did not accept a media file');
  // 202 means still processing; the check answers 206 until it is done.
  let status = sent.status;
  for (let i = 0; status !== 200 && i < limits.pollTries; i++) {
    await sleep(limits.pollMs);
    status = (await api(cred, fetch, `/api/v1/media/${id}`)).status;
  }
  if (status !== 200) throw new NetworkError('transient', 'Mastodon is still processing the media. It will be tried again later.');
  return id;
}

async function post(cred: Credentials, fetch: FetchLike, key: string, json: Record<string, unknown>): Promise<PublishResult> {
  const { data } = await api(cred, fetch, '/api/v1/statuses', {
    step: 'create',
    method: 'POST',
    headers: { 'idempotency-key': key },
    json,
  });
  if (!data?.id) throw unclear('Mastodon', 'create', 'did not say which post it created');
  return { remoteId: String(data.id), ...(data.url ? { url: data.url } : {}) };
}

export const adapter: Adapter = {
  network: 'mastodon',
  async verify(cred, fetch) {
    const a = await me(cred, fetch);
    const host = new URL(siteBase(cred.instanceUrl, 'Mastodon')).host;
    return { remoteAccountId: `${host}#${a.id}`, handle: `@${a.username}@${host}`, displayName: a.display_name || a.username };
  },
  async publish(cred, input, fetch) {
    const { media } = input;
    if (media.length > 4) throw permanent('Mastodon allows at most 4 media files in one post.');
    const status = withLink(input);
    if (!media.length && !status.trim()) throw permanent('This post has no text and no media.');
    const ids: string[] = [];
    for (const m of media) {
      const form = new FormData();
      form.set('file', await fileBlob(m), fileName(m));
      form.set('description', m.alt);
      ids.push(await upload(cred, fetch, form));
    }
    return post(cred, fetch, input.idempotencyKey, { status, ...(ids.length ? { media_ids: ids } : {}) });
  },
  async confirm(cred, remoteId, fetch) {
    return (await api(cred, fetch, `/api/v1/statuses/${encodeURIComponent(remoteId)}`, { allow: [404] })).status !== 404;
  },
  async postMetrics(cred, remoteId, fetch) {
    const { data } = await api(cred, fetch, `/api/v1/statuses/${encodeURIComponent(remoteId)}`);
    const fields = [
      ['likes', 'favourites_count'],
      ['shares', 'reblogs_count'],
      ['comments', 'replies_count'],
      ['quotes', 'quotes_count'],
    ] as const;
    return fields.flatMap(([name, field]): Metric[] => (typeof data?.[field] === 'number' ? [{ name, value: data[field] }] : []));
  },
  async accountMetrics(cred, fetch) {
    const a = await me(cred, fetch);
    return typeof a?.followers_count === 'number' ? [{ name: 'followers', value: a.followers_count }] : [];
  },
  async inbox(cred, cursor, fetch) {
    // min_id returns the oldest unseen items first, so a busy period is not skipped.
    const query = new URLSearchParams([['types[]', 'mention'], ['limit', '40'], ...(cursor ? [['min_id', cursor]] : [])]);
    const { data } = await api(cred, fetch, `/api/v1/notifications?${query}`);
    const messages: InboxMessage[] = [];
    let newest = cursor;
    for (const n of Array.isArray(data) ? data : []) {
      // Ids are numbers in text form: longer means larger.
      if (!newest || n.id.length > newest.length || (n.id.length === newest.length && n.id > newest)) newest = n.id;
      if (!n.status) continue;
      messages.push({
        remoteId: String(n.status.id),
        kind: n.status.visibility === 'direct' ? 'dm' : 'mention',
        author: `@${n.account.acct}`,
        text: plainText(n.status.content),
        receivedAt: n.created_at,
        ...(n.status.url ? { url: n.status.url } : {}),
        context: { statusId: String(n.status.id), acct: n.account.acct, visibility: n.status.visibility },
      });
    }
    return { messages, cursor: newest };
  },
  async reply(cred, context, text, idempotencyKey, fetch) {
    const mention = `@${context.acct}`;
    return post(cred, fetch, idempotencyKey, {
      status: text.includes(mention) ? text : `${mention} ${text}`,
      in_reply_to_id: context.statusId,
      visibility: context.visibility,
    });
  },
};
