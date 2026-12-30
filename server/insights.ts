import { accountRow } from './brands.ts';
import { type Actor, audit, bad, brandOf, type Core, iso, json, system } from './core.ts';
import { newId, type Row } from './db.ts';
import { entry } from './networks/catalog.ts';
import { type Metric, NetworkError } from './networks/types.ts';
import { targetRow } from './posts.ts';
import { confirmTarget, credentials, markReconnect } from './publisher.ts';
import { guarded } from './safe-url.ts';
import { utcToLocal } from './time.ts';

const save = (c: Core, brandId: string, accountId: string, targetId: string | null, ms: Metric[], source: string) => {
  for (const m of ms)
    if (Number.isFinite(m.value) && m.value >= 0)
      c.db.insert('metrics', {
        id: newId(),
        brand_id: brandId,
        account_id: accountId,
        target_id: targetId,
        name: m.name,
        value: m.value,
        measured_at: iso(c),
        source,
      });
};
/** Reads numbers from the networks. Simulated accounts never produce numbers. */
export async function collectMetrics(c: Core, brandId: string): Promise<{ accounts: number; posts: number; failed: string[] }> {
  let posts = 0,
    accounts = 0;
  const failed: string[] = [],
    since = new Date(c.now().getTime() - 30 * 864e5).toISOString();
  for (const acc of c.db.all("SELECT * FROM accounts WHERE brand_id=? AND mode='live' AND removed_at IS NULL", brandId)) {
    const ad = c.adapters[acc.network as keyof typeof c.adapters];
    if (!ad) continue;
    const label = entry(acc.network).label,
      src = `${label} API`;
    if (acc.status !== 'connected') {
      failed.push(`${label} (${acc.handle}): reconnect this account first.`);
      continue;
    }
    try {
      const cred = credentials(c, acc),
        f = guarded(c);
      if (ad.accountMetrics) {
        save(c, brandId, acc.id, null, await ad.accountMetrics(cred, f), src);
        accounts++;
      }
      for (const t of c.db.all(
        "SELECT * FROM post_targets WHERE account_id=? AND status='published' AND simulated=0 AND published_at>=? AND remote_id<>'owner_confirmed' AND error IS NULL ORDER BY published_at DESC LIMIT 100",
        acc.id,
        since,
      )) {
        if (!t.confirmed_at && (await confirmTarget(c, t.id)) === false) continue;
        if (!ad.postMetrics) continue;
        try {
          save(c, brandId, acc.id, t.id, await ad.postMetrics(cred, t.remote_id, f), src);
          posts++;
        } catch (e) {
          // One post that was deleted on the network must not stop the others.
          if (!(e instanceof NetworkError) || e.kind !== 'permanent') throw e;
          if ((await confirmTarget(c, t.id).catch(() => null)) !== false) failed.push(`${label}: ${e.message}`);
        }
      }
    } catch (e) {
      failed.push(`${label}: ${(e as Error).message}`);
      if (e instanceof NetworkError && e.kind === 'auth') markReconnect(c, acc, e.message);
    }
  }
  return { accounts, posts, failed: [...new Set(failed)] };
}
export function recordMetrics(c: Core, a: Actor, i: { targetId?: string; accountId?: string; values: Metric[] }) {
  const t = i.targetId ? targetRow(c, a, i.targetId) : null;
  if (t && (t.simulated || t.status !== 'published')) throw bad('Numbers can only be added to a post that was really published.');
  const acc = accountRow(c, a, t?.account_id ?? i.accountId ?? '');
  if (acc.mode !== 'live') throw bad('Simulated accounts do not have real numbers.');
  brandOf(c, a, acc.brand_id, 'owner');
  save(c, acc.brand_id, acc.id, t?.id ?? null, i.values, 'Typed in by you');
  audit(c, a, 'metrics.typed_in', i.targetId ? 'target:' + i.targetId : 'account:' + acc.id, acc.brand_id);
  return { saved: i.values.length };
}
const latest = (c: Core, brandId: string) =>
  c.db.all(
    'SELECT m.* FROM metrics m JOIN (SELECT target_id, name, MAX(rowid) r FROM metrics WHERE brand_id=? AND target_id IS NOT NULL GROUP BY target_id, name) l ON l.r=m.rowid',
    brandId,
  );
