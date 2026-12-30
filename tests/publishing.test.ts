import assert from 'node:assert/strict';
import test from 'node:test';
import { updateAccount } from '../server/brands.ts';
import { type Actor, OWNER, setSetting, setting } from '../server/core.ts';
import { updateMedia } from '../server/media.ts';
import { NetworkError } from '../server/networks/types.ts';
import * as P from '../server/posts.ts';
import { holdAfterRestore, publishTick, resolveTarget } from '../server/publisher.ts';
import { DAY, HOUR, MIN, world } from './helpers.ts';

type W = ReturnType<typeof world>;
const ready = (w: W, acc: string[], at = '2027-01-04T10:00', x: P.PostInput = {}) => {
  const p = P.createPost(w.c, OWNER, w.brand.id, { body: 'Hello world', targets: acc.map(accountId => ({ accountId })), ...x });
  return P.approvePost(w.c, OWNER, p.id, { scheduleAt: at });
};
const get = (w: W, id: string) => P.getPost(w.c, OWNER, id);

test('a post needs approval, and any edit cancels it', async () => {
  const w = world(),
    a = w.account('live');
  const p = P.createPost(w.c, OWNER, w.brand.id, { body: 'One', targets: [{ accountId: a }] });
  assert.throws(() => P.schedulePost(w.c, OWNER, p.id, '2027-01-04T10:00'), /approved/);
  P.approvePost(w.c, OWNER, p.id, { scheduleAt: '2027-01-04T10:00' });
  assert.equal(get(w, p.id).status, 'scheduled');
  assert.equal(get(w, p.id).scheduledAt, '2027-01-04T09:00:00.000Z');
  P.updatePost(w.c, OWNER, p.id, { body: 'Two' });
  assert.equal(get(w, p.id).status, 'draft');
  assert.equal(get(w, p.id).approvedAt, null);
  w.pass(2 * HOUR);
  await publishTick(w.c);
  assert.equal(w.sent.length, 0);
  w.close();
});
test('an AI connection can never approve AI-written or AI-edited posts', () => {
  const w = world(),
    a = w.account('simulated'),
    one: Actor = { kind: 'token', name: 'one', scopes: ['read', 'draft'] },
    two: Actor = { kind: 'token', name: 'two', scopes: ['read', 'approve'] };
  const p = P.createPost(w.c, one, w.brand.id, { body: 'x', targets: [{ accountId: a }] });
  assert.throws(() => P.approvePost(w.c, one, p.id), /permission/);
  assert.throws(() => P.approvePost(w.c, two, p.id), /Only the owner/);
  const q = P.createPost(w.c, OWNER, w.brand.id, { body: 'y', targets: [{ accountId: a }] });
  P.updatePost(w.c, one, q.id, { body: 'z' });
  assert.throws(() => P.approvePost(w.c, two, q.id), /Only the owner/);
  w.close();
});
test('publishes once at the right time and stores the network answer', async () => {
  const w = world(),
    a = w.account('live'),
    p = ready(w, [a]);
  await publishTick(w.c);
  assert.equal(w.sent.length, 0);
  w.pass(HOUR + MIN);
  await publishTick(w.c);
  await publishTick(w.c);
  assert.equal(w.sent.length, 1);
  const t = get(w, p.id).targets[0]!;
  assert.equal(t.status, 'published');
  assert.equal(t.remoteId, 'r1');
  assert.ok(t.confirmedAt);
  assert.equal(get(w, p.id).status, 'published');
  w.close();
});
test('two passes at the same moment do not send twice', async () => {
  const w = world(),
    p = ready(w, [w.account('live')]);
  w.pass(HOUR);
  await Promise.all([publishTick(w.c), publishTick(w.c), publishTick(w.c)]);
  assert.equal(w.sent.length, 1);
  assert.equal(get(w, p.id).status, 'published');
  w.close();
});
test('simulated posts never reach a network and are marked', async () => {
  const w = world(),
    p = ready(w, [w.account('simulated')]);
  w.pass(HOUR);
  await publishTick(w.c);
  const t = get(w, p.id).targets[0]!;
  assert.equal(w.sent.length, 0);
  assert.ok(t.simulated);
  assert.match(t.remoteId, /^sim_/);
  assert.equal(t.url, null);
  w.close();
});
test('temporary problems are retried with growing pauses, then give up', async () => {
  const w = world(),
    p = ready(w, [w.account('live')]);
  w.fail.push(new NetworkError('rate', 'slow down', 300), new NetworkError('transient', 'offline'));
  w.pass(HOUR);
  await publishTick(w.c);
  let t = get(w, p.id).targets[0]!;
  assert.equal(t.status, 'scheduled');
  assert.equal(get(w, p.id).status, 'scheduled');
  w.pass(4 * MIN);
  await publishTick(w.c);
  assert.equal(get(w, p.id).targets[0]!.attempts, 1);
  w.pass(MIN);
  await publishTick(w.c);
  assert.equal(get(w, p.id).targets[0]!.attempts, 2);
  w.pass(2 * MIN);
  await publishTick(w.c);
  assert.equal(get(w, p.id).status, 'published');
  assert.equal(w.sent.length, 1);
  const q = ready(w, [w.account('live')], '2027-01-04T12:00');
  for (let i = 0; i < 9; i++) w.fail.push(new NetworkError('transient', 'offline'));
  w.set('2027-01-04T11:00:00Z');
  for (let i = 0; i < 9; i++) {
    await publishTick(w.c);
    w.pass(2 ** i * MIN);
  }
  t = get(w, q.id).targets[0]!;
  assert.equal(t.status, 'failed');
  assert.equal(t.attempts, 5);
  w.close();
});
test('an unclear answer is never resent automatically', async () => {
  const w = world(),
    p = ready(w, [w.account('live')]);
  w.fail.push(new NetworkError('ambiguous', 'timeout'));
  w.setFound('no');
  w.pass(HOUR);
  await publishTick(w.c);
  for (let i = 0; i < 5; i++) {
    w.pass(HOUR);
    await publishTick(w.c);
  }
  assert.equal(w.sent.length, 0);
  assert.equal(get(w, p.id).status, 'needs_check');
  const t = get(w, p.id).targets[0]!;
  resolveTarget(w.c, OWNER, t.id, 'send_again');
  await publishTick(w.c);
  assert.equal(get(w, p.id).status, 'published');
  assert.equal(w.sent.length, 1);
  w.close();
});
test('an unclear post that is found on the network is marked published', async () => {
  const w = world(),
    p = ready(w, [w.account('live')]);
  w.fail.push(new NetworkError('ambiguous', 'timeout'));
  w.setFound('yes');
  w.pass(HOUR);
  await publishTick(w.c);
  const t = get(w, p.id).targets[0]!;
  assert.equal(t.status, 'published');
  assert.match(t.remoteId, /^found-/);
  assert.equal(w.sent.length, 0);
  w.close();
});
test('sleep in the middle of sending: no second send, and a late answer settles it', async () => {
  const w = world(),
    p = ready(w, [w.account('live')]);
  w.fail.push('hang');
  w.setFound('no');
  w.pass(HOUR);
  const first = publishTick(w.c);
  await new Promise(r => setTimeout(r, 20));
  w.pass(HOUR);
  await publishTick(w.c);
  assert.equal(get(w, p.id).status, 'needs_check');
  assert.equal(w.sent.length, 0);
  w.release();
  await first;
  assert.equal(get(w, p.id).status, 'published');
  assert.equal(w.sent.length, 1);
  w.close();
});
test('a post that is more than 30 minutes late is held back', async () => {
  const w = world(),
    p = ready(w, [w.account('live')]);
  w.pass(3 * HOUR);
  await publishTick(w.c);
  assert.equal(w.sent.length, 0);
  assert.equal(get(w, p.id).targets[0]!.status, 'missed');
  resolveTarget(w.c, OWNER, get(w, p.id).targets[0]!.id, 'send_again');
  await publishTick(w.c);
  assert.equal(w.sent.length, 1);
  w.close();
});
test('a rejected sign-in holds the post, stops the account and warns the owner', async () => {
  const w = world(),
    a = w.account('live'),
    p = ready(w, [a]);
  w.fail.push(new NetworkError('auth', 'expired'));
  w.pass(HOUR);
  await publishTick(w.c);
  assert.equal(get(w, p.id).status, 'scheduled');
  assert.match(get(w, p.id).targets[0]!.error, /^Waiting until you reconnect/);
  assert.equal(w.c.db.get('SELECT status s FROM accounts WHERE id=?', a)!.s, 'needs_reconnect');
  assert.ok(w.c.db.get('SELECT 1 x FROM alerts WHERE key=?', 'reconnect:' + a));
  w.close();
});
test('one account can fail while the other succeeds', async () => {
  const w = world(),
    p = ready(w, [w.account('live'), w.account('live')]);
  w.fail.push(new NetworkError('permanent', 'refused'));
  w.pass(HOUR);
  await publishTick(w.c);
  assert.equal(get(w, p.id).status, 'partly_published');
  assert.equal(w.sent.length, 1);
  assert.throws(() => P.updatePost(w.c, OWNER, p.id, { body: 'new' }), /already been sent/);
  w.close();
});
test('switches: live publishing off, pause, paused account', async () => {
  const w = world(),
    a = w.account('live'),
    p = P.createPost(w.c, OWNER, w.brand.id, { body: 'x', targets: [{ accountId: a }] });
  setSetting(w.c, 'live_publishing', 'off');
  assert.throws(() => P.approvePost(w.c, OWNER, p.id, { scheduleAt: '2027-01-04T10:00' }), /switched off/);
  assert.equal(get(w, p.id).status, 'draft');
  setSetting(w.c, 'live_publishing', 'on');
  P.approvePost(w.c, OWNER, p.id, { scheduleAt: '2027-01-04T10:00' });
  w.pass(HOUR);
  setSetting(w.c, 'publishing_paused', 'yes');
  await publishTick(w.c);
  assert.equal(w.sent.length, 0);
  setSetting(w.c, 'publishing_paused', 'no');
  updateAccount(w.c, OWNER, a, { paused: true });
  await publishTick(w.c);
  assert.equal(w.sent.length, 0);
  updateAccount(w.c, OWNER, a, { paused: false });
  await publishTick(w.c);
  assert.equal(w.sent.length, 1);
  w.close();
});
test('repeats keep 09:00 across the clock change and stop at the end date', async () => {
  const w = world();
  w.set('2027-03-26T07:00:00Z');
  const p = ready(w, [w.account('live')], '2027-03-26T09:00', { recurrence: { unit: 'day', every: 1, until: '2027-03-29' } }),
    seen: string[] = [];
  for (let i = 0; i < 8; i++) {
    const n = w.c.db.get("SELECT scheduled_at s FROM posts WHERE status='scheduled'");
    if (!n) break;
    seen.push(n.s);
    w.set(n.s);
    await publishTick(w.c);
  }
  assert.deepEqual(seen, ['2027-03-26T08:00:00.000Z', '2027-03-27T08:00:00.000Z', '2027-03-28T07:00:00.000Z', '2027-03-29T07:00:00.000Z']);
  assert.equal(w.sent.length, 4);
  assert.equal(get(w, p.id).status, 'published');
  w.close();
});
test('after a long sleep a repeating post does not send a burst', async () => {
  const w = world();
  ready(w, [w.account('live')], '2027-01-04T10:00', { recurrence: { unit: 'day', every: 1, until: '2027-02-01' } });
  w.pass(6 * DAY);
  await publishTick(w.c);
  await publishTick(w.c);
  assert.equal(w.sent.length, 0);
  assert.equal(w.c.db.all("SELECT 1 x FROM posts WHERE status='scheduled'").length, 1);
  w.close();
});
test('rights, banned words, length and placeholders block approval', async () => {
  const w = world(),
    a = w.account('simulated'),
    m = await w.image('stolen', 'unknown'),
    t = [{ accountId: a }],
    codes = (i: P.PostInput) =>
      P.checkPost(w.c, OWNER, P.createPost(w.c, OWNER, w.brand.id, { targets: t, ...i }).id)
        .issues.filter(x => x.level === 'error')
        .map(x => x.code);
  assert.deepEqual(codes({ body: 'a', mediaIds: [m.id] }), ['rights']);
  assert.deepEqual(codes({ body: 'So CHEAP' }), ['banned']);
  assert.deepEqual(codes({ body: 'x'.repeat(301) }), ['too_long']);
  assert.deepEqual(codes({ body: '👩‍👩‍👧‍👦'.repeat(300) }), []);
  assert.deepEqual(codes({ body: 'a [name]' }), ['placeholder']);
  w.close();
});
test('changing a used image description after approval stops the post', async () => {
  const w = world(),
    m = await w.image(),
    p = ready(w, [w.account('live')], '2027-01-04T10:00', { mediaIds: [m.id] });
  updateMedia(w.c, OWNER, m.id, { alt: 'different' });
  w.pass(HOUR);
  await publishTick(w.c);
  assert.equal(w.sent.length, 0);
  assert.equal(get(w, p.id).status, 'draft');
  assert.ok(w.c.db.get('SELECT 1 x FROM alerts WHERE key=?', 'reapprove:' + p.id));
  w.close();
});
test('the daily limit counts Berlin days', () => {
  const w = world(),
    a = w.account('simulated');
  updateAccount(w.c, OWNER, a, { dailyLimit: 1 });
  ready(w, [a], '2027-01-05T23:30');
  assert.throws(() => ready(w, [a], '2027-01-05T00:10'), /daily limit/);
  ready(w, [a], '2027-01-06T00:10');
  w.close();
});
test('after a restore nothing is sent until the owner decides', async () => {
  const w = world(),
    p = ready(w, [w.account('live')]);
  holdAfterRestore(w.c);
  w.pass(HOUR);
  await publishTick(w.c);
  assert.equal(w.sent.length, 0);
  assert.equal(get(w, p.id).status, 'needs_check');
  assert.equal(setting(w.c, 'publishing_paused', 'no'), 'yes');
  w.close();
});
