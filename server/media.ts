import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdtempSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import ffmpegPath from 'ffmpeg-static';
import sharp from 'sharp';
import { type Actor, AppError, alert, audit, bad, brandOf, type Core, guard, iso, json, missing } from './core.ts';
import { newId, type Row } from './db.ts';
import { contentHash, resetToDraft } from './posts.ts';

sharp.concurrency(2);
sharp.cache(false);
export const RATIOS: Record<string, [number, number]> = {
  '1:1': [1080, 1080],
  '4:5': [1080, 1350],
  '9:16': [1080, 1920],
  '16:9': [1920, 1080],
  '2:3': [1000, 1500],
};
// One heavy job at a time keeps a small laptop responsive.
let chain: Promise<unknown> = Promise.resolve();
const queue = <T>(f: () => Promise<T>): Promise<T> => {
  const r = chain.then(f, f);
  chain = r.catch(() => undefined);
  return r;
};

function ffmpeg(args: string[], cwd: string, timeoutMs = 600_000): Promise<string> {
  return new Promise((ok, no) => {
    const p = spawn(
      ffmpegPath as unknown as string,
      ['-hide_banner', '-nostdin', '-threads', '2', ...args.flatMap(x => (x === '-i' ? ['-protocol_whitelist', 'file', '-i'] : [x]))],
      { cwd, windowsHide: true },
    );
    let err = '';
    const t = setTimeout(() => p.kill(), timeoutMs);
    p.stderr.on('data', d => {
      err = (err + d).slice(-20000);
    });
    p.on('error', e =>
      no(
        (e as NodeJS.ErrnoException).code === 'ENOENT'
          ? new AppError(
              503,
              'The video tool FFmpeg is missing, so videos do not work yet. Pictures and texts do. The guide "Questions and problems" says how to add it.',
            )
          : e,
      ),
    );
    p.on('close', code => {
      clearTimeout(t);
      code === 0 ? ok(err) : no(Object.assign(new Error('FFmpeg could not process this file.'), { log: err }));
    });
  });
}
async function sniff(
  file: string,
): Promise<{ mime: string; kind: 'image' | 'video'; ext: string; width?: number; height?: number; duration?: number }> {
  try {
    const m = await sharp(file).metadata();
    const map: Record<string, [string, string]> = {
      jpeg: ['image/jpeg', 'jpg'],
      png: ['image/png', 'png'],
      webp: ['image/webp', 'webp'],
      gif: ['image/gif', 'gif'],
    };
    const f = map[m.format ?? ''];
    if (f) {
      const swap = (m.orientation ?? 1) >= 5;
      return { mime: f[0], ext: f[1], kind: 'image', width: swap ? m.height : m.width, height: swap ? m.width : m.height };
    }
  } catch {
    /* not an image */
  }
  // Only real MP4, MOV and WebM files reach FFmpeg. It also reads playlists, which can point to other files.
  if (!isVideo(file)) throw bad(UNSUPPORTED);
  const log = await ffmpeg(['-i', file], process.cwd(), 30_000).catch(e => {
    if (e instanceof AppError) throw e;
    return String(e.log ?? '');
  });
  const v = /Video: .*?(\d{2,5})x(\d{2,5})/.exec(log),
    d = /Duration: (\d+):(\d+):([\d.]+)/.exec(log),
    box = /^\s*Input #0, (.+?), from /m.exec(log)?.[1] ?? '';
  if (v && d && ['mov,mp4,m4a,3gp,3g2,mj2', 'matroska,webm'].includes(box)) {
    const webm = box.includes('webm');
    const rot = /rotation of (-?\d+)/.exec(log);
    const swap = !!rot && Math.abs(+rot[1]!) % 180 === 90;
    return {
      mime: webm ? 'video/webm' : /\.mov/.test(file) ? 'video/quicktime' : 'video/mp4',
      ext: webm ? 'webm' : 'mp4',
      kind: 'video',
      width: +v[swap ? 2 : 1]!,
      height: +v[swap ? 1 : 2]!,
      duration: +d[1]! * 3600 + +d[2]! * 60 + +d[3]!,
    };
  }
  throw bad(UNSUPPORTED);
}
const UNSUPPORTED = 'This file type is not supported. Use JPG, PNG, WebP, GIF, MP4, MOV or WebM.';
function isVideo(file: string): boolean {
  const b = Buffer.alloc(12),
    f = openSync(file, 'r');
  try {
    readSync(f, b, 0, 12, 0);
  } finally {
    closeSync(f);
  }
  return b.readUInt32BE(0) === 0x1a45dfa3 || ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(b.toString('latin1', 4, 8));
}
const hashFile = (f: string) =>
  new Promise<string>((ok, no) => {
    const h = createHash('sha256');
    createReadStream(f)
      .on('data', d => h.update(d))
      .on('end', () => ok(h.digest('hex')))
      .on('error', no);
  });
