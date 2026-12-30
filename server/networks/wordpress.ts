// WordPress REST API: https://developer.wordpress.org/rest-api/reference/

import type { HttpResult, RequestOptions } from './http.ts';
import { fileBlob, fileName, limits, need, permanent, plainText, request, siteBase, unclear } from './http.ts';
import type { Adapter, Credentials, FetchLike, InboxMessage, PublishInput, PublishResult } from './types.ts';
import { NetworkError } from './types.ts';

// Sites without "pretty" addresses answer only at ?rest_route=. The working form is remembered per site.
const plain = new Set<string>();
async function api(cred: Credentials, fetch: FetchLike, path: string, o: Partial<RequestOptions> = {}): Promise<HttpResult> {
  const password = need(cred, 'appPassword', 'WordPress');
  const basic = Buffer.from(`${need(cred, 'username', 'WordPress')}:${password}`).toString('base64');
  const site = siteBase(need(cred, 'siteUrl', 'WordPress'), 'WordPress'),
    [route, query] = path.split('?');
  const send = (old: boolean, more: number[] = []) =>
    request(
      fetch,
      old ? `${site}/?rest_route=${encodeURIComponent('/wp/v2' + route)}${query ? '&' + query : ''}` : `${site}/wp-json/wp/v2${path}`,
      {
        provider: 'WordPress',
        secrets: [password, basic],
        ...o,
        allow: [...(o.allow ?? []), ...more],
        headers: { authorization: `Basic ${basic}`, ...o.headers },
      },
    );
  if (plain.has(site)) return send(true);
  const first = await send(false, [404]);
  if (first.status !== 404 || first.data?.code) {
    if (first.status === 404 && !o.allow?.includes(404))
      throw permanent(`WordPress could not find this (${String(first.data.code).slice(0, 60)}).`);
    return first;
  }
  // A 404 that WordPress itself did not write. Only reading may be tried again at the other address: a post could already exist.
  if ((o.method ?? 'GET') !== 'GET') throw unclear('WordPress', o.step, 'answered with an unexpected error 404');
  const second = await send(true);
  if (second.status < 300) plain.add(site);
  return second;
}

