// Every test here is a weakness that a fresh reviewer found on 29 December 2026.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { fullBackup, listBackups } from '../server/backup.ts';
import { connectLive, listAccounts } from '../server/brands.ts';
import { emit, OWNER, setSetting } from '../server/core.ts';
import { addHook, hookTick } from '../server/hooks.ts';
import { importFile, smaller } from '../server/media.ts';
import { adapter as mastodon } from '../server/networks/mastodon.ts';
import { NetworkError } from '../server/networks/types.ts';
import { adapter as wordpress } from '../server/networks/wordpress.ts';
import { approvePost, checkPost, createPost, deletePost, getPost, updatePost } from '../server/posts.ts';
import { holdAfterRestore, publishTick, resolveTarget } from '../server/publisher.ts';
import { leads, releaseLead, takeLead } from '../server/worker.ts';
import { DAY, HOUR, MIN, world } from './helpers.ts';

type W = ReturnType<typeof world>;
const ready = (w: W, id: string, at = '2027-01-04T10:00', more = {}) => {
  const p = createPost(w.c, OWNER, w.brand.id, { title: 'T', body: 'Hello', targets: [{ accountId: id }], ...more });
  return approvePost(w.c, OWNER, p.id, { scheduleAt: at });
};
const get = (w: W, id: string) => getPost(w.c, OWNER, id),
  first = (w: W, id: string) => get(w, id).targets[0]!;
const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });

