"""Tests for sync-server authentication, CORS and file handling. Run: python -m unittest test_auth"""

import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta

import server

HERE = os.path.dirname(os.path.abspath(__file__))
KEY = "test-key-for-unit-tests"
GOOD = {"Authorization": "Bearer " + KEY}


class ServerTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.saved = (server.SYNC_API_KEY, server.GARMIN_DIR, server.FOOD_LOG_PATH, server.TARGETS_PATH)
        server.SYNC_API_KEY = KEY
        server.GARMIN_DIR = os.path.join(self.tmp, "data")  # created by the server
        server.FOOD_LOG_PATH = os.path.join(server.GARMIN_DIR, "food_log_export.json")
        server.TARGETS_PATH = os.path.join(server.GARMIN_DIR, "macro_targets.json")
        self.client = server.app.test_client()

    def tearDown(self):
        (server.SYNC_API_KEY, server.GARMIN_DIR, server.FOOD_LOG_PATH, server.TARGETS_PATH) = self.saved
        shutil.rmtree(self.tmp, ignore_errors=True)


class StartupTests(unittest.TestCase):
    def run_server(self, *args, key=None):
        env = {k: v for k, v in os.environ.items() if k != "SYNC_API_KEY"}
        if key:
            env["SYNC_API_KEY"] = key
        return subprocess.run([sys.executable, "server.py", *args], cwd=HERE, env=env,
                              capture_output=True, text=True, timeout=20)

    def test_refuses_to_start_without_key(self):
        r = self.run_server()
        self.assertEqual(r.returncode, 2)
        self.assertIn("--no-auth", r.stderr)
        self.assertIn("SYNC_API_KEY", r.stderr)

    def test_key_of_only_spaces_counts_as_no_key(self):
        r = self.run_server(key="   ")
        self.assertEqual(r.returncode, 2)
        self.assertIn("--no-auth", r.stderr)

    def test_no_auth_refuses_other_hosts(self):
        r = self.run_server("--no-auth", "--host", "0.0.0.0")
        self.assertEqual(r.returncode, 2)

    def test_new_key_prints_a_key_and_exits(self):
        r = self.run_server("--new-key")
        self.assertEqual(r.returncode, 0)
        self.assertGreaterEqual(len(r.stdout.strip()), 40)


class AuthTests(ServerTestCase):
    def test_missing_and_wrong_key_get_401(self):
        self.assertEqual(self.client.get("/sync/targets").status_code, 401)
        self.assertEqual(self.client.get("/sync/targets", headers={"Authorization": "Bearer nope"}).status_code, 401)
        self.assertEqual(self.client.get("/health", headers={"Authorization": "Bearer nope"}).status_code, 401)

    def test_right_key_works(self):
        self.assertEqual(self.client.get("/health", headers=GOOD).status_code, 200)
        r = self.client.post("/sync/targets", json={"kcal": 2000}, headers=GOOD)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.client.get("/sync/targets", headers=GOOD).get_json()["kcal"], 2000)

    def test_text_plain_write_gets_415(self):
        r = self.client.post("/sync/food-log", data='{"logs": []}', content_type="text/plain", headers=GOOD)
        self.assertEqual(r.status_code, 415)
        self.assertFalse(os.path.exists(server.FOOD_LOG_PATH))

    def test_no_content_type_write_gets_415(self):
        r = self.client.post("/sync/targets", data='{"kcal": 1}', headers=GOOD)
        self.assertEqual(r.status_code, 415)

    def test_bad_json_still_400(self):
        r = self.client.post("/sync/targets", data="not json", content_type="application/json", headers=GOOD)
        self.assertEqual(r.status_code, 400)


class NoAuthTests(ServerTestCase):
    def setUp(self):
        super().setUp()
        server.SYNC_API_KEY = ""

    def test_loopback_names_work_without_key(self):
        for host in ("127.0.0.1:5001", "localhost:5001", "[::1]:5001", "LOCALHOST"):
            self.assertEqual(self.client.get("/health", headers={"Host": host}).status_code, 200, host)

    def test_other_host_names_refused_without_key(self):
        # A DNS-rebinding page or a tunnel reaches 127.0.0.1 with its own name in Host.
        for host in ("evil.example:5001", "abc.trycloudflare.com", "127.0.0.1.evil.example", "localhost.evil.example:5001"):
            self.assertEqual(self.client.get("/sync/food-log", headers={"Host": host}).status_code, 403, host)
            r = self.client.post("/sync/targets", json={"kcal": 1}, headers={"Host": host})
            self.assertEqual(r.status_code, 403, host)
        self.assertFalse(os.path.exists(server.TARGETS_PATH))

    def test_any_host_name_works_with_key(self):
        server.SYNC_API_KEY = KEY
        self.assertEqual(self.client.get("/health", headers=dict(GOOD, Host="abc.trycloudflare.com")).status_code, 200)


