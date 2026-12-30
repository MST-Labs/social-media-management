// Every provider here is a local mock. No real network is ever contacted.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { adapter as bluesky } from '../server/networks/bluesky.ts';
import { adapter as facebook } from '../server/networks/facebook.ts';
import { limits } from '../server/networks/http.ts';
import { adapter as linkedin } from '../server/networks/linkedin.ts';
import { adapter as mastodon } from '../server/networks/mastodon.ts';
import { adapter as telegram } from '../server/networks/telegram.ts';
import { adapter as threads } from '../server/networks/threads.ts';
import type { FailureKind, FetchLike, MediaFile, PublishInput } from '../server/networks/types.ts';
import { NetworkError } from '../server/networks/types.ts';
import { adapter as wordpress } from '../server/networks/wordpress.ts';

interface Req {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: IncomingMessage['headers'];
  body: string;
  json: any;
}
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | 'drop' | 'hang';
type Handler = (r: Req) => Reply | undefined;

let server: Server,
  base = '',
  dir = '',
  log: Req[] = [],
  handler: Handler = () => undefined;

before(async () => {
  Object.assign(limits, { requestMs: 1500, uploadMs: 1500, pollMs: 5, pollTries: 4 });
  dir = mkdtempSync(join(tmpdir(), 'smm-net-'));
  writeFileSync(join(dir, 'a.jpg'), 'jpegbytes');
  writeFileSync(join(dir, 'v.mp4'), 'mp4bytes');
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const u = new URL(req.url!, 'http://x');
      const body = Buffer.concat(chunks).toString('utf8');
      let json: any;
      try {
        json = JSON.parse(body);
      } catch {
        json = undefined;
      }
      const r: Req = { method: req.method!, path: u.pathname, query: u.searchParams, headers: req.headers, body, json };
      log.push(r);
      const out = handler(r) ?? { status: 404, body: { error: 'no mock route' } };
      if (out === 'drop') return void req.socket.destroy();
      if (out === 'hang') return;
      res.writeHead(out.status ?? 200, { 'content-type': 'application/json', ...out.headers });
      res.end(typeof out.body === 'string' ? out.body : JSON.stringify(out.body ?? {}));
    });
  });
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  log = [];
  handler = () => undefined;
});

const mock: FetchLike = (url, init) => {
  const u = new URL(url);
  return fetch(`${base}${u.pathname}${u.search}`, init);
};
const image = (bytes = 9, alt = 'A red car'): MediaFile => ({
  path: join(dir, 'a.jpg'),
  mime: 'image/jpeg',
  kind: 'image',
  bytes,
  width: 4,
  height: 3,
  alt,
});
const video = (): MediaFile => ({ path: join(dir, 'v.mp4'), mime: 'video/mp4', kind: 'video', bytes: 8, alt: 'clip' });
const KEY = 'abcdefghij0123456789abcdef'; // gitleaks:allow (an invented value)
const input = (over: Partial<PublishInput> = {}): PublishInput => ({
  idempotencyKey: KEY,
  title: 'Title',
  text: 'Hello',
  media: [],
  ...over,
});
const fails = (p: Promise<unknown>, kind: FailureKind, extra?: (e: NetworkError) => void) =>
  assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof NetworkError, String(e));
    assert.equal(e.kind, kind, e.message);
    extra?.(e);
    return true;
  });
const hits = (suffix: string, method?: string) => log.filter(r => r.path.endsWith(suffix) && (!method || r.method === method));

// ---------------- shared ----------------
test('connection refused and DNS failure are transient, even on the create step', async () => {
  for (const code of ['ECONNREFUSED', 'ENOTFOUND']) {
    const down: FetchLike = async () => {
      throw new TypeError('fetch failed', { cause: { code } });
    };
    await fails(telegram.publish(tg, input(), down), 'transient');
  }
});

// ---------------- Telegram ----------------
const tg = { botToken: '123456:SECRET-token_abc', chatId: '@mychannel' };
const tgOk = (result: unknown): Reply => ({ body: { ok: true, result } });
const tgMsg = (id: number) => ({ message_id: id, chat: { id: -100, username: 'mychannel' } });
const tgRoutes: Handler = r => {
  const m = r.path.split('/').pop();
  if (m === 'getMe') return tgOk({ id: 1, username: 'mybot', first_name: 'Bot' });
  if (m === 'getChat') return tgOk({ id: -100, username: 'mychannel', title: 'My Channel' });
  if (r.json?.chat_id === '55') return tgOk({ message_id: 7, chat: { id: 55, type: 'private' } });
  if (m === 'sendMessage' || m === 'sendPhoto' || m === 'sendVideo') return tgOk(tgMsg(7));
  if (m === 'sendMediaGroup') return tgOk([tgMsg(8), tgMsg(9)]);
  if (m === 'getChatMemberCount') return tgOk(42);
  if (m === 'getUpdates')
    return tgOk([
      {
        update_id: 10,
        message: { message_id: 3, date: 1700000000, text: 'hi', chat: { id: 55, type: 'private' }, from: { id: 55, username: 'ann' } },
      },
      { update_id: 11, message: { message_id: 4, date: 1700000001, text: 'group', chat: { id: -9, type: 'group' }, from: { id: 2 } } },
    ]);
};

