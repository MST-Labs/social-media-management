// Sign-in with Google for an app on this computer (OAuth 2.0 with PKCE and a loopback address).
// A sign-in lives in memory only. Nothing about an account is stored before the owner confirms the channel.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { accountRow, saveConnection } from './brands.ts';
import { type Actor, AppError, alert, audit, bad, brandOf, type Core, guard, missing, setSetting, setting } from './core.ts';
import { newId } from './db.ts';
import { tokenCall } from './networks/google-token.ts';
import { request } from './networks/http.ts';
import type { FetchLike } from './networks/types.ts';
import { readChannel } from './networks/youtube.ts';
import type { GoogleFlowView } from './networks/youtube-options.ts';
import { guarded } from './safe-url.ts';
import { TZ } from './time.ts';
import { zoneLabel } from './zone.ts';

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth',
  REVOKE = 'https://oauth2.googleapis.com/revoke';
export const SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'];
const FLOW_MS = 10 * 60_000,
  WEEK_MS = 7 * 864e5;

interface Client {
  clientId: string;
  clientSecret: string;
  projectId: string | null;
}
const GOOGLE_HOSTS = ['accounts.google.com', 'oauth2.googleapis.com', 'www.googleapis.com'];
const googleAddress = (v: unknown) => {
  try {
    const u = new URL(String(v));
    return u.protocol === 'https:' && GOOGLE_HOSTS.includes(u.hostname) && !u.port && !u.username && !u.password;
  } catch {
    return false;
  }
};

/** The file from the Google Cloud console. Messages never repeat anything from it. */
function parseClient(text: string): Client {
  let file: any;
  try {
    file = JSON.parse(text);
  } catch {
    throw bad('That file could not be read. Choose the file that starts with "client_secret" and ends with ".json".');
  }
  if (file?.web) throw bad('This file is for a website. Make a new client of the type "Desktop app" in Google and use its file.');
  const i = file?.installed;
  if (!i) throw bad('This is not a Google client file of the type "Desktop app".');
  if (typeof i.client_id !== 'string' || !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(i.client_id))
    throw bad('This file has no valid Google client number.');
  if (typeof i.client_secret !== 'string' || !i.client_secret || i.client_secret.length > 300)
    throw bad('This file has no client secret. Download the file again from Google.');
  if (!googleAddress(i.auth_uri) || !googleAddress(i.token_uri))
    throw bad("This file points to an address that is not Google's, so it is refused.");
  return {
    clientId: i.client_id,
    clientSecret: i.client_secret,
    projectId: typeof i.project_id === 'string' ? i.project_id.slice(0, 100) : null,
  };
}
function storedClient(c: Core): Client | null {
  const sealed = setting(c, 'google_client', '');
  if (!sealed) return null;
  try {
    return c.vault.open<Client>(sealed, 'google_client');
  } catch {
    return null;
  }
}
export function clientStatus(c: Core, a: Actor) {
  guard(a, 'owner');
  const x = storedClient(c);
  return { ready: !!x, projectId: x?.projectId ?? null };
}
export function saveClient(c: Core, a: Actor, text: string) {
  guard(a, 'owner');
  const x = parseClient(text);
  setSetting(c, 'google_client', c.vault.seal(x, 'google_client'));
  audit(c, a, 'google.client_saved', 'google_client', null, x.projectId ?? '');
  return clientStatus(c, a);
}
/** Connected channels keep working: each has its own sealed copy. */
export function forgetClient(c: Core, a: Actor) {
  guard(a, 'owner');
  setSetting(c, 'google_client', '');
  audit(c, a, 'google.client_deleted', 'google_client', null);
  return clientStatus(c, a);
}

/** Best effort. true when Google confirmed it. */
export async function revoke(token: string, fetch: FetchLike): Promise<boolean> {
  try {
    await request(fetch, REVOKE, {
      provider: 'Google',
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
      secrets: [token],
      allow: [200],
    });
    return true;
  } catch {
    return false;
  }
}

interface Flow {
  c: Core;
  id: string;
  brandId: string;
  accountId?: string;
  actor: Actor;
  client: Client;
  state: string;
  verifier: string;
  redirect: string;
  url: string;
  expires: number;
  status: GoogleFlowView['status'];
  channel: GoogleFlowView['channel'];
  message: string | null;
  server: Server | null;
  timer?: NodeJS.Timeout;
  grant?: { refreshToken: string; uploads: string; grantedAt: string; until: string };
}
const flows = new Map<string, Flow>();

