// Regular posting times, and planning many posts at once from a spreadsheet.
import { type Actor, audit, bad, brandOf, type Core, json } from './core.ts';
import { entry } from './networks/catalog.ts';
import { createPost, type PostInput, submitPost } from './posts.ts';
import { localToUtc, TZ, utcToLocal } from './time.ts';

export interface Slot {
  day: number;
  time: string;
}
/** First regular posting time that has no post yet. Null when no times are set. */
export const nextSlot = (c: Core, a: Actor, brandId: string): string | null => freeSlots(c, a, brandId, 1)[0] ?? null;
/** The next n free posting times. "also" holds UTC times that are about to be used. */
function freeSlots(c: Core, a: Actor, brandId: string, n: number, also: string[] = []): string[] {
  const out: string[] = [];
  if (n < 1) return out;
  const slots = json<Slot[]>(brandOf(c, a, brandId).slots).sort((x, y) => x.time.localeCompare(y.time));
  if (!slots.length) return out;
  const soon = c.now().getTime() + 10 * 60e3,
    taken = new Set(
      c.db
        .all(
          'SELECT COALESCE(scheduled_at,planned_at) t FROM posts WHERE brand_id=? AND COALESCE(scheduled_at,planned_at)>=?',
          brandId,
          c.now().toISOString(),
        )
        .map(x => x.t as string)
        .concat(also),
    ),
    today = Temporal.Instant.fromEpochMilliseconds(c.now().getTime()).toZonedDateTimeISO(TZ).toPlainDate();
  for (let i = 0; i < 3650; i++) {
    const d = today.add({ days: i });
    for (const s of slots)
      if (s.day === d.dayOfWeek) {
        const at = localToUtc(`${d}T${s.time}`);
        if (Date.parse(at) >= soon && !taken.has(at)) {
          taken.add(at);
          if (out.push(utcToLocal(at)) === n) return out;
        }
      }
  }
  return out;
}

