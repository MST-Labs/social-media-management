// Notifications to a phone, a chat or another program. The owner sets them up; only short facts are sent.
// Signing follows https://github.com/standard-webhooks/standard-webhooks (read 2026-12-29).
import { createHmac, randomBytes } from 'node:crypto';
import { type Actor, alert, audit, bad, brandOf, type Core, clearAlert, type EventName, guard, iso, json, missing } from './core.ts';
import { newId, type Row } from './db.ts';
import { assertPublicUrl, guarded } from './safe-url.ts';

export const HOOK_KINDS = ['ntfy', 'discord', 'slack', 'json'] as const;
type Kind = (typeof HOOK_KINDS)[number];
const MAX = 6,
  KEEP_MS = 24 * 3600e3;
const view = (h: Row) => ({
  id: h.id as string,
  name: h.name as string,
  kind: h.kind as Kind,
  host: h.host as string,
  events: json<EventName[]>(h.events),
  enabled: !!h.enabled,
  lastStatus: h.last_status as string | null,
  lastAt: h.last_at as string | null,
  lastError: h.last_error as string | null,
});
const row = (c: Core, a: Actor, id: string): Row => {
  const h = c.db.get('SELECT * FROM hooks WHERE id=?', id);
  if (!h) throw missing('That notification');
  guard(a, 'owner', h.brand_id);
  return h;
};
export const listHooks = (c: Core, a: Actor, brandId: string) => {
  brandOf(c, a, brandId, 'owner');
  return c.db.all('SELECT * FROM hooks WHERE brand_id=? ORDER BY created_at', brandId).map(view);
};

export async function addHook(c: Core, a: Actor, brandId: string, i: { name: string; kind: Kind; url: string; events: EventName[] }) {
  brandOf(c, a, brandId, 'owner');
  const u = await assertPublicUrl(c, i.url.trim());
  if (u.protocol !== 'https:') throw bad('The address must start with https://');
  if (i.kind === 'ntfy' && !/^\/[A-Za-z0-9_-]{12,64}$/.test(u.pathname))
    throw bad(
      'An ntfy address looks like https://ntfy.sh/your-topic. Use at least 12 letters, numbers, - or _ for the topic, because anyone who guesses it can read your notifications.',
    );
  if (i.kind === 'discord' && !(/(^|\.)discord(app)?\.com$/.test(u.hostname) && u.pathname.startsWith('/api/webhooks/')))
    throw bad('A Discord address starts with https://discord.com/api/webhooks/');
  if (i.kind === 'slack' && u.hostname !== 'hooks.slack.com') throw bad('A Slack address starts with https://hooks.slack.com/');
  const id = newId(),
    secret = i.kind === 'json' ? 'whsec_' + randomBytes(32).toString('base64') : null;
  // The address itself works like a password for these services, so it is encrypted and never shown again.
  c.db.insert('hooks', {
    id,
    brand_id: brandId,
    name: i.name.trim() || u.hostname,
    kind: i.kind,
    host: u.hostname,
    target: c.vault.seal({ url: u.href, secret }, 'hook:' + id),
    events: JSON.stringify([...new Set(i.events)]),
    created_at: iso(c),
  });
  audit(c, a, 'notification.added', 'hook:' + id, brandId, `${i.kind}: ${i.events.join(', ')}`);
  return { ...view(row(c, a, id)), secret };
}
export function setHook(c: Core, a: Actor, id: string, enabled: boolean) {
  const h = row(c, a, id);
  c.db.tx(() => {
    c.db.update('hooks', id, { enabled: +enabled });
    if (!enabled) c.db.run("DELETE FROM hook_sends WHERE hook_id=? AND status='waiting'", id);
    audit(c, a, enabled ? 'notification.resumed' : 'notification.paused', 'hook:' + id, h.brand_id);
    clearAlert(c, 'hook:' + id);
  });
  return view(row(c, a, id));
}
export function removeHook(c: Core, a: Actor, id: string) {
  const h = row(c, a, id);
  c.db.run('DELETE FROM hooks WHERE id=?', id);
  clearAlert(c, 'hook:' + id);
  audit(c, a, 'notification.removed', 'hook:' + id, h.brand_id, h.name);
  return { removed: true };
}
export async function testHook(c: Core, a: Actor, id: string) {
  const h = row(c, a, id);
  try {
    await send(c, h, [
      {
        id: newId(),
        event: 'test',
        text: 'This is a test from Social Media Management. Notifications work.',
        data: '{}',
        created_at: iso(c),
      },
    ]);
  } catch (e) {
    mark(c, h, (e as Error).message);
    throw bad((e as Error).message);
  }
  mark(c, h, null);
  return { sent: true };
}
const mark = (c: Core, h: Row, error: string | null) =>
  c.db.update('hooks', h.id, { last_status: error ? 'failed' : 'ok', last_at: iso(c), last_error: error });

