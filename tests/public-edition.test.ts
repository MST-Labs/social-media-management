// What a stranger's installation depends on: first start, privacy between users, and the holes found by the security review.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { createApp, newSetupCode } from '../server/app.ts';
import { fullBackup, listBackups } from '../server/backup.ts';
import { archiveBrand, checkVault, createBrand, listBrands, updateBrand } from '../server/brands.ts';
import { type Actor, AppError, createCore, OWNER, setSetting } from '../server/core.ts';
import { newId } from '../server/db.ts';
import { backupDir, copyId, dataDir, homeFor } from '../server/env.ts';
import { listMedia, updateMedia, uploadMedia } from '../server/media.ts';
import { plainText } from '../server/networks/http.ts';
import { NetworkError } from '../server/networks/types.ts';
import { OPS } from '../server/ops.ts';
import { importPosts } from '../server/plan.ts';
import { approvePost, createPost, listPosts, resetToDraft, unschedulePost, updatePost } from '../server/posts.ts';
import { publishTick } from '../server/publisher.ts';
import { opportunities, parseFeed } from '../server/research.ts';
import { setPassword } from '../server/set-password.ts';
import { localToUtc, setZone, utcToLocal } from '../server/time.ts';
import { sha256, Vault } from '../server/vault.ts';
import { validZone, zoneLabel } from '../server/zone.ts';
import { HOUR, KEY, world } from './helpers.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'smm-pub-'));

