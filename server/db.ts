import { randomBytes } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

const MIGRATIONS: string[] = [
  `
CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE owner(id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL, pass_hash TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE sessions(id_hash TEXT PRIMARY KEY, created_at TEXT NOT NULL, expires_at TEXT NOT NULL);
CREATE TABLE brands(id TEXT PRIMARY KEY, name TEXT NOT NULL, about TEXT NOT NULL DEFAULT '', audience TEXT NOT NULL DEFAULT '',
  voice TEXT NOT NULL DEFAULT '', pillars TEXT NOT NULL DEFAULT '[]', banned_words TEXT NOT NULL DEFAULT '[]', hashtags TEXT NOT NULL DEFAULT '[]',
  colors TEXT NOT NULL DEFAULT '{}', logo_media_id TEXT, created_at TEXT NOT NULL, archived_at TEXT);
CREATE TABLE api_tokens(id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, scopes TEXT NOT NULL, brand_id TEXT REFERENCES brands(id),
  created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT);
CREATE TABLE accounts(id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id), network TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN('simulated','live')),
  handle TEXT NOT NULL, display_name TEXT NOT NULL, remote_account_id TEXT, credentials TEXT, status TEXT NOT NULL DEFAULT 'connected', paused INTEGER NOT NULL DEFAULT 0,
  daily_limit INTEGER NOT NULL, inbox_cursor TEXT, last_checked_at TEXT, last_error TEXT, created_at TEXT NOT NULL, removed_at TEXT);
CREATE TABLE media(id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id), name TEXT NOT NULL, file TEXT NOT NULL, thumb TEXT, mime TEXT NOT NULL, kind TEXT NOT NULL,
  bytes INTEGER NOT NULL, width INTEGER, height INTEGER, duration REAL, sha256 TEXT NOT NULL, dhash TEXT, category TEXT NOT NULL DEFAULT 'general', tags TEXT NOT NULL DEFAULT '[]',
  alt TEXT NOT NULL DEFAULT '', rights TEXT NOT NULL DEFAULT 'unknown', rights_owner TEXT NOT NULL DEFAULT '', rights_note TEXT NOT NULL DEFAULT '', source_url TEXT NOT NULL DEFAULT '',
  ai_generated INTEGER NOT NULL DEFAULT 0, parent_id TEXT, created_at TEXT NOT NULL, deleted_at TEXT);
CREATE UNIQUE INDEX media_sha ON media(brand_id, sha256) WHERE deleted_at IS NULL;
CREATE TABLE campaigns(id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id), name TEXT NOT NULL, goal TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE templates(id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id), name TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE posts(id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id), campaign_id TEXT REFERENCES campaigns(id), title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
  hashtags TEXT NOT NULL DEFAULT '[]', link TEXT NOT NULL DEFAULT '', format TEXT NOT NULL DEFAULT 'text', status TEXT NOT NULL DEFAULT 'draft', ai_label INTEGER NOT NULL DEFAULT 0, ai_assisted INTEGER NOT NULL DEFAULT 0,
  evergreen INTEGER NOT NULL DEFAULT 0, origin TEXT NOT NULL DEFAULT 'manual', source_post_id TEXT, sources TEXT NOT NULL DEFAULT '[]', created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  approved_by TEXT, approved_at TEXT, approved_hash TEXT, review_note TEXT NOT NULL DEFAULT '', planned_at TEXT, scheduled_at TEXT, published_at TEXT,
  recurrence TEXT, series_id TEXT, occurrence INTEGER NOT NULL DEFAULT 0, series_anchor TEXT);
CREATE UNIQUE INDEX series_once ON posts(series_id, occurrence) WHERE series_id IS NOT NULL;
CREATE INDEX posts_brand ON posts(brand_id, status);
CREATE TABLE post_media(post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE, media_id TEXT NOT NULL REFERENCES media(id), pos INTEGER NOT NULL, PRIMARY KEY(post_id, media_id));
CREATE TABLE post_targets(id TEXT PRIMARY KEY, post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE, account_id TEXT NOT NULL REFERENCES accounts(id), text_override TEXT,
  status TEXT NOT NULL DEFAULT 'draft', idem_key TEXT NOT NULL UNIQUE, attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT, lease_until TEXT, remote_id TEXT, url TEXT, simulated INTEGER NOT NULL DEFAULT 1,
  published_at TEXT, confirmed_at TEXT, error TEXT, UNIQUE(post_id, account_id));
CREATE INDEX targets_due ON post_targets(status, next_attempt_at);
CREATE TABLE publish_attempts(id TEXT PRIMARY KEY, target_id TEXT NOT NULL REFERENCES post_targets(id) ON DELETE CASCADE, started_at TEXT NOT NULL, finished_at TEXT, outcome TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '');
CREATE TABLE sources(id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id), kind TEXT NOT NULL, url TEXT NOT NULL, name TEXT NOT NULL, last_fetched_at TEXT, last_error TEXT, created_at TEXT NOT NULL, UNIQUE(brand_id, url));
CREATE TABLE source_items(id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE, guid TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, summary TEXT NOT NULL, published_at TEXT, fetched_at TEXT NOT NULL, UNIQUE(source_id, guid));
CREATE TABLE ideas(id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id), title TEXT NOT NULL, observation TEXT NOT NULL DEFAULT '', assumption TEXT NOT NULL DEFAULT '', angle TEXT NOT NULL DEFAULT '', evidence TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'new', created_by TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE metrics(id TEXT PRIMARY KEY, brand_id TEXT NOT NULL, account_id TEXT NOT NULL, target_id TEXT, name TEXT NOT NULL, value REAL NOT NULL, measured_at TEXT NOT NULL, source TEXT NOT NULL);
CREATE INDEX metrics_ix ON metrics(brand_id, target_id, name, measured_at);
CREATE TABLE learnings(id TEXT PRIMARY KEY, brand_id TEXT NOT NULL, text TEXT NOT NULL, evidence TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE inbox(id TEXT PRIMARY KEY, brand_id TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id), remote_id TEXT NOT NULL, kind TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL, url TEXT, context TEXT NOT NULL, received_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new', draft TEXT NOT NULL DEFAULT '', draft_by TEXT NOT NULL DEFAULT '', replied_at TEXT, reply_remote_id TEXT, error TEXT, UNIQUE(account_id, remote_id));
CREATE TABLE keyword_rules(id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id), keyword TEXT NOT NULL, reply TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE automations(id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id), name TEXT NOT NULL, kind TEXT NOT NULL, config TEXT NOT NULL DEFAULT '{}', schedule TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, next_run_at TEXT, last_run_at TEXT, last_status TEXT, last_message TEXT, created_at TEXT NOT NULL);
CREATE TABLE agent_runs(id TEXT PRIMARY KEY, brand_id TEXT NOT NULL, status TEXT NOT NULL, config TEXT NOT NULL, post_id TEXT, message TEXT NOT NULL DEFAULT '', started_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE agent_steps(id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE, seq INTEGER NOT NULL, agent TEXT NOT NULL, status TEXT NOT NULL, engine TEXT NOT NULL, input TEXT NOT NULL, output TEXT, error TEXT, started_at TEXT NOT NULL, finished_at TEXT);
CREATE TABLE ai_tasks(id TEXT PRIMARY KEY, brand_id TEXT NOT NULL, kind TEXT NOT NULL, ref_id TEXT NOT NULL, agent TEXT NOT NULL, instructions TEXT NOT NULL, input TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', claimed_by TEXT, lease_until TEXT, result TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, finished_at TEXT);
CREATE TABLE alerts(id TEXT PRIMARY KEY, brand_id TEXT, level TEXT NOT NULL, key TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL, resolved_at TEXT);
CREATE UNIQUE INDEX alert_open ON alerts(key) WHERE resolved_at IS NULL;
CREATE TABLE audit(id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, brand_id TEXT, entity TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '');
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'audit history cannot be changed'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'audit history cannot be changed'); END;
`,
  `
ALTER TABLE posts ADD COLUMN spawned INTEGER NOT NULL DEFAULT 0;
UPDATE posts SET spawned=1 WHERE series_id IS NOT NULL AND EXISTS(SELECT 1 FROM posts n WHERE n.series_id=posts.series_id AND n.occurrence>posts.occurrence);
`,
  `
ALTER TABLE accounts ADD COLUMN key_refreshed_at TEXT;
ALTER TABLE brands ADD COLUMN slots TEXT NOT NULL DEFAULT '[]';
CREATE TABLE link_pages(brand_id TEXT PRIMARY KEY REFERENCES brands(id), title TEXT NOT NULL, about TEXT NOT NULL, image_id TEXT, items TEXT NOT NULL, saved_at TEXT NOT NULL);
CREATE TABLE hooks(id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id), name TEXT NOT NULL, kind TEXT NOT NULL, host TEXT NOT NULL, target TEXT NOT NULL, events TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, last_status TEXT, last_at TEXT, last_error TEXT, created_at TEXT NOT NULL);
CREATE TABLE hook_sends(id TEXT PRIMARY KEY, hook_id TEXT NOT NULL REFERENCES hooks(id) ON DELETE CASCADE, event TEXT NOT NULL, text TEXT NOT NULL, data TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', attempts INTEGER NOT NULL DEFAULT 0, next_at TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX hook_due ON hook_sends(hook_id, status, next_at);
`,
  `
ALTER TABLE post_targets ADD COLUMN due_at TEXT;
UPDATE post_targets SET due_at=(SELECT scheduled_at FROM posts p WHERE p.id=post_id) WHERE status='scheduled';
`,
  `
ALTER TABLE accounts ADD COLUMN sign_in_until TEXT;
ALTER TABLE post_targets ADD COLUMN options TEXT;
ALTER TABLE post_targets ADD COLUMN upload TEXT;
ALTER TABLE post_targets ADD COLUMN upload_sent INTEGER;
ALTER TABLE post_targets ADD COLUMN upload_total INTEGER;
ALTER TABLE post_targets ADD COLUMN remote_state TEXT;
ALTER TABLE post_targets ADD COLUMN next_check_at TEXT;
`,
];

