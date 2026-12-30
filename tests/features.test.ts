import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { Agent } from 'undici';
import { createApp } from '../server/app.ts';
import { createBrand, renewKeys, updateBrand } from '../server/brands.ts';
import { alert, emit, OWNER, system } from '../server/core.ts';
import { addHook, hookTick, listHooks, removeHook, setHook, testHook } from '../server/hooks.ts';
import { getLinkPage, renderLinkPage, saveLinkPage } from '../server/linkpage.ts';
import { entry, textLength } from '../server/networks/catalog.ts';
import { NetworkError } from '../server/networks/types.ts';
import { importPosts, nextSlot, parseCsv } from '../server/plan.ts';
import { approvePost, checkPost, createPost, getPost, listPosts, submitPost } from '../server/posts.ts';
import { confirmTarget, holdAfterRestore, publishTick } from '../server/publisher.ts';
import { publicLookup } from '../server/safe-url.ts';
import { DAY, HOUR, MIN, world } from './helpers.ts';

type Call = { url: string; headers: Record<string, string>; body: any; raw: string };
function net() {
  const calls: Call[] = [];
  let status = 200;
  return {
    calls,
    set: (n: number) => {
      status = n;
    },
    fetch: async (url: string, i?: RequestInit) => {
      calls.push({ url, headers: i?.headers as Record<string, string>, body: JSON.parse(i?.body as string), raw: i?.body as string });
      if (!status) throw new TypeError('fetch failed');
      return new Response('x', { status });
    },
  };
}

