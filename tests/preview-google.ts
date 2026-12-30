// The complete app against a pretend Google, to try the YouTube screens by hand. Nothing leaves this computer.
// Start: node --env-file=tests/preview.env tests/preview-google.ts. Controls: http://127.0.0.1:4398/authorize, /rename?title=&handle=, /process, /fault?on=chunk&status=503, /revoke

import { mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { createApp } from '../server/app.ts';
import { createBrand } from '../server/brands.ts';
import { createCore, OWNER, setSetting } from '../server/core.ts';
import { ADAPTERS } from '../server/networks/index.ts';
import { ytLimits } from '../server/networks/youtube.ts';
import { publishTick } from '../server/publisher.ts';
import { hashPassword, Vault } from '../server/vault.ts';
import { fakeGoogle, type Kind } from './fake-google.ts';

const root = join(import.meta.dirname, '..'),
  dataDir = join(root, 'test-output', 'preview-google');
rmSync(dataDir, { recursive: true, force: true });
mkdirSync(dataDir, { recursive: true });
const g = fakeGoogle();
let last = '',
  slow = 0;
g.onChunk = async () => {
  await new Promise(r => setTimeout(r, slow));
};
ytLimits.chunk = 256 * 1024;
ytLimits.backoffMs = 200;
const c = createCore({ dataDir, vault: Vault.load(dataDir), adapters: ADAPTERS, fetch: g.fetch, allowPrivateHosts: true });
createBrand(c, OWNER, { name: 'Test brand' });
setSetting(c, 'live_publishing', 'on');
c.db.insert('owner', {
  id: 1,
  name: 'Test',
  pass_hash: hashPassword(process.env.SMM_TEST_PASSWORD!),
  created_at: new Date().toISOString(),
});
const app = createApp(c, { webDir: resolve(process.env.SMM_WEB!) });
app.addHook('onSend', async (_r, _rep, body) => {
  const m = /"url":"(https:\/\/accounts\.google\.com[^"]+)"/.exec(String(body));
  if (m) last = m[1]!;
  return body;
});
await app.listen({ port: Number(process.env.PORT), host: '127.0.0.1' });
let busy = false;
setInterval(async () => {
  if (busy) return;
  busy = true;
  try {
    await publishTick(c);
  } catch (e) {
    console.error(e);
  } finally {
    busy = false;
  }
}, 1000);
createServer(async (req, res) => {
  const u = new URL(req.url!, 'http://x'),
    q = u.searchParams;
  let out: unknown = 'ok';
  if (u.pathname === '/authorize') {
    const a = g.authorize(last);
    out = (
      await fetch(
        `${a.redirect}/?${new URLSearchParams(q.has('deny') ? { error: 'access_denied', state: a.state } : { code: a.code, state: a.state })}`,
      )
    ).status;
  } else if (u.pathname === '/rename')
    Object.assign(g.channel!, { title: q.get('title') ?? 'New Name', handle: q.get('handle') ?? '@new-name' });
  else if (u.pathname === '/process') g.process(q.get('state') ?? 'processed', q.get('proc') ?? 'succeeded');
  else if (u.pathname === '/fault')
    g.failNext({ on: q.get('on') as Kind, how: { status: Number(q.get('status')), reason: q.get('reason') ?? undefined } });
  else if (u.pathname === '/slow') slow = Number(q.get('ms'));
  else if (u.pathname === '/revoke') {
    g.broken = q.has('off') ? null : 'invalid_grant';
    g.endAccessTokens();
    await import('../server/networks/google-token.ts');
  } else
    out = {
      videos: g.videos.map(v => ({ id: v.id, title: v.title, privacy: v.privacy, size: v.size, sha256: v.sha256, meta: v.meta })),
      calls: g.calls.map(x => `${x.kind} ${x.status ?? '-'}`),
      sessions: [...g.sessions.values()].map(s => ({ total: s.total, got: s.got, notify: s.notify })),
    };
  res.end(JSON.stringify(out));
}).listen(4398, '127.0.0.1');
console.log('Pretend Google is ready on http://localhost:' + process.env.PORT);
