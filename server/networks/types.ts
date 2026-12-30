// Contract shared by every network adapter. Adapters do not touch the database.
import type { RemoteState, YouTubeOptions } from './youtube-options.ts';
export const NETWORKS = [
  'instagram',
  'facebook',
  'tiktok',
  'youtube',
  'x',
  'linkedin',
  'threads',
  'pinterest',
  'telegram',
  'wordpress',
  'bluesky',
  'mastodon',
  'google_business',
] as const;
export type Network = (typeof NETWORKS)[number];

export type Credentials = Record<string, string>;

export interface MediaFile {
  path: string;
  mime: string;
  kind: 'image' | 'video';
  bytes: number;
  width?: number;
  height?: number;
  durationSec?: number;
  alt: string;
}

export interface PublishInput {
  /** Stable for this post/account pair. Same key on every attempt. Lowercase letters and digits, 26 chars. */
  idempotencyKey: string;
  title: string;
  /** Final text including hashtags. */
  text: string;
  link?: string;
  media: MediaFile[];
  youtube?: YouTubeOptions;
  /** For long uploads. state is what an earlier attempt saved. progress returning false means: stop now. */
  upload?: { state: string | null; save(state: string | null): void; progress(sent: number, total: number): boolean };
}

/** remoteId is whatever the adapter needs to find the post again. */
export interface PublishResult {
  remoteId: string;
  url?: string /** Published, but not as asked. The owner is told. */;
  warning?: string;
}
export interface AccountInfo {
  remoteAccountId: string;
  handle: string;
  displayName: string;
  notes?: string[];
}
export interface Metric {
  name: 'views' | 'likes' | 'comments' | 'shares' | 'quotes' | 'followers';
  value: number;
}
export interface InboxMessage {
  remoteId: string;
  kind: 'comment' | 'dm' | 'mention';
  author: string;
  text: string;
  receivedAt: string;
  url?: string /** opaque data the adapter needs to reply */;
  context: Record<string, string>;
}

/**
 * auth      credentials rejected or expired: stop, tell the owner
 * rate      too many requests: safe to retry after retryAfterSec
 * transient the provider certainly did not create anything: safe to retry
 * ambiguous the post may or may not exist (timeout or dropped connection after sending, 5xx on create): never blindly retry
 * permanent the request is wrong: do not retry
 */
export type FailureKind = 'auth' | 'rate' | 'transient' | 'ambiguous' | 'permanent';
export class NetworkError extends Error {
  kind: FailureKind;
  retryAfterSec?: number;
  constructor(kind: FailureKind, message: string, retryAfterSec?: number) {
    super(message);
    this.name = 'NetworkError';
    this.kind = kind;
    this.retryAfterSec = retryAfterSec;
  }
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface Adapter {
  network: Network;
  /** Read-only check that the credentials work. */
  verify(cred: Credentials, fetch: FetchLike): Promise<AccountInfo>;
  /** Must throw NetworkError on failure. */
  publish(cred: Credentials, input: PublishInput, fetch: FetchLike): Promise<PublishResult>;
  /** Looks for a post by idempotency key after an ambiguous failure. null = definitely not there. Omit when the network cannot answer. */
  findExisting?(cred: Credentials, idempotencyKey: string, fetch: FetchLike): Promise<PublishResult | null>;
  /** True when the provider can still see the post. Omit when the network offers no way to read it back. */
  confirm?(cred: Credentials, remoteId: string, fetch: FetchLike): Promise<boolean>;
  /** Asks about an upload that was interrupted, without sending any byte. null = not certain. */
  resumeState?(
    cred: Credentials,
    state: string,
    fetch: FetchLike,
    save?: (state: string) => void,
  ): Promise<PublishResult | 'unfinished' | null>;
  /** What the network itself says about a published video. */
  inspect?(cred: Credentials, remoteId: string, fetch: FetchLike): Promise<RemoteState>;
  postMetrics?(cred: Credentials, remoteId: string, fetch: FetchLike): Promise<Metric[]>;
  accountMetrics?(cred: Credentials, fetch: FetchLike): Promise<Metric[]>;
  /** Renews a key before it ends. The caller stores the result. null = nothing to change. */
  refresh?(cred: Credentials, fetch: FetchLike): Promise<Credentials | null>;
  /** cursor is stored by the caller and passed back next time. */
  inbox?(cred: Credentials, cursor: string | null, fetch: FetchLike): Promise<{ messages: InboxMessage[]; cursor: string | null }>;
  reply?(
    cred: Credentials,
    context: Record<string, string>,
    text: string,
    idempotencyKey: string,
    fetch: FetchLike,
  ): Promise<PublishResult>;
}
