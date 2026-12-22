"""Tests for the sync server. Run with: python -m unittest sync-server/test_server.py"""

import datetime
import json
import os
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import server  # noqa: E402


class SyncServerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        server.GARMIN_DIR = self.tmp.name
        server.FOOD_LOG_PATH = os.path.join(self.tmp.name, "food_log_export.json")
        server.TARGETS_PATH = os.path.join(self.tmp.name, "macro_targets.json")
        server.SYNC_API_KEY = ""
        self.client = server.app.test_client()

    def tearDown(self):
        self.tmp.cleanup()

    def get_state(self, rev=None):
        res = self.client.get("/sync/state" + (f"?rev={rev}" if rev else ""))
        self.assertEqual(res.status_code, 200)
        return res.get_json()

    def put_state(self, base_rev, data):
        return self.client.put("/sync/state", json={"baseRev": base_rev, "data": data})

    def test_empty_server_returns_empty_data(self):
        state = self.get_state()
        self.assertEqual(state["data"], {})
        self.assertTrue(state["rev"])

    def test_put_then_get_round_trips(self):
        rev = self.get_state()["rev"]
        data = {"logs": [{"date": "2026-10-06", "entries": [{"id": "a", "kcal": 100}]}], "_sync": {"version": 1}}
        res = self.put_state(rev, data)
        self.assertEqual(res.status_code, 200)
        new_rev = res.get_json()["rev"]
        state = self.get_state()
        stored = dict(state["data"])
        stamp = stored.pop("_sync")
        self.assertEqual(stored, {"logs": data["logs"]})
        self.assertEqual(stamp["version"], 1)
        self.assertEqual(state["rev"], new_rev)

    def test_reads_give_the_servers_clock(self):
        # The app dates deletion markers by this clock, not its own (which may be wrong)
        before = int(time.time() * 1000)
        state = self.get_state()
        unchanged = self.get_state(state["rev"])
        after = int(time.time() * 1000)
        for reply in (state, unchanged):
            self.assertIsInstance(reply["now"], int)
            self.assertTrue(before <= reply["now"] <= after)

    def test_upload_ids_sent_by_the_app_are_kept(self):
        # A device whose reply was lost looks for its upload's id among these
        rev = self.get_state()["rev"]
        sent = {"version": 2, "upload": "u2", "uploads": ["u2", "u1"]}
        self.assertEqual(self.put_state(rev, {"logs": [], "_sync": sent}).status_code, 200)
        stamp = self.get_state()["data"]["_sync"]
        self.assertEqual(stamp["upload"], "u2")
        self.assertEqual(stamp["uploads"], ["u2", "u1"])

    def test_an_older_app_that_sends_no_upload_list_keeps_it_going(self):
        # An app from before the list sends only its own id; the others' ids stay findable
        rev = self.get_state()["rev"]
        sent = {"version": 2, "upload": "u2", "uploads": ["u2", "u1"]}
        rev = self.put_state(rev, {"logs": [], "_sync": sent}).get_json()["rev"]
        rev = self.put_state(rev, {"logs": [], "_sync": {"version": 2, "upload": "old"}}).get_json()["rev"]
        self.assertEqual(self.get_state()["data"]["_sync"]["uploads"], ["old", "u2", "u1"])
        many = ["n%d" % i for i in range(server.UPLOADS_KEPT)]
        rev = self.put_state(rev, {"logs": [], "_sync": {"upload": "n0", "uploads": many}}).get_json()["rev"]
        self.put_state(rev, {"logs": [], "_sync": {"upload": "old2"}})
        self.assertEqual(self.get_state()["data"]["_sync"]["uploads"], ["old2"] + many[:-1])

    def test_stale_put_is_rejected(self):
        rev = self.get_state()["rev"]
        self.assertEqual(self.put_state(rev, {"logs": [], "_sync": {}}).status_code, 200)
        # A second device still holding the old revision must merge again
        res = self.put_state(rev, {"logs": [{"date": "x", "entries": []}], "_sync": {}})
        self.assertEqual(res.status_code, 409)
        self.assertEqual(self.get_state()["data"]["logs"], [])

    def test_unchanged_revision_skips_the_data(self):
        rev = self.get_state()["rev"]
        rev = self.put_state(rev, {"logs": [], "_sync": {}}).get_json()["rev"]
        state = self.get_state(rev)
        self.assertTrue(state["unchanged"])
        self.assertNotIn("data", state)

    def test_direct_file_edits_change_the_revision(self):
        rev = self.get_state()["rev"]
        rev = self.put_state(rev, {"logs": [{"date": "d", "entries": [{"id": "a", "fibre": 0}]}], "_sync": {}}).get_json()["rev"]
        with open(server.FOOD_LOG_PATH) as f:
            data = json.load(f)
        data["logs"][0]["entries"][0]["fibre"] = 4.2  # an agent filling in fibre
        with open(server.FOOD_LOG_PATH, "w") as f:
            json.dump(data, f)
        state = self.get_state(rev)
        self.assertNotIn("unchanged", state)
        self.assertEqual(state["data"]["logs"][0]["entries"][0]["fibre"], 4.2)

    def test_put_keeps_keys_the_app_does_not_know(self):
        with open(server.FOOD_LOG_PATH, "w") as f:
            json.dump({"logs": [], "agentNotes": {"x": 1}, "_sync": {}}, f)
        rev = self.get_state()["rev"]
        res = self.put_state(rev, {"logs": [{"date": "d", "entries": []}], "_sync": {}})
        self.assertEqual(res.status_code, 200)
        state = self.get_state()
        self.assertEqual(state["data"]["agentNotes"], {"x": 1})
        self.assertEqual(state["rev"], res.get_json()["rev"])

    def test_bad_put_body_is_rejected(self):
        self.assertEqual(self.client.put("/sync/state", json={"baseRev": "x"}).status_code, 400)
        self.assertEqual(self.client.put("/sync/state", data="nope", content_type="application/json").status_code, 400)
        # A body that does not say it is JSON is refused before it is read
        self.assertEqual(self.client.put("/sync/state", data="nope").status_code, 415)

    def test_put_that_is_not_json_is_refused_and_writes_nothing(self):
        rev = self.get_state()["rev"]
        body = json.dumps({"baseRev": rev, "data": {"logs": []}})
        for content_type in ("text/plain", None):
            kwargs = {"content_type": content_type} if content_type else {}
            res = self.client.put("/sync/state", data=body, **kwargs)
            self.assertEqual(res.status_code, 415, content_type)
        self.assertFalse(os.path.exists(server.FOOD_LOG_PATH))

    def test_data_of_the_wrong_shape_is_rejected(self):
        rev = self.get_state()["rev"]
        res = self.put_state(rev, {"logs": "not a list"})
        self.assertEqual(res.status_code, 400)
        self.assertIn("logs", res.get_json()["error"])
        self.assertEqual(self.put_state(rev, {"settings": []}).status_code, 400)
        self.assertFalse(os.path.exists(server.FOOD_LOG_PATH))

    def test_corrupt_file_is_not_overwritten(self):
        with open(server.FOOD_LOG_PATH, "w") as f:
            f.write("{not json")
        self.assertEqual(self.client.get("/sync/state").status_code, 500)
        self.assertEqual(self.put_state("whatever", {"logs": []}).status_code, 500)
        with open(server.FOOD_LOG_PATH) as f:
            self.assertEqual(f.read(), "{not json")

    def test_legacy_push_still_works_before_two_way_sync(self):
        res = self.client.post("/sync/food-log", json={"logs": [{"date": "d", "entries": [{"id": "a", "fibre": 0}]}]})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(self.client.get("/sync/food-log").get_json()["logs"][0]["date"], "d")

    def test_legacy_push_keeps_enriched_fibre(self):
        with open(server.FOOD_LOG_PATH, "w") as f:
            json.dump({"logs": [{"date": "d", "entries": [{"id": "a", "fibre": 3}]}]}, f)
        # Missing from the upload: filled from the stored copy (a 0 the app sends is kept; see test_auth)
        self.client.post("/sync/food-log", json={"logs": [{"date": "d", "entries": [{"id": "a"}]}]})
        self.assertEqual(self.client.get("/sync/food-log").get_json()["logs"][0]["entries"][0]["fibre"], 3)

    def test_legacy_push_cannot_overwrite_two_way_data(self):
        rev = self.get_state()["rev"]
        self.put_state(rev, {"logs": [{"date": "d", "entries": [{"id": "a"}]}], "_sync": {}})
        res = self.client.post("/sync/food-log", json={"logs": []})
        self.assertEqual(res.status_code, 409)
        # Not JSON: app versions before two-way sync show any JSON reply as "Synced to server"
        self.assertEqual(res.mimetype, "text/plain")
        self.assertIsNone(res.get_json(silent=True))
        self.assertEqual(len(self.get_state()["data"]["logs"]), 1)

    def test_legacy_push_never_overwrites_a_damaged_file(self):
        for damaged in ("{not json", "", "[]", "null"):
            with open(server.FOOD_LOG_PATH, "w") as f:
                f.write(damaged)
            res = self.client.post("/sync/food-log", json={"logs": []})
            self.assertEqual(res.status_code, 500)
            self.assertEqual(res.mimetype, "text/plain")
            with open(server.FOOD_LOG_PATH) as f:
                self.assertEqual(f.read(), damaged)

    def test_legacy_push_waits_for_a_two_way_sync_in_progress(self):
        with open(server.FOOD_LOG_PATH, "w") as f:
            json.dump({"logs": []}, f)
        statuses = []
        push = threading.Thread(target=lambda: statuses.append(
            self.client.post("/sync/food-log", json={"logs": []}).status_code))
        with server.WRITE_LOCK:  # a two-way sync is writing
            push.start()
            time.sleep(0.3)  # let the push reach the lock
            with open(server.FOOD_LOG_PATH, "w") as f:
                json.dump({"logs": [{"date": "d", "entries": [{"id": "a"}]}], "_sync": {}}, f)
        push.join(5)
        self.assertEqual(statuses, [409])
        self.assertEqual(len(self.get_state()["data"]["logs"]), 1)

    # ─── Identity, counter, deletion markers and backups ───────────────────────

    def entry_ids(self, data=None):
        data = data if data is not None else self.get_state()["data"]
        return sorted(e["id"] for d in data.get("logs", []) for e in d.get("entries", []))

    def test_uploads_get_an_id_and_a_counter_that_only_goes_up(self):
        rev = self.get_state()["rev"]
        first = self.put_state(rev, {"logs": [], "_sync": {"version": 2}}).get_json()
        self.assertTrue(first["id"])
        self.assertEqual(first["seq"], 1)
        # A client can't choose the id or the counter
        second = self.put_state(first["rev"], {"logs": [], "_sync": {"version": 2, "id": "mine", "seq": 99}}).get_json()
        self.assertEqual(second["id"], first["id"])
        self.assertEqual(second["seq"], 2)
        stamp = self.get_state()["data"]["_sync"]
        self.assertEqual((stamp["id"], stamp["seq"]), (first["id"], 2))

    def test_an_old_app_upload_keeps_the_id(self):
        rev = self.get_state()["rev"]
        first = self.put_state(rev, {"logs": [], "_sync": {"version": 2}}).get_json()
        # The beta app from October 2026 sends {"version": 1, "updatedAt": ...} and nothing else
        old = self.put_state(first["rev"], {"logs": [], "_sync": {"version": 1, "updatedAt": "x"}}).get_json()
        self.assertEqual((old["id"], old["seq"]), (first["id"], 2))

    def test_reset_gives_the_data_a_new_id(self):
        rev = self.get_state()["rev"]
        first = self.put_state(rev, {"logs": [], "_sync": {"version": 2}}).get_json()
        again = self.put_state(first["rev"], {"logs": [], "_sync": {"version": 2, "reset": True}}).get_json()
        self.assertNotEqual(again["id"], first["id"])
        self.assertEqual(again["seq"], 2)
        self.assertNotIn("reset", self.get_state()["data"]["_sync"])

    def test_records_left_out_without_a_deletion_marker_are_kept(self):
        rev = self.get_state()["rev"]
        data = {"logs": [{"date": "d1", "entries": [{"id": "a"}, {"id": "b"}]}, {"date": "d2", "entries": [{"id": "c"}]}],
                "recipes": [{"id": "r1"}, {"id": "r2"}], "weightLog": [{"date": "d1", "weight": 70}], "_sync": {}}
        rev = self.put_state(rev, data).get_json()["rev"]
        # An upload missing a, c, r2 and the weight, with a marker only for b... and a
        res = self.put_state(rev, {"logs": [{"date": "d1", "entries": [{"id": "b"}]}], "recipes": [{"id": "r1"}],
                                   "weightLog": [], "_deleted": {"entries": {"a": {"at": 1}}}, "_sync": {}})
        self.assertEqual(res.get_json()["restored"], 3)
        state = self.get_state()["data"]
        self.assertEqual(self.entry_ids(state), ["b", "c"])
        self.assertEqual(sorted(r["id"] for r in state["recipes"]), ["r1", "r2"])
        self.assertEqual(state["weightLog"], [{"date": "d1", "weight": 70}])
        # The markers stay in the file even when an older app's upload leaves them out
        rev = self.get_state()["rev"]
        self.put_state(rev, {"logs": [{"date": "d1", "entries": [{"id": "b"}]}], "_sync": {}})
        self.assertEqual(self.get_state()["data"]["_deleted"], {"entries": {"a": {"at": 1}}})
        self.assertEqual(self.entry_ids(), ["b", "c"])

    def backups(self):
        folder = server.backup_dir()
        return sorted(os.listdir(folder)) if os.path.isdir(folder) else []

    def test_each_change_keeps_a_copy_of_the_previous_file(self):
        rev = self.get_state()["rev"]
        rev = self.put_state(rev, {"logs": [{"date": "d", "entries": [{"id": "a"}]}], "_sync": {}}).get_json()["rev"]
        self.assertEqual(self.backups(), [])  # nothing to keep before the first write
        self.put_state(rev, {"logs": [], "_deleted": {"entries": {"a": {"at": 1}}}, "_sync": {}})
        names = self.backups()
        self.assertEqual(len(names), 1)
        with open(os.path.join(server.backup_dir(), names[0])) as f:
            self.assertEqual(self.entry_ids(json.load(f)), ["a"])
        # The one-way upload keeps a copy too
        os.remove(server.FOOD_LOG_PATH)
        self.client.post("/sync/food-log", json={"logs": []})
        self.client.post("/sync/food-log", json={"logs": [{"date": "d", "entries": []}]})
        self.assertEqual(len(self.backups()), 2)
        self.assertFalse([n for n in os.listdir(server.backup_dir()) if n.endswith(".tmp")])

    def test_backups_are_bounded(self):
        folder = server.backup_dir()
        os.makedirs(folder)
        now = datetime.datetime(2026, 12, 2, 12, tzinfo=datetime.timezone.utc)
        names = []
        for day in range(1, 31):  # 30 days of history, 3 copies a day
            for hour in (8, 12, 20):
                stamp = (now - datetime.timedelta(days=day, hours=-hour + 12)).strftime("%Y%m%dT%H%M%S%fZ")
                names.append(f"food_log_export-{stamp}.json")
        for hour in range(12):  # and 12 copies today
            names.append(f"food_log_export-20261202T{hour:02d}0000000000Z.json")
        for n in names:
            open(os.path.join(folder, n), "w").close()
        server.prune_backups(now)
        kept = sorted(os.listdir(folder))
        self.assertEqual(kept[-10:], sorted(names)[-10:])  # the 10 newest
        days = sorted({n[16:24] for n in kept})
        self.assertEqual(days[0], "20261119")  # one a day for the last 14 days (today is one of them), nothing older
        self.assertEqual(len(kept), 10 + 13)  # today's 10 newest + the newest of each of the 13 days before

    def test_api_key_is_required_when_set(self):
        server.SYNC_API_KEY = "secret"
        self.assertEqual(self.client.get("/sync/state").status_code, 401)
        ok = self.client.get("/sync/state", headers={"Authorization": "Bearer secret"})
        self.assertEqual(ok.status_code, 200)


