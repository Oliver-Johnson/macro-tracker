# Macro Sync Server

Flask-based sync server that keeps a copy of your Macrolog data on a machine you control.

> **Breaking change:** the server now refuses to start without an API key. If you ran it without one before, either set `SYNC_API_KEY` (see below) or start it with `--no-auth` (this computer only).

## Requirements

- Python 3.9+
- The pinned versions of `flask` and `flask-cors` in `requirements.txt`

Install dependencies (from inside the `sync-server` folder):

```bash
cd sync-server
pip install -r requirements.txt
```

## Running

1. Make a key (it is printed once and not stored anywhere; copy it):

   ```bash
   python server.py --new-key
   ```

2. Start the server with that key:

   ```bash
   SYNC_API_KEY=<the key> python server.py
   ```

3. In Macrolog, turn on Developer Mode at the bottom of Settings, then enter your server URL and the same key in Settings → Sync Server.

The server listens on port 5001 and on all network interfaces (`0.0.0.0`) by default, so other devices on your network can reach it. Change that with `--host` / `--port` or the `SYNC_HOST` / `SYNC_PORT` environment variables, for example `--host 127.0.0.1` if you only use a tunnel running on the same machine.

If you only ever use the server from the computer it runs on, you can skip the key with `python server.py --no-auth`. This listens on `127.0.0.1` only (other devices cannot reach it, and `--host` cannot change that) and answers only requests addressed to `127.0.0.1`, `localhost` or `[::1]`, so it cannot be combined with a tunnel or phone access. A key made of only spaces counts as no key.

The server never prints your key. Requests without the right `Authorization: Bearer <key>` header get a 401.

## Which sites can call it

Browsers only let a web page call the server if the server says that page's site is allowed. By default these are `https://macroslog.co.uk`, `https://beta.macroslog.co.uk`, and `localhost` / `127.0.0.1` on any port. To change the list, set `SYNC_ALLOWED_ORIGINS` to a comma-separated list of origins (this replaces the default list, it does not add to it). An entry ending in `:*` means any port. `*` on its own is not accepted and matches no site:

```bash
SYNC_ALLOWED_ORIGINS="https://macroslog.co.uk,http://localhost:*" SYNC_API_KEY=<the key> python server.py
```

Write requests must be sent as `Content-Type: application/json`; anything else gets a 415.

## What it stores

- `POST /sync/food-log` saves the app's logs, recipes, custom foods and settings to `~/.claude/garmin-tools/food_log_export.json`, replacing the previous copy. Files are written readable only by you (mode 0600), and the folder is created with mode 0700 if it does not exist. Non-zero fibre, sugar and sodium values already on the server are kept.
- `GET /sync/food-log` returns that file. The app uses it to fill in missing fibre, sugar and sodium values.
- `POST /sync/targets` and `GET /sync/targets` store and return the day's targets in `~/.claude/garmin-tools/macro_targets.json`. The app applies them when their `date` is today.
- `GET /health` returns `{"status": "ok"}`.

## Exposing via tunnel (optional)

Macrolog is served over HTTPS, so browsers block it from calling a plain `http://` server on another machine. Use [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) or a reverse proxy with a certificate to give the server an HTTPS address:

```bash
cloudflared tunnel --url http://localhost:5001
```

The tunnel address is public, so keep your API key secret and do not use `--no-auth` with a tunnel.

To run the tests: `python -m unittest test_auth`.
