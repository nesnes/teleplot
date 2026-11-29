# teleplot.fr (V2)

Teleplot V1 was also a website, [teleplot.fr](https://teleplot.fr), whose code lived on its own branch (`online`) as a patched copy of the
V1 server and page. V2's site is the V2 server run in its public mode, from the same code as everything else (`teleplot2`): the
webapp is the same files, the server has options for it, and `deploy/teleplot.fr/` holds what the droplet needs. Decided with the user
2026-11-29: the server chooses each visitor's port, data is accepted from anyone, HTTPS is done by the server itself, no limit on the
number of sessions for now, 6 hours before an abandoned session is closed, deployed by the CI to the V1 droplet (DigitalOcean).

## What a visitor sees

- The page opens on `https://teleplot.fr` and the server gives it a **session**: a UDP port of its own (from 20000-29999). The welcome
  screen says "Your address `teleplot.fr:23456`" with a copy button; the Help's lines and set-up are written for it (Terminal:
  `nc -u -w0 teleplot.fr 23456`, Python `Teleplot(udp=("teleplot.fr", 23456))`, C++ `Teleplot tp(Teleplot::Options().udp("teleplot.fr",
  23456))`); the Sources panel shows the port.
- **The address stays the visitor's**: the page keeps the token of its session (`teleplot.session`, through `host.js`), and gets the
  same port when it comes back (a reload, a lost connection, a laptop that slept, another tab of the same browser, a restart of the
  server). A session that has had no page for 6 hours is closed and its port given to someone else later.
- Serial ports (Web Serial: the site is HTTPS, a secure context), files, the robot sample: as anywhere else.
- **Data is accepted from anyone**: whoever knows the address can send to it (as in V1). Commands of settings and buttons go back to
  the device that sent the telemetry, never elsewhere; the raw `{cmd}` messages of V1 pages (to UDP 47268 of the server) are refused.

## Server: the public mode

Options of [`packages/server/main.js`](../packages/server/main.js) (all of [server.md](server.md) still apply):

| Option | |
| --- | --- |
| `--sessions <from-to>` | A UDP port of this range per visitor, chosen by the server (from a random one on, skipping those another program holds). Without it: one UDP port for every page (`--udp-port`) |
| `--public-host <name>` | The address shown to the visitors (`teleplot.fr`); also an origin accepted for the WebSocket |
| `--session-idle <minutes>` | A session without any page is closed after that long (360) |
| `--session-file <file>` | Sessions written there when the server stops (SIGTERM, SIGINT), read back when it starts: a deploy keeps the visitors' addresses |
| `--tls-cert <file>`, `--tls-key <file>` | HTTPS (and WSS) on `--port`; the certificate with its chain (Let's Encrypt's `fullchain.pem`). Both files are read again every 12 hours: a renewal is taken without a restart |
| `--http-port <port>` | With HTTPS: a plain HTTP port that redirects to it (301) |
| `--acme-webroot <folder>` | With HTTPS: its `.well-known/acme-challenge` is served on the HTTP port, so certbot renews with `--webroot` while the server runs |

How it works ([`packages/server/sessions.js`](../packages/server/sessions.js)):

