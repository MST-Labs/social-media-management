import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isIP } from 'node:net';
import { basename, join } from 'node:path';
import multipart from '@fastify/multipart';
import statics from '@fastify/static';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { type Actor, AppError, audit, bad, type Core, guard, iso, json, OWNER } from './core.ts';
import { copyId } from './env.ts';
import { LINK_CSP, renderLinkPage } from './linkpage.ts';
import { mcpServer } from './mcp.ts';
import { mediaPath, mediaRow, uploadMedia } from './media.ts';
import { OPS, openapi } from './ops.ts';
import { TZ } from './time.ts';
import { checkPassword, hashPassword, sha256 } from './vault.ts';

const loopback = (ip: string) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
/** A code for the first password, for example "k7m2p-x9c4t". The start window shows it, so only someone at that window can become the owner. */
export const newSetupCode = () =>
  [...randomBytes(10)].map((b, i) => (i === 5 ? '-' : '') + 'abcdefghjkmnpqrstuvwxyz234567892'[b & 31]).join('');
const same = (x: string, y: string) => timingSafeEqual(Buffer.from(sha256(x), 'hex'), Buffer.from(sha256(y), 'hex'));
export function actorForKey(c: Core, key: string): Actor | null {
  const t = c.db.get('SELECT * FROM api_tokens WHERE hash=? AND revoked_at IS NULL', sha256(key));
  if (!t) return null;
  if (!t.last_used_at || Date.parse(iso(c)) - Date.parse(t.last_used_at) > 60e3) c.db.update('api_tokens', t.id, { last_used_at: iso(c) });
  return { kind: 'token', name: t.name, scopes: json(t.scopes), brandId: t.brand_id ?? undefined };
}
export function createApp(c: Core, o: { webDir: string; hosts?: string[]; https?: boolean; setupCode?: string; trustProxy?: string }) {
  const app = Fastify({
    logger: false,
    bodyLimit: 2_000_000,
    trustProxy: o.trustProxy ? o.trustProxy.split(',').map(x => x.trim()) : false,
  });
  const names = new Set(['localhost', ...(o.hosts ?? [])]),
    hits = new Map<string, { n: number; at: number }>();
  const limit = (k: string, max: number, ms: number) => {
    const t = Date.now(),
      h = hits.get(k);
    if (!h || t - h.at > ms) {
      if (hits.size > 5000) for (const [x, y] of hits) if (!x.startsWith('login') || t - y.at > 15 * 60e3) hits.delete(x);
      hits.set(k, { n: 1, at: t });
      return;
    }
    if (++h.n > max) throw new AppError(429, 'Too many requests. Please wait a moment.');
  };
  const cookie = (r: FastifyRequest) => /(?:^|;\s*)smm_session=([\w-]+)/.exec(r.headers.cookie ?? '')?.[1];
  const actor = (r: FastifyRequest): Actor | null => {
    const m = /^Bearer (\S+)$/.exec(r.headers.authorization ?? '');
    if (m) {
      const a = actorForKey(c, m[1]!);
      if (a) limit('key:' + a.name, 240, 60e3);
      else limit('badkey:' + r.ip, 30, 60e3);
      return a;
    }
    const s = cookie(r);
    return s && c.db.get('SELECT 1 x FROM sessions WHERE id_hash=? AND expires_at>?', sha256(s), iso(c)) ? OWNER : null;
  };
  const need = (r: FastifyRequest) => {
    const a = actor(r);
    if (!a) throw new AppError(401, 'Please sign in.');
    return a;
  };
  const signIn = (r: FastifyReply) => {
    const s = randomBytes(32).toString('base64url'),
      days = 30;
    c.db.run('DELETE FROM sessions WHERE expires_at<?', iso(c));
    c.db.insert('sessions', {
      id_hash: sha256(s),
      created_at: iso(c),
      expires_at: new Date(c.now().getTime() + days * 864e5).toISOString(),
    });
    r.header('set-cookie', `smm_session=${s}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${days * 86400}${o.https ? '; Secure' : ''}`);
    return { ok: true };
  };

  app.addHook('onRequest', async (r, rep) => {
    rep.headers({
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'content-security-policy':
        "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    });
    // Refuses other websites that try to reach this app through the browser.
    let host = '';
    try {
      host = new URL('http://' + (r.headers.host ?? '')).hostname.replace(/^\[|\]$/g, '');
    } catch {
      /* refused below */
    }
    if (!names.has(host) && !isIP(host)) throw new AppError(421, 'This address is not allowed.');
    if (!['GET', 'HEAD'].includes(r.method)) {
      const from = r.headers.origin;
      if (from && (!URL.canParse(from) || new URL(from).host !== r.headers.host))
        throw new AppError(403, 'Requests from other websites are refused.');
    }
  });
  app.setErrorHandler((e: Error & { statusCode?: number }, _r, rep) => {
    if (e instanceof AppError) return rep.status(e.status).send({ error: e.message, issues: e.issues });
    if (e instanceof z.ZodError)
      return rep
        .status(400)
        .send({ error: 'Some fields are not correct. ' + e.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') });
    if (e.statusCode && e.statusCode < 500) return rep.status(e.statusCode).send({ error: e.message });
    console.error(e);
    return rep.status(500).send({ error: 'Something went wrong inside Social Media Management. The details are in the app window.' });
  });
  app.register(multipart, { limits: { fileSize: 500 * 1024 * 1024, files: 1, fields: 0 } });

  const password = z.strictObject({ password: z.string().min(12, 'Use at least 12 characters.').max(200) });
  app.get('/api/health', async r => ({
    ok: true,
    app: 'social-media-management',
    same: (r.query as { copy?: string }).copy === copyId,
  }));
  app.get('/api/session', async r => {
    const signedIn = actor(r)?.kind === 'owner';
    return { setup: !c.db.get('SELECT 1 x FROM owner'), signedIn, ...(signedIn ? { timezone: TZ } : {}) };
  });
  app.post('/api/setup', async (r, rep) => {
    limit('setup', 30, 60e3);
    if (c.db.get('SELECT 1 x FROM owner')) throw new AppError(409, 'A password was already chosen.');
    const { password: p, code } = password.extend({ code: z.string().max(40).optional() }).parse(r.body);
    if (o.setupCode) {
      if (!same((code ?? '').trim().toLowerCase(), o.setupCode))
        throw new AppError(403, 'That setup code is not correct. It is shown in the window where Social Media Management was started.');
    } else if (!loopback(r.ip) || r.headers['x-forwarded-for'] || r.headers.forwarded || r.headers['x-real-ip'])
      throw new AppError(403, 'Choose the password on the computer where Social Media Management runs.');
    c.db.insert('owner', { id: 1, name: 'owner', pass_hash: hashPassword(p), created_at: iso(c) });
    audit(c, OWNER, 'owner.created', 'owner', null);
    return signIn(rep);
  });
  app.post('/api/login', async (r, rep) => {
    // The shared limit only counts for addresses that made a mistake before. Otherwise strangers could use it up and keep the owner out.
    const again = hits.has('login:' + r.ip);
    limit('login:' + r.ip, 8, 15 * 60e3);
    if (again && !loopback(r.ip)) limit('login:all', 40, 15 * 60e3);
    const w = c.db.get('SELECT * FROM owner'),
      { password: p } = z.strictObject({ password: z.string().max(200) }).parse(r.body);
    if (!w || !checkPassword(p, w.pass_hash)) {
      audit(c, { kind: 'system', name: 'sign-in', scopes: [] }, 'login.failed', 'owner', null, r.ip);
      throw new AppError(401, 'That password is not correct.');
    }
    hits.delete('login:' + r.ip);
    audit(c, OWNER, 'login', 'owner', null, r.ip);
    return signIn(rep);
  });
  app.post('/api/logout', async (r, rep) => {
    const s = cookie(r);
    if (s) c.db.run('DELETE FROM sessions WHERE id_hash=?', sha256(s));
    rep.header('set-cookie', 'smm_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
    return { ok: true };
  });
  app.get('/api/v1/openapi.json', async () => openapi());
  app.post<{ Querystring: { brandId?: string } }>('/api/v1/media/upload', async r => {
    const a = need(r);
    guard(a, 'draft');
    const f = await r.file();
    if (!f || !r.query.brandId) throw bad('Choose a file and a brand.');
    return uploadMedia(c, a, r.query.brandId, f.file, f.filename);
  });
  for (const op of OPS)
    app.route({
      method: op.method,
      url: '/api/v1' + op.path,
      handler: async r => {
        const a = need(r);
        guard(a, op.scope);
        return {
          data: await op.run(
            c,
            a,
            op.input.parse({ ...(r.query as object), ...((r.body as object | null) ?? {}), ...(r.params as object) }),
          ),
        };
      },
    });

  app.register(statics, { root: join(c.dataDir, 'media'), serve: false });
  app.get<{ Params: { id: string }; Querystring: { thumb?: string } }>('/media/:id', async (r, rep) => {
    const m = mediaRow(c, need(r), r.params.id),
      t = r.query.thumb === '1' && !!m.thumb;
    rep.header('cache-control', 'private, max-age=86400').type(t ? 'image/webp' : m.mime);
    return rep.sendFile(basename(mediaPath(c, m, t)), { cacheControl: false });
  });
  // Preview or download of the link page. It has its own, stricter rules and holds no scripts.
  app.get<{ Params: { id: string }; Querystring: { download?: string } }>('/link-page/:id', async (r, rep) => {
    const html = await renderLinkPage(c, need(r), r.params.id);
    rep
      .header('content-security-policy', LINK_CSP + "; frame-ancestors 'none'")
      .header('cache-control', 'no-store')
      .type('text/html; charset=utf-8');
    if (r.query.download === '1') rep.header('content-disposition', 'attachment; filename="links.html"');
    return rep.send(html);
  });
  app.post('/mcp', async (r, rep) => {
    const a = /^Bearer /.test(r.headers.authorization ?? '') ? actor(r) : null;
    if (!a) {
      rep.header('www-authenticate', 'Bearer');
      throw new AppError(401, 'Send a valid connection key.');
    }
    const s = mcpServer(c, a),
      t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    rep.hijack();
    rep.raw.on('close', () => {
      void t.close();
      void s.close();
    });
    try {
      await s.connect(t);
      await t.handleRequest(r.raw, rep.raw, r.body);
    } catch (e) {
      console.error(e);
      if (!rep.raw.headersSent) rep.raw.writeHead(500).end();
    }
  });
  app.route({
    method: ['GET', 'DELETE'],
    url: '/mcp',
    handler: async (_r, rep) => rep.status(405).header('allow', 'POST').send({ error: 'Use POST.' }),
  });
  if (existsSync(join(o.webDir, 'index.html')))
    app.register(statics, {
      root: o.webDir,
      prefix: '/',
      decorateReply: false,
      wildcard: true,
      setHeaders: (r, p) => {
        r.header('cache-control', /[\\/]assets[\\/]/.test(p) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
      cacheControl: false,
    });
  app.setNotFoundHandler((r, rep) => {
    if (
      r.method === 'GET' &&
      !/^\/(api|mcp|media|link-page)\b/.test(r.url) &&
      !/\.\w+$/.test(r.url.split('?')[0]!) &&
      existsSync(join(o.webDir, 'index.html'))
    )
      return rep.sendFile('index.html', o.webDir);
    return rep.status(404).send({ error: 'Not found.' });
  });
  return app;
}