class CorsTests(ServerTestCase):
    def preflight(self, origin, path="/sync/food-log", method="POST"):
        return self.client.options(path, headers={
            "Origin": origin,
            "Access-Control-Request-Method": method,
            "Access-Control-Request-Headers": "authorization,content-type",
        })

    def test_allowed_origins_pass(self):
        for origin in ("https://macroslog.co.uk", "https://beta.macroslog.co.uk",
                       "http://localhost:8080", "http://127.0.0.1:5201", "http://localhost"):
            r = self.preflight(origin)
            self.assertEqual(r.headers.get("Access-Control-Allow-Origin"), origin, origin)
            self.assertIn("authorization", r.headers.get("Access-Control-Allow-Headers", "").lower())

    def test_other_origins_not_allowed(self):
        for origin in ("https://evil.example", "http://macroslog.co.uk", "https://macroslog.co.uk.evil.example",
                       "http://localhost.evil.example", "http://localhostx:80", "https://evil.example/http://localhost:1"):
            r = self.preflight(origin)
            self.assertIsNone(r.headers.get("Access-Control-Allow-Origin"), origin)

    def test_actual_request_from_other_origin_gets_no_cors_header(self):
        r = self.client.get("/health", headers=dict(GOOD, Origin="https://evil.example"))
        self.assertIsNone(r.headers.get("Access-Control-Allow-Origin"))

    def test_origin_patterns_override(self):
        pats = server.origin_patterns("https://example.org, http://localhost:*")
        self.assertEqual(len(pats), 2)


class FileTests(ServerTestCase):
    def test_files_written_0600_in_0700_dir(self):
        self.client.post("/sync/food-log", json={"logs": []}, headers=GOOD)
        self.client.post("/sync/targets", json={"kcal": 1}, headers=GOOD)
        for path in (server.FOOD_LOG_PATH, server.TARGETS_PATH):
            self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600, path)
        self.assertEqual(stat.S_IMODE(os.stat(server.GARMIN_DIR).st_mode), 0o700)
        self.assertEqual(sorted(os.listdir(server.GARMIN_DIR)), ["food_log_export.json", "macro_targets.json"])

    def test_overwrite_keeps_0600_and_leaves_no_temp_files(self):
        for n in (1, 2):
            self.client.post("/sync/targets", json={"kcal": n}, headers=GOOD)
        self.assertEqual(stat.S_IMODE(os.stat(server.TARGETS_PATH).st_mode), 0o600)
        self.assertEqual(os.listdir(server.GARMIN_DIR), ["macro_targets.json"])
        self.assertEqual(self.client.get("/sync/targets", headers=GOOD).get_json()["kcal"], 2)


def entry(eid, **fields):
    return dict({"id": eid, "name": "Oats"}, **fields)


def day_log(*entries):
    return {"logs": [{"date": "2026-12-01", "entries": list(entries)}]}


class BackupTests(ServerTestCase):
    def backups(self):
        folder = os.path.join(server.GARMIN_DIR, "backups")
        return sorted(os.listdir(folder)) if os.path.isdir(folder) else []

    def test_first_upload_has_nothing_to_back_up(self):
        self.client.post("/sync/food-log", json=day_log(entry("a")), headers=GOOD)
        self.assertEqual(self.backups(), [])

    def test_previous_copy_kept_before_a_change(self):
        self.client.post("/sync/food-log", json=day_log(entry("a", kcal=1)), headers=GOOD)
        self.client.post("/sync/food-log", json=day_log(entry("a", kcal=2)), headers=GOOD)
        names = self.backups()
        self.assertEqual(len(names), 1)
        path = os.path.join(server.GARMIN_DIR, "backups", names[0])
        with open(path) as f:
            self.assertEqual(json.load(f)["logs"][0]["entries"][0]["kcal"], 1)
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        self.assertEqual(self.client.get("/sync/food-log", headers=GOOD).get_json()["logs"][0]["entries"][0]["kcal"], 2)

    def test_unchanged_upload_makes_no_backup(self):
        for _ in range(3):
            self.client.post("/sync/food-log", json=day_log(entry("a", kcal=1)), headers=GOOD)
        self.assertEqual(self.backups(), [])

    def test_backups_are_bounded(self):
        for n in range(40):
            self.client.post("/sync/food-log", json=day_log(entry("a", kcal=n)), headers=GOOD)
        # All 39 backups were made within one day: the last 10 plus that day's newest, which is among them.
        self.assertEqual(len(self.backups()), 10)
        self.assertEqual([n for n in os.listdir(server.GARMIN_DIR)], ["backups", "food_log_export.json"])

    def test_one_per_day_for_14_days_and_no_more(self):
        now = datetime(2026, 12, 20, 12, 0, 0)
        folder = os.path.join(server.GARMIN_DIR, "backups")
        os.makedirs(folder)
        for days_ago in range(30):
            for hour in (1, 2):  # two per day: only the later one may stay
                stamp = (now - timedelta(days=days_ago)).replace(hour=hour)
                name = server.BACKUP_PREFIX + stamp.strftime(server.BACKUP_STAMP) + ".json"
                with open(os.path.join(folder, name), "w") as f:
                    f.write("{}")
        server.prune_backups(now)
        left = self.backups()
        days = [server.backup_time(n).date() for n in left]
        # The newest 10 files (the last 5 days, two each) plus the newest of each of 9 earlier days.
        self.assertEqual(len(left), 19)
        self.assertEqual(min(days), (now - timedelta(days=13)).date())
        older = [n for n in left if server.backup_time(n).date() < (now - timedelta(days=4)).date()]
        self.assertEqual(len(older), 9)
        self.assertTrue(all(server.backup_time(n).hour == 2 for n in older))


