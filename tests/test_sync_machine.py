import json
import os
import sys
import tempfile
import unittest

SCRIPTS_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts")
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

import generate_json  # noqa: E402
import sync_json  # noqa: E402
from sync_machine import (  # noqa: E402
    InvalidTransitionError,
    PhotoSyncMachine,
    SyncState,
    atomic_write_json,
    is_placeholder_secret,
    reconcile_photos,
)


class TestPhotoSyncMachine(unittest.TestCase):
    def test_valid_transitions_and_invalid_transition_guard(self):
        m = PhotoSyncMachine(workflow="test")
        self.assertEqual(m.state, SyncState.IDLE)
        m.transition(SyncState.VALIDATING)
        m.transition(SyncState.LOADING_SOURCE)
        m.transition(SyncState.LOADING_TARGET)
        m.transition(SyncState.BACKING_UP)
        m.transition(SyncState.RECONCILING)
        m.transition(SyncState.WRITING)
        m.transition(SyncState.COMPLETED)

        with self.assertRaises(InvalidTransitionError):
            m.transition(SyncState.VALIDATING)

        mermaid = PhotoSyncMachine.to_mermaid()
        self.assertIn("stateDiagram-v2", mermaid)
        self.assertIn("reconciling --> writing", mermaid)

    def test_placeholder_secret_detection(self):
        self.assertTrue(is_placeholder_secret(None))
        self.assertTrue(is_placeholder_secret(""))
        self.assertTrue(is_placeholder_secret("your_cloud_name"))
        self.assertTrue(is_placeholder_secret("YOUR_SECRET"))
        self.assertFalse(is_placeholder_secret("den0uvu8n"))

    def test_reconcile_photos_preserves_removes_adds_and_reindexes(self):
        existing = [
            {"id": "1", "publicId": "keep_me", "title": "Custom Title"},
            {"id": "2", "publicId": "delete_me", "title": "Old"},
        ]
        incoming = [
            {"id": "", "publicId": "keep_me", "title": "Default Title", "_created_at": "2026-01-01"},
            {"id": "", "publicId": "new_b", "title": "New B", "_created_at": "2026-03-01"},
            {"id": "", "publicId": "new_a", "title": "New A", "_created_at": "2026-02-01"},
        ]
        merged, stats = reconcile_photos(
            existing, incoming, sort_new_by_created_at=True, reindex_ids=True
        )
        self.assertEqual([p["publicId"] for p in merged], ["keep_me", "new_a", "new_b"])
        self.assertEqual([p["id"] for p in merged], ["1", "2", "3"])
        self.assertEqual(merged[0]["title"], "Custom Title")
        self.assertNotIn("_created_at", merged[1])
        self.assertEqual(stats["added"], 2)
        self.assertEqual(stats["removed"], 1)
        self.assertEqual(stats["preserved"], 1)

    def test_local_sync_end_to_end_and_dry_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = os.path.join(tmp, "photos.json")
            target = os.path.join(tmp, "data", "photos.json")
            backups = os.path.join(tmp, "data", "backups")

            atomic_write_json(
                source,
                {"photos": [{"id": "1", "publicId": "a"}, {"id": "2", "publicId": "b"}]},
            )
            atomic_write_json(
                target,
                {"photos": [{"id": "1", "publicId": "a", "title": "Keep"}, {"id": "9", "publicId": "gone"}]},
            )

            dry = sync_json.sync_photos(
                source_json=source,
                target_json=target,
                backup_dir=backups,
                dry_run=True,
                json_report=False,
            )
            self.assertEqual(dry.state, SyncState.COMPLETED)
            self.assertIsNone(dry.backup_path)
            # Dry run must not mutate target
            with open(target, "r", encoding="utf-8") as f:
                self.assertEqual(len(json.load(f)["photos"]), 2)

            real = sync_json.sync_photos(
                source_json=source,
                target_json=target,
                backup_dir=backups,
                dry_run=False,
                json_report=False,
            )
            self.assertEqual(real.state, SyncState.COMPLETED)
            self.assertTrue(os.path.exists(real.backup_path))
            with open(target, "r", encoding="utf-8") as f:
                synced = json.load(f)["photos"]
            self.assertEqual([p["publicId"] for p in synced], ["a", "b"])
            self.assertEqual(synced[0]["title"], "Keep")

    def test_local_sync_missing_source_fails_cleanly(self):
        with tempfile.TemporaryDirectory() as tmp:
            machine = sync_json.sync_photos(
                source_json=os.path.join(tmp, "missing.json"),
                target_json=os.path.join(tmp, "target.json"),
                backup_dir=os.path.join(tmp, "backups"),
            )
            self.assertEqual(machine.state, SyncState.FAILED)
            self.assertIn("not found", machine.error)

    def test_cloudinary_sync_with_mock_fetcher(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = os.path.join(tmp, "photos.json")
            backups = os.path.join(tmp, "backups")
            atomic_write_json(
                target,
                {"photos": [{"id": "1", "publicId": "scotland/p1", "title": "Edited"}]},
            )

            def fake_fetcher():
                return [
                    (
                        {
                            "public_id": "scotland/p1",
                            "filename": "p1",
                            "width": 4000,
                            "height": 3000,
                            "created_at": "2026-01-01T00:00:00Z",
                            "image_metadata": {"Model": "OM-D"},
                        },
                        "scotland",
                    ),
                    (
                        {
                            "public_id": "35mm/p2",
                            "filename": "sunset-road",
                            "width": 3000,
                            "height": 2000,
                            "created_at": "2026-05-01T00:00:00Z",
                            "image_metadata": {},
                        },
                        "35mm",
                    ),
                ]

            machine = generate_json.sync_photos(
                data_json=target,
                backup_dir=backups,
                resource_fetcher=fake_fetcher,
            )
            self.assertEqual(machine.state, SyncState.COMPLETED)
            self.assertEqual(machine.stats["total"], 2)
            self.assertEqual(machine.stats["added"], 1)
            self.assertEqual(machine.stats["preserved"], 1)
            with open(target, "r", encoding="utf-8") as f:
                data = json.load(f)["photos"]
            self.assertEqual(data[0]["title"], "Edited")
            self.assertEqual(data[1]["title"], "Sunset Road")
            self.assertEqual(data[1]["aspectRatio"], "3:2")


if __name__ == "__main__":
    unittest.main()