// Square brackets are escaped too, so post text can never run a WordPress shortcode.
const ENTITY: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '[': '&#91;', ']': '&#93;' };
const escapeHtml = (s: string): string => s.replace(/[&<>"'[\]]/g, c => ENTITY[c]);

const paragraphs = (text: string): string =>
  text
    .split(/\r?\n\s*\r?\n/)
    .map(p => p.trim())
    .filter(Boolean)
    .map(p => `<p>${escapeHtml(p).replace(/\r?\n/g, '<br />')}</p>`)
    .join('\n');

const slugFor = (key: string): string => `smm-${key}`;
const toResult = (p: any): PublishResult => ({ remoteId: String(p.id), ...(p.link ? { url: p.link } : {}) });

/** Only a post that visitors can see counts as published. */
const visible = (p: any): PublishResult => {
  if (p.status !== 'publish')
    throw permanent(
      `WordPress saved the post as "${p.status ?? 'unknown'}" and did not make it public. Open WordPress and publish it there.`,
    );
  return toResult(p);
};

async function find(cred: Credentials, key: string, fetch: FetchLike): Promise<PublishResult | null> {
  const query = new URLSearchParams({ slug: slugFor(key), status: 'publish,future,draft,pending,private' });
  const { data } = await api(cred, fetch, `/posts?${query}`);
  if (!Array.isArray(data)) throw unclear('WordPress', 'read', 'sent an unexpected reply');
  return data.length ? visible(data[0]) : null;
}

async function publish(cred: Credentials, input: PublishInput, fetch: FetchLike): Promise<PublishResult> {
  const link = input.link && /^https?:\/\//i.test(input.link) ? input.link : undefined;
  if (input.link && !link) throw permanent('The link must start with http:// or https://.');
  const there = await find(cred, input.idempotencyKey, fetch);
  if (there) return there;

  // The first picture becomes the featured image; any other media is placed under the text.
  let featured: number | undefined;
  const parts = [paragraphs(input.text)];
  if (link && !input.text.includes(link)) parts.push(`<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>`);
  for (const m of input.media) {
    const { data } = await api(cred, fetch, `/media?${new URLSearchParams({ alt_text: m.alt })}`, {
      method: 'POST',
      body: await fileBlob(m),
      timeoutMs: limits.uploadMs,
      headers: { 'content-type': m.mime, 'content-disposition': `attachment; filename="${fileName(m)}"` },
    });
    if (!data?.id || !data.source_url) throw unclear('WordPress', 'read', 'did not accept a media file');
    if (m.kind === 'video') parts.push(`<figure><video controls src="${escapeHtml(data.source_url)}"></video></figure>`);
    else if (featured === undefined) featured = data.id;
    else parts.push(`<figure><img src="${escapeHtml(data.source_url)}" alt="${escapeHtml(m.alt)}" /></figure>`);
  }

  const { data } = await api(cred, fetch, '/posts', {
    step: 'create',
    method: 'POST',
    json: {
      title: escapeHtml(input.title || input.text.split('\n')[0].slice(0, 80)),
      content: parts.filter(Boolean).join('\n'),
      status: 'publish',
      slug: slugFor(input.idempotencyKey),
      ...(featured ? { featured_media: featured } : {}),
    },
  });
  if (!data?.id) throw unclear('WordPress', 'create', 'did not say which post it created');
  return visible(data);
}

export const adapter: Adapter = {
  network: 'wordpress',
  async verify(cred, fetch) {
    const { data } = await api(cred, fetch, '/users/me?context=edit');
    if (!data?.id) throw unclear('WordPress', 'read', 'sent an unexpected reply');
    if (data.capabilities && !data.capabilities.publish_posts)
      throw new NetworkError('auth', 'This WordPress user is not allowed to publish posts.');
    // User numbers start again on every site, so the site is part of the identity and of the name on the screen.
    const u = new URL(siteBase(cred.siteUrl, 'WordPress')),
      site = u.host + u.pathname.replace(/\/$/, '');
    return {
      remoteAccountId: `${site}#${data.id}`,
      handle: `${data.slug ?? cred.username} on ${site}`,
      displayName: data.name ?? cred.username,
    };
  },
  publish,
  findExisting: (cred, key, fetch) => find(cred, key, fetch),
  async confirm(cred, remoteId, fetch) {
    const { status, data } = await api(cred, fetch, `/posts/${encodeURIComponent(remoteId)}?context=edit`, { allow: [404] });
    return status !== 404 && data?.status === 'publish';
  },
  async postMetrics(cred, remoteId, fetch) {
    const { headers } = await api(cred, fetch, `/comments?${new URLSearchParams({ post: remoteId, per_page: '1' })}`);
    const total = headers.get('x-wp-total');
    return total === null ? [] : [{ name: 'comments', value: Number(total) }];
  },
  async inbox(cred, cursor, fetch) {
    const own = (await api(cred, fetch, '/users/me')).data?.id;
    const seen = Number(cursor ?? 0);
    let newest = seen;
    const messages: InboxMessage[] = [];
    // Newest first; go back until the last seen comment, at most 5 pages.
    for (let page = 1; page <= 5; page++) {
      const { data, headers } = await api(cred, fetch, `/comments?per_page=50&orderby=date_gmt&order=desc&page=${page}`);
      const list: any[] = Array.isArray(data) ? data : [];
      for (const c of list) {
        // Comments held for moderation appear later with an old number, so recent ones are read again. Known ones are ignored when saving.
        if (c.id <= seen && Date.now() - Date.parse(`${c.date_gmt}Z`) > 14 * 864e5) continue;
        newest = Math.max(newest, c.id);
        if (c.author === own) continue;
        messages.push({
          remoteId: String(c.id),
          kind: 'comment',
          author: plainText(c.author_name) || 'Anonymous',
          text: plainText(c.content?.rendered ?? ''),
          receivedAt: `${c.date_gmt}Z`,
          ...(c.link ? { url: c.link } : {}),
          context: { postId: String(c.post), commentId: String(c.id) },
        });
      }
      if (!cursor || list.some(c => c.id <= seen) || page >= Number(headers.get('x-wp-totalpages') ?? 1)) break;
    }
    return { messages, cursor: newest ? String(newest) : cursor };
  },
  async reply(cred, context, text, _key, fetch) {
    // WordPress has no idempotency key, so look for the same answer from this user first.
    const own = (await api(cred, fetch, '/users/me')).data?.id;
    const { data: answers } = await api(cred, fetch, `/comments?${new URLSearchParams({ parent: context.commentId, per_page: '100' })}`);
    const flat = (s: string) => s.replace(/\s+/g, '');
    const same = (Array.isArray(answers) ? answers : []).find(
      c => c.author === own && flat(plainText(c.content?.rendered ?? '')) === flat(text),
    );
    if (same) return { remoteId: String(same.id), ...(same.link ? { url: same.link } : {}) };
    const { data } = await api(cred, fetch, '/comments', {
      step: 'create',
      method: 'POST',
      json: { post: Number(context.postId), parent: Number(context.commentId), content: escapeHtml(text) },
    });
    if (!data?.id) throw unclear('WordPress', 'create', 'did not say which comment it created');
    return toResult(data);
  },
};
