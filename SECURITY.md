# Reporting a security problem

Please do not open a public issue for a security problem.

1. Open the **Security** tab of this repository and press **Report a vulnerability**. Only the maintainers can read it.
2. Write what you did, what happened and which version you use (page **Settings**, _About_).
3. Leave out real passwords, keys and private posts.

This is a small project without a guaranteed response time. We try to answer within a week, and to publish a fix before the details. We are happy to name you in the release notes if you want that.

Only the newest version gets security fixes.

## What counts

- Reading or changing data without the password, or with a key that has no right to it.
- A connection for one brand that reaches another brand.
- Publishing without approval.
- Leaking saved keys, or reaching other computers in the network through the app.

## Known limits

- One owner with one password. No second factor.
- _Start for phones on home Wi-Fi_ uses http without encryption.
- Programs that run as the same user on the computer can read the data. That is also true for the key file on macOS and Linux.
- Browsers share cookies between all programs on the same computer address, also on other ports. Do not open unknown local websites while you are signed in.
- FFmpeg is downloaded from the GitHub releases of the `ffmpeg-static` package during installation. That package does not check a checksum. Set `FFMPEG_BIN` to use your own copy.
- FFmpeg and sharp read files that you add. Keep the app up to date and add only files from people you trust.
- Hidden instructions in comments or articles can mislead an AI assistant. It can never approve its own texts or send replies.
