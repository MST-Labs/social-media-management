// What the owner chooses for one YouTube upload. Used by the server, the editor and the approval window, so all three show and check the same thing.
export const YT_PRIVACY = ['private', 'unlisted', 'public'] as const;
export type YouTubePrivacy = (typeof YT_PRIVACY)[number];
export interface YouTubeOptions {
  privacy: YouTubePrivacy;
  categoryId: string;
  tags: string[];
  /** null = not answered yet. The app never answers these three for the owner. */
  madeForKids: boolean | null;
  syntheticMedia: boolean | null;
  paidPromotion: boolean | null;
  notifySubscribers: boolean;
}
/** Private, no message to subscribers, and every legal question still open. */
export const YT_DEFAULTS: YouTubeOptions = {
  privacy: 'private',
  categoryId: '22',
  tags: [],
  madeForKids: null,
  syntheticMedia: null,
  paidPromotion: null,
  notifySubscribers: false,
};
/** Category numbers of YouTube. Not read from the official pages (TRAINING KNOWLEDGE); YouTube refuses a wrong one before anything is uploaded. */
export const YT_CATEGORIES: Record<string, string> = {
  1: 'Film & Animation',
  2: 'Autos & Vehicles',
  10: 'Music',
  15: 'Pets & Animals',
  17: 'Sports',
  19: 'Travel & Events',
  20: 'Gaming',
  22: 'People & Blogs',
  23: 'Comedy',
  24: 'Entertainment',
  25: 'News & Politics',
  26: 'Howto & Style',
  27: 'Education',
  28: 'Science & Technology',
  29: 'Nonprofits & Activism',
};
/** Counted the way the official page describes it: one separator between tags, and two quotation marks around a tag with a space. */
export const tagLength = (tags: string[]): number =>
  tags.reduce((n, t) => n + t.length + (/\s/.test(t) ? 2 : 0), 0) + Math.max(0, tags.length - 1);

export interface YouTubeProblem {
  code: string;
  message: string;
}
/** Limits from https://developers.google.com/youtube/v3/docs/videos, read on 2026-12-29. */
export function youtubeProblems(o: YouTubeOptions, title: string, description: string): YouTubeProblem[] {
  const out: YouTubeProblem[] = [],
    add = (code: string, message: string) => out.push({ code, message });
  if (title.length > 100) add('yt_title', `the title is ${title.length} characters and YouTube allows 100.`);
  if (/[<>]/.test(title)) add('yt_title', 'the title may not contain < or >.');
  if (/[<>]/.test(description)) add('yt_description', 'the description may not contain < or >.');
  if (!YT_PRIVACY.includes(o.privacy)) add('yt_privacy', 'choose who may see the video.');
  if (!YT_CATEGORIES[o.categoryId]) add('yt_category', 'choose a category.');
  if (tagLength(o.tags) > 500) add('yt_tags', `the tags are ${tagLength(o.tags)} characters together and YouTube allows 500.`);
  if (o.tags.some(t => t.length > 100)) add('yt_tags', 'one tag is longer than 100 characters, so YouTube would drop it.');
  if (o.tags.some(t => /[<>",]/.test(t))) add('yt_tags', 'a tag may not contain a comma, a quotation mark, < or >.');
  if (o.madeForKids === null) add('yt_kids', 'answer whether the video is made for children.');
  if (o.syntheticMedia === null) add('yt_ai', 'answer whether the video shows realistic altered or AI-made content.');
  if (o.paidPromotion === null) add('yt_paid', 'answer whether the video contains paid promotion.');
  return out;
}

/** What YouTube itself reports about the video after the upload. */
export interface RemoteState {
  state: 'processing' | 'ready' | 'failed' | 'gone';
  privacy: YouTubePrivacy | null;
  channelId: string | null;
  channelTitle: string | null;
  title: string | null;
  detail: string | null;
  checkedAt: string;
}
export interface GoogleFlowView {
  flow: string;
  status: 'waiting' | 'checking' | 'channel' | 'done' | 'failed';
  url: string | null;
  expiresAt: string;
  channel: { id: string; title: string; handle: string; url: string } | null;
  message: string | null;
}
