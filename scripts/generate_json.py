import argparse
import json
import math
import os
import sys

from sync_machine import (
    DEFAULT_BACKUP_DIR,
    DEFAULT_DATA_JSON,
    PhotoSyncMachine,
    SyncState,
    atomic_write_json,
    create_backup,
    is_placeholder_secret,
    reconcile_photos,
)

DATA_JSON = DEFAULT_DATA_JSON
BACKUP_DIR = DEFAULT_BACKUP_DIR


def get_gcd(a, b):
    return math.gcd(a, b)


def load_existing(filepath):
    try:
        with open(filepath, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data.get("photos", [])
    except FileNotFoundError:
        return []
    except json.JSONDecodeError:
        print(f"Warning: could not parse {filepath}; starting fresh.", file=sys.stderr)
        return []


def build_new_entry(res, folder_path):
    meta = res.get("image_metadata", {}) or {}
    w, h = res.get("width", 0), res.get("height", 0)

    if w > 0 and h > 0:
        common = get_gcd(w, h)
        simple_ratio = f"{w // common}:{h // common}"
    else:
        simple_ratio = "Unknown"

    if folder_path:
        category_name = str(folder_path).split("/")[-1].replace("-", " ").replace("_", " ").title()
    else:
        category_name = "General"

    raw_filename = res.get("filename")
    clean_title = (
        str(raw_filename).replace("-", " ").replace("_", " ").title()
        if raw_filename
        else "Untitled"
    )

    return {
        "id": "",
        "publicId": res.get("public_id", ""),
        "title": clean_title,
        "category": category_name,
        "year": (res.get("created_at") or "2026")[:4],
        "_created_at": res.get("created_at"),  # temp field for sorting
        "aspectRatio": simple_ratio,
        "orientation": "landscape" if w > h else "portrait",
        "exif": {
            "camera": meta.get("Model", "Unknown"),
            "lens": meta.get("LensModel", "Unknown"),
            "aperture": f"f/{meta.get('FNumber')}" if meta.get("FNumber") else "N/A",
            "shutter": f"{meta.get('ExposureTime')}s" if meta.get("ExposureTime") else "N/A",
            "iso": str(meta.get("ISO", "N/A")),
        },
    }


def fetch_cloudinary_resources(cloudinary_api):
    results = []
    root_folder = ""

    if root_folder:
        print(f"Scanning subfolders of: {root_folder}...")
        folder_resp = cloudinary_api.subfolders(root_folder, max_results=500)
    else:
        print("Scanning all root folders...")
        folder_resp = cloudinary_api.root_folders(max_results=500)

    folder_paths = [f["path"] for f in folder_resp.get("folders", [])]
    folder_paths.append(root_folder)

    for folder_path in folder_paths:
        display_name = folder_path if folder_path else "Root"
        print(f"Fetching images from: {display_name}...")

        resources = cloudinary_api.resources(
            type="upload",
            prefix=folder_path,
            image_metadata=True,
            max_results=500,
        )

        for res in resources.get("resources", []):
            pid = res.get("public_id", "")
            current_file_path = pid.rsplit("/", 1)[0] if "/" in pid else ""
            if current_file_path != folder_path:
                continue
            results.append((res, folder_path))

    return results


def sync_photos(
    *,
    data_json: str = DATA_JSON,
    backup_dir: str = BACKUP_DIR,
    dry_run: bool = False,
    json_report: bool = False,
    resource_fetcher=None,
) -> PhotoSyncMachine:
    machine = PhotoSyncMachine(
        workflow="cloudinary_sync",
        dry_run=dry_run,
        target_path=os.path.abspath(data_json),
    )

    try:
        machine.transition(SyncState.VALIDATING, detail="Checking Cloudinary credentials and dependencies")

        cloudinary_api = None
        if resource_fetcher is None:
            try:
                import cloudinary
                import cloudinary.api as _cloudinary_api
                from dotenv import load_dotenv
            except ImportError as exc:
                machine.fail(f"Missing required dependency: {exc}")
                if json_report:
                    print(json.dumps(machine.to_dict(), indent=2))
                return machine

            load_dotenv()

            cloud_name = os.getenv("CLOUDINARY_CLOUD_NAME")
            api_key = os.getenv("CLOUDINARY_API_KEY")
            api_secret = os.getenv("CLOUDINARY_API_SECRET")

            missing = [
                name
                for name, val in (
                    ("CLOUDINARY_CLOUD_NAME", cloud_name),
                    ("CLOUDINARY_API_KEY", api_key),
                    ("CLOUDINARY_API_SECRET", api_secret),
                )
                if is_placeholder_secret(val)
            ]
            if missing:
                machine.fail(
                    f"Cloudinary credentials missing or placeholder in .env: {', '.join(missing)}"
                )
                if json_report:
                    print(json.dumps(machine.to_dict(), indent=2))
                return machine

            cloudinary.config(
                cloud_name=cloud_name,
                api_key=api_key,
                api_secret=api_secret,
                secure=True,
            )
            cloudinary_api = _cloudinary_api

        machine.transition(SyncState.LOADING_SOURCE, detail="Fetching remote Cloudinary resources")
        if not json_report:
            print("Fetching assets from Cloudinary...")

        cloudinary_assets = (
            resource_fetcher()
            if resource_fetcher is not None
            else fetch_cloudinary_resources(cloudinary_api)
        )
        incoming_entries = [build_new_entry(res, fp) for res, fp in cloudinary_assets]

        machine.transition(SyncState.LOADING_TARGET, detail=f"Loading {data_json}")
        existing_photos = load_existing(data_json)

        if not dry_run and os.path.exists(data_json):
            machine.transition(SyncState.BACKING_UP, detail=f"Backing up {data_json}")
            machine.backup_path = create_backup(data_json, backup_dir)
            if not json_report and machine.backup_path:
                print(f"Backup created at: {machine.backup_path}")

        machine.transition(SyncState.RECONCILING, detail="Reconciling remote assets with local catalog")
        merged, stats = reconcile_photos(
            existing_photos,
            incoming_entries,
            sort_new_by_created_at=True,
            reindex_ids=True,
        )
        machine.stats = stats

        if not json_report:
            for pid in stats["removed_ids"]:
                print(f"  Removing deleted photo: {pid}")
            for pid in stats["added_ids"]:
                print(f"  Adding new photo: {pid}")

        if dry_run:
            machine.transition(SyncState.COMPLETED, detail="Dry run complete; no files written")
        else:
            machine.transition(SyncState.WRITING, detail=f"Atomically writing {data_json}")
            atomic_write_json(data_json, {"photos": merged})
            machine.transition(SyncState.COMPLETED, detail="Sync complete")

        if json_report:
            print(json.dumps(machine.to_dict(), indent=2))
        else:
            print("-" * 40)
            print("Dry run complete!" if dry_run else "Sync complete!")
            print(f"  Total photos : {stats['total']}")
            print(f"  Added        : {stats['added']}")
            print(f"  Removed      : {stats['removed']}")
            print(f"  Preserved    : {stats['preserved']}")
            print(f"Output path  : {os.path.abspath(data_json)}")

        return machine
    except Exception as exc:
        machine.fail(str(exc))
        if json_report:
            print(json.dumps(machine.to_dict(), indent=2))
        else:
            print(f"Error during Cloudinary sync: {exc}", file=sys.stderr)
        return machine


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="Sync Cloudinary gallery assets into data/photos.json")
    parser.add_argument("--target", default=DATA_JSON, help="Target photos.json path")
    parser.add_argument("--backup-dir", default=BACKUP_DIR, help="Backup directory path")
    parser.add_argument("--dry-run", action="store_true", help="Compute diff without modifying files")
    parser.add_argument("--json-report", action="store_true", help="Output structured JSON state machine report")
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    machine = sync_photos(
        data_json=args.target,
        backup_dir=args.backup_dir,
        dry_run=args.dry_run,
        json_report=args.json_report,
    )
    if machine.state == SyncState.FAILED and not args.json_report:
        print(f"Sync failed: {machine.error}", file=sys.stderr)
    return 0 if machine.state == SyncState.COMPLETED else 1


if __name__ == "__main__":
    sys.exit(main())