export type Row = Record<string, any>;
export class Db {
  raw: DatabaseSync;
  private depth = 0;
  constructor(file: string) {
    this.raw = new DatabaseSync(file);
    this.raw.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;');
    const v = (this.raw.prepare('PRAGMA user_version').get() as Row).user_version as number;
    if (v > MIGRATIONS.length) throw new Error('This database was made by a newer version of Social Media Management.');
    for (let i = v; i < MIGRATIONS.length; i++)
      this.tx(() => {
        this.raw.exec(MIGRATIONS[i]!);
        this.raw.exec(`PRAGMA user_version=${i + 1}`);
      });
  }
  all(sql: string, ...p: SQLInputValue[]): Row[] {
    return this.raw.prepare(sql).all(...p) as Row[];
  }
  get(sql: string, ...p: SQLInputValue[]): Row | undefined {
    return this.raw.prepare(sql).get(...p) as Row | undefined;
  }
  run(sql: string, ...p: SQLInputValue[]): number {
    return Number(this.raw.prepare(sql).run(...p).changes);
  }
  insert(table: string, row: Record<string, SQLInputValue>) {
    const k = Object.keys(row);
    this.run(`INSERT INTO ${table}(${k.join(',')}) VALUES(${k.map(() => '?').join(',')})`, ...Object.values(row));
  }
  update(table: string, id: string, row: Record<string, SQLInputValue>) {
    const k = Object.keys(row);
    if (k.length) this.run(`UPDATE ${table} SET ${k.map(x => x + '=?').join(',')} WHERE id=?`, ...Object.values(row), id);
  }
  /** Synchronous transaction. Nested calls join the outer one. */
  tx<T>(fn: () => T): T {
    if (this.depth) return fn();
    this.raw.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const r = fn();
      this.raw.exec('COMMIT');
      return r;
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    } finally {
      this.depth--;
    }
  }
  close() {
    this.raw.close();
  }
}
const ALPHA = '0123456789abcdefghijklmnopqrstuv';
export const newId = () => [...randomBytes(26)].map(b => ALPHA[b & 31]).join('');
