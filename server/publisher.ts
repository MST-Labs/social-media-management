import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { type Actor, AppError, alert, audit, type Core, clearAlert, emit, guard, iso, setSetting, setting, system } from './core.ts';
import { newId, type Row } from './db.ts';
import { entry } from './networks/catalog.ts';
import { type Credentials, type MediaFile, NetworkError, type PublishInput, type PublishResult } from './networks/types.ts';
import type { RemoteState, YouTubeOptions } from './networks/youtube-options.ts';
import { checkPost, composeText, contentHash, getPost, limitCheck, mediaOf, spawnNext, targetRow } from './posts.ts';
import { guarded } from './safe-url.ts';
import { localToUtc } from './time.ts';

export const GRACE_MS = 30 * 60e3,
  LEASE_MS = 15 * 60e3,
  MAX_ATTEMPTS = 5,
  RESUME_MS = 24 * 3600e3;
const SYS = system('publisher');

export function credentials(c: Core, acc: Row): Credentials {
  try {
    return c.vault.open<Credentials>(acc.credentials, 'account:' + acc.id);
  } catch {
    throw new NetworkError('auth', 'The saved sign-in cannot be read on this computer. Please reconnect the account.');
  }
}
export function markReconnect(c: Core, acc: Row, message: string) {
  const cur = c.db.get('SELECT status s, credentials k FROM accounts WHERE id=?', acc.id);
  if (cur?.k !== acc.credentials) return; // connected again in the meantime: the old sign-in says nothing about the new one
  if (cur?.s !== 'needs_reconnect') audit(c, SYS, 'account.sign_in_ended', 'account:' + acc.id, acc.brand_id, message);
  c.db.update('accounts', acc.id, { status: 'needs_reconnect', last_error: message, last_checked_at: iso(c) });
  alert(c, 'error', 'reconnect:' + acc.id, `${entry(acc.network).label} (${acc.handle}) must be reconnected: ${message}`, acc.brand_id);
}
/** Works out the overall post status from its accounts. */
export function rollup(c: Core, postId: string) {
  const all = c.db.all('SELECT status, simulated FROM post_targets WHERE post_id=?', postId),
    any = (x: string) => all.some(t => t.status === x);
  // Practice results never count as success when the post also has real accounts.
  const real = all.filter(t => !t.simulated),
    s = (real.length ? real : all).map(t => t.status as string),
    has = (x: string) => s.includes(x);
  const status =
    any('publishing') || (any('scheduled') && all.some(t => t.status !== 'scheduled'))
      ? 'publishing'
      : any('scheduled')
        ? 'scheduled'
        : any('needs_check') || any('unknown')
          ? 'needs_check'
          : s.every(x => x === 'published')
            ? 'published'
            : has('published')
              ? 'partly_published'
              : s.every(x => x === 'closed')
                ? 'closed'
                : 'failed';
  c.db.run(
    'UPDATE posts SET status=?, published_at=CASE WHEN ? THEN COALESCE(published_at,?) ELSE published_at END WHERE id=?',
    status,
    +has('published'),
    iso(c),
    postId,
  );
}
function finish(c: Core, t: Row, attempt: string, set: Record<string, string | number | null>, outcome: string, detail: string) {
  c.db.tx(() => {
    c.db.run('UPDATE publish_attempts SET finished_at=?, outcome=?, detail=? WHERE id=?', iso(c), outcome, detail.slice(0, 500), attempt);
    // A late answer may only change the row if no newer attempt has started.
    const newest = c.db.get('SELECT id FROM publish_attempts WHERE target_id=? ORDER BY rowid DESC LIMIT 1', t.id)?.id;
    const cur = c.db.get('SELECT status FROM post_targets WHERE id=?', t.id)?.status;
    if (
      newest !== attempt ||
      !(cur === 'publishing' || (['needs_check', 'unknown', 'scheduled'].includes(cur) && set.status === 'published'))
    )
      return;
    c.db.update('post_targets', t.id, { lease_until: null, ...set });
    rollup(c, t.post_id);
    if (set.status === 'published') clearAlert(c, 'target:' + t.id);
  });
}
function tell(c: Core, p: Row, acc: Row, url?: string | null) {
  const what = p.title || p.body.slice(0, 80),
    live = acc.mode === 'live',
    label = entry(acc.network).label;
  emit(
    c,
    p.brand_id,
    live ? 'published' : 'practice',
    live
      ? `Published on ${label} (${acc.handle}): ${what}${url ? ' ' + url : ''}`
      : `Practice post finished for ${label}: ${what}. Nothing was really published.`,
    { postId: p.id, network: acc.network, url: url ?? null },
  );
}
/** The upload state goes: it holds a private address and is no longer needed. */
const published = (c: Core, r: PublishResult, network: string) => ({
  status: 'published',
  remote_id: r.remoteId,
  url: r.url ?? null,
  published_at: iso(c),
  error: null,
  next_attempt_at: null,
  upload: null,
  upload_sent: null,
  upload_total: null,
  remote_state: null,
  next_check_at: c.adapters[network as keyof typeof c.adapters]?.inspect ? new Date(c.now().getTime() + 30e3).toISOString() : null,
});
const warn = (c: Core, t: Row, acc: Row, message: string) =>
  alert(c, 'error', 'ytcheck:' + t.id, `${entry(acc.network).label} (${acc.handle}): ${message}`, acc.brand_id);
