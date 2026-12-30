// YouTube Data API v3: resumable upload, status and numbers. Read on the official pages on 2026-12-29.
// The rule that matters most: one upload session per post. A second one is only ever started from a fresh state.
import { open } from 'node:fs/promises';
import { TZ } from '../time.ts';
import { zoneLabel } from '../zone.ts';
import { accessToken, dropToken } from './google-token.ts';
import { type HttpResult, need, permanent, type RequestOptions, request, sleep } from './http.ts';
import {
  type Adapter,
  type Credentials,
  type FetchLike,
  type MediaFile,
  type Metric,
  NetworkError,
  type PublishInput,
  type PublishResult,
} from './types.ts';
import { type RemoteState, type YouTubePrivacy, YT_PRIVACY, youtubeProblems } from './youtube-options.ts';

const API = 'https://www.googleapis.com/youtube/v3',
  UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/videos';
/** Mutable so tests can use small files and short waits. A chunk must be a multiple of 256 KiB. */
export const ytLimits = { chunk: 8 * 1024 * 1024, chunkMs: 10 * 60_000, backoffMs: 2_000, tries: 5 };
const MAX_WAIT_SEC = 120;

/** What is kept between attempts. full = every byte may have reached Google. */
interface State {
  url: string;
  total: number;
  title: string;
  startedAt: string;
  sent: number;
  full: boolean;
  expired?: boolean;
}

/** YouTube's daily limits start again at midnight Pacific time. */
export function quotaReset(now: number): number {
  return Temporal.Instant.fromEpochMilliseconds(now)
    .toZonedDateTimeISO('America/Los_Angeles')
    .toPlainDate()
    .add({ days: 1 })
    .toZonedDateTime('America/Los_Angeles').epochMilliseconds;
}