- A page connects to `/?session=<token>` (`""`: a new one). The server finds its session, or opens one: a free port of the range and
  a relay of its own ([`relay.js`](../packages/server/relay.js), the same as the local server's, with `rawCommands: false`). The hello
  of the relay says `{session: {token, host, udpPort}}`; when every port is taken it says `{session: {error}}` and closes.
- Several pages can share a session (each gets the data); a session is "alone" from the moment its last page left, and closed by a
  sweep every minute once alone for `--session-idle`.
- The token is 18 random bytes (base64url). The session file holds tokens, ports and since when each one is alone.
- Library: `addConnectionTeleplotServer(address, port, {session: token})` asks for it; `connection.session` = `{host, udpPort}` (or
  `{error}`), `connection.sessionToken` is asked for again on every try; `TELEPLOT.connection.onSessionHooks` (the webapp keeps the
  token and sets `teleplotHost.target`, which the Help and the welcome screen read). A server that is not public ignores the token.
- Clients: the C++ and Python clients resolve a host name (`teleplot.fr`) once, when they start (they took IPv4 addresses only); the
  Arduino library's `WiFiUDP` already did.

Tests: [`packages/server/tests/sessions.test.js`](../packages/server/tests/sessions.test.js) (real servers and UDP: ports per visitor,
data kept apart, the token gives the port back, two pages of a session, idle close and the port freed, restart from the session file,
range full, origins, HTTPS with a self-signed certificate, the redirect and the challenge of a renewal), `connection.test.js` (the
library), `help.test.js` (the Help's lines for a session). Checked in a browser with `--sessions`: the address on the welcome screen,
data sent to it, the same port after a reload and after a restart of the server.

## The droplet

[`deploy/teleplot.fr/`](../deploy/teleplot.fr/):

- `teleplot.service`: systemd runs the Linux executable of a release (`teleplot-linux-x64`, the webapp inside) as the user `teleplot`,
  on 443 (HTTPS) and 80 (redirect and renewals) without root (`CAP_NET_BIND_SERVICE`), sessions 20000-29999 written to
  `/var/lib/teleplot/sessions.json`; restarted when it stops; `ProtectSystem=strict`, only `/var/lib/teleplot` writable.
- `setup.sh` (once, as root: `sh setup.sh "<public key of the CI>" [release tag]`): downloads the release's Linux executable and
  checks it runs (nothing is changed otherwise); creates the users `teleplot` and `deploy` (whose sudo is only `systemctl restart /
  is-active teleplot` and its journal); makes the certificate readable by `teleplot` (kept so at each renewal: a certbot deploy hook);
  stops Teleplot V1 (on the droplet it ran under pm2: its processes deleted and the empty list saved, its files kept) and starts V2 at
  once (a few seconds without the site, checked on `https://teleplot.fr/`); then moves the renewals of the certificate to the server:
  V1 renewed with certbot `standalone` between `pm2 stop all` and `pm2 start all`, which cannot work once V2 holds port 80 (and would
  start V1 again): the certificate is renewed once with `--webroot` (which writes the new way in its renewal file), V1's hooks are
  removed, and `certbot renew --dry-run` checks it. ufw is used when it is active (it was not on the droplet).
- `deploy.sh` (by the CI, as `deploy`): the executable in `/opt/teleplot/releases/<tag>`, checked to run there, `current` pointed to
  it, the service restarted, then `https://teleplot.fr/` must answer within 10 s, else the previous release is put back and the log
  printed. The three latest releases are kept.

## CI

Job `deploy` of [`.github/workflows/teleplot-v2.yml`](../.github/workflows/teleplot-v2.yml), after `build` and `executables`:

- runs for a tag `v2.x.y` without suffix, or a run started by hand ("Run workflow") with **deploy** checked (a branch or a beta);
- copies `teleplot-linux-x64` and `deploy.sh` with scp as `deploy`, and runs `deploy.sh`; one deploy at a time (`concurrency`);
- secrets (repository or environment `teleplot.fr`): `DEPLOY_HOST` (the droplet), `DEPLOY_SSH_KEY` (the private key whose public
  half was given to `setup.sh`), `DEPLOY_KNOWN_HOSTS` (`ssh-keyscan <host>`: the CI checks it talks to the droplet). Without them
  it warns and does nothing.

The switch, once (done 2026-11-29 with v2.0.0-beta.27; the droplet: Ubuntu 22.10, x86_64):

1. A key pair for the CI: `ssh-keygen -t ed25519 -f teleplot-deploy -N ""`.
2. On the droplet, as root: the three files of `deploy/teleplot.fr/` (from the branch, with curl), then
   `sh setup.sh "<contents of teleplot-deploy.pub>"`: teleplot.fr is V2 when it ends.
3. In the repository, the three secrets: the next releases are deployed by the CI (or a run started by hand with deploy).

Not done: a limit on the number of sessions, a limit of rate per session (beyond the buffer of a slow page), sessions locked to a
device.

---

[All documentation](README.md) · [Teleplot](../README.md)
