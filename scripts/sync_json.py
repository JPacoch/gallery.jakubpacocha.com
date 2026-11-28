import argparse
import json
import os
import sys

from sync_machine import (
    DEFAULT_BACKUP_DIR,
    DEFAULT_DATA_JSON,
    PhotoSyncMachine,
    REPO_ROOT,
    SyncState,
    atomic_write_json,
    create_backup,
    reconcile_photos,
)

ROOT_JSON = "photos.json"
DATA_JSON = DEFAULT_DATA_JSON
BACKUP_DIR = DEFAULT_BACKUP_DIR


def resolve_source_path(source_path: str) -> str:
    if os.path.isabs(source_path) or os.path.exists(source_path):
        return source_path
    repo_candidate = os.path.join(REPO_ROOT, source_path)
    if os.path.exists(repo_candidate):
        return repo_candidate
    return source_path


def load_json(filepath):
    try:
        with open(filepath, "r", encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return None
    except json.JSONDecodeError:
        return None


def sync_photos(
    *,
    source_json: str = ROOT_JSON,
    target_json: str = DATA_JSON,
    backup_dir: str = BACKUP_DIR,
    dry_run: bool = False,
    json_report: bool = False,
) -> PhotoSyncMachine:
    resolved_source = resolve_source_path(source_json)
    machine = PhotoSyncMachine(
        workflow="local_json_sync",
        dry_run=dry_run,
        target_path=os.path.abspath(target_json),
    )

    try:
        machine.transition(SyncState.VALIDATING, detail="Validating local sync paths")
        if not json_report:
            print("Starting photo synchronization...")

        machine.transition(SyncState.LOADING_SOURCE, detail=f"Loading source catalog {resolved_source}")
        root_data = load_json(resolved_source)
        if not root_data or not isinstance(root_data.get("photos"), list):
            machine.fail(f"{resolved_source} not found or invalid.")
            if json_report:
                print(json.dumps(machine.to_dict(), indent=2))
            else:
                print(f"Error: {machine.error}", file=sys.stderr)
            return machine

        machine.transition(SyncState.LOADING_TARGET, detail=f"Loading target catalog {target_json}")
        current_data = load_json(target_json)

        if not current_data:
            new_photos = root_data.get("photos", [])
            machine.stats = {
                "total": len(new_photos),
                "added": len(new_photos),
                "removed": 0,
                "preserved": 0,
                "added_ids": [str(p.get("publicId", "")) for p in new_photos],
                "removed_ids": [],
            }
            if dry_run:
                machine.transition(SyncState.RECONCILING, detail="Bootstrap preview (target missing)")
                machine.transition(SyncState.COMPLETED, detail="Dry run bootstrap complete")
            else:
                if not json_report:
                    print(f"Warning: {target_json} not found. Creating new from source.")
                machine.transition(SyncState.WRITING, detail=f"Bootstrapping {target_json}")
                atomic_write_json(target_json, root_data)
                machine.transition(SyncState.COMPLETED, detail="Bootstrap write complete")

            if json_report:
                print(json.dumps(machine.to_dict(), indent=2))
            return machine

        if not dry_run and os.path.exists(target_json):
            machine.transition(SyncState.BACKING_UP, detail=f"Backing up {target_json}")
            machine.backup_path = create_backup(target_json, backup_dir)
            if not json_report and machine.backup_path:
                print(f"Backup created at: {machine.backup_path}")

        machine.transition(SyncState.RECONCILING, detail="Reconciling source and target photo lists")
        synced_list, stats = reconcile_photos(
            current_data.get("photos", []),
            root_data.get("photos", []),
            sort_new_by_created_at=False,
            reindex_ids=False,
        )
        machine.stats = stats

        if not json_report:
            for pid in stats["removed_ids"]:
                print(f"Removing deleted photo: {pid}")
            for pid in stats["added_ids"]:
                print(f"Adding new photo: {pid}")

        if dry_run:
            machine.transition(SyncState.COMPLETED, detail="Dry run complete; no files written")
        else:
            machine.transition(SyncState.WRITING, detail=f"Atomically writing {target_json}")
            atomic_write_json(target_json, {"photos": synced_list})
            machine.transition(SyncState.COMPLETED, detail="Sync complete")

        if json_report:
            print(json.dumps(machine.to_dict(), indent=2))
        else:
            print("-" * 30)
            print("Dry run complete!" if dry_run else "Sync complete!")
            print(f"Total photos: {stats['total']}")
            print(f"Added: {stats['added']}")
            print(f"Removed: {stats['removed']}")

        return machine
    except Exception as exc:
        machine.fail(str(exc))
        if json_report:
            print(json.dumps(machine.to_dict(), indent=2))
        else:
            print(f"Error during local sync: {exc}", file=sys.stderr)
        return machine


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="Sync a local photos.json into data/photos.json")
    parser.add_argument("--source", default=ROOT_JSON, help="Source photos.json path")
    parser.add_argument("--target", default=DATA_JSON, help="Target data/photos.json path")
    parser.add_argument("--backup-dir", default=BACKUP_DIR, help="Backup directory path")
    parser.add_argument("--dry-run", action="store_true", help="Preview diff without writing")
    parser.add_argument("--json-report", action="store_true", help="Output structured JSON state machine report")
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    machine = sync_photos(
        source_json=args.source,
        target_json=args.target,
        backup_dir=args.backup_dir,
        dry_run=args.dry_run,
        json_report=args.json_report,
    )
    return 0 if machine.state == SyncState.COMPLETED else 1


if __name__ == "__main__":
    sys.exit(main())
