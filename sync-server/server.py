"""Macro Sync Server — bridges macro-tracker PWA with local fitness agents."""

import argparse
import datetime
import functools
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import sys
import tempfile
import threading
from flask import Flask, Response, request, jsonify
from flask_cors import CORS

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

# Reject request bodies larger than 5MB (Flask returns 413 automatically).
MAX_BODY_BYTES = 5 * 1024 * 1024
app.config["MAX_CONTENT_LENGTH"] = MAX_BODY_BYTES

# Stripped because the app trims the key it sends; a key of only spaces counts as no key.
SYNC_API_KEY = os.environ.get("SYNC_API_KEY", "").strip()

GARMIN_DIR = os.path.expanduser("~/.claude/garmin-tools")
FOOD_LOG_PATH = os.path.join(GARMIN_DIR, "food_log_export.json")
TARGETS_PATH = os.path.join(GARMIN_DIR, "macro_targets.json")

# Serialises read-compare-write on the food log so two devices can't both win
STATE_LOCK = threading.Lock()

# Top-level keys the app syncs. Anything else in the file (for example added by
# agents, or the deletion markers in "_deleted") is kept when an upload leaves it out.
APP_KEYS = {"logs", "recipes", "customFoods", "settings", "dailyTargets", "weightLog",
            "waterLog", "exerciseLog", "ifSettings", "ifLog", "_sync"}

LIST_KEYS = ("logs", "recipes", "customFoods", "weightLog", "exerciseLog", "ifLog")
OBJECT_KEYS = ("settings", "dailyTargets", "waterLog", "ifSettings", "_sync", "_deleted")

# Copies of the data file kept before each change: the most recent ones, plus the
# newest copy of each day for the last two weeks
BACKUP_KEEP_RECENT = 10
BACKUP_KEEP_DAYS = 14
BACKUP_PREFIX = "food_log_export-"

DEFAULT_TARGETS = {
    "date": "",
    "day_type": "rest",
    "protein": 170,
    "carbs": 285,
    "fat": 70,
    "kcal": 2400
}


def make_private(path):
    """Make a file readable only by the current user. tempfile already creates files
    that way on Linux and macOS, so a file system that refuses the change (some
    network or USB drives) must not stop the data being saved."""
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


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
        make_private(tmp)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


LOOPBACK_NAMES = ("127.0.0.1", "localhost", "[::1]")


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
        return jsonify({"error": "Forbidden"}), 403
    return None


def require_auth(f):
    @functools.wraps(f)
    def decorated(*args, **kwargs):
        if SYNC_API_KEY:
            auth = request.headers.get("Authorization", "")
            if not hmac.compare_digest(auth.encode(), f"Bearer {SYNC_API_KEY}".encode()):
                return jsonify({"error": "Unauthorized"}), 401
        return f(*args, **kwargs)
    return decorated


def not_json_error():
    """Writes must say they are JSON. A plain-text body is what a form or a
    sendBeacon from another site can send without asking the browser first."""
    if not request.is_json:
        return jsonify({"error": "Content-Type must be application/json"}), 415
    return None


def parse_json_body(expected_keys):
    """Parse the request body as JSON and validate its shape.

    Returns (data, None) on success, or (None, (response, status)) on failure.
    """
    err = not_json_error()
    if err:
        return None, err
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return None, (jsonify({"error": "Invalid JSON body"}), 400)
    if not any(k in data for k in expected_keys):
        return None, (jsonify({"error": "Missing expected keys"}), 400)
    return data, None


def read_store():
    """Return the stored food log export, or {} if nothing has been synced yet."""
    if not os.path.exists(FOOD_LOG_PATH):
        return {}
    with open(FOOD_LOG_PATH) as f:
        data = json.load(f)
    if not isinstance(data, dict):
        raise ValueError("food_log_export.json does not hold a JSON object")
    return data


def backup_dir():
    return os.path.join(GARMIN_DIR, "backups")


def prune_backups(now=None):
    """Keep the newest BACKUP_KEEP_RECENT copies and the newest copy of each of the
    last BACKUP_KEEP_DAYS days; remove the rest."""
    folder = backup_dir()
    names = sorted(n for n in os.listdir(folder) if n.startswith(BACKUP_PREFIX) and n.endswith(".json"))
    keep = set(names[-BACKUP_KEEP_RECENT:])
    now = now or datetime.datetime.now(datetime.timezone.utc)
    first_day = (now - datetime.timedelta(days=BACKUP_KEEP_DAYS)).strftime("%Y%m%d")
    days = set()
    for name in reversed(names):  # newest first, so each day keeps its latest copy
        day = name[len(BACKUP_PREFIX):len(BACKUP_PREFIX) + 8]
        if day >= first_day and day not in days:
            days.add(day)
            keep.add(name)
    for name in names:
        if name not in keep:
            os.remove(os.path.join(folder, name))