test('notifications: practice, approval and problems reach the phone in one message', async () => {
  const n = net(),
    w = world({ fetch: n.fetch });
  await addHook(w.c, OWNER, w.brand.id, {
    name: 'My phone',
    kind: 'ntfy',
    url: 'https://ntfy.sh/demo-a8f3k2m9x7',
    events: ['practice', 'approval', 'problem'],
  });
  const p = createPost(w.c, OWNER, w.brand.id, { title: 'Hello', body: 'Text', targets: [{ accountId: w.account('simulated') }] });
  submitPost(w.c, OWNER, p.id);
  approvePost(w.c, OWNER, p.id, { scheduleAt: '2027-01-04T09:00' });
  await publishTick(w.c);
  alert(w.c, 'error', 'x', 'Something broke', w.brand.id);
  alert(w.c, 'error', 'x', 'Something broke again', w.brand.id);
  await hookTick(w.c);
  assert.equal(n.calls.length, 1);
  assert.equal(n.calls[0]!.url, 'https://ntfy.sh/');
  assert.equal(n.calls[0]!.body.topic, 'demo-a8f3k2m9x7');
  assert.equal(n.calls[0]!.body.priority, 4);
  assert.match(
    n.calls[0]!.body.message,
    /Waiting for your approval: Hello\nPractice post finished.*Nothing was really published\.\nSomething broke$/,
  );
  await hookTick(w.c);
  assert.equal(n.calls.length, 1);
  w.close();
});
test('notifications: programs get one signed call per event; other brands and unwanted events stay out', async () => {
  const n = net(),
    w = world({ fetch: n.fetch }),
    h = await addHook(w.c, OWNER, w.brand.id, { name: '', kind: 'json', url: 'https://example.com/in?key=abc', events: ['message'] });
  emit(w.c, w.brand.id, 'message', 'one', { count: 1 });
  emit(w.c, w.brand.id, 'message', 'two');
  emit(w.c, w.brand.id, 'problem', 'no');
  emit(w.c, 'other', 'message', 'no');
  await hookTick(w.c);
  assert.equal(n.calls.length, 2);
  const x = n.calls[0]!;
  assert.deepEqual(x.body.data, { message: 'one', count: 1 });
  assert.equal(
    x.headers['webhook-signature'],
    'v1,' +
      createHmac('sha256', Buffer.from(h.secret!.slice(6), 'base64'))
        .update(`${x.headers['webhook-id']}.${x.headers['webhook-timestamp']}.${x.raw}`)
        .digest('base64'),
  );
  const seen =
    JSON.stringify(listHooks(w.c, OWNER, w.brand.id)) +
    JSON.stringify(w.c.db.all('SELECT * FROM hooks')) +
    JSON.stringify(w.c.db.all('SELECT * FROM audit'));
  assert.doesNotMatch(seen, /key=abc|whsec_/);
  w.close();
});
test('notifications: retries wait longer, give up with one alert, and never loop', async () => {
  const n = net(),
    w = world({ fetch: n.fetch }),
    h = await addHook(w.c, OWNER, w.brand.id, {
      name: 'P',
      kind: 'discord',
      url: 'https://discord.com/api/webhooks/1/abc',
      events: ['problem', 'message'],
    });
  n.set(500);
  emit(w.c, w.brand.id, 'message', 'hi @everyone');
  await hookTick(w.c);
  await hookTick(w.c);
  assert.equal(n.calls.length, 1);
  assert.deepEqual(n.calls[0]!.body.allowed_mentions, { parse: [] });
  for (const m of [1, 4, 16, 64, 256]) {
    w.pass(m * MIN);
    await hookTick(w.c);
  }
  assert.equal(n.calls.length, 6);
  w.pass(HOUR);
  await hookTick(w.c);
  assert.equal(n.calls.length, 6);
  assert.equal(w.c.db.all('SELECT 1 x FROM alerts WHERE key=? AND resolved_at IS NULL', 'hook:' + h.id).length, 1);
  assert.equal(w.c.db.all("SELECT 1 x FROM hook_sends WHERE status='waiting'").length, 0);
  n.set(200);
  await testHook(w.c, OWNER, h.id);
  emit(w.c, w.brand.id, 'message', 'late');
  w.pass(2 * DAY);
  await hookTick(w.c);
  assert.equal(n.calls.length, 7, 'old news is dropped');
  emit(w.c, w.brand.id, 'message', 'x');
  setHook(w.c, OWNER, h.id, false);
  setHook(w.c, OWNER, h.id, true);
  await hookTick(w.c);
  assert.equal(n.calls.length, 7);
  emit(w.c, w.brand.id, 'message', 'x');
  holdAfterRestore(w.c);
  await hookTick(w.c);
  assert.equal(n.calls.length, 8, 'only the restore warning itself');
  assert.match(n.calls[7]!.body.content, /^A backup was restored/);
  n.set(0);
  await assert.rejects(testHook(w.c, OWNER, h.id), /could not be reached/);
  removeHook(w.c, OWNER, h.id);
  assert.equal(w.c.db.all('SELECT 1 x FROM hook_sends').length, 0);
  w.close();
});
test('notifications: only the owner, only https, only the right kind of address', async () => {
  const w = world(),
    add = (kind: 'ntfy' | 'slack' | 'discord' | 'json', url: string, a = OWNER) =>
      addHook(w.c, a, w.brand.id, { name: '', kind, url, events: ['problem'] });
  await assert.rejects(add('json', 'https://example.com', system('x')));
  await assert.rejects(add('json', 'http://example.com'));
  await assert.rejects(add('ntfy', 'https://ntfy.sh/short'), /12 letters/);
  await assert.rejects(add('slack', 'https://hooks.slack.com.evil.example/x'));
  await assert.rejects(add('discord', 'https://evildiscord.com/api/webhooks/1'));
  w.c.allowPrivateHosts = false;
  await assert.rejects(add('json', 'https://127.0.0.1/x'), /private/);
  w.close();
});
test('a name that points to a private address is refused at the moment of connecting', async () => {
  const s = createServer((_q, r) => r.end('secret'));
  await new Promise<void>(ok => s.listen(0, ok));
  const url = `http://localhost:${(s.address() as { port: number }).port}/`,
    agent = new Agent({ connect: { lookup: publicLookup } });
  assert.equal(await (await fetch(url)).text(), 'secret');
  await assert.rejects(fetch(url, { dispatcher: agent } as RequestInit), (e: any) => e.cause?.code === 'EBLOCKED');
  await agent.close();
  s.closeAllConnections();
  s.close();
});