test('telegram: verify, text publish with URL, member count; no findExisting/confirm', async () => {
  handler = tgRoutes;
  assert.equal((await telegram.verify(tg, mock)).handle, '@mychannel');
  const res = await telegram.publish(tg, input({ link: 'https://example.com/x' }), mock);
  assert.deepEqual(res, { remoteId: '-100:7', url: 'https://t.me/mychannel/7' });
  assert.equal(hits('/sendMessage')[0].json.text, 'Hello\n\nhttps://example.com/x');
  assert.deepEqual(await telegram.accountMetrics!(tg, mock), [{ name: 'followers', value: 42 }]);
  assert.equal(telegram.findExisting, undefined);
  assert.equal(telegram.confirm, undefined);
});

test('telegram: private chat has no URL; repeat with same key is sent again (Bot API has no dedup)', async () => {
  handler = () => tgOk({ message_id: 5, chat: { id: -100 } });
  const a = await telegram.publish(tg, input(), mock);
  assert.equal(a.url, undefined);
  await telegram.publish(tg, input(), mock);
  assert.equal(log.length, 2);
});

test('telegram: photo, video, media group, length limits', async () => {
  handler = tgRoutes;
  await telegram.publish(tg, input({ media: [image()] }), mock);
  await telegram.publish(tg, input({ media: [video()] }), mock);
  const g = await telegram.publish(tg, input({ media: [image(), video()] }), mock);
  assert.equal(g.remoteId, '-100:8,9');
  assert.ok(hits('/sendPhoto')[0].body.includes('name="photo"'));
  assert.ok(hits('/sendVideo')[0].body.includes('name="video"'));
  assert.ok(hits('/sendMediaGroup')[0].body.includes('attach://file1'));
  log = [];
  await fails(telegram.publish(tg, input({ text: 'x'.repeat(4097) }), mock), 'permanent');
  await fails(telegram.publish(tg, input({ text: 'x'.repeat(1025), media: [image()] }), mock), 'permanent');
  assert.equal(log.length, 0);
});

test('telegram: auth, rate, 5xx, timeout, drop; token never leaks', async () => {
  const clean = (e: NetworkError) => assert.ok(!e.message.includes('SECRET'), e.message);
  handler = () => ({ status: 401, body: { ok: false, error_code: 401, description: `Unauthorized ${tg.botToken}` } });
  await fails(telegram.verify(tg, mock), 'auth', clean);
  handler = () => ({
    status: 429,
    body: { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 17 } },
  });
  await fails(telegram.publish(tg, input(), mock), 'rate', e => assert.equal(e.retryAfterSec, 17));
  for (const bad of [{ status: 502, body: '<html>' }, 'drop', 'hang', { status: 200, body: 'garbage' }] as Reply[]) {
    handler = () => bad;
    await fails(telegram.publish(tg, input(), mock), 'ambiguous', clean);
  }
  await fails(
    telegram.publish(tg, input(), async url => {
      throw new Error(`boom ${url}`);
    }),
    'ambiguous',
    clean,
  );
});

test('telegram: inbox keeps private messages only; reply', async () => {
  handler = tgRoutes;
  const box = await telegram.inbox!(tg, '5', mock);
  assert.equal(log[0].json.offset, 5);
  assert.equal(box.cursor, '12');
  assert.equal(box.messages.length, 1);
  assert.equal(box.messages[0].author, '@ann');
  const r = await telegram.reply!(tg, box.messages[0].context, 'thanks', KEY, mock);
  assert.equal(r.remoteId, '55:7');
  const sent = hits('/sendMessage')[0].json;
  assert.equal(sent.chat_id, '55');
  assert.equal(sent.reply_parameters.message_id, 3);
});

// ---------------- Bluesky ----------------
const bs = { identifier: 'me.bsky.social', appPassword: 'abcd-efgh-ijkl-mnop', service: '' };
function bskyMock(records = new Map<string, any>()): Handler {
  return r => {
    const m = r.path.split('/').pop();
    if (m === 'com.atproto.server.createSession')
      return r.json.password.startsWith('abcd')
        ? { body: { accessJwt: 'jwt', did: 'did:plc:me', handle: 'me.bsky.social' } }
        : { status: 401, body: { error: 'AuthenticationRequired', message: 'Invalid identifier or password' } };
    if (m === 'com.atproto.repo.uploadBlob')
      return { body: { blob: { $type: 'blob', ref: { $link: 'bafk' }, mimeType: 'image/jpeg', size: 9 } } };
    if (m === 'com.atproto.repo.getRecord') {
      const rec = records.get(r.query.get('rkey')!);
      return rec ? { body: rec } : { status: 400, body: { error: 'RecordNotFound', message: 'Could not locate record' } };
    }
    if (m === 'com.atproto.repo.putRecord') {
      if (records.has(r.json.rkey) && r.json.swapRecord === null) return { status: 400, body: { error: 'InvalidSwap' } };
      const out = { uri: `at://did:plc:me/app.bsky.feed.post/${r.json.rkey}`, cid: 'cid1' };
      records.set(r.json.rkey, { ...out, value: r.json.record });
      return { body: out };
    }
    if (m === 'app.bsky.feed.getPosts') return { body: { posts: [{ likeCount: 3, replyCount: 0 }] } };
    if (m === 'app.bsky.actor.getProfile') return { body: { followersCount: 12 } };
    if (m === 'app.bsky.notification.listNotifications')
      return {
        body: {
          notifications: [
            {
              uri: 'at://did:plc:bob/app.bsky.feed.post/r1',
              cid: 'c1',
              reason: 'reply',
              indexedAt: '2026-01-02T00:00:00.000Z',
              author: { handle: 'bob.test' },
              record: { text: 'nice', reply: { root: { uri: 'at://root', cid: 'cr' }, parent: { uri: 'at://p', cid: 'cp' } } },
            },
            {
              uri: 'at://did:plc:bob/app.bsky.feed.like/l1',
              cid: 'c2',
              reason: 'like',
              indexedAt: '2026-01-02T00:00:00.000Z',
              author: { handle: 'bob.test' },
              record: {},
            },
            {
              uri: 'at://did:plc:bob/app.bsky.feed.post/old',
              cid: 'c3',
              reason: 'mention',
              indexedAt: '2025-01-01T00:00:00.000Z',
              author: { handle: 'bob.test' },
              record: { text: 'old' },
            },
          ],
        },
      };
  };
}

