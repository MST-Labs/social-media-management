# Social Media Management

A self-hosted social media management platform for content creation, scheduling, publishing, automation and analytics, built to give users control of their accounts and data.

Published by MST-Services. Free software under the [AGPL-3.0-or-later](LICENSE) licence.

![The home page with invented example data](docs/images/home.png)

_All pictures show invented example data._

## What it is

A program that runs on your own computer. You open it in your browser. You write a post once, adapt it for each network, approve it and pick a time. The app sends it with the official interface of each network and your own keys.

- **Your data stays with you.** There is no company server in between, no tracking and no shared account.
- **Nothing goes out by accident.** Real publishing is off until you switch it on, and every post needs your approval. Changing an approved post cancels the approval.
- **You can practise first.** Practice accounts behave like a real network, but never send anything, and are always labelled _Practice only_.
- **No subscription.** The app costs nothing and calls no paid service.

## What works

| Part                                                                                          | Status                                                                                                                         |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Several brands, each with its own accounts, files, voice and posting times                    | Works                                                                                                                          |
| Writing, a separate text per network, previews, checks for length, rights and forbidden words | Works                                                                                                                          |
| Media library, cropping, captions in video, graphics and slideshows from text                 | Works                                                                                                                          |
| Calendar, repeats, free posting times, import from a spreadsheet                              | Works                                                                                                                          |
| Approval with a history of every step                                                         | Works                                                                                                                          |
| Notifications to ntfy, Discord, Slack or your own program                                     | Works, tested with imitation services                                                                                          |
| Real publishing to 8 networks                                                                 | Works with your own keys, see below                                                                                            |
| Reading results and comments                                                                  | Only where the network offers it for free, see [Connecting](docs/CONNECTING.md)                                                |
| Ideas from RSS feeds and Mastodon trends                                                      | Works                                                                                                                          |
| AI team                                                                                       | Optional. Needs your own AI assistant or a free model on your own computer. Without it you get an outline, never invented text |
| Connection for AI assistants (MCP) and a REST interface                                       | Works, see [API and AI](docs/API-AND-AI.md)                                                                                    |
| Backup and restore                                                                            | Works                                                                                                                          |

| Really publishes                                                                                                       | Practice only                                            |
| ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Telegram, Bluesky, Mastodon, WordPress, YouTube, Facebook Pages, Threads (text and links), LinkedIn (your own profile) | Instagram, TikTok, Pinterest, Google Business Profile, X |

**Read this before you depend on it.** The connections are built from the official documentation and are tested automatically against imitations of each network. Not every one was tried with a real account. Start with one small post per network. X stays practice only because it asks money for each post.

The full list, with what is not built, is in [Features](docs/FEATURES.md).

## Install on Windows

You need Windows 10 or 11, about 1 GB of free space and an internet connection. 4 GB of memory is enough for the app itself.

1. Install **Node.js**, the free program that runs this app. Open <https://nodejs.org>, download the version marked **LTS** (26 or newer) and install it with all standard choices.
2. Download this app: press the green **Code** button on this page, then **Download ZIP**. Or take the ZIP file from **Releases**.
3. Right-click the ZIP file, choose **Extract All**, and pick a folder that stays, for example _Documents_.
4. Open that folder and double-click **Start**. Windows may show a blue warning because the file comes from the internet: press **More info**, then **Run anyway**, if you trust this source.
5. The first start takes a few minutes. After that your browser opens by itself.
6. Choose a password and answer three short questions.

Keep the black window open while you use the app. Closing it stops the app, and planned posts wait.

## Install on macOS or Linux

Install Node.js 26 or newer, download this app, open a terminal in its folder and run:

```sh
sh start.sh
```

The tests run on Windows, macOS and Linux. Daily use was only tried on Windows. More detail, updates and removal: [Installing](docs/INSTALL.md).

## Look around first

`npm ci` and then `npm run demo` starts a separate copy with an invented bakery. The password is shown in the window. It never touches your own data.

| Calendar                              | One post                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------ |
| ![Calendar](docs/images/calendar.png) | ![A planned post](docs/images/post.png)                                  |
| **Dark**                              | **Phone**                                                                |
| ![Dark colours](docs/images/dark.png) | <img src="docs/images/phone.png" alt="Home page on a phone" width="260"> |

## Guides

- [Installing, updating and removing](docs/INSTALL.md)
- [Connecting your social accounts](docs/CONNECTING.md)
- [Features and what is not built](docs/FEATURES.md)
- [Questions and problems](docs/TROUBLESHOOTING.md)
- [AI assistants, scripts and notifications](docs/API-AND-AI.md)
- [Running on a server or with Docker](docs/DEPLOYMENT.md)
- [How it is built](docs/ARCHITECTURE.md)
- [Reporting a security problem](SECURITY.md), [Contributing](CONTRIBUTING.md), [Changes](CHANGELOG.md)

## Licence

Copyright (C) 2026 MST-Services. This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License, version 3 or any later version. It comes without any warranty. If you offer a changed version to others over a network, you must offer them its source code too. Software by others: [list](docs/THIRD-PARTY.md).

The names and logos of social networks belong to their owners. This project is not connected to them.
