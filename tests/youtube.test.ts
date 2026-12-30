// The YouTube adapter against a pretend Google. No test here touches the network.

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { NetworkError, type PublishInput } from '../server/networks/types.ts';
import { adapter, quotaReset, ytLimits } from '../server/networks/youtube.ts';
import { type YouTubeOptions, YT_DEFAULTS } from '../server/networks/youtube-options.ts';
import { CLIENT_ID, CLIENT_SECRET, type FakeGoogle, fakeGoogle } from './fake-google.ts';

ytLimits.backoffMs = 1;
const KB = 256 * 1024;
const dir = mkdtempSync(join(tmpdir(), 'smm-yt-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const file = (bytes: number) => {
  const data = randomBytes(bytes),
    path = join(dir, randomBytes(8).toString('hex') + '.mp4');
  writeFileSync(path, data);
  return {
    media: { path, mime: 'video/mp4', kind: 'video' as const, bytes, alt: '' },
    sha: createHash('sha256').update(data).digest('hex'),
  };
};
const answered: YouTubeOptions = { ...YT_DEFAULTS, madeForKids: false, syntheticMedia: false, paidPromotion: false };
const cred = (g: FakeGoogle) => ({
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  refreshToken: g.issue().refreshToken,
  channelId: g.channel!.id,
  uploadsPlaylistId: g.channel!.uploads,
  grantedAt: new Date().toISOString(),
});
/** An upload with a place to keep the state, the way the publisher does it. */
function job(bytes = 3 * KB + 100, x: Partial<PublishInput> = {}, stored: string | null = null) {
  const f = file(bytes),
    kept = { state: stored, saves: [] as (string | null)[], sent: [] as number[], go: true };
  const input: PublishInput = {
    idempotencyKey: 'k'.repeat(26),
    title: 'A video',
    text: 'About it',
    media: [f.media],
    youtube: answered,
    upload: {
      get state() {
        return kept.state;
      },
      save(s) {
        kept.state = s;
        kept.saves.push(s);
      },
      progress(n) {
        kept.sent.push(n);
        return kept.go;
      },
    },
    ...x,
  };
  return { input, kept, sha: f.sha };
}
const fails = async (p: Promise<unknown>, kind: string, more?: (e: NetworkError) => void) =>
  assert.rejects(p, (e: NetworkError) => {
    assert.ok(e instanceof NetworkError, String(e));
    assert.equal(e.kind, kind, e.message);
    for (const s of [CLIENT_SECRET, 'ya29.', '1//refresh', 'upload_id']) assert.ok(!e.message.includes(s), 'a secret is in: ' + e.message);
    more?.(e);
    return true;
  });
const chunked = () => {
  ytLimits.chunk = KB;
  const g = fakeGoogle();
  return g;
};

test('the upload asks for private, tells subscribers nothing and states every legal answer', async () => {
  const g = chunked(),
    j = job(),
    r = await adapter.publish(cred(g), j.input, g.fetch);
  assert.equal(r.url, 'https://www.youtube.com/watch?v=' + r.remoteId);
  assert.equal(r.warning, undefined);
  const s = g.of('session')[0]!,
    u = new URL(s.url),
    body = JSON.parse(s.body);
  assert.equal(u.origin + u.pathname, 'https://www.googleapis.com/upload/youtube/v3/videos');
  assert.deepEqual(
    [u.searchParams.get('uploadType'), u.searchParams.get('part'), u.searchParams.get('notifySubscribers')],
    ['resumable', 'snippet,status,paidProductPlacementDetails', 'false'],
  );
  assert.deepEqual(body, {
    snippet: { title: 'A video', description: 'About it', tags: [], categoryId: '22' },
    status: { privacyStatus: 'private', selfDeclaredMadeForKids: false, containsSyntheticMedia: false },
    paidProductPlacementDetails: { hasPaidProductPlacement: false },
  });
  assert.deepEqual([s.headers['x-upload-content-length'], s.headers['x-upload-content-type']], [String(3 * KB + 100), 'video/mp4']);
  for (const c of g.calls) assert.ok(!/publishAt/i.test(c.url + c.body));
});

test('a privacy that is missing or unknown stops before any request', async () => {
  for (const privacy of [undefined, '', 'Public', 'everyone']) {
    const g = chunked();
    await fails(adapter.publish(cred(g), job(KB, { youtube: { ...answered, privacy: privacy as never } }).input, g.fetch), 'permanent');
    assert.equal(g.calls.length, 0);
  }
  const g = chunked();
  await fails(adapter.publish(cred(g), job(KB, { youtube: undefined }).input, g.fetch), 'permanent');
  assert.equal(g.calls.length, 0);
});

test('unanswered questions, no video or two videos stop before any request', async () => {
  const g = chunked(),
    c = cred(g),
    two = job();
  two.input.media = [...two.input.media, ...two.input.media];
  await fails(adapter.publish(c, job(KB, { youtube: { ...answered, madeForKids: null } }).input, g.fetch), 'permanent');
  await fails(adapter.publish(c, job(KB, { media: [] }).input, g.fetch), 'permanent');
  await fails(adapter.publish(c, two.input, g.fetch), 'permanent');
  assert.equal(g.calls.length, 0);
});

test('a sign-in for another channel is refused before a single byte', async () => {
  const g = chunked(),
    c = { ...cred(g), channelId: 'UCsomebodyelse' };
  await fails(adapter.publish(c, job().input, g.fetch), 'auth');
  assert.equal(g.of('session').length + g.of('chunk').length, 0);
  await fails(adapter.verify(c, g.fetch), 'auth');
});

test('the session address is stored before the first byte and must be on googleapis.com', async () => {
  const g = chunked(),
    j = job();
  let atFirstByte: string | null = null;
  g.onChunk = () => {
    atFirstByte ??= j.kept.state;
  };
  await adapter.publish(cred(g), j.input, g.fetch);
  assert.match(JSON.parse(atFirstByte!).url, /^https:\/\/www\.googleapis\.com\/.*upload_id=/);
  for (const location of [
    'https://evil.example/upload?upload_id=1',
    'http://www.googleapis.com/upload?upload_id=1',
    'https://googleapis.com.evil.example/?upload_id=1',
    'https://user@www.googleapis.com/upload/youtube/v3/videos?upload_id=1',
    'https://bucket.storage.googleapis.com/upload/youtube/v3/videos?upload_id=1',
    'https://www.googleapis.com/storage/?upload_id=1',
  ]) {
    const h = chunked(),
      k = job();
    h.failNext({ on: 'session', how: { status: 200, headers: { location } } });
    await fails(adapter.publish(cred(h), k.input, h.fetch), 'permanent');
    assert.equal(h.calls.filter(x => x.url === location).length, 0);
    assert.equal(k.kept.state, null);
  }
});

test('chunks are read one at a time and the whole file arrives', async () => {
  const g = chunked(),
    j = job(5 * KB + 7);
  await adapter.publish(cred(g), j.input, g.fetch);
  assert.deepEqual(
    g.of('chunk').map(x => x.bytes),
    [KB, KB, KB, KB, KB, 7],
  );
  assert.equal(g.videos.length, 1);
  assert.equal(g.videos[0]!.sha256, j.sha);
});

test('the real chunk size is 8 MiB, so a 40 MB file is never sent or read whole', async () => {
  ytLimits.chunk = 8 * 1024 * 1024;
  const g = fakeGoogle(),
    j = job(40 * 1024 * 1024);
  await adapter.publish(cred(g), j.input, g.fetch);
  assert.deepEqual(
    g.of('chunk').map(x => x.bytes),
    Array(5).fill(8 * 1024 * 1024),
  );
  assert.equal(g.videos[0]!.sha256, j.sha);
});

test('after a 308 it continues from what Google says arrived, not from what was sent', async () => {
  const g = chunked(),
    j = job(3 * KB);
  g.failNext({ on: 'chunk', how: { status: 308, headers: { range: 'bytes=0-99' } } });
  g.failNext({ on: 'chunk', how: 'drop', keep: 100, after: 0 });
  await adapter.publish(cred(g), j.input, g.fetch);
  assert.equal(g.of('chunk')[1]!.headers['content-range'], `bytes 100-${100 + KB - 1}/${3 * KB}`);
  assert.equal(g.videos.length, 1);
  assert.equal(g.videos[0]!.sha256, j.sha);
});

test('a 5xx or a dropped connection asks for the status and resumes there', async () => {
  for (const how of [{ status: 503 }, 'drop', 'lost'] as const) {
    const g = chunked(),
      j = job(3 * KB);
    g.failNext({ on: 'chunk', how, after: 1 });
    await adapter.publish(cred(g), j.input, g.fetch);
    assert.equal(g.of('query').length, 1);
    assert.equal(g.videos.length, 1);
    assert.equal(g.videos[0]!.sha256, j.sha);
    assert.equal(g.of('session').length, 1);
  }
});

test('the answer to the last byte is lost: the finished session gives the same single video', async () => {
  const g = chunked(),
    j = job();
  g.failNext({ on: 'chunk', how: 'lost', after: 3 });
  const r = await adapter.publish(cred(g), j.input, g.fetch);
  assert.equal(g.videos.length, 1);
  assert.equal(r.remoteId, g.videos[0]!.id);
});

test('when the result cannot be learned: ambiguous if all bytes may have arrived, otherwise transient', async () => {
  const g = chunked(),
    j = job();
  g.failNext({ on: 'chunk', how: 'lost', after: 3 });
  g.failNext({ on: 'query', how: 'drop', times: 99 });
  await fails(adapter.publish(cred(g), j.input, g.fetch), 'ambiguous');
  assert.ok(g.of('query').length <= ytLimits.tries + 1);
  const h = chunked(),
    k = job();
  h.failNext({ on: 'chunk', how: 'drop', after: 1 });
  h.failNext({ on: 'query', how: 'drop', times: 99 });
  await fails(adapter.publish(cred(h), k.input, h.fetch), 'transient');
  assert.equal(h.videos.length, 0);
  // The next attempt goes on with the same session.
  h.faults.length = 0;
  await adapter.publish(cred(h), k.input, h.fetch);
  assert.equal(h.of('session').length, 1);
  assert.equal(h.videos[0]!.sha256, k.sha);
  // And a finished upload is returned without sending anything again.
  const n = g.of('chunk').length;
  g.faults.length = 0;
  const r = await adapter.publish(cred(g), j.input, g.fetch);
  assert.equal(r.remoteId, g.videos[0]!.id);
  assert.equal(g.of('chunk').length, n);
  assert.equal(g.videos.length, 1);
  assert.equal(g.of('session').length, 1);
});

test('an expired session never starts a second upload', async () => {
  // Nothing on the channel matches: nobody knows, so the owner has to look.
  const g = chunked(),
    j = job();
  g.failNext({ on: 'chunk', how: 'drop', after: 1 });
  g.failNext({ on: 'query', how: 'drop', times: 99 });
  await fails(adapter.publish(cred(g), j.input, g.fetch), 'transient');
  g.faults.length = 0;
  g.expireSessions();
  await fails(adapter.publish(cred(g), j.input, g.fetch), 'ambiguous');
  assert.equal(g.of('session').length, 1);
  assert.equal(JSON.parse(j.kept.state!).expired, true);
  await fails(adapter.publish(cred(g), j.input, g.fetch), 'ambiguous');
  assert.equal(g.of('session').length, 1);
  // The video is on the channel after all: same title, same size, newer than the session.
  const found = g.addVideo({ title: 'A video', size: 3 * KB + 100 });
  g.addVideo({ title: 'A video', size: 5 });
  g.addVideo({ title: 'A video', size: 3 * KB + 100, publishedAt: '2020-01-01T00:00:00Z' });
  const r = await adapter.publish(cred(g), j.input, g.fetch);
  assert.equal(r.remoteId, found.id);
  assert.equal(g.of('session').length, 1);
  // Without file sizes there is no certain answer.
  g.fileDetails = false;
  await fails(adapter.publish(cred(g), j.input, g.fetch), 'ambiguous');
});

test('resumeState says finished, unfinished or unknown without sending any byte', async () => {
  const g = chunked(),
    j = job();
  g.failNext({ on: 'chunk', how: 'drop', after: 1 });
  g.failNext({ on: 'query', how: 'drop', times: 99 });
  const c = cred(g);
  await assert.rejects(adapter.publish(c, j.input, g.fetch));
  g.faults.length = 0;
  const n = g.of('chunk').length;
  assert.equal(
    await adapter.resumeState!(c, j.kept.state!, g.fetch, s => {
      j.kept.state = s;
    }),
    'unfinished',
  );
  g.expireSessions();
  assert.equal(
    await adapter.resumeState!(c, j.kept.state!, g.fetch, s => {
      j.kept.state = s;
    }),
    null,
  );
  assert.equal(JSON.parse(j.kept.state!).expired, true);
  assert.equal(g.of('chunk').length, n);
  const h = chunked(),
    k = job(),
    d = cred(h);
  const r = await adapter.publish(d, k.input, h.fetch);
  assert.equal(((await adapter.resumeState!(d, k.kept.state!, h.fetch)) as { remoteId: string }).remoteId, r.remoteId);
});

test('losing its turn stops the upload before the next chunk', async () => {
  const g = chunked(),
    j = job();
  g.onChunk = () => {
    j.kept.go = false;
  };
  await fails(adapter.publish(cred(g), j.input, g.fetch), 'transient');
  assert.equal(g.of('chunk').length, 1);
  assert.equal(g.videos.length, 0);
});

test('Google problems are sorted into the right kind', async () => {
  const cases = [
    ['rateLimitExceeded', 403, 'rate'],
    ['userRateLimitExceeded', 403, 'rate'],
    ['uploadLimitExceeded', 400, 'permanent'],
    ['youtubeSignupRequired', 401, 'permanent'],
    ['insufficientPermissions', 403, 'auth'],
    ['forbidden', 403, 'permanent'],
    ['invalidTitle', 400, 'permanent'],
    ['invalidDescription', 400, 'permanent'],
    ['invalidTags', 400, 'permanent'],
    ['invalidCategoryId', 400, 'permanent'],
  ] as const;
  for (const [reason, status, kind] of cases) {
    const g = chunked(),
      j = job();
    g.failNext({ on: 'session', how: { status, reason }, times: 2 });
    await fails(adapter.publish(cred(g), j.input, g.fetch), kind, e => {
      if (reason === 'forbidden') {
        assert.match(e.message, /Fake problem: forbidden/);
        assert.doesNotMatch(e.message, /[Rr]econnect/);
      }
    });
    assert.equal(j.kept.state, null);
  }
});

test('the daily limit waits until midnight Pacific time, in summer and in winter', async () => {
  // PST is UTC-8, PDT is UTC-7. Berlin is UTC+1 and UTC+2.
  assert.equal(new Date(quotaReset(Date.parse('2027-01-15T12:00:00Z'))).toISOString(), '2027-01-16T08:00:00.000Z');
  assert.equal(new Date(quotaReset(Date.parse('2027-07-15T12:00:00Z'))).toISOString(), '2027-07-16T07:00:00.000Z');
  assert.equal(new Date(quotaReset(Date.parse('2027-01-15T07:59:00Z'))).toISOString(), '2027-01-15T08:00:00.000Z');
  // The night the clocks change (14 March 2027 in the United States).
  assert.equal(new Date(quotaReset(Date.parse('2027-03-14T12:00:00Z'))).toISOString(), '2027-03-15T07:00:00.000Z');
  const g = chunked();
  g.failNext({ on: 'session', how: { status: 403, reason: 'quotaExceeded' } });
  await fails(adapter.publish(cred(g), job().input, g.fetch), 'rate', e => {
    assert.ok(e.retryAfterSec! > 0 && e.retryAfterSec! <= 25 * 3600);
    assert.match(e.message, /resets .* at \d\d:\d\d Berlin time/);
  });
});

test('a 401 gets one new access token, a second one means reconnect', async () => {
  const g = chunked(),
    c = cred(g);
  await adapter.verify(c, g.fetch);
  await adapter.verify(c, g.fetch);
  assert.equal(g.of('token').length, 1);
  g.endAccessTokens();
  await adapter.verify(c, g.fetch);
  assert.equal(g.of('token').length, 2);
  g.failNext({ on: 'channels', how: { status: 401, reason: 'authError' }, times: 2 });
  await fails(adapter.verify(c, g.fetch), 'auth');
  assert.equal(g.of('token').length, 3);
  // In the middle of an upload as well.
  const h = chunked(),
    j = job();
  h.failNext({ on: 'chunk', how: { status: 401, reason: 'authError' }, after: 1 });
  await adapter.publish(cred(h), j.input, h.fetch);
  assert.equal(h.videos[0]!.sha256, j.sha);
  assert.equal(h.of('token').length, 2);
});

test('several calls at once share one renewal', async () => {
  const g = chunked(),
    c = cred(g);
  await Promise.all([1, 2, 3].map(() => adapter.verify(c, g.fetch)));
  assert.equal(g.of('token').length, 1);
});

test('an ended or removed sign-in is an auth problem with a plain message', async () => {
  for (const error of ['invalid_grant', 'invalid_client', 'deleted_client']) {
    const g = chunked();
    g.broken = error;
    await fails(adapter.verify(cred(g), g.fetch), 'auth', e => assert.match(e.message, /Google ended the sign-in.*7 days.*Reconnect/));
  }
  const g = chunked();
  g.broken = 'invalid_grant';
  await fails(adapter.refresh!(cred(g), g.fetch), 'auth');
  const h = chunked(),
    c = cred(h);
  await adapter.verify(c, h.fetch);
  assert.equal(await adapter.refresh!(c, h.fetch), null);
  assert.equal(h.of('token').length, 2, 'refresh really asks Google again');
});

test('a result that differs from what was asked is reported, not thrown away', async () => {
  const g = chunked();
  g.result = { privacy: 'public', channelId: 'UCother' };
  const r = await adapter.publish(cred(g), job().input, g.fetch);
  assert.equal(r.remoteId, g.videos[0]!.id);
  assert.match(r.warning!, /public/);
  assert.match(r.warning!, /channel/);
});

test('inspect follows the video from processing to ready, failed or gone', async () => {
  const g = chunked(),
    c = cred(g),
    v = g.addVideo({ title: 'T' }),
    look = () => adapter.inspect!(c, v.id, g.fetch);
  assert.deepEqual(
    [(await look()).state, (await look()).privacy, (await look()).channelId, (await look()).title],
    ['processing', 'private', g.channel!.id, 'T'],
  );
  assert.match(g.of('videos')[0]!.url, /part=status,processingDetails,snippet/);
  v.uploadStatus = 'processed';
  assert.equal((await look()).state, 'ready');
  for (const [uploadStatus, extra, word] of [
    ['failed', { failureReason: 'codec' }, /format/],
    ['rejected', { rejectionReason: 'copyright' }, /copyright/],
    ['deleted', {}, /deleted/],
  ] as const) {
    Object.assign(v, { uploadStatus, ...extra });
    const r = await look();
    assert.equal(r.state, 'failed');
    assert.match(r.detail!, word);
  }
  for (const processingStatus of ['failed', 'terminated']) {
    Object.assign(v, { uploadStatus: 'uploaded', processingStatus });
    assert.equal((await look()).state, 'failed');
  }
  g.videos.length = 0;
  assert.equal((await look()).state, 'gone');
  assert.equal(await adapter.confirm!(c, 'nothing', g.fetch), false);
});

test('numbers that YouTube does not give are left out, never zero', async () => {
  const g = chunked(),
    c = cred(g),
    v = g.addVideo({ statistics: { viewCount: '12', commentCount: '0' } });
  assert.deepEqual(await adapter.postMetrics!(c, v.id, g.fetch), [
    { name: 'views', value: 12 },
    { name: 'comments', value: 0 },
  ]);
  await fails(adapter.postMetrics!(c, 'gone', g.fetch), 'permanent');
  assert.deepEqual(await adapter.accountMetrics!(c, g.fetch), [{ name: 'followers', value: 42 }]);
  g.subscribers = { subscriberCount: '42', hiddenSubscriberCount: true };
  assert.deepEqual(await adapter.accountMetrics!(c, g.fetch), []);
});

test('over real HTTP on this computer: 308 answers, Range headers and byte pieces work with the real fetch', async () => {
  const g = chunked(),
    seen: { range?: string; length?: string }[] = [];
  const server = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const x of req) parts.push(x as Buffer);
    const data = Buffer.concat(parts);
    const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)]));
    if (req.method === 'PUT') seen.push({ range: headers['content-range'], length: headers['content-length'] });
    const path = req.url!.slice(1),
      url = 'https://' + path;
    const r = await g.fetch(url, {
      method: req.method,
      headers,
      body: !data.length
        ? undefined
        : path.startsWith('www.googleapis.com/upload') && req.method === 'PUT'
          ? new Uint8Array(data)
          : data.toString('utf8'),
    });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(await r.text());
  });
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', () => ok()));
  const port = (server.address() as { port: number }).port;
  // Every address is sent to this computer, so nothing leaves it.
  const local = (url: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}/${url.replace('https://', '')}`, init);
  try {
    const j = job(2 * KB + 5);
    g.failNext({ on: 'chunk', how: { status: 503 }, after: 1 });
    const r = await adapter.publish(cred(g), j.input, local);
    assert.equal(r.remoteId, g.videos[0]!.id);
    assert.equal(g.videos[0]!.sha256, j.sha);
    assert.deepEqual(
      seen.map(x => [x.range, x.length]),
      [
        [`bytes 0-${KB - 1}/${2 * KB + 5}`, String(KB)],
        [`bytes ${KB}-${2 * KB - 1}/${2 * KB + 5}`, String(KB)],
        [`bytes */${2 * KB + 5}`, '0'],
        [`bytes ${KB}-${2 * KB - 1}/${2 * KB + 5}`, String(KB)],
        [`bytes ${2 * KB}-${2 * KB + 4}/${2 * KB + 5}`, '5'],
      ],
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