/** null = none saved. A state that cannot be read is never treated as none. */
function uploadState(c: Core, t: Row): string | null {
  if (!t.upload) return null;
  try {
    return c.vault.open<string>(t.upload, 'upload:' + t.id);
  } catch {
    return 'unreadable';
  }
}
/** Certain that no video exists: not every byte was sent and the session did not end. */
const surelyUnfinished = (state: string) => {
  try {
    const s = JSON.parse(state);
    return s.full === false && !s.expired;
  } catch {
    return false;
  }
};
const expiredUpload = (state: string | null) => {
  if (!state) return false;
  try {
    return !!JSON.parse(state).expired;
  } catch {
    return true;
  }
};
const sealUpload = (c: Core, t: Row, state: string | null) => ({ upload: state === null ? null : c.vault.seal(state, 'upload:' + t.id) });

// Videos go out one after another. A video that was on time and only waits for the one before it is not late.
// The gap must stay short, so a computer that slept in between does not count as waiting.
const WAIT_GAP_MS = 5 * 60e3,
  queues = new WeakMap<Core, Map<string, number>>(),
  queueKey = (t: Row) => t.id + '|' + t.due_at;
function noteQueue(c: Core) {
  if (setting(c, 'publishing_paused', 'no') === 'yes') return;
  const now = c.now().getTime(),
    old = queues.get(c),
    next = new Map<string, number>();
  for (const t of c.db.all(
    "SELECT t.id, t.due_at, t.next_attempt_at FROM post_targets t JOIN accounts a ON a.id=t.account_id WHERE t.status='scheduled' AND t.next_attempt_at<=? AND a.network='youtube' AND a.mode='live' AND a.paused=0 AND a.status='connected'",
    iso(c),
  )) {
    const seen = old?.get(queueKey(t));
    if (now - Date.parse(t.due_at ?? t.next_attempt_at) <= GRACE_MS || (seen !== undefined && now - seen <= WAIT_GAP_MS))
      next.set(queueKey(t), now);
  }
  queues.set(c, next);
}
/** How late a post may be. An upload that began on time may be finished for a day. */
function inTime(c: Core, t: Row, at: number): boolean {
  const late = at - Date.parse(t.due_at ?? t.next_attempt_at);
  if (late <= GRACE_MS) return true;
  if (late > RESUME_MS) return false;
  if (c.db.get('SELECT upload u FROM post_targets WHERE id=?', t.id)?.u) return true;
  const seen = queues.get(c)?.get(queueKey(t));
  return seen !== undefined && at - seen <= WAIT_GAP_MS;
}
/** At the start: the copy that was sending is gone, so its uploads go on at once. A copy that still lives loses its turn before its next piece. */
export function releaseUploads(c: Core) {
  return c.db.run(
    "UPDATE post_targets SET lease_until='1970-01-01T00:00:00.000Z' WHERE status='publishing' AND account_id IN(SELECT id FROM accounts WHERE network='youtube' AND mode='live')",
  );
}

