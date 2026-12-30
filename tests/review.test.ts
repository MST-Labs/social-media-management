// One test for every confirmed finding of the independent reviews of 29 December 2026.

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { claimTask, submitTask } from '../server/agents/ai.ts';
import { advanceRun, getRun, startRun, teamTick } from '../server/agents/team.ts';
import { createApp } from '../server/app.ts';
import { addAutomation, runAutomation } from '../server/automations.ts';
import { dailyBackup, fullBackup, restore } from '../server/backup.ts';
import { updateAccount } from '../server/brands.ts';
import { type Actor, OWNER, setSetting } from '../server/core.ts';
import { Db, newId } from '../server/db.ts';
import { closeMessage, draftReply, listInbox, recoverInbox, sendReply, syncInbox } from '../server/inbox.ts';
import { collectMetrics } from '../server/insights.ts';
import { deleteMedia, updateMedia } from '../server/media.ts';
import { NetworkError } from '../server/networks/types.ts';
import { OPS } from '../server/ops.ts';
import * as P from '../server/posts.ts';
import { publishTick, resolveTarget } from '../server/publisher.ts';
import { isPrivate } from '../server/safe-url.ts';
import { setPassword } from '../server/set-password.ts';
import { checkPassword } from '../server/vault.ts';
import { changes, fromPost } from '../web/src/draft.ts';
import { DAY, HOUR, MIN, world } from './helpers.ts';

type W = ReturnType<typeof world>;
const AI: Actor = { kind: 'token', name: 'claude', scopes: ['read', 'draft'] };
const ready = (w: W, acc: string[], at = '2027-01-04T10:00', x: P.PostInput = {}) => {
  const p = P.createPost(w.c, OWNER, w.brand.id, { body: 'Hello world', targets: acc.map(accountId => ({ accountId })), ...x });
  return P.approvePost(w.c, OWNER, p.id, { scheduleAt: at });
};
const get = (w: W, id: string) => P.getPost(w.c, OWNER, id);
const again = (p: P.PostView): P.PostInput => ({
  title: p.title,
  body: p.body,
  hashtags: p.hashtags,
  link: p.link,
  targets: p.targets.map(t => ({ accountId: t.accountId, text: t.text })),
  mediaIds: p.media.map(m => m.id),
  recurrence: p.recurrence,
});
const op = (w: W, a: Actor, name: string, i: object) => {
  const o = OPS.find(x => x.name === name)!;
  return o.run(w.c, a, o.input.parse(i));
};

