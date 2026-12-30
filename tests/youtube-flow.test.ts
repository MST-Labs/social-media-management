// Sign-in, publisher and posts for YouTube, against a pretend Google. The only real connections are to
// this computer itself (127.0.0.1), which is where the sign-in answer arrives.

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { teamTick } from '../server/agents/team.ts';
import { connectLive, removeAccount, renewKeys, updateAccount } from '../server/brands.ts';
import { type Actor, OWNER, setSetting } from '../server/core.ts';
import { Db, newId } from '../server/db.ts';
import * as G from '../server/google.ts';
import { collectMetrics } from '../server/insights.ts';
import { CATALOG } from '../server/networks/catalog.ts';
import { NetworkError } from '../server/networks/types.ts';
import { adapter, ytLimits } from '../server/networks/youtube.ts';
import { type YouTubeOptions, YT_DEFAULTS } from '../server/networks/youtube-options.ts';
import { OPS } from '../server/ops.ts';
import * as P from '../server/posts.ts';
import { publishTick, releaseUploads, resolveTarget } from '../server/publisher.ts';
import { sha256 } from '../server/vault.ts';
import { CLIENT_ID, CLIENT_SECRET, clientFile, fakeGoogle, SCOPE_READ, SCOPE_UPLOAD } from './fake-google.ts';
import { DAY, HOUR, MIN, world } from './helpers.ts';

ytLimits.backoffMs = 1;
ytLimits.chunk = 256 * 1024;
const KB = 256 * 1024;
const answered: YouTubeOptions = { ...YT_DEFAULTS, madeForKids: false, syntheticMedia: false, paidPromotion: false };

function setup() {
  const g = fakeGoogle(),
    w = world({ fetch: g.fetch });
  w.c.adapters.youtube = adapter;
  const op = (name: string, input: object = {}, actor: Actor = OWNER) => {
    const o = OPS.find(x => x.name === name)!;
    return Promise.resolve(o.run(w.c, actor, o.input.parse(input))) as Promise<any>;
  };
  const video = (bytes = 2 * KB + 9, x: { ai?: boolean; name?: string; data?: Buffer } = {}) => {
    const id = newId(),
      data = x.data ?? randomBytes(bytes);
    writeFileSync(join(w.dir, 'media', id + '.mp4'), data);
    w.c.db.insert('media', {
      id,
      brand_id: w.brand.id,
      name: x.name ?? 'clip',
      file: id + '.mp4',
      mime: 'video/mp4',
      kind: 'video',
      bytes: data.length,
      sha256: createHash('sha256').update(data).digest('hex'),
      rights: 'owned',
      ai_generated: +!!x.ai,
      created_at: w.c.now().toISOString(),
    });
    return id;
  };
  /** A connected channel without going through the sign-in. */
  const channel = (o: { proven?: boolean } = {}) => {
    const id = newId();
    const cred = {
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      refreshToken: g.issue().refreshToken,
      channelId: g.channel!.id,
      uploadsPlaylistId: g.channel!.uploads,
      grantedAt: w.c.now().toISOString(),
    };
    w.c.db.insert('accounts', {
      id,
      brand_id: w.brand.id,
      network: 'youtube',
      mode: 'live',
      handle: '@fakechannel',
      display_name: 'Fake Channel',
      remote_account_id: g.channel!.id,
      daily_limit: 5,
      created_at: w.c.now().toISOString(),
      key_refreshed_at: w.c.now().toISOString(),
      sign_in_until: new Date(w.c.now().getTime() + 7 * DAY).toISOString(),
      credentials: w.c.vault.seal(cred, 'account:' + id),
    });
    if (o.proven) prove(id);
    return id;
  };
  const prove = (accountId: string) => {
    const post = newId();
    w.c.db.insert('posts', {
      id: post,
      brand_id: w.brand.id,
      status: 'published',
      title: 'first',
      created_by: 'owner:owner',
      created_at: w.c.now().toISOString(),
      updated_at: w.c.now().toISOString(),
    });
    w.c.db.insert('post_targets', {
      id: newId(),
      post_id: post,
      account_id: accountId,
      status: 'published',
      simulated: 0,
      idem_key: newId(),
      remote_id: 'first',
      published_at: w.c.now().toISOString(),
      remote_state: JSON.stringify({ state: 'ready', privacy: 'private', channelId: g.channel!.id }),
    });
  };
  const draft = (acc: string, o: Partial<YouTubeOptions> = {}, x: P.PostInput = {}) =>
    P.createPost(w.c, OWNER, w.brand.id, {
      title: 'My video',
      body: 'About it',
      mediaIds: [video()],
      targets: [{ accountId: acc, youtube: { ...answered, ...o } }],
      ...x,
    });
  const ready = (acc: string, o: Partial<YouTubeOptions> = {}, x: P.PostInput = {}, at = '2027-01-04T10:00') =>
    P.approvePost(w.c, OWNER, draft(acc, o, x).id, { scheduleAt: at });
  const get = (id: string) => P.getPost(w.c, OWNER, id),
    target = (id: string) => get(id).targets[0]!;
  const errors = (id: string) =>
    P.checkPost(w.c, OWNER, id)
      .issues.filter(i => i.level === 'error')
      .map(i => i.code);
  const warnings = (id: string) =>
    P.checkPost(w.c, OWNER, id)
      .issues.filter(i => i.level === 'warning')
      .map(i => i.code);
  const alerts = (like: string) => w.c.db.all('SELECT * FROM alerts WHERE resolved_at IS NULL AND key LIKE ?', like);
  const audits = (action: string) => w.c.db.all('SELECT * FROM audit WHERE action=?', action);
  const row = (accountId: string) => w.c.db.get('SELECT * FROM accounts WHERE id=?', accountId)!;
  const close = () => {
    G.closeFlows(w.c);
    w.close();
  };
  return { g, ...w, op, video, channel, prove, draft, ready, get, target, errors, warnings, alerts, audits, row, close };
}
type S = ReturnType<typeof setup>;

/** The browser coming back from Google. */
const visit = (url: string, o: { host?: string; method?: string } = {}) =>
  new Promise<{ status: number; body: string; headers: Record<string, any> }>((ok, no) => {
    const u = new URL(url),
      r = request(
        {
          host: '127.0.0.1',
          port: u.port,
          path: u.pathname + u.search,
          method: o.method ?? 'GET',
          agent: false,
          headers: o.host ? { host: o.host } : {},
        },
        res => {
          let body = '';
          res.on('data', d => {
            body += d;
          });
          res.on('end', () => ok({ status: res.statusCode!, body, headers: res.headers }));
        },
      );
    r.on('error', no);
    r.end();
  });
const settle = async (s: S, flow: string) => {
  for (let i = 0; i < 200; i++) {
    const v = G.flowState(s.c, OWNER, flow);
    if (v.status !== 'checking') return v;
    await new Promise(r => setTimeout(r, 5));
  }
  throw new Error('still checking');
};
const start = async (s: S, accountId?: string) => {
  G.saveClient(s.c, OWNER, clientFile());
  const v = await G.startFlow(s.c, OWNER, s.brand.id, accountId);
  const a = s.g.authorize(v.url!);
  return { v, ...a, back: (q: Record<string, string>) => `${a.redirect}/?${new URLSearchParams(q)}` };
};
const signIn = async (s: S, accountId?: string) => {
  const f = await start(s, accountId);
  await visit(f.back({ code: f.code, state: f.state }));
  return { ...f, result: await settle(s, f.v.flow) };
};
const connect = async (s: S) => {
  const f = await signIn(s);
  assert.equal(f.result.status, 'channel', f.result.message ?? '');
  return G.confirmFlow(s.c, OWNER, f.v.flow, s.g.channel!.id);
};
const liveCount = (s: S) => s.c.db.get("SELECT COUNT(*) n FROM accounts WHERE network='youtube'")!.n;