function classify(status: number, data: any): NetworkError | undefined {
  const reason: string = data?.error?.errors?.[0]?.reason ?? '',
    said = String(data?.error?.message ?? '').replace(/<[^>]*>/g, '');
  if (reason === 'quotaExceeded') {
    const at = quotaReset(Date.now()),
      when = new Intl.DateTimeFormat('en-GB', {
        timeZone: TZ,
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        hour: '2-digit',
        minute: '2-digit',
      })
        .format(at)
        .replace(/,? (at )?(\d\d:\d\d)$/, ' at $2');
    return new NetworkError(
      'rate',
      `YouTube's free daily limit is used up. It resets on ${when} ${zoneLabel(TZ)}.`,
      Math.ceil((at - Date.now()) / 1000),
    );
  }
  if (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded')
    return new NetworkError('rate', 'YouTube says there were too many requests. It will be tried again later.', 60);
  if (reason === 'uploadLimitExceeded')
    return permanent('YouTube says this channel has uploaded as many videos as it may for now. Wait a day, then try again.');
  if (reason === 'youtubeSignupRequired')
    return permanent('This Google account has no YouTube channel yet. Make a channel on YouTube first.');
  if (reason === 'insufficientPermissions' || reason === 'authError' || status === 401)
    return new NetworkError('auth', 'YouTube refused the sign-in or its permissions. Press Reconnect and tick both boxes.');
  if (status === 403 || reason.startsWith('invalid'))
    return permanent(`YouTube refused this.${said ? ` It said: "${said.length > 200 ? said.slice(0, 200) + '...' : said}"` : ''}`);
  return undefined;
}

/** Google's own words go into some messages, so they are cleared of anything private first. */
const scrubbed = (secrets: string[]) => (status: number, data: any) => {
  if (typeof data?.error?.message !== 'string') return classify(status, data);
  return classify(status, {
    ...data,
    error: { ...data.error, message: secrets.reduce((m, x) => (x ? m.split(x).join('[hidden]') : m), data.error.message as string) },
  });
};

type Call = (url: string, o?: Partial<RequestOptions>) => Promise<HttpResult>;
/** A request with the access key. One 401 gets a new key, a second one means the sign-in is over. */
function client(cred: Credentials, fetch: FetchLike): Call {
  for (const k of ['clientId', 'clientSecret', 'refreshToken']) need(cred, k, 'YouTube');
  return async (url, o = {}) => {
    for (let again = false; ; again = true) {
      const token = await accessToken(cred, fetch),
        allow = o.allow ?? [],
        secrets = [token, cred.refreshToken!, cred.clientSecret!, url];
      const r = await request(fetch, url, {
        provider: 'YouTube',
        classify: scrubbed(secrets),
        ...o,
        headers: { ...o.headers, authorization: `Bearer ${token}` },
        secrets,
        allow: again ? allow : [...allow, 401],
      });
      if (r.status !== 401 || again) return r;
      if (r.data?.error?.errors?.[0]?.reason === 'youtubeSignupRequired') throw classify(401, r.data)!;
      dropToken(cred);
    }
  };
}

export interface Channel {
  id: string;
  title: string;
  handle: string;
  uploads: string;
  statistics: any;
}
export async function readChannel(accessKey: string, fetch: FetchLike, parts = 'id,snippet,contentDetails'): Promise<Channel | null> {
  const r = await request(fetch, `${API}/channels?part=${parts}&mine=true`, {
    provider: 'YouTube',
    classify: scrubbed([accessKey]),
    headers: { authorization: `Bearer ${accessKey}` },
    secrets: [accessKey],
  });
  return channelOf(r.data);
}
/** YouTube gives handles in lower case. Capitals make no difference in a handle, so when the channel name is the same word its capitals are shown. */
const handleOf = (title: string, handle: string) => ('@' + title.toLowerCase() === handle.toLowerCase() ? '@' + title : handle);
function channelOf(data: any): Channel | null {
  const x = data?.items?.[0];
  if (!x?.id) return null;
  return {
    id: x.id,
    title: x.snippet?.title ?? '',
    handle: handleOf(x.snippet?.title ?? '', x.snippet?.customUrl ?? ''),
    uploads: x.contentDetails?.relatedPlaylists?.uploads ?? '',
    statistics: x.statistics,
  };
}
/** The channel behind this sign-in must be the one that was confirmed. */
async function ownChannel(call: Call, cred: Credentials): Promise<Channel> {
  const ch = channelOf((await call(`${API}/channels?part=id,snippet,contentDetails&mine=true`)).data);
  if (!ch || ch.id !== cred.channelId)
    throw new NetworkError('auth', 'This sign-in now belongs to another YouTube channel. Press Reconnect and choose the right channel.');
  return ch;
}
const videos = async (call: Call, part: string, ids: string): Promise<any[]> =>
  (await call(`${API}/videos?part=${part}&id=${encodeURIComponent(ids)}`)).data?.items ?? [];

/** The access key is only ever sent to Google's own upload hosts. */
function sessionUrl(value: unknown): string {
  let u: URL | null = null;
  try {
    u = new URL(String(value));
  } catch {
    /* refused below */
  }
  if (
    u?.protocol !== 'https:' ||
    !['www.googleapis.com', 'youtube.googleapis.com'].includes(u.hostname) ||
    !u.pathname.startsWith('/upload/youtube/') ||
    u.username ||
    u.password ||
    u.port
  )
    throw permanent("YouTube gave an upload address that is not Google's. Nothing was sent.");
  return u.href;
}
function parseState(raw: string): State {
  try {
    const s = JSON.parse(raw) as State;
    if (s && typeof s.url === 'string' && s.total > 0) return s;
  } catch {
    /* refused below */
  }
  throw new NetworkError(
    'ambiguous',
    'The saved upload cannot be read. Look on YouTube whether the video is there before sending it again.',
  );
}

function result(cred: Credentials, video: any, privacy?: string): PublishResult {
  if (typeof video?.id !== 'string' || !video.id) throw new NetworkError('ambiguous', 'YouTube answered without a video number.');
  const wrong: string[] = [];
  if (video.snippet?.channelId !== cred.channelId) wrong.push('YouTube did not put the video on the channel you chose.');
  const got = video.status?.privacyStatus;
  if (privacy && got !== privacy) wrong.push(`You asked for ${privacy}, but YouTube says the video is ${got ?? 'of unknown visibility'}.`);
  return {
    remoteId: video.id,
    url: 'https://www.youtube.com/watch?v=' + video.id,
    ...(wrong.length ? { warning: wrong.join(' ') + ' Check the video on YouTube.' } : {}),
  };
}

/** Asks a session how far it is. Never sends a byte of the video. */
async function ask(call: Call, s: State): Promise<{ video: any } | { offset: number; wait: number } | 'expired'> {
  const r = await call(s.url, { method: 'PUT', headers: { 'content-range': `bytes */${s.total}` }, allow: [308, 404] });
  if (r.status === 404) return 'expired';
  if (r.status !== 308) return { video: r.data };
  return { offset: received(r), wait: Number(r.headers.get('retry-after') ?? 0) };
}
/** "bytes=0-999" means 1000 bytes arrived. No Range header means nothing did. */
const received = (r: HttpResult): number => {
  const m = /bytes=0-(\d+)/.exec(r.headers.get('range') ?? '');
  return m ? Number(m[1]) + 1 : 0;
};

/** After an expired session: the newest videos of the channel. Only one certain match counts. */
async function search(call: Call, cred: Credentials, s: State): Promise<any | null> {
  const list = (
    await call(
      `${API}/playlistItems?part=contentDetails&maxResults=50&playlistId=${encodeURIComponent(need(cred, 'uploadsPlaylistId', 'YouTube'))}`,
      { allow: [404] },
    )
  ).data;
  const ids = ((list?.items ?? []) as any[]).map(x => x.contentDetails?.videoId).filter(Boolean);
  if (!ids.length) return null;
  const since = Date.parse(s.startedAt) - 2 * 60_000;
  const same = (await videos(call, 'snippet,status,fileDetails', ids.join(','))).filter(
    v => v.snippet?.title === s.title && Number(v.fileDetails?.fileSize) === s.total && Date.parse(v.snippet?.publishedAt) >= since,
  );
  return same.length === 1 ? same[0] : null;
}

const UNSURE = 'It is not certain that YouTube made the video. Look in YouTube Studio before sending it again.';

/** Sends the rest of the file in pieces and returns the finished video. */
async function send(
  call: Call & { fetch: FetchLike },
  cred: Credentials,
  m: MediaFile,
  s: State,
  up: NonNullable<PublishInput['upload']>,
  resume: boolean,
): Promise<any> {
  const save = () => up.save(JSON.stringify(s));
  const expired = async () => {
    if (!s.expired) {
      s.expired = true;
      save();
    }
    const v = await search(call, cred, s);
    if (v) return v;
    throw new NetworkError('ambiguous', 'The upload session at YouTube has expired. ' + UNSURE);
  };
  let file: Awaited<ReturnType<typeof open>> | undefined,
    refused = false;
  try {
    let offset = s.sent,
      asking = resume,
      failures = 0;
    if (s.expired) return await expired();
    file = await open(m.path);
    for (;;) {
      let r: HttpResult;
      try {
        if (asking) {
          const a = await ask(call, s);
          if (a === 'expired') return await expired();
          if ('video' in a) return a.video;
          asking = false;
          offset = a.offset;
          s.sent = offset;
          if (offset < s.total) s.full = false;
          save();
          if (a.wait > 0) await sleep(Math.min(a.wait, MAX_WAIT_SEC) * 1000);
          if (offset >= s.total) {
            if (++failures > ytLimits.tries) throw new NetworkError('ambiguous', 'YouTube has every byte but does not finish. ' + UNSURE);
            asking = true;
            await sleep(ytLimits.backoffMs * 2 ** (failures - 1));
          }
          continue;
        }
        const end = Math.min(offset + ytLimits.chunk, s.total),
          buf = Buffer.allocUnsafe(end - offset);
        if ((await file.read(buf, 0, buf.length, offset)).bytesRead !== buf.length)
          throw permanent('The video file changed while it was being sent.');
        // Asked first, so that a key that cannot be renewed is not mistaken for a lost last piece.
        await accessToken(cred, call.fetch);
        if (end === s.total && !s.full) {
          s.full = true;
          save();
        }
        if (!up.progress(offset, s.total)) {
          s.full = false;
          save();
          throw new NetworkError('transient', 'The upload was stopped. It goes on from the same place later.');
        }
        refused = false;
        try {
          r = await call(s.url, {
            method: 'PUT',
            headers: { 'content-type': m.mime, 'content-range': `bytes ${offset}-${end - 1}/${s.total}` },
            body: buf,
            timeoutMs: ytLimits.chunkMs,
            allow: [308, 404],
          });
        } catch (e) {
          refused = e instanceof NetworkError && e.kind === 'permanent';
          throw e;
        }
      } catch (e) {
        // A lost connection or a 5xx: ask how far Google got, with growing pauses and not for ever.
        if (!(e instanceof NetworkError) || e.kind !== 'transient' || /was stopped/.test(e.message) || ++failures > ytLimits.tries) throw e;
        await sleep(ytLimits.backoffMs * 2 ** (failures - 1));
        asking = true;
        continue;
      }
      if (r.status === 404) return await expired();
      if (r.status !== 308) return r.data;
      const next = received(r);
      if (next > offset) failures = 0;
      else if (++failures > ytLimits.tries) throw new NetworkError('transient', 'YouTube does not accept the next part of the video.');
      offset = next;
      s.sent = next;
      if (next < s.total) s.full = false;
      else asking = true;
      save();
    }
  } catch (e) {
    // Once every byte may be there, only a clear refusal of those bytes is a safe answer.
    if (s.full && !refused && !(e instanceof NetworkError && e.kind === 'ambiguous'))
      throw new NetworkError('ambiguous', `${(e as Error).message} ${UNSURE}`);
    throw e;
  } finally {
    await file?.close();
  }
}

const WHY: Record<string, string> = {
  conversion: 'YouTube could not convert the file',
  invalidFile: 'the file is not a video YouTube can use',
  emptyFile: 'the file is empty',
  tooSmall: 'the file is too small',
  codec: 'YouTube does not support the video format',
  uploadAborted: 'the upload was not finished',
  copyright: 'of a copyright problem',
  inappropriate: 'YouTube finds the content inappropriate',
  duplicate: 'the channel already has the same video',
  termsOfUse: 'it breaks the terms of use',
  uploaderAccountSuspended: 'the account is suspended',
  length: 'the video is too long',
  claim: 'somebody else claims the content',
  legal: 'of a legal complaint',
  trademark: 'of a trademark complaint',
};
const plain = (r: string | undefined) =>
  r ? (WHY[r] ?? `YouTube gave the reason "${r.replace(/[^\w ]/g, '')}"`) : 'YouTube gave no reason';

export const adapter: Adapter = {
  network: 'youtube',
  async verify(cred, fetch) {
    const ch = await ownChannel(client(cred, fetch), cred);
    return { remoteAccountId: ch.id, handle: ch.handle || ch.title, displayName: ch.title };
  },
  /** Only proves that the sign-in still works. */
  async refresh(cred, fetch) {
    dropToken(cred);
    await accessToken(cred, fetch);
    return null;
  },

  async publish(cred, input, fetch) {
    const o = input.youtube;
    // Never left to YouTube: without a privacy it would publish for everyone.
    if (!o || !YT_PRIVACY.includes(o.privacy)) throw permanent('Choose who may see the video. Nothing was sent.');
    const media = input.media[0];
    if (input.media.length !== 1 || media?.kind !== 'video') throw permanent('YouTube needs exactly one video.');
    const problem = youtubeProblems(o, input.title, input.text)[0];
    if (problem) throw permanent('YouTube: ' + problem.message);
    const up = input.upload ?? { state: null, save() {}, progress: () => true };
    let s = up.state ? parseState(up.state) : null;
    const resume = !!s,
      call = Object.assign(client(cred, fetch), { fetch });
    try {
      await ownChannel(call, cred);
      if (s && s.total !== media.bytes) throw new NetworkError('ambiguous', 'The saved upload belongs to another file. ' + UNSURE);
      if (!s) {
        const r = await call(
          `${UPLOAD}?uploadType=resumable&part=snippet,status,paidProductPlacementDetails&notifySubscribers=${o.notifySubscribers === true}`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json; charset=UTF-8',
              'x-upload-content-length': String(media.bytes),
              'x-upload-content-type': media.mime,
            },
            allow: [200],
            body: JSON.stringify({
              snippet: { title: input.title, description: input.text, tags: o.tags, categoryId: o.categoryId },
              status: { privacyStatus: o.privacy, selfDeclaredMadeForKids: o.madeForKids, containsSyntheticMedia: o.syntheticMedia },
              paidProductPlacementDetails: { hasPaidProductPlacement: o.paidPromotion },
            }),
          },
        );
        s = {
          url: sessionUrl(r.headers.get('location')),
          total: media.bytes,
          title: input.title,
          startedAt: new Date().toISOString(),
          sent: 0,
          full: false,
        };
        up.save(JSON.stringify(s));
        if (!up.progress(0, s.total)) throw new NetworkError('transient', 'The upload was stopped. It goes on from the same place later.');
      }
      sessionUrl(s.url);
    } catch (e) {
      if (s?.full && !(e instanceof NetworkError && e.kind === 'ambiguous'))
        throw new NetworkError('ambiguous', `${(e as Error).message} ${UNSURE}`);
      throw e;
    }
    return result(cred, await send(call, cred, media, s, up, resume), o.privacy);
  },

  async resumeState(cred, raw, fetch, save) {
    const s = parseState(raw),
      call = client(cred, fetch);
    sessionUrl(s.url);
    const a = s.expired ? 'expired' : await ask(call, s);
    if (a === 'expired') {
      if (!s.expired) {
        s.expired = true;
        save?.(JSON.stringify(s));
      }
      const v = await search(call, cred, s);
      return v ? result(cred, v) : null;
    }
    if ('video' in a) return result(cred, a.video);
    if (a.offset >= s.total) return null;
    s.sent = a.offset;
    s.full = false;
    save?.(JSON.stringify(s));
    return 'unfinished';
  },

  async inspect(cred, remoteId, fetch): Promise<RemoteState> {
    const v = (await videos(client(cred, fetch), 'status,processingDetails,snippet', remoteId))[0],
      checkedAt = new Date().toISOString();
    if (!v)
      return {
        state: 'gone',
        privacy: null,
        channelId: null,
        channelTitle: null,
        title: null,
        detail: 'The video can no longer be found on YouTube.',
        checkedAt,
      };
    const up = v.status?.uploadStatus,
      proc = v.processingDetails?.processingStatus;
    const detail =
      up === 'failed'
        ? `The upload failed because ${plain(v.status.failureReason)}.`
        : up === 'rejected'
          ? `YouTube rejected the video because ${plain(v.status.rejectionReason)}.`
          : up === 'deleted'
            ? 'The video was deleted on YouTube.'
            : proc === 'failed' || proc === 'terminated'
              ? 'YouTube could not process the video.'
              : null;
    const privacy = YT_PRIVACY.includes(v.status?.privacyStatus) ? (v.status.privacyStatus as YouTubePrivacy) : null;
    return {
      state: detail ? 'failed' : up === 'processed' ? 'ready' : 'processing',
      privacy,
      channelId: v.snippet?.channelId ?? null,
      channelTitle: v.snippet?.channelTitle ?? null,
      title: v.snippet?.title ?? null,
      detail,
      checkedAt,
    };
  },
  async confirm(cred, remoteId, fetch) {
    return (await videos(client(cred, fetch), 'status', remoteId)).length > 0;
  },
  async postMetrics(cred, remoteId, fetch) {
    const v = (await videos(client(cred, fetch), 'statistics', remoteId))[0];
    if (!v) throw permanent('The video can no longer be found on YouTube.');
    return (
      [
        ['views', 'viewCount'],
        ['likes', 'likeCount'],
        ['comments', 'commentCount'],
      ] as const
    ).flatMap(([name, key]): Metric[] => (v.statistics?.[key] === undefined ? [] : [{ name, value: Number(v.statistics[key]) }]));
  },
  async accountMetrics(cred, fetch) {
    const s = channelOf((await client(cred, fetch)(`${API}/channels?part=statistics&mine=true`)).data)?.statistics;
    return !s || s.hiddenSubscriberCount || s.subscriberCount === undefined
      ? []
      : [{ name: 'followers', value: Number(s.subscriberCount) }];
  },
};
