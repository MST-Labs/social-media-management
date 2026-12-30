// A pretend Google and YouTube for tests. It never touches the network: it only offers a `fetch`.
// Every value in here is made up.
import { createHash, randomBytes } from 'node:crypto';

export const CLIENT_ID = '000000000000-faketestclient.apps.googleusercontent.com';
export const CLIENT_SECRET = 'FAKE-client-secret-for-tests';
export const SCOPE_UPLOAD = 'https://www.googleapis.com/auth/youtube.upload',
  SCOPE_READ = 'https://www.googleapis.com/auth/youtube.readonly';
/** The file the owner would download from Google, with made-up values. */
export const clientFile = (o: Record<string, unknown> = {}) =>
  JSON.stringify({
    installed: {
      client_id: CLIENT_ID,
      project_id: 'fake-project',
      auth_uri: 'https://accounts.google.com/o/oauth2/auth',
      token_uri: 'https://oauth2.googleapis.com/token',
      client_secret: CLIENT_SECRET,
      redirect_uris: ['http://localhost'],
      ...o,
    },
  });

export type Kind = 'token' | 'revoke' | 'channels' | 'session' | 'chunk' | 'query' | 'videos' | 'playlist';
/** drop = the connection breaks before Google saw the request; lost = Google did the work but the answer never arrived. */
export interface Fault {
  on: Kind;
  how: 'drop' | 'lost' | { status: number; reason?: string; body?: unknown; headers?: Record<string, string> };
  times?: number /** skip this many matching calls first */;
  after?: number /** bytes of a chunk that still arrive */;
  keep?: number;
}
export interface Call {
  kind: Kind;
  method: string;
  url: string;
  headers: Record<string, string>;
  bytes: number;
  body: string;
  status?: number;
}
export interface FakeVideo {
  id: string;
  title: string;
  description: string;
  channelId: string;
  privacy: string;
  size: number;
  publishedAt: string;
  uploadStatus: string;
  processingStatus: string;
  failureReason?: string;
  rejectionReason?: string;
  statistics: Record<string, string>;
  meta: any;
  sha256: string;
}
interface Session {
  meta: any;
  total: number;
  got: number;
  hash: ReturnType<typeof createHash>;
  video?: FakeVideo;
  expired?: boolean;
  notify: string | null;
}

const rnd = (p: string) => p + randomBytes(12).toString('base64url');