test('only the desktop client file from Google is accepted, and it is never given back', async () => {
  const s = setup();
  assert.deepEqual(G.clientStatus(s.c, OWNER), { ready: false, projectId: null });
  for (const [bad, why] of [
    ['not json', /could not be read/],
    [JSON.stringify({ web: {} }), /Desktop app/],
    [clientFile({ client_id: 'abc.example.com' }), /client/],
    [clientFile({ client_secret: '' }), /secret/],
    [clientFile({ token_uri: 'https://evil.example/token' }), /Google/],
    [clientFile({ auth_uri: 'http://accounts.google.com/o/oauth2/auth' }), /Google/],
  ] as const)
    assert.throws(() => G.saveClient(s.c, OWNER, bad), why);
  assert.throws(
    () => G.saveClient(s.c, OWNER, '{"installed": ' + CLIENT_SECRET),
    (e: Error) => !e.message.includes('FAKE'),
  );
  assert.deepEqual(await s.op('google_client_save', { json: clientFile() }), { ready: true, projectId: 'fake-project' });
  assert.deepEqual(await s.op('google_client_status'), { ready: true, projectId: 'fake-project' });
  const stored = s.c.db.get("SELECT value FROM settings WHERE key='google_client'")!.value;
  assert.ok(!stored.includes('FAKE') && !stored.includes(CLIENT_ID));
  for (const n of [
    'google_client_status',
    'google_client_save',
    'google_connect_start',
    'google_connect_state',
    'google_connect_confirm',
    'google_connect_cancel',
  ]) {
    const o = OPS.find(x => x.name === n)!;
    assert.equal(o.scope, 'owner', n);
    assert.equal(o.mcp, false, n);
  }
  s.close();
});

test('the sign-in asks for exactly two permissions, with PKCE, on a loopback address', async () => {
  const s = setup(),
    f = await start(s),
    u = new URL(f.v.url!);
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.deepEqual(u.searchParams.get('scope')!.split(' '), [SCOPE_UPLOAD, SCOPE_READ]);
  assert.deepEqual(
    [
      u.searchParams.get('response_type'),
      u.searchParams.get('code_challenge_method'),
      u.searchParams.get('prompt'),
      u.searchParams.get('client_id'),
    ],
    ['code', 'S256', 'consent', CLIENT_ID],
  );
  assert.match(f.redirect, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(Buffer.from(f.state, 'base64url').length >= 32);
  const page = await visit(f.back({ code: f.code, state: f.state }));
  const done = await settle(s, f.v.flow);
  const sent = new URLSearchParams(s.g.of('token')[0]!.body),
    verifier = sent.get('code_verifier')!;
  assert.ok(verifier.length >= 43);
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), u.searchParams.get('code_challenge'));
  assert.equal(page.status, 200);
  assert.match(page.body, /close this tab and go back to Social Media Management/);
  assert.ok(!page.body.includes(f.code) && !page.body.includes(f.state));
  assert.deepEqual(
    [
      page.headers['cache-control'],
      page.headers['referrer-policy'],
      page.headers['x-content-type-options'],
      page.headers['content-security-policy'],
    ],
    ['no-store', 'no-referrer', 'nosniff', "default-src 'none'"],
  );
  assert.equal(done.status, 'channel');
  assert.deepEqual(done.channel, {
    id: s.g.channel!.id,
    title: 'Fake Channel',
    handle: '@fakechannel',
    url: 'https://www.youtube.com/channel/' + s.g.channel!.id,
  });
  assert.equal(done.url, null);
  assert.equal(liveCount(s), 0, 'nothing is stored before the owner confirms');
  assert.ok(!JSON.stringify(done).includes(verifier));
  // Replayed: the listener is gone.
  await assert.rejects(visit(f.back({ code: f.code, state: f.state })));
  s.close();
});

test('a wrong or missing state, another host or method does not use up the sign-in', async () => {
  const s = setup(),
    f = await start(s),
    good = { code: f.code, state: f.state },
    port = new URL(f.redirect).port;
  assert.equal((await visit(f.back({ code: f.code, state: 'x'.repeat(43) }))).status, 400);
  assert.equal((await visit(f.back({ code: f.code }))).status, 400);
  assert.equal((await visit(f.back(good), { host: 'localhost:' + port })).status, 400);
  assert.equal((await visit(f.back(good), { host: 'evil.example' })).status, 400);
  assert.equal((await visit(f.back(good), { method: 'POST' })).status, 404);
  assert.equal((await visit(f.redirect + '/favicon.ico')).status, 404);
  const echo = await visit(f.back({ error: '<script>alert(1)</script>', state: 'no' }));
  assert.ok(!echo.body.includes('<script>'));
  assert.equal(G.flowState(s.c, OWNER, f.v.flow).status, 'waiting');
  assert.equal(s.g.of('token').length, 0);
  await visit(f.back(good));
  assert.equal((await settle(s, f.v.flow)).status, 'channel');
  s.close();
});

