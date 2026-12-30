import { compose } from './compose.ts';
import { type Actor, AppError, audit, bad, brandOf, type Core, emit, guard, iso, json, missing, setting, system } from './core.ts';
import { newId, type Row } from './db.ts';
import { entry, fileProblem, textLength } from './networks/catalog.ts';
import { type RemoteState, type YouTubeOptions, YT_DEFAULTS, youtubeProblems } from './networks/youtube-options.ts';
import { localToUtc, occurrence, type Recurrence, TZ, utcToLocal } from './time.ts';
import { sha256 } from './vault.ts';
import { zoneLabel } from './zone.ts';

export const RIGHTS_OK = ['owned', 'licensed', 'permission', 'public_domain'];
export interface Issue {
  level: 'error' | 'warning';
  code: string;
  message: string;
  accountId?: string;
}
export interface PostInput {
  title?: string;
  body?: string;
  hashtags?: string[];
  link?: string;
  format?: string;
  aiLabel?: boolean;
  aiAssisted?: boolean;
  evergreen?: boolean;
  campaignId?: string | null;
  mediaIds?: string[];
  targets?: { accountId: string; text?: string | null; youtube?: YouTubeOptions | null }[];
  recurrence?: Recurrence | null;
  plannedAt?: string | null;
  origin?: string;
  sourcePostId?: string;
  sources?: { title: string; url: string }[];
}

const rawPost = (c: Core, a: Actor, id: string): Row => {
  const p = c.db.get('SELECT * FROM posts WHERE id=?', id);
  if (!p) throw missing('That post');
  guard(a, 'read', p.brand_id);
  return p;
};
const mediaOf = (c: Core, id: string) =>
  c.db.all('SELECT m.* FROM post_media pm JOIN media m ON m.id=pm.media_id WHERE pm.post_id=? ORDER BY pm.pos', id);
const targetsOf = (c: Core, id: string) =>
  c.db.all(
    'SELECT t.*, a.network, a.handle, a.display_name, a.mode, a.status account_status, a.sign_in_until, a.paused, a.removed_at FROM post_targets t JOIN accounts a ON a.id=t.account_id WHERE t.post_id=? ORDER BY a.network, a.handle',
    id,
  );

export const composeText = (p: Row, override?: string | null) =>
  compose({ body: p.body, hashtags: json<string[]>(p.hashtags), link: p.link ?? '', aiLabel: !!p.ai_label }, override);
/** Everything the owner sees when approving. A change in any of it cancels the approval. */
export function contentHash(c: Core, id: string): string {
  const p = c.db.get('SELECT * FROM posts WHERE id=?', id)!;
  return sha256(
    JSON.stringify([
      p.brand_id,
      p.title,
      p.body,
      p.hashtags,
      p.link,
      p.ai_label,
      p.recurrence,
      mediaOf(c, id).map(m => [m.sha256, m.alt, m.rights, m.ai_generated]),
      /* by account, because a handle can change */ targetsOf(c, id)
        .sort((x, y) => (x.account_id < y.account_id ? -1 : 1))
        .map(t => [t.account_id, t.text_override, t.mode, ...(t.options ? [t.options] : [])]),
    ]),
  );
}
/** Always the same order of fields, so equal choices give an equal content hash. */
const optionsJson = (o: YouTubeOptions) =>
  JSON.stringify({
    privacy: o.privacy,
    categoryId: o.categoryId,
    tags: o.tags,
    madeForKids: o.madeForKids,
    syntheticMedia: o.syntheticMedia,
    paidPromotion: o.paidPromotion,
    notifySubscribers: o.notifySubscribers,
  });