async function dhash(file: string): Promise<string> {
  const b = await sharp(file).rotate().greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
  let s = '';
  for (let y = 0; y < 8; y++) {
    let n = 0;
    for (let x = 0; x < 8; x++) n = n * 2 + +(b[y * 9 + x]! > b[y * 9 + x + 1]!);
    s += n.toString(16).padStart(2, '0');
  }
  return s;
}
const distance = (a: string, b: string) => {
  let n = 0;
  for (let i = 0; i < 16; i += 2) {
    let x = parseInt(a.slice(i, i + 2), 16) ^ parseInt(b.slice(i, i + 2), 16);
    while (x) {
      n += x & 1;
      x >>= 1;
    }
  }
  return n;
};

export const mediaView = (m: Row) => ({
  id: m.id,
  brandId: m.brand_id,
  name: m.name,
  kind: m.kind,
  mime: m.mime,
  bytes: m.bytes,
  width: m.width,
  height: m.height,
  duration: m.duration,
  category: m.category,
  tags: json<string[]>(m.tags),
  alt: m.alt,
  rights: m.rights,
  rightsOwner: m.rights_owner,
  rightsNote: m.rights_note,
  sourceUrl: m.source_url,
  aiGenerated: !!m.ai_generated,
  parentId: m.parent_id,
  createdAt: m.created_at,
});
export const mediaRow = (c: Core, a: Actor, id: string): Row => {
  const m = c.db.get('SELECT * FROM media WHERE id=? AND deleted_at IS NULL', id);
  if (!m) throw missing('That file');
  guard(a, 'read', m.brand_id);
  return m;
};
export function listMedia(c: Core, a: Actor, q: { brandId: string; search?: string; kind?: string; category?: string }) {
  brandOf(c, a, q.brandId);
  const s = '%' + (q.search ?? '').replace(/[\\%_]/g, '\\$&') + '%';
  return c.db
    .all(
      "SELECT * FROM media WHERE brand_id=? AND deleted_at IS NULL AND (name LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\' OR alt LIKE ? ESCAPE '\\') AND (?='' OR kind=?) AND (?='' OR category=?) ORDER BY created_at DESC LIMIT 500",
      q.brandId,
      s,
      s,
      s,
      q.kind ?? '',
      q.kind ?? '',
      q.category ?? '',
      q.category ?? '',
    )
    .map(mediaView);
}
export interface MediaMeta {
  name?: string;
  category?: string;
  tags?: string[];
  alt?: string;
  rights?: string;
  rightsOwner?: string;
  rightsNote?: string;
  sourceUrl?: string;
  aiGenerated?: boolean;
}
const metaCols = (i: MediaMeta) => {
  const o: Record<string, string | number> = {};
  if (i.name) o.name = i.name;
  if (i.category) o.category = i.category;
  if (i.tags) o.tags = JSON.stringify(i.tags);
  if (i.alt !== undefined) o.alt = i.alt;
  if (i.rights) o.rights = i.rights;
  if (i.rightsOwner !== undefined) o.rights_owner = i.rightsOwner;
  if (i.rightsNote !== undefined) o.rights_note = i.rightsNote;
  if (i.sourceUrl !== undefined) o.source_url = i.sourceUrl;
  if (i.aiGenerated !== undefined) o.ai_generated = +i.aiGenerated;
  return o;
};

