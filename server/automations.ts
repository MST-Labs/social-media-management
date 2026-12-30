import { z } from 'zod';
import { startRun } from './agents/team.ts';
import { type Actor, AppError, alert, audit, brandOf, type Core, clearAlert, guard, iso, json, missing, system } from './core.ts';
import { newId, type Row } from './db.ts';
import { syncInbox } from './inbox.ts';
import { collectMetrics, learn } from './insights.ts';
import { duplicatePost, submitPost } from './posts.ts';
import { refreshSources } from './research.ts';
import { nextRun, type Schedule } from './time.ts';

export const KINDS = {
  research: 'Read all sources and look for new topics',
  content_run: 'Let the AI team prepare a post for your approval',
  feed_drafts: 'Prepare posts from new articles in your feeds',
  evergreen: 'Offer an older evergreen post for approval again',
  metrics: 'Read real results from the networks and look for lessons',
  inbox: 'Fetch new comments and messages',
} as const;
export const scheduleSchema = z.object({
  type: z.enum(['every', 'daily']),
  minutes: z.number().int().min(5).max(10080).optional(),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional(),
  days: z.array(z.number().int().min(1).max(7)).optional(),
});
const view = (x: Row) => ({
  id: x.id,
  name: x.name,
  kind: x.kind as keyof typeof KINDS,
  description: KINDS[x.kind as keyof typeof KINDS],
  schedule: json<Schedule>(x.schedule),
  enabled: !!x.enabled,
  nextRunAt: x.next_run_at,
  lastRunAt: x.last_run_at,
  lastStatus: x.last_status,
  lastMessage: x.last_message,
});
const row = (c: Core, a: Actor, id: string) => {
  const x = c.db.get('SELECT * FROM automations WHERE id=?', id);
  if (!x) throw missing('That automation');
  guard(a, 'read', x.brand_id);
  return x;
};
export const listAutomations = (c: Core, a: Actor, brandId: string) => {
  brandOf(c, a, brandId);
  return c.db.all('SELECT * FROM automations WHERE brand_id=? ORDER BY created_at', brandId).map(view);
};
export function addAutomation(c: Core, a: Actor, brandId: string, kind: keyof typeof KINDS, name: string, schedule: Schedule) {
  brandOf(c, a, brandId, 'owner');
  const id = newId();
  c.db.insert('automations', {
    id,
    brand_id: brandId,
    name: name || KINDS[kind],
    kind,
    schedule: JSON.stringify(schedule),
    next_run_at: nextRun(schedule, c.now()),
    created_at: iso(c),
  });
  audit(c, a, 'automation.added', 'automation:' + id, brandId, kind);
  return view(row(c, a, id));
}
export function setAutomation(c: Core, a: Actor, id: string, enabled: boolean) {
  const x = row(c, a, id);
  guard(a, 'owner');
  c.db.update('automations', id, { enabled: +enabled, next_run_at: enabled ? nextRun(json(x.schedule), c.now()) : null });
  audit(c, a, enabled ? 'automation.resumed' : 'automation.paused', 'automation:' + id, x.brand_id);
  return view(row(c, a, id));
}
export function removeAutomation(c: Core, a: Actor, id: string) {
  const x = row(c, a, id);
  guard(a, 'owner');
  c.db.run('DELETE FROM automations WHERE id=?', id);
  clearAlert(c, 'automation:' + id);
  audit(c, a, 'automation.removed', 'automation:' + id, x.brand_id, x.name);
  return { removed: true };
}

async function work(c: Core, x: Row): Promise<string> {
  const me = system('automation'),
    b = x.brand_id as string,
    warn = (f: string[]) => {
      if (f.length) throw new Error(f.join(' '));
    };
  switch (x.kind as keyof typeof KINDS) {
    case 'research': {
      const r = await refreshSources(c, me, b);
      warn(r.failed);
      return `${r.added} new items.`;
    }
    case 'content_run': {
      const r = await startRun(c, me, b, {});
      if (r.status === 'failed') throw new Error(r.message);
      return 'The AI team started. ' + r.message;
    }
    case 'feed_drafts': {
      const r = await refreshSources(c, me, b);
      const items = c.db.all(
        "SELECT i.*, s.name source FROM source_items i JOIN sources s ON s.id=i.source_id WHERE s.brand_id=? AND s.kind='feed' AND i.fetched_at>? ORDER BY COALESCE(i.published_at,i.fetched_at) DESC LIMIT 2",
        b,
        x.last_run_at ?? x.created_at,
      );
      let lost = 0,
        why = '';
      for (const i of items) {
        const s = await startRun(c, me, b, {
          topic: i.title.slice(0, 200),
          evidence: [{ title: i.title, url: i.url, source: i.source, publishedAt: i.published_at }],
        });
        if (s.status === 'failed') {
          lost++;
          why = s.message;
        }
      }
      if (lost) r.failed.push(`${lost} of ${items.length} posts could not be started: ${why}`);
      warn(r.failed);
      return `${items.length} posts started from new articles.`;
    }
    case 'evergreen': {
      const p = c.db.get(
        "SELECT p.id FROM posts p WHERE p.brand_id=? AND p.evergreen=1 AND p.status='published' AND p.published_at<? AND NOT EXISTS(SELECT 1 FROM posts q WHERE q.source_post_id=p.id AND q.origin='evergreen' AND q.created_at>=?) ORDER BY p.published_at LIMIT 1",
        b,
        new Date(c.now().getTime() - 30 * 864e5).toISOString(),
        new Date(c.now().getTime() - 60 * 864e5).toISOString(),
      );
      if (!p) return 'No evergreen post is older than 30 days.';
      submitPost(c, me, duplicatePost(c, me, p.id, 'evergreen').id);
      return 'One evergreen post is waiting for your approval.';
    }
    case 'metrics': {
      const r = await collectMetrics(c, b),
        l = learn(c, b);
      warn(r.failed);
      return `Read ${r.posts} posts on ${r.accounts} real accounts. ${l.added.length ? l.added.length + ' new lessons.' : l.note}`;
    }
    case 'inbox': {
      const r = await syncInbox(c, b);
      warn(r.failed);
      return `${r.added} new messages.`;
    }
  }
}
export async function runAutomation(c: Core, a: Actor, id: string) {
  const x = row(c, a, id);
  guard(a, 'draft', x.brand_id);
  if (running.has(id)) throw new AppError(409, 'This automation is already running. Wait a moment.');
  {
    running.add(id);
    let ok = true,
      m: string;
    // The next time is saved first, so a crash cannot cause a run-away loop.
    c.db.update('automations', id, { next_run_at: x.enabled ? nextRun(json(x.schedule), c.now()) : null });
    try {
      m = await work(c, x);
      clearAlert(c, 'automation:' + id);
    } catch (e) {
      ok = false;
      m = (e as Error).message;
      alert(c, 'warning', 'automation:' + id, `"${x.name}" had a problem: ${m}`, x.brand_id);
    } finally {
      running.delete(id);
    }
    c.db.update('automations', id, { last_run_at: iso(c), last_status: ok ? 'ok' : 'failed', last_message: m });
    audit(c, a, 'automation.ran', 'automation:' + id, x.brand_id, m);
  }
  return view(row(c, a, id));
}
const running = new Set<string>();
export async function automationTick(c: Core) {
  for (const x of c.db.all('SELECT id FROM automations WHERE enabled=1 AND next_run_at<=?', iso(c)))
    if (!running.has(x.id)) await runAutomation(c, system('automation'), x.id);
}
