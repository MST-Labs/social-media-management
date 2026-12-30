// LinkedIn, "Share on LinkedIn" for your own profile:
// https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin (read 2026-12-29)

import type { RequestOptions } from './http.ts';
import { fileBlob, limits, need, permanent, request, unclear, withLink } from './http.ts';
import type { Adapter, Credentials, FetchLike, MediaFile, PublishInput, PublishResult } from './types.ts';

const API = 'https://api.linkedin.com/v2';
function api(cred: Credentials, fetch: FetchLike, url: string, o: Partial<RequestOptions> = {}) {
  const token = need(cred, 'accessToken', 'LinkedIn');
  return request(fetch, url, {
    provider: 'LinkedIn',
    secrets: [token],
    ...o,
    headers: { authorization: `Bearer ${token}`, 'x-restli-protocol-version': '2.0.0', ...o.headers },
  });
}
async function me(cred: Credentials, fetch: FetchLike): Promise<{ sub: string; name?: string }> {
  const { data } = await api(cred, fetch, `${API}/userinfo`);
  if (!data?.sub) throw unclear('LinkedIn', 'read', 'did not say whose account this is');
  return data;
}
async function upload(cred: Credentials, fetch: FetchLike, owner: string, m: MediaFile): Promise<string> {
  const { data } = await api(cred, fetch, `${API}/assets?action=registerUpload`, {
    method: 'POST',
    json: {
      registerUploadRequest: {
        recipes: [`urn:li:digitalmediaRecipe:feedshare-${m.kind}`],
        owner,
        serviceRelationships: [{ relationshipType: 'OWNER', identifier: 'urn:li:userGeneratedContent' }],
      },
    },
  });
  const mechanisms = Object.values(data?.value?.uploadMechanism ?? {}) as { uploadUrl?: string }[],
    url = mechanisms.find(x => x.uploadUrl)?.uploadUrl,
    asset = data?.value?.asset;
  if (!url || !asset) throw unclear('LinkedIn', 'read', 'did not give a place to upload the file');
  // The key goes along with this request, so the address must belong to LinkedIn.
  const u = new URL(url);
  if (u.protocol !== 'https:' || !/(^|\.)linkedin\.com$/.test(u.hostname))
    throw permanent('LinkedIn gave an unexpected upload address, so nothing was sent.');
  await api(cred, fetch, url, {
    method: 'PUT',
    body: await fileBlob(m),
    headers: { 'content-type': m.mime },
    timeoutMs: limits.uploadMs,
    allow: [200, 201],
  });
  return asset;
}
async function publish(cred: Credentials, input: PublishInput, fetch: FetchLike): Promise<PublishResult> {
  const text = withLink(input),
    [m] = input.media;
  if (text.length > 3000) throw permanent('This text is too long for LinkedIn: the limit is 3,000 characters.');
  if (input.media.length > 1) throw permanent('This app can send one picture or one video to LinkedIn.');
  if (!m && !text.trim()) throw permanent('This post has no text and no media.');
  const author = `urn:li:person:${(await me(cred, fetch)).sub}`;
  const media = m
    ? [
        {
          status: 'READY',
          media: await upload(cred, fetch, author, m),
          title: { text: (input.title || m.alt).slice(0, 200) },
          description: { text: m.alt.slice(0, 200) },
        },
      ]
    : input.link
      ? [{ status: 'READY', originalUrl: input.link, ...(input.title ? { title: { text: input.title.slice(0, 200) } } : {}) }]
      : undefined;
  const { headers, data } = await api(cred, fetch, `${API}/ugcPosts`, {
    step: 'create',
    method: 'POST',
    allow: [201],
    json: {
      author,
      lifecycleState: 'PUBLISHED',
      specificContent: {
        'com.linkedin.ugc.ShareContent': {
          shareCommentary: { text },
          shareMediaCategory: m ? m.kind.toUpperCase() : media ? 'ARTICLE' : 'NONE',
          ...(media ? { media } : {}),
        },
      },
      visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
    },
  });
  const id = headers.get('x-restli-id') ?? data?.id;
  if (!id) throw unclear('LinkedIn', 'create', 'did not say which post it created');
  return { remoteId: id, url: `https://www.linkedin.com/feed/update/${encodeURIComponent(id)}` };
}
/** Reading posts back needs a permission that LinkedIn gives to approved partners only, so there is no confirm, no results and no inbox. */
export const adapter: Adapter = {
  network: 'linkedin',
  publish,
  async verify(cred, fetch) {
    const u = await me(cred, fetch);
    return {
      remoteAccountId: u.sub,
      handle: u.name ?? 'LinkedIn profile',
      displayName: u.name ?? 'LinkedIn profile',
      notes: ['LinkedIn does not let this app read posts back. Open your profile after the first post to be sure.'],
    };
  },
};