test('link page: safe HTML, readable colours, only allowed addresses and own pictures', async () => {
  const w = world(),
    img = await w.image('me'),
    bad = await w.image('stolen', 'unknown'),
    base = {
      title: '<script>alert(1)</script>',
      about: 'a "b" & c',
      imageId: img.id,
      items: [
        { label: '<b>Shop</b>', url: 'https://a.example/?a=1&b="><script>' },
        { label: 'Mail', url: 'mailto:x@example.com' },
      ],
    };
  updateBrand(w.c, OWNER, w.brand.id, { colors: { bg: '#ffffff', text: '#fefefe', accent: '#d5001c' } });
  saveLinkPage(w.c, OWNER, w.brand.id, base);
  const h = await renderLinkPage(w.c, OWNER, w.brand.id);
  assert.doesNotMatch(h, /<script|<b>|"><s/);
  assert.match(h, /src="data:image\/webp;base64,/);
  assert.match(h, /background:#ffffff;color:#000000/);
  assert.match(h, /href="mailto:x@example\.com"/);
  assert.equal(h.match(/<a /g)!.length, 2);
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'www.example.com', 'file:///c:/x'])
    assert.throws(() => saveLinkPage(w.c, OWNER, w.brand.id, { ...base, items: [{ label: 'x', url }] }));
  assert.throws(() => saveLinkPage(w.c, OWNER, w.brand.id, { ...base, imageId: bad.id }), /permission/);
  assert.throws(() => saveLinkPage(w.c, system('ai'), w.brand.id, base));
  assert.equal(getLinkPage(w.c, OWNER, w.brand.id).items.length, 2);
  const app = createApp(w.c, { webDir: w.dir });
  assert.equal((await app.inject({ url: '/link-page/' + w.brand.id, headers: { host: 'localhost' } })).statusCode, 401);
  await app.close();
  w.close();
});

test('posting times: next free one, also when the clocks change', () => {
  const w = world(),
    b = w.brand.id;
  assert.equal(nextSlot(w.c, OWNER, b), null);
  updateBrand(w.c, OWNER, b, {
    slots: [
      { day: 3, time: '18:00' },
      { day: 1, time: '09:30' },
      { day: 1, time: '09:05' },
      { day: 1, time: '09:30' },
    ],
  }); // now: Monday 09:00
  assert.equal(nextSlot(w.c, OWNER, b), '2027-01-04T09:30');
  createPost(w.c, OWNER, b, { body: 'x', plannedAt: '2027-01-04T09:30' });
  assert.equal(nextSlot(w.c, OWNER, b), '2027-01-06T18:00');
  updateBrand(w.c, OWNER, b, { slots: [{ day: 7, time: '02:30' }] });
  w.set('2027-03-27T12:00:00Z');
  assert.equal(nextSlot(w.c, OWNER, b), '2027-03-28T03:30');
  w.close();
});
test('spreadsheet: quotes, separators and dates', () => {
  assert.deepEqual(parseCsv('\ufeffsep=;\r\na;b\r\n"x;""y""\nz";2\r\n;\r\n'), [
    ['a', 'b'],
    ['x;"y"\nz', '2'],
  ]);
  assert.deepEqual(parseCsv('a,b\n1,'), [
    ['a', 'b'],
    ['1', ''],
  ]);
  assert.throws(() => parseCsv('a\n"open'), /never closed/);
});
test('spreadsheet: preview changes nothing, saving is all or nothing, nothing is approved', () => {
  const w = world(),
    sim = w.account('simulated'),
    b = w.brand.id,
    go = (csv: string, o = {}) =>
      importPosts(w.c, OWNER, { brandId: b, csv, accountIds: [sim], fillTimes: false, submit: false, save: false, ...o });
  const good = 'Datum;Tijd;Tekst;Hashtags;Accounts\r\n05-01-2027;9:00;"Eerste; post";#a, b;\r\n;;Second;;Bluesky\r\n',
    r = go(good);
  assert.deepEqual(
    r.rows.map(x => [x.plannedAt, x.problems.length, x.accounts.length]),
    [
      ['2027-01-05T09:00', 0, 1],
      [null, 0, 1],
    ],
  );
  assert.equal(listPosts(w.c, OWNER, { brandId: b }).length, 0);
  const wrong = go('date,time,text,link,accounts\n2027-02-30,09:00,a,,\n2026-01-01,09:00,b,,\n,,,ftp://x,nobody\n');
  assert.deepEqual(
    wrong.rows.map(x => x.problems.length),
    [1, 1, 3],
  );
  assert.throws(() => go('date,time,text\n2027-02-01,09:00,ok\n2027-02-30,09:00,a\n', { save: true }), /Nothing was imported/);
  assert.equal(listPosts(w.c, OWNER, { brandId: b }).length, 0);
  updateBrand(w.c, OWNER, b, { slots: [{ day: 2, time: '09:00' }] });
  const done = go(good, { save: true, submit: true, fillTimes: true });
  assert.deepEqual([done.created, done.waiting], [2, 2]);
  const all = listPosts(w.c, OWNER, { brandId: b });
  assert.deepEqual(
    all.map(p => [p.status, p.plannedLocal, p.approvedAt]),
    [
      ['in_review', '2027-01-12T09:00', null],
      ['in_review', '2027-01-05T09:00', null],
    ],
  );
  assert.equal(all[1]!.body, 'Eerste; post');
  assert.deepEqual(all[1]!.hashtags, ['a', 'b']);
  const ai = importPosts(
    w.c,
    { kind: 'token', name: 't', scopes: ['read', 'draft'] },
    { brandId: b, csv: 'text\nhi', accountIds: [], fillTimes: false, submit: false, save: true },
  );
  assert.equal(ai.created, 1);
  assert.equal(listPosts(w.c, OWNER, { brandId: b, status: 'draft' })[0]!.aiLabel, true);
  w.close();
});

test('keys are renewed weekly, and a sign-in that changed meanwhile is kept', async () => {
  const w = world(),
    id = w.account('live'),
    ad = w.c.adapters.bluesky!,
    open = () =>
      w.c.vault.open<Record<string, string>>(w.c.db.get('SELECT credentials c FROM accounts WHERE id=?', id)!.c, 'account:' + id);
  let n = 0;
  ad.refresh = async cr => {
    n++;
    return { ...cr, appPassword: 'new' + n };
  };
  await renewKeys(w.c);
  assert.equal(open().appPassword, 'new1');
  w.pass(6 * DAY);
  await renewKeys(w.c);
  assert.equal(n, 1);
  w.pass(2 * DAY);
  ad.refresh = async cr => {
    w.c.db.update('accounts', id, { credentials: w.c.vault.seal({ identifier: 'x', appPassword: 'typed by owner' }, 'account:' + id) });
    return { ...cr, appPassword: 'late' };
  };
  await renewKeys(w.c);
  assert.equal(open().appPassword, 'typed by owner');
  ad.refresh = async () => {
    throw new NetworkError('transient', 'offline');
  };
  await renewKeys(w.c);
  assert.equal(w.c.db.get('SELECT status s FROM accounts WHERE id=?', id)!.s, 'connected');
  ad.refresh = async () => {
    throw new NetworkError('auth', 'ended');
  };
  await renewKeys(w.c);
  assert.equal(w.c.db.get('SELECT status s FROM accounts WHERE id=?', id)!.s, 'needs_reconnect');
  w.close();
});
test('threads: emoji count as bytes, and pictures are refused before approval', async () => {
  const e = entry('threads');
  assert.equal(textLength(e, 'é a'), 3);
  assert.equal(textLength(e, '😀'), 4);
  const w = world(),
    img = await w.image(),
    p = createPost(w.c, OWNER, w.brand.id, { body: 'x', mediaIds: [img.id], targets: [{ accountId: w.account('simulated', 'threads') }] });
  assert.throws(
    () => approvePost(w.c, OWNER, p.id),
    (x: any) => /only text and links/.test(JSON.stringify(x.issues)),
  );
  assert.equal(getPost(w.c, OWNER, p.id).status, 'draft');
  w.close();
});

// Found by the independent review.
test('spreadsheet: filled times never clash with dated lines, and a shortage is shown before saving', () => {
  const w = world(),
    b = w.brand.id,
    go = (csv: string, save: boolean) => importPosts(w.c, OWNER, { brandId: b, csv, accountIds: [], fillTimes: true, submit: false, save });
  updateBrand(w.c, OWNER, b, { slots: [{ day: 2, time: '09:00' }] });
  const csv = 'date,time,text\n,,a\n05-01-2027,09:00,b\n',
    want = ['2027-01-12T09:00', '2027-01-05T09:00'];
  assert.deepEqual(
    go(csv, false).rows.map(r => r.plannedAt),
    want,
  );
  assert.deepEqual(
    go(csv, true).rows.map(r => r.plannedAt),
    want,
  );
  const many = go('text\n' + 'x\n'.repeat(300), true);
  assert.equal(many.created, 300);
  assert.equal(new Set(many.rows.map(r => r.plannedAt)).size, 300);
  assert.ok(many.rows.every(r => r.plannedAt));
  updateBrand(w.c, OWNER, b, { slots: [] });
  assert.match(go('text\nx', false).rows[0]!.problems[0]!, /no free posting time/);
  assert.throws(() => go('text\nx', true), /Nothing was imported/);
  w.close();
});
test('link page: still works after its picture is deleted', async () => {
  const w = world(),
    img = await w.image(),
    logo = await w.image('logo', 'unknown'),
    b = w.brand.id;
  updateBrand(w.c, OWNER, b, { logoMediaId: logo.id });
  assert.equal(getLinkPage(w.c, OWNER, b).imageId, null);
  saveLinkPage(w.c, OWNER, b, { title: 'T', about: '', imageId: img.id, items: [] });
  w.c.db.update('media', img.id, { deleted_at: 'x' });
  const p = getLinkPage(w.c, OWNER, b);
  assert.equal(p.imageId, null);
  assert.doesNotMatch(await renderLinkPage(w.c, OWNER, b), /<img/);
  saveLinkPage(w.c, OWNER, b, p);
  w.close();
});
test('notifications: a program that is down gets one try at a time, later in the right order', async () => {
  const n = net(),
    w = world({ fetch: n.fetch });
  await addHook(w.c, OWNER, w.brand.id, { name: 'P', kind: 'json', url: 'https://example.com/x', events: ['message'] });
  for (const x of ['1', '2', '3']) emit(w.c, w.brand.id, 'message', x);
  n.set(500);
  await hookTick(w.c);
  w.pass(10e3);
  await hookTick(w.c);
  assert.equal(n.calls.length, 1);
  n.set(200);
  w.pass(MIN);
  await hookTick(w.c);
  assert.deepEqual(
    n.calls.map(x => x.body.data.message),
    ['1', '1', '2', '3'],
  );
  w.close();
});
test('notifications: a real post is reported, also when it was found after an unclear answer; other brands hear nothing', async () => {
  const n = net(),
    w = world({ fetch: n.fetch }),
    other = createBrand(w.c, OWNER, { name: 'Other' }),
    add = (id: string) =>
      addHook(w.c, OWNER, id, { name: '', kind: 'json', url: 'https://example.com/' + id, events: ['published', 'problem'] });
  await add(w.brand.id);
  await add(other.id);
  const id = w.account('live'),
    post = (body: string) => {
      const p = createPost(w.c, OWNER, w.brand.id, { body, targets: [{ accountId: id }] });
      approvePost(w.c, OWNER, p.id, { scheduleAt: '2027-01-04T09:00' });
      return p;
    };
  post('one');
  await publishTick(w.c);
  w.setFound('yes');
  w.fail.push(new NetworkError('ambiguous', '?'));
  const p = post('two');
  await publishTick(w.c);
  w.c.adapters.bluesky!.confirm = async () => false;
  await confirmTarget(w.c, getPost(w.c, OWNER, p.id).targets[0]!.id);
  await hookTick(w.c);
  assert.deepEqual(
    n.calls.map(x => x.body.type),
    ['published', 'published', 'problem'],
  );
  assert.match(n.calls[0]!.body.data.message, /^Published on Bluesky \(@live\): one https/);
  assert.match(n.calls[1]!.body.data.message, /two/);
  assert.ok(n.calls.every(x => x.url.endsWith(w.brand.id)));
  w.close();
});
test('a crafted text or file cannot freeze the app', () => {
  const w = world(),
    t = Date.now(),
    p = createPost(w.c, OWNER, w.brand.id, { body: '['.repeat(100_000) });
  checkPost(w.c, OWNER, p.id);
  const q = createPost(w.c, OWNER, w.brand.id, { body: 'Hi [name]' });
  assert.ok(checkPost(w.c, OWNER, q.id).issues.some(i => i.code === 'placeholder'));
  const go = (csv: string) =>
    importPosts(w.c, OWNER, { brandId: w.brand.id, csv, accountIds: [], fillTimes: false, submit: false, save: false });
  assert.throws(() => go('text' + ',x'.repeat(400_000) + '\na'), /30 columns/);
  assert.equal(go('text\n' + '['.repeat(100_001)).rows[0]!.problems.length, 1);
  assert.ok(go('text,accounts\na,"' + 'z|'.repeat(300_000) + '"').rows[0]!.problems.length <= 50);
  assert.ok(Date.now() - t < 3000, `took ${Date.now() - t} ms`);
  w.close();
});
