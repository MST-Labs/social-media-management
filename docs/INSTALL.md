# Installing, updating and removing

## What you need

|         |                                                                    |
| ------- | ------------------------------------------------------------------ |
| System  | Windows 10 or 11, macOS, or Linux                                  |
| Node.js | 26 or newer, from <https://nodejs.org>. Older versions do not work |
| Space   | About 1 GB, plus your own pictures and videos                      |
| Browser | A current Chrome, Edge, Firefox or Safari                          |
| Money   | Nothing. No subscription, no payment card                          |

## First start

- **Windows:** double-click **Start**.
- **macOS and Linux:** run `sh start.sh` in the folder of the app.

The start file checks Node.js, downloads the free building blocks, prepares the screens and opens your browser. Only the first start takes minutes.

The first page asks for a password of at least 12 characters. Nobody can recover it for you. When the page asks for a **setup code**, look in the window where the app was started. It proves that you are at that computer.

## Where your data is

Your data is **not** in the folder of the app. Every user of the computer has an own place:

| System  | Folder                                                  |
| ------- | ------------------------------------------------------- |
| Windows | `%LOCALAPPDATA%\Social Media Management`                |
| macOS   | `~/Library/Application Support/Social Media Management` |
| Linux   | `~/.local/share/social-media-management`                |

Inside are `data` (posts, files, settings) and `backups`. The page **Settings** shows the exact places. To use another place, see [.env.example](../.env.example).

## On your phone

1. On Windows, close the app and start it with **Start for phones on home Wi-Fi**. On macOS and Linux run `SMM_HOST=0.0.0.0 sh start.sh`.
2. If Windows asks about the firewall, allow **private** networks only.
3. Open the address marked _Wi-Fi_ on your phone. The phone must be on the same Wi-Fi.

This connection is not encrypted. Use it at home only, never on public Wi-Fi.

## Backup and restore

|                      | Windows                                           | macOS and Linux                  |
| -------------------- | ------------------------------------------------- | -------------------------------- |
| Make a complete copy | double-click **Back up**                          | `npm run backup`                 |
| Put one back         | close the app, double-click **Put back a backup** | close the app, `npm run restore` |

The app also makes a small copy of the database every day, without pictures. Copy the folder `backups` to another disk now and then.

After a restore the app is paused, everyone is signed out and all AI keys stop, so that nothing is sent twice. Saved sign-ins only work on the computer and for the user that made them. Elsewhere, connect your accounts again.

## Forgotten password

Double-click **Reset password**, or run `npm run password`. This signs out every browser and stops all AI keys.

## Updating

1. Make a backup.
2. Close the app.
3. Download the new version and extract it to a **new** folder.
4. Start the new version. It finds your data by itself and adapts it when needed.
5. When everything works, remove the old folder.

Going back to an older version after an update is only possible with the backup from step 1.

## Removing

Close the app and delete its folder. Your data stays until you delete the folder from the table above as well. First remove your accounts on the page **Social accounts**, and withdraw the keys at the networks themselves.
