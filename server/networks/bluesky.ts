// Bluesky (AT Protocol): https://docs.bsky.app and https://atproto.com/specs/tid
import { createHash } from 'node:crypto';
import { fileProblem } from './catalog.ts';
import type { RequestOptions } from './http.ts';
import { fileBlob, limits, need, permanent, request, siteBase, unclear, withLink } from './http.ts';
import type { Adapter, Credentials, FetchLike, InboxMessage, Metric, PublishInput, PublishResult } from './types.ts';
import { NetworkError } from './types.ts';

const POST = 'app.bsky.feed.post';
// Sizes and formats: official package @atproto/api 0.34.3, read 2026-12-29.
const ALPHABET = '234567abcdefghijklmnopqrstuvwxyz';

interface Session {
  base: string;
  did: string;
  handle: string;
  jwt: string;
  cacheKey: string;
  at: number;
}
// Signing in is heavily rate limited, so a session is reused for a while.
const sessions = new Map<string, Session>();

/** Post record keys must have the TID shape. Deriving one from our key makes every repeat target the same record. */
function recordKey(idempotencyKey: string): string {
  const hash = createHash('sha256').update(idempotencyKey).digest();
  return Array.from({ length: 13 }, (_, i) => ALPHABET[hash[i] % (i === 0 ? 16 : 32)]).join('');
}

async function signIn(cred: Credentials, fetch: FetchLike, fresh = false): Promise<Session> {
  const base = siteBase(cred.service?.trim() || 'https://bsky.social', 'Bluesky');
  const identifier = need(cred, 'identifier', 'Bluesky').replace(/^@/, '');
  const password = need(cred, 'appPassword', 'Bluesky');
  const cacheKey = createHash('sha256')
    .update(JSON.stringify([base, identifier, password]))
    .digest('hex');
  const known = sessions.get(cacheKey);
  if (!fresh && known && Date.now() - known.at < 30 * 60_000) return known;
  const { data } = await request(fetch, `${base}/xrpc/com.atproto.server.createSession`, {
    provider: 'Bluesky',
    method: 'POST',
    json: { identifier, password },
    secrets: [password],
  });
  if (!data?.accessJwt || !data.did) throw unclear('Bluesky', 'read', 'sent an unexpected sign-in reply');
  const session = { base, did: data.did, handle: data.handle, jwt: data.accessJwt, cacheKey, at: Date.now() };
  sessions.set(cacheKey, session);
  return session;
}

function xrpc(s: Session, fetch: FetchLike, path: string, o: Partial<RequestOptions> = {}) {
  return request(fetch, `${s.base}/xrpc/${path}`, {
    provider: 'Bluesky',
    secrets: [s.jwt],
    ...o,
    headers: { authorization: `Bearer ${s.jwt}`, ...o.headers },
    classify: (status, data) => {
      if (status === 401 || data?.error === 'ExpiredToken') sessions.delete(s.cacheKey);
      if (data?.error === 'ExpiredToken')
        return new NetworkError('transient', 'The Bluesky sign-in expired. It will be renewed on the next try.');
      return o.classify?.(status, data);
    },
  });
}

async function getRecord(s: Session, fetch: FetchLike, rkey: string, repo = s.did): Promise<{ uri: string; cid: string } | null> {
  const query = new URLSearchParams({ repo, collection: POST, rkey });
  const { status, data } = await xrpc(s, fetch, `com.atproto.repo.getRecord?${query}`, { allow: [400] });
  if (status === 200) return data;
  if (data?.error === 'RecordNotFound') return null;
  if (data?.error === 'ExpiredToken') {
    sessions.delete(s.cacheKey);
    throw new NetworkError('transient', 'The Bluesky sign-in expired. It will be renewed on the next try.');
  }
  throw permanent('Bluesky could not look up the post.');
}

const toResult = (s: Session, uri: string): PublishResult => ({
  remoteId: uri,
  url: `https://bsky.app/profile/${s.handle}/post/${uri.split('/').pop()}`,
});

const graphemes = (text: string): number => [...new Intl.Segmenter().segment(text)].length;

function checkText(text: string): void {
  if (graphemes(text) > 300 || Buffer.byteLength(text) > 3000)
    throw permanent('This text is too long for Bluesky: the limit is 300 characters.');
}