const optionsOf = (t: Row): YouTubeOptions | null => (t.options ? json<YouTubeOptions>(t.options) : null);
export function view(c: Core, p: Row) {
  return {
    id: p.id,
    brandId: p.brand_id,
    campaignId: p.campaign_id,
    title: p.title,
    body: p.body,
    hashtags: json<string[]>(p.hashtags),
    link: p.link,
    format: p.format,
    status: p.status,
    aiLabel: !!p.ai_label,
    aiAssisted: !!p.ai_assisted,
    evergreen: !!p.evergreen,
    origin: p.origin,
    sources: json<unknown[]>(p.sources),
    sourcePostId: p.source_post_id,
    createdBy: p.created_by,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    approvedBy: p.approved_by,
    approvedAt: p.approved_at,
    reviewNote: p.review_note,
    plannedLocal: p.planned_at && utcToLocal(p.planned_at),
    scheduledAt: p.scheduled_at,
    scheduledLocal: p.scheduled_at && utcToLocal(p.scheduled_at),
    publishedAt: p.published_at,
    recurrence: p.recurrence ? json<Recurrence>(p.recurrence) : null,
    seriesId: p.series_id,
    contentHash: contentHash(c, p.id),
    media: mediaOf(c, p.id).map(m => ({
      id: m.id,
      name: m.name,
      kind: m.kind,
      alt: m.alt,
      width: m.width,
      height: m.height,
      rights: m.rights,
      deleted: !!m.deleted_at,
    })),
    targets: targetsOf(c, p.id).map(t => ({
      id: t.id,
      accountId: t.account_id,
      network: t.network,
      handle: t.handle,
      mode: t.mode,
      text: t.text_override,
      finalText: composeText(p, t.text_override),
      status: t.status,
      simulated: !!t.simulated,
      paused: !!t.paused,
      removed: !!t.removed_at,
      attempts: t.attempts,
      nextAttemptLocal: t.next_attempt_at && utcToLocal(t.next_attempt_at),
      url: t.url,
      remoteId: t.remote_id,
      publishedAt: t.published_at,
      confirmedAt: t.confirmed_at,
      error: t.error,
      youtube: optionsOf(t),
      signInUntil: t.mode === 'live' && t.sign_in_until ? utcToLocal(t.sign_in_until) : null,
      remote: t.remote_state ? json<RemoteState>(t.remote_state) : null,
      upload: t.upload_total ? { sent: t.upload_sent as number, total: t.upload_total as number } : null,
    })),
  };
}
export type PostView = ReturnType<typeof view>;
export const getPost = (c: Core, a: Actor, id: string) => view(c, rawPost(c, a, id));
export function listPosts(
  c: Core,
  a: Actor,
  q: { brandId: string; status?: string; from?: string; to?: string; search?: string; limit?: number },
): PostView[] {
  brandOf(c, a, q.brandId);
  const w = ['brand_id=?'],
    v: (string | number)[] = [q.brandId];
  if (q.status) {
    const s = q.status.split(',');
    w.push(`status IN(${s.map(() => '?').join(',')})`);
    v.push(...s);
  }
  const at = 'COALESCE(scheduled_at,planned_at)';
  if (q.from) {
    w.push(`${at}>=?`);
    v.push(localToUtc(q.from));
  }
  if (q.to) {
    w.push(`${at}<?`);
    v.push(localToUtc(q.to));
  }
  if (q.search) {
    w.push("(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')");
    const s = '%' + q.search.replace(/[\\%_]/g, '\\$&') + '%';
    v.push(s, s);
  }
  return c.db
    .all(
      `SELECT * FROM posts WHERE ${w.join(' AND ')} ORDER BY COALESCE(scheduled_at,planned_at,updated_at) DESC LIMIT ?`,
      ...v,
      q.limit ?? 200,
    )
    .map(p => view(c, p));
}

