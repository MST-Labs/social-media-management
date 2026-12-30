import { type Actor, AppError, alert, audit, bad, brandOf, type Core, clearAlert, guard, iso, json, missing, system } from './core.ts';
import { newId, type Row } from './db.ts';
import { revoke } from './google.ts';
import { entry } from './networks/catalog.ts';
import { dropToken } from './networks/google-token.ts';
import { type AccountInfo, type Credentials, NetworkError } from './networks/types.ts';
import { credentials, markReconnect } from './publisher.ts';
import { guarded } from './safe-url.ts';

export interface BrandInput {
  name?: string;
  about?: string;
  audience?: string;
  voice?: string;
  pillars?: string[];
  bannedWords?: string[];
  hashtags?: string[];
  colors?: Record<string, string>;
  logoMediaId?: string | null;
  slots?: { day: number; time: string }[];
}
export const brandView = (b: Row) => ({
  id: b.id,
  name: b.name,
  about: b.about,
  audience: b.audience,
  voice: b.voice,
  pillars: json<string[]>(b.pillars),
  bannedWords: json<string[]>(b.banned_words),
  hashtags: json<string[]>(b.hashtags),
  colors: json<Record<string, string>>(b.colors),
  logoMediaId: b.logo_media_id,
  slots: json<{ day: number; time: string }[]>(b.slots),
});
function cols(c: Core, i: BrandInput, id?: string) {
  const o: Record<string, string | null> = {};
  for (const k of ['name', 'about', 'audience', 'voice'] as const) if (i[k] !== undefined) o[k] = i[k]!.trim();
  if (o.name === '') throw bad('A brand needs a name.');
  if (i.pillars) o.pillars = JSON.stringify(i.pillars);
  if (i.bannedWords) o.banned_words = JSON.stringify(i.bannedWords);
  if (i.hashtags) o.hashtags = JSON.stringify(i.hashtags.map(h => h.replace(/^#/, '')));
  if (i.colors) {
    if (Object.values(i.colors).some(v => !/^#[0-9a-f]{6}$/i.test(v))) throw bad('Colours must look like #A9BCFF.');
    o.colors = JSON.stringify(i.colors);
  }
  if (i.slots)
    o.slots = JSON.stringify(
      [...new Map(i.slots.map(s => [`${s.day} ${s.time}`, { day: s.day, time: s.time }])).values()].sort(
        (x, y) => x.day - y.day || x.time.localeCompare(y.time),
      ),
    );
  if (i.logoMediaId !== undefined) {
    if (i.logoMediaId && !c.db.get('SELECT 1 x FROM media WHERE id=? AND brand_id=?', i.logoMediaId, id ?? '')) throw missing('That logo');
    o.logo_media_id = i.logoMediaId;
  }
  return o;
}
export const listBrands = (c: Core, a: Actor) => {
  guard(a, 'read');
  return c.db
    .all('SELECT * FROM brands WHERE archived_at IS NULL AND (? IS NULL OR id=?) ORDER BY created_at', a.brandId ?? null, a.brandId ?? null)
    .map(brandView);
};
export function createBrand(c: Core, a: Actor, i: BrandInput) {
  guard(a, 'owner');
  if (!i.name?.trim()) throw bad('A brand needs a name.');
  const id = newId();
  c.db.insert('brands', { id, created_at: iso(c), ...cols(c, i) } as Record<string, string>);
  audit(c, a, 'brand.created', 'brand:' + id, id, i.name);
  return brandView(brandOf(c, a, id));
}
export function updateBrand(c: Core, a: Actor, id: string, i: BrandInput) {
  brandOf(c, a, id, 'owner');
  c.db.update('brands', id, cols(c, i, id));
  audit(c, a, 'brand.edited', 'brand:' + id, id);
  return brandView(brandOf(c, a, id));
}

/** Nothing is erased except the saved sign-ins. Refused while a post is on its way. */
export async function archiveBrand(c: Core, a: Actor, id: string) {
  const b = brandOf(c, a, id, 'owner');
  if (c.db.get('SELECT COUNT(*) n FROM brands WHERE archived_at IS NULL')!.n < 2)
    throw bad('This is your only brand. Add another one first.');
  if (c.db.get("SELECT 1 x FROM posts WHERE brand_id=? AND status IN('scheduled','publishing')", id))
    throw bad('This brand still has posts on the calendar. Take them off first.');
  for (const x of c.db.all('SELECT id FROM accounts WHERE brand_id=? AND removed_at IS NULL', id)) await removeAccount(c, a, x.id);
  c.db.tx(() => {
    const at = iso(c);
    c.db.update('brands', id, { archived_at: at });
    c.db.run('UPDATE api_tokens SET revoked_at=? WHERE brand_id=? AND revoked_at IS NULL', at, id);
    c.db.run('UPDATE automations SET enabled=0 WHERE brand_id=?', id);
    c.db.run('DELETE FROM hooks WHERE brand_id=?', id);
    c.db.run('UPDATE alerts SET resolved_at=? WHERE brand_id=? AND resolved_at IS NULL', at, id);
    audit(c, a, 'brand.archived', 'brand:' + id, id, b.name);
  });
  return { archived: true };
}

export const accountView = (x: Row) => {
  const e = entry(x.network);
  return {
    id: x.id,
    brandId: x.brand_id,
    network: x.network,
    label: e.label,
    mode: x.mode,
    handle: x.handle,
    displayName: x.display_name,
    status: x.status,
    paused: !!x.paused,
    dailyLimit: x.daily_limit,
    lastCheckedAt: x.last_checked_at,
    lastError: x.last_error,
    signInUntil: x.sign_in_until ?? null,
    metrics: x.mode === 'live' ? e.metrics : 'None. This account is simulated.',
    cost: e.cost,
    quota: e.quota,
  };
};
export const accountRow = (c: Core, a: Actor, id: string): Row => {
  const x = c.db.get('SELECT * FROM accounts WHERE id=? AND removed_at IS NULL', id);
  if (!x) throw missing('That account');
  guard(a, 'read', x.brand_id);
  return x;
};
export const listAccounts = (c: Core, a: Actor, brandId: string) => {
  brandOf(c, a, brandId);
  return c.db.all('SELECT * FROM accounts WHERE brand_id=? AND removed_at IS NULL ORDER BY network, created_at', brandId).map(accountView);
};
export function addSimulated(c: Core, a: Actor, brandId: string, network: string, handle: string) {
  brandOf(c, a, brandId, 'owner');
  const e = entry(network),
    id = newId();
  c.db.insert('accounts', {
    id,
    brand_id: brandId,
    network,
    mode: 'simulated',
    handle: handle.trim() || `${e.label} test`,
    display_name: handle.trim() || `${e.label} test`,
    daily_limit: e.dailyLimit,
    created_at: iso(c),
  });
  audit(c, a, 'account.simulated_added', 'account:' + id, brandId, network);
  return accountView(accountRow(c, a, id));
}
/** Checks the sign-in with a read-only request, then stores it encrypted. */
export async function connectLive(c: Core, a: Actor, brandId: string, network: string, cred: Credentials, accountId?: string) {
  brandOf(c, a, brandId, 'owner');
  const e = entry(network),
    ad = c.adapters[e.network];
  if (e.network === 'youtube') throw bad('Connect YouTube with the Google sign-in button, not by typing keys.');
  if (!e.live || !ad) throw bad(`Real publishing to ${e.label} is not built yet. You can add a simulated account.`);
  for (const f of e.fields ?? []) {
    cred[f.key] = (cred[f.key] ?? '').trim();
    if (!cred[f.key]) throw bad(`Fill in "${f.label}".`);
  }
  const clean = Object.fromEntries((e.fields ?? []).map(f => [f.key, cred[f.key]!]));
  let info: Awaited<ReturnType<typeof ad.verify>>;
  try {
    info = await ad.verify(clean, guarded(c));
  } catch (x) {
    throw new AppError(400, `${e.label} did not accept this: ${(x as Error).message}`);
  }
  return saveConnection(c, a, brandId, network, info, clean, accountId);
}
/** Stores a sign-in that was checked. A reconnect must be the same account on the network. */
export function saveConnection(
  c: Core,
  a: Actor,
  brandId: string,
  network: string,
  info: AccountInfo,
  clean: Credentials,
  accountId?: string,
  signInUntil: string | null = null,
) {
  const e = entry(network);
  return c.db.tx(() => {
    const at = iso(c);
    let id = accountId ?? newId();
    const same = c.db.get(
      "SELECT id FROM accounts WHERE brand_id=? AND network=? AND remote_account_id=? AND mode='live' AND removed_at IS NULL",
      brandId,
      network,
      info.remoteAccountId,
    );
    if (accountId) {
      const old = accountRow(c, a, accountId);
      if (old.mode !== 'live' || old.brand_id !== brandId || old.network !== network) throw bad('That account cannot be reconnected here.');
      if (old.remote_account_id !== info.remoteAccountId)
        throw bad('This sign-in belongs to a different account. Add it as a new account instead.');
    } else if (same) id = same.id;
    const set = {
      handle: info.handle,
      display_name: info.displayName,
      remote_account_id: info.remoteAccountId,
      credentials: c.vault.seal(clean, 'account:' + id),
      status: 'connected',
      last_checked_at: at,
      last_error: null,
      key_refreshed_at: at,
      sign_in_until: signInUntil,
    };
    if (accountId || same) c.db.update('accounts', id, set);
    else c.db.insert('accounts', { id, brand_id: brandId, network, mode: 'live', daily_limit: e.dailyLimit, created_at: at, ...set });
    clearAlert(c, 'reconnect:' + id);
    clearSignInAlerts(c, id);
    audit(
      c,
      a,
      accountId || same ? 'account.reconnected' : 'account.connected',
      'account:' + id,
      brandId,
      network === 'youtube' ? `youtube channel ${info.remoteAccountId}` : network,
    );
    return { ...accountView(accountRow(c, a, id)), notes: info.notes ?? [] };
  });
}
const clearSignInAlerts = (c: Core, id: string) =>
  c.db.run('UPDATE alerts SET resolved_at=? WHERE key LIKE ? AND resolved_at IS NULL', iso(c), `signin:${id}:%`);
/** At the start: after a move to another computer the saved sign-ins cannot be opened. Says so at once instead of when a post is due. */
export function checkVault(c: Core) {
  for (const x of c.db.all(
    "SELECT * FROM accounts WHERE mode='live' AND removed_at IS NULL AND status='connected' AND credentials IS NOT NULL",
  )) {
    try {
      c.vault.open(x.credentials, 'account:' + x.id);
    } catch {
      markReconnect(c, x, 'The saved sign-in cannot be opened on this computer. Press Reconnect.');
    }
  }
}
/** Some keys end after a while. They are renewed every week, long before that.
 *  YouTube is checked every 12 hours, so that Reconnect shows up before a post is due. */
export async function renewKeys(c: Core) {
  try {
    await renew(c);
  } finally {
    dropStale(c);
  }
}
async function renew(c: Core) {
  const old = new Date(c.now().getTime() - 7 * 864e5).toISOString(),
    half = new Date(c.now().getTime() - 12 * 3600e3).toISOString();
  for (const x of c.db.all(
    "SELECT * FROM accounts WHERE mode='live' AND removed_at IS NULL AND status='connected' AND (key_refreshed_at IS NULL OR key_refreshed_at<CASE network WHEN 'youtube' THEN ? ELSE ? END)",
    half,
    old,
  )) {
    const ad = c.adapters[x.network as keyof typeof c.adapters];
    if (!ad?.refresh) continue;
    const label = `${entry(x.network).label} (${x.handle})`;
    try {
      const cred = await ad.refresh(credentials(c, x), guarded(c));
      // Skipped when the owner connected the account again in the meantime.
      if (
        c.db.run(
          'UPDATE accounts SET credentials=?, key_refreshed_at=? WHERE id=? AND credentials=?',
          cred ? c.vault.seal(cred, 'account:' + x.id) : x.credentials,
          iso(c),
          x.id,
          x.credentials,
        )
      )
        clearAlert(c, 'renew:' + x.id);
    } catch (e) {
      if (e instanceof NetworkError && e.kind === 'auth') markReconnect(c, x, e.message);
      else
        alert(
          c,
          'warning',
          'renew:' + x.id,
          `The key of ${label} could not be renewed yet. The app keeps trying. ${(e as Error).message}`,
          x.brand_id,
        );
    }
  }
}
/** YouTube's rules: what was read may be kept for 30 days without a working sign-in. Numbers you typed in yourself stay. */
export function dropStale(c: Core) {
  for (const x of c.db.all(
    "SELECT id, brand_id FROM accounts WHERE network='youtube' AND mode='live' AND removed_at IS NULL AND COALESCE(key_refreshed_at,created_at)<?",
    new Date(c.now().getTime() - 29 * 864e5).toISOString(),
  ))
    c.db.tx(() => {
      const n =
        c.db.run("DELETE FROM metrics WHERE account_id=? AND source<>'Typed in by you'", x.id) +
        c.db.run('UPDATE post_targets SET remote_state=NULL WHERE account_id=? AND remote_state IS NOT NULL', x.id);
      if (n) audit(c, system('accounts'), 'account.old_data_deleted', 'account:' + x.id, x.brand_id, 'No working sign-in for 29 days');
    });
}
/** Asks the network whether the sign-in works and takes over the current name and handle.
 *  An account is known by its permanent number (remote_account_id), never by its handle, so a new name keeps everything. */
export async function checkAccount(c: Core, a: Actor, id: string) {
  const x = accountRow(c, a, id);
  if (x.mode === 'simulated') return accountView(x);
  try {
    const info = await c.adapters[x.network as keyof typeof c.adapters]!.verify(credentials(c, x), guarded(c));
    if (info.remoteAccountId !== x.remote_account_id)
      throw new NetworkError('auth', 'This sign-in now belongs to a different account. Press Reconnect, or add it as a new account.');
    // Without a handle the YouTube adapter gives the title; that is no reason to lose the handle.
    const noHandle = x.network === 'youtube' && x.handle.startsWith('@') && !info.handle.startsWith('@'),
      handle = noHandle ? x.handle : info.handle || x.handle,
      name = info.displayName || x.display_name;
    c.db.tx(() => {
      // Skipped when the account was removed or connected again while the network was answering.
      if (
        !c.db.run(
          "UPDATE accounts SET status='connected', last_checked_at=?, last_error=NULL, handle=?, display_name=? WHERE id=? AND removed_at IS NULL AND credentials=?",
          iso(c),
          handle,
          name,
          id,
          x.credentials,
        )
      )
        return;
      // The new name itself is not written here: names read from YouTube must stay deletable, the audit history is not.
      if (handle !== x.handle || name !== x.display_name)
        audit(c, a, 'account.renamed', 'account:' + id, x.brand_id, `${x.network}: new name or handle, same account number`);
      clearAlert(c, 'reconnect:' + id);
      clearAlert(c, 'check:' + id);
    });
  } catch (e) {
    const m = (e as Error).message;
    if (e instanceof NetworkError && e.kind === 'auth') markReconnect(c, x, m);
    else if (
      c.db.run(
        'UPDATE accounts SET last_checked_at=?, last_error=? WHERE id=? AND removed_at IS NULL AND credentials=?',
        iso(c),
        m,
        id,
        x.credentials,
      )
    )
      alert(c, 'warning', 'check:' + id, `${entry(x.network).label} (${x.handle}) could not be checked: ${m}`, x.brand_id);
  }
  return accountView(accountRow(c, a, id));
}
export function updateAccount(c: Core, a: Actor, id: string, i: { paused?: boolean; dailyLimit?: number }) {
  const x = accountRow(c, a, id);
  guard(a, 'owner');
  const o: Record<string, number> = {};
  if (i.paused !== undefined) o.paused = +i.paused;
  if (i.dailyLimit) o.daily_limit = i.dailyLimit;
  c.db.update('accounts', id, o);
  audit(c, a, 'account.edited', 'account:' + id, x.brand_id, JSON.stringify(i));
  return accountView(accountRow(c, a, id));
}
/** The database part happens at once. For YouTube the access is then withdrawn at Google. */
export async function removeAccount(c: Core, a: Actor, id: string) {
  const x = accountRow(c, a, id);
  guard(a, 'owner');
  if (c.db.get("SELECT 1 x FROM post_targets WHERE account_id=? AND status IN('scheduled','publishing')", id))
    throw new AppError(409, 'Posts are still waiting for this account. Take them off the schedule first.');
  const google = x.network === 'youtube' && x.mode === 'live';
  let cred: Credentials | null = null,
    shared = false;
  if (google) {
    try {
      cred = credentials(c, x);
    } catch {
      /* told below */
    }
    // Withdrawing ends all access of the whole Google project for that user, and the app cannot see which Google user another channel belongs to.
    shared = c.db.all("SELECT * FROM accounts WHERE network='youtube' AND mode='live' AND removed_at IS NULL AND id<>?", id).some(o => {
      try {
        return !cred || credentials(c, o).clientId === cred.clientId;
      } catch {
        return false;
      }
    });
  }
  c.db.tx(() => {
    c.db.update('accounts', id, {
      removed_at: iso(c),
      credentials: null,
      sign_in_until: null,
      ...(google ? { handle: 'Removed channel', display_name: 'Removed channel', remote_account_id: null } : {}),
    });
    clearAlert(c, 'reconnect:' + id);
    clearAlert(c, 'renew:' + id);
    clearAlert(c, 'check:' + id);
    clearSignInAlerts(c, id);
    // Data that came from YouTube goes when the access goes.
    if (google) {
      c.db.run('DELETE FROM metrics WHERE account_id=?', id);
      c.db.run(
        'UPDATE post_targets SET remote_state=NULL, next_check_at=NULL, upload=NULL, upload_sent=NULL, upload_total=NULL WHERE account_id=?',
        id,
      );
    }
    audit(c, a, 'account.removed', 'account:' + id, x.brand_id, 'saved sign-in erased');
  });
  const notes: string[] = [],
    self = 'You can end it yourself at https://myaccount.google.com/permissions';
  if (google) {
    if (cred) dropToken(cred);
    if (shared)
      notes.push(
        `Google still allows this app to use your account, because another YouTube channel here may use the same permission. ${self}`,
      );
    else if (!cred || !(await revoke(cred.refreshToken!, guarded(c)))) notes.push(`Google could not be told to end the access. ${self}`);
  }
  return { removed: true, notes };
}
