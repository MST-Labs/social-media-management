// Facebook Pages: https://developers.facebook.com/docs/pages-api/posts and the Page photos, feed and videos reference (read 2026-12-29)

import { fileProblem } from './catalog.ts';
import { exists, graph } from './graph.ts';
import { fileBlob, fileName, limits, need, permanent, unclear, withLink } from './http.ts';
import type { Adapter, Credentials, FetchLike, Metric, PublishInput, PublishResult } from './types.ts';

const call = graph('Facebook', 'https://graph.facebook.com/v27.0');
const pageOf = (cred: Credentials): string => {
  const id = need(cred, 'pageId', 'Facebook');
  if (!/^\d{3,30}$/.test(id)) throw permanent('The Page number must contain only digits.');
  return id;
};
const toResult = (id: string): PublishResult => ({ remoteId: id, url: `https://www.facebook.com/${id}` });

async function publish(cred: Credentials, input: PublishInput, fetch: FetchLike): Promise<PublishResult> {
  const page = pageOf(cred),
    { media } = input,
    video = media.find(m => m.kind === 'video'),
    text = withLink(input);
  if (video && media.length > 1) throw permanent('Facebook accepts one video, or pictures, in one post.');
  if (media.length > 10) throw permanent('This app sends at most 10 pictures to Facebook.');
  for (const m of media) {
    const no = fileProblem('facebook', m);
    if (no) throw permanent(no);
  }
  if (!media.length && !text.trim()) throw permanent('This post has no text and no media.');
  if (video) {
    const f = new FormData();
    f.append('description', text);
    if (input.title) f.append('title', input.title);
    f.append('source', await fileBlob(video), fileName(video));
    const { data } = await call(
      cred,
      fetch,
      `/${page}/videos`,
      {},
      { step: 'create', method: 'POST', body: f, timeoutMs: limits.uploadMs * 4 },
    );
    if (!data?.id) throw unclear('Facebook', 'create', 'did not say which video it created');
    return toResult(String(data.id));
  }
  // Pictures are uploaded unpublished first. Only the last request makes something visible.
  const ids: string[] = [];
  for (const m of media) {
    const f = new FormData();
    f.append('published', 'false');
    if (m.alt) f.append('alt_text_custom', m.alt);
    f.append('source', await fileBlob(m), fileName(m));
    const { data } = await call(cred, fetch, `/${page}/photos`, {}, { method: 'POST', body: f, timeoutMs: limits.uploadMs });
    if (!data?.id) throw unclear('Facebook', 'read', 'did not accept a picture');
    ids.push(String(data.id));
  }
  const { data } = await call(
    cred,
    fetch,
    `/${page}/feed`,
    {},
    {
      step: 'create',
      method: 'POST',
      json: {
        message: text,
        ...(ids.length ? { attached_media: ids.map(media_fbid => ({ media_fbid })) } : input.link ? { link: input.link } : {}),
      },
    },
  );
  if (!data?.id) throw unclear('Facebook', 'create', 'did not say which post it created');
  return toResult(String(data.id));
}
export const adapter: Adapter = {
  network: 'facebook',
  publish,
  async verify(cred, fetch) {
    const page = pageOf(cred),
      { data } = await call(cred, fetch, '/me', { fields: 'id,name' });
    if (!data?.id) throw unclear('Facebook', 'read', 'sent an unexpected reply');
    // A personal key also answers here. It must be the key of the Page itself.
    if (String(data.id) !== page)
      throw permanent(
        `This key belongs to "${String(data.name).slice(0, 80)}", not to the Page with number ${page}. Copy the key of the Page itself.`,
      );
    return {
      remoteAccountId: page,
      handle: data.name,
      displayName: data.name,
      notes: ['While your Meta app is in development mode, other people may not see its posts. Check the first post while signed out.'],
    };
  },
  confirm: (cred, id, fetch) => exists(call(cred, fetch, `/${encodeURIComponent(id)}`, { fields: 'id' }), 'Facebook'),
  async postMetrics(cred, id, fetch) {
    const { data } = await call(cred, fetch, `/${encodeURIComponent(id)}`, {
      fields: 'shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)',
    });
    const all: [Metric['name'], unknown][] = [
      ['likes', data?.reactions?.summary?.total_count],
      ['comments', data?.comments?.summary?.total_count],
      ['shares', data?.shares?.count],
    ];
    return all.flatMap(([name, value]) => (typeof value === 'number' ? [{ name, value }] : []));
  },
  async accountMetrics(cred, fetch) {
    const { data } = await call(cred, fetch, `/${pageOf(cred)}`, { fields: 'followers_count' });
    return typeof data?.followers_count === 'number' ? [{ name: 'followers', value: data.followers_count }] : [];
  },
};