function writeParts(c: Core, id: string, brandId: string, i: PostInput) {
  if (i.mediaIds) {
    c.db.run('DELETE FROM post_media WHERE post_id=?', id);
    [...new Set(i.mediaIds)].forEach((m, pos) => {
      if (!c.db.get('SELECT 1 x FROM media WHERE id=? AND brand_id=? AND deleted_at IS NULL', m, brandId))
        throw bad("One of the chosen files is not in this brand's media library.");
      c.db.insert('post_media', { post_id: id, media_id: m, pos });
    });
  }
  if (i.targets) {
    // Rows that stay are changed in place, so a scheduled account keeps its status and time.
    const want = new Map(i.targets.map(t => [t.accountId, t]));
    for (const t of c.db.all('SELECT id, account_id FROM post_targets WHERE post_id=?', id))
      if (!want.has(t.account_id)) c.db.run('DELETE FROM post_targets WHERE id=?', t.id);
    for (const t of want.values()) {
      const text = t.text?.trim() ? t.text : null,
        old = c.db.get(
          'SELECT t.id, t.options, a.network FROM post_targets t JOIN accounts a ON a.id=t.account_id WHERE t.post_id=? AND t.account_id=?',
          id,
          t.accountId,
        );
      const acc = old ?? c.db.get('SELECT * FROM accounts WHERE id=? AND brand_id=? AND removed_at IS NULL', t.accountId, brandId);
      if (!acc) throw bad('One of the chosen accounts does not belong to this brand.');
      if (t.youtube && acc.network !== 'youtube') throw bad('YouTube choices can only be set for a YouTube account.');
      // Left out keeps what was stored; a YouTube account without choices gets the careful defaults.
      const options =
        acc.network !== 'youtube'
          ? null
          : t.youtube === undefined && old?.options
            ? (old.options as string)
            : optionsJson(t.youtube ?? YT_DEFAULTS);
      if (old) c.db.update('post_targets', old.id, { text_override: text, options });
      else
        c.db.insert('post_targets', {
          id: newId(),
          post_id: id,
          account_id: acc.id,
          text_override: text,
          options,
          idem_key: newId(),
          simulated: acc.mode === 'live' ? 0 : 1,
        });
    }
  }
}
function columns(c: Core, brandId: string, i: PostInput) {
  const o: Record<string, string | number | null> = {};
  if (i.title !== undefined) o.title = i.title.trim();
  if (i.body !== undefined) o.body = i.body.trim();
  if (i.hashtags) o.hashtags = JSON.stringify([...new Set(i.hashtags.map(h => h.replace(/^#/, '').replace(/\s+/g, '')).filter(Boolean))]);
  if (i.link !== undefined) {
    if (i.link && !/^https?:\/\//.test(i.link)) throw bad('The link must start with https://');
    o.link = i.link;
  }
  if (i.format) o.format = i.format;
  if (i.aiLabel !== undefined) o.ai_label = +i.aiLabel;
  if (i.aiAssisted !== undefined) o.ai_assisted = +i.aiAssisted;
  if (i.evergreen !== undefined) o.evergreen = +i.evergreen;
  if (i.campaignId !== undefined) {
    if (i.campaignId && !c.db.get('SELECT 1 x FROM campaigns WHERE id=? AND brand_id=?', i.campaignId, brandId))
      throw missing('That campaign');
    o.campaign_id = i.campaignId;
  }
  if (i.recurrence !== undefined) o.recurrence = i.recurrence ? JSON.stringify(i.recurrence) : null;
  if (i.plannedAt !== undefined) o.planned_at = i.plannedAt ? localToUtc(i.plannedAt) : null;
  if (i.sources) o.sources = JSON.stringify(i.sources);
  return o;
}
export function createPost(c: Core, a: Actor, brandId: string, i: PostInput) {
  brandOf(c, a, brandId, 'draft');
  const id = newId(),
    at = iso(c);
  c.db.tx(() => {
    c.db.insert('posts', {
      id,
      brand_id: brandId,
      created_by: `${a.kind}:${a.name}`,
      created_at: at,
      updated_at: at,
      origin: i.origin ?? 'manual',
      source_post_id: i.sourcePostId ?? null,
      ...columns(c, brandId, i),
    });
    writeParts(c, id, brandId, i);
    audit(c, a, 'post.created', 'post:' + id, brandId, i.title ?? '');
  });
  return getPost(c, a, id);
}
const LOCKED = ['publishing', 'published', 'partly_published', 'needs_check'];
/** True once any account got the post, or may have got it. A practice success does not count next to a real account. */
const wasSent = (c: Core, p: Row): boolean =>
  LOCKED.includes(p.status) ||
  !!c.db.get(
    `SELECT 1 x FROM post_targets t WHERE post_id=? AND (status IN('publishing','unknown','needs_check')
  OR (status='published' AND NOT(simulated=1 AND EXISTS(SELECT 1 FROM post_targets r WHERE r.post_id=t.post_id AND r.simulated=0))))`,
    p.id,
  );
/** An approved or scheduled post may only be touched by the owner or a connection that may schedule. */
function mayTouch(a: Actor, p: Row) {
  if (['approved', 'scheduled'].includes(p.status) && !a.scopes.includes('publish'))
    throw new AppError(403, 'This post is already approved. This connection may not change or delete it. Make a copy instead.');
}
export function updatePost(c: Core, a: Actor, id: string, i: PostInput, ifHash?: string) {
  return c.db.tx(() => {
    const p = rawPost(c, a, id);
    brandOf(c, a, p.brand_id, 'draft');
    mayTouch(a, p);
    if (ifHash && ifHash !== contentHash(c, id))
      throw new AppError(
        409,
        'This post was changed somewhere else while you had it open. Copy your text, open the post again and add your changes.',
      );
    if (wasSent(c, p)) throw new AppError(409, 'This post has already been sent, so it can no longer be edited. Make a copy instead.');
    const col = columns(c, p.brand_id, i);
    if (col.recurrence !== undefined && col.recurrence !== p.recurrence)
      Object.assign(col, { series_id: null, series_anchor: null, occurrence: 0, spawned: 0 });
    c.db.update('posts', id, col);
    writeParts(c, id, p.brand_id, i);
    const drop = p.approved_hash && contentHash(c, id) !== p.approved_hash;
    // Editing anything that was approved, failed or waiting sends it back to Draft. Only a new date for a post that still waits does not.
    const onlyDate = Object.keys(i).every(k => k === 'plannedAt'),
      keep = ['approved', 'scheduled'].includes(p.status) || (onlyDate && ['draft', 'in_review'].includes(p.status));
    if (drop || !keep) resetToDraft(c, id);
    c.db.update('posts', id, { updated_at: iso(c) });
    if (!drop && p.status === 'scheduled' && i.plannedAt !== undefined && col.planned_at !== p.scheduled_at) {
      if (i.plannedAt) schedulePost(c, a, id, i.plannedAt);
      else unschedulePost(c, a, id);
    }
    audit(c, a, 'post.edited', 'post:' + id, p.brand_id, drop ? 'approval cancelled because the content changed' : '');
    return getPost(c, a, id);
  });
}
/** Forgets how far sending got, so it must never run on a post that is, or may be, on a real network: it would go out twice. */
export function resetToDraft(c: Core, id: string) {
  if (
    c.db.get(
      "SELECT 1 x FROM post_targets t JOIN accounts a ON a.id=t.account_id WHERE t.post_id=? AND a.mode='live' AND t.status IN('publishing','unknown','published')",
      id,
    )
  )
    throw new AppError(409, 'This post is already being sent or was sent, so it cannot become a draft again. Make a copy instead.');
  c.db.run("UPDATE posts SET status='draft', approved_by=NULL, approved_at=NULL, approved_hash=NULL, scheduled_at=NULL WHERE id=?", id);
  c.db.run(
    "UPDATE post_targets SET status='draft', next_attempt_at=NULL, due_at=NULL, attempts=0, error=NULL, remote_id=NULL, url=NULL, published_at=NULL, confirmed_at=NULL, upload=NULL, upload_sent=NULL, upload_total=NULL, remote_state=NULL, next_check_at=NULL WHERE post_id=?",
    id,
  );
  for (const t of c.db.all('SELECT id FROM post_targets WHERE post_id=?', id)) c.db.update('post_targets', t.id, { idem_key: newId() });
}
export function deletePost(c: Core, a: Actor, id: string) {
  c.db.tx(() => {
    const p = rawPost(c, a, id);
    guard(a, 'draft', p.brand_id);
    mayTouch(a, p);
    // A clear refusal by the network is no reason to keep a post. Anything that was or may have been sent is.
    if (
      LOCKED.includes(p.status) ||
      c.db.get(
        "SELECT 1 x FROM publish_attempts pa JOIN post_targets t ON t.id=pa.target_id WHERE t.post_id=? AND pa.outcome NOT IN('rate','transient','permanent','auth')",
        id,
      )
    )
      throw new AppError(409, 'This post was sent, or may have been sent, so its history is kept.');
    c.db.run('DELETE FROM posts WHERE id=?', id);
    audit(c, a, 'post.deleted', 'post:' + id, p.brand_id, p.title);
  });
  return { deleted: true };
}
export function duplicatePost(c: Core, a: Actor, id: string, origin = 'copy', extra: PostInput = {}) {
  const p = getPost(c, a, id);
  const live = new Set(c.db.all('SELECT id FROM accounts WHERE brand_id=? AND removed_at IS NULL', p.brandId).map(x => x.id));
  const files = new Set(c.db.all('SELECT id FROM media WHERE brand_id=? AND deleted_at IS NULL', p.brandId).map(x => x.id));
  return createPost(c, a, p.brandId, {
    title: p.title,
    body: p.body,
    hashtags: p.hashtags,
    link: p.link,
    format: p.format,
    aiLabel: p.aiLabel,
    aiAssisted: p.aiAssisted,
    campaignId: p.campaignId,
    mediaIds: p.media.map(m => m.id).filter(m => files.has(m)),
    targets: p.targets.filter(t => live.has(t.accountId)).map(t => ({ accountId: t.accountId, text: t.text, youtube: t.youtube })),
    sources: p.sources as PostInput['sources'],
    origin,
    sourcePostId: id,
    ...extra,
  });
}

/** Quality and compliance check. Errors block approval; warnings do not. */
export function checkPost(c: Core, a: Actor, id: string): { ok: boolean; issues: Issue[] } {
  const p = rawPost(c, a, id),
    media = mediaOf(c, id),
    targets = targetsOf(c, id),
    out: Issue[] = [];
  const brand = c.db.get('SELECT * FROM brands WHERE id=?', p.brand_id)!;
  const E = (code: string, message: string, accountId?: string) => out.push({ level: 'error', code, message, accountId });
  const W = (code: string, message: string, accountId?: string) => out.push({ level: 'warning', code, message, accountId });
  if (!p.body && !media.length) E('empty', 'The post has no text and no media.');
  if (!targets.length) E('no_account', 'Choose at least one account.');
  for (const m of media) {
    if (!RIGHTS_OK.includes(m.rights))
      E('rights', `"${m.name}" has no confirmed permission to use it. Open it in the Media library and record who owns it.`);
    if (m.deleted_at) E('deleted', `"${m.name}" was deleted from the library.`);
    if (!m.alt && m.kind === 'image') W('alt', `"${m.name}" has no description for blind readers.`);
  }
  if ((media.some(m => m.ai_generated) || p.ai_assisted) && !p.ai_label)
    W(
      'ai_label',
      'AI helped make this post, but the AI label is off. Some networks and the EU AI Act can require a label for realistic AI images or video. You decide.',
    );
  if (media.some(m => m.ai_generated && m.kind === 'video') && !p.ai_label)
    E('ai_label_video', 'AI-generated video must carry the AI label.');
  const text = [p.title, p.body, ...targets.map(t => t.text_override ?? '')].join(' ').toLowerCase();
  for (const w of json<string[]>(brand.banned_words))
    if (w && text.includes(w.toLowerCase())) E('banned', `The text contains "${w}", which is on this brand's list of words to avoid.`);
  if (/\b(guaranteed?|100% (safe|sure|success)|risk[- ]free|gegarandeerd)\b/i.test(text))
    W('claim', 'The text makes a guarantee. Make sure you can prove it.');
  if (/\[[^[\]]+\]/.test(p.body))
    /* no "[" inside, so a long row of them cannot freeze the app */ E(
      'placeholder',
      'The text still has a [placeholder] that must be filled in.',
    );
  const images = media.filter(m => m.kind === 'image').length,
    videos = media.filter(m => m.kind === 'video').length;
  for (const t of targets) {
    const e = entry(t.network),
      who = `${e.label} (${t.handle})`,
      final = composeText(p, t.text_override),
      n = textLength(e, final),
      max = media.length && e.captionWithMedia ? e.captionWithMedia : e.maxText;
    if (t.removed_at) E('removed', `${who} is no longer connected.`, t.account_id);
    if (t.account_status !== 'connected') E('reconnect', `${who} must be reconnected first.`, t.account_id);
    if (n > max) E('too_long', `${who}: the text is ${n} characters and the limit is ${max}.`, t.account_id);
    if (e.needsMedia && !media.length) E('needs_media', `${who} needs an image or a video.`, t.account_id);
    if (e.needsVideo && !videos) E('needs_video', `${who} needs a video.`, t.account_id);
    if (e.needsTitle && !p.title) E('needs_title', `${who} needs a title.`, t.account_id);
    if (images > e.maxImages)
      E(
        'too_many',
        e.maxImages
          ? `${who} accepts at most ${e.maxImages} ${e.maxImages === 1 ? 'image' : 'images'} from this app.`
          : `${who} does not accept pictures from this app, only text and links.`,
        t.account_id,
      );
    if (videos && !e.video) E('no_video', `${who} does not accept video from this app.`, t.account_id);
    for (const m of media) {
      const no = fileProblem(t.network, { kind: m.kind, mime: m.mime, bytes: m.bytes });
      if (no)
        E('file', `"${m.name}": ${no} Open it in the Media library, press "Make a smaller copy" and use the copy here.`, t.account_id);
    }
    if (videos > 1 || (videos && images && t.network !== 'telegram'))
      E('mixed', `${who}: use one video, or images, not both.`, t.account_id);
    if (t.network === 'youtube') checkYouTube(c, p, t, media, final, who, E, W);
  }
  return { ok: !out.some(i => i.level === 'error'), issues: out };
}
type Say = (code: string, message: string, accountId?: string) => void;
/** True once one private video on this account went all the way through YouTube's own check. */
const provenUpload = (c: Core, accountId: string) =>
  c.db
    .all(
      "SELECT t.remote_state r, a.remote_account_id ch FROM post_targets t JOIN accounts a ON a.id=t.account_id WHERE t.account_id=? AND t.status='published' AND t.simulated=0 AND t.remote_state IS NOT NULL",
      accountId,
    )
    .some(x => {
      const r = json<RemoteState>(x.r);
      return r.state === 'ready' && r.privacy === 'private' && !!x.ch && r.channelId === x.ch;
    }) ||
  // The history keeps it, also when the owner later made that video public at YouTube.
  !!c.db.get(
    "SELECT 1 x FROM audit u JOIN post_targets t ON u.entity='target:'||t.id JOIN accounts a ON a.id=t.account_id WHERE t.account_id=? AND u.action='post.processed' AND u.detail LIKE '% private channel '||a.remote_account_id",
    accountId,
  );
function checkYouTube(c: Core, p: Row, t: Row, media: Row[], final: string, who: string, E: Say, W: Say) {
  if (t.mode !== 'live' && !t.options) return; // a practice post from before these choices existed
  const o = optionsOf(t) ?? YT_DEFAULTS,
    id = t.account_id as string;
  for (const x of youtubeProblems(o, p.title, final)) E(x.code, `${who}: ${x.message}`, id);
  if (o.syntheticMedia === false && media.some(m => m.ai_generated && m.kind === 'video'))
    W(
      'yt_ai_mismatch',
      `${who}: the video was made with AI, but you answered that it shows no altered or AI-made content. Check that answer.`,
      id,
    );
  if (p.recurrence) W('yt_repeat', `${who}: a repeating post uploads the same video every time.`, id);
  if (t.mode !== 'live') return;
  if ((o.privacy !== 'private' || o.notifySubscribers) && !provenUpload(c, id))
    E(
      'yt_first_private',
      `${who}: The first real upload must be private and without a message to subscribers. After YouTube has finished checking that video, the other choices open up.`,
      id,
    );
  const at = p.scheduled_at ?? p.planned_at,
    until = c.db.get('SELECT sign_in_until u FROM accounts WHERE id=?', id)?.u as string | null;
  if (at && until && at > until)
    W('yt_sign_in_ends', `${who}: Google will probably have ended the sign-in by then. Reconnect before that time.`, id);
  if (
    media.some(m =>
      c.db.get(
        "SELECT 1 x FROM post_targets x JOIN post_media pm ON pm.post_id=x.post_id JOIN media f ON f.id=pm.media_id WHERE x.account_id=? AND x.post_id<>? AND x.status='published' AND x.simulated=0 AND COALESCE(json_extract(x.remote_state,'$.state'),'') NOT IN('failed','gone') AND f.sha256=?",
        id,
        p.id,
        m.sha256,
      ),
    )
  )
    W('yt_duplicate', `${who}: this video was already published to this channel.`, id);
}
export function submitPost(c: Core, a: Actor, id: string) {
  return c.db.tx(() => {
    const p = rawPost(c, a, id);
    guard(a, 'draft', p.brand_id);
    if (p.status !== 'draft') throw new AppError(409, 'Only a draft can be sent for approval.');
    const r = checkPost(c, a, id);
    if (!r.ok) throw bad('Fix these points before sending the post for approval.', r.issues);
    c.db.update('posts', id, { status: 'in_review', updated_at: iso(c) });
    audit(c, a, 'post.submitted', 'post:' + id, p.brand_id);
    emit(c, p.brand_id, 'approval', `Waiting for your approval: ${p.title || p.body.slice(0, 80)}`, { postId: id });
    return getPost(c, a, id);
  });
}
export function approvePost(c: Core, a: Actor, id: string, o: { scheduleAt?: string | null; contentHash?: string } = {}) {
  return c.db.tx(() => {
    const p = rawPost(c, a, id);
    brandOf(c, a, p.brand_id, 'approve'); // also refuses a brand that was archived
    // Only the owner can approve anything that an AI connection or a background agent wrote or edited.
    if (
      a.kind !== 'owner' &&
      c.db.get(
        "SELECT 1 x FROM audit WHERE entity=? AND action IN('post.created','post.edited','post.repeat_scheduled') AND actor NOT LIKE 'owner:%'",
        'post:' + id,
      )
    )
      throw new AppError(403, 'Only the owner can approve a post that was written or edited by an AI connection.');
    const again = ['failed', 'closed'].includes(p.status) && !wasSent(c, p); // nothing went out, so it can simply be approved again
    if (!again && !['draft', 'in_review'].includes(p.status)) throw new AppError(409, 'This post is not waiting for approval.');
    if (o.contentHash && o.contentHash !== contentHash(c, id))
      throw new AppError(409, 'This post was changed after you opened it. Close this window, read the new version and approve it again.');
    const r = checkPost(c, a, id);
    if (!r.ok) throw bad('This post cannot be approved yet.', r.issues);
    if (again) resetToDraft(c, id);
    c.db.update('posts', id, {
      status: 'approved',
      approved_by: `${a.kind}:${a.name}`,
      approved_at: iso(c),
      approved_hash: contentHash(c, id),
      review_note: '',
      updated_at: iso(c),
    });
    audit(c, a, 'post.approved', 'post:' + id, p.brand_id);
    return o.scheduleAt ? schedulePost(c, a, id, o.scheduleAt) : getPost(c, a, id);
  });
}
export function rejectPost(c: Core, a: Actor, id: string, note: string) {
  return c.db.tx(() => {
    const p = rawPost(c, a, id);
    guard(a, 'approve', p.brand_id);
    if (!['in_review', 'approved', 'scheduled'].includes(p.status)) throw new AppError(409, 'This post is not waiting for approval.');
    resetToDraft(c, id);
    c.db.update('posts', id, { review_note: note });
    audit(c, a, 'post.sent_back', 'post:' + id, p.brand_id, note);
    return getPost(c, a, id);
  });
}
/** local is wall-clock time in the owner's time zone, for example 2027-01-05T09:00 */
export function schedulePost(c: Core, a: Actor, id: string, local: string) {
  return c.db.tx(() => {
    const p = rawPost(c, a, id);
    brandOf(c, a, p.brand_id, 'publish');
    if (!['approved', 'scheduled'].includes(p.status)) throw new AppError(409, 'A post must be approved before it can be scheduled.');
    if (p.approved_hash !== contentHash(c, id)) {
      resetToDraft(c, id);
      throw new AppError(409, 'The content changed after approval. Please approve it again.');
    }
    const at = localToUtc(local);
    if (Date.parse(at) < c.now().getTime() - 60000) throw bad('That time is in the past.');
    const targets = targetsOf(c, id);
    if (targets.some(t => t.mode === 'live') && setting(c, 'live_publishing', 'off') !== 'on')
      throw new AppError(409, 'Real publishing is switched off. Turn it on in Settings first, or use simulated accounts.');
    for (const t of targets) limitCheck(c, t.account_id, at, id);
    const rec = p.recurrence ? json<Recurrence>(p.recurrence) : null;
    if (rec && rec.until < local.slice(0, 10)) throw bad('The repeat end date is before the first post.');
    c.db.update('posts', id, {
      status: 'scheduled',
      scheduled_at: at,
      updated_at: iso(c), // A later date of a series keeps its place in it, so moving one date does not move the rest.
      ...(rec && !(p.series_id && p.occurrence > 0)
        ? { series_id: p.series_id ?? newId(), series_anchor: utcToLocal(at), occurrence: 0 }
        : {}),
    });
    c.db.run(
      "UPDATE post_targets SET status='scheduled', next_attempt_at=?, due_at=?, attempts=0, error=NULL WHERE post_id=? AND status<>'published'",
      at,
      at,
      id,
    );
    // Moved past the next date of its series: plan that one now, otherwise the dates in between would be skipped.
    if (rec && p.series_id && p.occurrence > 0) {
      const next = occurrence(p.series_anchor, rec, p.occurrence + 1);
      if (next && localToUtc(next) <= at) spawnNext(c, c.db.get('SELECT * FROM posts WHERE id=?', id)!);
    }
    audit(c, a, 'post.scheduled', 'post:' + id, p.brand_id, `${local} ${zoneLabel(TZ)}`);
    return getPost(c, a, id);
  });
}
/** Starts the next post of a repeating series. It has identical, already approved content.
 *  Each post does this once, so a repeat that you removed or changed is never made again. */
export function spawnNext(c: Core, p: Row) {
  if (!p.recurrence || !p.series_id || p.spawned) return;
  const r = json<Recurrence>(p.recurrence);
  let n = p.occurrence + 1,
    at: string | null;
  for (; ; n++) {
    at = occurrence(p.series_anchor, r, n);
    if (!at) return;
    if (Date.parse(localToUtc(at)) > c.now().getTime()) break;
  }
  if (c.db.get('SELECT 1 x FROM posts WHERE series_id=? AND occurrence>=?', p.series_id, n)) return;
  c.db.update('posts', p.id, { spawned: 1 });
  const id = newId(),
    due = localToUtc(at),
    { id: _old, ...copy } = p;
  c.db.insert('posts', {
    ...copy,
    id,
    status: 'scheduled',
    scheduled_at: due,
    published_at: null,
    occurrence: n,
    spawned: 0,
    created_at: iso(c),
    updated_at: iso(c),
    source_post_id: p.id,
  } as Record<string, string | number | null>);
  for (const m of c.db.all('SELECT * FROM post_media WHERE post_id=?', p.id))
    c.db.insert('post_media', { post_id: id, media_id: m.media_id, pos: m.pos });
  for (const t of c.db.all('SELECT * FROM post_targets WHERE post_id=?', p.id))
    c.db.insert('post_targets', {
      id: newId(),
      post_id: id,
      account_id: t.account_id,
      text_override: t.text_override,
      options: t.options,
      idem_key: newId(),
      simulated: t.simulated,
      status: 'scheduled',
      next_attempt_at: due,
      due_at: due,
    });
  audit(c, system('publisher'), 'post.repeat_scheduled', 'post:' + id, p.brand_id, at);
}
export function limitCheck(c: Core, accountId: string, at: string, postId: string) {
  const acc = c.db.get('SELECT * FROM accounts WHERE id=?', accountId)!,
    day = utcToLocal(at).slice(0, 10),
    s = localToUtc(day + 'T00:00'),
    e = new Date(Date.parse(s) + 26 * 3600e3).toISOString();
  const n = c.db
    .all(
      "SELECT p.scheduled_at s FROM post_targets t JOIN posts p ON p.id=t.post_id WHERE t.account_id=? AND p.id<>? AND t.status IN('scheduled','publishing','published','unknown','needs_check') AND p.scheduled_at>=? AND p.scheduled_at<?",
      accountId,
      postId,
      s,
      e,
    )
    .filter(x => utcToLocal(x.s).startsWith(day)).length;
  if (n >= acc.daily_limit) throw bad(`${acc.handle} already has ${n} posts that day. The daily limit you set is ${acc.daily_limit}.`);
}
/** For a repeating post: skip leaves out this date only, otherwise no later dates are made. nextAt is the date that is still planned. */
export function unschedulePost(c: Core, a: Actor, id: string, skip = false) {
  return c.db.tx(() => {
    const p = rawPost(c, a, id);
    guard(a, 'publish', p.brand_id);
    if (p.status !== 'scheduled' || c.db.get("SELECT 1 x FROM post_targets WHERE post_id=? AND status<>'scheduled'", id))
      throw new AppError(409, 'Only a post that is still waiting can be taken off the schedule.');
    if (skip) spawnNext(c, p);
    c.db.update('posts', id, { status: 'approved', scheduled_at: null });
    c.db.run("UPDATE post_targets SET status='draft', next_attempt_at=NULL, due_at=NULL WHERE post_id=?", id);
    audit(c, a, 'post.unscheduled', 'post:' + id, p.brand_id, skip ? 'only this date of the repeat' : '');
    const next = p.series_id
      ? c.db.get(
          "SELECT scheduled_at at FROM posts WHERE series_id=? AND id<>? AND status='scheduled' ORDER BY scheduled_at",
          p.series_id,
          id,
        )
      : undefined;
    return { ...getPost(c, a, id), nextAt: next ? utcToLocal(next.at) : null };
  });
}
export const targetRow = (c: Core, a: Actor, id: string) => {
  const t = c.db.get('SELECT t.*, p.brand_id FROM post_targets t JOIN posts p ON p.id=t.post_id WHERE t.id=?', id);
  if (!t) throw missing('That item');
  guard(a, 'read', t.brand_id);
  return t;
};
export { mediaOf, targetsOf };
