"""Tests for sync-server authentication, CORS and file handling. Run: python -m unittest test_auth"""

import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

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


if __name__ == "__main__":
    unittest.main()
