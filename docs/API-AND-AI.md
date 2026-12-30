# AI assistants, scripts and notifications

Make a key in the app: **Connect AI**, _New connection_. It is shown once and starts with `smm_`. _Stop_ ends it at once.

| Permission | Allows                                                                                                   |
| ---------- | -------------------------------------------------------------------------------------------------------- |
| read       | See posts, brands, sources and results                                                                   |
| draft      | Make and change drafts, graphics and draft replies. Never touches a post you approved                    |
| publish    | Put posts that **you** approved on the calendar, move them, take them off                                |
| approve    | Approve posts through REST. Never a post that an AI connection wrote or changed. Not offered through MCP |

A new key gets _read_ and _draft_. A key can be limited to one brand. Connecting accounts, sending replies, settings and keys belong to the owner only.

## AI assistants (MCP)

The page **Connect AI** shows the exact text to copy.

| Program                       | How                                                         | Tested                                              |
| ----------------------------- | ----------------------------------------------------------- | --------------------------------------------------- |
| Claude Desktop                | Starts `server/mcp-stdio.ts` with your key in `SMM_TOKEN`   | With an MCP test program, not inside Claude Desktop |
| Claude Code                   | `claude mcp add --transport http ...` while the app is open | The connection is tested with an MCP test program   |
| Codex                         | A block for its settings file                               | Not tested                                          |
| ChatGPT and Claude on the web | Not possible yet                                            |                                                     |

Then say: "Do the waiting tasks in Social Media Management."

What an assistant reads (posts, comments, articles) goes to the company behind that assistant. Texts by strangers are marked as data, but no protection against hidden instructions is perfect. Give a key only the permissions it needs.

## A model on your own computer

In **Settings** you can choose a free model that runs on this computer, for example with Ollama. The address must be on this computer. Nothing leaves it.

## REST

Address: `http://127.0.0.1:4820/api/v1`, with the header `Authorization: Bearer smm_...`. The full description is made from the code: `/api/v1/openapi.json`. At most 240 requests a minute for each key.

```sh
curl -H "Authorization: Bearer $SMM_TOKEN" http://127.0.0.1:4820/api/v1/brands
```

- Times are in the time zone from Settings, for example `2027-01-05T09:00`.
- `post_approve` needs the `contentHash` of the post you read, so nobody approves a version they have not seen.
- `POST /posts/import` only shows what would happen until you send `save: true`.

## Notifications

On the page **Notifications**. Events: `approval`, `problem`, `published`, `message`, `practice`. A program gets a `POST` with `{"type", "timestamp", "data"}` and the headers of [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks) (`v1`, HMAC-SHA256). There are up to six tries in about six hours. The same `webhook-id` can arrive twice.