/** Makes links and hashtags clickable. Positions are counted in UTF-8 bytes. */
function facets(text: string) {
  const out: { index: { byteStart: number; byteEnd: number }; features: Record<string, string>[] }[] = [];
  const add = (start: number, value: string, feature: Record<string, string>) => {
    const byteStart = Buffer.byteLength(text.slice(0, start));
    out.push({ index: { byteStart, byteEnd: byteStart + Buffer.byteLength(value) }, features: [feature] });
  };
  for (const m of text.matchAll(/https?:\/\/[^\s<>"]+/g)) {
    let url = m[0].replace(/[.,;:!?'\]]+$/, '');
    while (url.endsWith(')') && url.split(')').length > url.split('(').length) url = url.slice(0, -1);
    add(m.index, url, { $type: 'app.bsky.richtext.facet#link', uri: url });
  }
  for (const m of text.matchAll(/(?<=^|\s)#([^\s#]+)/g)) {
    const tag = m[1].replace(/\p{P}+$/u, '');
    if (!tag || /^\d+$/.test(tag) || graphemes(tag) > 64) continue;
    add(m.index, `#${tag}`, { $type: 'app.bsky.richtext.facet#tag', tag });
  }
  return out.sort((a, b) => a.index.byteStart - b.index.byteStart);
}

/** Makes @names clickable. A name that does not exist stays plain text. */
async function withMentions(s: Session, fetch: FetchLike, text: string) {
  const out = facets(text),
    known = new Map<string, string | null>();
  for (const m of text.matchAll(/(?<=^|\s|\()@([a-zA-Z0-9.-]+\.[a-zA-Z][a-zA-Z0-9-]*)/g)) {
    const handle = m[1].toLowerCase();
    if (known.size >= 10 && !known.has(handle)) continue;
    if (!known.has(handle)) {
      const { status, data } = await xrpc(s, fetch, `com.atproto.identity.resolveHandle?${new URLSearchParams({ handle })}`, {
        allow: [400, 404],
      });
      known.set(handle, status === 200 && data?.did ? data.did : null);
    }
    const did = known.get(handle);
    if (!did) continue;
    const byteStart = Buffer.byteLength(text.slice(0, m.index));
    out.push({
      index: { byteStart, byteEnd: byteStart + Buffer.byteLength(m[0]) },
      features: [{ $type: 'app.bsky.richtext.facet#mention', did }],
    });
  }
  return out.sort((a, b) => a.index.byteStart - b.index.byteStart);
}

/** Creates the record only if it does not exist yet. */
async function createPost(s: Session, fetch: FetchLike, rkey: string, record: Record<string, unknown>): Promise<PublishResult> {
  const { status, data } = await xrpc(s, fetch, 'com.atproto.repo.putRecord', {
    step: 'create',
    method: 'POST',
    allow: [400],
    json: {
      repo: s.did,
      collection: POST,
      rkey,
      swapRecord: null,
      record: { $type: POST, createdAt: new Date().toISOString(), ...record },
    },
  });
  if (status === 200) {
    if (!data?.uri) throw unclear('Bluesky', 'create', 'did not say which post it created');
    return toResult(s, data.uri);
  }
  if (data?.error === 'InvalidSwap') {
    const there = await getRecord(s, fetch, rkey);
    if (there) return toResult(s, there.uri);
  }
  if (data?.error === 'ExpiredToken') {
    sessions.delete(s.cacheKey);
    throw new NetworkError('transient', 'The Bluesky sign-in expired. It will be renewed on the next try.');
  }
  throw permanent(`Bluesky rejected the post (${String(data?.error ?? 'unknown reason').slice(0, 60)}).`);
}

async function publish(cred: Credentials, input: PublishInput, fetch: FetchLike): Promise<PublishResult> {
  const text = withLink(input);
  const { media } = input;
  checkText(text);
  const video = media.find(m => m.kind === 'video');
  if (video && media.length > 1) throw permanent('Bluesky accepts one video, or pictures, in one post.');
  if (media.length > 4) throw permanent('Bluesky allows at most 4 pictures in one post.');
  for (const m of media) {
    const no = fileProblem('bluesky', m);
    if (no) throw permanent(no);
  }
  if (!media.length && !text.trim()) throw permanent('This post has no text and no media.');

  const s = await signIn(cred, fetch);
  const rkey = recordKey(input.idempotencyKey);
  const there = await getRecord(s, fetch, rkey);
  if (there) return toResult(s, there.uri);

  const images = [];
  for (const m of media) {
    const { data } = await xrpc(s, fetch, 'com.atproto.repo.uploadBlob', {
      method: 'POST',
      headers: { 'content-type': m.mime },
      body: await fileBlob(m),
      timeoutMs: limits.uploadMs,
    });
    if (!data?.blob) throw unclear('Bluesky', 'read', 'did not accept a file');
    images.push({ image: data.blob, alt: m.alt, ...(m.width && m.height ? { aspectRatio: { width: m.width, height: m.height } } : {}) });
  }
  const marks = await withMentions(s, fetch, text);
  return createPost(s, fetch, rkey, {
    text,
    ...(marks.length ? { facets: marks } : {}),
    ...(video
      ? {
          embed: {
            $type: 'app.bsky.embed.video',
            video: images[0].image,
            ...(video.alt ? { alt: video.alt } : {}),
            ...(images[0].aspectRatio ? { aspectRatio: images[0].aspectRatio } : {}),
          },
        }
      : images.length
        ? { embed: { $type: 'app.bsky.embed.images', images } }
        : {}),
  });
}

export const adapter: Adapter = {
  network: 'bluesky',
  async verify(cred, fetch) {
    const s = await signIn(cred, fetch, true);
    return { remoteAccountId: s.did, handle: `@${s.handle}`, displayName: s.handle };
  },
  publish,
  async findExisting(cred, idempotencyKey, fetch) {
    const s = await signIn(cred, fetch);
    const there = await getRecord(s, fetch, recordKey(idempotencyKey));
    return there ? toResult(s, there.uri) : null;
  },
  async confirm(cred, remoteId, fetch) {
    const s = await signIn(cred, fetch);
    const [repo, , rkey] = remoteId.replace('at://', '').split('/');
    return (await getRecord(s, fetch, rkey, repo)) !== null;
  },
  async postMetrics(cred, remoteId, fetch) {
    const s = await signIn(cred, fetch);
    const { data } = await xrpc(s, fetch, `app.bsky.feed.getPosts?${new URLSearchParams({ uris: remoteId })}`);
    const post = data?.posts?.[0];
    const fields = [
      ['likes', 'likeCount'],
      ['shares', 'repostCount'],
      ['comments', 'replyCount'],
      ['quotes', 'quoteCount'],
    ] as const;
    return fields.flatMap(([name, field]): Metric[] => (typeof post?.[field] === 'number' ? [{ name, value: post[field] }] : []));
  },
  async accountMetrics(cred, fetch) {
    const s = await signIn(cred, fetch);
    const { data } = await xrpc(s, fetch, `app.bsky.actor.getProfile?${new URLSearchParams({ actor: s.did })}`);
    return typeof data?.followersCount === 'number' ? [{ name: 'followers', value: data.followersCount }] : [];
  },
  async inbox(cred, cursor, fetch) {
    const s = await signIn(cred, fetch);
    const messages: InboxMessage[] = [];
    let newest = cursor;
    let page: string | undefined;
    // Newest first; go back until the last seen time, at most 5 pages.
    for (let i = 0; i < 5; i++) {
      const query = new URLSearchParams([
        ['limit', '100'],
        ['reasons', 'reply'],
        ['reasons', 'mention'],
        ...(page ? [['cursor', page]] : []),
      ]);
      const { data } = await xrpc(s, fetch, `app.bsky.notification.listNotifications?${query}`);
      let reachedSeen = false;
      for (const n of data?.notifications ?? []) {
        if (cursor && n.indexedAt <= cursor) {
          reachedSeen = true;
          continue;
        }
        if (!newest || n.indexedAt > newest) newest = n.indexedAt;
        if (n.reason !== 'reply' && n.reason !== 'mention') continue;
        const root = n.record?.reply?.root ?? { uri: n.uri, cid: n.cid };
        messages.push({
          remoteId: n.uri,
          kind: n.reason === 'reply' ? 'comment' : 'mention',
          author: `@${n.author?.handle}`,
          text: n.record?.text ?? '',
          receivedAt: n.indexedAt,
          url: `https://bsky.app/profile/${n.author?.handle}/post/${n.uri.split('/').pop()}`,
          context: { uri: n.uri, cid: n.cid, rootUri: root.uri, rootCid: root.cid },
        });
      }
      page = data?.cursor;
      if (!cursor || reachedSeen || !page) break;
    }
    return { messages, cursor: newest };
  },
  async reply(cred, context, text, idempotencyKey, fetch) {
    checkText(text);
    const s = await signIn(cred, fetch);
    const rkey = recordKey(idempotencyKey);
    const there = await getRecord(s, fetch, rkey);
    if (there) return toResult(s, there.uri);
    const marks = await withMentions(s, fetch, text);
    return createPost(s, fetch, rkey, {
      text,
      ...(marks.length ? { facets: marks } : {}),
      reply: { root: { uri: context.rootUri, cid: context.rootCid }, parent: { uri: context.uri, cid: context.cid } },
    });
  },
};