/** One worker pass. Safe to call often.
 *  Long uploads have their own loop (only = 'uploads'), so they never delay the other networks ('quick'). No value = both.
 *  alive says whether this copy of the app still leads; an upload stops when it does not. */
export async function publishTick(c: Core, only?: 'uploads' | 'quick', alive: () => boolean = () => true): Promise<number> {
  const now = iso(c),
    mine = only ? ` AND ${only === 'quick' ? 'NOT ' : ''}(a.network='youtube' AND a.mode='live')` : '';
  const rows = (where: string, p: string[] = [], order = '') =>
    c.db.all(`SELECT t.* FROM post_targets t JOIN accounts a ON a.id=t.account_id WHERE ${where}${mine} ${order}`, ...p);
  // A crash or sleep in the middle of sending: we cannot know whether it arrived, so it is never resent automatically.
  for (const t of rows("t.status='publishing' AND t.lease_until<?", [now])) {
    c.db.tx(() => {
      c.db.run("UPDATE publish_attempts SET outcome='interrupted', finished_at=? WHERE target_id=? AND finished_at IS NULL", now, t.id);
      c.db.update('post_targets', t.id, { status: 'unknown', lease_until: null, error: 'Sending was interrupted.' });
      rollup(c, t.post_id);
    });
  }
  for (const t of rows("t.status='unknown'")) await resolveUnknown(c, t);
  noteQueue(c);
  if (only !== 'uploads') signInWarnings(c);
  let n = 0;
  // An account that waits for a new sign-in is skipped, until its posts are so late that they are held back.
  const late = new Date(c.now().getTime() - GRACE_MS).toISOString();
  for (const t of rows(
    "t.status='scheduled' AND t.next_attempt_at<=? AND a.paused=0 AND (a.status<>'needs_reconnect' OR COALESCE(t.due_at,t.next_attempt_at)<CASE WHEN t.upload IS NULL THEN ? ELSE ? END)",
    [now, late, new Date(c.now().getTime() - RESUME_MS).toISOString()],
    'ORDER BY t.next_attempt_at LIMIT 20',
  )) {
    if (setting(c, 'publishing_paused', 'no') === 'yes' || !alive()) break;
    noteQueue(c);
    if (await publishOne(c, t.id, alive)) n++;
  }
  if (only !== 'uploads') await checkProcessing(c); // last, so a slow answer never delays a post
  return n;
}
function signInWarnings(c: Core) {
  const soon = new Date(c.now().getTime() + 864e5).toISOString();
  for (const a of c.db.all(
    "SELECT * FROM accounts WHERE mode='live' AND removed_at IS NULL AND status='connected' AND sign_in_until<=?",
    soon,
  )) {
    // Once for each sign-in: one that the owner dismissed stays dismissed.
    const key = `signin:${a.id}:${a.sign_in_until}`;
    if (c.db.get('SELECT 1 x FROM alerts WHERE key=?', key)) continue;
    alert(
      c,
      'warning',
      key,
      `${entry(a.network).label} (${a.handle}): Google ends the sign-in within a day. Press Reconnect before your next post is due.`,
      a.brand_id,
    );
  }
}
/** Follows a published video until the network has finished checking it. After that it is looked at every 25 days:
 *  YouTube's rules let an app keep what it read for at most 30 days without checking again. */