async function send(c: Core, h: Row, items: Row[]) {
  let t: { url: string; secret: string | null };
  try {
    t = c.vault.open(h.target, 'hook:' + h.id);
  } catch {
    throw new Error('The saved address cannot be read on this computer. Remove this notification and add it again.');
  }
  const one = items[0]!,
    text =
      items
        .slice(0, 10)
        .map(x => x.text)
        .join('\n') + (items.length > 10 ? `\nAnd ${items.length - 10} more.` : ''),
    headers: Record<string, string> = { 'content-type': 'application/json' };
  let url = t.url,
    body: string;
  if (h.kind === 'ntfy') {
    const u = new URL(url);
    url = u.origin + '/';
    body = JSON.stringify({
      topic: u.pathname.slice(1),
      title: 'Social Media Management',
      message: text.slice(0, 3500),
      priority: items.some(x => x.event === 'problem') ? 4 : 3,
    });
  } else if (h.kind === 'discord') body = JSON.stringify({ content: text.slice(0, 1900), allowed_mentions: { parse: [] } });
  else if (h.kind === 'slack')
    body = JSON.stringify({ text: text.slice(0, 3500).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') });
  else {
    body = JSON.stringify({ type: one.event, timestamp: one.created_at, data: { message: one.text, ...json<object>(one.data) } });
    const at = String(Math.floor(c.now().getTime() / 1000));
    Object.assign(headers, {
      'webhook-id': one.id,
      'webhook-timestamp': at,
      'webhook-signature':
        'v1,' +
        createHmac('sha256', Buffer.from(t.secret!.slice(6), 'base64'))
          .update(`${one.id}.${at}.${body}`)
          .digest('base64'),
    });
  }
  let r: Response;
  try {
    r = await guarded(c)(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(15_000) });
  } catch (e) {
    throw new Error((e as Error).name === 'TimeoutError' ? `${h.host} took too long to answer.` : `${h.host} could not be reached.`);
  }
  await r.body?.cancel();
  if (!r.ok) throw new Error(`${h.host} answered with code ${r.status}.`);
}
/** Sends what is waiting. A receiver may get the same message twice after a crash; "webhook-id" tells it so. */
export async function hookTick(c: Core) {
  const now = c.now().getTime();
  c.db.run('DELETE FROM hook_sends WHERE created_at<?', new Date(now - 7 * KEEP_MS).toISOString());
  c.db.run("UPDATE hook_sends SET status='expired' WHERE status='waiting' AND created_at<?", new Date(now - KEEP_MS).toISOString());
  for (const h of c.db.all('SELECT * FROM hooks WHERE enabled=1')) {
    // People get one message with several lines. Programs get one call per event, always in order: while the oldest one waits for a new try, the rest waits too.
    const waiting = c.db.all("SELECT * FROM hook_sends WHERE hook_id=? AND status='waiting' ORDER BY rowid LIMIT 200", h.id),
      due =
        h.kind !== 'json'
          ? waiting.filter(x => x.next_at <= iso(c)).slice(0, 50)
          : waiting[0] && waiting[0].next_at <= iso(c)
            ? waiting.slice(0, 50)
            : [];
    if (!due.length) continue;
    for (const batch of h.kind === 'json' ? due.map(x => [x]) : [due]) {
      try {
        await send(c, h, batch);
        for (const x of batch) c.db.update('hook_sends', x.id, { status: 'sent' });
        mark(c, h, null);
        clearAlert(c, 'hook:' + h.id);
      } catch (e) {
        const m = (e as Error).message;
        mark(c, h, m);
        for (const x of batch) {
          const n = x.attempts + 1;
          c.db.update(
            'hook_sends',
            x.id,
            n >= MAX
              ? { status: 'failed', attempts: n }
              : { attempts: n, next_at: new Date(c.now().getTime() + 60e3 * 4 ** (n - 1)).toISOString() },
          );
          if (n >= MAX) alert(c, 'warning', 'hook:' + h.id, `Notifications to "${h.name}" do not arrive: ${m}`, h.brand_id);
        }
        break;
      }
    }
  }
}
