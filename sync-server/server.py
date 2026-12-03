"""Macro Sync Server — bridges macro-tracker PWA with local fitness agents."""

import argparse
import functools
import hmac
import json
import math
import os
import re
import secrets
import sys
import tempfile
import threading
from datetime import datetime, timedelta, timezone
from flask import Flask, Response, request, jsonify
from flask_cors import CORS
from werkzeug.exceptions import HTTPException

app = Flask(__name__)

# Sites allowed to call this server from a browser. Override with a comma-separated
# list in SYNC_ALLOWED_ORIGINS, e.g. "https://macroslog.co.uk,http://localhost:*".
# A trailing ":*" on an entry means "any port".
DEFAULT_ALLOWED_ORIGINS = (
    "https://macroslog.co.uk,https://beta.macroslog.co.uk,"
    "http://localhost:*,http://127.0.0.1:*"
)


def origin_patterns(spec):
    """Turn a comma-separated origin list into regexes that flask-cors matches exactly."""
    patterns = []
    for origin in spec.split(","):
        origin = origin.strip().rstrip("/")
        if not origin:
            continue
        if origin.endswith(":*"):
            patterns.append(re.escape(origin[:-2]) + r"(?::\d{1,5})?")
        else:
            patterns.append(re.escape(origin))
    return ["^" + p + "$" for p in patterns]


CORS(app, origins=origin_patterns(os.environ.get("SYNC_ALLOWED_ORIGINS") or DEFAULT_ALLOWED_ORIGINS))

# Reject request bodies larger than this (Flask returns 413 automatically; see the 413
# handler below). 32 MB by default; set SYNC_MAX_UPLOAD_MB to change it.
DEFAULT_MAX_UPLOAD_MB = 32


def max_upload_bytes(value):
    """Turn the SYNC_MAX_UPLOAD_MB text (megabytes) into bytes; anything unusable gives the default."""
    try:
        mb = float(value) if value and value.strip() else DEFAULT_MAX_UPLOAD_MB
    except ValueError:
        mb = 0
    # Not a number, zero, negative, infinite, or under one byte: use the default.
    if not (math.isfinite(mb) and int(mb * 1024 * 1024) >= 1):
        print(f"Ignoring SYNC_MAX_UPLOAD_MB={value!r}; using {DEFAULT_MAX_UPLOAD_MB} MB.", file=sys.stderr)
        mb = DEFAULT_MAX_UPLOAD_MB
    return int(mb * 1024 * 1024)


MAX_BODY_BYTES = max_upload_bytes(os.environ.get("SYNC_MAX_UPLOAD_MB"))
app.config["MAX_CONTENT_LENGTH"] = MAX_BODY_BYTES

# Stripped because the app trims the key it sends; a key of only spaces counts as no key.
SYNC_API_KEY = os.environ.get("SYNC_API_KEY", "").strip()

DEFAULT_DATA_DIR = "~/.claude/garmin-tools"


def data_dir(value):
    """Folder holding the data files: SYNC_DATA_DIR if set, else the long-standing default.

    The default is worked out exactly as before this setting existed, so an existing
    installation finds its file. A relative SYNC_DATA_DIR is taken from the folder the
    server is started in.
    """
    if value and value.strip():
        return os.path.abspath(os.path.expanduser(value.strip()))
    return os.path.expanduser(DEFAULT_DATA_DIR)


GARMIN_DIR = data_dir(os.environ.get("SYNC_DATA_DIR"))
FOOD_LOG_PATH = os.path.join(GARMIN_DIR, "food_log_export.json")
TARGETS_PATH = os.path.join(GARMIN_DIR, "macro_targets.json")

DEFAULT_TARGETS = {
    "date": "",
    "day_type": "rest",
    "protein": 170,
    "carbs": 285,
    "fat": 70,
    "kcal": 2400
}


