# Connecting your social accounts

<!-- Made by "npm run docs" from server/networks/catalog.ts. Change it there. -->

You connect **your own** accounts with **your own** keys. This project has no shared keys, no server in between and no account of its own at any network.

The facts below were read on the official pages on 29 December 2026. Networks change prices and rules without notice, so check the official page before you depend on something.

**How well is it tested?** Every network that can really publish was built from its official documentation and is tested automatically against an imitation of that network. Not each of them was tried with a real account. Start with one small post on every network that you connect.

| Network | Real publishing | Cost at the network |
|---|---|---|
| [Telegram](#telegram) | Yes | Free |
| [Bluesky](#bluesky) | Yes | Free |
| [Mastodon](#mastodon) | Yes | Free |
| [WordPress](#wordpress) | Yes | Free (your site may have hosting costs) |
| [Instagram](#instagram) | Practice only | Free API |
| [Facebook](#facebook) | Yes | Free API |
| [Threads](#threads) | Yes | Free API |
| [TikTok](#tiktok) | Practice only | Free API |
| [YouTube](#youtube) | Yes | Free API |
| [LinkedIn](#linkedin) | Yes | Free API |
| [Pinterest](#pinterest) | Practice only | Free API |
| [Google Business Profile](#google_business) | Practice only | Free API |
| [X](#x) | Practice only | PAID: $0.015 per post, $0.20 per post with a link |

## Before you start

1. Open the app and go to **Social accounts**.
2. Press **Connect** next to the network and follow the steps on the screen. They are the same as below.
3. Keys are stored encrypted on your computer. They are never shown again, also not to you.
4. Real publishing stays off until you switch it on in **Settings**.
5. Every post still needs your approval.

## Networks that can really publish

<a id="telegram"></a>

### Telegram

| | |
|---|---|
| Real publishing | Yes, with your own account and keys |
| Works with | A channel or group where your bot is an administrator |
| Cost at the network | Free |
| Limits of the network | About 1 message per second per chat, 20 per minute in a group; files up to 50 MB |
| Approval by the network | None |
| Numbers the app can read | Subscriber count only. Telegram does not give post views to bots. |
| Inbox | Private messages people send to your bot |
| Official page | <https://core.telegram.org/bots/api> |
| What was checked | Bot API and Bots FAQ |

1. Open Telegram on your phone and search for @BotFather (it has a blue check mark). Tap it, then tap Start.
2. Type /newbot and send it. Answer the two questions: a name, then a username that ends in "bot".
3. BotFather replies with a token. Keep it private and paste it into the Bot token field here.
4. Open your channel, tap its name, then Administrators, then Add Admin. Choose your bot and allow it to post messages.
5. Type your channel name with @ in the Channel name field and press Check and connect.

<a id="bluesky"></a>

### Bluesky

| | |
|---|---|
| Real publishing | Yes, with your own account and keys |
| Works with | Any Bluesky account |
| Cost at the network | Free |
| Limits of the network | Rate limited per account; see the official page |
| Approval by the network | None |
| Numbers the app can read | Likes, replies, reposts, quotes, followers |
| Inbox | Replies and mentions |
| Official page | <https://docs.bsky.app/docs/advanced-guides/rate-limits> |
| What was checked | Formats and file sizes from the official package; the documentation pages were empty |

1. Open https://bsky.app/settings/app-passwords in your browser and sign in.
2. Press Add App Password, type "Social Media Management" as the name and continue.
3. Copy the password that appears. Bluesky shows it only once.
4. Paste your handle and that app password here, then press Check and connect.

<a id="mastodon"></a>

### Mastodon

| | |
|---|---|
| Real publishing | Yes, with your own account and keys |
| Works with | Any Mastodon account |
| Cost at the network | Free |
| Limits of the network | Set by your server |
| Approval by the network | None |
| Numbers the app can read | Favourites, replies, boosts, followers. Mastodon does not report views. |
| Inbox | Mentions |
| Official page | <https://docs.joinmastodon.org/methods/statuses/> |
| What was checked | Statuses API, including duplicate protection |

1. Sign in to your Mastodon server in a browser. Open Preferences, then Development, then press New application.
2. Type "Social Media Management" as the name. Tick only: read, write:statuses, write:media.
3. Press Submit, then open the application you just made and copy "Your access token".
4. Paste your server address and the token here, then press Check and connect.

<a id="wordpress"></a>

### WordPress

| | |
|---|---|
| Real publishing | Yes, with your own account and keys |
| Works with | A self-hosted WordPress site with a user who may publish |
| Cost at the network | Free (your site may have hosting costs) |
| Limits of the network | Set by your site |
| Approval by the network | None |
| Numbers the app can read | Comment count only. WordPress core does not report views. |
| Inbox | Comments |
| Official page | <https://developer.wordpress.org/rest-api/reference/posts/> |
| What was checked | See adapter tests |

1. Sign in to your site at your-address/wp-admin. Open Users, then Profile.
2. Scroll to Application Passwords. Type "Social Media Management" and press Add New Application Password.
3. Copy the password that appears. It is shown only once.
4. Fill in the three fields here and press Check and connect.

<a id="facebook"></a>

### Facebook

| | |
|---|---|
| Real publishing | Yes, with your own account and keys |
| Works with | A Page you manage. Personal profiles are not supported by the API |
| Cost at the network | Free API |
| Limits of the network | Set by Meta per Page; the exact number is not on the pages that were read |
| Approval by the network | A free Meta developer app. Whether posts from an app in development mode are visible to everyone is not stated on the pages that were read, so check your first post while signed out. |
| Numbers the app can read | Reactions, comments, shares, followers |
| Inbox | Not built yet |
| Official page | <https://developers.facebook.com/docs/pages-api/posts> |
| What was checked | Page posts, photos, feed, videos, keys and error pages. The fields for reactions, comments and followers come from general knowledge. |

1. You need a free Meta developer account and an app made in your own name at https://developers.facebook.com/apps. This takes a while the first time.
2. In the app, open the Graph API Explorer and ask for these permissions: pages_show_list, pages_read_engagement, pages_manage_posts, and publish_video if you post video.
3. Exchange that key for a long-lived key, then ask for the key of your Page (me/accounts). A Page key made this way has no end date.
4. Fill in the Page number and the Page key here and press Check and connect.

The key must be the key of the **Page**, not of your person. The app refuses a personal key.

<a id="threads"></a>

### Threads

| | |
|---|---|
| Real publishing | Yes, with your own account and keys |
| Works with | A Threads profile |
| Cost at the network | Free API |
| Limits of the network | 250 posts per 24 hours |
| Approval by the network | A free Meta developer app. Your own profile can be added as a Threads tester without review. |
| Numbers the app can read | Views, likes, replies, reposts, quotes, followers |
| Inbox | Not built yet |
| Official page | <https://developers.facebook.com/docs/threads/posts> |
| What was checked | Posts, keys, permissions and insights pages |

1. You need a free Meta developer account and an app for the Threads API in your own name at https://developers.facebook.com/apps.
2. In the app, open App roles, then Roles, and add your own profile as Threads Tester. Accept the invitation in the settings of Threads.
3. Make a long-lived key with these permissions: threads_basic, threads_content_publish, threads_manage_insights.
4. Paste the key here and press Check and connect. Text and links only: Threads takes pictures from public web addresses, which files on your computer do not have.

<a id="youtube"></a>

### YouTube

| | |
|---|---|
| Real publishing | Yes, with your own account and keys |
| Works with | A YouTube channel |
| Cost at the network | Free API |
| Limits of the network | 100 uploads per day for your Google project; other reads use 10,000 units per day |
| Approval by the network | None for your own test user. Since 2 November 2026 uploads of an unchecked app are no longer forced to private. While the Google project is in Testing, the sign-in ends after 7 days. |
| Numbers the app can read | Views, likes, comments, subscribers |
| Inbox | Not built yet |
| Official page | <https://developers.google.com/youtube/v3/docs/videos/insert> |
| What was checked | Sign-in, resumable upload, video, quota, error and policy pages, read on 2026-12-29 |

1. You need your own free Google project with the "YouTube Data API v3" switched on, and your own Google account added as a test user.
2. In that project, make a client of the type "Desktop app" and download its file. The name starts with "client_secret".
3. Give that file to Social Media Management once on this screen. It is kept encrypted on this computer.
4. Press the button to sign in with Google. Choose your account and your channel, and tick both boxes.
5. Come back to Social Media Management, check that it shows the right channel, and confirm it.

#### Making your Google file, step by step

Google changes its screens now and then. If a name is different, look for the closest one.

1. Open <https://console.cloud.google.com> and sign in with the Google account of your channel. At the top, make a new project. Any name is fine. It is free and needs no payment card.
2. Open **APIs & Services**, then **Library**. Search for **YouTube Data API v3**, open it and press **Enable**.
3. Open **Google Auth Platform** and fill in the first questions: an app name, your own email address, and **External** as the audience.
4. On the page **Audience**, add your own Google address as a **test user**. Without this Google refuses the sign-in.
5. Open **Clients**, press **Create client**, choose **Desktop app** and press **Create**.
6. Download the JSON file. Its name starts with `client_secret`. Never share it and never put it in a public folder.
7. In this app: **Social accounts**, **YouTube**, **Connect**. Choose that file there.

While your Google project has the status *Testing*, Google ends the sign-in after 7 days. The app warns you before that and holds posts back until you press **Reconnect**.

The first video on a channel must be **private**. That is a rule of this app, so that a mistake is never public.

<a id="linkedin"></a>

### LinkedIn

| | |
|---|---|
| Real publishing | Yes, with your own account and keys |
| Works with | Your own profile. Company pages need extra approval and are not built |
| Cost at the network | Free API |
| Limits of the network | 150 requests per member per day |
| Approval by the network | A free developer app with the product "Share on LinkedIn" |
| Numbers the app can read | None. LinkedIn lets only approved partners read results. You can type the numbers in yourself. |
| Inbox | Not available |
| Official page | <https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin> |
| What was checked | Share on LinkedIn, Sign in with LinkedIn and key tools pages |

1. Make a free app in your own name at https://www.linkedin.com/developers/apps.
2. In the app, open Products and add "Share on LinkedIn" and "Sign In with LinkedIn using OpenID Connect".
3. Open https://www.linkedin.com/developers/tools/oauth/token-generator, choose your app, tick openid, profile and w_member_social, and allow it.
4. Copy the key, paste it here and press Check and connect.

## Networks for practice only

<a id="instagram"></a>

### Instagram

| | |
|---|---|
| Real publishing | **No, practice only** |
| Works with | Professional account (Business or Creator) |
| Cost at the network | Free API |
| Limits of the network | 100 API posts per 24 hours according to one part of the official page, 50 according to another |
| Approval by the network | Meta developer app; app review for accounts you do not own |
| Numbers the app can read | Not built yet |
| Inbox | Not built yet |
| Official page | <https://developers.facebook.com/documentation/instagram-platform/content-publishing> |
| What was checked | Content publishing page (it contradicts itself on the limit) |

You can plan and practise posts for this network. The app never sends them. Copy the finished text and files to the network yourself.

<a id="tiktok"></a>

### TikTok

| | |
|---|---|
| Real publishing | **No, practice only** |
| Works with | Any account; it must be private until the app passes the audit |
| Cost at the network | Free API |
| Limits of the network | Usually about 15 posts per day per creator; before the audit at most 5 users per day |
| Approval by the network | Audit required for public posts. TikTok says apps for internal or private use only are not accepted. |
| Numbers the app can read | Not built yet |
| Inbox | Not available |
| Official page | <https://developers.tiktok.com/doc/content-sharing-guidelines> |
| What was checked | Content sharing guidelines |

You can plan and practise posts for this network. The app never sends them. Copy the finished text and files to the network yourself.

<a id="pinterest"></a>

### Pinterest

| | |
|---|---|
| Real publishing | **No, practice only** |
| Works with | A Pinterest business account |
| Cost at the network | Free API |
| Limits of the network | Not confirmed |
| Approval by the network | Request trial access first |
| Numbers the app can read | Not built yet |
| Inbox | Not available |
| Official page | <https://developers.pinterest.com/docs/getting-started/set-up-app/> |
| What was checked | Set up app page |

You can plan and practise posts for this network. The app never sends them. Copy the finished text and files to the network yourself.

<a id="google_business"></a>

### Google Business Profile

| | |
|---|---|
| Real publishing | **No, practice only** |
| Works with | A verified profile that has been active for 60 days or more |
| Cost at the network | Free API |
| Limits of the network | 0 requests until approved, then 300 per minute |
| Approval by the network | Access request form, plus a website for the business |
| Numbers the app can read | Not built yet |
| Inbox | Not built yet |
| Official page | <https://developers.google.com/my-business/content/prereqs> |
| What was checked | Prerequisites page |

You can plan and practise posts for this network. The app never sends them. Copy the finished text and files to the network yourself.

<a id="x"></a>

### X

| | |
|---|---|
| Real publishing | **No, practice only** |
| Works with | Any X account |
| Cost at the network | PAID: $0.015 per post, $0.20 per post with a link |
| Limits of the network | Pay per request, credits bought in advance |
| Approval by the network | Developer account with a payment card. Not built, because this app only uses free interfaces. |
| Numbers the app can read | Paid |
| Inbox | Paid |
| Official page | <https://docs.x.com/x-api/getting-started/pricing> |
| What was checked | Official pricing page |

You can plan and practise posts for this network. The app never sends them. Copy the finished text and files to the network yourself.