class TwoWayRouteAuthTest(unittest.TestCase):
    """The two-way route (/sync/state) is behind the same checks as the others:
    a key, the allowed sites, and, without a key, only this computer's own names."""
    KEY = "two-way-test-key"

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = (server.SYNC_API_KEY, server.GARMIN_DIR, server.FOOD_LOG_PATH, server.TARGETS_PATH)
        server.GARMIN_DIR = os.path.join(self.tmp.name, "data")
        server.FOOD_LOG_PATH = os.path.join(server.GARMIN_DIR, "food_log_export.json")
        server.TARGETS_PATH = os.path.join(server.GARMIN_DIR, "macro_targets.json")
        server.SYNC_API_KEY = self.KEY
        self.client = server.app.test_client()

    def tearDown(self):
        (server.SYNC_API_KEY, server.GARMIN_DIR, server.FOOD_LOG_PATH, server.TARGETS_PATH) = self.saved
        self.tmp.cleanup()

    def auth(self, key):
        return {"Authorization": "Bearer " + key} if key is not None else {}

    def test_get_needs_the_right_key(self):
        for key in (None, "", "wrong", self.KEY + "x", self.KEY.upper()):
            self.assertEqual(self.client.get("/sync/state", headers=self.auth(key)).status_code, 401, key)
        self.assertEqual(self.client.get("/sync/state", headers={"Authorization": self.KEY}).status_code, 401)
        self.assertEqual(self.client.get("/sync/state", headers=self.auth(self.KEY)).status_code, 200)

    def test_put_needs_the_right_key_and_writes_nothing_without_it(self):
        rev = self.client.get("/sync/state", headers=self.auth(self.KEY)).get_json()["rev"]
        body = {"baseRev": rev, "data": {"logs": [{"date": "d", "entries": [{"id": "a"}]}], "_sync": {}}}
        for key in (None, "wrong"):
            self.assertEqual(self.client.put("/sync/state", json=body, headers=self.auth(key)).status_code, 401, key)
        self.assertFalse(os.path.exists(server.FOOD_LOG_PATH))
        res = self.client.put("/sync/state", json=body, headers=self.auth(self.KEY))
        self.assertEqual(res.status_code, 200)
        self.assertTrue(os.path.exists(server.FOOD_LOG_PATH))

    def test_put_without_json_type_gets_415_even_with_the_key(self):
        rev = self.client.get("/sync/state", headers=self.auth(self.KEY)).get_json()["rev"]
        body = json.dumps({"baseRev": rev, "data": {"logs": []}})
        res = self.client.put("/sync/state", data=body, content_type="text/plain", headers=self.auth(self.KEY))
        self.assertEqual(res.status_code, 415)
        self.assertFalse(os.path.exists(server.FOOD_LOG_PATH))

    def test_cors_preflight_for_put_from_the_app_sites_only(self):
        def preflight(origin):
            return self.client.options("/sync/state", headers={
                "Origin": origin, "Access-Control-Request-Method": "PUT",
                "Access-Control-Request-Headers": "authorization,content-type"})
        for origin in ("https://macroslog.co.uk", "https://beta.macroslog.co.uk", "http://localhost:8080"):
            r = preflight(origin)
            self.assertEqual(r.headers.get("Access-Control-Allow-Origin"), origin, origin)
            self.assertIn("PUT", r.headers.get("Access-Control-Allow-Methods", ""), origin)
            self.assertIn("authorization", r.headers.get("Access-Control-Allow-Headers", "").lower(), origin)
        self.assertIsNone(preflight("https://evil.example").headers.get("Access-Control-Allow-Origin"))

    def test_without_a_key_only_this_computers_names_are_answered(self):
        server.SYNC_API_KEY = ""
        self.assertEqual(self.client.get("/sync/state", headers={"Host": "localhost:5001"}).status_code, 200)
        for host in ("evil.example:5001", "abc.trycloudflare.com"):
            self.assertEqual(self.client.get("/sync/state", headers={"Host": host}).status_code, 403, host)
            res = self.client.put("/sync/state", json={"baseRev": "", "data": {"logs": []}}, headers={"Host": host})
            self.assertEqual(res.status_code, 403, host)
        self.assertFalse(os.path.exists(server.FOOD_LOG_PATH))

    def test_files_and_backups_are_private(self):
        import stat
        rev = self.client.get("/sync/state", headers=self.auth(self.KEY)).get_json()["rev"]
        rev = self.client.put("/sync/state", json={"baseRev": rev, "data": {"logs": [], "_sync": {}}},
                              headers=self.auth(self.KEY)).get_json()["rev"]
        self.client.put("/sync/state", json={"baseRev": rev, "data": {"logs": [], "_sync": {}}}, headers=self.auth(self.KEY))
        self.assertEqual(stat.S_IMODE(os.stat(server.FOOD_LOG_PATH).st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(os.stat(server.GARMIN_DIR).st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(os.stat(server.backup_dir()).st_mode), 0o700)
        names = os.listdir(server.backup_dir())
        self.assertEqual(len(names), 1)
        self.assertEqual(stat.S_IMODE(os.stat(os.path.join(server.backup_dir(), names[0])).st_mode), 0o600)

    def test_saving_works_where_permissions_cannot_be_changed(self):
        # Some file systems refuse chmod; the data must still be saved and backed up
        from unittest import mock

        def refuse(*args, **kwargs):
            raise PermissionError("chmod not supported")
        with mock.patch.object(server.os, "chmod", refuse):
            rev = self.client.get("/sync/state", headers=self.auth(self.KEY)).get_json()["rev"]
            for n in (1, 2):
                res = self.client.put("/sync/state", json={"baseRev": rev, "data": {"logs": [], "n": n, "_sync": {}}},
                                      headers=self.auth(self.KEY))
                self.assertEqual(res.status_code, 200)
                rev = res.get_json()["rev"]
            res = self.client.post("/sync/targets", json={"kcal": 1}, headers=self.auth(self.KEY))
            self.assertEqual(res.status_code, 200)
        self.assertEqual(server.read_store()["n"], 2)
        self.assertEqual(len(os.listdir(server.backup_dir())), 1)
        self.assertEqual(sorted(os.listdir(server.GARMIN_DIR)), ["backups", "food_log_export.json", "macro_targets.json"])


if __name__ == "__main__":
    unittest.main()