test('two sites with the same user number stay two accounts, and an approved post goes to its own site', async () => {
  const made: string[] = [],
    w = world({
      fetch: async (url, i) => {
        const u = new URL(url);
        if (u.pathname.endsWith('/users/me')) return json({ id: 1, slug: 'admin', name: 'Admin' });
        if (i?.method === 'POST') {
          made.push(u.host);
          return json({ id: 55, status: 'publish', link: `https://${u.host}/?p=55` });
        }
        return u.pathname.endsWith('/posts') ? json([]) : json({ id: 55, status: 'publish' });
      },
    });
  w.c.adapters.wordpress = wordpress;
  const sign = (host: string) => ({ siteUrl: 'https://' + host, username: 'admin', appPassword: 'p' });
  const a = await connectLive(w.c, OWNER, w.brand.id, 'wordpress', sign('site-a.example'));
  const p = ready(w, a.id);
  const b = await connectLive(w.c, OWNER, w.brand.id, 'wordpress', sign('site-b.example'));
  assert.notEqual(a.id, b.id);
  assert.deepEqual(
    listAccounts(w.c, OWNER, w.brand.id).map(x => x.handle),
    ['admin on site-a.example', 'admin on site-b.example'],
  );
  await assert.rejects(connectLive(w.c, OWNER, w.brand.id, 'wordpress', sign('site-b.example'), a.id), /different account/);
  assert.equal((await connectLive(w.c, OWNER, w.brand.id, 'wordpress', sign('SITE-A.example/'), a.id)).id, a.id);
  w.pass(HOUR);
  await publishTick(w.c);
  assert.deepEqual(made, ['site-a.example']);
  assert.equal(first(w, p.id).url, 'https://site-a.example/?p=55');
  const ids = await Promise.all(
    ['one.example', 'two.example'].map(h =>
      mastodon.verify({ instanceUrl: 'https://' + h, accessToken: 't' }, async () => json({ id: '7', username: 'me' })),
    ),
  );
  assert.notEqual(ids[0]!.remoteAccountId, ids[1]!.remoteAccountId);
  w.close();
});
test('a missed post can get a new time on its page, or in the editor', async () => {
  const w = world(),
    a = w.account('live'),
    p = ready(w, a),
    q = ready(w, a, '2027-01-04T10:01');
  w.pass(DAY);
  await publishTick(w.c);
  assert.equal(first(w, p.id).status, 'missed');
  resolveTarget(w.c, OWNER, first(w, p.id).id, 'send_again', { at: '2027-01-06T09:00' });
  assert.equal(get(w, p.id).scheduledLocal, '2027-01-06T09:00');
  assert.equal(get(w, p.id).status, 'scheduled');
  const r = updatePost(w.c, OWNER, q.id, { plannedAt: '2027-01-06T11:00' });
  assert.deepEqual([r.status, r.scheduledLocal, r.plannedLocal], ['draft', null, '2027-01-06T11:00']);
  approvePost(w.c, OWNER, q.id, { scheduleAt: '2027-01-06T11:00' });
  await publishTick(w.c);
  assert.equal(w.sent.length, 0);
  w.set('2027-01-06T10:01:00Z');
  setSetting(w.c, 'publishing_paused', 'no');
  await publishTick(w.c);
  assert.equal(w.sent.length, 1, 'the first is two hours late by now');
  w.close();
});
test('a failed post can be approved again without changing its text; a sent one cannot', async () => {
  const w = world(),
    p = ready(w, w.account('live'));
  w.fail.push(new NetworkError('permanent', 'refused'));
  w.pass(HOUR);
  await publishTick(w.c);
  assert.equal(get(w, p.id).status, 'failed');
  approvePost(w.c, OWNER, p.id, { scheduleAt: '2027-01-04T12:00' });
  w.pass(2 * HOUR);
  await publishTick(w.c);
  assert.equal(get(w, p.id).status, 'published');
  assert.equal(w.sent.length, 1);
  assert.throws(() => approvePost(w.c, OWNER, p.id), /not waiting/);
  w.close();
});
test('after a restore a future post can keep its date instead of being sent at once', async () => {
  const w = world(),
    p = ready(w, w.account('live'), '2027-01-25T09:00');
  holdAfterRestore(w.c);
  setSetting(w.c, 'publishing_paused', 'no');
  resolveTarget(w.c, OWNER, first(w, p.id).id, 'send_again', { at: '2027-01-25T09:00' });
  await publishTick(w.c);
  assert.equal(w.sent.length, 0);
  w.set('2027-01-25T08:01:00Z');
  await publishTick(w.c);
  assert.equal(w.sent.length, 1);
  w.close();
});
test('a new time respects the daily limit and the switch for real publishing', async () => {
  const w = world(),
    a = w.account('live');
  for (let i = 0; i < 5; i++) ready(w, a, '2027-01-06T1' + i + ':00');
  const p = ready(w, a, '2027-01-04T10:00');
  w.pass(DAY);
  await publishTick(w.c);
  const id = first(w, p.id).id;
  assert.throws(() => resolveTarget(w.c, OWNER, id, 'send_again', { at: '2027-01-06T18:00' }), /daily limit/);
  setSetting(w.c, 'live_publishing', 'off');
  assert.throws(() => resolveTarget(w.c, OWNER, id, 'send_again'), /switched off/);
  w.close();
});
test('retries never send a post more than 30 minutes after its planned time', async () => {
  const w = world(),
    a = w.account('live'),
    p = ready(w, a);
  w.fail.push(new NetworkError('rate', 'Too many requests.', 3600));
  w.pass(HOUR);
  await publishTick(w.c);
  assert.equal(first(w, p.id).status, 'missed');
  assert.match(first(w, p.id).error, /Nothing was sent/);
  for (let i = 0; i < 4; i++) {
    w.pass(HOUR);
    await publishTick(w.c);
  }
  assert.equal(w.sent.length, 0);
  const q = ready(w, a, '2027-01-04T15:00');
  w.set('2027-01-04T14:00:00Z');
  w.fail.push(new NetworkError('rate', 'Wait.', 20 * 60));
  await publishTick(w.c);
  assert.equal(first(w, q.id).status, 'scheduled');
  w.pass(20 * MIN);
  await publishTick(w.c);
  assert.equal(w.sent.length, 1, 'a retry within half an hour still goes out');
  const r = ready(w, a, '2027-01-04T16:00');
  w.set('2027-01-04T15:00:00Z');
  w.fail.push(new NetworkError('rate', 'Wait.', 20 * 60));
  await publishTick(w.c);
  w.pass(31 * MIN);
  await publishTick(w.c);
  assert.equal(first(w, r.id).status, 'missed', 'late counts from the planned time, not from the retry');
  assert.equal(w.sent.length, 1);
  w.close();
});
test('a file that the network refuses stops the approval, and a smaller copy solves it', async () => {
  const w = world(),
    a = w.account('live'),
    f = join(w.dir, 'big.png'),
    n = 1500;
  await sharp(Buffer.from(Uint8Array.from({ length: n * n * 3 }, (_, i) => (i * 7919 + (i >> 3) * 31) % 256)), {
    raw: { width: n, height: n, channels: 3 },
  })
    .png({ compressionLevel: 0 })
    .toFile(f);
  const big = (await importFile(w.c, OWNER, w.brand.id, f, { name: 'big.png', rights: 'owned', alt: 'x' })).media;
  assert.ok(big.bytes > 2_000_000);
  const p = createPost(w.c, OWNER, w.brand.id, { body: 'x', targets: [{ accountId: a }], mediaIds: [big.id] });
  const c = checkPost(w.c, OWNER, p.id);
  assert.equal(c.ok, false);
  assert.match(c.issues.find(i => i.code === 'file')!.message, /at most 2 MB.*Make a smaller copy/);
  assert.throws(() => approvePost(w.c, OWNER, p.id), /cannot be approved/);
  const s = (await smaller(w.c, OWNER, big.id)).media;
  assert.ok(s.bytes <= 2_000_000);
  assert.equal(s.mime, 'image/jpeg');
  assert.equal(s.rights, 'owned');
  assert.equal(s.width, s.height);
  updatePost(w.c, OWNER, p.id, { mediaIds: [s.id] });
  assert.equal(checkPost(w.c, OWNER, p.id).ok, true);
  w.c.db.update('media', s.id, { kind: 'video', mime: 'video/quicktime' });
  assert.match(
    checkPost(w.c, OWNER, p.id)
      .issues.map(i => i.message)
      .join(),
    /only MP4/,
  );
  w.close();
});
test('a refused post can be closed or deleted; one that may have been sent keeps its history', async () => {
  const w = world(),
    a = w.account('live'),
    p = ready(w, a),
    q = ready(w, a, '2027-01-04T10:01');
  w.fail.push(new NetworkError('permanent', 'refused'), new NetworkError('ambiguous', '?'));
  w.pass(HOUR + 2 * MIN);
  await publishTick(w.c);
  assert.equal(get(w, q.id).status, 'needs_check');
  for (const x of [p, q]) {
    resolveTarget(w.c, OWNER, first(w, x.id).id, 'give_up');
    assert.equal(get(w, x.id).status, 'closed');
  }
  assert.throws(() => deletePost(w.c, OWNER, q.id), /may have been sent/);
  assert.deepEqual(deletePost(w.c, OWNER, p.id), { deleted: true });
  w.close();
});
test('a new start takes over the background work at once', () => {
  const w = world();
  assert.equal(takeLead(w.c, 'old'), true);
  assert.equal(takeLead(w.c, 'new'), false);
  assert.equal(takeLead(w.c, 'new', true), true);
  assert.equal(takeLead(w.c, 'old'), false);
  assert.equal(leads(w.c, 'old'), false);
  releaseLead(w.c, 'old');
  assert.equal(leads(w.c, 'new'), true);
  releaseLead(w.c, 'new');
  assert.equal(takeLead(w.c, 'third'), true);
  w.close();
});
test('a program gets events in order, also when one happens while an older one waits', async () => {
  const got: string[] = [];
  let ok = false;
  const w = world({
    fetch: async (_u, i) => {
      if (ok) got.push(JSON.parse(i!.body as string).data.message);
      return new Response('', { status: ok ? 200 : 500 });
    },
  });
  await addHook(w.c, OWNER, w.brand.id, { name: 'P', kind: 'json', url: 'https://example.com/x', events: ['message'] });
  emit(w.c, w.brand.id, 'message', 'old');
  await hookTick(w.c);
  w.pass(MIN);
  await hookTick(w.c);
  ok = true;
  w.pass(10e3);
  emit(w.c, w.brand.id, 'message', 'new');
  await hookTick(w.c);
  assert.deepEqual(got, []);
  w.pass(4 * MIN);
  await hookTick(w.c);
  assert.deepEqual(got, ['old', 'new']);
  w.close();
});
test('a backup can be put back by choosing a number', () => {
  const w = world(),
    out = mkdtempSync(join(tmpdir(), 'smm-bak-'));
  w.c.db.run("UPDATE brands SET name='Before'");
  fullBackup(w.dir, out, new Date('2027-01-02T08:00:00Z'));
  w.c.db.run("UPDATE brands SET name='After'");
  w.c.db.close();
  writeFileSync(join(out, 'note.txt'), 'x');
  assert.deepEqual(
    listBackups(w.dir, out).map(b => b.full),
    [true],
  );
  const go = (input: string) =>
    spawnSync(process.execPath, ['server/backup.ts', '--choose'], {
      input,
      encoding: 'utf8',
      timeout: 60e3,
      env: { ...process.env, SMM_DATA: w.dir, SMM_BACKUPS: out, PORT: '4' },
    });
  for (const no of ['\n', '9\n', '1\nno\n']) assert.match(go(no).stdout, /Nothing was changed/);
  const r = go('1\nyes\n');
  assert.match(r.stdout, /2 January 2027/);
  assert.match(r.stdout, /Restored/, r.stderr);
  const v = world({ dir: w.dir });
  assert.ok(v.c.db.get("SELECT 1 x FROM brands WHERE name='Before'"));
  v.close();
  const parent = join(w.dir, '..'),
    base = w.dir.split(/[\\/]/).at(-1)!;
  for (const d of readdirSync(parent))
    if (d.startsWith(base + '-before-restore')) rmSync(join(parent, d), { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
  assert.equal(existsSync(out), false);
});
