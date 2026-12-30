# Running day and night

On your own computer the app works only while the computer is awake. For publishing at any hour it needs a computer that is always on. A mini computer at home is enough. A rented server costs money at its provider.

**Status:** the Docker files are written, and the automatic checks build and start them. Long use on a server was not tested.

## Docker

1. Put the project on the server.
2. Run `docker compose up -d --build`.
3. See the setup code with `docker compose logs app`, or set the password at once with `docker compose exec app node server/set-password.ts`.
4. The app answers on `127.0.0.1:4820` of the server only.

The key for the saved sign-ins is made in the volume. Whoever has a copy of the whole volume can read them. To keep the key apart, set `SMM_MASTER_KEY` before the first start, see [.env.example](../.env.example), and keep it in your password manager.

## Reaching it from outside

The safest way is a private network such as WireGuard or Tailscale. Then nothing is open to the internet.

With an own address:

1. Put a proxy with https in front, for example Caddy or nginx. Never open port 4820 itself to the internet.
2. Set `SMM_HOSTS` to your address and `SMM_HTTPS=1`.
3. The proxy must pass on the original `Host` header and send `X-Forwarded-For`.
4. Set `SMM_TRUST_PROXY` to the address the proxy comes from, as the app sees it. Then the limit on wrong passwords counts per visitor. To find it, type a wrong password once through the proxy: History then shows the failed sign-in with that address. With Docker it is usually the address of the Docker network, not `127.0.0.1`. Without this setting a stranger could keep you out by typing wrong passwords. A stranger with very many addresses can still make signing in fail for a while after you mistyped your password yourself. Never set it when there is no proxy.

There is one password and no second factor. Choose a long one.

## One copy only

Never run two copies of the same data. Both would publish. Before you move, turn real publishing off on the old computer.

## Settings

| Setting                   | Meaning                                  |
| ------------------------- | ---------------------------------------- |
| `PORT`                    | Default 4820                             |
| `SMM_HOST`                | `127.0.0.1` (default) or `0.0.0.0`       |
| `SMM_DATA`, `SMM_BACKUPS` | Other folders for data and backups       |
| `SMM_MASTER_KEY`          | Own encryption key, 32 bytes as base64   |
| `SMM_HOSTS`               | Allowed addresses, separated by commas   |
| `SMM_HTTPS`               | `1` when people reach it through https   |
| `SMM_TRUST_PROXY`         | Address of your own proxy                |
| `SMM_TZ`                  | Time zone until one is chosen in the app |
| `SMM_OPEN`                | `1` opens the browser at the start       |
| `FFMPEG_BIN`              | Full path of your own FFmpeg             |
