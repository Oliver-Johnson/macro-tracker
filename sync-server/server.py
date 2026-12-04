"""Macro Sync Server — bridges macro-tracker PWA with local fitness agents."""

import argparse
import functools
import hmac
import json
import os
import re
import secrets
import sys
import tempfile
from flask import Flask, request, jsonify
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


def parse_json_body(expected_keys):
    """Parse the request body as JSON and validate its shape.

    Returns (data, None) on success, or (None, (response, status)) on failure.
    """
    if not request.is_json:
        return None, (jsonify({"error": "Content-Type must be application/json"}), 415)
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return None, (jsonify({"error": "Invalid JSON body"}), 400)
    if not any(k in data for k in expected_keys):
        return None, (jsonify({"error": "Missing expected keys"}), 400)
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
        # Preserve non-zero fibre/sugar/sodium from existing server data
        # so manual enrichment isn't wiped by phone syncs
        if os.path.exists(FOOD_LOG_PATH):
            try:
                with open(FOOD_LOG_PATH) as f:
                    existing = json.load(f)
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
        write_private_json(FOOD_LOG_PATH, data)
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
    print(f"Listening on http://{host}:{args.port}")
    app.run(host=host, port=args.port)
    return 0


if __name__ == "__main__":
    sys.exit(main())
