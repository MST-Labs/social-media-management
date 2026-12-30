// "Link in bio": one small page with the brand's links, as a single file without scripts, trackers or outside files.
import sharp from 'sharp';
import { type Actor, audit, bad, brandOf, type Core, iso, json } from './core.ts';
import type { Row } from './db.ts';
import { mediaPath } from './media.ts';
import { RIGHTS_OK } from './posts.ts';

export interface LinkPage {
  title: string;
  about: string;
  imageId: string | null;
  items: { label: string; url: string }[];
}
export function getLinkPage(c: Core, a: Actor, brandId: string): LinkPage & { savedAt: string | null } {
  // A picture that was deleted or has no permission is left out, so the page can still be saved.
  const usable = (id: string | null) =>
    id &&
    c.db.get(
      `SELECT 1 x FROM media WHERE id=? AND brand_id=? AND kind='image' AND deleted_at IS NULL AND rights IN(${RIGHTS_OK.map(() => '?').join(',')})`,
      id,
      brandId,
      ...RIGHTS_OK,
    )
      ? id
      : null;
  const b = brandOf(c, a, brandId),
    p = c.db.get('SELECT * FROM link_pages WHERE brand_id=?', brandId);
  return p
    ? { title: p.title, about: p.about, imageId: usable(p.image_id), items: json(p.items), savedAt: p.saved_at }
    : { title: b.name, about: '', imageId: usable(b.logo_media_id), items: [], savedAt: null };
}
export function saveLinkPage(c: Core, a: Actor, brandId: string, i: LinkPage) {
  brandOf(c, a, brandId, 'owner');
  if (!i.title.trim()) throw bad('Give the page a title.');
  const items = i.items.map((x, n) => {
    const label = x.label.trim(),
      url = x.url.trim();
    if (!label) throw bad(`Link ${n + 1} needs a text.`);
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw bad(`"${label}": this is not a full address. It should start with https://`);
    }
    if (!['https:', 'http:', 'mailto:', 'tel:'].includes(u.protocol))
      throw bad(`"${label}": the address must start with https://, mailto: or tel:`);
    return { label, url };
  });
  if (i.imageId) imageRow(c, brandId, i.imageId);
  c.db.run(
    'INSERT INTO link_pages(brand_id,title,about,image_id,items,saved_at) VALUES(?,?,?,?,?,?) ON CONFLICT(brand_id) DO UPDATE SET title=excluded.title, about=excluded.about, image_id=excluded.image_id, items=excluded.items, saved_at=excluded.saved_at',
    brandId,
    i.title.trim(),
    i.about.trim(),
    i.imageId,
    JSON.stringify(items),
    iso(c),
  );
  audit(c, a, 'link_page.saved', 'brand:' + brandId, brandId, `${items.length} links`);
  return getLinkPage(c, a, brandId);
}
function imageRow(c: Core, brandId: string, id: string): Row {
  const m = c.db.get("SELECT * FROM media WHERE id=? AND brand_id=? AND kind='image' AND deleted_at IS NULL", id, brandId);
  if (!m) throw bad('The chosen picture is not in the library any more. Choose another one.');
  if (!RIGHTS_OK.includes(m.rights))
    throw bad(`"${m.name}" has no confirmed permission to use it. Record who owns it in the Media library first.`);
  return m;
}
const esc = (s: string) => s.replace(/[&<>"']/g, x => `&#${x.charCodeAt(0)};`);
const light = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(i => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [x, y] = [light(a), light(b)].sort((m, n) => n - m) as [number, number];
  return (x + 0.05) / (y + 0.05);
};
/** The colour that is easiest to read on this background. The brand's own colour is kept when it is readable. */
const readable = (bg: string, want = bg) =>
  contrast(bg, want) >= 4.5 ? want : contrast(bg, '#000000') > contrast(bg, '#FFFFFF') ? '#000000' : '#FFFFFF';
export const LINK_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
export async function renderLinkPage(c: Core, a: Actor, brandId: string): Promise<string> {
  const p = getLinkPage(c, a, brandId),
    col = { bg: '#000000', text: '#FFFFFF', accent: '#A9BCFF', ...json<Record<string, string>>(brandOf(c, a, brandId).colors) },
    text = readable(col.bg, col.text);
  let img = '';
  if (p.imageId) {
    const m = imageRow(c, brandId, p.imageId),
      b = await sharp(mediaPath(c, m, false))
        .rotate()
        .resize(288, 288, { fit: 'cover', position: 'top' })
        .webp({ quality: 82 })
        .toBuffer();
    img = `<img src="data:image/webp;base64,${b.toString('base64')}" alt="${esc(m.alt)}" width="144" height="144">`;
  }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${LINK_CSP}">
<meta name="referrer" content="no-referrer">
<title>${esc(p.title)}</title>
${p.about ? `<meta name="description" content="${esc(p.about.slice(0, 160))}">\n` : ''}<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;justify-content:center;background:${col.bg};color:${text};font:17px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{width:100%;max-width:520px;padding:56px 20px;text-align:center}img{border-radius:50%;display:block;margin:0 auto 20px;object-fit:cover}
h1{margin:0 0 8px;font-size:28px;line-height:1.2;overflow-wrap:anywhere}p{margin:0 0 28px;white-space:pre-line;overflow-wrap:anywhere}ul{list-style:none;margin:28px 0 0;padding:0;display:grid;gap:14px}
a{display:block;padding:16px 20px;border-radius:14px;background:${col.accent};color:${readable(col.accent)};font-weight:600;text-decoration:none;overflow-wrap:anywhere}a:hover{text-decoration:underline}a:focus-visible{outline:3px solid ${text};outline-offset:3px}
</style>
</head>
<body><main>
${img}<h1>${esc(p.title)}</h1>
${p.about ? `<p>${esc(p.about)}</p>\n` : ''}<ul>
${p.items.map(x => `<li><a href="${esc(x.url)}" rel="noopener">${esc(x.label)}</a></li>`).join('\n')}
</ul>
</main></body>
</html>
`;
}
