import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Db, newId, type Row } from './db.ts';
import type { Adapter, FetchLike, Network } from './networks/types.ts';
import { setZone } from './time.ts';
import type { Vault } from './vault.ts';

export type Scope = 'read' | 'draft' | 'approve' | 'publish' | 'owner';
export interface Actor {
  kind: 'owner' | 'token' | 'system';
  name: string;
  scopes: Scope[];
  brandId?: string;
}
export const OWNER: Actor = { kind: 'owner', name: 'owner', scopes: ['read', 'draft', 'approve', 'publish', 'owner'] };
/** Background work can read and draft. It can never approve. */
export const system = (name: string): Actor => ({ kind: 'system', name, scopes: ['read', 'draft'] });

export class AppError extends Error {
  status: number;
  issues?: unknown;
  constructor(status: number, message: string, issues?: unknown) {
    super(message);
    this.status = status;
    this.issues = issues;
  }
}
export const bad = (m: string, issues?: unknown) => new AppError(400, m, issues);
export const missing = (what: string) => new AppError(404, `${what} was not found.`);

export interface Core {
  db: Db;
  dataDir: string;
  vault: Vault;
  now: () => Date;
  fetch: FetchLike;
  adapters: Partial<Record<Network, Adapter>>;
  allowPrivateHosts: boolean;
}
export function createCore(o: {
  dataDir: string;
  vault: Vault;
  adapters: Core['adapters'];
  fetch?: FetchLike;
  now?: () => Date;
  allowPrivateHosts?: boolean;
}): Core {
  mkdirSync(join(o.dataDir, 'media'), { recursive: true });
  const c: Core = {
    db: new Db(join(o.dataDir, 'app.db')),
    dataDir: o.dataDir,
    vault: o.vault,
    adapters: o.adapters,
    fetch: o.fetch ?? fetch,
    now: o.now ?? (() => new Date()),
    allowPrivateHosts: o.allowPrivateHosts ?? false,
  };
  loadZone(c);
  return c;
}
export const iso = (c: Core) => c.now().toISOString();
export function audit(c: Core, a: Actor, action: string, entity: string, brandId: string | null, detail = '') {
  c.db.insert('audit', { at: iso(c), actor: `${a.kind}:${a.name}`, action, entity, brand_id: brandId, detail: detail.slice(0, 500) });
}
export function guard(a: Actor, scope: Scope, brandId?: string | null) {
  if (!a.scopes.includes(scope)) throw new AppError(403, `This connection does not have the "${scope}" permission.`);
  if (a.brandId && brandId !== undefined && a.brandId !== brandId) throw new AppError(404, 'That item was not found.');
}
export function brandOf(c: Core, a: Actor, id: string, scope: Scope = 'read'): Row {
  guard(a, scope, id);
  const b = c.db.get('SELECT * FROM brands WHERE id=? AND archived_at IS NULL', id);
  if (!b) throw missing('That brand');
  return b;
}
export const EVENTS = {
  published: 'A post was published',
  practice: 'A practice post finished',
  approval: 'A post waits for your approval',
  message: 'New comments or messages arrived',
  problem: 'Something needs your attention',
} as const;
export type EventName = keyof typeof EVENTS;
/** Puts a notification in the outbox. hooks.ts sends it. */
export function emit(c: Core, brandId: string | null, event: EventName, text: string, data: Record<string, unknown> = {}) {
  for (const h of c.db.all('SELECT id, events FROM hooks WHERE enabled=1 AND (? IS NULL OR brand_id=?)', brandId, brandId))
    if (json<string[]>(h.events).includes(event))
      c.db.insert('hook_sends', {
        id: newId(),
        hook_id: h.id,
        event,
        text: text.slice(0, 500),
        data: JSON.stringify(data),
        next_at: iso(c),
        created_at: iso(c),
      });
}
export function alert(c: Core, level: 'warning' | 'error', key: string, message: string, brandId: string | null = null) {
  if (!key.startsWith('hook:') && !c.db.get('SELECT 1 x FROM alerts WHERE key=? AND resolved_at IS NULL', key))
    emit(c, brandId, 'problem', message);
  c.db.run(
    'INSERT INTO alerts(id,brand_id,level,key,message,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(key) WHERE resolved_at IS NULL DO UPDATE SET message=excluded.message, level=excluded.level',
    newId(),
    brandId,
    level,
    key,
    message.slice(0, 500),
    iso(c),
  );
}
export const clearAlert = (c: Core, key: string) =>
  c.db.run('UPDATE alerts SET resolved_at=? WHERE key=? AND resolved_at IS NULL', iso(c), key);
export const setting = (c: Core, key: string, fallback: string) =>
  (c.db.get('SELECT value FROM settings WHERE key=?', key)?.value as string | undefined) ?? fallback;
export const setSetting = (c: Core, key: string, value: string) =>
  c.db.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, value);
/** Takes the time zone from the settings. Another program with the same data may have changed it. */
export const loadZone = (c: Core) => setZone(setting(c, 'timezone', ''));
export const json = <T>(s: unknown): T => JSON.parse(s as string) as T;