test('saving a scheduled post without changes keeps it on its way', async () => {
  const w = world(),
    p = ready(w, [w.account('live')]);
  P.updatePost(w.c, OWNER, p.id, { ...again(p), plannedAt: p.scheduledLocal });
  assert.equal(get(w, p.id).status, 'scheduled');
  w.pass(HOUR);
  await publishTick(w.c);
  assert.equal(w.sent.length, 1);
  w.close();
});
test('changing only the date in the editor moves the scheduled post; clearing it takes it off the calendar', async () => {
  const w = world(),
    p = ready(w, [w.account('live')]);
  P.updatePost(w.c, OWNER, p.id, { ...again(p), plannedAt: '2027-01-04T12:00' });
  assert.equal(get(w, p.id).scheduledLocal, '2027-01-04T12:00');
  w.pass(HOUR);
  await publishTick(w.c);
  assert.equal(w.sent.length, 0);
  w.pass(2 * HOUR);
  await publishTick(w.c);
  assert.equal(w.sent.length, 1);
  const q = ready(w, [w.account('live')], '2027-01-05T10:00');
  P.updatePost(w.c, OWNER, q.id, { ...again(q), plannedAt: null });
  assert.equal(get(w, q.id).status, 'approved');
  w.close();
});
test('the owner can only approve the version that was on the screen', () => {
  const w = world(),
    p = P.createPost(w.c, OWNER, w.brand.id, { body: 'Seen', targets: [{ accountId: w.account('simulated') }] }),
    seen = p.contentHash;
  P.updatePost(w.c, AI, p.id, { body: 'Swapped' });
  assert.throws(() => op(w, OWNER, 'post_approve', { id: p.id, contentHash: seen }), /changed/);
  assert.throws(() => op(w, OWNER, 'post_approve', { id: p.id }));
  assert.equal((op(w, OWNER, 'post_approve', { id: p.id, contentHash: get(w, p.id).contentHash }) as P.PostView).status, 'approved');
  w.close();
});
test('saving an old copy does not overwrite newer text', () => {
  const w = world(),
    p = P.createPost(w.c, OWNER, w.brand.id, { body: 'A' });
  P.updatePost(w.c, AI, p.id, { body: 'B' });
  assert.throws(() => op(w, OWNER, 'post_update', { id: p.id, body: 'C', ifHash: p.contentHash }), /changed/);
  assert.equal(get(w, p.id).body, 'B');
  w.close();
});
test('a drafting connection cannot change or delete an approved or scheduled post', () => {
  const w = world(),
    p = ready(w, [w.account('simulated')]);
  assert.throws(() => P.updatePost(w.c, AI, p.id, { body: 'x' }), /approved/);
  assert.throws(() => P.deletePost(w.c, AI, p.id), /approved/);
  assert.equal(get(w, p.id).status, 'scheduled');
  w.close();
});
test('a connection cannot remove the AI mark, touch ownership facts, or change a file in an approved post', async () => {
  const w = world(),
    m = await w.image();
  for (const i of [{ aiGenerated: false }, { rightsOwner: 'x' }, { rightsNote: 'x' }, { sourceUrl: 'https://x.example' }])
    assert.throws(() => updateMedia(w.c, AI, m.id, i), /Only the owner/);
  updateMedia(w.c, AI, m.id, { alt: 'better' });
  const p = ready(w, [w.account('simulated')], '2027-01-04T10:00', { mediaIds: [m.id] });
  assert.throws(() => updateMedia(w.c, AI, m.id, { alt: 'swapped' }), /approved/);
  assert.throws(() => deleteMedia(w.c, AI, m.id));
  assert.equal(get(w, p.id).status, 'scheduled');
  updateMedia(w.c, OWNER, m.id, { aiGenerated: true });
  assert.equal(get(w, p.id).status, 'draft');
  assert.ok(w.c.db.get('SELECT 1 x FROM alerts WHERE key=?', 'reapprove:' + p.id));
  w.close();
});
test('one date of a repeating post can be moved, edited and planned again without breaking the series', async () => {
  const w = world();
  ready(w, [w.account('live')], '2027-01-04T10:00', { recurrence: { unit: 'day', every: 1, until: '2027-01-08' } });
  w.pass(HOUR);
  await publishTick(w.c);
  const next = () => w.c.db.get("SELECT id, occurrence n FROM posts WHERE status='scheduled'")!;
  let n = next();
  assert.equal(n.n, 1);
  P.schedulePost(w.c, OWNER, n.id, '2027-01-05T15:00');
  w.set('2027-01-05T14:00:00Z');
  await publishTick(w.c);
  assert.equal(w.sent.length, 2);
  n = next();
  assert.equal(get(w, n.id).scheduledLocal, '2027-01-06T10:00');
  P.updatePost(w.c, OWNER, n.id, { body: 'New text' });
  P.approvePost(w.c, OWNER, n.id, { scheduleAt: '2027-01-06T10:00' });
  w.set('2027-01-06T09:00:00Z');
  await publishTick(w.c);
  assert.equal(w.sent.at(-1)!.text.startsWith('New text'), true);
  assert.equal(get(w, next().id).scheduledLocal, '2027-01-07T10:00');
  w.close();
});
test('a paused account does not hold up the others', async () => {
  const w = world(),
    slow = w.account('live'),
    ok = w.account('live');
  updateAccount(w.c, OWNER, slow, { dailyLimit: 50 });
  for (let i = 0; i < 22; i++) ready(w, [slow]);
  const p = ready(w, [ok], '2027-01-04T10:05');
  updateAccount(w.c, OWNER, slow, { paused: true });
  w.pass(HOUR + 6 * MIN);
  await publishTick(w.c);
  assert.equal(get(w, p.id).status, 'published');
  assert.equal(w.sent.length, 1);
  w.close();
});
test('a retry that is days late is held back too', async () => {
  const w = world(),
    p = ready(w, [w.account('live')]);
  w.fail.push(new NetworkError('transient', 'offline'));
  w.pass(HOUR);
  await publishTick(w.c);
  w.pass(3 * DAY);
  await publishTick(w.c);
  assert.equal(w.sent.length, 0);
  assert.equal(get(w, p.id).targets[0]!.status, 'missed');
  w.close();
});
test('a practice success does not make a failed real post look published', async () => {
  const w = world(),
    p = ready(w, [w.account('live'), w.account('simulated')]);
  w.fail.push(new NetworkError('permanent', 'refused'));
  w.pass(HOUR);
  await publishTick(w.c);
  assert.equal(get(w, p.id).status, 'failed');
  assert.equal(get(w, p.id).publishedAt, null);
  w.close();
});
test('waiting retries can be stopped', async () => {
  const w = world(),
    p = ready(w, [w.account('live'), w.account('live')]);
  w.fail.push(new NetworkError('permanent', 'refused'), new NetworkError('transient', 'offline'));
  w.pass(HOUR);
  await publishTick(w.c);
  const t = get(w, p.id).targets.find(x => x.status === 'scheduled')!;
  resolveTarget(w.c, OWNER, t.id, 'give_up');
  assert.equal(get(w, p.id).status, 'failed');
  w.close();
});
test('a missing file is a clear failure, not a doubt', async () => {
  const w = world(),
    m = await w.image(),
    p = ready(w, [w.account('live')], '2027-01-04T10:00', { mediaIds: [m.id] });
  rmSync(join(w.dir, 'media', w.c.db.get('SELECT file f FROM media WHERE id=?', m.id)!.f));
  w.pass(HOUR);
  await publishTick(w.c);
  assert.equal(get(w, p.id).status, 'failed');
  assert.match(get(w, p.id).targets[0]!.error, /missing/);
  w.close();
});
test('one deleted post does not stop the numbers of the others', async () => {
  const w = world(),
    a = w.account('live'),
    p = ready(w, [a]),
    q = ready(w, [a], '2027-01-04T10:01');
  w.pass(HOUR + 2 * MIN);
  await publishTick(w.c);
  const ad = w.c.adapters.bluesky!,
    gone = get(w, q.id).targets[0]!.remoteId;
  ad.postMetrics = async (_c, id) => {
    if (id === gone) throw new NetworkError('permanent', 'not found');
    return [{ name: 'likes', value: 3 }];
  };
  ad.confirm = async (_c, id) => id !== gone;
  const r = await collectMetrics(w.c, w.brand.id);
  assert.equal(r.posts, 1);
  assert.ok(w.c.db.get('SELECT 1 x FROM metrics WHERE target_id=?', get(w, p.id).targets[0]!.id));
  assert.match(get(w, q.id).targets[0]!.error, /no longer be found/);
  w.close();
});
test('accounts that must be reconnected are named, not skipped', async () => {
  const w = world(),
    a = w.account('live');
  w.c.db.update('accounts', a, { status: 'needs_reconnect' });
  assert.match((await syncInbox(w.c, w.brand.id)).failed.join(), /reconnect/);
  assert.match((await collectMetrics(w.c, w.brand.id)).failed.join(), /reconnect/);
  w.close();
});
test('a reply that was interrupted asks for a check and is never drafted over', async () => {
  const w = world();
  w.account('live');
  await syncInbox(w.c, w.brand.id);
  const m = listInbox(w.c, OWNER, w.brand.id)[0]!;
  w.c.db.update('inbox', m.id, { status: 'sending' });
  recoverInbox(w.c);
  assert.equal(listInbox(w.c, OWNER, w.brand.id).find(x => x.id === m.id)!.status, 'check');
  assert.ok(w.c.db.get('SELECT 1 x FROM alerts WHERE key=?', 'reply:' + m.id));
  await assert.rejects(sendReply(w.c, OWNER, m.id, 'again'), /already/);
  closeMessage(w.c, OWNER, m.id);
  assert.throws(() => draftReply(w.c, AI, m.id, 'again'), /already/);
  w.close();
});
test('the AI team does not overwrite a post that the owner took over', async () => {
  const w = world();
  w.account('simulated');
  const r = await startRun(w.c, OWNER, w.brand.id, { topic: 'Backups' });
  submitTask(w.c, AI, claimTask(w.c, AI)!.id, { angle: 'a', audience: 'b', goal: 'c', format: 'text', networks: [] });
  await advanceRun(w.c, r.id);
  submitTask(w.c, AI, claimTask(w.c, AI)!.id, { title: 'T', body: 'cheap words', hashtags: [] });
  await advanceRun(w.c, r.id);
  const id = getRun(w.c, OWNER, r.id).postId;
  P.updatePost(w.c, OWNER, id, { body: 'My own text' });
  P.approvePost(w.c, OWNER, id, { scheduleAt: '2027-01-05T09:00' });
  submitTask(w.c, AI, claimTask(w.c, AI)!.id, { title: 'T', body: 'Second try', hashtags: [] });
  await advanceRun(w.c, r.id);
  assert.equal(get(w, id).body, 'My own text');
  assert.equal(get(w, id).status, 'scheduled');
  assert.notEqual(getRun(w.c, OWNER, r.id).status, 'failed');
  w.close();
});
test('many waiting runs do not block a new one, and a step that was cut off is done again', async () => {
  const w = world();
  w.account('simulated');
  setSetting(w.c, 'ai_engine', 'template');
  for (let i = 0; i < 51; i++)
    w.c.db.insert('agent_runs', {
      id: newId(),
      brand_id: w.brand.id,
      status: 'needs_you',
      config: '{}',
      post_id: 'x',
      started_by: 'o',
      created_at: '2027-01-01',
      updated_at: '2027-01-01',
    });
  const id = newId(),
    at = w.c.now().toISOString();
  w.c.db.insert('agent_runs', {
    id,
    brand_id: w.brand.id,
    status: 'running',
    config: '{"topic":"Tea"}',
    started_by: 'o',
    created_at: at,
    updated_at: at,
  });
  const step = (agent: string, seq: number, output: object | null) =>
    w.c.db.insert('agent_steps', {
      id: newId(),
      run_id: id,
      seq,
      agent,
      status: output ? 'done' : 'running',
      engine: 'template',
      input: '{}',
      output: output && JSON.stringify(output),
      started_at: at,
      finished_at: output ? at : null,
    });
  step('manager', 1, {});
  step('research', 2, { chosen: { topic: 'Tea', observation: '', assumption: '', sources: [] } });
  step('strategy', 3, { angle: 'a', audience: 'b', goal: 'c', format: 'text', networks: [] });
  step('copy', 4, { title: 'Tea', body: 'About tea [x]', hashtags: [], variants: [], slides: [] });
  step('production', 5, null);
  await teamTick(w.c);
  assert.equal(getRun(w.c, OWNER, id).status, 'needs_you', getRun(w.c, OWNER, id).message);
  w.close();
});
test('an automation whose runs all failed does not say it works', async () => {
  const w = world({
    fetch: async () =>
      new Response(
        `<rss version="2.0"><channel><title>N</title><item><title>One</title><link>https://n.example/1</link><guid>1</guid></item></channel></rss>`,
      ),
  });
  w.c.db.insert('sources', { id: newId(), brand_id: w.brand.id, kind: 'feed', url: 'https://n.example/rss', name: 'N', created_at: 'x' });
  const x = addAutomation(w.c, OWNER, w.brand.id, 'feed_drafts', '', { type: 'daily', time: '08:00' });
  w.pass(MIN);
  assert.equal((await runAutomation(w.c, OWNER, x.id)).lastStatus, 'failed');
  w.close();
});
test('a damaged daily backup never counts as a backup', () => {
  const w = world(),
    dir = join(w.dir, 'daily-backups');
  dailyBackup(w.c);
  assert.deepEqual(readdirSync(dir), ['2027-01-04.db']);
  w.pass(DAY);
  w.c.db.close();
  writeFileSync(join(w.dir, 'app.db'), 'x'.repeat(5000));
  for (const x of ['-wal', '-shm']) rmSync(join(w.dir, 'app.db' + x), { force: true });
  assert.throws(() => dailyBackup(w.c));
  assert.deepEqual(
    readdirSync(dir).filter(n => n.endsWith('.db')),
    ['2027-01-04.db'],
  );
  rmSync(w.dir, { recursive: true, force: true });
});
test('a restore signs everyone out and stops old connections; a daily file can be restored too', async () => {
  const w = world();
  await w.image('keep');
  w.c.db.insert('api_tokens', { id: newId(), name: 'old', hash: 'h', scopes: '["read"]', created_at: 'x' });
  w.c.db.insert('sessions', { id_hash: 's', created_at: 'x', expires_at: '2099' });
  dailyBackup(w.c);
  const out = mkdtempSync(join(tmpdir(), 'smm-bak-')),
    full = fullBackup(w.dir, out);
  w.c.db.close();
  const look = () => {
    const d = new Db(join(w.dir, 'app.db'));
    assert.equal(d.get('SELECT COUNT(*) n FROM sessions')!.n, 0);
    assert.equal(d.get('SELECT COUNT(*) n FROM api_tokens WHERE revoked_at IS NULL')!.n, 0);
    d.close();
    assert.ok(readdirSync(join(w.dir, 'media')).length > 0);
  };
  restore(full, w.dir, new Date('2027-01-05T00:00:00Z'));
  look();
  const old = restore(
    join(w.dir + '-before-restore-2027-01-05T00-00-00', 'daily-backups', '2027-01-04.db'),
    w.dir,
    new Date('2027-01-06T00:00:00Z'),
  );
  look();
  assert.ok(existsSync(old!));
});
test('a new password replaces the old one and signs every browser out', () => {
  const w = world();
  w.c.db.insert('sessions', { id_hash: 's', created_at: 'x', expires_at: '2099' });
  assert.throws(() => setPassword(w.dir, 'short'), /12/);
  setPassword(w.dir, 'first long password');
  setPassword(w.dir, 'second long password');
  const h = w.c.db.get('SELECT pass_hash h FROM owner')!.h;
  assert.ok(checkPassword('second long password', h));
  assert.ok(!checkPassword('first long password', h));
  assert.equal(w.c.db.get('SELECT COUNT(*) n FROM sessions')!.n, 0);
  w.close();
});
test('first setup is refused through a proxy, and https adds a Secure cookie', async () => {
  const w = world(),
    app = createApp(w.c, { webDir: '/none', https: true }),
    payload = { password: 'a long test password' };
  assert.equal(
    (await app.inject({ method: 'POST', url: '/api/setup', payload, headers: { 'x-forwarded-for': '8.8.8.8' } })).statusCode,
    403,
  );
  const r = await app.inject({ method: 'POST', url: '/api/setup', payload });
  assert.match(r.headers['set-cookie'] as string, /Secure/);
  await app.close();
  w.close();
});
test('more private address forms are blocked', () => {
  for (const ip of ['fec0::1', '64:ff9b:1::a00:1', '::7f00:1', '::127.0.0.1']) assert.ok(isPrivate(ip), ip);
  assert.ok(!isPrivate('2606:4700::1111'));
});
test('the local model cannot be chosen without its name', () => {
  const w = world();
  assert.throws(() => op(w, OWNER, 'settings_set', { aiEngine: 'local' }), /name/);
  w.close();
});
// Second review, same day.
const daily = { recurrence: { unit: 'day' as const, every: 1, until: '2027-01-20' } };
const series = (w: W) =>
  w.c.db.all('SELECT * FROM posts ORDER BY rowid').map(p => ({
    id: p.id as string,
    n: p.occurrence as number,
    body: p.body as string,
    at: P.getPost(w.c, OWNER, p.id).scheduledLocal,
    status: p.status as string,
  }));