def backup_current():
    """Copy the current data file into backups/ before it is replaced. The copy is
    written to a temporary file and renamed, so a backup is never half written.
    Like the data file, copies are readable only by the current user."""
    if not os.path.exists(FOOD_LOG_PATH):
        return
    folder = backup_dir()
    os.makedirs(folder, mode=0o700, exist_ok=True)
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    fd, tmp_path = tempfile.mkstemp(dir=folder, prefix=".backup.", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as out, open(FOOD_LOG_PATH, "rb") as src:
            shutil.copyfileobj(src, out)
            out.flush()
            os.fsync(out.fileno())
        make_private(tmp_path)
        os.replace(tmp_path, os.path.join(folder, f"{BACKUP_PREFIX}{stamp}.json"))
    except Exception:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        raise
    prune_backups()


def write_store(data):
    """Write the food log atomically (mode 0600), so a crash never leaves half a
    file, after keeping a copy of the previous version in backups/."""
    os.makedirs(GARMIN_DIR, mode=0o700, exist_ok=True)
    backup_current()
    write_private_json(FOOD_LOG_PATH, data)


def stamp_sync(current, new):
    """Give the data an identity and a counter the app can check. The id is created
    with the first two-way upload and kept after that (a new one is made when the app
    asks for it, after it found the file had gone back in time); the counter goes up
    by one with every upload. A restored or stale copy of the file therefore carries
    a lower counter, and a lost file loses its id, so devices merge instead of
    deleting what the file is missing."""
    cur = current.get("_sync") if isinstance(current.get("_sync"), dict) else {}
    sent = dict(new["_sync"]) if isinstance(new.get("_sync"), dict) else {}
    reset = sent.pop("reset", False) is True
    cur_id = cur.get("id")
    cur_seq = cur.get("seq")
    if not isinstance(cur_seq, int) or isinstance(cur_seq, bool) or cur_seq < 0:
        cur_seq = 0
    sent["id"] = cur_id if isinstance(cur_id, str) and cur_id and not reset else secrets.token_hex(8)
    sent["seq"] = cur_seq + 1
    new["_sync"] = sent


def keep_unmarked_records(current, new):
    """A record is only removed with a deletion marker in "_deleted" (written by the
    app on the device where it was deleted). Food entries, recipes and weights that
    the upload leaves out without a marker (for example from an older copy of the
    app) are put back. Returns how many were put back."""
    marks = new.get("_deleted") if isinstance(new.get("_deleted"), dict) else {}

    def marked(coll, key):
        m = marks.get(coll)
        return isinstance(m, dict) and str(key) in m

    def as_list(v):
        return v if isinstance(v, list) else None

    restored = 0
    cur_logs, new_logs = as_list(current.get("logs")), as_list(new.get("logs"))
    if cur_logs is not None and new_logs is not None:
        have = {str(e.get("id")) for d in new_logs if isinstance(d, dict)
                for e in (d.get("entries") or []) if isinstance(e, dict) and e.get("id") is not None}
        for day in cur_logs:
            if not isinstance(day, dict) or not isinstance(day.get("entries"), list):
                continue
            for e in day["entries"]:
                if not isinstance(e, dict) or e.get("id") is None or e.get("id") == "":
                    continue
                if str(e["id"]) in have or marked("entries", e["id"]):
                    continue
                target = next((d for d in new_logs if isinstance(d, dict) and d.get("date") == day.get("date")), None)
                if target is None:
                    target = {"date": day.get("date"), "entries": []}
                    new_logs.append(target)
                if not isinstance(target.get("entries"), list):
                    target["entries"] = []
                target["entries"].append(e)
                have.add(str(e["id"]))
                restored += 1
    for coll, field in (("recipes", "id"), ("weightLog", "date")):
        cur_list, new_list = as_list(current.get(coll)), as_list(new.get(coll))
        if cur_list is None or new_list is None:
            continue
        have = {str(x.get(field)) for x in new_list if isinstance(x, dict) and x.get(field) is not None}
        for x in cur_list:
            if not isinstance(x, dict) or x.get(field) is None or x.get(field) == "":
                continue
            if str(x[field]) in have or marked(coll, x[field]):
                continue
            new_list.append(x)
            have.add(str(x[field]))
            restored += 1
    return restored


def revision(data):
    """A short hash of the stored data. It changes whenever the data does,
    including edits made to the file directly (for example by enrichment agents)."""
    blob = json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:16]


