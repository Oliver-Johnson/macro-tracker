"""Tests for the sync server. Run with: python -m unittest sync-server/test_server.py"""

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
        self.assertEqual(self.client.put("/sync/state", data="nope").status_code, 400)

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
        self.client.post("/sync/food-log", json={"logs": [{"date": "d", "entries": [{"id": "a", "fibre": 0}]}]})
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
        with server.STATE_LOCK:  # a two-way sync is writing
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
        # Today's beta app sends {"version": 1, "updatedAt": ...} and nothing else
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
        now = server.datetime.datetime(2026, 12, 2, 12, tzinfo=server.datetime.timezone.utc)
        names = []
        for day in range(1, 31):  # 30 days of history, 3 copies a day
            for hour in (8, 12, 20):
                stamp = (now - server.datetime.timedelta(days=day, hours=-hour + 12)).strftime("%Y%m%dT%H%M%S%fZ")
                names.append(f"food_log_export-{stamp}.json")
        for hour in range(12):  # and 12 copies today
            names.append(f"food_log_export-20261202T{hour:02d}0000000000Z.json")
        for n in names:
            open(os.path.join(folder, n), "w").close()
        server.prune_backups(now)
        kept = sorted(os.listdir(folder))
        self.assertEqual(kept[-10:], sorted(names)[-10:])  # the 10 newest
        days = sorted({n[16:24] for n in kept})
        self.assertEqual(days[0], "20261118")  # one a day back to 14 days ago, nothing older
        self.assertEqual(len(kept), 10 + 14)  # today's 10 newest + one for each earlier day

    def test_api_key_is_required_when_set(self):
        server.SYNC_API_KEY = "secret"
        self.assertEqual(self.client.get("/sync/state").status_code, 401)
        ok = self.client.get("/sync/state", headers={"Authorization": "Bearer secret"})
        self.assertEqual(ok.status_code, 200)


if __name__ == "__main__":
    unittest.main()