class MissingValueTests(ServerTestCase):
    def stored_entry(self):
        return self.client.get("/sync/food-log", headers=GOOD).get_json()["logs"][0]["entries"][0]

    def test_zero_from_the_app_stays_zero(self):
        self.client.post("/sync/food-log", json=day_log(entry("a", fibre=3, sugar=4, sodium=0.5)), headers=GOOD)
        self.client.post("/sync/food-log", json=day_log(entry("a", fibre=0, sugar=0, sodium=0)), headers=GOOD)
        e = self.stored_entry()
        self.assertEqual((e["fibre"], e["sugar"], e["sodium"]), (0, 0, 0))

    def test_missing_or_null_value_is_filled_from_stored_copy(self):
        self.client.post("/sync/food-log", json=day_log(entry("a", fibre=3, sugar=4, sodium=0.5)), headers=GOOD)
        self.client.post("/sync/food-log", json=day_log(entry("a", fibre=None, sugar=0)), headers=GOOD)
        e = self.stored_entry()
        self.assertEqual((e["fibre"], e["sugar"], e["sodium"]), (3, 0, 0.5))


class UploadLimitTests(ServerTestCase):
    def setUp(self):
        super().setUp()
        self.saved_limit = server.app.config["MAX_CONTENT_LENGTH"]

    def tearDown(self):
        server.app.config["MAX_CONTENT_LENGTH"] = self.saved_limit
        super().tearDown()

    def big(self, mb):
        return {"logs": [], "settings": {"pad": "x" * int(mb * 1024 * 1024)}}

    def test_default_limit_is_32_mb(self):
        self.assertEqual(server.MAX_BODY_BYTES, 32 * 1024 * 1024)
        self.assertEqual(server.max_upload_bytes(None), 32 * 1024 * 1024)
        self.assertEqual(server.max_upload_bytes("64"), 64 * 1024 * 1024)
        self.assertEqual(server.max_upload_bytes("nonsense"), 32 * 1024 * 1024)

    def test_6_mb_upload_now_accepted(self):
        self.assertEqual(self.client.post("/sync/food-log", json=self.big(6), headers=GOOD).status_code, 200)

    def test_too_large_upload_refused_with_json_and_limit(self):
        server.app.config["MAX_CONTENT_LENGTH"] = 1024 * 1024
        r = self.client.post("/sync/food-log", json=self.big(2), headers=GOOD)
        self.assertEqual(r.status_code, 413)
        self.assertTrue(r.is_json)
        self.assertIn("too large", r.get_json()["error"])
        self.assertIn("1 MB", r.get_json()["error"])
        self.assertFalse(os.path.exists(server.FOOD_LOG_PATH))

    def test_same_upload_accepted_when_limit_raised(self):
        server.app.config["MAX_CONTENT_LENGTH"] = 1024 * 1024
        self.assertEqual(self.client.post("/sync/food-log", json=self.big(2), headers=GOOD).status_code, 413)
        server.app.config["MAX_CONTENT_LENGTH"] = 4 * 1024 * 1024
        self.assertEqual(self.client.post("/sync/food-log", json=self.big(2), headers=GOOD).status_code, 200)