// Idle connections only, so that the page which is being sent right now still arrives.
function shut(f: Flow) {
  clearTimeout(f.timer);
  f.server?.close();
  f.server?.closeIdleConnections();
  f.server = null;
}
/** Ends a sign-in. A permission that Google gave and that is not used is given back. */
function end(f: Flow, status: 'done' | 'failed', message: string | null = null): Promise<void> {
  const token = f.grant?.refreshToken;
  f.status = status;
  f.message = message;
  f.grant = undefined;
  f.verifier = '';
  shut(f);
  return status === 'failed' && token ? giveBack(f, token) : Promise.resolve();
}
/** Not when another channel here uses the same Google file: giving back would end its access too. Then the owner is told how. */
async function giveBack(f: Flow, token: string) {
  try {
    const c = f.c,
      used = c.db.all("SELECT * FROM accounts WHERE network='youtube' AND mode='live' AND removed_at IS NULL").some(x => {
        try {
          return c.vault.open<{ clientId: string }>(x.credentials, 'account:' + x.id).clientId === f.client.clientId;
        } catch {
          return true;
        }
      });
    if (!used && (await revoke(token, guarded(c)))) return;
    // After a reconnect that was stopped, the channel is still connected on purpose: nothing to tell.
    if (!used || !f.accountId)
      alert(
        c,
        'warning',
        'google_grant',
        'You stopped a sign-in with Google after giving permission, and the app could not give that permission back. If you do not want it, end it at https://myaccount.google.com/permissions. That also ends the access of a channel that is connected here.',
      );
  } catch (e) {
    console.error('Google permission', (e as Error).message);
  }
}
function expire(f: Flow) {
  if (f.status !== 'done' && f.status !== 'failed' && f.c.now().getTime() >= f.expires)
    end(f, 'failed', 'The sign-in took longer than 10 minutes. Start again.');
}
const view = (f: Flow): GoogleFlowView => ({
  flow: f.id,
  status: f.status,
  url: f.status === 'waiting' ? f.url : null,
  expiresAt: new Date(f.expires).toISOString(),
  channel: f.channel,
  message: f.message,
});
function find(c: Core, a: Actor, id: string): Flow {
  guard(a, 'owner');
  const f = flows.get(id);
  if (!f || f.c !== c) throw missing('That sign-in');
  guard(a, 'owner', f.brandId);
  expire(f);
  return f;
}
export const flowState = (c: Core, a: Actor, id: string) => view(find(c, a, id));
export async function cancelFlow(c: Core, a: Actor, id: string) {
  const f = find(c, a, id),
    done = end(f, 'failed');
  flows.delete(f.id);
  await done;
  return { cancelled: true };
}
/** Called when the app stops. */
export function closeFlows(c?: Core) {
  for (const [id, f] of flows)
    if (!c || f.c === c) {
      shut(f);
      flows.delete(id);
    }
}

export async function startFlow(c: Core, a: Actor, brandId: string, accountId?: string): Promise<GoogleFlowView> {
  brandOf(c, a, brandId, 'owner');
  guard(a, 'owner');
  if (accountId) {
    const x = accountRow(c, a, accountId);
    if (x.network !== 'youtube' || x.mode !== 'live' || x.brand_id !== brandId) throw bad('That account cannot be reconnected here.');
  }
  const client = storedClient(c);
  if (!client) throw new AppError(409, 'First give Social Media Management the client file from Google.');
  // Waited for: giving back an old permission later could end the new one.
  for (const [id, f] of flows)
    if (f.c === c) {
      expire(f);
      if (f.brandId === brandId && f.status !== 'done' && f.status !== 'failed') await end(f, 'failed', 'A newer sign-in was started.');
      else if (c.now().getTime() > f.expires + FLOW_MS) flows.delete(id);
    }
  const f: Flow = {
    c,
    id: newId(),
    brandId,
    accountId,
    actor: a,
    client,
    state: randomBytes(32).toString('base64url'),
    verifier: randomBytes(48).toString('base64url'),
    redirect: '',
    url: '',
    expires: c.now().getTime() + FLOW_MS,
    status: 'waiting',
    channel: null,
    message: null,
    server: null,
  };
  flows.set(f.id, f);
  const server = createServer((req, res) => answer(f, req, res));
  f.server = server;
  await new Promise<void>((ok, no) => {
    server.once('error', no);
    server.listen(0, '127.0.0.1', () => ok());
  });
  // A newer sign-in may have been started while this one was opening.
  if (f.status !== 'waiting') {
    server.close();
    return view(f);
  }
  f.redirect = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  f.url = `${AUTH}?${new URLSearchParams({ client_id: client.clientId, redirect_uri: f.redirect, response_type: 'code', scope: SCOPES.join(' '), code_challenge: createHash('sha256').update(f.verifier).digest('base64url'), code_challenge_method: 'S256', state: f.state, prompt: 'consent' })}`;
  server.unref();
  f.timer = setTimeout(() => end(f, 'failed', 'The sign-in took longer than 10 minutes. Start again.'), FLOW_MS);
  f.timer.unref();
  audit(c, a, 'google.sign_in_started', 'brand:' + brandId, brandId);
  return view(f);
}