def write_private_json(path, data):
    """Write JSON to path atomically, readable only by the current user (mode 0600)."""
    directory = os.path.dirname(path)
    os.makedirs(directory, mode=0o700, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=directory, prefix=".tmp-", suffix=".json")
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(data, f, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


# One lock for every write to the data files, so two uploads cannot interleave
# their read, backup and write steps.
WRITE_LOCK = threading.Lock()

BACKUP_PREFIX = "food_log_export-"
BACKUP_KEEP_LATEST = 10
BACKUP_KEEP_DAYS = 14
BACKUP_STAMP = "%Y%m%dT%H%M%S%fZ"


def backup_dir():
    """The backups folder sits beside the data file."""
    return os.path.join(os.path.dirname(FOOD_LOG_PATH), "backups")


def backup_time(name):
    """UTC time encoded in a backup file name, or None if it is not one of ours."""
    if not (name.startswith(BACKUP_PREFIX) and name.endswith(".json")):
        return None
    try:
        return datetime.strptime(name[len(BACKUP_PREFIX):-5], BACKUP_STAMP)
    except ValueError:
        return None


def prune_backups(now=None):
    """Keep the newest 10 backups plus the newest one of each of the last 14 days (at most 24 files)."""
    now = now or datetime.now(timezone.utc).replace(tzinfo=None)
    directory = backup_dir()
    try:
        names = [n for n in os.listdir(directory) if backup_time(n)]
    except OSError:
        return
    names.sort(key=backup_time, reverse=True)
    first_day = now.date() - timedelta(days=BACKUP_KEEP_DAYS - 1)
    keep = set(names[:BACKUP_KEEP_LATEST])
    days_seen = set()
    for name in names:
        day = backup_time(name).date()
        if day >= first_day and day not in days_seen:
            days_seen.add(day)
            keep.add(name)
    for name in names:
        if name not in keep:
            try:
                os.unlink(os.path.join(directory, name))
            except OSError:
                pass


def save_backup(existing, now=None):
    """Write the data about to be replaced to the backups folder (atomic, mode 0600)."""
    now = now or datetime.now(timezone.utc).replace(tzinfo=None)
    write_private_json(os.path.join(backup_dir(), BACKUP_PREFIX + now.strftime(BACKUP_STAMP) + ".json"), existing)


LOOPBACK_NAMES = ("127.0.0.1", "localhost", "[::1]")


def text_error(message, status):
    """An error reply whose body is plain text, not JSON.

    Macrolog's sync code up to and including the version live in December 2026 treats
    any reply to an upload that is JSON (other than a 401) as "Synced to server", and
    cached copies of it stay in use for a long time. A plain-text body makes those apps
    report a failure instead. The 401 reply keeps its JSON shape, which they handle.
    """
    return Response(message.rstrip() + "\n", status=status, mimetype="text/plain")


@app.before_request
def only_this_computer_without_key():
    """Without a key (--no-auth), answer only requests addressed to this computer.

    Binding to 127.0.0.1 alone does not stop a web page whose domain is made to
    resolve to 127.0.0.1 (DNS rebinding) or a tunnel running on this machine; both
    arrive with a different Host header, so they are refused here.
    """
    if SYNC_API_KEY:
        return None
    host = request.host.lower()
    name = host.split("]")[0] + "]" if host.startswith("[") else host.split(":")[0]
    if name not in LOOPBACK_NAMES:
        return text_error("Forbidden: without an API key the server only answers requests "
                          "addressed to 127.0.0.1, localhost or [::1].", 403)
    return None


@app.errorhandler(HTTPException)
def text_http_error(e):
    """Every error reply other than 401 is plain text (see text_error), including 404, 405 and 413."""
    response = e.get_response()  # keeps headers such as Allow on a 405
    if e.code == 413:
        mb = round(app.config["MAX_CONTENT_LENGTH"] / (1024 * 1024), 2)
        mb = int(mb) if mb == int(mb) else mb
        message = (f"Upload too large: the limit is {mb} MB. "
                   "Raise it with the SYNC_MAX_UPLOAD_MB setting on the server.")
    else:
        message = f"{e.name}: {e.description}" if e.description else e.name
    response.set_data(message.rstrip() + "\n")
    response.mimetype = "text/plain"
    return response


@app.errorhandler(Exception)
def text_server_error(e):
    app.logger.exception("Unhandled error on %s %s", request.method, request.path)
    return text_error("Server error: nothing was saved. See the server's log for details.", 500)


class DamagedFile(Exception):
    """The stored data file exists but cannot be read as the data the server wrote."""


def read_existing(path):
    """Return the parsed stored object, or None if there is no file. Raise DamagedFile if unreadable."""
    if not os.path.exists(path):
        return None
    try:
        with open(path) as f:
            existing = json.load(f)
    except (OSError, ValueError) as err:
        existing = err
    if not isinstance(existing, dict):
        app.logger.error("The stored data file %s is damaged or unreadable and has been left "
                         "untouched. Look at that file (or restore a copy from the backups folder "
                         "beside it) before syncing again.", path)
        raise DamagedFile(path)
    return existing


@app.errorhandler(DamagedFile)
def damaged_file(e):
    return text_error("The server's saved data file is damaged, so it was not read or changed "
                      "(an upload is refused). See the server log for which file to check.", 500)


def require_auth(f):
    @functools.wraps(f)
    def decorated(*args, **kwargs):
        if SYNC_API_KEY:
            auth = request.headers.get("Authorization", "")
            if not hmac.compare_digest(auth.encode(), f"Bearer {SYNC_API_KEY}".encode()):
                return jsonify({"error": "Unauthorized"}), 401
        return f(*args, **kwargs)
    return decorated


def parse_json_body(expected_keys):
    """Parse the request body as JSON and validate its shape.

    Returns (data, None) on success, or (None, plain-text error response) on failure.
    """
    if not request.is_json:
        return None, text_error("Content-Type must be application/json", 415)
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return None, text_error("Invalid JSON body", 400)
    if not any(k in data for k in expected_keys):
        return None, text_error("Missing expected keys", 400)
    return data, None


@app.route("/health")
@require_auth
def health():
    return jsonify({"status": "ok"})


@app.route("/sync/food-log", methods=["GET", "POST"])
@require_auth
def food_log():
    if request.method == "POST":
        data, err = parse_json_body(("logs", "recipes", "customFoods", "settings"))
        if err:
            return err
        with WRITE_LOCK:
            existing = read_existing(FOOD_LOG_PATH)
            if existing is not None:
                # Fill fibre/sugar/sodium that the upload leaves out (missing or null)
                # from the stored copy, so manual enrichment isn't wiped by phone syncs.
                # A 0 sent by the app is a real value and is kept.
                try:
                    existing_by_id = {}
                    for day in existing.get("logs", []):
                        for entry in day.get("entries", []):
                            if entry.get("id"):
                                existing_by_id[entry["id"]] = entry
                    for day in data.get("logs", []):
                        for entry in day.get("entries", []):
                            eid = entry.get("id")
                            if eid and eid in existing_by_id:
                                for field in ("fibre", "sugar", "sodium"):
                                    if entry.get(field) is None and existing_by_id[eid].get(field) is not None:
                                        entry[field] = existing_by_id[eid][field]
                except (AttributeError, TypeError):
                    pass  # odd record shapes: skip the fill-in, still save the upload
                if existing != data:
                    save_backup(existing)
            write_private_json(FOOD_LOG_PATH, data)
            if existing is not None:
                prune_backups()
        return jsonify({"status": "saved"})
    else:
        existing = read_existing(FOOD_LOG_PATH)
        return jsonify({} if existing is None else existing)


@app.route("/sync/targets", methods=["GET", "POST"])
@require_auth
def targets():
    if request.method == "POST":
        data, err = parse_json_body(("date", "kcal", "protein", "carbs", "fat", "day_type"))
        if err:
            return err
        with WRITE_LOCK:
            write_private_json(TARGETS_PATH, data)
        return jsonify({"status": "saved"})
    else:
        if os.path.exists(TARGETS_PATH):
            with open(TARGETS_PATH) as f:
                return jsonify(json.load(f))
        return jsonify(DEFAULT_TARGETS)


NO_KEY_MESSAGE = """\
The sync server will not start without an API key, because without one anyone
who can reach it could read and overwrite your food log.

To fix this, do one of the following:

  1. Make a key and start the server with it (recommended):
       python server.py --new-key          (prints a new key; copy it)
       SYNC_API_KEY=<the key> python server.py
     Then enter the same key in Macrolog under Settings -> Sync Server.

  2. Only if you use the server on this computer alone:
       python server.py --no-auth
     This listens on 127.0.0.1 only, so no other device can reach it.
"""


def main(argv=None):
    parser = argparse.ArgumentParser(description="Macrolog sync server")
    parser.add_argument("--new-key", action="store_true",
                        help="print a new random API key and exit")
    parser.add_argument("--no-auth", action="store_true",
                        help="run without an API key (listens on 127.0.0.1 only)")
    parser.add_argument("--host", default=os.environ.get("SYNC_HOST"),
                        help="address to listen on (env SYNC_HOST; default 0.0.0.0 with a key)")
    parser.add_argument("--port", type=int, default=int(os.environ.get("SYNC_PORT") or 5001),
                        help="port to listen on (env SYNC_PORT; default 5001)")
    args = parser.parse_args(argv)

    if args.new_key:
        print(secrets.token_urlsafe(32))
        return 0

    if not SYNC_API_KEY and not args.no_auth:
        print(NO_KEY_MESSAGE, file=sys.stderr)
        return 2

    if SYNC_API_KEY:
        host = args.host or "0.0.0.0"
        print("Auth enabled.")
    else:
        host = args.host or "127.0.0.1"
        if host not in ("127.0.0.1", "localhost", "::1"):
            print("--no-auth only works on 127.0.0.1. Set SYNC_API_KEY to listen on other addresses.",
                  file=sys.stderr)
            return 2
        print("WARNING: running with --no-auth. Only this computer can reach the server.")
    print(f"Data folder: {GARMIN_DIR}")
    print(f"Listening on http://{host}:{args.port}")
    app.run(host=host, port=args.port)
    return 0


if __name__ == "__main__":
    sys.exit(main())
