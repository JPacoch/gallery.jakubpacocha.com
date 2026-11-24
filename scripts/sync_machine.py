"""Explicit finite state machine and safe file utilities for photo catalog syncing."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
import json
import os
import shutil
import tempfile
from typing import Any, Dict, Iterable, List, Optional, Tuple


REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DATA_JSON = os.path.join(REPO_ROOT, "data", "photos.json")
DEFAULT_BACKUP_DIR = os.path.join(REPO_ROOT, "data", "backups")

PLACEHOLDER_VALUES = {
    "",
    "your_cloud_name",
    "your_key",
    "your_secret",
    "changeme",
    "placeholder",
}


class SyncState(str, Enum):
    IDLE = "idle"
    VALIDATING = "validating"
    LOADING_SOURCE = "loading_source"
    LOADING_TARGET = "loading_target"
    BACKING_UP = "backing_up"
    RECONCILING = "reconciling"
    WRITING = "writing"
    COMPLETED = "completed"
    FAILED = "failed"


TRANSITIONS: Dict[SyncState, Tuple[SyncState, ...]] = {
    SyncState.IDLE: (SyncState.VALIDATING, SyncState.FAILED),
    SyncState.VALIDATING: (SyncState.LOADING_SOURCE, SyncState.FAILED),
    SyncState.LOADING_SOURCE: (SyncState.LOADING_TARGET, SyncState.FAILED),
    SyncState.LOADING_TARGET: (
        SyncState.BACKING_UP,
        SyncState.RECONCILING,
        SyncState.WRITING,
        SyncState.FAILED,
    ),
    SyncState.BACKING_UP: (SyncState.RECONCILING, SyncState.FAILED),
    SyncState.RECONCILING: (SyncState.WRITING, SyncState.COMPLETED, SyncState.FAILED),
    SyncState.WRITING: (SyncState.COMPLETED, SyncState.FAILED),
    SyncState.COMPLETED: (),
    SyncState.FAILED: (),
}


class InvalidTransitionError(RuntimeError):
    """Raised when attempting an undeclared state machine transition."""


@dataclass(frozen=True)
class TransitionRecord:
    seq: int
    timestamp: str
    from_state: str
    to_state: str
    detail: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "seq": self.seq,
            "timestamp": self.timestamp,
            "from": self.from_state,
            "to": self.to_state,
            "detail": self.detail,
        }


@dataclass
class PhotoSyncMachine:
    """Validated finite state machine for photo catalog synchronization pipelines."""

    workflow: str
    dry_run: bool = False
    state: SyncState = SyncState.IDLE
    error: Optional[str] = None
    backup_path: Optional[str] = None
    target_path: Optional[str] = None
    stats: Dict[str, Any] = field(
        default_factory=lambda: {
            "total": 0,
            "added": 0,
            "removed": 0,
            "preserved": 0,
        }
    )
    history: List[TransitionRecord] = field(default_factory=list)

    def can_transition(self, next_state: SyncState) -> bool:
        return next_state in TRANSITIONS[self.state]

    def transition(self, next_state: SyncState, detail: Optional[str] = None) -> SyncState:
        if not self.can_transition(next_state):
            raise InvalidTransitionError(
                f"Invalid sync transition: {self.state.value} -> {next_state.value}"
            )
        prev = self.state
        self.state = next_state
        self.history.append(
            TransitionRecord(
                seq=len(self.history) + 1,
                timestamp=datetime.now(timezone.utc).isoformat(),
                from_state=prev.value,
                to_state=next_state.value,
                detail=detail,
            )
        )
        return self.state

    def fail(self, error: str) -> SyncState:
        self.error = str(error)
        if self.state not in (SyncState.COMPLETED, SyncState.FAILED):
            self.transition(SyncState.FAILED, detail=self.error)
        return self.state

    def to_dict(self) -> Dict[str, Any]:
        return {
            "workflow": self.workflow,
            "state": self.state.value,
            "dry_run": self.dry_run,
            "error": self.error,
            "backup_path": self.backup_path,
            "target_path": self.target_path,
            "stats": dict(self.stats),
            "history": [rec.to_dict() for rec in self.history],
        }

    @staticmethod
    def to_mermaid() -> str:
        lines = ["stateDiagram-v2", f"    [*] --> {SyncState.IDLE.value}"]
        for source, targets in TRANSITIONS.items():
            for target in targets:
                lines.append(f"    {source.value} --> {target.value}")
        return "\n".join(lines)


def is_placeholder_secret(value: Optional[str]) -> bool:
    if value is None:
        return True
    normalized = str(value).strip().lower()
    return normalized in PLACEHOLDER_VALUES


def create_backup(filepath: str, backup_dir: str = DEFAULT_BACKUP_DIR) -> Optional[str]:
    if not os.path.exists(filepath):
        return None
    os.makedirs(backup_dir, exist_ok=True)
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    filename = os.path.basename(filepath)
    backup_path = os.path.join(backup_dir, f"{filename}.{timestamp}.bak")
    shutil.copy2(filepath, backup_path)
    return backup_path


def atomic_write_json(filepath: str, data: Dict[str, Any]) -> None:
    """Write JSON atomically via temp file in the target directory + os.replace."""
    target_dir = os.path.dirname(os.path.abspath(filepath))
    os.makedirs(target_dir, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=".photos_", suffix=".tmp", dir=target_dir)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, filepath)
    except Exception:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        raise


def reconcile_photos(
    existing_photos: Iterable[Dict[str, Any]],
    incoming_photos: Iterable[Dict[str, Any]],
    *,
    sort_new_by_created_at: bool = False,
    reindex_ids: bool = False,
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """Reconcile existing catalog entries against incoming source entries by publicId."""
    existing_list = [dict(item) for item in existing_photos]
    incoming_list = [dict(item) for item in incoming_photos]

    incoming_ids = {item.get("publicId") for item in incoming_list if item.get("publicId")}
    existing_ids = {item.get("publicId") for item in existing_list if item.get("publicId")}

    merged: List[Dict[str, Any]] = []
    removed_ids: List[str] = []
    for entry in existing_list:
        pid = entry.get("publicId")
        if pid in incoming_ids:
            merged.append(entry)
        else:
            removed_ids.append(str(pid or ""))

    new_entries: List[Dict[str, Any]] = []
    added_ids: List[str] = []
    seen_new: set[str] = set()
    for entry in incoming_list:
        pid = entry.get("publicId")
        if pid and pid not in existing_ids and pid not in seen_new:
            seen_new.add(pid)
            new_entries.append(entry)
            added_ids.append(str(pid))

    if sort_new_by_created_at:
        new_entries.sort(key=lambda item: item.get("_created_at") or "")

    merged.extend(new_entries)

    for idx, entry in enumerate(merged, 1):
        if reindex_ids:
            entry["id"] = str(idx)
        entry.pop("_created_at", None)

    stats = {
        "total": len(merged),
        "added": len(added_ids),
        "removed": len(removed_ids),
        "preserved": len(merged) - len(added_ids),
        "added_ids": added_ids,
        "removed_ids": removed_ids,
    }
    return merged, stats