test('bluesky: publish with a valid record key, byte-offset facets; repeat does not duplicate', async () => {
  const records = new Map<string, any>();
  handler = bskyMock(records);
  assert.equal((await bluesky.verify(bs, mock)).remoteAccountId, 'did:plc:me');
  const text = 'Café 🚀 see https://example.com/a. #Fun';
  const a = await bluesky.publish(bs, input({ text }), mock);
  const b = await bluesky.publish(bs, input({ text }), mock);
  assert.deepEqual(a, b);
  assert.equal(records.size, 1);
  assert.equal(hits('putRecord').length, 1);
  const [rkey, rec] = [...records][0];
  assert.match(rkey, /^[234567abcdefghij][234567a-z]{12}$/);
  assert.match(a.url!, /^https:\/\/bsky\.app\/profile\/me\.bsky\.social\/post\//);
  const bytes = Buffer.from(text);
  const cut = rec.value.facets.map((f: any) => bytes.subarray(f.index.byteStart, f.index.byteEnd).toString());
  assert.deepEqual(cut, ['https://example.com/a', '#Fun']);
  assert.equal(rec.value.facets[1].features[0].tag, 'Fun');
  assert.deepEqual(await bluesky.findExisting!(bs, KEY, mock), a);
  assert.equal(await bluesky.findExisting!(bs, 'zzzz', mock), null);
  assert.equal(await bluesky.confirm!(bs, a.remoteId, mock), true);
  assert.equal(await bluesky.confirm!(bs, 'at://did:plc:me/app.bsky.feed.post/gone', mock), false);
  assert.deepEqual(await bluesky.postMetrics!(bs, a.remoteId, mock), [
    { name: 'likes', value: 3 },
    { name: 'comments', value: 0 },
  ]);
  assert.deepEqual(await bluesky.accountMetrics!(bs, mock), [{ name: 'followers', value: 12 }]);
});

test('bluesky: a lost race on the record key returns the existing post', async () => {
  let gets = 0;
  const h = bskyMock();
  handler = r => {
    if (r.path.endsWith('getRecord'))
      return ++gets === 1
        ? { status: 400, body: { error: 'RecordNotFound' } }
        : { body: { uri: 'at://did:plc:me/app.bsky.feed.post/abc', cid: 'c' } };
    if (r.path.endsWith('putRecord')) return { status: 400, body: { error: 'InvalidSwap' } };
    return h(r);
  };
  assert.equal((await bluesky.publish(bs, input(), mock)).remoteId, 'at://did:plc:me/app.bsky.feed.post/abc');
});

test('bluesky: images with alt text; limits are permanent', async () => {
  const records = new Map<string, any>();
  handler = bskyMock(records);
  await bluesky.publish(bs, input({ media: [image()] }), mock);
  const embed = [...records.values()][0].value.embed;
  assert.equal(embed.$type, 'app.bsky.embed.images');
  assert.equal(embed.images[0].alt, 'A red car');
  assert.deepEqual(embed.images[0].aspectRatio, { width: 4, height: 3 });
  assert.equal(hits('uploadBlob')[0].headers['content-type'], 'image/jpeg');
  log = [];
  await fails(bluesky.publish(bs, input({ media: [image(2_000_001)] }), mock), 'permanent', e => assert.match(e.message, /2 MB/));
  await fails(bluesky.publish(bs, input({ media: [{ ...video(), bytes: 300_000_001 }] }), mock), 'permanent');
  await fails(bluesky.publish(bs, input({ media: [video(), image()] }), mock), 'permanent');
  await fails(bluesky.publish(bs, input({ media: [{ ...video(), mime: 'video/webm' }] }), mock), 'permanent');
  await fails(bluesky.publish(bs, input({ text: 'é'.repeat(301) }), mock), 'permanent');
  assert.equal(log.length, 0);
  await bluesky.publish(bs, input({ idempotencyKey: 'family', text: '👨‍👩‍👧'.repeat(100) }), mock);
});

test('bluesky: auth, rate, ambiguous create, transient earlier steps', async () => {
  handler = bskyMock();
  await fails(bluesky.verify({ ...bs, appPassword: 'wrong' }, mock), 'auth');
  const h = bskyMock();
  const on = (name: string, out: Reply) => {
    handler = r => (r.path.endsWith(name) ? out : h(r));
  };
  on('putRecord', { status: 429, headers: { 'retry-after': '30' }, body: { error: 'RateLimitExceeded' } });
  await fails(bluesky.publish(bs, input(), mock), 'rate', e => assert.equal(e.retryAfterSec, 30));
  for (const bad of [{ status: 500 }, 'drop', 'hang'] as Reply[]) {
    on('putRecord', bad);
    await fails(bluesky.publish(bs, input(), mock), 'ambiguous');
  }
  on('uploadBlob', 'drop');
  await fails(bluesky.publish(bs, input({ media: [image()] }), mock), 'transient');
  on('getRecord', { status: 503 });
  await fails(bluesky.publish(bs, input(), mock), 'transient');
  await fails(bluesky.findExisting!(bs, KEY, mock), 'transient');
  on('getRecord', { status: 400, body: { error: 'ExpiredToken' } });
  await fails(bluesky.publish(bs, input(), mock), 'transient');
});

test('bluesky: inbox of replies and mentions since the cursor; reply keeps the thread root', async () => {
  const records = new Map<string, any>();
  handler = bskyMock(records);
  const box = await bluesky.inbox!(bs, '2025-06-01T00:00:00.000Z', mock);
  assert.equal(box.messages.length, 1);
  assert.equal(box.messages[0].text, 'nice');
  assert.equal(box.cursor, '2026-01-02T00:00:00.000Z');
  const a = await bluesky.reply!(bs, box.messages[0].context, 'ta', 'replykey', mock);
  const b = await bluesky.reply!(bs, box.messages[0].context, 'ta', 'replykey', mock);
  assert.equal(a.remoteId, b.remoteId);
  assert.equal(records.size, 1);
  assert.deepEqual([...records.values()][0].value.reply, {
    root: { uri: 'at://root', cid: 'cr' },
    parent: { uri: 'at://did:plc:bob/app.bsky.feed.post/r1', cid: 'c1' },
  });
});

// ---------------- Mastodon ----------------
const md = { instanceUrl: 'https://social.example/', accessToken: 'MTOKEN' };
function mastoMock(polls = 1): Handler {
  const byKey = new Map<string, string>();
  let left = polls;
  return r => {
    if (r.headers.authorization !== 'Bearer MTOKEN') return { status: 401, body: { error: 'The access token is invalid' } };
    if (r.path === '/api/v1/accounts/verify_credentials')
      return { body: { id: '1', username: 'me', display_name: 'Me', followers_count: 5 } };
    if (r.path === '/api/v2/media') return { status: 202, body: { id: 'm1', url: null } };
    if (r.path === '/api/v1/media/m1')
      return left-- > 0 ? { status: 206, body: { id: 'm1', url: null } } : { body: { id: 'm1', url: 'https://social.example/m1' } };
    if (r.path === '/api/v1/statuses' && r.method === 'POST') {
      const key = String(r.headers['idempotency-key']);
      if (!byKey.has(key)) byKey.set(key, String(100 + byKey.size));
      return { body: { id: byKey.get(key), url: `https://social.example/@me/${byKey.get(key)}` } };
    }
    if (r.path === '/api/v1/statuses/100') return { body: { id: '100', favourites_count: 2, reblogs_count: 1, replies_count: 0 } };
    if (r.path.startsWith('/api/v1/statuses/')) return { status: 404, body: { error: 'Record not found' } };
    if (r.path === '/api/v1/notifications')
      return {
        body: [
          {
            id: '900',
            type: 'mention',
            created_at: '2026-01-01T00:00:00Z',
            account: { acct: 'bob@other.example' },
            status: { id: '55', visibility: 'unlisted', url: 'https://x/55', content: '<p><span>@me</span> hi &amp; bye</p><p>two</p>' },
          },
        ],
      };
  };
}

test('mastodon: verify, publish with Idempotency-Key, repeat, confirm, metrics', async () => {
  handler = mastoMock();
  assert.equal((await mastodon.verify(md, mock)).handle, '@me@social.example');
  const a = await mastodon.publish(md, input(), mock);
  assert.deepEqual(await mastodon.publish(md, input(), mock), a);
  assert.equal(hits('/statuses')[0].headers['idempotency-key'], KEY);
  assert.equal(mastodon.findExisting, undefined);
  assert.equal(await mastodon.confirm!(md, a.remoteId, mock), true);
  assert.equal(await mastodon.confirm!(md, '999', mock), false);
  assert.deepEqual(await mastodon.postMetrics!(md, a.remoteId, mock), [
    { name: 'likes', value: 2 },
    { name: 'shares', value: 1 },
    { name: 'comments', value: 0 },
  ]);
  assert.deepEqual(await mastodon.accountMetrics!(md, mock), [{ name: 'followers', value: 5 }]);
});

test('mastodon: media is polled until processed, and polling is bounded', async () => {
  handler = mastoMock(2);
  await mastodon.publish(md, input({ media: [video()] }), mock);
  assert.equal(hits('/media/m1').length, 3);
  assert.ok(hits('/api/v2/media')[0].body.includes('name="description"'));
  assert.deepEqual(hits('/statuses')[0].json.media_ids, ['m1']);
  log = [];
  handler = mastoMock(1000);
  await fails(mastodon.publish(md, input({ media: [image()] }), mock), 'transient');
  assert.equal(hits('/media/m1').length, 4);
  assert.equal(hits('/statuses').length, 0);
});

test('mastodon: auth, rate, ambiguous create, transient upload, https required', async () => {
  handler = mastoMock();
  await fails(mastodon.verify({ ...md, accessToken: 'bad' }, mock), 'auth');
  await fails(mastodon.verify({ ...md, instanceUrl: 'http://social.example' }, mock), 'permanent');
  handler = () => ({ status: 429, headers: { 'x-ratelimit-reset': new Date(Date.now() + 60_000).toISOString() } });
  await fails(mastodon.publish(md, input(), mock), 'rate', e => assert.ok(e.retryAfterSec! > 30 && e.retryAfterSec! <= 61));
  for (const bad of [{ status: 503 }, 'drop', 'hang'] as Reply[]) {
    handler = () => bad;
    await fails(mastodon.publish(md, input(), mock), 'ambiguous');
  }
  handler = () => ({ status: 500 });
  await fails(mastodon.publish(md, input({ media: [image()] }), mock), 'transient');
});

test('mastodon: inbox of mentions and reply', async () => {
  handler = mastoMock();
  const box = await mastodon.inbox!(md, '800', mock);
  assert.equal(log[0].query.get('min_id'), '800');
  assert.equal(log[0].query.get('types[]'), 'mention');
  assert.equal(box.cursor, '900');
  assert.equal(box.messages[0].text, '@me hi & bye\n\ntwo');
  await mastodon.reply!(md, box.messages[0].context, 'thanks', 'rk', mock);
  const sent = hits('/statuses', 'POST')[0];
  assert.equal(sent.json.in_reply_to_id, '55');
  assert.equal(sent.json.status, '@bob@other.example thanks');
  assert.equal(sent.json.visibility, 'unlisted');
  assert.equal(sent.headers['idempotency-key'], 'rk');
});

// ---------------- WordPress ----------------
const wp = { siteUrl: 'https://blog.example', username: 'editor', appPassword: 'aaaa bbbb cccc' };
function wpMock(posts: any[] = [], comments: any[] = []): Handler {
  return r => {
    if (r.headers.authorization !== `Basic ${Buffer.from('editor:aaaa bbbb cccc').toString('base64')}`)
      return { status: 401, body: { code: 'incorrect_password', message: '<strong>Error</strong>: wrong password' } };
    if (r.path === '/wp-json/wp/v2/users/me') return { body: { id: 2, name: 'Ed', slug: 'editor', capabilities: { publish_posts: true } } };
    if (r.path === '/wp-json/wp/v2/media')
      return { status: 201, body: { id: 31 + log.filter(x => x.path === r.path).length - 1, source_url: 'https://blog.example/a.jpg' } };
    if (r.path === '/wp-json/wp/v2/posts') {
      if (r.method === 'GET') return { body: posts.filter(p => p.slug === r.query.get('slug')) };
      const p = { id: 50, link: 'https://blog.example/p/50', ...r.json };
      posts.push(p);
      return { status: 201, body: p };
    }
    if (r.path === '/wp-json/wp/v2/posts/50') return { body: { id: 50, status: 'publish' } };
    if (r.path.startsWith('/wp-json/wp/v2/posts/')) return { status: 404, body: { code: 'rest_post_invalid_id' } };
    if (r.path === '/wp-json/wp/v2/comments') {
      if (r.method === 'POST') {
        const c = {
          id: 90,
          author: 2,
          link: 'https://blog.example/p/50#c90',
          ...r.json,
          content: { rendered: `<p>${r.json.content}</p>\n` },
        };
        comments.push(c);
        return { status: 201, body: c };
      }
      const parent = r.query.get('parent');
      return { headers: { 'x-wp-total': '4' }, body: parent ? comments.filter(c => c.parent === Number(parent)) : comments };
    }
  };
}

test('wordpress: verify, publish escaped HTML with unique slug; repeat does not duplicate', async () => {
  const posts: any[] = [];
  handler = wpMock(posts);
  assert.equal((await wordpress.verify(wp, mock)).handle, 'editor on blog.example');
  const text = 'Hi <script>alert("x")</script>\nline2\n\n[shortcode] & more';
  const a = await wordpress.publish(wp, input({ text, media: [image(), image(9, 'B "q"')] }), mock);
  assert.deepEqual(await wordpress.publish(wp, input({ text }), mock), a);
  assert.equal(posts.length, 1);
  const p = posts[0];
  assert.equal(p.status, 'publish');
  assert.equal(p.slug, `smm-${KEY}`);
  assert.equal(p.featured_media, 31);
  assert.ok(!p.content.includes('<script'), p.content);
  assert.ok(!p.content.includes('[shortcode]'), p.content);
  assert.ok(p.content.includes('&lt;script&gt;'));
  assert.ok(p.content.includes('<br'));
  assert.ok(p.content.includes('alt="B &quot;q&quot;"'));
  assert.equal(hits('/media')[0].headers['content-type'], 'image/jpeg');
  assert.equal(hits('/media')[0].query.get('alt_text'), 'A red car');
  assert.deepEqual(await wordpress.findExisting!(wp, KEY, mock), a);
  assert.equal(await wordpress.findExisting!(wp, 'nothing', mock), null);
  assert.equal(await wordpress.confirm!(wp, '50', mock), true);
  assert.equal(await wordpress.confirm!(wp, '51', mock), false);
  assert.deepEqual(await wordpress.postMetrics!(wp, '50', mock), [{ name: 'comments', value: 4 }]);
  assert.equal(wordpress.accountMetrics, undefined);
});

test('wordpress: auth, rate, ambiguous create, transient lookup and upload', async () => {
  handler = wpMock();
  await fails(wordpress.verify({ ...wp, appPassword: 'no' }, mock), 'auth', e => assert.ok(!e.message.includes('<')));
  const h = wpMock();
  const on = (path: string, method: string, out: Reply) => {
    handler = r => (r.path.endsWith(path) && r.method === method ? out : h(r));
  };
  on('/posts', 'POST', { status: 429, headers: { 'retry-after': '9' } });
  await fails(wordpress.publish(wp, input(), mock), 'rate', e => assert.equal(e.retryAfterSec, 9));
  for (const bad of [{ status: 500 }, 'drop', 'hang', { status: 200, body: '<html>warning</html>' }] as Reply[]) {
    on('/posts', 'POST', bad);
    await fails(wordpress.publish(wp, input(), mock), 'ambiguous');
  }
  on('/posts', 'GET', { status: 502 });
  await fails(wordpress.publish(wp, input(), mock), 'transient');
  on('/media', 'POST', 'drop');
  await fails(wordpress.publish(wp, input({ media: [image()] }), mock), 'transient');
});

test('wordpress: comment inbox skips own comments; reply does not duplicate', async () => {
  const comments: any[] = [
    {
      id: 12,
      post: 50,
      parent: 0,
      author: 0,
      author_name: 'Zoe &amp; Co',
      date_gmt: '2026-01-01T10:00:00',
      link: 'https://blog.example/p/50#c12',
      content: { rendered: '<p>Great &#8217;post&#8217;</p>' },
    },
    { id: 11, post: 50, parent: 0, author: 2, author_name: 'Ed', date_gmt: '2026-01-01T09:00:00', content: { rendered: '<p>mine</p>' } },
    { id: 9, post: 50, parent: 0, author: 0, author_name: 'Old', date_gmt: '2025-01-01T09:00:00', content: { rendered: '<p>old</p>' } },
  ];
  handler = wpMock([], comments);
  const box = await wordpress.inbox!(wp, '10', mock);
  assert.equal(box.cursor, '12');
  assert.equal(box.messages.length, 1);
  assert.equal(box.messages[0].author, 'Zoe & Co');
  assert.equal(box.messages[0].text, 'Great \u2019post\u2019');
  assert.equal(box.messages[0].receivedAt, '2026-01-01T10:00:00Z');
  const a = await wordpress.reply!(wp, box.messages[0].context, 'Thank <b>you</b>', 'rk', mock);
  const b = await wordpress.reply!(wp, box.messages[0].context, 'Thank <b>you</b>', 'rk', mock);
  assert.equal(a.remoteId, b.remoteId);
  assert.equal(hits('/comments', 'POST').length, 1);
  assert.equal(hits('/comments', 'POST')[0].json.content, 'Thank &lt;b&gt;you&lt;/b&gt;');
});

test('wordpress: a post that visitors cannot see never counts as published', async () => {
  const posts: any[] = [],
    h = wpMock(posts);
  handler = r => {
    const out = h(r);
    if (r.method === 'POST' && r.path.endsWith('/posts')) posts[0].status = 'pending';
    return out;
  };
  await fails(wordpress.publish(wp, input(), mock), 'permanent', e => assert.match(e.message, /pending/));
  await fails(wordpress.publish(wp, input(), mock), 'permanent');
  assert.equal(posts.length, 1);
  handler = r => (r.path.endsWith('/posts/50') ? { body: { id: 50, status: 'draft' } } : h(r));
  assert.equal(await wordpress.confirm!(wp, '50', mock), false);
});

test('wordpress: a site without pretty addresses is reached through ?rest_route=', async () => {
  handler = r =>
    r.path !== '/'
      ? { status: 404, body: '<html>not found</html>' }
      : r.query.get('rest_route') === '/wp/v2/users/me'
        ? { body: { id: 2, name: 'Ed', slug: 'editor', capabilities: { publish_posts: true } } }
        : { status: 404, body: { code: 'rest_no_route' } };
  const site = { ...wp, siteUrl: 'https://plain.example' };
  assert.equal((await wordpress.verify(site, mock)).displayName, 'Ed');
  const n = log.length;
  await wordpress.verify(site, mock);
  assert.equal(log.length, n + 1, 'the working address is remembered');
});

// ---------------- Bluesky additions ----------------
test('bluesky: video, and clickable names that exist', async () => {
  const records = new Map<string, any>(),
    h = bskyMock(records);
  handler = r =>
    r.path.endsWith('resolveHandle')
      ? r.query.get('handle') === 'bob.test'
        ? { body: { did: 'did:plc:bob' } }
        : { status: 400, body: { error: 'InvalidRequest', message: 'Unable to resolve handle' } }
      : h(r);
  await bluesky.publish(bs, input({ text: 'é @bob.test and @nobody.test', media: [{ ...video(), width: 9, height: 16 }] }), mock);
  const v = [...records.values()][0].value;
  assert.equal(v.embed.$type, 'app.bsky.embed.video');
  assert.deepEqual(v.embed.aspectRatio, { width: 9, height: 16 });
  assert.equal(hits('uploadBlob')[0].headers['content-type'], 'video/mp4');
  const mentions = v.facets.filter((f: any) => f.features[0].did);
  assert.deepEqual(mentions, [
    { index: { byteStart: 3, byteEnd: 12 }, features: [{ $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:bob' }] },
  ]);
});

// ---------------- LinkedIn ----------------
const li = { accessToken: 'LI-SECRET-TOKEN' };
const liMock =
  (upload = 'https://www.linkedin.com/dms-uploads/x'): Handler =>
  r => {
    if (r.headers.authorization !== 'Bearer LI-SECRET-TOKEN') return { status: 401, body: { message: 'Invalid access token' } };
    if (r.path === '/v2/userinfo') return { body: { sub: 'abc', name: 'Bo Tester' } };
    if (r.path === '/v2/assets')
      return { body: { value: { asset: 'urn:li:digitalmediaAsset:1', uploadMechanism: { 'com.linkedin.x': { uploadUrl: upload } } } } };
    if (r.path === '/dms-uploads/x') return { status: 201 };
    if (r.path === '/v2/ugcPosts') return { status: 201, headers: { 'x-restli-id': 'urn:li:share:7' } };
  };
test('linkedin: text, link and picture posts', async () => {
  handler = liMock();
  assert.equal((await linkedin.verify(li, mock)).handle, 'Bo Tester');
  const out = await linkedin.publish(li, input({ link: 'https://a.example/x' }), mock);
  assert.deepEqual(out, { remoteId: 'urn:li:share:7', url: 'https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A7' });
  let share = hits('/ugcPosts')[0].json;
  assert.equal(share.author, 'urn:li:person:abc');
  assert.equal(share.specificContent['com.linkedin.ugc.ShareContent'].shareMediaCategory, 'ARTICLE');
  log = [];
  await linkedin.publish(li, input({ media: [image()] }), mock);
  share = hits('/ugcPosts')[0].json.specificContent['com.linkedin.ugc.ShareContent'];
  assert.equal(share.shareMediaCategory, 'IMAGE');
  assert.equal(share.media[0].media, 'urn:li:digitalmediaAsset:1');
  assert.equal(hits('/dms-uploads/x')[0].method, 'PUT');
});
test('linkedin: errors, and the key is never sent to a strange upload address', async () => {
  handler = liMock();
  await fails(linkedin.verify({ accessToken: 'wrong' }, mock), 'auth');
  await fails(linkedin.publish(li, input({ media: [image(), image()] }), mock), 'permanent');
  for (const evil of ['https://evil.example/up', 'https://linkedin.com.evil.example/up', 'http://www.linkedin.com/up']) {
    log = [];
    handler = liMock(evil);
    await fails(linkedin.publish(li, input({ media: [image()] }), mock), 'permanent');
    assert.equal(hits('/up').length, 0);
  }
  const h = liMock();
  for (const bad of [{ status: 500 }, 'drop', { status: 201 }] as Reply[]) {
    handler = r => (r.path === '/v2/ugcPosts' ? bad : h(r));
    await fails(linkedin.publish(li, input(), mock), 'ambiguous');
  }
  handler = r => (r.path === '/v2/ugcPosts' ? { status: 429 } : h(r));
  await fails(linkedin.publish(li, input(), mock), 'rate');
});

// ---------------- Facebook ----------------
const fb = { pageId: '12345', accessToken: 'FB-SECRET-TOKEN' },
  metaErr = (code: number, more = {}): Reply => ({ status: 400, body: { error: { code, message: 'about FB-SECRET-TOKEN', ...more } } });
const fbMock: Handler = r => {
  if (r.path === '/v27.0/me') return { body: { id: '12345', name: 'My Page' } };
  if (r.path === '/v27.0/12345/photos') return { body: { id: '9' + hits('/photos').length } };
  if (r.path === '/v27.0/12345/feed') return { body: { id: '12345_77' } };
  if (r.path === '/v27.0/12345/videos') return { body: { id: '555' } };
  if (r.path === '/v27.0/12345_77')
    return {
      body: { id: '12345_77', shares: { count: 2 }, reactions: { summary: { total_count: 5 } }, comments: { summary: { total_count: 0 } } },
    };
  if (r.path === '/v27.0/12345') return { body: { followers_count: 41 } };
};
test('facebook: link, pictures, video and numbers', async () => {
  handler = fbMock;
  assert.equal((await facebook.verify(fb, mock)).handle, 'My Page');
  await facebook.publish(fb, input({ link: 'https://a.example' }), mock);
  assert.equal(hits('/feed')[0].json.link, 'https://a.example');
  log = [];
  assert.equal((await facebook.publish(fb, input({ media: [image(), image()] }), mock)).remoteId, '12345_77');
  assert.match(hits('/photos')[0].body, /name="published"\r\n\r\nfalse/);
  assert.deepEqual(hits('/feed')[0].json.attached_media, [{ media_fbid: '91' }, { media_fbid: '92' }]);
  assert.equal((await facebook.publish(fb, input({ media: [video()] }), mock)).remoteId, '555');
  assert.deepEqual(await facebook.postMetrics!(fb, '12345_77', mock), [
    { name: 'likes', value: 5 },
    { name: 'comments', value: 0 },
    { name: 'shares', value: 2 },
  ]);
  assert.deepEqual(await facebook.accountMetrics!(fb, mock), [{ name: 'followers', value: 41 }]);
});
test('facebook: a personal key is refused; Meta error codes get the right treatment', async () => {
  handler = () => ({ body: { id: '999', name: 'A Person' } });
  await fails(facebook.verify(fb, mock), 'permanent', e => assert.match(e.message, /not to the Page/));
  await fails(facebook.publish({ ...fb, pageId: '../me' }, input(), mock), 'permanent');
  for (const [code, kind] of [
    [190, 'auth'],
    [200, 'auth'],
    [4, 'rate'],
    [506, 'permanent'],
    [368, 'permanent'],
    [2, 'ambiguous'],
  ] as const) {
    handler = () => metaErr(code);
    await fails(facebook.publish(fb, input(), mock), kind, e => assert.doesNotMatch(e.message, /SECRET/));
  }
  handler = () => metaErr(100);
  await fails(facebook.publish(fb, input(), mock), 'permanent', e => assert.doesNotMatch(e.message, /SECRET/));
  handler = () => 'drop';
  await fails(facebook.publish(fb, input(), mock), 'ambiguous');
  await fails(facebook.publish(fb, input({ media: [image()] }), mock), 'transient');
  handler = () => metaErr(100, { error_subcode: 33 });
  assert.equal(await facebook.confirm!(fb, '1', mock), false);
  handler = () => metaErr(100);
  await fails(facebook.confirm!(fb, '1', mock), 'permanent');
});

// ---------------- Threads ----------------
const th = { accessToken: 'TH-SECRET-TOKEN' };
const thMock =
  (states = ['IN_PROGRESS', 'FINISHED']): Handler =>
  r => {
    if (r.path === '/v1.0/me') return { body: { id: '5', username: 'bo' } };
    if (r.path === '/v1.0/me/threads') return { body: { id: 'box' } };
    if (r.path === '/v1.0/box') return { body: { status: states.length > 1 ? states.shift() : states[0] } };
    if (r.path === '/v1.0/me/threads_publish') return { body: { id: '88' } };
    if (r.path === '/v1.0/88') return { body: { id: '88', permalink: 'https://www.threads.com/@bo/post/x' } };
    if (r.path === '/v1.0/88/insights')
      return {
        body: {
          data: [
            { name: 'views', values: [{ value: 7 }] },
            { name: 'replies', values: [{ value: 1 }] },
          ],
        },
      };
    if (r.path === '/refresh_access_token') return { body: { access_token: 'NEW' } };
  };
test('threads: prepares, waits, publishes; numbers and key renewal', async () => {
  handler = thMock();
  assert.equal((await threads.verify(th, mock)).handle, '@bo');
  assert.deepEqual(await threads.publish(th, input({ link: 'https://a.example' }), mock), {
    remoteId: '88',
    url: 'https://www.threads.com/@bo/post/x',
  });
  assert.equal(hits('/me/threads')[0].json.link_attachment, 'https://a.example');
  assert.equal(hits('/threads_publish')[0].query.get('creation_id'), 'box');
  assert.deepEqual(await threads.postMetrics!(th, '88', mock), [
    { name: 'views', value: 7 },
    { name: 'comments', value: 1 },
  ]);
  assert.deepEqual(await threads.refresh!(th, mock), { accessToken: 'NEW' });
});
test('threads: only the publish step can be uncertain; a missing link is not a failure', async () => {
  await fails(threads.publish(th, input({ media: [image()] }), mock), 'permanent');
  await fails(threads.publish(th, input({ text: '😀'.repeat(126) }), mock), 'permanent');
  assert.equal(log.length, 0);
  handler = thMock(['ERROR']);
  await fails(threads.publish(th, input(), mock), 'permanent');
  handler = thMock(['IN_PROGRESS']);
  await fails(threads.publish(th, input(), mock), 'transient');
  assert.equal(hits('/threads_publish').length, 0);
  const h = thMock(['FINISHED']);
  handler = r => (r.path.endsWith('threads_publish') ? 'drop' : h(r));
  await fails(threads.publish(th, input(), mock), 'ambiguous');
  handler = r => (r.path === '/v1.0/88' ? { status: 500 } : h(r));
  assert.deepEqual(await threads.publish(th, input(), mock), { remoteId: '88' });
});
test('wordpress: a strange 404 on the create step is never answered with a second create', async () => {
  const h = wpMock();
  handler = r =>
    r.method === 'POST' && r.path.endsWith('/posts')
      ? { status: 404, body: '<html>proxy</html>' }
      : r.path === '/'
        ? { status: 201, body: { id: 51, link: 'x' } }
        : h(r);
  await fails(wordpress.publish(wp, input(), mock), 'ambiguous');
  assert.equal(log.filter(r => r.method === 'POST').length, 1);
});