export function fakeGoogle() {
  const calls: Call[] = [],
    faults: Fault[] = [],
    sessions = new Map<string, Session>(),
    videos: FakeVideo[] = [];
  const access = new Set<string>(),
    refresh = new Set<string>(),
    codes = new Map<string, { challenge: string; redirect: string }>(),
    revoked: string[] = [];
  const g = {
    calls,
    faults,
    sessions,
    videos,
    revoked,
    access,
    refresh,
    channel: { id: 'UCfake0000000000000000001', title: 'Fake Channel', handle: '@fakechannel', uploads: 'UUfake0000000000000000001' } as {
      id: string;
      title: string;
      handle: string;
      uploads: string;
    } | null,
    scope: `${SCOPE_UPLOAD} ${SCOPE_READ}`,
    giveRefresh: true,
    refreshExpiresIn: undefined as number | undefined,
    accessExpiresIn: 3600,
    /** 'invalid_grant' and friends make every renewal fail. */
    broken: null as string | null,
    subscribers: { subscriberCount: '42', hiddenSubscriberCount: false } as Record<string, unknown>,
    /** Changes what the finished upload reports. */
    result: {} as Partial<FakeVideo>,
    fileDetails: true,
    /** Called when a chunk arrives, before it is answered. A test can wait here. */
    onChunk: null as null | ((n: number) => void | Promise<void>),
    failNext(f: Fault) {
      faults.push({ times: 1, after: 0, ...f });
    },
    of: (kind: Kind) => calls.filter(x => x.kind === kind),
    expireSessions() {
      for (const s of sessions.values()) s.expired = true;
    },
    endAccessTokens() {
      access.clear();
    },
    /** Plays the part of Google's sign-in page: returns the code it would put on the redirect. */
    authorize(url: string) {
      const u = new URL(url),
        code = rnd('code-');
      codes.set(code, { challenge: u.searchParams.get('code_challenge')!, redirect: u.searchParams.get('redirect_uri')! });
      return { code, state: u.searchParams.get('state')!, redirect: u.searchParams.get('redirect_uri')! };
    },
    issue() {
      const r = rnd('1//refresh-'),
        a = rnd('ya29.');
      refresh.add(r);
      access.add(a);
      return { refreshToken: r, accessToken: a };
    },
    /** A video that is already on the channel. */
    addVideo(v: Partial<FakeVideo>) {
      const x: FakeVideo = {
        id: rnd('v').slice(0, 11),
        title: 't',
        description: '',
        channelId: g.channel?.id ?? '',
        privacy: 'private',
        size: 1,
        publishedAt: new Date().toISOString(),
        uploadStatus: 'uploaded',
        processingStatus: 'processing',
        statistics: {},
        meta: {},
        sha256: '',
        ...v,
      };
      videos.unshift(x);
      return x;
    },
    /** YouTube finishes checking. */
    process(uploadStatus = 'processed', processingStatus = 'succeeded') {
      for (const v of videos) {
        v.uploadStatus = uploadStatus;
        v.processingStatus = processingStatus;
      }
    },
    fetch: null as unknown as (url: string, init?: RequestInit) => Promise<Response>,
  };
  const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(data === undefined ? null : JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
  const oops = (status: number, reason?: string) =>
    json(
      {
        error: {
          code: status,
          message: `Fake problem: ${reason ?? status}`,
          errors: reason ? [{ reason, domain: 'youtube', message: `Fake problem: ${reason}` }] : [],
        },
      },
      status,
    );
  const drop = (code = 'ECONNRESET') => Object.assign(new TypeError('fetch failed'), { cause: { code } });
  const resource = (v: FakeVideo, part = '') => ({
    id: v.id,
    snippet: {
      title: v.title,
      description: v.description,
      channelId: v.channelId,
      channelTitle: g.channel?.title,
      publishedAt: v.publishedAt,
    },
    status: { uploadStatus: v.uploadStatus, privacyStatus: v.privacy, failureReason: v.failureReason, rejectionReason: v.rejectionReason },
    processingDetails: { processingStatus: v.processingStatus },
    statistics: v.statistics,
    fileDetails: g.fileDetails && part.includes('fileDetails') ? { fileSize: String(v.size) } : undefined,
  });
  const progress = (s: Session) =>
    s.video ? json(resource(s.video), 201) : new Response(null, { status: 308, headers: s.got ? { range: `bytes=0-${s.got - 1}` } : {} });

  g.fetch = async (url, init = {}) => {
    const u = new URL(url),
      method = init.method ?? 'GET';
    const headers = Object.fromEntries(
      Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]),
    );
    const raw = init.body,
      bytes = raw instanceof Uint8Array ? raw : null,
      text = typeof raw === 'string' ? raw : raw instanceof URLSearchParams ? raw.toString() : '';
    const sid = u.searchParams.get('upload_id');
    const kind: Kind = u.href.startsWith('https://oauth2.googleapis.com/token')
      ? 'token'
      : u.href.startsWith('https://oauth2.googleapis.com/revoke')
        ? 'revoke'
        : u.pathname === '/youtube/v3/channels'
          ? 'channels'
          : u.pathname === '/youtube/v3/videos'
            ? 'videos'
            : u.pathname === '/youtube/v3/playlistItems'
              ? 'playlist'
              : u.pathname === '/upload/youtube/v3/videos' && method === 'POST' && !sid
                ? 'session'
                : sid && method === 'PUT'
                  ? headers['content-range']?.startsWith('bytes */')
                    ? 'query'
                    : 'chunk'
                  : (() => {
                      throw new Error('The fake Google does not know ' + method + ' ' + url);
                    })();
    const call: Call = { kind, method, url, headers, bytes: bytes?.length ?? 0, body: text };
    calls.push(call);
    const answer = (r: Response) => {
      call.status = r.status;
      return r;
    };

    let fault: Fault | undefined;
    for (const f of faults) {
      if (f.on !== kind || !f.times) continue;
      if (f.after) {
        f.after--;
        continue;
      }
      f.times--;
      fault = f;
      break;
    }
    if (kind === 'chunk' && g.onChunk) await g.onChunk(g.of('chunk').length);
    if (fault?.how === 'drop') {
      if (kind === 'chunk' && fault.keep) take(sessions.get(sid!)!, bytes!.subarray(0, fault.keep), headers);
      throw drop();
    }
    if (fault && typeof fault.how === 'object')
      return answer(
        fault.how.body !== undefined || fault.how.headers
          ? json(fault.how.body, fault.how.status, fault.how.headers)
          : oops(fault.how.status, fault.how.reason),
      );
    const reply = await handle();
    if (fault?.how === 'lost') throw drop();
    return answer(reply);

    async function handle(): Promise<Response> {
      if (kind === 'token') {
        const p = new URLSearchParams(text);
        if (p.get('client_id') !== CLIENT_ID || p.get('client_secret') !== CLIENT_SECRET) return json({ error: 'invalid_client' }, 401);
        if (p.get('grant_type') === 'authorization_code') {
          const c = codes.get(p.get('code')!),
            proof = createHash('sha256')
              .update(p.get('code_verifier') ?? '')
              .digest('base64url');
          if (!c || c.challenge !== proof || c.redirect !== p.get('redirect_uri')) return json({ error: 'invalid_grant' }, 400);
          codes.delete(p.get('code')!);
          const t = g.issue();
          return json({
            access_token: t.accessToken,
            expires_in: g.accessExpiresIn,
            scope: g.scope,
            token_type: 'Bearer',
            ...(g.giveRefresh ? { refresh_token: t.refreshToken } : {}),
            ...(g.refreshExpiresIn ? { refresh_token_expires_in: g.refreshExpiresIn } : {}),
          });
        }
        if (g.broken) return json({ error: g.broken, error_description: 'Token has been expired or revoked.' }, 400);
        if (!refresh.has(p.get('refresh_token')!)) return json({ error: 'invalid_grant' }, 400);
        const a = rnd('ya29.');
        access.add(a);
        return json({ access_token: a, expires_in: g.accessExpiresIn, scope: g.scope, token_type: 'Bearer' });
      }
      if (kind === 'revoke') {
        revoked.push(new URLSearchParams(text || u.search).get('token')!);
        return json({});
      }
      if (!access.has((headers.authorization ?? '').replace('Bearer ', ''))) return oops(401, 'authError');
      if (kind === 'channels')
        return json({
          items: g.channel
            ? [
                {
                  id: g.channel.id,
                  snippet: { title: g.channel.title, customUrl: g.channel.handle },
                  contentDetails: { relatedPlaylists: { uploads: g.channel.uploads } },
                  statistics: g.subscribers,
                },
              ]
            : [],
        });
      if (kind === 'videos') {
        const ids = (u.searchParams.get('id') ?? '').split(',');
        return json({ items: videos.filter(v => ids.includes(v.id)).map(v => resource(v, u.searchParams.get('part') ?? '')) });
      }
      if (kind === 'playlist')
        return json({
          items: videos
            .filter(v => v.channelId === g.channel?.id)
            .slice(0, 50)
            .map(v => ({ contentDetails: { videoId: v.id } })),
        });
      if (kind === 'session') {
        const id = rnd('sess'),
          total = Number(headers['x-upload-content-length']);
        sessions.set(id, {
          meta: JSON.parse(text),
          total,
          got: 0,
          hash: createHash('sha256'),
          notify: u.searchParams.get('notifySubscribers'),
        });
        return new Response(null, {
          status: 200,
          headers: { location: `https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=${id}` },
        });
      }
      const s = sessions.get(sid!);
      if (!s || s.expired) return oops(404, 'notFound');
      if (kind === 'chunk' && !s.video) take(s, bytes!, headers);
      return progress(s);
    }
  };

  function take(s: Session, bytes: Uint8Array, headers: Record<string, string>) {
    const start = Number(/^bytes (\d+)-/.exec(headers['content-range']!)![1]);
    if (
      bytes.length % (256 * 1024) &&
      start + bytes.length !== s.total &&
      Number(/-(\d+)\//.exec(headers['content-range']!)![1]) + 1 !== s.total &&
      Number(/-(\d+)\//.exec(headers['content-range']!)![1]) + 1 - start === bytes.length
    )
      throw new Error('A piece must be a multiple of 256 KiB'); // a cut-off piece (keep) is shorter than announced
    if (start !== s.got) return; // a gap or an overlap: nothing of it is accepted
    s.hash.update(bytes);
    s.got += bytes.length;
    if (s.got === s.total)
      s.video = g.addVideo({
        title: s.meta.snippet.title,
        description: s.meta.snippet.description,
        privacy: s.meta.status.privacyStatus,
        size: s.total,
        meta: s.meta,
        sha256: s.hash.copy().digest('hex'),
        ...g.result,
      });
  }
  return g;
}
export type FakeGoogle = ReturnType<typeof fakeGoogle>;