const ENG = ['likes', 'comments', 'shares', 'quotes'];
export function analytics(c: Core, a: Actor, brandId: string, days = 30) {
  brandOf(c, a, brandId);
  const since = new Date(c.now().getTime() - days * 864e5).toISOString(),
    by = new Map<string, Record<string, number>>(),
    meta = new Map<string, Row>();
  for (const m of latest(c, brandId)) {
    by.set(m.target_id, { ...by.get(m.target_id), [m.name]: m.value });
    meta.set(m.target_id, m);
  }
  const rows = c.db
    .all(
      "SELECT t.id, t.url, t.published_at, p.id post_id, p.title, p.body, p.format, p.campaign_id, c.name campaign, x.network, x.handle, (SELECT m.kind FROM post_media pm JOIN media m ON m.id=pm.media_id WHERE pm.post_id=p.id ORDER BY pos LIMIT 1) media FROM post_targets t JOIN posts p ON p.id=t.post_id JOIN accounts x ON x.id=t.account_id LEFT JOIN campaigns c ON c.id=p.campaign_id WHERE p.brand_id=? AND t.simulated=0 AND t.status='published' AND t.published_at>=? ORDER BY t.published_at DESC",
      brandId,
      since,
    )
    .map(r => {
      const v = by.get(r.id),
        parts = v ? ENG.filter(k => v[k] !== undefined) : [];
      return {
        targetId: r.id as string,
        postId: r.post_id as string,
        title: (r.title || r.body.slice(0, 70)) as string,
        network: r.network as string,
        handle: r.handle as string,
        url: r.url as string | null,
        format: (r.media ?? 'text') as string,
        campaign: r.campaign as string | null,
        publishedLocal: utcToLocal(r.published_at),
        metrics: v ?? null,
        engagement: parts.length ? parts.reduce((n, k) => n + v![k]!, 0) : null,
        measuredAt: (meta.get(r.id)?.measured_at ?? null) as string | null,
        source: (meta.get(r.id)?.source ?? null) as string | null,
      };
    });
  const measured = rows.filter(r => r.engagement !== null);
  const group = (key: (r: (typeof rows)[number]) => string) => {
    const g = new Map<string, number[]>();
    for (const r of measured) {
      const k = key(r);
      g.set(k, [...(g.get(k) ?? []), r.engagement!]);
    }
    return [...g]
      .map(([name, v]) => ({ name, posts: v.length, average: Math.round((v.reduce((x, y) => x + y, 0) / v.length) * 10) / 10 }))
      .sort((x, y) => y.average - x.average);
  };
  const accounts = c.db.all("SELECT * FROM accounts WHERE brand_id=? AND removed_at IS NULL AND mode='live'", brandId).map(x => {
    const s = c.db.all(
      "SELECT value, measured_at, source FROM metrics WHERE account_id=? AND target_id IS NULL AND name='followers' AND measured_at>=? ORDER BY measured_at",
      x.id,
      since,
    );
    return {
      accountId: x.id,
      network: x.network,
      handle: x.handle,
      followers: s.at(-1)?.value ?? null,
      change: s.length > 1 ? s.at(-1)!.value - s[0]!.value : null,
      history: s.map(m => ({ at: m.measured_at, value: m.value })),
      source: s.at(-1)?.source ?? null,
      measuredAt: s.at(-1)?.measured_at ?? null,
    };
  });
  const total = (k: string) => {
    const v = rows.filter(r => r.metrics?.[k] !== undefined);
    return v.length ? { value: v.reduce((n, r) => n + r.metrics![k]!, 0), posts: v.length } : null;
  };
  const gaps: string[] = [];
  if (!accounts.length) gaps.push('No real account is connected, so there are no real numbers yet.');
  const miss = rows.length - measured.length;
  if (miss) gaps.push(`${miss} of ${rows.length} published posts have no engagement numbers yet.`);
  if (rows.length && !total('views')) gaps.push('None of the connected networks reported views.');
  const sim = c.db.get(
    "SELECT COUNT(*) n FROM post_targets t JOIN posts p ON p.id=t.post_id WHERE p.brand_id=? AND t.simulated=1 AND t.status='published'",
    brandId,
  )!.n as number;
  if (sim) gaps.push(`${sim} simulated ${sim === 1 ? 'post is' : 'posts are'} left out because nothing was really published.`);
  return {
    days,
    totals: { published: rows.length, views: total('views'), likes: total('likes'), comments: total('comments'), shares: total('shares') },
    accounts,
    posts: rows,
    byNetwork: group(r => entry(r.network).label),
    byFormat: group(r => r.format),
    byCampaign: group(r => r.campaign ?? 'No campaign'),
    byHour: group(r => r.publishedLocal.slice(11, 13) + ':00'),
    gaps,
  };
}
/** Suggestions from measured results only. Needs at least 5 posts on both sides of a comparison. */
export function learn(c: Core, brandId: string): { added: string[]; note: string } {
  const r = analytics(c, system('analytics'), brandId, 90),
    added: string[] = [],
    MIN = 5;
  for (const [what, g] of [
    ['Posting at', r.byHour],
    ['Format', r.byFormat],
    ['Network', r.byNetwork],
  ] as const) {
    const ok = g.filter(x => x.posts >= MIN);
    if (ok.length < 2) continue;
    const best = ok[0]!,
      last = ok.at(-1)!;
    if (best.average < last.average * 1.2 || best.average === last.average) continue;
    const text = `${what} ${best.name}: ${best.average} reactions per post on average (${best.posts} posts), against ${last.average} for ${last.name} (${last.posts} posts), over 90 days. This is a pattern, not proof of a cause.`;
    if (!c.db.get('SELECT 1 x FROM learnings WHERE brand_id=? AND text=? AND active=1', brandId, text)) {
      c.db.run('UPDATE learnings SET active=0 WHERE brand_id=? AND text LIKE ?', brandId, what + ' %');
      c.db.insert('learnings', { id: newId(), brand_id: brandId, text, evidence: JSON.stringify(ok), created_at: iso(c) });
      added.push(text);
    }
  }
  return {
    added,
    note: added.length ? '' : `Not enough measured posts yet. At least ${MIN} posts are needed on each side of a comparison.`,
  };
}
export const learnings = (c: Core, a: Actor, brandId: string) => {
  brandOf(c, a, brandId);
  return c.db
    .all('SELECT * FROM learnings WHERE brand_id=? AND active=1 ORDER BY created_at DESC', brandId)
    .map(l => ({ id: l.id, text: l.text, evidence: json<unknown>(l.evidence), createdAt: l.created_at }));
};
/** Best hour from measured posts, or null when there is too little information. */
export function bestHour(c: Core, brandId: string): string | null {
  const g = analytics(c, system('analytics'), brandId, 90).byHour.filter(x => x.posts >= 5);
  return g.length >= 2 ? g[0]!.name : null;
}
