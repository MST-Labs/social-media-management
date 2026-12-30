import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { claimTask, submitTask } from '../server/agents/ai.ts';
import { advanceRun, getRun, startRun } from '../server/agents/team.ts';
import { createApp } from '../server/app.ts';
import { addAutomation, runAutomation } from '../server/automations.ts';
import { fullBackup, restore } from '../server/backup.ts';
import { addSimulated, connectLive, removeAccount } from '../server/brands.ts';
import { type Actor, OWNER, setSetting, system } from '../server/core.ts';
import { newId } from '../server/db.ts';
import { addRule, listInbox, sendReply, syncInbox } from '../server/inbox.ts';
import { analytics, collectMetrics, learn, recordMetrics } from '../server/insights.ts';
import { burnCaptions, listMedia, makeCards, reshape, slideshow } from '../server/media.ts';
import * as P from '../server/posts.ts';
import { publishTick } from '../server/publisher.ts';
import { addSource, opportunities, overlap, parseFeed } from '../server/research.ts';
import { assertPublicUrl, isPrivate } from '../server/safe-url.ts';
import { DAY, HOUR, world } from './helpers.ts';

const feed = (items: string[]) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>News</title>${items.map((t, i) => `<item><title>${t}</title><link>https://news.example/${i}</link><guid>g${i}</guid><pubDate>Mon, 04 Jan 2027 06:00:00 GMT</pubDate><description>&lt;b&gt;About&lt;/b&gt; ${t} and more words here</description></item>`).join('')}</channel></rss>`;
const AI: Actor = { kind: 'token', name: 'claude', scopes: ['read', 'draft'] };
async function http(w = world()) {
  const app = createApp(w.c, { webDir: '/none' });
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  return {
    w,
    app,
    url,
    async done() {
      await app.close();
      w.close();
    },
  };
}

test('sign-in, cookies, other websites and wrong hosts', async () => {
  const s = await http(),
    post = (p: string, body: object, h = {}) =>
      fetch(s.url + p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(body) });
  assert.equal((await fetch(s.url + '/api/v1/brands')).status, 401);
  assert.equal((await post('/api/setup', { password: 'short' })).status, 400);
  const r = await post('/api/setup', { password: 'a long test password' });
  const ck = r.headers.get('set-cookie')!;
  assert.match(ck, /HttpOnly; SameSite=Strict/);
  assert.equal((await post('/api/setup', { password: 'another long password' })).status, 409);
  const cookie = ck.split(';')[0]!;
  assert.equal((await fetch(s.url + '/api/v1/brands', { headers: { cookie } })).status, 200);
  assert.equal((await post('/api/v1/brands', { name: 'X' }, { cookie, origin: 'https://evil.example' })).status, 403);
  assert.equal((await s.app.inject({ url: '/api/session', headers: { host: 'evil.example' } })).statusCode, 421);
  let last = 0;
  for (let i = 0; i < 9; i++) last = (await post('/api/login', { password: 'wrong' })).status;
  assert.equal(last, 429);
  await s.done();
});
test('REST and MCP connections respect their permissions, brand and revocation', async () => {
  const s = await http(),
    { c, brand } = s.w;
  await s.app.inject({ method: 'POST', url: '/api/setup', payload: { password: 'a long test password' } });
  const cookie = (await s.app.inject({ method: 'POST', url: '/api/login', payload: { password: 'a long test password' } })).headers[
    'set-cookie'
  ] as string;
  const own = async (method: 'POST' | 'DELETE' | 'GET', url: string, payload?: object) =>
    (await s.app.inject({ method, url: '/api/v1' + url, headers: { cookie: cookie.split(';')[0]! }, payload })).json().data;
  const k = await own('POST', '/tokens', { name: 'claude', brandId: brand.id }),
    other = await own('POST', '/brands', { name: 'Other' });
  const as = (method: 'POST' | 'GET', url: string, payload?: object) =>
    s.app.inject({ method, url: '/api/v1' + url, headers: { authorization: 'Bearer ' + k.key }, payload });
  assert.deepEqual(
    (await as('GET', '/brands')).json().data.map((b: { name: string }) => b.name),
    ['Test'],
  );
  assert.equal((await as('GET', '/posts?brandId=' + other.id)).statusCode, 404);
  assert.equal((await as('GET', '/tokens')).statusCode, 403);
  const acc = addSimulated(c, OWNER, brand.id, 'mastodon', ''),
    t = new StreamableHTTPClientTransport(new URL(s.url + '/mcp'), { requestInit: { headers: { authorization: 'Bearer ' + k.key } } }),
    mcp = new Client({ name: 't', version: '1' });
  await mcp.connect(t);
  const names = (await mcp.listTools()).tools.map(x => x.name);
  assert.ok(names.includes('post_create') && names.includes('analytics'));
  assert.ok(!names.some(n => /approve|schedule|send|token|connect/.test(n)), names.join());
  const call = async (name: string, args: object) => {
    const r = await mcp.callTool({ name, arguments: args as Record<string, unknown> });
    return { bad: !!r.isError, text: (r.content as { text: string }[])[0]!.text };
  };
  const p = JSON.parse((await call('post_create', { brandId: brand.id, body: 'From MCP', targets: [{ accountId: acc.id }] })).text);
  assert.equal(p.status, 'draft');
  assert.equal(p.aiLabel, true);
  assert.match(p.targets[0].finalText, /help from AI/);
  assert.equal((await call('post_get', { id: 'x' })).bad, true);
  assert.equal(JSON.parse((await call('post_submit', { id: p.id })).text).status, 'in_review');
  const pub = await own('POST', '/tokens', { name: 'pub', scopes: ['read', 'publish'] });
  assert.equal(
    (
      await s.app.inject({
        method: 'POST',
        url: `/api/v1/posts/${p.id}/schedule`,
        headers: { authorization: 'Bearer ' + pub.key },
        payload: { at: '2027-01-05T09:00' },
      })
    ).statusCode,
    409,
  );
  await own('DELETE', '/tokens/' + k.id);
  assert.equal((await as('GET', '/brands')).statusCode, 401);
  await assert.rejects(mcp.listTools());
  assert.ok(!JSON.stringify(c.db.all('SELECT * FROM api_tokens')).includes(k.key));
  const doc = (await s.app.inject('/api/v1/openapi.json')).json();
  assert.ok(doc.paths['/posts/{id}/schedule']);
  await s.done();
});
test('uploads: real type is checked, duplicates are found, rights start unknown', async () => {
  const s = await http(),
    { c, brand } = s.w,
    key = 'smm_test';
  c.db.insert('api_tokens', {
    id: newId(),
    name: 'u',
    hash: (await import('../server/vault.ts')).sha256(key),
    scopes: '["read","draft"]',
    created_at: 'x',
  });
  const up = async (b: Buffer, n: string) => {
    const f = new FormData();
    f.append('file', new Blob([new Uint8Array(b)]), n);
    return fetch(`${s.url}/api/v1/media/upload?brandId=${brand.id}`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key },
      body: f,
    });
  };
  const m = await s.w.image('a'),
    raw = readFileSync(join(s.w.dir, 'media', c.db.get('SELECT file f FROM media WHERE id=?', m.id)!.f));
  const r = await (await up(raw, 'again.png')).json();
  assert.equal(r.duplicate, true);
  assert.equal((await up(Buffer.from('<script>alert(1)</script>'), 'x.png')).status, 400);
  const sharp = (await import('sharp')).default,
    n = await (
      await up(
        await sharp({ create: { width: 90, height: 90, channels: 3, background: 'red' } })
          .jpeg()
          .toBuffer(),
        '../../evil.jpg',
      )
    ).json();
  assert.equal(n.media.rights, 'unknown');
  assert.equal(n.media.name, 'evil.jpg');
  const img = await fetch(`${s.url}/media/${n.media.id}`, { headers: { authorization: 'Bearer ' + key } });
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal((await fetch(`${s.url}/media/${n.media.id}`)).status, 401);
  await s.done();
});
test('images and video: shapes, cards, slideshow, captions; originals stay', async () => {
  const w = world(),
    a = await w.image('one'),
    b = await w.image('three');
  const r = await reshape(w.c, OWNER, a.id, '9:16', 'fit');
  assert.deepEqual([r.media.width, r.media.height, r.media.rights], [1080, 1920, 'owned']);
  const cards = await makeCards(w.c, OWNER, w.brand.id, [{ heading: 'Safe & <fast>', text: 'Five tips' }, { heading: 'Two' }]);
  assert.equal(cards.length, 2);
  assert.equal(cards[0]!.height, 1350);
  const v = await slideshow(w.c, OWNER, [a.id, b.id], '1:1', 1);
  assert.equal(v.media.kind, 'video');
  assert.ok(Math.abs(v.media.duration - 2) < 0.2, String(v.media.duration));
  const cap = await burnCaptions(w.c, OWNER, v.media.id, [{ start: 0, end: 1, text: "It's 100%: fine" }]);
  assert.equal(cap.duplicate, false);
  assert.equal(cap.media.parentId, v.media.id);
  const shape = await reshape(w.c, OWNER, v.media.id, '16:9', 'fit');
  assert.deepEqual([shape.media.width, shape.media.height], [1920, 1080]);
  assert.ok(existsSync(join(w.dir, 'media', w.c.db.get('SELECT file f FROM media WHERE id=?', a.id)!.f)));
  assert.equal(listMedia(w.c, OWNER, { brandId: w.brand.id, kind: 'video' }).length, 3);
  w.close();
});
test('private addresses are blocked', async () => {
  for (const ip of ['127.0.0.1', '10.1.1.1', '192.168.1.1', '169.254.169.254', '::1', '::ffff:10.0.0.1', '::ffff:7f00:1', 'fd00::1'])
    assert.ok(isPrivate(ip), ip);
  assert.ok(!isPrivate('1.1.1.1'));
  const w = world();
  w.c.allowPrivateHosts = false;
  for (const u of ['http://localhost/x', 'file:///c:/x', 'http://2130706433/', 'https://a:b@example.com'])
    await assert.rejects(assertPublicUrl(w.c, u), u);
  w.close();
});
test('research keeps observations, dates and sources, and refuses unsafe XML', async () => {
  let n = 0;
  const w = world({
    fetch: async () =>
      new Response(feed(n++ ? ['Security update for websites', 'Coffee prices'] : ['Security tips for small shops', 'Weather'])),
  });
  await addSource(w.c, OWNER, w.brand.id, 'feed', 'https://a.example/rss');
  await addSource(w.c, OWNER, w.brand.id, 'feed', 'https://b.example/rss');
  const o = opportunities(w.c, OWNER, w.brand.id);
  assert.equal(o[0]!.topic, 'security');
  assert.match(o[0]!.observation, /2 items from/);
  assert.match(o[0]!.assumption, /not been measured/);
  assert.equal(o[0]!.sources[0]!.publishedAt, '2027-01-04T06:00:00.000Z');
  assert.throws(() => parseFeed('<!DOCTYPE x [<!ENTITY a "b">]><rss/>'), /unsafe/);
  assert.throws(() => parseFeed('<html></html>'));
  assert.ok(overlap('one two three four five six', ['one two three four five six']) === 1);
  w.close();
});
test('the AI team: research to approval to publication, with assistant writing and one correction', async () => {
  const w = world(),
    acc = w.account('simulated');
  let r = await startRun(w.c, OWNER, w.brand.id, { topic: 'Backups' });
  assert.equal(r.status, 'waiting_ai');
  let t = claimTask(w.c, AI)!;
  assert.equal(t.kind, 'strategy');
  assert.equal(claimTask(w.c, { ...AI, name: 'second' }), null);
  assert.throws(() => submitTask(w.c, AI, t.id, { angle: 1 }), /resultSchema/);
  submitTask(w.c, AI, t.id, {
    angle: 'Make one today',
    audience: 'Shops',
    goal: 'Awareness',
    format: 'card',
    networks: ['bluesky', 'tiktok'],
  });
  await advanceRun(w.c, r.id);
  t = claimTask(w.c, AI)!;
  assert.equal(t.kind, 'copy');
  submitTask(w.c, AI, t.id, { title: 'Backups', body: 'cheap backups', hashtags: [] });
  await advanceRun(w.c, r.id);
  t = claimTask(w.c, AI)!;
  assert.match(JSON.stringify(t.input), /words to avoid/);
  submitTask(w.c, AI, t.id, { title: 'Backups', body: 'Copy your files today.', hashtags: ['backup'] });
  await advanceRun(w.c, r.id);
  r = getRun(w.c, OWNER, r.id);
  assert.equal(r.status, 'waiting_approval', r.message);
  const p = P.getPost(w.c, OWNER, r.postId);
  assert.equal(p.status, 'in_review');
  assert.equal(p.aiLabel, true);
  assert.equal(p.media.length, 1);
  assert.equal(p.plannedLocal, '2027-01-05T09:00');
  assert.throws(() => P.approvePost(w.c, system('ai-team'), p.id), /permission/);
  P.approvePost(w.c, OWNER, p.id, { scheduleAt: p.plannedLocal });
  w.pass(DAY);
  await publishTick(w.c);
  await advanceRun(w.c, r.id);
  r = getRun(w.c, OWNER, r.id);
  assert.equal(r.status, 'finished');
  assert.match(JSON.stringify(r.steps.at(-1)!.output), /nothing to measure/);
  assert.deepEqual(
    [...new Set(r.steps.map(s => s.agent))],
    ['manager', 'research', 'strategy', 'copy', 'production', 'quality', 'publishing', 'analytics'],
  );
  assert.ok(acc);
  w.close();
});
test('without an AI engine the team delivers a labelled outline that cannot be approved as it is', async () => {
  const w = world();
  w.account('simulated');
  setSetting(w.c, 'ai_engine', 'template');
  const r = await startRun(w.c, OWNER, w.brand.id, { topic: 'Tea' });
  assert.equal(r.status, 'needs_you');
  const p = P.getPost(w.c, OWNER, r.postId);
  assert.match(p.body, /not written by AI/);
  assert.throws(() => P.approvePost(w.c, OWNER, p.id));
  w.close();
});
test('analytics use only real results and stay silent without enough data', async () => {
  const w = world(),
    live = w.account('live'),
    sim = w.account('simulated'),
    p = P.createPost(w.c, OWNER, w.brand.id, { body: 'x', targets: [{ accountId: live }, { accountId: sim }] });
  P.approvePost(w.c, OWNER, p.id, { scheduleAt: '2027-01-04T10:00' });
  w.pass(HOUR);
  await publishTick(w.c);
  let a = analytics(w.c, OWNER, w.brand.id);
  assert.equal(a.posts.length, 1);
  assert.equal(a.posts[0]!.engagement, null);
  assert.equal(a.totals.likes, null);
  await collectMetrics(w.c, w.brand.id);
  a = analytics(w.c, OWNER, w.brand.id);
  assert.deepEqual(a.totals.likes, { value: 7, posts: 1 });
  assert.equal(a.totals.views, null);
  assert.equal(a.accounts[0]!.followers, 100);
  assert.match(a.posts[0]!.source!, /API/);
  assert.deepEqual(learn(w.c, w.brand.id).added, []);
  const simT = P.getPost(w.c, OWNER, p.id).targets.find(t => t.simulated)!;
  assert.throws(() => recordMetrics(w.c, OWNER, { targetId: simT.id, values: [{ name: 'likes', value: 5 }] }), /really published/);
  w.close();
});
test('inbox: keyword makes one draft per person, only the owner sends, never twice', async () => {
  const w = world();
  w.account('live');
  addRule(w.c, OWNER, w.brand.id, 'price', 'See our site');
  assert.equal((await syncInbox(w.c, w.brand.id)).added, 2);
  await syncInbox(w.c, w.brand.id);
  const l = listInbox(w.c, OWNER, w.brand.id);
  assert.equal(l.length, 2);
  assert.equal(l.filter(m => m.status === 'draft_ready').length, 1);
  await assert.rejects(sendReply(w.c, AI, l[0]!.id, 'x'), /permission/);
  assert.equal((await sendReply(w.c, OWNER, l[0]!.id, 'Hi')).status, 'replied');
  await assert.rejects(sendReply(w.c, OWNER, l[0]!.id, 'Hi'), /already/);
  w.close();
});
test('credentials are encrypted, checked first and erased on removal', async () => {
  const w = world();
  await assert.rejects(connectLive(w.c, OWNER, w.brand.id, 'bluesky', { identifier: 'me', appPassword: 'bad' }), /did not accept/);
  await assert.rejects(connectLive(w.c, OWNER, w.brand.id, 'x', {}), /not built/);
  const a = await connectLive(w.c, OWNER, w.brand.id, 'bluesky', { identifier: 'me', appPassword: 'super-secret-1' }),
    row = w.c.db.get('SELECT * FROM accounts WHERE id=?', a.id)!;
  assert.ok(!JSON.stringify(row).includes('super-secret-1'));
  assert.ok(!JSON.stringify(a).includes('secret'));
  assert.throws(() => w.c.vault.open(row.credentials, 'account:other'));
  removeAccount(w.c, OWNER, a.id);
  assert.equal(w.c.db.get('SELECT credentials c FROM accounts WHERE id=?', a.id)!.c, null);
  w.close();
});
test('automations report failures instead of hiding them', async () => {
  const w = world();
  const x = addAutomation(w.c, OWNER, w.brand.id, 'content_run', '', { type: 'daily', time: '08:00' });
  assert.equal(x.nextRunAt, '2027-01-05T07:00:00.000Z');
  const r = await runAutomation(w.c, OWNER, x.id);
  assert.equal(r.lastStatus, 'failed');
  assert.ok(w.c.db.get('SELECT 1 x FROM alerts WHERE key=?', 'automation:' + x.id));
  w.close();
});
test('backup and restore bring everything back and keep the old data', async () => {
  const w = world();
  await w.image('keep');
  const out = mkdtempSync(join(tmpdir(), 'smm-bak-')),
    b = fullBackup(w.dir, out);
  w.c.db.run("UPDATE brands SET name='Changed'");
  w.c.db.close();
  const old = restore(b, w.dir)!;
  assert.ok(existsSync(join(old, 'app.db')));
  const { Db } = await import('../server/db.ts'),
    d = new Db(join(w.dir, 'app.db'));
  assert.equal(d.get('SELECT name n FROM brands')!.n, 'Test');
  assert.equal(d.get("SELECT value v FROM settings WHERE key='restored'")!.v, 'yes');
  assert.throws(() => d.run('DELETE FROM audit'), /cannot be changed/);
  d.close();
  writeFileSync(join(out, 'done'), '');
});
test('the dashboard is served, also after an update while the app runs', async () => {
  const w = world(),
    web = mkdtempSync(join(tmpdir(), 'smm-web-'));
  writeFileSync(join(web, 'index.html'), '<title>v1</title>');
  const app = createApp(w.c, { webDir: web });
  const home = await app.inject('/');
  assert.equal(home.statusCode, 200);
  assert.equal(home.headers['cache-control'], 'no-cache');
  assert.match(home.headers['content-security-policy'] as string, /default-src 'self'/);
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(web, 'assets'));
  writeFileSync(join(web, 'assets', 'new.js'), '1');
  const js = await app.inject('/assets/new.js');
  assert.equal(js.statusCode, 200);
  assert.match(js.headers['cache-control'] as string, /immutable/);
  assert.equal((await app.inject('/calendar')).body, '<title>v1</title>');
  assert.equal((await app.inject('/assets/gone.js')).statusCode, 404);
  for (const u of ['/../package.json', '/%2e%2e/package.json', '/..%5cpackage.json']) assert.ok((await app.inject(u)).statusCode >= 400, u);
  await app.close();
  w.close();
});