@app.route("/health")
@require_auth
def health():
    return jsonify({"status": "ok"})


@app.route("/sync/state", methods=["GET", "PUT"])
@require_auth
def sync_state():
    """Two-way sync. The app fetches the stored data and its revision, merges it
    with its own data record by record, then PUTs the result with the revision it
    started from. If another device synced in between, the PUT gets 409 and the
    app merges again, so neither device's changes are lost."""
    if request.method == "PUT":
        err = not_json_error()
        if err:
            return err
    with STATE_LOCK:
        try:
            current = read_store()
        except ValueError as e:
            return jsonify({"error": str(e)}), 500
        rev = revision(current)
        if request.method == "GET":
            if request.args.get("rev") == rev:
                return jsonify({"rev": rev, "unchanged": True})
            return jsonify({"rev": rev, "data": current})

        body = request.get_json(silent=True)
        if not isinstance(body, dict) or not isinstance(body.get("data"), dict):
            return jsonify({"error": "Expected a JSON body with baseRev and data"}), 400
        for k in LIST_KEYS:
            if k in body["data"] and not isinstance(body["data"][k], list):
                return jsonify({"error": f"{k} must be a list"}), 400
        for k in OBJECT_KEYS:
            if k in body["data"] and not isinstance(body["data"][k], dict):
                return jsonify({"error": f"{k} must be an object"}), 400
        if body.get("baseRev") != rev:
            return jsonify({"error": "The data changed since you fetched it; sync again", "rev": rev}), 409
        new = dict(body["data"])
        for k, v in current.items():
            if k not in APP_KEYS and k not in new:
                new[k] = v
        restored = keep_unmarked_records(current, new)
        stamp_sync(current, new)
        write_store(new)
        return jsonify({"rev": revision(new), "id": new["_sync"]["id"], "seq": new["_sync"]["seq"],
                        "restored": restored})


@app.route("/sync/food-log", methods=["GET", "POST"])
@require_auth
def food_log():
    if request.method == "POST":
        data, err = parse_json_body(("logs", "recipes", "customFoods", "settings"))
        if err:
            return err
        os.makedirs(GARMIN_DIR, mode=0o700, exist_ok=True)
        # Held from the read to the write, so a two-way sync can't land in between
        # and then be overwritten by this push
        with STATE_LOCK:
            # Preserve non-zero fibre/sugar/sodium from existing server data
            # so manual enrichment isn't wiped by phone syncs
            if os.path.exists(FOOD_LOG_PATH):
                # Old copies of the app treat any JSON reply as success, so refusals here are
                # plain text, which they report as a failed sync
                try:
                    with open(FOOD_LOG_PATH) as f:
                        existing = json.load(f)
                except (OSError, ValueError):
                    existing = None
                if not isinstance(existing, dict):
                    # Never overwrite a data file that can't be read: it may be the only copy
                    return Response("The sync server's data file can't be read. Restore it from backups/ before syncing.",
                                    500, mimetype="text/plain")
                # A one-way push from an old copy of the app would overwrite
                # changes other devices made through two-way sync
                if "_sync" in existing:
                    return Response("This server uses two-way sync. Update the app and sync again.",
                                    409, mimetype="text/plain")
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
                                    if not entry.get(field) and existing_by_id[eid].get(field):
                                        entry[field] = existing_by_id[eid][field]
                except Exception:
                    pass
            write_store(data)
        return jsonify({"status": "saved"})
    else:
        if os.path.exists(FOOD_LOG_PATH):
            with open(FOOD_LOG_PATH) as f:
                return jsonify(json.load(f))
        return jsonify({})


@app.route("/sync/targets", methods=["GET", "POST"])
@require_auth
def targets():
    if request.method == "POST":
        data, err = parse_json_body(("date", "kcal", "protein", "carbs", "fat", "day_type"))
        if err:
            return err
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
     Then enter the same key in Macrolog under Settings -> Sync Server,
     on every device that syncs with this server.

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
    print(f"Listening on http://{host}:{args.port}")
    app.run(host=host, port=args.port)
    return 0


if __name__ == "__main__":
    sys.exit(main())
