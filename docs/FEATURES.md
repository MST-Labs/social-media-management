# Features and what is not built

**Works** means that it is built and covered by automatic tests. **Your own keys** means that the network side was only tested against an imitation, unless it says otherwise.

| Part                                                                                  | Status                                   | Good to know                                                                                                            |
| ------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Sign-in with one password                                                             | Works                                    | One owner per installation. No separate logins for colleagues                                                           |
| Several brands                                                                        | Works                                    | Accounts, files, posts and keys of one brand never mix with another one                                                 |
| Writing and a separate text per network                                               | Works                                    | A draft is kept in the browser until you save it                                                                        |
| Checks before approval                                                                | Works                                    | Length, file type and size, rights, forbidden words                                              |
| Approval                                                                              | Works                                    | Tied to the exact content. Any change needs a new approval                                                              |
| Calendar, moving posts, posting times, repeats                                        | Works                                    |                                                                                                                         |
| Import from a spreadsheet (CSV)                                                       | Works                                    | Makes drafts only. A date that can be read in two ways, such as 03/04/2027, is refused                                                           |
| Media library, new shapes, smaller files                                              | Works                                    | Originals are never changed                                                                                             |
| Graphics and slideshows from text, captions in video                                  | Works                                    | Made by fixed designs, not by an AI image model                                                                         |
| Practice accounts for 13 networks                                                     | Works                                    | Always labelled. Never counted as real results                                                                          |
| Publishing: Telegram, Bluesky, Mastodon, WordPress, Facebook Pages, Threads, LinkedIn | Your own keys                            | Threads: text and links. LinkedIn: your own profile, not company pages                                                  |
| Publishing: YouTube                                                                   | Your own keys                            | An upload goes on after an interruption. One real private upload was done with this code before the release             |
| Publishing: Instagram, TikTok, Pinterest, Google Business Profile, X                  | **Practice only**                        | Needs a review by the network or payment                                                                                |
| Results                                                                               | Where the network gives numbers for free | A missing number is shown as missing, never as zero                                                                     |
| Inbox and replies                                                                     | Your own keys, some networks             | You send every reply yourself                                                                                           |
| Ideas from RSS and Mastodon trends                                                    | Works                                    | Facts and assumptions are kept apart                                                                                    |
| AI team                                                                               | Optional                                 | Uses your own assistant through MCP, or a model on this computer. Tested with an imitation, so judge the texts yourself |
| Automations                                                                           | Works                                    | They prepare. They never approve or publish by themselves                                                               |
| Notifications                                                                         | Your own address                         | ntfy, Discord, Slack or a signed webhook                                                                                |
| Link page                                                                             | Works                                    | The app makes one file. You put it online yourself                                                                      |
| REST and MCP                                                                          | Works                                    | See [API and AI](API-AND-AI.md)                                                                                         |
| Backup                                                                                | Works                                    | Restoring is done outside the browser on purpose                                                                        |

## Not built

- Separate users with their own rights.
- An app for the phone. The website works on a phone.
- Publishing while the computer is off or asleep. Planned posts that are more than 30 minutes late are held back and you decide.
- Translations. The app is in English.
- Signing in from ChatGPT or Claude on the web, which needs a public address and OAuth.