test('a new installation is empty: no brand, no account, no file, publishing off', () => {
  const dir = temp(),
    c = createCore({ dataDir: dir, vault: new Vault(KEY), adapters: {} });
  assert.deepEqual(listBrands(c, OWNER), []);
  for (const t of ['accounts', 'media', 'posts', 'api_tokens', 'owner', 'settings'])
    assert.equal(c.db.get(`SELECT COUNT(*) n FROM ${t}`)!.n, 0, t);
  assert.deepEqual(readdirSync(join(dir, 'media')), []);
  c.db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('the first password needs the code from the start window, also through a proxy that adds no headers', async () => {
  const w = world(),
    code = newSetupCode(),
    app = createApp(w.c, { webDir: '/none', setupCode: code });
  const setup = async (body: object) => (await app.inject({ method: 'POST', url: '/api/setup', payload: body })).statusCode;
  assert.match(code, /^[a-z2-9]{5}-[a-z2-9]{5}$/);
  assert.equal(await setup({ password: 'a long test password' }), 403);
  assert.equal(await setup({ password: 'a long test password', code: 'aaaaa-aaaaa' }), 403);
  assert.equal(await setup({ password: 'a long test password', code: ` ${code.toUpperCase()} ` }), 200);
  assert.equal(await setup({ password: 'another long password', code }), 409);
  await app.close();
  w.close();
});

test('behind a trusted proxy one visitor cannot use up the sign-in tries of another', async () => {
  const w = world();
  setPassword(w.dir, 'the right long password');
  const app = createApp(w.c, { webDir: '/none', trustProxy: '127.0.0.1' });
  const login = async (ip: string, password: string) =>
    (await app.inject({ method: 'POST', url: '/api/login', payload: { password }, headers: { 'x-forwarded-for': ip } })).statusCode;
  for (let i = 0; i < 9; i++) await login('8.8.8.8', 'wrong');
  assert.equal(await login('8.8.8.8', 'the right long password'), 429);
  assert.equal(await login('9.9.9.9', 'the right long password'), 200);
  await app.close();
  w.close();
});

test('a new password also stops every AI connection', () => {
  const w = world();
  w.c.db.insert('api_tokens', { id: newId(), name: 'x', hash: sha256('k'), scopes: '["read"]', created_at: 'x' });
  setPassword(w.dir, 'a long test password');
  assert.equal(w.c.db.get('SELECT COUNT(*) n FROM api_tokens WHERE revoked_at IS NULL')!.n, 0);
  w.close();
});

test('two installations share nothing: other folder, other key, other posts', () => {
  const a = temp(),
    b = temp(),
    open = (dir: string) => createCore({ dataDir: dir, vault: Vault.load(dir), adapters: {} });
  const one = open(a),
    two = open(b),
    brand = createBrand(one, OWNER, { name: 'Private to one' });
  createPost(one, OWNER, brand.id, { body: 'secret plan' });
  assert.deepEqual(listBrands(two, OWNER), []);
  assert.throws(() => listPosts(two, OWNER, { brandId: brand.id }), /not found/);
  const sealed = one.vault.seal({ token: 't' }, 'account:1');
  assert.throws(() => two.vault.open(sealed, 'account:1'));
  assert.deepEqual(open(a).vault.open(sealed, 'account:1'), { token: 't' }, 'the same installation can still read it after a restart');
  assert.ok(
    !readFileSync(join(a, 'master.key'), 'utf8').includes((one.vault as unknown as { key: Buffer }).key.toString('base64')) ||
      process.platform !== 'win32',
  );
  if (process.platform !== 'win32') assert.equal(statSync(join(a, 'master.key')).mode & 0o077, 0);
  one.db.close();
  two.db.close();
});

test('every user of the computer has an own data folder outside the program', () => {
  assert.equal(homeFor({ LOCALAPPDATA: 'L' }, 'win32', 'H'), join('L', 'Social Media Management'));
  assert.equal(homeFor({}, 'darwin', 'H'), join('H', 'Library', 'Application Support', 'Social Media Management'));
  assert.equal(homeFor({}, 'linux', 'H'), join('H', '.local', 'share', 'social-media-management'));
  assert.notEqual(homeFor({}, 'linux', 'ann'), homeFor({}, 'linux', 'bob'));
  assert.ok(!dataDir({}).startsWith(join(import.meta.dirname, '..')));
  assert.equal(backupDir({ SMM_DATA: join(tmpdir(), 'q', 'data') }), join(tmpdir(), 'q', 'backups'));
});

test('a connection for one brand gets nothing of another brand, whatever it asks', async () => {
  const w = world(),
    other = createBrand(w.c, OWNER, { name: 'Other' }),
    mine: Actor = { kind: 'token', name: 't', scopes: ['read', 'draft', 'approve', 'publish'], brandId: w.brand.id };
  const secret = createPost(w.c, OWNER, other.id, { body: 'SECRET-OTHER', title: 'SECRET-OTHER' });
  let tried = 0;
  for (const op of OPS.filter(o => o.scope !== 'owner')) {
    const shape = Object.keys(op.input.shape),
      input: Record<string, unknown> = {};
    if (shape.includes('brandId')) input.brandId = other.id;
    if (shape.includes('id')) input.id = secret.id;
    if (!Object.keys(input).length) continue;
    tried++;
    // Refused by the rights check, or by the form of the input. Never answered with data of the other brand.
    const answer = await (async () => op.run(w.c, mine, { ...input, ideaId: undefined }))().catch((e: Error) => e);
    assert.ok(!JSON.stringify(answer instanceof Error ? answer.message : (answer ?? '')).includes('SECRET-OTHER'), op.name);
    if (op.name === 'ai_task_next') assert.ok(!answer || !(answer as { task?: unknown }).task, 'this one only looks in its own brand');
    else
      assert.ok(
        answer instanceof AppError && [403, 404].includes(answer.status),
        `${op.name}: ${answer instanceof Error ? answer.stack : JSON.stringify(answer)}`,
      );
  }
  assert.ok(tried > 40, `only ${tried} actions were tried`);
  w.close();
});

test('sign-ins from another computer ask for a reconnect at once', async () => {
  const w = world(),
    id = w.account('live');
  checkVault(w.c);
  assert.equal(w.c.db.get('SELECT status s FROM accounts WHERE id=?', id)!.s, 'connected');
  checkVault({ ...w.c, vault: new Vault(Buffer.alloc(32, 7)) });
  assert.equal(w.c.db.get('SELECT status s FROM accounts WHERE id=?', id)!.s, 'needs_reconnect');
  w.close();
});

test('a key file that cannot be opened here is set aside, never overwritten', { skip: process.platform !== 'win32' }, () => {
  const dir = temp();
  writeFileSync(join(dir, 'master.key'), Buffer.from('made on another computer').toString('base64'));
  Vault.load(dir).seal({}, 'x');
  assert.equal(readdirSync(dir).filter(f => f.startsWith('master.key.other-computer-')).length, 1);
  assert.ok(existsSync(join(dir, 'master.key')));
  rmSync(dir, { recursive: true, force: true });
});

test('the time zone can be anywhere and changes only the clock, not the moment', () => {
  try {
    setZone('America/New_York');
    const at = localToUtc('2027-01-05T09:00');
    assert.equal(at, '2027-01-05T14:00:00.000Z');
    setZone('Asia/Tokyo');
    assert.equal(utcToLocal(at), '2027-01-05T23:00');
    setZone('Europe/Berlin');
    assert.equal(zoneLabel('America/New_York'), 'New York time');
    assert.equal(zoneLabel('UTC'), 'UTC');
    assert.ok(!validZone('Mars/Base'));
    const w = world(),
      set = OPS.find(o => o.name === 'settings_set')!;
    assert.throws(() => set.input.parse({ timezone: 'Mars/Base' }));
    set.run(w.c, OWNER, set.input.parse({ timezone: 'Asia/Tokyo' }));
    assert.equal(utcToLocal(at), '2027-01-05T23:00');
    w.close();
  } finally {
    setZone('');
  }
});

test('a hostile feed or comment cannot keep the app busy', () => {
  const evil = '<'.repeat(500_000),
    t = performance.now();
  parseFeed(
    `<rss><channel><title>x</title><item><title>a</title><link>https://example.com</link><description><![CDATA[${evil}]]></description></item></channel></rss>`,
  );
  plainText(evil);
  assert.ok(performance.now() - t < 1500);
});

test('playlists that point to other files are refused, whatever their name', async () => {
  const w = world();
  for (const [name, text] of [
    ['a.mov', '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n/etc/passwd\n#EXT-X-ENDLIST\n'],
    ['b.mp4', "ffconcat version 1.0\nfile '/etc/passwd'\n"],
  ] as const)
    await assert.rejects(uploadMedia(w.c, OWNER, w.brand.id, Readable.from([Buffer.from(text)]), name), /not supported/);
  assert.equal(listMedia(w.c, OWNER, { brandId: w.brand.id }).length, 0);
  assert.deepEqual(readdirSync(join(w.dir, 'media')), []);
  w.close();
});

test('a connection cannot change a file while its post is being sent', async () => {
  const w = world(),
    acc = w.account('simulated'),
    m = await w.image(),
    p = createPost(w.c, OWNER, w.brand.id, { body: 'x', mediaIds: [m.id], targets: [{ accountId: acc }] });
  approvePost(w.c, OWNER, p.id, { scheduleAt: '2027-01-04T10:00' });
  w.c.db.run("UPDATE posts SET status='publishing'");
  assert.throws(() => updateMedia(w.c, { kind: 'token', name: 't', scopes: ['read', 'draft'] }, m.id, { alt: 'other' }), /approved post/);
  w.close();
});

test('a brand can be put away: accounts and keys stop, the last brand stays', async () => {
  const w = world();
  await assert.rejects(archiveBrand(w.c, OWNER, w.brand.id), /only brand/);
  createBrand(w.c, OWNER, { name: 'Second' });
  w.account('live');
  w.c.db.insert('api_tokens', { id: newId(), name: 'x', hash: 'h', scopes: '["read"]', brand_id: w.brand.id, created_at: 'x' });
  const p = createPost(w.c, OWNER, w.brand.id, { body: 'x', targets: [{ accountId: w.account('simulated') }] });
  approvePost(w.c, OWNER, p.id, { scheduleAt: '2027-01-04T10:00' });
  await assert.rejects(archiveBrand(w.c, OWNER, w.brand.id), /calendar/);
  unschedulePost(w.c, OWNER, p.id);
  await archiveBrand(w.c, OWNER, w.brand.id);
  assert.deepEqual(
    listBrands(w.c, OWNER).map(b => b.name),
    ['Second'],
  );
  assert.equal(w.c.db.get('SELECT COUNT(*) n FROM accounts WHERE credentials IS NOT NULL AND removed_at IS NULL')!.n, 0);
  assert.equal(w.c.db.get('SELECT COUNT(*) n FROM api_tokens WHERE revoked_at IS NULL')!.n, 0);
  setSetting(w.c, 'x', 'y');
  w.close();
});

test('the guides say what the program says', async () => {
  const { FILES } = await import('../scripts/docs.ts');
  const root = join(import.meta.dirname, '..');
  const text = (f: string) => readFileSync(join(root, f), 'utf8').replaceAll('\r\n', '\n');
  for (const [file, make] of Object.entries(FILES)) assert.equal(text(file), make(), `${file} is old. Run: npm run docs`);
  for (const file of [
    'README.md',
    'SECURITY.md',
    'CONTRIBUTING.md',
    ...readdirSync(join(root, 'docs'))
      .filter(f => f.endsWith('.md'))
      .map(f => 'docs/' + f),
  ])
    for (const m of text(file).matchAll(/\]\((?!https?:|#)([^)#]+)(?:#[^)]*)?\)|src="([^"]+)"/g))
      assert.ok(existsSync(join(root, file, '..', m[1] ?? m[2]!)), `${file} points to ${m[1] ?? m[2]}, which does not exist`);
});

test('a date that can be read in two ways is refused, others are understood', () => {
  const w = world();
  const read = (d: string) =>
    importPosts(w.c, OWNER, {
      brandId: w.brand.id,
      csv: `date;time;text\n${d};09:00;hi\n`,
      accountIds: [],
      fillTimes: false,
      submit: false,
      save: false,
    }).rows[0]!;
  for (const d of ['2027-01-25', '25-01-2027', '25.1.2027', '25/01/2027', '1/25/2027'])
    assert.equal(read(d).plannedAt, '2027-01-25T09:00', d);
  assert.equal(read('05/05/2027').plannedAt, '2027-05-05T09:00');
  assert.equal(read('03/04/2027').plannedAt, null);
  assert.match(read('03/04/2027').problems.join(' '), /2027-04-03/);
  w.close();
});

test('removing a campaign keeps its posts and their approval', () => {
  const w = world(),
    op = (n: string) => OPS.find(o => o.name === n)!,
    other = createBrand(w.c, OWNER, { name: 'Other' });
  const x = op('campaign_create').run(w.c, OWNER, { brandId: w.brand.id, name: 'Spring', goal: '' }) as { id: string };
  const p = createPost(w.c, OWNER, w.brand.id, { body: 'x', campaignId: x.id, targets: [{ accountId: w.account('simulated') }] });
  approvePost(w.c, OWNER, p.id);
  const stranger: Actor = { kind: 'token', name: 't', scopes: ['read', 'draft'], brandId: other.id };
  assert.throws(() => op('campaign_remove').run(w.c, stranger, { id: x.id }));
  op('campaign_remove').run(w.c, OWNER, { id: x.id });
  const left = listPosts(w.c, OWNER, { brandId: w.brand.id })[0]!;
  assert.equal(left.status, 'approved');
  assert.equal(left.campaignId, null);
  w.close();
});

test('without the video tool the app says so, and pictures still work', () => {
  const script = `
    import { Readable } from 'node:stream';
    import { world } from './tests/helpers.ts';
    import { OWNER } from './server/core.ts';
    import { uploadMedia } from './server/media.ts';
    const w = world(), mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(200)]);
    await uploadMedia(w.c, OWNER, w.brand.id, Readable.from([mp4]), 'a.mp4').then(() => console.log('accepted'), e => console.log(e.status, e.message));
    console.log((await w.image()).kind);
    w.close();`;
  const r = spawnSync(process.execPath, ['--input-type=module-typescript', '-e', script], {
    cwd: join(import.meta.dirname, '..'),
    env: { ...process.env, FFMPEG_BIN: join(tmpdir(), 'no-such-tool'), NODE_TEST_CONTEXT: '' },
    encoding: 'utf8',
  });
  assert.match(r.stdout, /503 The video tool FFmpeg is missing/, r.stderr);
  assert.match(r.stdout, /image/);
});

test('a file cannot change under a post that is partly sent, so nothing goes out twice', async () => {
  const w = world(),
    first = w.account('live'),
    second = w.account('live'),
    m = await w.image();
  const p = createPost(w.c, OWNER, w.brand.id, { body: 'x', mediaIds: [m.id], targets: [{ accountId: first }, { accountId: second }] });
  approvePost(w.c, OWNER, p.id, { scheduleAt: '2027-01-04T10:00' });
  w.set('2027-01-04T09:00:30Z');
  const publish = w.c.adapters.bluesky!.publish;
  let calls = 0;
  w.c.adapters.bluesky!.publish = async (...x) => {
    if (++calls === 2) throw new NetworkError('transient', 'busy');
    return publish(...x);
  };
  await publishTick(w.c);
  assert.equal(w.c.db.get('SELECT status s FROM posts WHERE id=?', p.id)!.s, 'publishing');
  assert.throws(() => updateMedia(w.c, OWNER, m.id, { alt: 'other' }), /being sent/);
  updateMedia(w.c, OWNER, m.id, { category: 'still allowed' });
  assert.throws(() => resetToDraft(w.c, p.id), /already/);
  w.pass(HOUR / 6);
  await publishTick(w.c);
  assert.equal(w.sent.length, 2, 'each account got it once');
  assert.equal(w.c.db.get('SELECT status s FROM posts WHERE id=?', p.id)!.s, 'published');
  w.close();
});

test('strangers cannot use up the sign-in of a visitor who made no mistake', async () => {
  const w = world();
  setPassword(w.dir, 'the right long password');
  w.c.db.run("UPDATE owner SET pass_hash='broken' WHERE 0");
  const app = createApp(w.c, { webDir: '/none', trustProxy: '127.0.0.1' });
  const login = async (ip: string, password: string) =>
    (await app.inject({ method: 'POST', url: '/api/login', payload: { password }, headers: { 'x-forwarded-for': ip } })).statusCode;
  for (let ip = 1; ip <= 7; ip++) await Promise.all(Array.from({ length: 8 }, () => login('8.8.8.' + ip, 'wrong')));
  assert.equal(await login('8.8.8.200', 'the right long password'), 200);
  assert.equal((await app.inject({ method: 'POST', url: '/api/login', payload: {}, headers: { origin: 'garbage' } })).statusCode, 403);
  await app.close();
  w.close();
});

test('many hostile articles do not keep the app busy', () => {
  const w = world(),
    word = (n: number) => 'w' + n.toString(36).padStart(5, 'x');
  updateBrand(w.c, OWNER, w.brand.id, { pillars: Array.from({ length: 30 }, (_, i) => `${word(i)} ${word(i + 900)} ${word(i + 1800)}`) });
  for (let s = 0; s < 3; s++) {
    w.c.db.insert('sources', {
      id: 's' + s,
      brand_id: w.brand.id,
      kind: 'feed',
      name: 's' + s,
      url: 'https://example.com/' + s,
      created_at: 'x',
    });
    for (let i = 0; i < 100; i++)
      w.c.db.insert('source_items', {
        id: `i${s}-${i}`,
        source_id: 's' + s,
        guid: String(i),
        title: Array.from({ length: 40 }, (_, k) => word(5000 + s * 4000 + i * 40 + k)).join(' '),
        url: `https://example.com/${s}/${i}`,
        summary: Array.from({ length: 200 }, (_, k) => word(90000 + i * 200 + k)).join(' '),
        fetched_at: w.c.now().toISOString(),
      });
  }
  const t = performance.now();
  opportunities(w.c, OWNER, w.brand.id);
  assert.ok(performance.now() - t < 2000, `${performance.now() - t} ms`);
  w.close();
});

test('a repeating post can skip one date, or stop', () => {
  const w = world(),
    recurrence = { every: 1, unit: 'day' as const, until: '2027-01-10' };
  const p = createPost(w.c, OWNER, w.brand.id, { body: 'x', recurrence, targets: [{ accountId: w.account('simulated') }] });
  approvePost(w.c, OWNER, p.id, { scheduleAt: '2027-01-05T10:00' });
  assert.equal(unschedulePost(w.c, OWNER, p.id, true).nextAt, '2027-01-06T10:00');
  const next = listPosts(w.c, OWNER, { brandId: w.brand.id }).find(x => x.status === 'scheduled')!;
  assert.equal(unschedulePost(w.c, OWNER, next.id).nextAt, null);
  w.close();
});

test('half a backup is never offered, and nothing to back up is said in plain words', () => {
  const w = world(),
    out = join(w.dir, 'backups');
  assert.throws(() => fullBackup(join(w.dir, 'nothing'), out), /nothing to back up/);
  rmSync(join(w.dir, 'media'), { recursive: true, force: true });
  assert.throws(() => fullBackup(w.dir, out));
  assert.deepEqual(listBackups(w.dir, out), []);
  assert.deepEqual(readdirSync(out), []);
  mkdirSync(join(w.dir, 'media'));
  fullBackup(w.dir, out);
  assert.equal(listBackups(w.dir, out).length, 1);
  w.close();
});

test('dates that do not exist are refused in plain words, and an archived brand is closed', async () => {
  const plan = OPS.find(o => o.name === 'post_schedule')!,
    at = Object.keys(plan.input.shape).find(k => k !== 'id')!,
    post = '0'.repeat(26);
  assert.equal(plan.input.safeParse({ id: post, [at]: '2028-02-29T09:00' }).success, true);
  for (const d of ['2027-02-30T09:00', '2027-13-01T09:00', '2027-02-29T09:00'])
    assert.equal(plan.input.safeParse({ id: post, [at]: d }).success, false, d);
  const w = world(),
    b = createBrand(w.c, OWNER, { name: 'Old' }),
    p = createPost(w.c, OWNER, b.id, { body: 'x' });
  archiveBrand(w.c, OWNER, b.id);
  assert.throws(() => updatePost(w.c, OWNER, p.id, { body: 'y' }), /brand/);
  assert.throws(() => approvePost(w.c, OWNER, p.id), /brand/);
  w.close();
});

test('the start file does not open another copy or an older version by mistake', async () => {
  const w = world(),
    app = createApp(w.c, { webDir: '/none' }),
    start = (port: number) =>
      new Promise<{ code: number | null; text: string }>(ok => {
        const p = spawn(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'start.mjs')], {
          env: { ...process.env, PORT: String(port), NODE_TEST_CONTEXT: '' },
        });
        let text = '';
        p.stderr.on('data', d => (text += d));
        p.stdout.on('data', d => (text += d));
        p.on('close', code => ok({ code, text }));
      });
  assert.equal((await app.inject('/api/health?copy=' + copyId)).json().same, true);
  assert.equal((await app.inject('/api/health')).json().same, false);
  const other = createServer((_q, r) => r.end(JSON.stringify({ app: 'social-media-management', same: false })));
  await new Promise<void>(ok => other.listen(0, '127.0.0.1', ok));
  const r = await start((other.address() as { port: number }).port);
  assert.equal(r.code, 1);
  assert.match(r.text, /still running. Close its window first/);
  // The start file must calculate the same id as the app.
  let asked = '';
  const same = createServer((q, r) => {
    asked = q.url!;
    r.end(JSON.stringify({ app: 'social-media-management', same: false }));
  });
  await new Promise<void>(ok => same.listen(0, '127.0.0.1', ok));
  await start((same.address() as { port: number }).port);
  assert.equal(asked, '/api/health?copy=' + copyId);
  other.close();
  same.close();
  await app.close();
  w.close();
});