/** Reads CSV with quotes. Excel writes commas, semicolons or tabs, depending on the language of Windows. */
export function parseCsv(raw: string): string[][] {
  const s = raw.replace(/^\ufeff/, '').replace(/^sep=.\r?\n/i, ''),
    first = s.split(/\r?\n/, 1)[0] ?? '',
    count = (d: string) => first.split(d).length,
    sep = [';', '\t', ','].sort((x, y) => count(y) - count(x))[0]!;
  const rows: string[][] = [];
  let line: string[] = [],
    cell = '',
    quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (s[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && !cell) quoted = true;
    else if (ch === sep) {
      line.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      line.push(cell);
      rows.push(line);
      line = [];
      cell = '';
    } else cell += ch;
  }
  if (quoted) throw bad('A text in the file starts with a quotation mark that is never closed.');
  if (cell || line.length) {
    line.push(cell);
    rows.push(line);
  }
  return rows.filter(r => r.some(x => x.trim()));
}
const NAMES: Record<string, string> = {
  date: 'date',
  datum: 'date',
  time: 'time',
  tijd: 'time',
  title: 'title',
  titel: 'title',
  text: 'text',
  tekst: 'text',
  body: 'text',
  caption: 'text',
  hashtags: 'hashtags',
  tags: 'hashtags',
  link: 'link',
  url: 'link',
  accounts: 'accounts',
  account: 'accounts',
  networks: 'accounts',
  network: 'accounts',
};
/** 03/04/2027 is 4 March for some people and 3 April for others. Guessing would publish on the wrong day. */
const unclear = (d: string) => {
  const m = /^(\d{1,2})\/(\d{1,2})\/\d{4}$/.exec(d);
  return !!m && +m[1]! <= 12 && +m[2]! <= 12 && +m[1]! !== +m[2]!;
};
/** 2027-01-25, 25-01-2027, 25.1.2027, 25/1/2027 or 1/25/2027. With - and . the day comes before the month. */
function readDate(d: string, t: string): string | null {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(d),
    eu = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(d),
    hm = /^(\d{1,2})[:.](\d{2})(?::\d{2})?$/.exec(t);
  if (!(iso || eu) || !hm || unclear(d)) return null;
  if (eu && d.includes('/') && +eu[2]! > 12) [eu[1], eu[2]] = [eu[2]!, eu[1]!];
  const [y, m, day] = iso ? [iso[1]!, iso[2]!, iso[3]!] : [eu![3]!, eu![2]!, eu![1]!],
    p = (x: string) => x.padStart(2, '0'),
    s = `${y}-${p(m)}-${p(day)}T${p(hm[1]!)}:${hm[2]}`;
  try {
    return Temporal.PlainDateTime.from(s, { overflow: 'reject' }).toString({ smallestUnit: 'minute' });
  } catch {
    return null;
  }
}
export interface ImportRow {
  row: number;
  title: string;
  text: string;
  plannedAt: string | null;
  accounts: string[];
  problems: string[];
}
/** Without "save" it only shows what would happen. Saving is all or nothing. Every post still needs approval. */
export function importPosts(
  c: Core,
  a: Actor,
  i: { brandId: string; csv: string; accountIds: string[]; fillTimes: boolean; submit: boolean; save: boolean },
): { rows: ImportRow[]; created: number; waiting: number } {
  brandOf(c, a, i.brandId, 'draft');
  const [head, ...body] = parseCsv(i.csv);
  if (!head) throw bad('The file is empty.');
  const cols = head.map(h => NAMES[h.trim().toLowerCase()]);
  if (!cols.includes('text')) throw bad('The first line must hold the column names, and one of them must be "text".');
  if (head.length > 30) throw bad('The file has more than 30 columns.');
  if (!body.length) throw bad('There are no posts under the column names.');
  if (body.length > 300) throw bad('Import at most 300 posts at a time.');
  const accounts = c.db.all('SELECT * FROM accounts WHERE brand_id=? AND removed_at IS NULL', i.brandId),
    label = (x: (typeof accounts)[number]) => `${entry(x.network).label} ${x.handle}`,
    defaults = i.accountIds.filter(id => accounts.some(x => x.id === id)),
    now = c.now().getTime(),
    posts: PostInput[] = [];
  const rows = body.map((line, n): ImportRow => {
    const v: Record<string, string> = {};
    cols.forEach((k, x) => {
      if (k) v[k] = (line[x] ?? '').trim();
    });
    const problems: string[] = [],
      text = v.text ?? '',
      title = v.title ?? '',
      link = v.link ?? '';
    let targets = defaults,
      plannedAt: string | null = null;
    if (line.length > head.length && line.slice(head.length).some(x => x.trim()))
      problems.push('This line has more columns than the first line. Put quotation marks around texts that contain the separator.');
    if (!text) problems.push('The text is empty.');
    if (text.length > 100000) problems.push('The text is longer than 100,000 characters.');
    if (title.length > 200) problems.push('The title is longer than 200 characters.');
    if (link && (!/^https?:\/\/\S+$/.test(link) || link.length > 2000)) problems.push('The link must start with https://');
    if (v.date || v.time) {
      plannedAt = readDate(v.date ?? '', v.time ?? '');
      if (unclear(v.date ?? '')) {
        const [x, y, z] = v.date!.split('/').map(n => n.padStart(2, '0'));
        problems.push(`This date can mean two days. Write ${z}-${y}-${x} or ${z}-${x}-${y}.`);
      } else if (!plannedAt) problems.push('Write the date as 2027-01-05 or 05-01-2027 and the time as 09:00.');
      else if (Date.parse(localToUtc(plannedAt)) < now) problems.push('This date has already passed.');
    }
    if (v.accounts) {
      const set = new Set<string>();
      for (const w of v.accounts
        .split(/[|,;]/)
        .map(x => x.trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 50)) {
        const hit = accounts.filter(x =>
          [x.network, entry(x.network).label.toLowerCase(), x.handle.toLowerCase(), label(x).toLowerCase()].includes(w),
        );
        if (!hit.length) problems.push(`No account is called "${w.slice(0, 60)}".`);
        hit.forEach(x => set.add(x.id));
      }
      targets = [...set];
    }
    posts.push({
      title,
      body: text,
      link,
      hashtags: (v.hashtags ?? '')
        .split(/[\s,;]+/)
        .filter(Boolean)
        .slice(0, 30),
      targets: targets.map(accountId => ({ accountId })),
      plannedAt,
      origin: 'import',
      ...(a.kind === 'token' ? { aiAssisted: true, aiLabel: true } : {}),
    });
    return {
      row: n + 2,
      title,
      text: text.slice(0, 200),
      plannedAt,
      accounts: accounts.filter(x => targets.includes(x.id)).map(label),
      problems,
    };
  });
  // Lines with their own date come first; the others get what is still free. The preview shows the same times.
  if (i.fillTimes) {
    const open = posts.flatMap((p, n) => (p.plannedAt || rows[n]!.problems.length ? [] : [n])),
      free = freeSlots(
        c,
        a,
        i.brandId,
        open.length,
        posts.flatMap(p => (p.plannedAt ? [localToUtc(p.plannedAt)] : [])),
      );
    open.forEach((n, k) => {
      if (free[k]) rows[n]!.plannedAt = posts[n]!.plannedAt = free[k];
      else rows[n]!.problems.push('There is no free posting time for this line. Add more posting times on the Calendar page.');
    });
  }
  if (!i.save) return { rows, created: 0, waiting: 0 };
  if (rows.some(r => r.problems.length)) throw bad('Fix the marked lines first. Nothing was imported.');
  const ids = c.db.tx(() => {
    const made = posts.map(p => createPost(c, a, i.brandId, p).id);
    audit(c, a, 'posts.imported', 'brand:' + i.brandId, i.brandId, `${made.length} posts`);
    return made;
  });
  let waiting = 0;
  if (i.submit)
    for (const id of ids)
      try {
        submitPost(c, a, id);
        waiting++;
      } catch {
        /* stays a draft; the check on the post says why */
      }
  return { rows, created: ids.length, waiting };
}