test('a repeat that was stopped or changed never comes back with the old text', async () => {
  const w = world(),
    p = ready(w, [w.account('live')], '2027-01-04T10:00', daily);
  w.fail.push(new NetworkError('permanent', 'refused'));
  w.pass(HOUR);
  await publishTick(w.c);
  const next = series(w)[1]!;
  assert.equal(next.n, 1);
  P.updatePost(w.c, OWNER, next.id, { body: 'New text', recurrence: null });
  const t = get(w, p.id).targets[0]!.id;
  resolveTarget(w.c, OWNER, t, 'send_again');
  await publishTick(w.c);
  assert.deepEqual(
    series(w).map(x => x.status),
    ['published', 'draft'],
  );
  w.close();
  const v = world(),
    q = ready(v, [v.account('live')], '2027-01-04T10:00', daily);
  v.fail.push(new NetworkError('permanent', 'refused'));
  v.pass(HOUR);
  await publishTick(v.c);
  P.deletePost(v.c, OWNER, series(v)[1]!.id);
  resolveTarget(v.c, OWNER, get(v, q.id).targets[0]!.id, 'give_up');
  assert.equal(series(v).length, 1);
  v.close();
});
test('moving one repeat far ahead does not drop the dates in between', async () => {
  const w = world();
  ready(w, [w.account('live')], '2027-01-04T10:00', daily);
  w.pass(HOUR);
  await publishTick(w.c);
  P.schedulePost(w.c, OWNER, series(w)[1]!.id, '2027-01-07T15:00');
  for (const d of ['06', '07']) {
    w.set(`2027-01-${d}T09:00:00Z`);
    await publishTick(w.c);
  }
  w.set('2027-01-07T14:00:00Z');
  await publishTick(w.c);
  assert.deepEqual(
    series(w).map(x => [x.n, x.at, x.status]),
    [
      [0, '2027-01-04T10:00', 'published'],
      [1, '2027-01-07T15:00', 'published'],
      [2, '2027-01-06T10:00', 'published'],
      [3, '2027-01-07T10:00', 'published'],
      [4, '2027-01-08T10:00', 'scheduled'],
    ],
  );
  w.close();
});
test('the editor sends only what was changed, so a date moved elsewhere stays', () => {
  const w = world(),
    p = ready(w, [w.account('live')], '2027-01-05T10:00'),
    opened = fromPost(p);
  P.schedulePost(w.c, OWNER, p.id, '2027-01-12T10:00');
  const send = changes({ ...opened, evergreen: true }, opened);
  assert.deepEqual(send, { evergreen: true });
  const r = P.updatePost(w.c, OWNER, p.id, send, p.contentHash);
  assert.equal(r.scheduledLocal, '2027-01-12T10:00');
  assert.equal(r.status, 'scheduled');
  assert.equal(r.evergreen, true);
  w.close();
});
test('a failed real post can be corrected although the practice account worked', async () => {
  const w = world(),
    p = ready(w, [w.account('live'), w.account('simulated')]);
  w.fail.push(new NetworkError('permanent', 'refused'));
  w.pass(HOUR);
  await publishTick(w.c);
  const r = P.updatePost(w.c, OWNER, p.id, { body: 'Corrected' });
  assert.equal(r.status, 'draft');
  assert.ok(r.targets.every(t => t.status === 'draft' && !t.remoteId && !t.publishedAt));
  const q = ready(w, [w.account('live'), w.account('live')], '2027-01-04T11:00');
  w.fail.push(new NetworkError('permanent', 'refused'));
  w.pass(HOUR);
  await publishTick(w.c);
  assert.equal(get(w, q.id).status, 'partly_published');
  assert.throws(() => P.updatePost(w.c, OWNER, q.id, { body: 'x' }), /already been sent/);
  w.close();
});
test('a draft with a deleted picture or a removed account can be opened and saved', async () => {
  const w = world(),
    a = w.account('live'),
    b = w.account('live'),
    m = await w.image(),
    p = P.createPost(w.c, OWNER, w.brand.id, { body: 'x', mediaIds: [m.id], targets: [{ accountId: a }, { accountId: b }] });
  deleteMedia(w.c, OWNER, m.id);
  w.c.db.update('accounts', b, { removed_at: 'x' });
  const now = get(w, p.id),
    d = fromPost(now);
  assert.deepEqual([d.mediaIds, Object.keys(d.targets)], [[], [a]]);
  const r = P.updatePost(w.c, OWNER, p.id, { ...changes(d, fromPost(now, true)), body: 'y' });
  assert.equal(r.media.length, 0);
  assert.equal(r.targets.length, 1);
  w.close();
});
test('a warning about a reply goes away when you mark the message as done', async () => {
  const w = world();
  w.account('live');
  await syncInbox(w.c, w.brand.id);
  const m = listInbox(w.c, OWNER, w.brand.id)[0]!;
  w.c.db.update('inbox', m.id, { status: 'sending' });
  recoverInbox(w.c);
  closeMessage(w.c, OWNER, m.id);
  assert.equal(w.c.db.get('SELECT 1 x FROM alerts WHERE resolved_at IS NULL AND key=?', 'reply:' + m.id), undefined);
  w.close();
});
test('an older database gets the new column without losing its series', () => {
  const w = world(),
    p = ready(w, [w.account('live')], '2027-01-04T10:00', daily),
    row = w.c.db.get('SELECT * FROM posts WHERE id=?', p.id)!;
  w.c.db.insert('posts', { ...row, id: 'child', occurrence: 1, source_post_id: p.id } as never);
  w.c.db.raw.exec(
    'DROP TABLE hook_sends; DROP TABLE hooks; DROP TABLE link_pages; ALTER TABLE brands DROP COLUMN slots; ALTER TABLE accounts DROP COLUMN key_refreshed_at; ALTER TABLE posts DROP COLUMN spawned; ALTER TABLE post_targets DROP COLUMN due_at; ALTER TABLE accounts DROP COLUMN sign_in_until; ALTER TABLE post_targets DROP COLUMN options; ALTER TABLE post_targets DROP COLUMN upload; ALTER TABLE post_targets DROP COLUMN upload_sent; ALTER TABLE post_targets DROP COLUMN upload_total; ALTER TABLE post_targets DROP COLUMN remote_state; ALTER TABLE post_targets DROP COLUMN next_check_at; PRAGMA user_version=1',
  );
  w.c.db.close();
  const d = new Db(join(w.dir, 'app.db'));
  assert.equal(d.get('SELECT spawned s FROM posts WHERE id=?', p.id)!.s, 1);
  assert.equal(d.get("SELECT spawned s FROM posts WHERE id='child'")!.s, 0);
  d.close();
  rmSync(w.dir, { recursive: true, force: true });
});
