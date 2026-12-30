import { XMLParser } from 'fast-xml-parser';
import { type Actor, audit, bad, brandOf, type Core, guard, iso, json, missing } from './core.ts';
import { newId, type Row } from './db.ts';
import { assertPublicUrl, safeGet } from './safe-url.ts';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  processEntities: true,
  htmlEntities: true,
  isArray: n => ['item', 'entry', 'link', 'category'].includes(n),
});
const txt = (v: unknown): string =>
  v == null ? '' : typeof v === 'object' ? txt((v as Record<string, unknown>)['#text'] ?? '') : String(v);
// The text is cut first and the pattern cannot overlap itself, so a hostile feed cannot keep the app busy.
const plain = (s: string) =>
  s
    .slice(0, 20_000)
    .replace(/<[^<>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
export interface FeedItem {
  guid: string;
  title: string;
  url: string;
  summary: string;
  publishedAt: string | null;
}
export function parseFeed(xml: string): { name: string; items: FeedItem[] } {
  if (/<!ENTITY/i.test(xml)) throw bad('This feed contains unsafe content and was refused.');
  let d: Row;
  try {
    d = parser.parse(xml);
  } catch {
    throw bad('This address does not contain a readable feed.');
  }
  const ch = d.rss?.channel ?? d['rdf:RDF'] ?? d.feed;
  if (!ch) throw bad('This address is not an RSS or Atom feed. Look for a link called RSS on the website.');
  const items = (ch.item ?? d['rdf:RDF']?.item ?? ch.entry ?? []) as Row[];
  return {
    name: plain(txt(ch.title ?? ch.channel?.title)) || 'Feed',
    items: items
      .slice(0, 100)
      .map(i => {
        const links = (Array.isArray(i.link) ? i.link : [i.link]) as (string | Row)[];
        const alt = links.find(l => typeof l === 'object' && (!l['@rel'] || l['@rel'] === 'alternate')) as Row | undefined;
        const url = String(alt?.['@href'] ?? txt(links[0])).trim();
        const t = Date.parse(txt(i.pubDate ?? i.published ?? i['dc:date'] ?? i.updated));
        return {
          guid: txt(i.guid ?? i.id) || url,
          title: plain(txt(i.title)).slice(0, 300),
          url,
          summary: plain(txt(i.description ?? i.summary ?? i.content)).slice(0, 600),
          publishedAt: Number.isNaN(t) ? null : new Date(t).toISOString(),
        };
      })
      .filter(i => i.title && /^https?:\/\//.test(i.url)),
  };
}
/** Public hashtags that are popular on a Mastodon server (official public endpoint). */
function parseMastodonTrends(body: string, host: string, now: string): { name: string; items: FeedItem[] } {
  const v = JSON.parse(body);
  if (!Array.isArray(v)) throw bad('This server does not share its popular topics.');
  return {
    name: `Popular on ${host}`,
    items: v.slice(0, 20).map((t: Row) => {
      const uses = (t.history ?? []).slice(0, 2).reduce((n: number, h: Row) => n + Number(h.uses), 0);
      return {
        guid: `${t.name}:${now.slice(0, 10)}`,
        title: '#' + t.name,
        url: String(t.url),
        summary: `Used ${uses} times in the last two days on ${host}.`,
        publishedAt: now,
      };
    }),
  };
}
export const listSources = (c: Core, a: Actor, brandId: string) => {
  brandOf(c, a, brandId);
  return c.db
    .all(
      'SELECT s.*, (SELECT COUNT(*) FROM source_items i WHERE i.source_id=s.id) n FROM sources s WHERE brand_id=? ORDER BY created_at',
      brandId,
    )
    .map(s => ({
      id: s.id,
      kind: s.kind,
      url: s.url,
      name: s.name,
      items: s.n,
      lastFetchedAt: s.last_fetched_at,
      lastError: s.last_error,
    }));
};
async function load(c: Core, kind: string, url: string) {
  if (kind === 'mastodon_trends') {
    const u = new URL('/api/v1/trends/tags?limit=20', url);
    return parseMastodonTrends((await safeGet(c, u.href)).body, u.hostname, iso(c));
  }
  return parseFeed((await safeGet(c, url)).body);
}
const store = (c: Core, sourceId: string, items: FeedItem[]) =>
  items.reduce(
    (n, i) =>
      n +
      c.db.run(
        'INSERT OR IGNORE INTO source_items(id,source_id,guid,title,url,summary,published_at,fetched_at) VALUES(?,?,?,?,?,?,?,?)',
        newId(),
        sourceId,
        i.guid,
        i.title,
        i.url,
        i.summary,
        i.publishedAt,
        iso(c),
      ),
    0,
  );
export async function addSource(c: Core, a: Actor, brandId: string, kind: 'feed' | 'mastodon_trends', url: string) {
  brandOf(c, a, brandId, 'draft');
  const u = (await assertPublicUrl(c, url)).href;
  if (c.db.get('SELECT 1 x FROM sources WHERE brand_id=? AND url=?', brandId, u)) throw bad('You already follow this source.');
  const f = await load(c, kind, u),
    id = newId();
  c.db.tx(() => {
    c.db.insert('sources', {
      id,
      brand_id: brandId,
      kind,
      url: u,
      name: f.name.slice(0, 120),
      created_at: iso(c),
      last_fetched_at: iso(c),
    });
    store(c, id, f.items);
    audit(c, a, 'source.added', 'source:' + id, brandId, u);
  });
  return listSources(c, a, brandId).find(s => s.id === id)!;
}
export function removeSource(c: Core, a: Actor, id: string) {
  const s = c.db.get('SELECT * FROM sources WHERE id=?', id);
  if (!s) throw missing('That source');
  guard(a, 'draft', s.brand_id);
  c.db.run('DELETE FROM sources WHERE id=?', id);
  audit(c, a, 'source.removed', 'source:' + id, s.brand_id, s.url);
  return { removed: true };
}
export async function refreshSources(c: Core, a: Actor, brandId: string) {
  brandOf(c, a, brandId, 'draft');
  let added = 0;
  const failed: string[] = [];
  for (const s of c.db.all('SELECT * FROM sources WHERE brand_id=?', brandId))
    try {
      const f = await load(c, s.kind, s.url);
      added += store(c, s.id, f.items);
      c.db.update('sources', s.id, { last_fetched_at: iso(c), last_error: null });
    } catch (e) {
      const m = (e as Error).message;
      failed.push(`${s.name}: ${m}`);
      c.db.update('sources', s.id, { last_error: m });
    }
  return { added, failed };
}
export const listItems = (c: Core, a: Actor, brandId: string, limit = 60) => {
  brandOf(c, a, brandId);
  return c.db
    .all(
      'SELECT i.*, s.name source FROM source_items i JOIN sources s ON s.id=i.source_id WHERE s.brand_id=? ORDER BY COALESCE(i.published_at,i.fetched_at) DESC LIMIT ?',
      brandId,
      limit,
    )
    .map(i => ({
      id: i.id,
      title: i.title,
      url: i.url,
      summary: i.summary,
      source: i.source,
      publishedAt: i.published_at,
      fetchedAt: i.fetched_at,
    }));
};

const STOP = new Set(
  'a an and are as at be been but by can de den der des die do een el en for from has have het how in into is it its la le les met more new niet not of on op or our out over que that the their this to uit un up van via voor was we what when will with worden wordt you your zijn after all also about than they who why his her'.split(
    ' ',
  ),
);
export const words = (s: string) =>
  (s.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'-]{2,}/gu) ?? []).filter(w => !STOP.has(w) && !/^\d+$/.test(w));
export interface Opportunity {
  topic: string;
  score: number;
  observation: string;
  assumption: string;
  matches: string[];
  sources: { title: string; url: string; source: string; publishedAt: string | null }[];
}
/** Counts what several sources are writing about. A transparent count, not a prediction. */
export function opportunities(c: Core, a: Actor, brandId: string, days = 7): Opportunity[] {
  const b = brandOf(c, a, brandId),
    since = new Date(c.now().getTime() - days * 864e5).toISOString(),
    interests = new Set(words([...json<string[]>(b.pillars), ...json<string[]>(b.hashtags)].join(' ')));
  const items = c.db.all(
      'SELECT i.*, s.name source FROM source_items i JOIN sources s ON s.id=i.source_id WHERE s.brand_id=? AND COALESCE(i.published_at,i.fetched_at)>=? ORDER BY i.fetched_at DESC LIMIT 1000',
      brandId,
      since,
    ),
    groups = new Map<string, Row[]>(),
    // Counted once for each article: feeds are written by strangers and can be made to take very long.
    touches = new Map(items.map(i => [i, new Set(words(i.title + ' ' + i.summary).filter(w => interests.has(w)))]));
  for (const i of items)
    for (const w of new Set(words(i.title))) {
      const g = groups.get(w) ?? [];
      g.push(i);
      groups.set(w, g);
    }
  const out: Opportunity[] = [];
  for (const [w, g] of groups) {
    const srcs = new Set(g.map(i => i.source)).size,
      matches = [...interests].filter(x => g.some(i => touches.get(i)!.has(x)));
    if (g.length < 2 && !matches.length) continue;
    out.push({
      topic: w,
      score: g.length + 2 * (srcs - 1) + 3 * matches.length,
      observation: `${g.length} ${g.length === 1 ? 'item' : 'items'} from ${srcs} ${srcs === 1 ? 'source' : 'sources'} mentioned "${w}" in the last ${days} days.`,
      assumption: matches.length
        ? `It may interest your audience because it touches your topic "${matches.join(', ')}". This has not been measured.`
        : 'Whether your audience cares about this is unknown.',
      matches,
      sources: g.slice(0, 5).map(i => ({ title: i.title, url: i.url, source: i.source, publishedAt: i.published_at })),
    });
  }
  out.sort((x, y) => y.score - x.score || x.topic.localeCompare(y.topic));
  const seen = new Set<string>(),
    uniq: Opportunity[] = [];
  for (const o of out) {
    const k = o.sources
      .map(s => s.url)
      .sort()
      .join('|');
    if (!seen.has(k)) {
      seen.add(k);
      uniq.push(o);
    }
    if (uniq.length === 15) break;
  }
  return uniq;
}
const ideaView = (i: Row) => ({
  id: i.id,
  title: i.title,
  observation: i.observation,
  assumption: i.assumption,
  angle: i.angle,
  evidence: json<{ title: string; url: string }[]>(i.evidence),
  status: i.status,
  createdBy: i.created_by,
  createdAt: i.created_at,
});
export const listIdeas = (c: Core, a: Actor, brandId: string) => {
  brandOf(c, a, brandId);
  return c.db.all("SELECT * FROM ideas WHERE brand_id=? AND status<>'archived' ORDER BY created_at DESC LIMIT 200", brandId).map(ideaView);
};
export function addIdea(
  c: Core,
  a: Actor,
  brandId: string,
  i: { title: string; angle?: string; observation?: string; assumption?: string; evidence?: { title: string; url: string }[] },
) {
  brandOf(c, a, brandId, 'draft');
  const id = newId();
  c.db.insert('ideas', {
    id,
    brand_id: brandId,
    title: i.title,
    angle: i.angle ?? '',
    observation: i.observation ?? '',
    assumption: i.assumption ?? '',
    evidence: JSON.stringify(i.evidence ?? []),
    created_by: `${a.kind}:${a.name}`,
    created_at: iso(c),
  });
  audit(c, a, 'idea.added', 'idea:' + id, brandId, i.title);
  return ideaView(c.db.get('SELECT * FROM ideas WHERE id=?', id)!);
}
export function setIdea(c: Core, a: Actor, id: string, status: string) {
  const i = c.db.get('SELECT * FROM ideas WHERE id=?', id);
  if (!i) throw missing('That idea');
  guard(a, 'draft', i.brand_id);
  c.db.update('ideas', id, { status });
  audit(c, a, 'idea.' + status, 'idea:' + id, i.brand_id, i.title);
  return ideaView({ ...i, status });
}
/** Share of five-word sequences that also appear in the sources. High values mean copying. */
export function overlap(text: string, sources: string[]): number {
  const g = (s: string) => {
    const w = s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    return new Set(w.slice(4).map((_, i) => w.slice(i, i + 5).join(' ')));
  };
  const mine = g(text),
    theirs = new Set(sources.flatMap(s => [...g(s)]));
  return mine.size ? [...mine].filter(x => theirs.has(x)).length / mine.size : 0;
}
