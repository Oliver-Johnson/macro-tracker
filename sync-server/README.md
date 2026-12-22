# Macro Sync Server

Flask-based sync server that keeps your Macrolog data on a machine you control and syncs it between your devices.

> **Breaking change:** the server now refuses to start without an API key. If you already run it without one, after updating:
>
> 1. Install the pinned packages: `cd sync-server` then `pip install -r requirements.txt`
> 2. Make a key: `python server.py --new-key` (it prints the key once; copy it)
> 3. Start the server with it: `SYNC_API_KEY=<the key> python server.py`
> 4. Enter the same key in Macrolog under Settings → Sync Server **on every device that syncs**. A device without it shows "the server needs an API key" and stops syncing until you enter it; what it logged meanwhile stays on the device and is sent once the key is in.
>
> Or, only if you use the server from the computer it runs on: start it with `python server.py --no-auth`, which answers only the app on that same computer, at `http://localhost:5001` or `http://127.0.0.1:5001` (no phone, no tunnel).
>
> Your data and sync history are kept: devices carry on syncing as before once they have the key. From the next sync, the data file and new backups are readable only by the user running the server.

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

Everything the app syncs is kept in `food_log_export.json`: food logs and notes, recipes, custom foods, settings, daily targets, weight, water, exercise and fasting. Sync is two-way: each device sends its changes and gets back what the other devices (or a script editing the file) changed, so every device that syncs with the server shares one log. Files are written readable only by you (mode 0600), and the folder and its `backups/` folder are created with mode 0700 if they do not exist.

The files live in `~/.claude/garmin-tools/` unless you set `SYNC_DATA_DIR` to another folder (for example when the server runs as a different user or in a container, where `~` is a different place; use a folder that is kept between runs). Move the files there if you change it, or the server starts from an empty copy. A relative `SYNC_DATA_DIR` is taken from the folder you start the server in, so use a full path. Back this folder up if the data matters to you.

Every route below needs the key (see Running above; with `--no-auth`, only requests to this computer are answered), and every write must be sent as JSON.

- `GET /sync/state` returns `{"rev": ..., "data": ..., "now": ...}`. `rev` is a hash of the file's contents, so it also changes when something edits the file directly. `now` is this computer's clock in milliseconds; the app dates and drops deletion markers by it (see How the app merges). With `?rev=<rev>` it returns `{"unchanged": true, "now": ...}` instead of the data when nothing changed.
- `PUT /sync/state` with `{"baseRev": ..., "data": ...}` replaces the data and returns the new `rev`, `id` and `seq`. If the file changed since `baseRev` it returns 409 and the app merges again. Top-level keys the app doesn't send are kept (including `_deleted`). Writes are atomic.
  - `_sync.id` is a random id created with the first two-way upload and kept after that; `_sync.seq` goes up by one with every upload. The server sets both; the app can't. Each device remembers the id and number it last synced with. The app also sends `_sync.upload`, a random id for each upload, and `_sync.uploads`, the ids of the last 200 uploads, which the server keeps (when an older app sends only its own id, the server adds it to the list): a device whose upload was saved but which never got the reply (the connection dropped) finds its id there on its next sync, even after other devices have synced, and catches up instead of counting its changes twice.
  - `_deleted` holds deletion markers: `{"entries": {"<id>": {"at": <ms>, "fp": ...}}, ...}`. A record is only ever deleted because a device wrote a marker for it. Food entries, recipes and weights that an upload leaves out without a marker are put back, and the reply says how many (`restored`).
- `GET /sync/food-log` returns the same file, for scripts that read it.
- `POST /sync/food-log` is the one-way upload used by app versions before two-way sync. If the app leaves out (or sends `null` for) fibre, sugar or sodium on an entry the server already has, the stored value is kept; a `0` from the app is kept as `0`. Once a device has used two-way sync it returns 409, so an outdated app can't overwrite other devices' changes.
- `POST /sync/targets` and `GET /sync/targets` store and return the day's targets in `macro_targets.json`. The app applies them when their `date` is today.
- `GET /health` returns `{"status": "ok"}`.

If the saved `food_log_export.json` is damaged (it will not parse), the server refuses uploads with an error (and answers downloads with one) and leaves the file alone; starting or restarting the server does not touch it either; the server's log says which file to look at. Fix or replace it (see below), then sync again.

## Uploads that are too large

Uploads up to 32 MB are accepted. A bigger one is refused, before it is read, with an error that says it was too large and what the limit is; nothing is saved. To change the limit, set `SYNC_MAX_UPLOAD_MB` (megabytes), for example `SYNC_MAX_UPLOAD_MB=64`.

## Backups and restoring

Before an upload changes `food_log_export.json`, the server saves the previous copy in a `backups` folder next to it (`~/.claude/garmin-tools/backups/` by default) as `food_log_export-<UTC date and time>.json`. It keeps the newest 10, plus the newest one of each of the last 14 days, and deletes the rest, so there are never more than 24 copies. Each is about the size of your data file, so allow up to 24 times that (a few hundred KB each for a year or two of logging; a few MB for very long logs). An upload identical to what is stored makes no backup. Copies are written to a temporary file and renamed, so a copy is never half written. If the copy cannot be written (for example the disk is full), the upload is refused and the current file is left as it was.

