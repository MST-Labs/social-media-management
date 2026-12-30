# How it is built

## Choices

- **One program, one file.** One Node.js process and one SQLite database (`node:sqlite`, WAL). There is one owner and one
  writer, so a database server, Redis and a separate queue would only make installing harder. The price: it does not grow
  to many users or many servers.
- **No build step for the server.** Node.js runs the TypeScript directly. That is why imports end in `.ts`, types use
  `import type`, and enums and parameter properties are not used.
- **Few dependencies.** Fastify, zod, sharp, FFmpeg, undici, fast-xml-parser, the official MCP SDK, React and Vite.
- **One list of actions.** `server/ops.ts` describes each action once. REST, MCP and the OpenAPI text are made from it, so
  rights, checks and history are the same everywhere.

## Shape

    Browser          --cookie-->  /api/*      \
    Scripts          --Bearer-->  /api/v1/*    >  actions --> SQLite (app.db)
    AI assistants    --Bearer-->  /mcp        /      |        files (media/)
                                                     v
                           worker: publish, confirm, results, inbox, automations
                                                     |
                           networks: practice | telegram | bluesky | mastodon | wordpress |
                                     youtube | facebook | threads | linkedin
                           outbox: ntfy, Discord, Slack, signed webhook

## Where to find what

| Folder             | Contents                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------ |
| `server/`          | The program: `main.ts` starts it, `app.ts` is the web side, `ops.ts` the actions, `publisher.ts` the sending |
| `server/networks/` | One file for each network, and `catalog.ts` with limits, costs and steps                                     |
| `server/agents/`   | The optional AI team                                                                                         |
| `web/`             | The screens (React)                                                                                          |
| `tests/`           | Automatic tests. `tests/browser/` drives a real browser                                                      |
| `scripts/`         | Start file, demo data, generated guides, checks before a release                                             |

## Rules the code must keep

1. A post can be scheduled only if it is approved, and approval is bound to a hash of its content, media, accounts.
   Any edit of the content returns it to Draft. The approver sends the hash of the version that was on the screen; a
   newer version is refused. Connections with only the draft permission cannot touch an approved post.
2. Simulated and live accounts are different modes. Simulated results are stored with `simulated = 1`, never mixed with
   real analytics, and are labelled in the interface.
3. Each post/account pair is one `post_targets` row with a fixed idempotency key. A target is claimed with a lease.
   Before a network call the attempt is recorded. An interrupted or ambiguous attempt becomes `unknown` and is
   checked with the provider or by the owner; it is never blindly retried. An answer from an older attempt cannot
   overwrite a newer one. Anything more than 30 minutes after `due_at` (the approved time, never the time of a
   retry) becomes `missed`. Only the owner gives it a new time. `closed` means the owner decided not to send it.
   A restored backup starts paused, signs everyone out and revokes all keys.
4. "Published" requires an id returned by the provider. Practice results never count when a post also has real accounts.
5. Missing metrics are absent rows, never zero.
6. Credentials are AES-256-GCM encrypted. The key is wrapped with Windows DPAPI, is a file with rights 0600 on other systems,
   or comes from `SMM_MASTER_KEY`. A key that cannot be opened is set aside, never overwritten.
7. Outbound URLs chosen by a user pass an SSRF guard that blocks private addresses, once before the request and once at
   the moment of connecting (`publicLookup`), so a changing DNS answer does not get through.
8. Token permissions: read, draft, approve, publish. New tokens get read + draft only.
9. Each post of a repeat plans its successor once (`spawned`). The editor sends only the fields that were changed.
10. Notifications are written to `hook_sends` first and sent by a separate loop, so a slow receiver never delays a post.
    They hold short facts only. The address is encrypted and never shown again. A receiver can get a message twice.
11. Importing a spreadsheet makes drafts, all or none. It never approves.
12. The link page is one file without scripts. The app only makes it; the owner puts it online.
13. `remote_account_id` must be unique across servers: networks with many servers put the host in it (WordPress, Mastodon).
14. File limits live in `networks/catalog.ts` (`fileProblem`). The check before approval and the adapter use the same rule.
15. Webhooks for programs keep their order: nothing is sent while the oldest one waits for a new try.
16. Do not build into `web/dist` while the app runs. The start file builds before it starts the app.
17. No paid service can be called. X (paid per request) has no live adapter.
18. YouTube sign-in (`google.ts`): a one-time listener on 127.0.0.1 with a random port, state and PKCE, two permissions
    (upload, read only). Nothing is stored before the owner confirms the channel. The client file and the sign-in go into
    the vault; access keys live in memory only and are sent only to Google hosts. Removing the account withdraws the
    permission at Google and deletes the numbers that came from YouTube.
19. A YouTube upload always states its privacy, because a missing one means public at YouTube. The first real upload of a
    channel must be private and without a message to subscribers (`yt_first_private`). `publishAt` is never sent.
20. One upload session per post. Its address is sealed and stored before the first byte, and every restart asks that
    session how far it is. An ended session is never replaced automatically; only the owner can start again.
21. Uploads run in their own loop, so a long video never delays other posts. An ended Google sign-in holds the posts and
    shows Reconnect; nothing is retried until then, and the 30 minute rule of point 3 still applies. Two exceptions: a
    video that was on time and only waits for the one before it is not late (`noteQueue`), and an upload that already
    began may be finished for 24 hours. After a restart it goes on at once (`releaseUploads`).
22. "Published" means that YouTube gave a video number. Whether the video is ready, its privacy and its channel are read
    back afterwards and shown apart from that. YouTube's rules allow keeping read data for 30 days, so a video is looked at
    again every 25 days, and the data is dropped after 29 days without a working sign-in (`dropStale`).
23. A Google permission that is not used (another choice, too late, cancelled) is given back, unless another channel here
    uses the same Google file. When that is not possible the owner is told.
24. An account is known by its permanent number, never by its name. "Check now" takes over a new name or handle, and
    nothing that must stay the same (approval, proof of the first private video) may depend on them.
25. The first password needs the setup code from the start window. A loopback address proves nothing behind a proxy.
26. Text of strangers is cut before a pattern runs over it, and patterns may not overlap themselves.
27. Files are recognised by their first bytes. FFmpeg never sees anything but MP4, MOV and WebM, and may only read files.
28. Every action with data takes a brand or an id and checks it with `guard` or `brandOf`. The test "a connection for one
    brand gets nothing of another brand" walks through all of them, also through new ones.

## Runtime AI team

Social Media Manager plus seven specialists. Every step has a schema for input and output, a list of allowed tools and a
stored history. Three engines can do a step:

- `rules`: deterministic code (research scoring, compliance checks, scheduling, statistics). Free, always available.
- `assistant`: the step waits in a queue, and an AI assistant the owner already uses picks it up
  through MCP. No API key and no unattended use of a subscription.
- `local`: an OpenAI-compatible model on this computer only (loopback addresses), off by default.

The copywriting step never pretends: without an AI engine it produces a clearly labelled template outline.
