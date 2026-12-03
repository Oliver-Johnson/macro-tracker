# Macro Sync Server

Flask-based sync server that keeps a copy of your Macrolog data on a machine you control.

> **Breaking change:** the server now refuses to start without an API key. If you ran it without one before, either set `SYNC_API_KEY` (see below) or start it with `--no-auth` (this computer only).

## Requirements

- Python 3.9+
- The pinned versions of `flask` and `flask-cors` in `requirements.txt`

Install dependencies into a virtual environment (recent Debian, Ubuntu and Homebrew Pythons refuse system-wide `pip install`):

```bash
cd sync-server
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

## Running

1. Make a key (it is printed once and not stored anywhere; copy it):

   ```bash
   cd sync-server
   .venv/bin/python server.py --new-key
   ```

2. Start the server with that key:

   ```bash
   SYNC_API_KEY=<the key> .venv/bin/python server.py
   ```

   It prints the folder it keeps your data in. It runs in that terminal only, so it stops when you close it or reboot; see "Keeping it running" below.

3. In Macrolog, turn on Developer Mode at the bottom of Settings, then enter your server URL and the same key in Settings → Sync Server.

The server listens on port 5001 and on all network interfaces (`0.0.0.0`) by default, so other devices on your network can reach it. Change that with `--host` / `--port` or the `SYNC_HOST` / `SYNC_PORT` environment variables, for example `--host 127.0.0.1` if you only use a tunnel running on the same machine.

If you only ever use the server from the computer it runs on, you can skip the key with `.venv/bin/python server.py --no-auth`. This listens on `127.0.0.1` only (other devices cannot reach it, and `--host` cannot change that) and answers only requests addressed to `127.0.0.1`, `localhost` or `[::1]`, so it cannot be combined with a tunnel or phone access. A key made of only spaces counts as no key.

The server never prints your key. Requests without the right `Authorization: Bearer <key>` header get a 401.

## Which sites can call it

Browsers only let a web page call the server if the server says that page's site is allowed. By default these are `https://macroslog.co.uk`, `https://beta.macroslog.co.uk`, and `localhost` / `127.0.0.1` on any port. To change the list, set `SYNC_ALLOWED_ORIGINS` to a comma-separated list of origins (this replaces the default list, it does not add to it). An entry ending in `:*` means any port. `*` on its own is not accepted and matches no site:

```bash
SYNC_ALLOWED_ORIGINS="https://macroslog.co.uk,http://localhost:*" SYNC_API_KEY=<the key> .venv/bin/python server.py
```

Write requests must be sent as `Content-Type: application/json`; anything else gets a 415.

## What it stores

- `POST /sync/food-log` saves the app's logs, recipes, custom foods and settings to `food_log_export.json`, replacing the previous copy. Files are written readable only by you (mode 0600), and the folder is created with mode 0700 if it does not exist. If the app leaves out (or sends `null` for) fibre, sugar or sodium on an entry the server already has, the stored value is kept; a `0` from the app is kept as `0`.
- `GET /sync/food-log` returns that file. The app uses it to fill in missing fibre, sugar and sodium values.
- `POST /sync/targets` and `GET /sync/targets` store and return the day's targets in `macro_targets.json`. The app applies them when their `date` is today.
- `GET /health` returns `{"status": "ok"}`.

The files live in `~/.claude/garmin-tools/` unless you set `SYNC_DATA_DIR` to another folder (for example when the server runs as a different user or in a container, where `~` is a different place; use a folder that is kept between runs). Move the two files there if you change it, or the server starts from an empty copy. A relative `SYNC_DATA_DIR` is taken from the folder you start the server in, so use a full path. Back this folder up if the data matters to you.

If the saved `food_log_export.json` is damaged (it will not parse), the server refuses uploads with an error (and answers downloads with one) and leaves the file alone; starting or restarting the server does not touch it either; the server's log says which file to look at. Fix or replace it (see below), then sync again.

## Uploads that are too large

Uploads up to 32 MB are accepted. A bigger one is refused, before it is read, with an error that says it was too large and what the limit is; nothing is saved. To change the limit, set `SYNC_MAX_UPLOAD_MB` (megabytes), for example `SYNC_MAX_UPLOAD_MB=64`.

## Backups and restoring one

Before an upload changes `food_log_export.json`, the server saves the previous copy in a `backups` folder next to it (`~/.claude/garmin-tools/backups/` by default) as `food_log_export-<UTC date and time>.json`. It keeps the newest 10, plus the newest one of each of the last 14 days, and deletes the rest, so there are never more than 24 copies. Each is about the size of your data file, so allow up to 24 times that (a few hundred KB each for a year or two of logging; a few MB for very long logs). An upload identical to what is stored makes no backup.

To go back to an earlier copy:

1. Stop the server.
2. Copy the backup you want over the data file, for example `cp ~/.claude/garmin-tools/backups/food_log_export-20261201T093000123456Z.json ~/.claude/garmin-tools/food_log_export.json` (use the folder you set in `SYNC_DATA_DIR`, if any).
3. Start the server again.

The next sync from the app replaces the restored file with the app's data, so restore only to recover what the server held and then use the app's own export or import for the rest.

## Keeping it running

On Linux you can run it as a service so it starts at boot. Save this as `/etc/systemd/system/macrolog-sync.service` (change the user and paths), put `SYNC_API_KEY=<the key>` in `/etc/macrolog-sync.env` (readable only by root), then run `sudo systemctl enable --now macrolog-sync`:

```ini
[Unit]
Description=Macrolog sync server
After=network.target

[Service]
User=youruser
WorkingDirectory=/home/youruser/macro-tracker/sync-server
EnvironmentFile=/etc/macrolog-sync.env
ExecStart=/home/youruser/macro-tracker/sync-server/.venv/bin/python server.py
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

## Error replies

A wrong or missing key gets a 401 with the JSON body `{"error": "Unauthorized"}`. Every other error (400, 403, 404, 405, 413, 415 and 500, including a damaged data file, a full disk or a backup that could not be written) has a short plain-text body saying what happened, and nothing is saved. They are plain text on purpose: Macrolog versions up to December 2026, which stay cached on phones for a long time, show "Synced to server" for any reply to an upload that is JSON other than a 401, but treat a reply that is not JSON as a failed sync.

If the backup copy cannot be written (for example the disk is full), the upload is refused and the current file is left as it was.

## Exposing via tunnel (optional)

Macrolog is served over HTTPS, so browsers block it from calling a plain `http://` server on another machine. Use [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) or a reverse proxy with a certificate to give the server an HTTPS address:

```bash
cloudflared tunnel --url http://localhost:5001
```

The tunnel address is public, so keep your API key secret and do not use `--no-auth` with a tunnel.

To run the tests: `.venv/bin/python -m unittest test_auth` (from the `sync-server` folder).
