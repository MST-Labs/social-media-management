# Questions and problems

## Starting

**"Node.js is missing" or "needs Node.js 26 or newer".** Install the LTS version from <https://nodejs.org>, then start again. If the message stays, restart the computer once.

**The first download fails.** Check your internet connection and start again. In a company network a proxy or virus scanner can block `registry.npmjs.org` or `github.com`.

**"The video tool FFmpeg is missing".** Pictures and texts work, video does not. The tool comes from `github.com`. Delete the folder `node_modules` and start again with a working connection. You can also install FFmpeg yourself and set `FFMPEG_BIN` to its full path.

**"Another program already uses port 4820".** Another copy may still be open. Otherwise make a file `.env` with the line `PORT=4830` in the folder of the app. In Notepad choose _File_, _Save as_, set _Save as type_ to _All files_ and type the name `.env`. Otherwise Notepad makes `.env.txt`, which does not work.

**The page does not open.** Look in the black window for the address, normally <http://127.0.0.1:4820>. The window must stay open.

**It asks for a setup code.** It is in the window where the app was started. This only happens before the first password exists.

## Publishing

**Nothing is sent.** Check in this order: the account does not say _Practice only_; **Settings**, _Real publishing_ is on; publishing is not paused; the post says _Scheduled_; the window of the app is open and the computer is awake.

**"Reconnect" is shown.** The network ended your key or sign-in. Posts for that account wait. Press **Reconnect** and follow the steps. Google ends the sign-in after 7 days while your Google project is in _Testing_.

**"Check on the network" or "not sure".** The connection broke at the moment of sending. The app does not know whether the post arrived and will not send it twice. Look at the network, then tell the app what you see.

**"More than 30 minutes late".** The computer was off or asleep. Choose _Send now_ or a new time.

**The network refused my file.** The message shows the reason of the network. Open the file in the media library and use _Make a copy in another shape_ or _Make a smaller copy_.

**"Limit reached".** The network allows only a number of posts or requests. The app waits and tries again later by itself where that is safe.

## Questions

**Is it really free?** The app is. The networks it really publishes to offer their interface for free at this moment, see [Connecting](CONNECTING.md). X is not free and is therefore not built.

**Who can see my data?** Everyone with access to your user account on the computer, and the networks you publish to. The project gets nothing: the app sends no statistics home.

**Can two people use it on one computer?** Yes, when each has an own Windows, macOS or Linux user. Each gets own data and an own password. Two copies at the same time need two ports, see above.

**Can an AI publish by itself?** No. An assistant can write drafts. Texts written by an AI connection can only be approved by you, in the app.

**Is my key safe?** Keys are encrypted with AES-256-GCM. On Windows the encryption key is tied to your Windows user. On macOS and Linux it is a file that only your user can read, so a program that runs as you could read it too.

Not solved? Open an issue, without keys, passwords or private posts in it.