test('cancelling after Google said yes gives the permission back, unless another channel uses it', async () => {
  const s = setup();
  let f = await signIn(s);
  assert.equal(f.result.status, 'channel');
  G.cancelFlow(s.c, OWNER, f.v.flow);
  for (let i = 0; i < 50 && !s.g.revoked.length; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(s.g.revoked.length, 1);
  s.channel();
  f = await signIn(s);
  await G.cancelFlow(s.c, OWNER, f.v.flow);
  assert.equal(s.g.revoked.length, 1);
  assert.match(s.alerts('google_grant')[0]!.message, /myaccount\.google\.com/);
  s.close();
});
test('a permission that is not used is always given back: a newer sign-in, too late, no channel, a missing permission', async () => {
  let s = setup();
  const f = await signIn(s);
  s.g.failNext({ on: 'revoke', how: 'drop' });
  await G.startFlow(s.c, OWNER, s.brand.id);
  assert.equal(s.alerts('google_grant').length, 1, 'told when it did not work');
  s.close();
  s = setup();
  await signIn(s);
  await G.startFlow(s.c, OWNER, s.brand.id);
  assert.equal(s.g.revoked.length, 1);
  s.close();
  s = setup();
  const late = await signIn(s);
  s.pass(11 * MIN);
  assert.equal(G.flowState(s.c, OWNER, late.v.flow).status, 'failed');
  await new Promise(r => setTimeout(r, 30));
  assert.equal(s.g.revoked.length, 1);
  s.close();
  for (const change of [
    (x: S) => {
      x.g.channel = null;
    },
    (x: S) => {
      x.g.scope = SCOPE_UPLOAD;
    },
  ]) {
    s = setup();
    change(s);
    assert.equal((await signIn(s)).result.status, 'failed');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(s.g.revoked.length, 1);
    s.close();
  }
  assert.ok(f);
});
test('denied, an unticked box, no refresh token or no channel: a clear message and nothing saved', async () => {
  const denied = setup(),
    f = await start(denied);
  await visit(f.back({ error: 'access_denied', state: f.state }));
  const d = await settle(denied, f.v.flow);
  assert.equal(d.status, 'failed');
  assert.match(d.message!, /did not give/i);
  denied.close();
  for (const [change, why] of [
    [
      (s: S) => {
        s.g.scope = SCOPE_UPLOAD;
      },
      /both boxes/,
    ],
    [
      (s: S) => {
        s.g.scope = SCOPE_READ;
      },
      /both boxes/,
    ],
    [
      (s: S) => {
        s.g.giveRefresh = false;
      },
      /try again/i,
    ],
    [
      (s: S) => {
        s.g.channel = null;
      },
      /no YouTube channel/,
    ],
  ] as const) {
    const s = setup();
    change(s);
    const r = await signIn(s);
    assert.equal(r.result.status, 'failed');
    assert.match(r.result.message!, why);
    assert.equal(liveCount(s), 0);
    assert.throws(() => G.confirmFlow(s.c, OWNER, r.v.flow, 'UCx'));
    s.close();
  }
});

test('one sign-in per brand, ten minutes at most, and cancel closes it', async () => {
  const s = setup(),
    a = await start(s),
    b = await start(s);
  await assert.rejects(visit(a.back({ code: a.code, state: a.state })));
  assert.equal(G.flowState(s.c, OWNER, a.v.flow).status, 'failed');
  assert.deepEqual(await s.op('google_connect_cancel', { flow: b.v.flow }), { cancelled: true });
  await assert.rejects(visit(b.back({ code: b.code, state: b.state })));
  const c = await start(s);
  assert.equal(Date.parse(c.v.expiresAt) - s.c.now().getTime(), 10 * MIN);
  s.pass(11 * MIN);
  assert.equal(G.flowState(s.c, OWNER, c.v.flow).status, 'failed');
  await assert.rejects(visit(c.back({ code: c.code, state: c.state })));
  const d = await signIn(s);
  s.pass(11 * MIN);
  assert.throws(() => G.confirmFlow(s.c, OWNER, d.v.flow, s.g.channel!.id));
  assert.equal(liveCount(s), 0);
  const e = await start(s);
  G.closeFlows(s.c);
  await assert.rejects(visit(e.back({ code: e.code, state: e.state })));
  s.close();
});

test('confirming stores the sign-in sealed, with its end date, and only for the channel that was shown', async () => {
  const s = setup(),
    f = await signIn(s);
  assert.throws(() => G.confirmFlow(s.c, OWNER, f.v.flow, 'UCwrong'), /channel/);
  assert.equal(liveCount(s), 0);
  const acc = await s.op('google_connect_confirm', { flow: f.v.flow, channelId: s.g.channel!.id });
  assert.equal(acc.network, 'youtube');
  assert.equal(acc.handle, '@fakechannel');
  assert.ok(Array.isArray(acc.notes));
  assert.equal(acc.signInUntil, new Date(s.c.now().getTime() + 7 * DAY).toISOString());
  const cred = s.c.vault.open<Record<string, string>>(s.row(acc.id).credentials, 'account:' + acc.id);
  assert.deepEqual(Object.keys(cred).sort(), ['channelId', 'clientId', 'clientSecret', 'grantedAt', 'refreshToken', 'uploadsPlaylistId']);
  assert.ok(Object.values(cred).every(v => typeof v === 'string'));
  assert.match(s.audits('account.connected')[0]!.detail, new RegExp(s.g.channel!.id));
  assert.throws(() => G.confirmFlow(s.c, OWNER, f.v.flow, s.g.channel!.id));
  // Google's own end date wins over the seven days.
  s.g.refreshExpiresIn = 3600;
  const again = await signIn(s, acc.id);
  const r = G.confirmFlow(s.c, OWNER, again.v.flow, s.g.channel!.id);
  assert.equal(r.id, acc.id);
  assert.equal(r.signInUntil, new Date(s.c.now().getTime() + HOUR).toISOString());
  assert.equal(liveCount(s), 1);
  // Another channel on reconnect is refused.
  s.g.channel = { id: 'UCsecond', title: 'Second', handle: '@second', uploads: 'UUsecond' };
  const other = await signIn(s, acc.id);
  assert.throws(() => G.confirmFlow(s.c, OWNER, other.v.flow, 'UCsecond'), /different account/);
  await assert.rejects(connectLive(s.c, OWNER, s.brand.id, 'youtube', {}), /Google/);
  await assert.rejects(
    s.op('account_connect', { brandId: s.brand.id, network: 'youtube', credentials: { refreshToken: 'typed' } }),
    /Google/,
  );
  s.close();
});

test('no secret appears in any answer, audit line, alert or error', async () => {
  const s = setup(),
    seen: unknown[] = [],
    f = await start(s);
  seen.push(f.v);
  await visit(f.back({ code: f.code, state: f.state }));
  seen.push(await settle(s, f.v.flow));
  const acc = await s.op('google_connect_confirm', { flow: f.v.flow, channelId: s.g.channel!.id });
  seen.push(acc);
  s.prove(acc.id);
  const p = s.ready(acc.id);
  s.g.failNext({ on: 'chunk', how: 'drop' });
  s.g.failNext({ on: 'query', how: 'drop', times: 99 });
  s.pass(HOUR);
  await publishTick(s.c);
  seen.push(s.get(p.id));
  const address = JSON.parse(
    s.c.vault.open<string>(s.c.db.get('SELECT upload u FROM post_targets WHERE post_id=?', p.id)!.u, 'upload:' + s.target(p.id).id),
  ).url;
  assert.ok(
    !s.c.db.get('SELECT upload u FROM post_targets WHERE post_id=?', p.id)!.u.includes('upload_id'),
    'the session address is sealed',
  );
  s.g.faults.length = 0;
  s.pass(2 * MIN);
  await publishTick(s.c);
  s.g.broken = 'invalid_grant';
  s.pass(20 * MIN);
  await publishTick(s.c);
  await renewKeys(s.c);
  for (const name of ['google_client_status', 'history', 'settings_get']) seen.push(await s.op(name));
  seen.push(
    await s.op('accounts_list', { brandId: s.brand.id }),
    await s.op('overview', { brandId: s.brand.id }),
    await s.op('posts_list', { brandId: s.brand.id }),
    await s.op('post_get', { id: p.id }),
    await s.op('account_remove', { id: acc.id }).catch(e => e.message),
  );
  seen.push(
    s.c.db.all('SELECT * FROM audit'),
    s.c.db.all('SELECT * FROM alerts'),
    s.c.db.all('SELECT * FROM publish_attempts'),
    s.c.db.all('SELECT error FROM post_targets'),
  );
  const verifier = new URLSearchParams(s.g.of('token')[0]!.body).get('code_verifier')!,
    all = JSON.stringify(seen);
  for (const secret of [CLIENT_SECRET, f.code, verifier, address, 'upload_id', ...s.g.refresh, ...s.g.access])
    assert.ok(!all.includes(secret), 'leaked: ' + secret);
  s.close();
});

test('options are stored, carried over to copies and repeats, and approvals of other posts stay valid', async () => {
  const s = setup(),
    yt = s.channel({ proven: true }),
    other = s.account('live');
  // The old formula, exactly as it was, for posts without options.
  const q = P.createPost(s.c, OWNER, s.brand.id, { body: 'x', targets: [{ accountId: other }] }),
    row = s.c.db.get('SELECT * FROM posts WHERE id=?', q.id)!;
  assert.equal(
    q.contentHash,
    sha256(
      JSON.stringify([
        row.brand_id,
        row.title,
        row.body,
        row.hashtags,
        row.link,
        row.ai_label,
        row.recurrence,
        [],
        [[other, null, 'live']],
      ]),
    ),
  );
  assert.equal(q.targets[0]!.youtube, null);
  assert.throws(() => P.createPost(s.c, OWNER, s.brand.id, { targets: [{ accountId: other, youtube: answered }] }), /YouTube/);
  const p = P.createPost(s.c, OWNER, s.brand.id, { title: 'T', mediaIds: [s.video()], targets: [{ accountId: yt }] });
  assert.deepEqual(p.targets[0]!.youtube, YT_DEFAULTS);
  assert.deepEqual([p.targets[0]!.remote, p.targets[0]!.upload], [null, null]);
  P.updatePost(s.c, OWNER, p.id, { targets: [{ accountId: yt, youtube: answered }] });
  P.updatePost(s.c, OWNER, p.id, { targets: [{ accountId: yt, text: 'own text' }] });
  assert.deepEqual(s.target(p.id).youtube, answered);
  const approved = P.approvePost(s.c, OWNER, p.id);
  P.updatePost(s.c, OWNER, p.id, { targets: [{ accountId: yt, text: 'own text', youtube: { ...answered, privacy: 'public' } }] });
  assert.notEqual(s.get(p.id).contentHash, approved.contentHash);
  assert.equal(s.get(p.id).status, 'draft');
  assert.deepEqual(P.duplicatePost(s.c, OWNER, p.id).targets[0]!.youtube, { ...answered, privacy: 'public' });
  assert.deepEqual((await s.op('post_repurpose', { id: p.id, accountIds: [yt] })).post.targets[0].youtube, {
    ...answered,
    privacy: 'public',
  });
  await assert.rejects(async () =>
    s.op('post_create', { brandId: s.brand.id, targets: [{ accountId: yt, youtube: { ...answered, publishAt: 'x' } }] }),
  );
  await assert.rejects(async () =>
    s.op('post_create', { brandId: s.brand.id, targets: [{ accountId: yt, youtube: { privacy: 'private' } }] }),
  );
  const r = s.ready(yt, {}, { recurrence: { unit: 'day', every: 1, until: '2027-01-08' } });
  s.pass(HOUR);
  await publishTick(s.c);
  const next = P.listPosts(s.c, OWNER, { brandId: s.brand.id, status: 'scheduled' })[0]!;
  assert.notEqual(next.id, r.id);
  assert.deepEqual(next.targets[0]!.youtube, answered);
  assert.deepEqual([next.targets[0]!.remote, next.targets[0]!.upload, next.targets[0]!.remoteId], [null, null, null]);
  s.close();
});

test('the first real upload must be private and quiet; afterwards the other choices open up', async () => {
  const s = setup(),
    a = s.channel(),
    pub = s.draft(a, { privacy: 'public' });
  assert.ok(s.errors(pub.id).includes('yt_first_private'));
  assert.match(
    P.checkPost(s.c, OWNER, pub.id).issues.find(i => i.code === 'yt_first_private')!.message,
    /The first real upload must be private and without a message to subscribers\. After YouTube has finished checking that video, the other choices open up\./,
  );
  for (const o of [{ privacy: 'unlisted' as const }, { notifySubscribers: true }])
    assert.deepEqual(s.errors(s.draft(a, o).id), ['yt_first_private']);
  // A practice account is free to try everything.
  assert.deepEqual(s.errors(s.draft(s.account('simulated', 'youtube'), { privacy: 'public' }).id), []);
  const first = s.ready(a);
  s.pass(HOUR);
  await publishTick(s.c);
  assert.equal(s.target(first.id).status, 'published');
  assert.ok(s.errors(pub.id).includes('yt_first_private'), 'still being checked by YouTube');
  s.g.process();
  s.pass(MIN);
  await publishTick(s.c);
  assert.equal(s.target(first.id).remote!.state, 'ready');
  assert.ok(!s.errors(pub.id).includes('yt_first_private'));
  s.close();
});

test('YouTube problems block approval, and the warnings say what to watch', async () => {
  const s = setup(),
    a = s.channel({ proven: true });
  const open = P.createPost(s.c, OWNER, s.brand.id, { title: 'a<b', body: 'x', mediaIds: [s.video()], targets: [{ accountId: a }] });
  const found = P.checkPost(s.c, OWNER, open.id).issues.filter(i => i.level === 'error');
  assert.deepEqual(
    found.map(i => i.code),
    ['yt_title', 'yt_kids', 'yt_ai', 'yt_paid'],
  );
  assert.ok(found.every(i => i.accountId === a && i.message.startsWith('YouTube (@fakechannel): ')));
  assert.ok(s.warnings(s.draft(a, {}, { mediaIds: [s.video(100, { ai: true })], aiLabel: true }).id).includes('yt_ai_mismatch'));
  assert.deepEqual(s.warnings(s.draft(a, {}, { plannedAt: '2027-01-12T10:00' }).id), ['yt_sign_in_ends']);
  assert.match(
    P.checkPost(s.c, OWNER, s.draft(a, {}, { plannedAt: '2027-01-12T10:00' }).id).issues[0]!.message,
    /Google will probably have ended the sign-in by then\. Reconnect before that time\./,
  );
  assert.deepEqual(s.warnings(s.draft(a, {}, { recurrence: { unit: 'week', every: 1, until: '2027-03-01' } }).id), ['yt_repeat']);
  const data = randomBytes(500),
    one = s.video(0, { data }),
    p = s.ready(a, {}, { mediaIds: [one] });
  assert.deepEqual(s.warnings(p.id), []);
  s.pass(HOUR);
  await publishTick(s.c);
  assert.deepEqual(s.warnings(s.draft(a, {}, { mediaIds: [one] }).id), ['yt_duplicate']);
  s.close();
});

test('publishing stores the id, counts the bytes, and follows YouTube until the video is ready', async () => {
  const s = setup(),
    a = s.channel({ proven: true }),
    p = s.ready(a),
    during: unknown[] = [];
  s.g.onChunk = () => {
    during.push(s.target(p.id).upload);
  };
  s.pass(HOUR);
  await publishTick(s.c);
  assert.deepEqual(during, [
    { sent: 0, total: 2 * KB + 9 },
    { sent: KB, total: 2 * KB + 9 },
    { sent: 2 * KB, total: 2 * KB + 9 },
  ]);
  let t = s.target(p.id);
  assert.equal(t.status, 'published');
  assert.equal(t.url, 'https://www.youtube.com/watch?v=' + s.g.videos[0]!.id);
  assert.deepEqual([t.upload, t.remote, t.confirmedAt], [null, null, null]);
  assert.equal(s.c.db.get('SELECT upload u FROM post_targets WHERE id=?', t.id)!.u, null);
  assert.equal(s.g.of('videos').length, 0);
  const next = () => s.c.db.get('SELECT next_check_at n FROM post_targets WHERE id=?', t.id)!.n as string | null,
    wait = () => Date.parse(next()!) - s.c.now().getTime();
  assert.equal(wait(), 30e3);
  s.pass(30e3);
  await publishTick(s.c);
  assert.equal(s.target(p.id).remote!.state, 'processing');
  assert.equal(s.target(p.id).confirmedAt, null);
  assert.equal(wait(), 2 * MIN);
  s.pass(31 * MIN);
  await publishTick(s.c);
  assert.equal(wait(), HOUR);
  s.g.process();
  s.pass(HOUR);
  await publishTick(s.c);
  t = s.target(p.id);
  assert.equal(t.remote!.state, 'ready');
  assert.ok(t.confirmedAt);
  assert.equal(wait(), 25 * DAY, 'looked at again within the 30 days YouTube allows');
  for (const action of ['post.upload_started', 'post.published', 'post.processed']) assert.equal(s.audits(action).length, 1, action);
  assert.match(s.audits('post.processed')[0]!.detail, new RegExp(`${s.g.videos[0]!.id}.*private.*${s.g.channel!.id}`));
  s.close();
});

test('checking now asks YouTube at once, and an ended sign-in then asks for a reconnect', async () => {
  const s = setup(),
    a = s.channel({ proven: true }),
    p = s.ready(a),
    id = s.target(p.id).id;
  await assert.rejects(s.op('post_result_check', { id }), /not been published/);
  s.pass(HOUR);
  await publishTick(s.c);
  s.g.process();
  await s.op('post_result_check', { id });
  assert.equal(s.target(p.id).remote!.state, 'ready');
  s.g.broken = 'invalid_grant';
  s.g.endAccessTokens();
  await assert.rejects(s.op('post_result_check', { id }), /Reconnect/);
  assert.equal(s.row(a).status, 'needs_reconnect');
  s.close();
});
test('processing that fails or a video that disappears raises an alert; after 48 hours it is asked once a day', async () => {
  for (const [change, state] of [
    [
      (s: S) => {
        s.g.process('rejected');
        s.g.videos[0]!.rejectionReason = 'copyright';
      },
      'failed',
    ],
    [
      (s: S) => {
        s.g.videos.length = 0;
      },
      'gone',
    ],
  ] as const) {
    const s = setup(),
      p = s.ready(s.channel({ proven: true }));
    s.pass(HOUR);
    await publishTick(s.c);
    change(s);
    s.pass(MIN);
    await publishTick(s.c);
    const t = s.target(p.id);
    assert.equal(t.status, 'published');
    assert.equal(t.remote!.state, state);
    assert.ok(t.error);
    assert.equal(s.c.db.all('SELECT * FROM alerts WHERE resolved_at IS NULL').length, 1);
    s.pass(DAY);
    const n = s.g.of('videos').length;
    await publishTick(s.c);
    assert.equal(s.g.of('videos').length, n);
    s.close();
  }
  const s = setup(),
    p = s.ready(s.channel({ proven: true }));
  s.pass(HOUR);
  await publishTick(s.c);
  s.pass(49 * HOUR);
  await publishTick(s.c);
  assert.equal(
    s.c.db.get('SELECT next_check_at n FROM post_targets WHERE id=?', s.target(p.id).id)!.n,
    new Date(s.c.now().getTime() + DAY).toISOString(),
  );
  s.close();
});

test('a privacy that differs from what was approved is an error alert', async () => {
  const s = setup(),
    p = s.ready(s.channel({ proven: true }));
  s.g.result = { privacy: 'public' };
  s.pass(HOUR);
  await publishTick(s.c);
  const id = s.target(p.id).id;
  assert.equal(s.alerts('ytcheck:' + id)[0]!.level, 'error');
  s.g.process();
  s.pass(MIN);
  await publishTick(s.c);
  assert.equal(s.alerts('ytcheck:' + id).length, 1);
  assert.match(s.alerts('ytcheck:' + id)[0]!.message, /public/);
  s.close();
});

test('the answer to the last byte is lost: exactly one video', async () => {
  const s = setup(),
    p = s.ready(s.channel({ proven: true }));
  s.g.failNext({ on: 'chunk', how: 'lost', after: 2 });
  s.g.failNext({ on: 'query', how: 'drop', times: ytLimits.tries });
  s.pass(HOUR);
  await publishTick(s.c);
  const t = s.target(p.id);
  assert.equal(t.status, 'published');
  assert.equal(s.g.videos.length, 1);
  assert.equal(t.remoteId, s.g.videos[0]!.id);
  assert.equal(s.g.of('session').length, 1);
  s.close();
});

test('a crash during the upload: the lease ends and the same session is resumed', async () => {
  const s = setup(),
    p = s.ready(s.channel({ proven: true }));
  let release = () => {};
  s.g.onChunk = async n => {
    if (n === 2)
      await new Promise<void>(r => {
        release = r;
      });
  };
  s.pass(HOUR);
  const stuck = publishTick(s.c, 'uploads');
  while (s.g.of('chunk').length < 2) await new Promise(r => setTimeout(r, 5));
  s.pass(16 * MIN);
  await publishTick(s.c, 'quick');
  assert.equal(s.target(p.id).status, 'publishing', 'the quick pass leaves uploads alone');
  s.g.onChunk = null;
  await publishTick(s.c);
  assert.equal(s.target(p.id).status, 'published');
  assert.equal(s.g.videos.length, 1);
  assert.equal(s.g.of('session').length, 1);
  assert.equal(s.audits('post.upload_resumed').length, 1);
  // The old attempt wakes up: it has lost its turn and stops.
  const n = s.g.of('chunk').length;
  release();
  await stuck;
  assert.ok(s.g.of('chunk').length <= n + 1);
  assert.equal(s.g.videos.length, 1);
  assert.equal(s.target(p.id).status, 'published');
  s.close();
});

test('pausing stops an upload between chunks, without using up an attempt, and it goes on later', async () => {
  const s = setup(),
    p = s.ready(s.channel({ proven: true }));
  s.g.onChunk = () => {
    setSetting(s.c, 'publishing_paused', 'yes');
  };
  s.pass(HOUR);
  await publishTick(s.c);
  assert.deepEqual([s.target(p.id).status, s.target(p.id).attempts], ['scheduled', 0]);
  assert.equal(s.g.of('chunk').length, 1);
  s.g.onChunk = null;
  setSetting(s.c, 'publishing_paused', 'no');
  s.pass(MIN);
  await publishTick(s.c, 'uploads', () => false);
  assert.equal(s.g.videos.length, 0, 'without the lead nothing is sent');
  await publishTick(s.c);
  assert.equal(s.target(p.id).status, 'published');
  assert.equal(s.g.of('session').length, 1);
  s.close();
});

test('a second video that waited for the first is still sent, but not after the computer slept', async () => {
  for (const sleep of [false, true]) {
    const s = setup(),
      a = s.channel({ proven: true }),
      one = s.ready(a),
      two = s.ready(a);
    let release = () => {};
    s.g.onChunk = async n => {
      if (n === 1)
        await new Promise<void>(r => {
          release = r;
        });
    };
    s.pass(HOUR);
    const big = publishTick(s.c, 'uploads');
    while (!s.g.of('chunk').length) await new Promise(r => setTimeout(r, 5));
    if (sleep) s.pass(40 * MIN);
    else
      for (let i = 0; i < 10; i++) {
        s.pass(4 * MIN);
        await publishTick(s.c, 'quick');
      }
    release();
    await big;
    await publishTick(s.c);
    const states = [one, two].map(p => s.target(p.id).status).sort();
    assert.deepEqual(states, sleep ? ['missed', 'published'] : ['published', 'published']);
    s.close();
  }
});
test('after a restart an upload goes on at once, also when it is more than 30 minutes late, but not after a day', async () => {
  for (const [late, end] of [
    [50 * MIN, 'published'],
    [25 * HOUR, 'missed'],
  ] as const) {
    const s = setup(),
      p = s.ready(s.channel({ proven: true }));
    let release = () => {};
    s.g.onChunk = async n => {
      if (n === 2)
        await new Promise<void>(r => {
          release = r;
        });
    };
    s.pass(HOUR);
    const dead = publishTick(s.c, 'uploads');
    while (s.g.of('chunk').length < 2) await new Promise(r => setTimeout(r, 5));
    s.pass(late);
    assert.equal(releaseUploads(s.c), 1);
    await publishTick(s.c);
    s.pass(MIN);
    await publishTick(s.c);
    assert.equal(s.target(p.id).status, end);
    assert.equal(s.g.of('session').length, 1);
    release();
    await dead;
    assert.equal(s.g.videos.length, end === 'published' ? 1 : 0);
    assert.equal(s.target(p.id).status, end);
    s.close();
  }
});
test('being offline after an interruption is no reason to ask the owner while no video can exist', async () => {
  const s = setup(),
    p = s.ready(s.channel({ proven: true }));
  let release = () => {};
  s.g.onChunk = async n => {
    if (n === 1)
      await new Promise<void>(r => {
        release = r;
      });
  };
  s.pass(HOUR);
  const dead = publishTick(s.c, 'uploads');
  while (!s.g.of('chunk').length) await new Promise(r => setTimeout(r, 5));
  releaseUploads(s.c);
  s.g.failNext({ on: 'query', how: 'drop', times: 3 });
  for (let i = 0; i < 3; i++) await publishTick(s.c);
  assert.equal(s.target(p.id).status, 'unknown');
  await publishTick(s.c);
  s.pass(MIN);
  await publishTick(s.c);
  assert.equal(s.target(p.id).status, 'published');
  release();
  await dead;
  assert.equal(s.g.videos.length, 1);
  s.close();
});
test('a reconnect during an upload is not undone by the old sign-in', async () => {
  const s = setup(),
    a = s.channel({ proven: true }),
    p = s.ready(a),
    cred = s.c.vault.open<Record<string, string>>(s.row(a).credentials, 'account:' + a);
  s.g.onChunk = n => {
    if (n === 1) {
      s.g.refresh.delete(cred.refreshToken!);
      s.g.endAccessTokens();
      s.c.db.update('accounts', a, { credentials: s.c.vault.seal({ ...cred, refreshToken: s.g.issue().refreshToken }, 'account:' + a) });
      s.g.access.clear();
    }
  };
  s.pass(HOUR);
  await publishTick(s.c);
  assert.equal(s.row(a).status, 'connected');
  await publishTick(s.c);
  assert.equal(s.target(p.id).status, 'published');
  assert.equal(s.g.videos.length, 1);
  s.close();
});
test('a practice post from before the YouTube choices still finishes', async () => {
  const s = setup(),
    a = s.account('simulated', 'youtube'),
    p = P.createPost(s.c, OWNER, s.brand.id, { title: 'T', body: 'x', mediaIds: [s.video()], targets: [{ accountId: a }] });
  s.c.db.run('UPDATE post_targets SET options=NULL WHERE post_id=?', p.id);
  P.approvePost(s.c, OWNER, p.id, { scheduleAt: '2027-01-04T10:00' });
  s.pass(HOUR);
  await publishTick(s.c);
  assert.equal(s.target(p.id).status, 'published');
  s.close();
});
test('a removed channel is not asked again, and data is dropped after 29 days without a sign-in', async () => {
  const s = setup(),
    a = s.channel({ proven: true }),
    p = s.ready(a);
  s.pass(HOUR);
  await publishTick(s.c);
  s.g.process();
  await s.op('post_result_check', { id: s.target(p.id).id });
  s.g.videos[0]!.statistics = { viewCount: '3' };
  await collectMetrics(s.c, s.brand.id);
  s.g.broken = 'invalid_grant';
  s.pass(DAY);
  await renewKeys(s.c);
  assert.ok(s.target(p.id).remote);
  s.pass(29 * DAY);
  await renewKeys(s.c);
  assert.equal(s.target(p.id).remote, null);
  assert.equal(s.c.db.all('SELECT 1 FROM metrics WHERE account_id=?', a).length, 0);
  assert.ok(
    !s.errors(s.draft(a, { privacy: 'public' }).id).includes('yt_first_private'),
    'the history still proves the first private video',
  );
  await removeAccount(s.c, OWNER, a);
  await assert.rejects(s.op('post_result_check', { id: s.target(p.id).id }), /was removed/);
  assert.equal(s.row(a).remote_account_id, null);
  assert.equal(s.row(a).handle, 'Removed channel');
  assert.equal(s.alerts('reconnect:%').length, 0);
  s.close();
});
test('only the owner can bring back a post that was given up; the Google file can be deleted', async () => {
  const s = setup(),
    p = s.ready(s.channel({ proven: true })),
    id = s.target(p.id).id;
  s.pass(2 * HOUR);
  await publishTick(s.c);
  resolveTarget(s.c, OWNER, id, 'give_up');
  assert.throws(
    () => resolveTarget(s.c, { kind: 'token', name: 'x', scopes: ['read', 'draft', 'approve', 'publish'] } as Actor, id, 'send_again'),
    /Only the owner/,
  );
  G.saveClient(s.c, OWNER, clientFile());
  assert.equal((await s.op('google_client_delete')).ready, false);
  s.close();
});
test('Check now takes over a new channel name and handle, and changes nothing else', async () => {
  const s = setup(),
    a = s.channel({ proven: true }),
    p = s.ready(a),
    before = s.row(a),
    hash = s.get(p.id).contentHash,
    sent = s.c.db.all('SELECT * FROM post_targets ORDER BY id');
  s.g.channel!.title = 'New Name';
  s.g.channel!.handle = '@New-Name';
  const v = await s.op('account_check', { id: a });
  assert.equal(v.displayName, 'New Name');
  assert.equal(v.handle, '@New-Name');
  assert.equal(v.status, 'connected');
  const now = s.row(a);
  for (const k of ['id', 'remote_account_id', 'credentials', 'sign_in_until', 'key_refreshed_at', 'daily_limit', 'created_at'])
    assert.equal(now[k], before[k], k);
  assert.deepEqual(s.c.db.all('SELECT * FROM post_targets ORDER BY id'), sent);
  assert.equal(s.get(p.id).contentHash, hash);
  assert.equal(s.g.revoked.length, 0);
  assert.equal(s.audits('account.renamed').length, 1);
  assert.ok(!s.audits('account.renamed')[0]!.detail.includes('New Name'), 'names from YouTube must be deletable, the audit is not');
  await s.op('account_check', { id: a });
  assert.equal(s.audits('account.renamed').length, 1, 'only a real change is recorded');
  s.pass(HOUR);
  await publishTick(s.c);
  assert.equal(s.target(p.id).status, 'published', 'the approval from before the new name still counts');
  assert.equal(s.target(p.id).handle, '@New-Name');
  s.close();
});
test('Check now keeps the old name when the channel number differs, YouTube is down, or YouTube sends no name', async () => {
  const s = setup(),
    a = s.channel(),
    names = () => [s.row(a).handle, s.row(a).display_name],
    old = names(),
    real = s.g.channel!;
  s.g.channel = { ...real, title: '', handle: '' };
  await s.op('account_check', { id: a });
  assert.deepEqual(names(), old);
  s.g.channel = { ...real, title: 'Down', handle: '@down' };
  s.g.failNext({ on: 'channels', how: { status: 503 }, times: 9 });
  assert.ok((await s.op('account_check', { id: a })).lastError);
  assert.deepEqual(names(), old);
  s.close();
  const t = setup(),
    b = t.channel();
  t.g.channel = { ...t.g.channel!, id: 'UCanotherchannel', title: 'Fake Channel', handle: '@fakechannel' };
  assert.equal(
    (await t.op('account_check', { id: b })).status,
    'needs_reconnect',
    'the same handle on another channel is not the same channel',
  );
  assert.notEqual(t.row(b).remote_account_id, 'UCanotherchannel');
  t.close();
});
test('a new name does not cancel the approval of a post for two channels', async () => {
  const s = setup(),
    a = s.channel({ proven: true }),
    first = { ...s.g.channel! },
    b = newId(),
    other = 'UCsecond00000000000000000';
  s.c.db.insert('accounts', {
    ...s.row(a),
    id: b,
    handle: '@middle',
    display_name: 'Second',
    remote_account_id: other,
    credentials: s.c.vault.seal({ ...s.c.vault.open<object>(s.row(a).credentials, 'account:' + a), channelId: other }, 'account:' + b),
  });
  const post = P.createPost(s.c, OWNER, s.brand.id, {
      title: 'T',
      body: 'x',
      mediaIds: [s.video()],
      targets: [a, b].map(accountId => ({ accountId, youtube: answered })),
    }),
    hash = s.get(post.id).contentHash;
  for (const handle of ['@aaa', '@zzz']) {
    s.g.channel = { ...first, handle };
    await s.op('account_check', { id: a });
    assert.equal(s.row(a).handle, handle);
    assert.equal(s.get(post.id).contentHash, hash, handle);
  }
  s.close();
});
test('another account number is never a working connection, on any network', async () => {
  const s = setup(),
    a = s.channel();
  s.c.adapters.youtube = { ...adapter, verify: async () => ({ remoteAccountId: 'other', handle: '@other', displayName: 'Other' }) };
  const v = await s.op('account_check', { id: a });
  assert.equal(v.status, 'needs_reconnect');
  assert.equal(v.handle, '@fakechannel');
  assert.equal(v.displayName, 'Fake Channel');
  s.close();
});
test('a handle in lower case gets the capitals of the channel name only when it is the same word', async () => {
  const s = setup(),
    a = s.channel(),
    see = async (title: string, handle: string) => {
      s.g.channel = { ...s.g.channel!, title, handle };
      return (await s.op('account_check', { id: a })).handle;
    };
  assert.equal(await see('Demo-Studio', '@demo-studio'), '@Demo-Studio');
  assert.equal(await see('Demo Studio', '@demo-studio'), '@demo-studio');
  assert.equal(await see('Other', '@demo-studio'), '@demo-studio');
  s.close();
});
test('a title without a handle does not replace the handle', async () => {
  const s = setup(),
    a = s.channel();
  s.g.channel = { ...s.g.channel!, title: 'Only Title', handle: '' };
  const v = await s.op('account_check', { id: a });
  assert.equal(v.handle, '@fakechannel');
  assert.equal(v.displayName, 'Only Title');
  s.close();
});
test('a failed check that ends after a removal or a reconnect leaves no error behind', async () => {
  const s = setup(),
    a = s.channel();
  let during = async () => {};
  s.c.adapters.youtube = {
    ...adapter,
    verify: async () => {
      await during();
      throw new NetworkError('transient', 'down');
    },
  };
  during = async () => {
    s.c.db.update('accounts', a, { credentials: s.c.vault.seal({ new: 'x' }, 'account:' + a) });
  };
  assert.equal((await s.op('account_check', { id: a })).lastError, null);
  assert.equal(s.alerts('check:%').length, 0);
  during = async () => {
    await removeAccount(s.c, OWNER, a);
  };
  await assert.rejects(s.op('account_check', { id: a }));
  assert.equal(s.row(a).last_error, null);
  assert.equal(s.alerts('check:%').length, 0);
  s.close();
});
test('a check that ends after a removal or a reconnect does not write over it', async () => {
  const s = setup(),
    a = s.channel(),
    verify = adapter.verify;
  let during = async () => {};
  s.c.adapters.youtube = {
    ...adapter,
    verify: async (x, f) => {
      const r = await verify(x, f);
      await during();
      return { ...r, displayName: 'Late', handle: '@late' };
    },
  };
  during = async () => {
    const cred = s.c.vault.open<Record<string, string>>(s.row(a).credentials, 'account:' + a);
    s.c.db.update('accounts', a, { credentials: s.c.vault.seal(cred, 'account:' + a), handle: '@newest', display_name: 'Newest' });
  };
  await s.op('account_check', { id: a });
  assert.equal(s.row(a).handle, '@newest');
  during = async () => {
    await removeAccount(s.c, OWNER, a);
  };
  await assert.rejects(s.op('account_check', { id: a }));
  assert.equal(s.row(a).display_name, 'Removed channel');
  assert.equal(s.row(a).credentials, null);
  s.close();
});
test('quick posts go out while an upload is running', async () => {
  const s = setup(),
    yt = s.channel({ proven: true }),
    v = s.ready(yt),
    q = P.createPost(s.c, OWNER, s.brand.id, { body: 'quick', targets: [{ accountId: s.account('live') }] });
  P.approvePost(s.c, OWNER, q.id, { scheduleAt: '2027-01-04T10:00' });
  let release = () => {};
  s.g.onChunk = async n => {
    if (n === 1)
      await new Promise<void>(r => {
        release = r;
      });
  };
  s.pass(HOUR);
  const big = publishTick(s.c, 'uploads');
  while (!s.g.of('chunk').length) await new Promise(r => setTimeout(r, 5));
  assert.equal(s.sent.length, 0);
  assert.equal(await publishTick(s.c, 'quick'), 1);
  assert.equal(s.sent.length, 1);
  assert.equal(s.target(v.id).status, 'publishing');
  release();
  await big;
  assert.equal(s.target(v.id).status, 'published');
  s.close();
});

test('an expired session never gives a second video; only the owner can start again', async () => {
  const s = setup(),
    p = s.ready(s.channel({ proven: true }));
  s.g.failNext({ on: 'chunk', how: 'drop', after: 1 });
  s.g.failNext({ on: 'query', how: 'drop', times: 99 });
  s.pass(HOUR);
  await publishTick(s.c);
  assert.equal(s.target(p.id).status, 'scheduled');
  s.g.faults.length = 0;
  s.g.expireSessions();
  s.pass(2 * MIN);
  await publishTick(s.c);
  assert.equal(s.target(p.id).status, 'needs_check');
  assert.equal(s.g.of('session').length, 1);
  assert.equal(s.g.videos.length, 0);
  resolveTarget(s.c, OWNER, s.target(p.id).id, 'send_again');
  await publishTick(s.c);
  assert.equal(s.target(p.id).status, 'published');
  assert.equal(s.g.of('session').length, 2);
  assert.equal(s.g.videos.length, 1);
  s.close();
});

test('send again keeps the upload, so a finished video is found instead of sent twice', async () => {
  const s = setup(),
    p = s.ready(s.channel({ proven: true }));
  s.g.failNext({ on: 'chunk', how: 'lost', after: 2 });
  s.g.failNext({ on: 'query', how: 'drop', times: 99 });
  s.pass(HOUR);
  await publishTick(s.c);
  assert.equal(s.target(p.id).status, 'needs_check');
  assert.equal(s.g.videos.length, 1);
  s.g.faults.length = 0;
  const n = s.g.of('chunk').length;
  resolveTarget(s.c, OWNER, s.target(p.id).id, 'send_again');
  await publishTick(s.c);
  assert.equal(s.target(p.id).status, 'published');
  assert.equal(s.g.videos.length, 1);
  assert.equal(s.g.of('session').length, 1);
  assert.equal(s.g.of('chunk').length, n);
  s.close();
});

test('an ended sign-in holds the post with one alert and no repeated calls, and sends after reconnecting', async () => {
  const s = setup();
  const acc = await connect(s);
  s.prove(acc.id);
  const p = s.ready(acc.id);
  s.g.broken = 'invalid_grant';
  s.g.endAccessTokens();
  s.pass(HOUR);
  await publishTick(s.c);
  let t = s.target(p.id);
  assert.equal(t.status, 'scheduled');
  assert.equal(t.attempts, 0);
  assert.match(t.error!, /^Waiting until you reconnect/);
  assert.equal(s.row(acc.id).status, 'needs_reconnect');
  const calls = s.g.calls.length;
  for (let i = 0; i < 5; i++) {
    s.pass(MIN);
    await publishTick(s.c);
  }
  assert.equal(s.g.calls.length, calls);
  assert.equal(s.alerts('reconnect:' + acc.id).length, 1);
  assert.equal(s.alerts('target:%').length, 0);
  assert.equal(s.audits('account.sign_in_ended').length, 1);
  s.g.broken = null;
  const again = await signIn(s, acc.id);
  G.confirmFlow(s.c, OWNER, again.v.flow, s.g.channel!.id);
  assert.equal(s.alerts('reconnect:%').length, 0);
  await publishTick(s.c);
  t = s.target(p.id);
  assert.equal(t.status, 'published');
  assert.equal(t.error, null);
  s.close();
});

test('a held post becomes missed after 30 minutes', async () => {
  const s = setup(),
    a = s.channel({ proven: true }),
    p = s.ready(a);
  s.g.broken = 'invalid_grant';
  s.pass(HOUR);
  await publishTick(s.c);
  s.pass(31 * MIN);
  await publishTick(s.c);
  assert.equal(s.target(p.id).status, 'missed');
  assert.equal(s.g.of('session').length, 0);
  s.close();
});

test('the owner is warned once, a day before the sign-in ends', async () => {
  const s = setup(),
    acc = await connect(s);
  s.pass(5 * DAY);
  await publishTick(s.c);
  assert.equal(s.alerts('signin:%').length, 0);
  s.pass(DAY + MIN);
  await publishTick(s.c);
  await publishTick(s.c);
  assert.equal(s.alerts('signin:%').length, 1);
  s.c.db.run('UPDATE alerts SET resolved_at=?', s.c.now().toISOString());
  await publishTick(s.c);
  assert.equal(s.alerts('signin:%').length, 0, 'dismissed stays dismissed');
  const t = setup(),
    b = await connect(t);
  t.pass(6 * DAY + MIN);
  await publishTick(t.c);
  const again = await signIn(t, b.id);
  G.confirmFlow(t.c, OWNER, again.v.flow, t.g.channel!.id);
  assert.equal(t.alerts('signin:%').length, 0);
  assert.ok(acc.id);
  s.close();
  t.close();
});

test('YouTube sign-ins are checked every 12 hours', async () => {
  const s = setup(),
    a = s.channel();
  s.pass(11 * HOUR);
  await renewKeys(s.c);
  assert.equal(s.g.of('token').length, 0);
  s.pass(2 * HOUR);
  await renewKeys(s.c);
  assert.equal(s.g.of('token').length, 1);
  s.pass(13 * HOUR);
  s.g.broken = 'invalid_grant';
  await renewKeys(s.c);
  assert.equal(s.row(a).status, 'needs_reconnect');
  s.close();
});

test('removing the account revokes at Google and deletes the numbers and the YouTube state', async () => {
  const s = setup(),
    acc = await connect(s);
  s.prove(acc.id);
  const p = s.ready(acc.id);
  s.pass(HOUR);
  await publishTick(s.c);
  s.g.process();
  s.g.videos[0]!.statistics = { viewCount: '3' };
  s.pass(MIN);
  await publishTick(s.c);
  await collectMetrics(s.c, s.brand.id);
  assert.ok(s.c.db.all('SELECT 1 FROM metrics WHERE account_id=?', acc.id).length);
  const token = s.c.vault.open<Record<string, string>>(s.row(acc.id).credentials, 'account:' + acc.id).refreshToken;
  const r = await removeAccount(s.c, OWNER, acc.id);
  assert.deepEqual(r, { removed: true, notes: [] });
  assert.deepEqual(s.g.revoked, [token]);
  assert.equal(s.row(acc.id).credentials, null);
  assert.equal(s.c.db.all('SELECT 1 FROM metrics WHERE account_id=?', acc.id).length, 0);
  assert.equal(s.target(p.id).remote, null);
  s.close();
});

test('a failed revoke never blocks removal, and another channel keeps its access', async () => {
  const s = setup(),
    a = s.channel();
  s.g.failNext({ on: 'revoke', how: 'drop' });
  const r = await removeAccount(s.c, OWNER, a);
  assert.equal(r.removed, true);
  assert.match(r.notes.join(), /https:\/\/myaccount\.google\.com\/permissions/);
  assert.ok(s.row(a).removed_at);
  const b = s.channel(),
    c = s.channel();
  const x = await removeAccount(s.c, OWNER, b);
  assert.equal(s.g.revoked.length, 0);
  assert.match(x.notes.join(), /myaccount\.google\.com/);
  await removeAccount(s.c, OWNER, c);
  assert.equal(s.g.revoked.length, 1);
  s.close();
});

test('a paused account is left alone', async () => {
  const s = setup(),
    a = s.channel({ proven: true });
  s.ready(a);
  updateAccount(s.c, OWNER, a, { paused: true });
  s.pass(HOUR);
  await publishTick(s.c);
  assert.equal(s.g.calls.length, 0);
  s.close();
});

test('migration from version 4 keeps the data', () => {
  const s = setup(),
    a = s.account('live'),
    p = P.createPost(s.c, OWNER, s.brand.id, { body: 'kept', targets: [{ accountId: a }] });
  s.c.db.raw.exec(
    'ALTER TABLE accounts DROP COLUMN sign_in_until; ALTER TABLE post_targets DROP COLUMN options; ALTER TABLE post_targets DROP COLUMN upload; ALTER TABLE post_targets DROP COLUMN upload_sent; ALTER TABLE post_targets DROP COLUMN upload_total; ALTER TABLE post_targets DROP COLUMN remote_state; ALTER TABLE post_targets DROP COLUMN next_check_at; PRAGMA user_version=4',
  );
  s.c.db.close();
  const d = new Db(join(s.dir, 'app.db'));
  assert.equal(d.get('SELECT body b FROM posts WHERE id=?', p.id)!.b, 'kept');
  assert.equal(d.get('SELECT COUNT(*) n FROM post_targets WHERE options IS NULL AND next_check_at IS NULL')!.n, 1);
  assert.equal((d.get('PRAGMA user_version') as { user_version: number }).user_version, 5);
  d.close();
  rmSync(s.dir, { recursive: true, force: true });
});

test('the catalog shows YouTube as ready, with the Google sign-in and no typed fields', () => {
  const e = CATALOG.find(x => x.network === 'youtube')!;
  assert.deepEqual([e.live, e.access, e.fields, e.dailyLimit, e.inbox], [true, 'review', undefined, 5, 'Not built yet']);
  assert.ok(e.setup!.length);
  assert.match(e.approval, /7 days/);
  assert.ok(!e.setup!.join().includes('\u2014'));
  assert.ok(new NetworkError('auth', 'x'));
});

test('a Google message that repeats a secret is cleared before it is shown', async () => {
  const s = setup(),
    a = s.channel({ proven: true }),
    p = s.ready(a),
    token = s.c.vault.open<Record<string, string>>(s.row(a).credentials, 'account:' + a).refreshToken!;
  s.g.failNext({ on: 'session', how: { status: 403, body: { error: { message: 'bad ' + token, errors: [{ reason: 'forbidden' }] } } } });
  s.pass(HOUR);
  await publishTick(s.c);
  assert.equal(s.target(p.id).status, 'failed');
  assert.ok(!s.target(p.id).error!.includes(token));
  assert.match(s.target(p.id).error!, /hidden/);
  s.close();
});

test('the AI team leaves the YouTube questions to the owner and does not ask the copywriter again', async () => {
  const s = setup(),
    a = s.channel({ proven: true });
  const run = await s.op('team_start', { brandId: s.brand.id, topic: 'Security', accountIds: [a], mediaIds: [s.video()] });
  for (let i = 0; i < 20; i++) {
    const { task } = await s.op('ai_task_next');
    if (task)
      await s.op('ai_task_submit', {
        id: task.id,
        result:
          task.kind === 'strategy'
            ? { angle: 'a', audience: 'b', goal: 'c', format: 'text', networks: [] }
            : { title: 'T', body: 'Body', hashtags: [], variants: [], slides: [] },
      });
    await teamTick(s.c);
  }
  assert.equal(s.c.db.get('SELECT status s FROM agent_runs WHERE id=?', run.id)!.s, 'needs_you');
  assert.equal(s.c.db.all("SELECT 1 x FROM agent_steps WHERE run_id=? AND agent='copy'", run.id).length, 1);
  s.close();
});
