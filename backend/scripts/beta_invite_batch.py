"""Prepare exactly 30 one-use learner invitations offline; never open any DB.

Plaintext stays in a NEW private directory outside the checkout. Only the
hash-only registration manifest may be transferred to a server operator.
This tool does not set Windows ACLs, send emails, read .env or register invites.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import uuid

ROOT = Path(__file__).resolve().parents[2]
FORMAT = "wenyan-learner-invite-batch-v1"
COUNT = 30
MAX_HOURS = 168
TOLERANCE_SECONDS = 120
HEX = re.compile(r"[0-9a-f]{64}\Z")
TOP_KEYS = {"format", "batch_id", "count", "expires_at", "invites"}
ROW_KEYS = {"id", "token_hash", "role"}


class InviteBatchError(ValueError):
    """Operator-safe constant codes, never invitation material."""


def _uuid(value) -> bool:
    if not isinstance(value, str):
        return False
    try:
        parsed = uuid.UUID(value)
        return str(parsed) == value and parsed.version == 4
    except ValueError:
        return False


def _utc(value) -> datetime:
    if not isinstance(value, str) or not value.endswith("Z"):
        raise InviteBatchError("BATCH_UTC_TIMESTAMP_REQUIRED")
    try:
        timestamp = datetime.fromisoformat(value[:-1] + "+00:00")
    except ValueError:
        raise InviteBatchError("BATCH_UTC_TIMESTAMP_REQUIRED") from None
    if timestamp.tzinfo is None or timestamp.utcoffset() != timedelta(0):
        raise InviteBatchError("BATCH_UTC_TIMESTAMP_REQUIRED")
    return timestamp


def validate_manifest(value, *, now: datetime | None = None) -> dict:
    """Validate parsed JSON before cloud insertion; only learner SHA256 rows.

    The two-minute clock tolerance applies only to the 168-hour upper bound.
    Expired manifests are never accepted. No extra top-level or row keys.
    """
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None or current.utcoffset() != timedelta(0):
        raise InviteBatchError("BATCH_CURRENT_TIME_MUST_BE_UTC")
    if (not isinstance(value, dict) or set(value) != TOP_KEYS or value.get("format") != FORMAT
            or type(value.get("count")) is not int or value["count"] != COUNT
            or not _uuid(value.get("batch_id")) or not isinstance(value.get("invites"), list)
            or len(value["invites"]) != COUNT):
        raise InviteBatchError("BATCH_MANIFEST_INVALID")
    expiry = _utc(value["expires_at"])
    if not current < expiry <= current + timedelta(hours=MAX_HOURS, seconds=TOLERANCE_SECONDS):
        raise InviteBatchError("BATCH_EXPIRY_OUT_OF_RANGE")
    ids, hashes = set(), set()
    for row in value["invites"]:
        if (not isinstance(row, dict) or set(row) != ROW_KEYS or not _uuid(row.get("id"))
                or row.get("role") != "learner" or not isinstance(row.get("token_hash"), str)
                or not HEX.fullmatch(row["token_hash"])):
            raise InviteBatchError("BATCH_INVITE_INVALID")
        if row["id"] in ids or row["id"] == value["batch_id"] or row["token_hash"] in hashes:
            raise InviteBatchError("BATCH_INVITES_NOT_UNIQUE")
        ids.add(row["id"])
        hashes.add(row["token_hash"])
    return value


def _private_parent(value: Path, project: Path) -> Path:
    path = Path(value)
    if not path.is_absolute() or ".." in path.parts:
        raise InviteBatchError("BATCH_ABSOLUTE_PARENT_REQUIRED")
    if os.name == "nt" and (str(path).startswith(("\\\\", "\\\\?\\", "\\\\.\\"))
                            or any(":" in part for part in path.parts[1:])):
        raise InviteBatchError("BATCH_LOCAL_REGULAR_PATH_REQUIRED")
    for item in (path, *path.parents):
        if item.is_symlink() or (hasattr(item, "is_junction") and item.is_junction()):
            raise InviteBatchError("BATCH_LINK_FORBIDDEN")
        if item.exists() and getattr(item.lstat(), "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0):
            raise InviteBatchError("BATCH_LINK_FORBIDDEN")
    if not path.is_dir() or path == path.parent:
        raise InviteBatchError("BATCH_EXISTING_PRIVATE_PARENT_REQUIRED")
    path = path.resolve(strict=True)
    if path.is_relative_to(project.resolve()):
        raise InviteBatchError("BATCH_OUTPUT_MUST_BE_OUTSIDE_PROJECT")
    if os.name != "nt":
        info = path.stat()
        if info.st_mode & 0o077 or info.st_uid != os.geteuid():
            raise InviteBatchError("BATCH_PRIVATE_PARENT_REQUIRED")
    return path


def _exclusive(path: Path):
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    return os.fdopen(os.open(path, flags, 0o600), "w", encoding="utf-8", newline="\n")


def prepare(private_parent: Path, *, private_parent_confirmed: bool = False,
            now: datetime | None = None, _project: Path = ROOT) -> dict:
    """Generate once, with no database/import side effects or token return value."""
    if private_parent_confirmed is not True:
        raise InviteBatchError("BATCH_PRIVATE_PARENT_CONFIRMATION_REQUIRED")
    parent = _private_parent(private_parent, _project)
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None or current.utcoffset() != timedelta(0):
        raise InviteBatchError("BATCH_CURRENT_TIME_MUST_BE_UTC")
    batch_id = str(uuid.uuid4())
    expiry = (current + timedelta(hours=MAX_HOURS)).isoformat(timespec="seconds").replace("+00:00", "Z")
    destination = parent / ("batch-" + batch_id)
    markdown = destination / "invitations-private.md"
    manifest_file = destination / "registration-manifest.json"
    try:
        destination.mkdir(mode=0o700, exist_ok=False)
        # Reserve both before generating tokens. Existing targets never change.
        with _exclusive(markdown) as secret_output, _exclusive(manifest_file) as manifest_output:
            rows, plaintext = [], []
            for index in range(COUNT):
                token = secrets.token_urlsafe(32)
                invite_id = str(uuid.uuid4())
                rows.append({"id": invite_id, "token_hash": hashlib.sha256(token.encode("utf-8")).hexdigest(), "role": "learner"})
                plaintext.append(f"| {index + 1:02d} | {invite_id} | `{token}` |")
            manifest = {"format": FORMAT, "batch_id": batch_id, "count": COUNT,
                        "expires_at": expiry, "invites": rows}
            validate_manifest(manifest, now=current)
            secret_output.write("# 文言推理学生内测邀请码（私密）\n\n"
                                f"批次：{batch_id}\n\nUTC 失效时间：{expiry}\n\n"
                                "每码仅可首次注册一个学生账号；请逐一私发，不要公开此文件。\n"
                                "这些码在服务器注册清单事务提交前不可用。\n\n"
                                "| 序号 | 邀请 ID（非秘密） | 一次性邀请码（秘密） |\n"
                                "| --- | --- | --- |\n" + "\n".join(plaintext) + "\n")
            secret_output.flush()
            os.fsync(secret_output.fileno())
            json.dump(manifest, manifest_output, ensure_ascii=False, indent=2)
            manifest_output.write("\n")
            manifest_output.flush()
            os.fsync(manifest_output.fileno())
    except InviteBatchError:
        raise
    except (OSError, ValueError):
        # Any partial file remains private and unregistered; never log tokens.
        raise InviteBatchError("BATCH_PREPARATION_FAILED_PRIVATE_OUTPUT_MAY_BE_PARTIAL") from None
    return {"batch_id": batch_id, "count": COUNT, "expires_at": expiry,
            "private_markdown": str(markdown), "registration_manifest": str(manifest_file)}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    command = commands.add_parser("prepare")
    command.add_argument("--private-parent", type=Path, required=True)
    command.add_argument("--private-parent-confirmed", action="store_true", required=True,
                         help="Operator verified this existing directory's private ACL; this tool does not change it")
    args = parser.parse_args(argv)
    try:
        result = prepare(args.private_parent, private_parent_confirmed=args.private_parent_confirmed)
    except InviteBatchError as error:
        parser.exit(1, str(error) + "\n")
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