To go back to one of them:

1. Stop the server (or leave it running; the copy is picked up on the next request).
2. Copy the backup over the data file (use the folder you set in `SYNC_DATA_DIR`, if any):
   ```bash
   cp ~/.claude/garmin-tools/backups/food_log_export-20261201T081500123456Z.json ~/.claude/garmin-tools/food_log_export.json
   ```
3. Start the server and sync each device.

You don't need to change anything in the app. Each device sees that the server's data went back to an older copy (its counter is lower than the one the device remembers), merges both ways and deletes nothing, so anything logged after the backup comes back from the devices that have it. Records deleted after the backup may come back too; delete them again in the app.

The same happens if the file is lost or the server moves: devices see a different id (or none), merge their data back in and delete nothing. If you edit the file with a script, keep `_sync` as it is, and to delete a record add a marker for it to `_deleted` rather than only removing it, or a device will put it back.

## How the app merges

Each device remembers a fingerprint of every record from its last sync, and the server data's `id` and `seq`. When it syncs, it fetches the server's copy and merges record by record: a side whose record still matches the fingerprint didn't change it, so the other side's version wins. If both sides changed the same record, the syncing device's edit wins and an edit beats a delete; water added on two devices on the same day is added together (also when both added the same amount), and a day's targets that a device filled in from its settings when it opened (marked `auto`) give way to targets someone set.

A record missing on one side is never deleted for that reason alone. Only the app's delete buttons delete: when a record deleted with one was on the device at its last sync, the device adds a marker to `_deleted`, and the other devices remove the record when they see it (unless they edited it since). A record that is gone from a device in any other way (damaged storage, a failed save, an import) comes back from the server, and one missing on the server goes back up. A record added on a device since its last sync is kept even if another device's marker deleted an identical copy, so a weigh-in logged again with the same weight, or an entry brought back with Undo after the sync had sent its deletion, stays (and the marker goes). Markers are kept for 180 days; a device that hasn't synced for longer than that merges both ways: nothing is deleted, so an old deleted record may come back, and where both sides changed a record, that device's version is kept. Markers are dated and dropped, and time away is measured, by the server's clock (`now`), so a device whose clock is wrong can't make other devices drop a marker early and bring the record back, or count as away; with a server from before `now`, each device uses its own clock.

If the server's `id` differs from the one a device remembers, or its `seq` is lower, the device merges both ways once, deletes nothing and says so. Importing a backup in the app works the same way: the backup's records are added and nothing is deleted from the server or other devices.

As a second line of defence, deletion markers that no delete button made (written by a script, for example) wait for the user before they remove more than 5 food entries or 10 other records of one kind, half or more of a kind, or every food entry on a device; markers from delete buttons wait when there are more than 50 of one kind in one sync, or when they would remove every food entry on a device with more than 10. The app then shows what would be deleted, by kind, and offers "Keep this device's data and upload it", "Delete them" (the other devices then follow without asking) or "Decide later". Nothing syncs while the app's tour demo data is showing.

Update the server when you can; the app copes with either order. With a server from before two-way sync, the app sends its whole log when you tap Sync, as before, and Settings says the server needs updating. A two-way server from the early beta (without `id` and `seq`) still syncs and deletes only by marker, but without the id and counter checks or backups. An older copy of the two-way app still works with this server, but its deletions of food entries, recipes and weights come back, and anything else it drops is put back by the next updated device to sync. App versions from before two-way sync get a plain-text refusal (409) once any device has used two-way sync, which they report as a failed sync, not "Synced to server".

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

A wrong or missing key gets a 401 with the JSON body `{"error": "Unauthorized"}`. The two-way route `/sync/state`, which only app versions with two-way sync call, answers its own refusals (400, 409, 415, and a damaged data file) with JSON `{"error": ...}`, whose text the app shows. Every other error (400, 403, 404, 405, 413, 415 and 500, including a damaged data file, a full disk or a backup that could not be written) has a short plain-text body saying what happened, and nothing is saved. They are plain text on purpose: Macrolog versions up to December 2026, which stay cached on phones for a long time, show "Synced to server" for any reply to an upload that is JSON other than a 401, but treat a reply that is not JSON as a failed sync.

## Exposing via tunnel (optional)

Macrolog is served over HTTPS, so browsers block it from calling a plain `http://` server on another machine. Use [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) or a reverse proxy with a certificate to give the server an HTTPS address:

```bash
cloudflared tunnel --url http://localhost:5001
```

The tunnel address is public, so keep your API key secret and do not use `--no-auth` with a tunnel.

## Tests

From the `sync-server` folder, with the dependencies installed as above:

```bash
.venv/bin/python -m unittest test_auth test_server
```

`test_auth.py` checks the key, the allowed sites, the `--no-auth` rules, file permissions, backups, the upload limit, damaged files and error replies; `test_server.py` checks two-way sync, deletion markers and backups.
