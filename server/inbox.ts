import { type Actor, AppError, alert, audit, brandOf, type Core, clearAlert, emit, guard, iso, json, missing, setting } from './core.ts';
import { newId, type Row } from './db.ts';
import { entry } from './networks/catalog.ts';
import { NetworkError } from './networks/types.ts';
import { credentials, markReconnect } from './publisher.ts';
import { guarded } from './safe-url.ts';

const view = (i: Row) => ({
  id: i.id,
  network: i.network,
  handle: i.handle,
  kind: i.kind,
  author: i.author,
  text: i.text,
  url: i.url,
  receivedAt: i.received_at,
  status: i.status,
  draft: i.draft,
  draftBy: i.draft_by,
  repliedAt: i.replied_at,
  error: i.error,
});
const SQL = 'SELECT i.*, a.network, a.handle FROM inbox i JOIN accounts a ON a.id=i.account_id';
export const inboxRow = (c: Core, a: Actor, id: string) => {
  const i = c.db.get(SQL + ' WHERE i.id=?', id);
  if (!i) throw missing('That message');
  guard(a, 'read', i.brand_id);
  return i;
};
export const listInbox = (c: Core, a: Actor, brandId: string, status?: string) => {
  brandOf(c, a, brandId);
  return c.db
    .all(SQL + " WHERE i.brand_id=? AND (?='' OR i.status=?) ORDER BY i.received_at DESC LIMIT 200", brandId, status ?? '', status ?? '')
    .map(view);
};
export async function syncInbox(c: Core, brandId: string) {
  let added = 0,
    before = 0;
  const failed: string[] = [],
    rules = c.db.all('SELECT * FROM keyword_rules WHERE brand_id=? AND enabled=1', brandId);
  for (const acc of c.db.all("SELECT * FROM accounts WHERE brand_id=? AND mode='live' AND removed_at IS NULL", brandId)) {
    const ad = c.adapters[acc.network as keyof typeof c.adapters];
    if (!ad?.inbox) continue;
    if (acc.status !== 'connected') {
      failed.push(`${entry(acc.network).label} (${acc.handle}): reconnect this account first.`);
      continue;
    }
    before = added;
    try {
      const r = await ad.inbox(credentials(c, acc), acc.inbox_cursor, guarded(c));
      c.db.tx(() => {
        for (const m of r.messages) {
          const id = newId(),
            n = c.db.run(
              'INSERT OR IGNORE INTO inbox(id,brand_id,account_id,remote_id,kind,author,text,url,context,received_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
              id,
              brandId,
              acc.id,
              m.remoteId,
              m.kind,
              m.author,
              m.text,
              m.url ?? null,
              JSON.stringify(m.context),
              m.receivedAt,
            );
          if (!n) continue;
          added++;
          // Keyword rules only prepare a draft, at most one per person per day. The owner sends it.
          const hit = rules.find(k =>
            new RegExp(`(^|[^\\p{L}\\p{N}])${k.keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'iu').test(m.text),
          );
          const recent =
            hit &&
            c.db.get(
              "SELECT 1 x FROM inbox WHERE account_id=? AND author=? AND draft_by='keyword rule' AND received_at>=? AND id<>?",
              acc.id,
              m.author,
              new Date(c.now().getTime() - 864e5).toISOString(),
              id,
            );
          if (hit && !recent) c.db.update('inbox', id, { draft: hit.reply, draft_by: 'keyword rule', status: 'draft_ready' });
        }
        c.db.update('accounts', acc.id, { inbox_cursor: r.cursor });
        const n = added - before;
        if (n)
          emit(c, brandId, 'message', `${n} new ${n === 1 ? 'message' : 'messages'} on ${entry(acc.network).label} (${acc.handle}).`, {
            network: acc.network,
            count: n,
          });
      });
    } catch (e) {
      failed.push(`${entry(acc.network).label}: ${(e as Error).message}`);
      if (e instanceof NetworkError && e.kind === 'auth') markReconnect(c, acc, e.message);
    }
  }
  return { added, failed };
}
export function draftReply(c: Core, a: Actor, id: string, text: string, by = `${a.kind}:${a.name}`) {
  const i = inboxRow(c, a, id);
  guard(a, 'draft', i.brand_id);
  if (['replied', 'sending', 'check', 'closed'].includes(i.status))
    throw new AppError(409, 'This message was already answered or marked as done.');
  c.db.update('inbox', id, { draft: text, draft_by: by, status: text.trim() ? 'draft_ready' : 'new', error: null });
  audit(c, a, 'reply.drafted', 'inbox:' + id, i.brand_id);
  return view(inboxRow(c, a, id));
}
export function closeMessage(c: Core, a: Actor, id: string) {
  const i = inboxRow(c, a, id);
  guard(a, 'draft', i.brand_id);
  c.db.update('inbox', id, { status: 'closed' });
  clearAlert(c, 'reply:' + id);
  return view(inboxRow(c, a, id));
}
const UNSURE = 'It is not certain that the reply was sent. Look on the network before answering again.';
const askCheck = (c: Core, i: Row) => {
  c.db.update('inbox', i.id, { status: 'check', error: UNSURE });
  alert(c, 'warning', 'reply:' + i.id, `Check needed: your reply to ${i.author} may or may not have been sent.`, i.brand_id);
};
/** Called at start-up: the app stopped while a reply was being sent. */
export function recoverInbox(c: Core) {
  for (const i of c.db.all("SELECT * FROM inbox WHERE status='sending'")) askCheck(c, i);
}
/** Owner only. text is what the owner saw on screen; it must match the saved draft. */
export async function sendReply(c: Core, a: Actor, id: string, text: string) {
  const i = inboxRow(c, a, id);
  guard(a, 'owner');
  if (setting(c, 'live_publishing', 'off') !== 'on')
    throw new AppError(409, 'Real publishing is switched off. Turn it on in Settings to send replies.');
  if (!text.trim()) throw new AppError(400, 'Write a reply first.');
  const acc = c.db.get('SELECT * FROM accounts WHERE id=?', i.account_id)!,
    ad = c.adapters[acc.network as keyof typeof c.adapters];
  if (!ad?.reply || acc.mode !== 'live' || acc.removed_at) throw new AppError(409, 'This network does not allow replies from this app.');
  if (!c.db.run("UPDATE inbox SET status='sending', draft=?, error=NULL WHERE id=? AND status IN('new','draft_ready','failed')", text, id))
    throw new AppError(409, 'This message was already answered or is being sent.');
  try {
    const r = await ad.reply(credentials(c, acc), json(i.context), text, i.id, guarded(c));
    c.db.update('inbox', id, { status: 'replied', replied_at: iso(c), reply_remote_id: r.remoteId });
    clearAlert(c, 'reply:' + id);
    audit(c, a, 'reply.sent', 'inbox:' + id, i.brand_id, r.remoteId);
  } catch (e) {
    const unsure = !(e instanceof NetworkError) || e.kind === 'ambiguous';
    if (unsure) askCheck(c, i);
    else c.db.update('inbox', id, { status: 'failed', error: (e as Error).message });
    audit(c, a, 'reply.failed', 'inbox:' + id, i.brand_id, (e as Error).message);
  }
  return view(inboxRow(c, a, id));
}
export const listRules = (c: Core, a: Actor, brandId: string) => {
  brandOf(c, a, brandId);
  return c.db
    .all('SELECT * FROM keyword_rules WHERE brand_id=? ORDER BY created_at', brandId)
    .map(k => ({ id: k.id, keyword: k.keyword, reply: k.reply, enabled: !!k.enabled }));
};
export function addRule(c: Core, a: Actor, brandId: string, keyword: string, reply: string) {
  brandOf(c, a, brandId, 'owner');
  const id = newId();
  c.db.insert('keyword_rules', { id, brand_id: brandId, keyword: keyword.trim(), reply: reply.trim(), created_at: iso(c) });
  audit(c, a, 'keyword_rule.added', 'rule:' + id, brandId, keyword);
  return listRules(c, a, brandId).find(r => r.id === id)!;
}
export function removeRule(c: Core, a: Actor, id: string) {
  const k = c.db.get('SELECT * FROM keyword_rules WHERE id=?', id);
  if (!k) throw missing('That rule');
  guard(a, 'owner');
  c.db.run('DELETE FROM keyword_rules WHERE id=?', id);
  audit(c, a, 'keyword_rule.removed', 'rule:' + id, k.brand_id, k.keyword);
  return { removed: true };
}