class DamagedFileTests(ServerTestCase):
    def damage(self, text):
        os.makedirs(server.GARMIN_DIR, exist_ok=True)
        with open(server.FOOD_LOG_PATH, "w") as f:
            f.write(text)

    def test_damaged_file_is_not_overwritten(self):
        for text in ('{"logs": [{"da', "", "null", "[1, 2]"):
            self.damage(text)
            with self.assertLogs(server.app.logger, "ERROR") as logs:
                r = self.client.post("/sync/food-log", json=day_log(entry("a")), headers=GOOD)
            self.assertEqual(r.status_code, 500, text)
            self.assertTrue(r.is_json)
            self.assertIn("damaged", r.get_json()["error"])
            self.assertIn(server.FOOD_LOG_PATH, logs.output[0])
            with open(server.FOOD_LOG_PATH) as f:
                self.assertEqual(f.read(), text)
            self.assertFalse(os.path.isdir(os.path.join(server.GARMIN_DIR, "backups")))

    def test_reading_a_damaged_file_gives_json_error(self):
        self.damage("{broken")
        with self.assertLogs(server.app.logger, "ERROR"):
            r = self.client.get("/sync/food-log", headers=GOOD)
        self.assertEqual(r.status_code, 500)
        self.assertTrue(r.is_json)


class JsonErrorTests(ServerTestCase):
    def test_404_405_and_500_are_json(self):
        r = self.client.get("/nope", headers=GOOD)
        self.assertEqual(r.status_code, 404)
        self.assertTrue(r.is_json)
        r = self.client.delete("/sync/food-log", headers=GOOD)
        self.assertEqual(r.status_code, 405)
        self.assertTrue(r.is_json)
        self.assertIn("POST", r.headers.get("Allow", ""))
        with open(os.path.join(self.tmp, "afile"), "w") as f:
            f.write("x")
        server.GARMIN_DIR = server.FOOD_LOG_PATH = server.TARGETS_PATH = os.path.join(self.tmp, "afile", "x")
        server.FOOD_LOG_PATH += ".json"
        server.TARGETS_PATH += ".json"
        with self.assertLogs(server.app.logger, "ERROR"):
            r = self.client.post("/sync/targets", json={"kcal": 1}, headers=GOOD)
        self.assertEqual(r.status_code, 500)
        self.assertTrue(r.is_json)
        self.assertEqual(r.get_json(), {"error": "Server error"})

    def test_error_replies_still_carry_cors_headers(self):
        r = self.client.get("/nope", headers=dict(GOOD, Origin="https://macroslog.co.uk"))
        self.assertEqual(r.headers.get("Access-Control-Allow-Origin"), "https://macroslog.co.uk")


class DataPathTests(unittest.TestCase):
    def path_in_new_process(self, **env_changes):
        env = {k: v for k, v in os.environ.items() if k not in ("SYNC_DATA_DIR", "SYNC_API_KEY")}
        env.update(env_changes)
        code = "import server; print(server.GARMIN_DIR); print(server.FOOD_LOG_PATH); print(server.TARGETS_PATH)"
        r = subprocess.run([sys.executable, "-c", code], cwd=HERE, env=env, capture_output=True, text=True, timeout=20)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout.split("\n")[:3]

    def test_default_path_is_unchanged(self):
        home = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, home, True)
        folder = os.path.join(home, ".claude", "garmin-tools")
        self.assertEqual(self.path_in_new_process(HOME=home),
                         [folder, os.path.join(folder, "food_log_export.json"), os.path.join(folder, "macro_targets.json")])

    def test_data_dir_can_be_set(self):
        folder = os.path.join(tempfile.mkdtemp(), "elsewhere")
        self.addCleanup(shutil.rmtree, os.path.dirname(folder), True)
        self.assertEqual(self.path_in_new_process(SYNC_DATA_DIR=folder),
                         [folder, os.path.join(folder, "food_log_export.json"), os.path.join(folder, "macro_targets.json")])

    def test_blank_setting_means_default(self):
        home = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, home, True)
        got = self.path_in_new_process(HOME=home, SYNC_DATA_DIR="  ")
        self.assertEqual(got[0], os.path.join(home, ".claude", "garmin-tools"))

    def test_files_land_in_the_custom_folder(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        saved = (server.SYNC_API_KEY, server.GARMIN_DIR, server.FOOD_LOG_PATH)
        self.addCleanup(lambda: (setattr(server, "SYNC_API_KEY", saved[0]), setattr(server, "GARMIN_DIR", saved[1]),
                                 setattr(server, "FOOD_LOG_PATH", saved[2])))
        server.SYNC_API_KEY = KEY
        server.GARMIN_DIR = server.data_dir(os.path.join(tmp, "custom"))
        server.FOOD_LOG_PATH = os.path.join(server.GARMIN_DIR, "food_log_export.json")
        r = server.app.test_client().post("/sync/food-log", json={"logs": []}, headers=GOOD)
        self.assertEqual(r.status_code, 200)
        self.assertTrue(os.path.exists(os.path.join(tmp, "custom", "food_log_export.json")))


if __name__ == "__main__":
    unittest.main()