/** Moves a finished temporary file into the library. */
async function adopt(c: Core, a: Actor, brandId: string, tmp: string, name: string, meta: MediaMeta & { parentId?: string }) {
  const s = await sniff(tmp),
    hash = await hashFile(tmp);
  const dup = c.db.get('SELECT * FROM media WHERE brand_id=? AND sha256=? AND deleted_at IS NULL', brandId, hash);
  if (dup) {
    rmSync(tmp, { force: true });
    return { media: mediaView(dup), duplicate: true, similar: [] as string[] };
  }
  const id = newId(),
    file = `${id}.${s.ext}`,
    dest = join(c.dataDir, 'media', file),
    thumb = `${id}.thumb.webp`;
  renameSync(tmp, dest);
  try {
    let frame = dest;
    if (s.kind === 'video') {
      frame = join(c.dataDir, 'media', id + '.frame.png');
      await ffmpeg(['-y', '-ss', String(Math.min(1, (s.duration ?? 0) / 2)), '-i', dest, '-frames:v', '1', frame], c.dataDir, 60_000);
    }
    await sharp(frame)
      .rotate()
      .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78 })
      .toFile(join(c.dataDir, 'media', thumb));
    const dh = await dhash(frame);
    if (frame !== dest) rmSync(frame, { force: true });
    const similar = c.db
      .all('SELECT name, dhash FROM media WHERE brand_id=? AND deleted_at IS NULL AND dhash IS NOT NULL', brandId)
      .filter(m => distance(m.dhash, dh) <= 5)
      .map(m => m.name as string);
    c.db.insert('media', {
      id,
      brand_id: brandId,
      name,
      file,
      thumb,
      mime: s.mime,
      kind: s.kind,
      bytes: statSync(dest).size,
      width: s.width ?? null,
      height: s.height ?? null,
      duration: s.duration ?? null,
      sha256: hash,
      dhash: dh,
      parent_id: meta.parentId ?? null,
      created_at: iso(c),
      ...metaCols({ ...meta, name: undefined }),
    });
    audit(c, a, 'media.added', 'media:' + id, brandId, name);
    return { media: mediaView(c.db.get('SELECT * FROM media WHERE id=?', id)!), duplicate: false, similar };
  } catch (e) {
    rmSync(dest, { force: true });
    throw e;
  }
}
export async function uploadMedia(c: Core, a: Actor, brandId: string, stream: Readable, filename: string, meta: MediaMeta = {}) {
  brandOf(c, a, brandId, 'draft');
  const tmp = join(c.dataDir, 'media', `up-${newId()}${/\.mov$/i.test(filename) ? '.mov' : ''}`);
  try {
    await pipeline(stream, createWriteStream(tmp, { flags: 'wx' }));
    if ((stream as { truncated?: boolean }).truncated) throw new AppError(413, 'This file is larger than 500 MB.');
    return await queue(() => adopt(c, a, brandId, tmp, basename(filename).slice(0, 120) || 'upload', meta));
  } finally {
    rmSync(tmp, { force: true });
  }
}
export async function importFile(c: Core, a: Actor, brandId: string, path: string, meta: MediaMeta) {
  const tmp = join(c.dataDir, 'media', 'up-' + newId());
  copyFileSync(path, tmp);
  try {
    return await adopt(c, a, brandId, tmp, meta.name ?? basename(path), meta);
  } finally {
    rmSync(tmp, { force: true });
  }
}
export function updateMedia(c: Core, a: Actor, id: string, i: MediaMeta) {
  const m = mediaRow(c, a, id);
  guard(a, 'draft', m.brand_id);
  if (
    a.kind !== 'owner' &&
    (i.rights || i.rightsOwner !== undefined || i.rightsNote !== undefined || i.sourceUrl !== undefined || i.aiGenerated === false)
  )
    throw new AppError(403, 'Only the owner can record usage rights or remove the AI mark.');
  const used = c.db.all(
      "SELECT p.id, p.title, p.body, p.status FROM posts p JOIN post_media pm ON pm.post_id=p.id WHERE pm.media_id=? AND p.status IN('approved','scheduled','publishing')",
      id,
    ),
    before = new Map(used.map(p => [p.id, contentHash(c, p.id)]));
  if (a.kind !== 'owner' && used.length && (i.alt !== undefined || i.aiGenerated !== undefined))
    throw new AppError(409, 'This file is used in an approved post, so its description cannot be changed by a connection.');
  c.db.tx(() => {
    c.db.update('media', id, metaCols(i));
    if (used.some(p => p.status === 'publishing' && contentHash(c, p.id) !== before.get(p.id)))
      throw new AppError(409, 'A post with this file is being sent right now. Change the file when that is finished.');
  });
  // The owner is told now, not at the moment the post should have gone out.
  for (const p of used)
    if (contentHash(c, p.id) !== before.get(p.id)) {
      resetToDraft(c, p.id);
      alert(
        c,
        'warning',
        'reapprove:' + p.id,
        `"${(p.title || p.body).slice(0, 60)}" is a draft again because you changed a file in it. Approve it again.`,
        m.brand_id,
      );
      audit(c, a, 'post.sent_back', 'post:' + p.id, m.brand_id, 'a file in it was changed');
    }
  audit(c, a, 'media.edited', 'media:' + id, m.brand_id, i.rights ? 'rights: ' + i.rights : '');
  return mediaView(mediaRow(c, a, id));
}
export function deleteMedia(c: Core, a: Actor, id: string) {
  const m = mediaRow(c, a, id);
  guard(a, 'draft', m.brand_id);
  if (
    c.db.get(
      "SELECT 1 x FROM post_media pm JOIN posts p ON p.id=pm.post_id WHERE pm.media_id=? AND p.status IN('in_review','approved','scheduled','publishing')",
      id,
    )
  )
    throw new AppError(409, 'This file is used in a post that is waiting to go out.');
  c.db.update('media', id, { deleted_at: iso(c) });
  audit(c, a, 'media.deleted', 'media:' + id, m.brand_id, m.name);
  return { deleted: true };
}
const inherit = (m: Row): MediaMeta & { parentId: string } => ({
  category: m.category,
  tags: json(m.tags),
  alt: m.alt,
  rights: m.rights,
  rightsOwner: m.rights_owner,
  rightsNote: m.rights_note,
  sourceUrl: m.source_url,
  aiGenerated: !!m.ai_generated,
  parentId: m.id,
});
/** Makes a copy in another shape. "fit" keeps the whole picture on a blurred background, "crop" fills the frame. */
export async function reshape(c: Core, a: Actor, id: string, ratio: string, mode: 'fit' | 'crop') {
  const m = mediaRow(c, a, id);
  guard(a, 'draft', m.brand_id);
  const size = RATIOS[ratio];
  if (!size) throw bad('Unknown shape.');
  const [w, h] = size,
    src = join(c.dataDir, 'media', m.file),
    name = `${m.name.replace(/\.\w+$/, '')} ${ratio.replace(':', 'x')}`;
  return queue(async () => {
    const tmp = join(c.dataDir, 'media', `up-${newId()}.${m.kind === 'video' ? 'mp4' : 'jpg'}`);
    try {
      if (m.kind === 'image') {
        const base = () => sharp(src).rotate();
        if (mode === 'crop') await base().resize(w, h, { fit: 'cover', position: 'attention' }).jpeg({ quality: 90 }).toFile(tmp);
        else {
          const bg = await base().resize(w, h, { fit: 'cover' }).blur(40).modulate({ brightness: 0.55 }).toBuffer(),
            fg = await base().resize(w, h, { fit: 'inside' }).toBuffer();
          await sharp(bg)
            .composite([{ input: fg, gravity: 'centre' }])
            .jpeg({ quality: 90 })
            .toFile(tmp);
        }
      } else {
        const vf =
          mode === 'crop'
            ? `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1`
            : `split[a][b];[a]scale=${w / 4}:${h / 4}:force_original_aspect_ratio=increase,crop=${w / 4}:${h / 4},boxblur=8,scale=${w}:${h},eq=brightness=-0.2[bg];[b]scale=${w}:${h}:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1`;
        await ffmpeg(
          [
            '-y',
            '-i',
            src,
            '-filter_complex',
            vf,
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '22',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-movflags',
            '+faststart',
            tmp,
          ],
          c.dataDir,
        );
      }
      return await adopt(c, a, m.brand_id, tmp, name, inherit(m));
    } finally {
      rmSync(tmp, { force: true });
    }
  });
}
/** A copy with the same shape that fits the size limits of the networks: JPG of at most 2 MB, or MP4. */
export async function smaller(c: Core, a: Actor, id: string) {
  const m = mediaRow(c, a, id);
  guard(a, 'draft', m.brand_id);
  const src = join(c.dataDir, 'media', m.file);
  return queue(async () => {
    const tmp = join(c.dataDir, 'media', `up-${newId()}.${m.kind === 'video' ? 'mp4' : 'jpg'}`);
    try {
      if (m.kind === 'video')
        await ffmpeg(
          [
            '-y',
            '-i',
            src,
            '-vf',
            "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '26',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-b:a',
            '128k',
            '-movflags',
            '+faststart',
            tmp,
          ],
          c.dataDir,
        );
      else
        for (const [edge, quality] of [
          [2048, 88],
          [2048, 72],
          [1600, 70],
          [1200, 60],
        ] as const) {
          await sharp(src)
            .rotate()
            .resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
            .flatten({ background: '#ffffff' })
            .jpeg({ quality })
            .toFile(tmp);
          if (statSync(tmp).size <= 2_000_000) break;
        }
      return await adopt(c, a, m.brand_id, tmp, m.name.replace(/\.\w+$/, '') + ' smaller', inherit(m));
    } finally {
      rmSync(tmp, { force: true });
    }
  });
}
export interface Cue {
  start: number;
  end: number;
  text: string;
}
const stamp = (s: number) => new Date(Math.round(s * 1000)).toISOString().slice(11, 23).replace('.', ',');
export async function burnCaptions(c: Core, a: Actor, id: string, cues: Cue[]) {
  const m = mediaRow(c, a, id);
  guard(a, 'draft', m.brand_id);
  if (m.kind !== 'video') throw bad('Captions can only be added to a video.');
  if (!cues.length || cues.some(q => q.end <= q.start)) throw bad('Every caption needs an end time after its start time.');
  return queue(async () => {
    const dir = mkdtempSync(join(c.dataDir, 'cap-')),
      tmp = join(c.dataDir, 'media', `up-${newId()}.mp4`);
    try {
      writeFileSync(
        join(dir, 'c.srt'),
        cues.map((q, i) => `${i + 1}\n${stamp(q.start)} --> ${stamp(q.end)}\n${q.text.replace(/\s*\n\s*/g, ' ')}\n`).join('\n'),
      );
      await ffmpeg(
        [
          '-y',
          '-i',
          join(c.dataDir, 'media', m.file),
          '-vf',
          "subtitles=c.srt:force_style='FontName=Arial,Fontsize=20,Bold=1,Outline=2,MarginV=40'",
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '22',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'copy',
          '-movflags',
          '+faststart',
          tmp,
        ],
        dir,
      );
      return await adopt(c, a, m.brand_id, tmp, m.name.replace(/\.\w+$/, '') + ' captions', inherit(m));
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(tmp, { force: true });
    }
  });
}
/** Turns 2 to 10 images into a silent vertical video. */
export async function slideshow(c: Core, a: Actor, ids: string[], ratio: string, seconds: number) {
  const ms = ids.map(i => mediaRow(c, a, i));
  const b = ms[0]?.brand_id;
  if (ms.length < 2 || ms.length > 10 || ms.some(m => m.kind !== 'image' || m.brand_id !== b))
    throw bad('Choose 2 to 10 images from one brand.');
  guard(a, 'draft', b);
  const [w, h] = RATIOS[ratio] ?? RATIOS['9:16']!;
  const rights = ms.find(m => ['unknown', 'restricted'].includes(m.rights))?.rights ?? ms[0]!.rights;
  return queue(async () => {
    const dir = mkdtempSync(join(c.dataDir, 'sl-')),
      tmp = join(c.dataDir, 'media', `up-${newId()}.mp4`);
    try {
      for (const [i, m] of ms.entries()) {
        const src = join(c.dataDir, 'media', m.file),
          fg = await sharp(src).rotate().resize(w, h, { fit: 'inside' }).toBuffer(),
          bg = await sharp(src).rotate().resize(w, h, { fit: 'cover' }).blur(40).modulate({ brightness: 0.5 }).toBuffer();
        await sharp(bg)
          .composite([{ input: fg, gravity: 'centre' }])
          .removeAlpha()
          .png()
          .toFile(join(dir, `f${String(i).padStart(2, '0')}.png`));
      }
      await ffmpeg(
        [
          '-y',
          '-framerate',
          `1/${seconds}`,
          '-i',
          join(dir, 'f%02d.png'),
          '-r',
          '30',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '21',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          tmp,
        ],
        dir,
      );
      return await adopt(c, a, b, tmp, 'Slideshow ' + iso(c).slice(0, 10), {
        ...inherit(ms[0]!),
        rights,
        alt: ms
          .map(m => m.alt)
          .filter(Boolean)
          .join('. '),
        aiGenerated: ms.some(m => m.ai_generated),
        rightsNote: 'Made from: ' + ms.map(m => m.name).join(', '),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(tmp, { force: true });
    }
  });
}
const esc = (s: string) => s.replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
function wrap(s: string, max: number): string[] {
  const out: string[] = [];
  let l = '';
  for (const word of s.split(/\s+/)) {
    if ((l + ' ' + word).trim().length > max && l) {
      out.push(l);
      l = word;
    } else l = (l + ' ' + word).trim();
  }
  if (l) out.push(l);
  return out;
}
/** Draws branded slides from text. Programmatic design, no AI image model and no outside service. */
export async function makeCards(c: Core, a: Actor, brandId: string, slides: { heading: string; text?: string }[], ratio = '4:5') {
  const b = brandOf(c, a, brandId, 'draft'),
    col = { bg: '#000000', text: '#FFFFFF', accent: '#A9BCFF', ...json<Record<string, string>>(b.colors) };
  const [w, h] = RATIOS[ratio] ?? RATIOS['4:5']!;
  if (!slides.length || slides.length > 10) throw bad('Make 1 to 10 slides.');
  for (const v of [col.bg, col.text, col.accent]) if (!/^#[0-9a-f]{6}$/i.test(v)) throw bad('Brand colours must look like #A9BCFF.');
  return queue(async () => {
    const out: ReturnType<typeof mediaView>[] = [],
      pad = Math.round(w * 0.09);
    for (const [i, s] of slides.entries()) {
      let hs = Math.round(w * (i ? 0.075 : 0.095)),
        hl = wrap(s.heading, Math.floor((w - pad * 2) / (hs * 0.56)));
      while (hl.length > 6) {
        hs = Math.round(hs * 0.88);
        hl = wrap(s.heading, Math.floor((w - pad * 2) / (hs * 0.56)));
      }
      let ts = Math.round(w * 0.042),
        tl = wrap(s.text ?? '', Math.floor((w - pad * 2) / (ts * 0.52)));
      while (tl.length * ts * 1.45 > h * 0.42) {
        ts = Math.round(ts * 0.9);
        tl = wrap(s.text ?? '', Math.floor((w - pad * 2) / (ts * 0.52)));
      }
      const hy = Math.round(h * 0.24),
        ty = hy + hl.length * hs * 1.12 + hs * 0.35;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${col.bg}"/><rect x="${pad}" y="${pad}" width="${Math.round(w * 0.13)}" height="${Math.round(w * 0.012)}" fill="${col.accent}"/><g font-family="Segoe UI, Arial, sans-serif"><g font-size="${hs}" font-weight="700" fill="${col.text}">${hl.map((l, k) => `<text x="${pad}" y="${hy + k * hs * 1.12}">${esc(l)}</text>`).join('')}</g><g font-size="${ts}" fill="${col.text}">${tl.map((l, k) => `<text x="${pad}" y="${ty + k * ts * 1.45}">${esc(l)}</text>`).join('')}</g><text x="${pad}" y="${h - pad}" font-size="${Math.round(w * 0.03)}" font-weight="600" fill="${col.accent}">${esc(b.name)}</text>${slides.length > 1 ? `<text x="${w - pad}" y="${h - pad}" text-anchor="end" font-size="${Math.round(w * 0.03)}" fill="${col.text}">${i + 1} / ${slides.length}</text>` : ''}</g></svg>`;
      const tmp = join(c.dataDir, 'media', 'up-' + newId() + '.png');
      try {
        await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(tmp);
        out.push(
          (
            await adopt(c, a, brandId, tmp, `${s.heading.slice(0, 50)} (${i + 1})`, {
              category: 'graphics',
              alt: [s.heading, s.text].filter(Boolean).join('. '),
              rights: 'owned',
              rightsOwner: b.name,
              rightsNote: 'Drawn by Social Media Management from text',
            })
          ).media,
        );
      } finally {
        rmSync(tmp, { force: true });
      }
    }
    return out;
  });
}
export const mediaPath = (c: Core, m: Row, thumb: boolean) => {
  const f = join(c.dataDir, 'media', thumb && m.thumb ? m.thumb : m.file);
  if (!existsSync(f)) throw missing('That file');
  return f;
};