async function checkProcessing(c: Core) {
  // An account that waits for a new sign-in is asked again after the reconnect.
  for (const t of c.db.all(
    "SELECT t.id, t.published_at FROM post_targets t JOIN accounts a ON a.id=t.account_id WHERE t.status='published' AND t.next_check_at<=? AND a.status='connected' AND a.removed_at IS NULL ORDER BY t.next_check_at LIMIT 20",
    iso(c),
  )) {
    const age = c.now().getTime() - Date.parse(t.published_at);
    // Planned first, so that a failed check is simply tried again later.
    c.db.update('post_targets', t.id, {
      next_check_at: new Date(c.now().getTime() + (age > 48 * 3600e3 ? 864e5 : age > 30 * 60e3 ? 3600e3 : 120e3)).toISOString(),
    });
    try {
      await confirmTarget(c, t.id);
    } catch {
      /* tried again at the planned time */
    }
  }
}
async function resolveUnknown(c: Core, t: Row) {
  const acc = c.db.get('SELECT * FROM accounts WHERE id=?', t.account_id)!,
    ad = c.adapters[acc.network as keyof typeof c.adapters];
  let note = 'The network cannot tell this app whether the post arrived.';
  // Another pass or the owner may have settled it while the network was asked.
  const still = () => c.db.get('SELECT status s FROM post_targets WHERE id=?', t.id)?.s === 'unknown';
  const found = (r: PublishResult) =>
    c.db.tx(() => {
      if (!still()) return;
      c.db.update('post_targets', t.id, published(c, r, acc.network));
      rollup(c, t.post_id);
      clearAlert(c, 'target:' + t.id);
      audit(c, SYS, 'post.found_after_interruption', 'target:' + t.id, acc.brand_id, r.remoteId);
      if (r.warning) warn(c, t, acc, r.warning);
      tell(c, c.db.get('SELECT * FROM posts WHERE id=?', t.post_id)!, acc, r.url);
    });
  const state = uploadState(c, t),
    later = (error: string, at: number) =>
      c.db.tx(() => {
        if (!still()) return;
        c.db.update('post_targets', t.id, { status: 'scheduled', next_attempt_at: new Date(at).toISOString(), error });
        rollup(c, t.post_id);
      });
  const now = c.now().getTime(),
    goOn = () =>
      later('The upload was interrupted. It goes on from the same place.', now + (t.attempts > 1 ? 60e3 * 2 ** (t.attempts - 2) : 0));
  // The address of an upload is stored before its first byte. Without one, nothing was sent.
  if (!t.simulated && acc.network === 'youtube' && !acc.removed_at && state === null && t.attempts < MAX_ATTEMPTS) return goOn();
  if (t.simulated) note = 'Simulated sending was interrupted.';
  else if (state && ad?.resumeState)
    try {
      const r = await ad.resumeState(credentials(c, acc), state, guarded(c), s => {
        if (still()) c.db.update('post_targets', t.id, sealUpload(c, t, s));
      });
      if (r === 'unfinished') {
        // Certainly no video yet, so the same upload goes on. The approved time stays, and tries are limited.
        if (t.attempts < MAX_ATTEMPTS) return goOn();
        note = 'The upload was interrupted several times. No video was made yet.';
      } else if (r) return found(r);
      else note = 'The upload session has ended and the app did not find the video.';
    } catch (e) {
      note = 'The app could not check the network: ' + (e as Error).message;
      const kind = e instanceof NetworkError ? e.kind : null;
      if (kind === 'auth') markReconnect(c, acc, (e as Error).message);
      // No video can exist yet, so being offline for a moment is no reason to ask the owner.
      if (surelyUnfinished(state) && inTime(c, t, now)) {
        if (kind === 'auth') return later(`Waiting until you reconnect ${entry(acc.network).label}. ${(e as Error).message}`, now);
        if (kind === 'transient' || kind === 'rate') {
          if (still())
            c.db.update('post_targets', t.id, { error: 'The upload was interrupted. The app cannot reach YouTube yet and keeps trying.' });
          return;
        }
      }
    }
  else if (ad?.findExisting)
    try {
      const r = await ad.findExisting(credentials(c, acc), t.idem_key, guarded(c));
      if (r) return found(r);
      note = 'The app looked for the post and did not find it.';
    } catch (e) {
      note = 'The app could not check the network: ' + (e as Error).message;
    }
  c.db.tx(() => {
    if (!still()) return;
    c.db.update('post_targets', t.id, {
      status: 'needs_check',
      error: `It is not certain that this post was published. ${note} Look at ${entry(acc.network).label} and tell the app what you see.`,
    });
    rollup(c, t.post_id);
    alert(
      c,
      'error',
      'target:' + t.id,
      `Check needed: a ${entry(acc.network).label} post may or may not have been published.`,
      acc.brand_id,
    );
  });
}
/** Read in pieces, so that a large video is never in memory as a whole. */
const fileHash = async (path: string) => {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
};
async function publishOne(c: Core, targetId: string, alive: () => boolean): Promise<boolean> {
  const attempt = newId();
  let job: { t: Row; acc: Row; p: Row; media: Row[] } | null = null;
  c.db.tx(() => {
    const now = iso(c),
      t = c.db.get("SELECT * FROM post_targets WHERE id=? AND status='scheduled' AND next_attempt_at<=?", targetId, now);
    if (!t) return;
    const p = c.db.get('SELECT * FROM posts WHERE id=?', t.post_id)!,
      acc = c.db.get('SELECT * FROM accounts WHERE id=?', t.account_id)!;
    const stop = (status: string, error: string) => {
      c.db.update('post_targets', t.id, { status, error, next_attempt_at: null });
      rollup(c, p.id);
      alert(c, 'error', 'target:' + t.id, `${entry(acc.network).label} post not sent: ${error}`, p.brand_id);
      audit(c, SYS, 'post.not_sent', 'target:' + t.id, p.brand_id, error);
    };
    if (acc.paused) return;
    spawnNext(c, p);
    // Measured from the time you approved, not from the last retry.
    const ok = inTime(c, t, c.now().getTime());
    if (ok && acc.status === 'needs_reconnect') return;
    if (!ok)
      return stop(
        'missed',
        'It is more than 30 minutes late because the app was closed, asleep or paused, or because sending did not work in time. The post was held back. Choose "Send now" or "Pick a new time".',
      );
    if (p.approved_hash !== contentHash(c, p.id)) return stop('failed', 'The content changed after approval. Edit and approve it again.');
    if (acc.mode === 'live' && setting(c, 'live_publishing', 'off') !== 'on')
      return stop('failed', 'Real publishing is switched off in Settings.');
    const check = checkPost(c, SYS, p.id);
    const err = check.issues.find(i => i.level === 'error' && (!i.accountId || i.accountId === acc.id));
    if (err) return stop('failed', err.message);
    c.db.update('post_targets', t.id, {
      status: 'publishing',
      attempts: t.attempts + 1,
      lease_until: new Date(c.now().getTime() + LEASE_MS).toISOString(),
    });
    c.db.insert('publish_attempts', { id: attempt, target_id: t.id, started_at: now, outcome: 'started' });
    rollup(c, p.id);
    job = { t: { ...t, attempts: t.attempts + 1 }, acc, p, media: mediaOf(c, p.id) };
  });
  if (!job) return false;
  const { t, acc, p, media } = job as { t: Row; acc: Row; p: Row; media: Row[] },
    label = entry(acc.network).label;
  let stopped = false;
  try {
    const files: MediaFile[] = [];
    for (const m of media) {
      const path = join(c.dataDir, 'media', m.file);
      let hash: string;
      try {
        hash = await fileHash(path);
      } catch {
        throw new NetworkError('permanent', `The file "${m.name}" is missing on this computer, so nothing was sent.`);
      }
      if (hash !== m.sha256) throw new NetworkError('permanent', `The file "${m.name}" changed on disk after approval.`);
      files.push({
        path,
        mime: m.mime,
        kind: m.kind,
        bytes: m.bytes,
        width: m.width ?? undefined,
        height: m.height ?? undefined,
        durationSec: m.duration ?? undefined,
        alt: m.alt,
      });
    }
    let r: PublishResult;
    if (acc.mode === 'simulated') r = { remoteId: 'sim_' + t.idem_key };
    else {
      const ad = c.adapters[acc.network as keyof typeof c.adapters];
      if (!ad) throw new NetworkError('permanent', `${label} is not available for real publishing yet.`);
      const input: PublishInput = {
        idempotencyKey: t.idem_key,
        title: p.title,
        text: composeText(p, t.text_override),
        link: p.link || undefined,
        media: files,
      };
      if (acc.network === 'youtube') {
        let state = uploadState(c, t);
        // Only the newest attempt, while it is still sending, may write.
        const turn = () =>
          c.db.get('SELECT id FROM publish_attempts WHERE target_id=? ORDER BY rowid DESC LIMIT 1', t.id)?.id === attempt &&
          c.db.get('SELECT status s FROM post_targets WHERE id=?', t.id)?.s === 'publishing';
        input.youtube = t.options ? (JSON.parse(t.options) as YouTubeOptions) : undefined;
        if (state) audit(c, SYS, 'post.upload_resumed', 'target:' + t.id, p.brand_id);
        input.upload = {
          state,
          save(next) {
            if (!turn()) return;
            c.db.update('post_targets', t.id, sealUpload(c, t, next));
            if (!state && next) audit(c, SYS, 'post.upload_started', 'target:' + t.id, p.brand_id);
            state = next;
          },
          progress(sent, total) {
            noteQueue(c);
            if (!turn()) {
              stopped = true;
              return false;
            }
            c.db.update('post_targets', t.id, {
              lease_until: new Date(c.now().getTime() + LEASE_MS).toISOString(),
              upload_sent: sent,
              upload_total: total,
            });
            const a = c.db.get('SELECT paused, removed_at FROM accounts WHERE id=?', acc.id)!;
            stopped =
              !alive() ||
              !!a.paused ||
              !!a.removed_at ||
              setting(c, 'publishing_paused', 'no') === 'yes' ||
              setting(c, 'live_publishing', 'off') !== 'on';
            return !stopped;
          },
        };
      }
      r = await ad.publish(credentials(c, acc), input, guarded(c));
      if (!r?.remoteId) throw new NetworkError('ambiguous', `${label} answered without a post number.`);
    }
    finish(c, t, attempt, published(c, r, acc.mode === 'live' ? acc.network : ''), 'published', r.remoteId);
    audit(c, SYS, acc.mode === 'simulated' ? 'post.simulated' : 'post.published', 'target:' + t.id, p.brand_id, r.remoteId);
    if (r.warning) warn(c, t, acc, r.warning);
    tell(c, p, acc, r.url);
    // A network that can report on its processing is asked a little later.
    if (acc.mode === 'live' && !c.adapters[acc.network as keyof typeof c.adapters]?.inspect)
      await confirmTarget(c, t.id).catch(e => audit(c, SYS, 'post.not_confirmed', 'target:' + t.id, p.brand_id, (e as Error).message));
  } catch (e) {
    const x = e instanceof NetworkError ? e : new NetworkError('ambiguous', 'Unexpected problem while sending: ' + (e as Error).message);
    const due = t.due_at ?? t.next_attempt_at;
    if (stopped && x.kind === 'transient')
      finish(
        c,
        t,
        attempt,
        {
          status: 'scheduled',
          attempts: t.attempts - 1,
          error: 'The upload was stopped. It goes on from the same place.',
          next_attempt_at: iso(c),
        },
        x.kind,
        x.message,
      );
    else if (x.kind === 'auth') {
      // Nothing was sent. The post waits for a new sign-in; the 30 minute rule still applies.
      finish(
        c,
        t,
        attempt,
        {
          status: 'scheduled',
          attempts: t.attempts - 1,
          error: `Waiting until you reconnect ${label}. ${x.message}`,
          next_attempt_at: due,
        },
        x.kind,
        x.message,
      );
      markReconnect(c, acc, x.message);
    } else if (x.kind === 'ambiguous') {
      finish(c, t, attempt, { status: 'unknown', error: x.message }, 'ambiguous', x.message);
      const row = c.db.get("SELECT * FROM post_targets WHERE id=? AND status='unknown'", t.id);
      if (row) await resolveUnknown(c, row);
    } else if ((x.kind === 'rate' || x.kind === 'transient') && t.attempts < MAX_ATTEMPTS) {
      const next = c.now().getTime() + Math.max((x.retryAfterSec ?? 0) * 1000, 60e3 * 2 ** (t.attempts - 1));
      if (inTime(c, t, next))
        finish(c, t, attempt, { status: 'scheduled', error: x.message, next_attempt_at: new Date(next).toISOString() }, x.kind, x.message);
      else {
        const why = `${x.message} The next try would be more than 30 minutes late, so the post was held back. Nothing was sent.`;
        finish(
          c,
          t,
          attempt,
          { status: 'missed', error: `${why} Choose "Send now" or "Pick a new time".`, next_attempt_at: null },
          x.kind,
          x.message,
        );
        alert(c, 'error', 'target:' + t.id, `${label} post not sent: ${why}`, p.brand_id);
      }
    } else {
      finish(c, t, attempt, { status: 'failed', error: x.message, next_attempt_at: null }, x.kind, x.message);
      alert(c, 'error', 'target:' + t.id, `${label} post failed: ${x.message}`, p.brand_id);
    }
    audit(c, SYS, 'post.attempt_failed', 'target:' + t.id, p.brand_id, `${x.kind}: ${x.message}`);
  }
  return true;
}
export async function confirmTarget(c: Core, targetId: string): Promise<boolean | null> {
  const t = c.db.get(
    "SELECT t.*, a.network, a.mode, a.handle, a.brand_id FROM post_targets t JOIN accounts a ON a.id=t.account_id WHERE t.id=? AND t.status='published' AND a.removed_at IS NULL",
    targetId,
  );
  if (t?.mode !== 'live') return null;
  const ad = c.adapters[t.network as keyof typeof c.adapters];
  if (!ad?.confirm && !ad?.inspect) return null;
  const acc = c.db.get('SELECT * FROM accounts WHERE id=?', t.account_id)!,
    cred = () => credentials(c, acc);
  if (ad.inspect) {
    if (t.remote_id === 'owner_confirmed') return null;
    try {
      return inspected(c, t, await ad.inspect(cred(), t.remote_id, guarded(c)));
    } catch (e) {
      if (e instanceof NetworkError && e.kind === 'auth') markReconnect(c, acc, e.message);
      throw e;
    }
  }
  const ok = await ad.confirm!(cred(), t.remote_id, guarded(c));
  if (ok) c.db.update('post_targets', t.id, { confirmed_at: iso(c) });
  else gone(c, t);
  return ok;
}
/** The owner asks the network now, instead of waiting for the next check. */
export async function checkTarget(c: Core, a: Actor, id: string) {
  const t = targetRow(c, a, id);
  guard(a, 'publish', t.brand_id);
  if (t.status !== 'published') throw new AppError(409, 'This post has not been published yet.');
  if (c.db.get('SELECT removed_at r FROM accounts WHERE id=?', t.account_id)?.r)
    throw new AppError(409, 'This account was removed, so the app can no longer look.');
  try {
    await confirmTarget(c, id);
  } catch (e) {
    if (!(e instanceof NetworkError)) throw e;
    throw new AppError(502, e.message);
  }
  return getPost(c, a, t.post_id);
}
function gone(c: Core, t: Row) {
  c.db.update('post_targets', t.id, {
    confirmed_at: null,
    error: 'This post can no longer be found on the network. It may have been deleted there.',
  });
  alert(c, 'warning', 'gone:' + t.id, 'A published post can no longer be found on the network. It may have been deleted.', t.brand_id);
}
/** What the network reports about a video. true = ready, null = still being checked, false = failed or gone. */
function inspected(c: Core, t: Row, r: RemoteState): boolean | null {
  const old = t.remote_state ? (JSON.parse(t.remote_state) as RemoteState) : null,
    before = old?.state ?? null;
  c.db.update('post_targets', t.id, {
    remote_state: JSON.stringify(r),
    ...(r.state === 'processing'
      ? {}
      : { next_check_at: r.state === 'gone' ? null : new Date(c.now().getTime() + 25 * 864e5).toISOString() }),
  });
  const asked = t.options ? (JSON.parse(t.options) as YouTubeOptions).privacy : null;
  // Said once. Later the owner may have changed it at YouTube on purpose.
  if (asked && r.privacy && r.privacy !== asked && !old)
    warn(c, t, t, `you approved ${asked}, but the video is ${r.privacy}. Check it on the network.`);
  if (r.state === 'gone') {
    c.db.run("DELETE FROM metrics WHERE target_id=? AND source<>'Typed in by you'", t.id);
    gone(c, t);
    return false;
  }
  if (r.state === 'failed') {
    c.db.update('post_targets', t.id, { confirmed_at: null, error: r.detail });
    if (before !== 'failed') {
      alert(c, 'error', 'target:' + t.id, `${entry(t.network).label} (${t.handle}): ${r.detail}`, t.brand_id);
      audit(c, SYS, 'post.processing_failed', 'target:' + t.id, t.brand_id, `${t.remote_id}: ${r.detail}`);
    }
    return false;
  }
  if (r.state !== 'ready') return null;
  c.db.update('post_targets', t.id, { confirmed_at: t.confirmed_at ?? iso(c), error: null });
  if (before !== 'ready')
    audit(c, SYS, 'post.processed', 'target:' + t.id, t.brand_id, `${t.remote_id} ${r.privacy} channel ${r.channelId}`);
  return true;
}
/** Owner action for a failed, missed or uncertain account. */
export function resolveTarget(
  c: Core,
  a: Actor,
  id: string,
  action: 'send_again' | 'mark_published' | 'give_up',
  o: { at?: string; url?: string } = {},
) {
  return c.db.tx(() => {
    const t = targetRow(c, a, id);
    guard(a, 'publish', t.brand_id);
    const waits =
      t.status === 'scheduled' && action === 'give_up' && c.db.get('SELECT status s FROM posts WHERE id=?', t.post_id)!.s === 'publishing';
    if (!waits && !['failed', 'missed', 'needs_check', 'closed'].includes(t.status))
      throw new AppError(409, 'This item does not need a decision.');
    if (['needs_check', 'closed'].includes(t.status) && a.kind !== 'owner')
      throw new AppError(403, 'Only the owner can decide about an uncertain post or one that was given up.');
    const p = c.db.get('SELECT * FROM posts WHERE id=?', t.post_id)!;
    if (action === 'send_again') {
      if (!p.approved_hash || p.approved_hash !== contentHash(c, p.id))
        throw new AppError(409, 'The content must be approved again first.');
      const at = o.at ? localToUtc(o.at) : iso(c);
      if (o.at && Date.parse(at) < c.now().getTime() - 60000) throw new AppError(400, 'That time is in the past.');
      if (!t.simulated && setting(c, 'live_publishing', 'off') !== 'on')
        throw new AppError(409, 'Real publishing is switched off. Turn it on in Settings first.');
      if (o.at) limitCheck(c, t.account_id, at, p.id);
      // The saved upload stays, so this can never make a second video. Only an ended session that you looked at yourself starts again.
      const fresh = t.status === 'needs_check' && expiredUpload(uploadState(c, t));
      c.db.update('post_targets', id, {
        status: 'scheduled',
        attempts: 0,
        next_attempt_at: at,
        due_at: at,
        error: null,
        ...(fresh ? { upload: null, upload_sent: null, upload_total: null } : {}),
      });
      if (o.at && !c.db.get("SELECT 1 x FROM post_targets WHERE post_id=? AND id<>? AND status='published'", p.id, id))
        c.db.update('posts', p.id, { scheduled_at: at });
    } else if (action === 'mark_published') {
      if (t.status !== 'needs_check') throw new AppError(409, 'Only an uncertain post can be marked as published.');
      c.db.update('post_targets', id, {
        status: 'published',
        remote_id: 'owner_confirmed',
        url: o.url && /^https:\/\//.test(o.url) ? o.url : null,
        published_at: iso(c),
        confirmed_at: null,
        error: null,
        upload: null,
        upload_sent: null,
        upload_total: null,
      });
    } else c.db.update('post_targets', id, { status: 'closed', next_attempt_at: null, error: null });
    if (p.approved_hash === contentHash(c, p.id)) spawnNext(c, p);
    rollup(c, p.id);
    clearAlert(c, 'target:' + id);
    audit(c, a, 'post.decision', 'target:' + id, t.brand_id, action);
    return getPost(c, a, p.id);
  });
}
/** Called after a backup is restored: nothing may be sent until the owner has looked. */
export function holdAfterRestore(c: Core) {
  c.db.tx(() => {
    setSetting(c, 'publishing_paused', 'yes');
    c.db.run("DELETE FROM hook_sends WHERE status='waiting'");
    const rows = c.db.all("SELECT id, post_id FROM post_targets WHERE status IN('scheduled','publishing','unknown')");
    for (const t of rows) {
      c.db.update('post_targets', t.id, {
        status: 'needs_check',
        lease_until: null,
        next_attempt_at: null,
        error: 'This post was waiting when the backup was made. Check whether it has been published since then.',
      });
      rollup(c, t.post_id);
    }
    alert(c, 'warning', 'restored', `A backup was restored. Publishing is paused and ${rows.length} waiting item(s) need your decision.`);
    audit(c, SYS, 'backup.restored', 'system', null);
  });
}
