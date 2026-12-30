import type { Network } from './types.ts';
// What each network needs. "checked" lists what was read on the official page on that date.
export const CHECKED_ON = '29 December 2026';
// Text and media limits are the app's own pre-checks; recheck them on the official page before a network goes live.
export interface CatalogEntry {
  network: Network;
  label: string;
  live: boolean;
  access: 'open' | 'review' | 'paid' | 'partner';
  accountType: string;
  cost: string;
  quota: string;
  approval: string;
  docs: string;
  checked: string;
  maxText: number;
  count: 'chars' | 'graphemes' | 'emojiBytes';
  needsMedia?: boolean;
  needsVideo?: boolean;
  needsTitle?: boolean;
  maxImages: number;
  video: boolean;
  captionWithMedia?: number;
  maxImageBytes?: number;
  maxVideoBytes?: number;
  mp4Only?: boolean;
  dailyLimit: number;
  ratio: '1:1' | '4:5' | '9:16' | '16:9' | '2:3';
  metrics: string;
  inbox: string;
  fields?: { key: string; label: string; help: string; secret?: boolean; placeholder?: string }[];
  setup?: string[];
}
const M = 'https://developers.facebook.com/documentation/';
export const CATALOG: CatalogEntry[] = [
  {
    network: 'telegram',
    label: 'Telegram',
    live: true,
    access: 'open',
    accountType: 'A channel or group where your bot is an administrator',
    cost: 'Free',
    quota: 'About 1 message per second per chat, 20 per minute in a group; files up to 50 MB',
    approval: 'None',
    docs: 'https://core.telegram.org/bots/api',
    checked: 'Bot API and Bots FAQ',
    maxText: 4096,
    count: 'chars',
    maxImages: 10,
    video: true,
    captionWithMedia: 1024,
    maxImageBytes: 10_000_000,
    maxVideoBytes: 50_000_000,
    dailyLimit: 20,
    ratio: '1:1',
    metrics: 'Subscriber count only. Telegram does not give post views to bots.',
    inbox: 'Private messages people send to your bot',
    fields: [
      { key: 'botToken', label: 'Bot token', help: 'The long code BotFather sends you. It works like a password.', secret: true },
      {
        key: 'chatId',
        label: 'Channel name',
        help: 'Your public channel name with @ in front, or the numeric chat id of a private channel.',
        placeholder: '@yourchannel',
      },
    ],
    setup: [
      'Open Telegram on your phone and search for @BotFather (it has a blue check mark). Tap it, then tap Start.',
      'Type /newbot and send it. Answer the two questions: a name, then a username that ends in "bot".',
      'BotFather replies with a token. Keep it private and paste it into the Bot token field here.',
      'Open your channel, tap its name, then Administrators, then Add Admin. Choose your bot and allow it to post messages.',
      'Type your channel name with @ in the Channel name field and press Check and connect.',
    ],
  },
  {
    network: 'bluesky',
    label: 'Bluesky',
    live: true,
    access: 'open',
    accountType: 'Any Bluesky account',
    cost: 'Free',
    quota: 'Rate limited per account; see the official page',
    approval: 'None',
    docs: 'https://docs.bsky.app/docs/advanced-guides/rate-limits',
    checked: 'Formats and file sizes from the official package; the documentation pages were empty',
    maxText: 300,
    count: 'graphemes',
    maxImages: 4,
    video: true,
    maxImageBytes: 2_000_000,
    maxVideoBytes: 300_000_000,
    mp4Only: true,
    dailyLimit: 20,
    ratio: '1:1',
    metrics: 'Likes, replies, reposts, quotes, followers',
    inbox: 'Replies and mentions',
    fields: [
      { key: 'identifier', label: 'Handle', help: 'Your Bluesky name, without the @.', placeholder: 'yourname.bsky.social' },
      {
        key: 'appPassword',
        label: 'App password',
        help: 'A separate password made only for this app. Never use your normal password.',
        secret: true,
        placeholder: 'xxxx-xxxx-xxxx-xxxx',
      },
    ],
    setup: [
      'Open https://bsky.app/settings/app-passwords in your browser and sign in.',
      'Press Add App Password, type "Social Media Management" as the name and continue.',
      'Copy the password that appears. Bluesky shows it only once.',
      'Paste your handle and that app password here, then press Check and connect.',
    ],
  },
  {
    network: 'mastodon',
    label: 'Mastodon',
    live: true,
    access: 'open',
    accountType: 'Any Mastodon account',
    cost: 'Free',
    quota: 'Set by your server',
    approval: 'None',
    docs: 'https://docs.joinmastodon.org/methods/statuses/',
    checked: 'Statuses API, including duplicate protection',
    maxText: 500,
    count: 'chars',
    maxImages: 4,
    video: true,
    dailyLimit: 20,
    ratio: '1:1',
    metrics: 'Favourites, replies, boosts, followers. Mastodon does not report views.',
    inbox: 'Mentions',
    fields: [
      { key: 'instanceUrl', label: 'Server address', help: 'The website where you signed up.', placeholder: 'https://mastodon.social' },
      { key: 'accessToken', label: 'Access token', help: 'Made in your Mastodon settings under Development.', secret: true },
    ],
    setup: [
      'Sign in to your Mastodon server in a browser. Open Preferences, then Development, then press New application.',
      'Type "Social Media Management" as the name. Tick only: read, write:statuses, write:media.',
      'Press Submit, then open the application you just made and copy "Your access token".',
      'Paste your server address and the token here, then press Check and connect.',
    ],
  },
  {
    network: 'wordpress',
    label: 'WordPress',
    live: true,
    access: 'open',
    accountType: 'A self-hosted WordPress site with a user who may publish',
    cost: 'Free (your site may have hosting costs)',
    quota: 'Set by your site',
    approval: 'None',
    docs: 'https://developer.wordpress.org/rest-api/reference/posts/',
    checked: 'See adapter tests',
    maxText: 100000,
    count: 'chars',
    needsTitle: true,
    maxImages: 1,
    video: false,
    dailyLimit: 10,
    ratio: '16:9',
    metrics: 'Comment count only. WordPress core does not report views.',
    inbox: 'Comments',
    fields: [
      { key: 'siteUrl', label: 'Website address', help: 'The address of your WordPress site.', placeholder: 'https://example.com' },
      { key: 'username', label: 'Username', help: 'Your WordPress username.' },
      {
        key: 'appPassword',
        label: 'Application password',
        help: 'Made in your WordPress profile. Not your normal password.',
        secret: true,
      },
    ],
    setup: [
      'Sign in to your site at your-address/wp-admin. Open Users, then Profile.',
      'Scroll to Application Passwords. Type "Social Media Management" and press Add New Application Password.',
      'Copy the password that appears. It is shown only once.',
      'Fill in the three fields here and press Check and connect.',
    ],
  },
  {
    network: 'instagram',
    label: 'Instagram',
    live: false,
    access: 'review',
    accountType: 'Professional account (Business or Creator)',
    cost: 'Free API',
    quota: '100 API posts per 24 hours according to one part of the official page, 50 according to another',
    approval: 'Meta developer app; app review for accounts you do not own',
    docs: M + 'instagram-platform/content-publishing',
    checked: 'Content publishing page (it contradicts itself on the limit)',
    maxText: 2200,
    count: 'chars',
    needsMedia: true,
    maxImages: 10,
    video: true,
    dailyLimit: 25,
    ratio: '4:5',
    metrics: 'Not built yet',
    inbox: 'Not built yet',
  },
  {
    network: 'facebook',
    label: 'Facebook',
    live: true,
    access: 'review',
    accountType: 'A Page you manage. Personal profiles are not supported by the API',
    cost: 'Free API',
    quota: 'Set by Meta per Page; the exact number is not on the pages that were read',
    approval:
      'A free Meta developer app. Whether posts from an app in development mode are visible to everyone is not stated on the pages that were read, so check your first post while signed out.',
    docs: 'https://developers.facebook.com/docs/pages-api/posts',
    checked:
      'Page posts, photos, feed, videos, keys and error pages. The fields for reactions, comments and followers come from general knowledge.',
    maxText: 63206,
    count: 'chars',
    maxImages: 10,
    video: true,
    maxImageBytes: 10_000_000,
    dailyLimit: 25,
    ratio: '1:1',
    metrics: 'Reactions, comments, shares, followers',
    inbox: 'Not built yet',
    fields: [
      {
        key: 'pageId',
        label: 'Page number',
        help: 'Only digits. On your Page: About, then Page transparency.',
        placeholder: '123456789012345',
      },
      {
        key: 'accessToken',
        label: 'Page key (access token)',
        help: 'The key of the Page itself, not your personal key. It works like a password.',
        secret: true,
      },
    ],
    setup: [
      'You need a free Meta developer account and an app made in your own name at https://developers.facebook.com/apps. This takes a while the first time.',
      'In the app, open the Graph API Explorer and ask for these permissions: pages_show_list, pages_read_engagement, pages_manage_posts, and publish_video if you post video.',
      'Exchange that key for a long-lived key, then ask for the key of your Page (me/accounts). A Page key made this way has no end date.',
      'Fill in the Page number and the Page key here and press Check and connect.',
    ],
  },
  {
    network: 'threads',
    label: 'Threads',
    live: true,
    access: 'review',
    accountType: 'A Threads profile',
    cost: 'Free API',
    quota: '250 posts per 24 hours',
    approval: 'A free Meta developer app. Your own profile can be added as a Threads tester without review.',
    docs: 'https://developers.facebook.com/docs/threads/posts',
    checked: 'Posts, keys, permissions and insights pages',
    maxText: 500,
    count: 'emojiBytes',
    maxImages: 0,
    video: false,
    dailyLimit: 25,
    ratio: '4:5',
    metrics: 'Views, likes, replies, reposts, quotes, followers',
    inbox: 'Not built yet',
    fields: [
      {
        key: 'accessToken',
        label: 'Threads key (access token)',
        help: 'A long-lived key. It lasts 60 days and the app renews it for you while it is open.',
        secret: true,
      },
    ],
    setup: [
      'You need a free Meta developer account and an app for the Threads API in your own name at https://developers.facebook.com/apps.',
      'In the app, open App roles, then Roles, and add your own profile as Threads Tester. Accept the invitation in the settings of Threads.',
      'Make a long-lived key with these permissions: threads_basic, threads_content_publish, threads_manage_insights.',
      'Paste the key here and press Check and connect. Text and links only: Threads takes pictures from public web addresses, which files on your computer do not have.',
    ],
  },
  {
    network: 'tiktok',
    label: 'TikTok',
    live: false,
    access: 'review',
    accountType: 'Any account; it must be private until the app passes the audit',
    cost: 'Free API',
    quota: 'Usually about 15 posts per day per creator; before the audit at most 5 users per day',
    approval: 'Audit required for public posts. TikTok says apps for internal or private use only are not accepted.',
    docs: 'https://developers.tiktok.com/doc/content-sharing-guidelines',
    checked: 'Content sharing guidelines',
    maxText: 2200,
    count: 'chars',
    needsVideo: true,
    maxImages: 0,
    video: true,
    dailyLimit: 10,
    ratio: '9:16',
    metrics: 'Not built yet',
    inbox: 'Not available',
  },
  {
    network: 'youtube',
    label: 'YouTube',
    live: true,
    access: 'review',
    accountType: 'A YouTube channel',
    cost: 'Free API',
    quota: '100 uploads per day for your Google project; other reads use 10,000 units per day',
    approval:
      'None for your own test user. Since 2 November 2026 uploads of an unchecked app are no longer forced to private. While the Google project is in Testing, the sign-in ends after 7 days.',
    docs: 'https://developers.google.com/youtube/v3/docs/videos/insert',
    checked: 'Sign-in, resumable upload, video, quota, error and policy pages, read on 2026-12-29',
    maxText: 5000,
    count: 'chars',
    needsVideo: true,
    needsTitle: true,
    maxImages: 0,
    video: true,
    dailyLimit: 5,
    ratio: '16:9',
    metrics: 'Views, likes, comments, subscribers',
    inbox: 'Not built yet',
    setup: [
      'You need your own free Google project with the "YouTube Data API v3" switched on, and your own Google account added as a test user.',
      'In that project, make a client of the type "Desktop app" and download its file. The name starts with "client_secret".',
      'Give that file to Social Media Management once on this screen. It is kept encrypted on this computer.',
      'Press the button to sign in with Google. Choose your account and your channel, and tick both boxes.',
      'Come back to Social Media Management, check that it shows the right channel, and confirm it.',
    ],
  },
  {
    network: 'linkedin',
    label: 'LinkedIn',
    live: true,
    access: 'review',
    accountType: 'Your own profile. Company pages need extra approval and are not built',
    cost: 'Free API',
    quota: '150 requests per member per day',
    approval: 'A free developer app with the product "Share on LinkedIn"',
    docs: 'https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin',
    checked: 'Share on LinkedIn, Sign in with LinkedIn and key tools pages',
    maxText: 3000,
    count: 'chars',
    maxImages: 1,
    video: true,
    dailyLimit: 10,
    ratio: '1:1',
    metrics: 'None. LinkedIn lets only approved partners read results. You can type the numbers in yourself.',
    inbox: 'Not available',
    fields: [
      {
        key: 'accessToken',
        label: 'LinkedIn key (access token)',
        help: 'Made with the key tool of LinkedIn. It has an end date; the app warns you when it stops working.',
        secret: true,
      },
    ],
    setup: [
      'Make a free app in your own name at https://www.linkedin.com/developers/apps.',
      'In the app, open Products and add "Share on LinkedIn" and "Sign In with LinkedIn using OpenID Connect".',
      'Open https://www.linkedin.com/developers/tools/oauth/token-generator, choose your app, tick openid, profile and w_member_social, and allow it.',
      'Copy the key, paste it here and press Check and connect.',
    ],
  },
  {
    network: 'pinterest',
    label: 'Pinterest',
    live: false,
    access: 'review',
    accountType: 'A Pinterest business account',
    cost: 'Free API',
    quota: 'Not confirmed',
    approval: 'Request trial access first',
    docs: 'https://developers.pinterest.com/docs/getting-started/set-up-app/',
    checked: 'Set up app page',
    maxText: 500,
    count: 'chars',
    needsMedia: true,
    needsTitle: true,
    maxImages: 1,
    video: true,
    dailyLimit: 20,
    ratio: '2:3',
    metrics: 'Not built yet',
    inbox: 'Not available',
  },
  {
    network: 'google_business',
    label: 'Google Business Profile',
    live: false,
    access: 'partner',
    accountType: 'A verified profile that has been active for 60 days or more',
    cost: 'Free API',
    quota: '0 requests until approved, then 300 per minute',
    approval: 'Access request form, plus a website for the business',
    docs: 'https://developers.google.com/my-business/content/prereqs',
    checked: 'Prerequisites page',
    maxText: 1500,
    count: 'chars',
    maxImages: 1,
    video: false,
    dailyLimit: 5,
    ratio: '16:9',
    metrics: 'Not built yet',
    inbox: 'Not built yet',
  },
  {
    network: 'x',
    label: 'X',
    live: false,
    access: 'paid',
    accountType: 'Any X account',
    cost: 'PAID: $0.015 per post, $0.20 per post with a link',
    quota: 'Pay per request, credits bought in advance',
    approval: 'Developer account with a payment card. Not built, because this app only uses free interfaces.',
    docs: 'https://docs.x.com/x-api/getting-started/pricing',
    checked: 'Official pricing page',
    maxText: 280,
    count: 'chars',
    maxImages: 4,
    video: true,
    dailyLimit: 5,
    ratio: '16:9',
    metrics: 'Paid',
    inbox: 'Paid',
  },
];
export const entry = (n: string): CatalogEntry => {
  const e = CATALOG.find(x => x.network === n);
  if (!e) throw new Error('Unknown network ' + n);
  return e;
};
/** Why this network refuses a file, or null. The check before approval and the sending itself use the same rule. */
export function fileProblem(network: string, m: { kind: string; mime: string; bytes: number }): string | null {
  const e = entry(network),
    max = m.kind === 'video' ? e.maxVideoBytes : e.maxImageBytes;
  if (m.kind === 'video' && e.mp4Only && m.mime !== 'video/mp4') return `${e.label} accepts only MP4 video.`;
  return max && m.bytes > max
    ? `${e.label} accepts ${m.kind === 'video' ? 'a video' : 'a picture'} of at most ${max / 1e6} MB, and this one is ${(Math.ceil(m.bytes / 1e5) / 10).toFixed(1)} MB.`
    : null;
}
const seg = new Intl.Segmenter('en', { granularity: 'grapheme' });
/** Threads counts an emoji as its number of UTF-8 bytes. */
const emojiBytes = (s: string) =>
  s.replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\ufe0f]/gu, x =>
    '.'.repeat(new TextEncoder().encode(x).length),
  ).length;
export const textLength = (e: CatalogEntry, s: string) =>
  e.count === 'emojiBytes' ? emojiBytes(s) : e.count === 'graphemes' ? [...seg.segment(s)].length : s.length;
