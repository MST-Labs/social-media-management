// Makes docs/CONNECTING.md and docs/THIRD-PARTY.md from what the program really contains: npm run docs
// A test compares them, so the guide cannot say something else than the app.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appDir } from '../server/env.ts';
import { CATALOG, type CatalogEntry, CHECKED_ON } from '../server/networks/catalog.ts';

const cell = (s: string) => s.replaceAll('|', '\\|');
const EXTRA: Partial<Record<CatalogEntry['network'], string>> = {
  youtube: `#### Making your Google file, step by step

Google changes its screens now and then. If a name is different, look for the closest one.

1. Open <https://console.cloud.google.com> and sign in with the Google account of your channel. At the top, make a new project. Any name is fine. It is free and needs no payment card.
2. Open **APIs & Services**, then **Library**. Search for **YouTube Data API v3**, open it and press **Enable**.
3. Open **Google Auth Platform** and fill in the first questions: an app name, your own email address, and **External** as the audience.
4. On the page **Audience**, add your own Google address as a **test user**. Without this Google refuses the sign-in.
5. Open **Clients**, press **Create client**, choose **Desktop app** and press **Create**.
6. Download the JSON file. Its name starts with \`client_secret\`. Never share it and never put it in a public folder.
7. In this app: **Social accounts**, **YouTube**, **Connect**. Choose that file there.

While your Google project has the status *Testing*, Google ends the sign-in after 7 days. The app warns you before that and holds posts back until you press **Reconnect**.

The first video on a channel must be **private**. That is a rule of this app, so that a mistake is never public.`,
  facebook: `The key must be the key of the **Page**, not of your person. The app refuses a personal key.`,
};
const block = (e: CatalogEntry) => `<a id="${e.network}"></a>

### ${e.label}

| | |
|---|---|
| Real publishing | ${e.live ? 'Yes, with your own account and keys' : '**No, practice only**'} |
| Works with | ${cell(e.accountType)} |
| Cost at the network | ${cell(e.cost)} |
| Limits of the network | ${cell(e.quota)} |
| Approval by the network | ${cell(e.approval)} |
| Numbers the app can read | ${cell(e.metrics)} |
| Inbox | ${cell(e.inbox)} |
| Official page | <${e.docs}> |
| What was checked | ${cell(e.checked)} |

${e.live && e.setup ? e.setup.map((s, i) => `${i + 1}. ${s}`).join('\n') + '\n' : 'You can plan and practise posts for this network. The app never sends them. Copy the finished text and files to the network yourself.\n'}${EXTRA[e.network] ? `\n${EXTRA[e.network]}\n` : ''}`;

export const connecting = () => `# Connecting your social accounts

<!-- Made by "npm run docs" from server/networks/catalog.ts. Change it there. -->

You connect **your own** accounts with **your own** keys. This project has no shared keys, no server in between and no account of its own at any network.

The facts below were read on the official pages on ${CHECKED_ON}. Networks change prices and rules without notice, so check the official page before you depend on something.

**How well is it tested?** Every network that can really publish was built from its official documentation and is tested automatically against an imitation of that network. Not each of them was tried with a real account. Start with one small post on every network that you connect.

| Network | Real publishing | Cost at the network |
|---|---|---|
${CATALOG.map(e => `| [${e.label}](#${e.network}) | ${e.live ? 'Yes' : 'Practice only'} | ${cell(e.cost)} |`).join('\n')}

## Before you start

1. Open the app and go to **Social accounts**.
2. Press **Connect** next to the network and follow the steps on the screen. They are the same as below.
3. Keys are stored encrypted on your computer. They are never shown again, also not to you.
4. Real publishing stays off until you switch it on in **Settings**.
5. Every post still needs your approval.

## Networks that can really publish

${CATALOG.filter(e => e.live)
  .map(block)
  .join('\n')}
## Networks for practice only

${CATALOG.filter(e => !e.live)
  .map(block)
  .join('\n')}`;

export function thirdParty() {
  const lock = JSON.parse(readFileSync(join(appDir, 'package-lock.json'), 'utf8')) as {
    packages: Record<string, { version: string; license?: string; dev?: boolean; optional?: boolean }>;
  };
  const rows = Object.entries(lock.packages).filter(([k]) => k);
  const groups = new Map<string, string[]>();
  for (const [k, p] of rows) {
    const l = p.license ?? 'Not stated in the package data, see below';
    groups.set(l, [...(groups.get(l) ?? []), `${k.replace(/^.*node_modules\//, '')} ${p.version}${p.dev ? ' (development)' : ''}`]);
  }
  return `# Software by others

<!-- Made by "npm run docs" from package-lock.json. -->

This repository contains no copies of these packages. npm downloads them to your computer at the first start, each under its own licence. The full licence texts are then in \`node_modules\`.

Worth knowing:

- **FFmpeg** (package \`ffmpeg-static\`, GPL-3.0-or-later) makes and changes videos. The app starts it as a separate program.
- **sharp** uses the library **libvips** (LGPL-3.0-or-later) for pictures.
- **parse-cache-control** does not state a licence in its package data. Its own licence file is the BSD licence.

${[...groups]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([l, p]) => `## ${l}\n\n${[...new Set(p)].sort().join(', ')}\n`)
  .join('\n')}`;
}
export const FILES = { 'docs/CONNECTING.md': connecting, 'docs/THIRD-PARTY.md': thirdParty };
if (import.meta.main) for (const [f, make] of Object.entries(FILES)) writeFileSync(join(appDir, f), make());