const same = (x: string, y: string) => timingSafeEqual(createHash('sha256').update(x).digest(), createHash('sha256').update(y).digest());
/** The fixed page the browser gets. Nothing from the request is ever written into it. */
function page(res: ServerResponse, status: number, text: string, then?: () => void) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'",
    connection: 'close',
  });
  res.end(`<!doctype html><meta charset="utf-8"><title>Social Media Management</title><p>${text}</p>`, then);
}
function answer(f: Flow, req: IncomingMessage, res: ServerResponse) {
  let u: URL;
  try {
    u = new URL(req.url ?? '/', f.redirect);
  } catch {
    return page(res, 400, 'This request was not understood.');
  }
  if (req.method !== 'GET' || u.pathname !== '/') return page(res, 404, 'Not found.');
  expire(f);
  if (req.headers.host !== new URL(f.redirect).host || f.status !== 'waiting' || !same(u.searchParams.get('state') ?? '', f.state))
    return page(res, 400, 'This sign-in link is not valid. Go back to Social Media Management and start again.');
  const error = u.searchParams.get('error'),
    code = u.searchParams.get('code');
  if (!error && !code) return page(res, 400, 'This sign-in link is not complete.');
  f.status = 'checking';
  page(res, 200, 'You can close this tab and go back to Social Media Management.', () => shut(f));
  if (error)
    return end(
      f,
      'failed',
      error === 'access_denied'
        ? 'You did not give permission, so nothing was connected. Start again when you want to.'
        : 'Google did not complete the sign-in. Please start again.',
    );
  void exchange(f, code!);
}
async function exchange(f: Flow, code: string) {
  const fetch = guarded(f.c);
  let d: any;
  try {
    d = await tokenCall(
      fetch,
      {
        code,
        client_id: f.client.clientId,
        client_secret: f.client.clientSecret,
        code_verifier: f.verifier,
        grant_type: 'authorization_code',
        redirect_uri: f.redirect,
      },
      [code, f.client.clientSecret, f.verifier],
    );
    const given = String(d?.scope ?? '').split(' ');
    if (!SCOPES.every(s => given.includes(s))) return fail(f, 'Google did not give both permissions. Start again and tick both boxes.');
    if (!d.refresh_token || !d.access_token) return fail(f, 'Google did not send a lasting sign-in. Please try again.');
    const ch = await readChannel(d.access_token, fetch);
    if (!ch) return fail(f, 'This Google account has no YouTube channel yet. Make a channel on YouTube first, then connect again.');
    if (f.status !== 'checking') return;
    const now = f.c.now().getTime(),
      left = Number(d.refresh_token_expires_in);
    // A Google project in Testing gets a sign-in for 7 days, even when the answer does not say so.
    f.grant = {
      refreshToken: d.refresh_token,
      uploads: ch.uploads,
      grantedAt: new Date(now).toISOString(),
      until: new Date(now + (left > 0 ? left * 1000 : WEEK_MS)).toISOString(),
    };
    f.channel = { id: ch.id, title: ch.title, handle: ch.handle, url: 'https://www.youtube.com/channel/' + encodeURIComponent(ch.id) };
    f.status = 'channel';
  } catch (e) {
    fail(
      f,
      (e as Error).name === 'NetworkError' ? (e as Error).message : 'Something went wrong while checking the sign-in. Please try again.',
    );
  } finally {
    const token = d?.refresh_token ?? d?.access_token;
    if (token && f.grant?.refreshToken !== token && f.status !== 'done') await giveBack(f, token);
  }
}
const fail = (f: Flow, message: string) => {
  if (f.status === 'checking') end(f, 'failed', message);
};

export function confirmFlow(c: Core, a: Actor, flow: string, channelId: string) {
  const f = find(c, a, flow),
    g = f.grant,
    ch = f.channel;
  if (f.status !== 'channel' || !g || !ch)
    throw new AppError(409, f.message ?? 'This sign-in is not waiting to be confirmed. Start again.');
  brandOf(c, a, f.brandId, 'owner'); // it may have been archived in the meantime
  if (channelId !== ch.id) throw bad('That is not the channel of this sign-in.');
  const r = saveConnection(
    c,
    a,
    f.brandId,
    'youtube',
    { remoteAccountId: ch.id, handle: ch.handle || ch.title, displayName: ch.title },
    {
      clientId: f.client.clientId,
      clientSecret: f.client.clientSecret,
      refreshToken: g.refreshToken,
      channelId: ch.id,
      uploadsPlaylistId: g.uploads,
      grantedAt: g.grantedAt,
    },
    f.accountId,
    g.until,
  );
  end(f, 'done');
  return {
    ...r,
    notes: [
      ...r.notes,
      `This sign-in ends on ${new Intl.DateTimeFormat('en-GB', { timeZone: TZ, dateStyle: 'full', timeStyle: 'short' }).format(Date.parse(g.until))} (${zoneLabel(TZ)}). Press Reconnect before then.`,
    ],
  };
}
