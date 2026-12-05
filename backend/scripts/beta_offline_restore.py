"""Restore a downloaded age backup entirely offline, without COS credentials.

The receipt must be an independently trusted copy, not regenerated from the
download. The identity is opened only by age, never read by Python or logged.
Windows operators must restrict parent-directory ACLs before running this tool.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile

from backend.scripts import beta_backup as local

AGE_HEADER = b"age-encryption.org/v1\n"
FORMAT = "wenyan-offsite-receipt-v1"
MAX_BYTES = 256 * 1024 * 1024
HEX = re.compile(r"[0-9a-f]{64}\Z")
MEMBERS = {"snapshot.db", "snapshot.db.manifest.json"}
RECEIPT_FIELDS = {"format", "status", "completed_at_utc", "backup_sha256", "cipher_sha256", "cipher_size_bytes",
                  "bucket", "region", "object_key"}


class OfflineRestoreError(ValueError):
    """Constant operator-safe error codes, without key material or SQL rows."""


def _file(path: str | Path, *, private: bool = True) -> Path:
    try:
        checked = local.checked_path(path, existing=True)
    except (local.BackupError, OSError):
        raise OfflineRestoreError("OFFLINE_UNSAFE_FILE") from None
    if private and os.name != "nt":
        info = checked.stat()
        if info.st_mode & 0o077 or info.st_uid != os.geteuid():
            raise OfflineRestoreError("OFFLINE_PRIVATE_FILE_REQUIRED")
    return checked


def _private_parent(path: Path) -> Path:
    if not path.is_absolute() or ".." in path.parts:
        raise OfflineRestoreError("OFFLINE_PRIVATE_PARENT_REQUIRED")
    for item in (path, *path.parents):
        if item.is_symlink() or (hasattr(item, "is_junction") and item.is_junction()):
            raise OfflineRestoreError("OFFLINE_LINK_FORBIDDEN")
    if not path.is_dir():
        raise OfflineRestoreError("OFFLINE_PRIVATE_PARENT_REQUIRED")
    if os.name != "nt":
        info = path.stat()
        if info.st_mode & 0o077 or info.st_uid != os.geteuid():
            raise OfflineRestoreError("OFFLINE_PRIVATE_PARENT_REQUIRED")
    return path.resolve()


def _new_file(path: Path):
    try:
        checked = local.checked_path(path, existing=False)
        fd = os.open(checked, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
    except (local.BackupError, OSError):
        raise OfflineRestoreError("OFFLINE_NEW_PRIVATE_FILE_REQUIRED") from None
    return os.fdopen(fd, "wb")


def _receipt(path: Path, max_bytes: int) -> dict:
    if path.stat().st_size > 32768:
        raise OfflineRestoreError("OFFLINE_RECEIPT_INVALID")
    try:
        report = json.loads(path.read_text(encoding="utf-8"))
        timestamp = datetime.fromisoformat(report.get("completed_at_utc", "").replace("Z", "+00:00"))
    except (ValueError, TypeError, AttributeError, UnicodeError):
        raise OfflineRestoreError("OFFLINE_RECEIPT_INVALID") from None
    if (not isinstance(report, dict) or set(report) - RECEIPT_FIELDS or report.get("format") != FORMAT or report.get("status") != "ok"
            or timestamp.tzinfo is None or timestamp.utcoffset() != timezone.utc.utcoffset(timestamp)
            or any(not isinstance(report.get(name), str) or not HEX.fullmatch(report[name]) for name in ("backup_sha256", "cipher_sha256"))
            or type(report.get("cipher_size_bytes")) is not int
            or not len(AGE_HEADER) < report["cipher_size_bytes"] <= max_bytes + 1048576):
        raise OfflineRestoreError("OFFLINE_RECEIPT_INVALID")
    # No receipt field may configure a URL, credentials, executable or output path.
    return {name: report[name] for name in ("backup_sha256", "cipher_sha256", "cipher_size_bytes")}


def _hash(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _decrypt(cipher: Path, identity: Path, binary: Path, target: Path, max_bytes: int) -> None:
    with cipher.open("rb") as source, _new_file(target) as output:
        try:
            result = subprocess.run([str(binary), "--decrypt", "--identity", str(identity)],
                                    stdin=source, stdout=output, stderr=subprocess.DEVNULL,
                                    env={"PATH": str(binary.parent), "LANG": "C", "SYSTEMROOT": os.environ.get("SYSTEMROOT", "")},
                                    timeout=120, check=False)
        except (OSError, subprocess.SubprocessError):
            raise OfflineRestoreError("OFFLINE_AGE_DECRYPT_FAILED") from None
        if result.returncode:
            raise OfflineRestoreError("OFFLINE_AGE_DECRYPT_FAILED")
        output.flush()
        os.fsync(output.fileno())
    if target.stat().st_size > max_bytes:
        raise OfflineRestoreError("OFFLINE_ARCHIVE_TOO_LARGE")


def _extract(archive: Path, directory: Path, max_bytes: int) -> None:
    seen, total, end_offset = set(), 0, 0
    with tarfile.open(archive, mode="r|") as tar:
        for member in tar:
            if (member.name not in MEMBERS or member.name in seen
                    or member.type not in {tarfile.REGTYPE, tarfile.AREGTYPE}
                    or member.linkname or member.sparse is not None
                    or any(key.startswith("GNU.sparse") for key in member.pax_headers)
                    or member.size < 0 or member.size > max_bytes):
                raise OfflineRestoreError("OFFLINE_ARCHIVE_INVALID")
            total += member.size
            if total > max_bytes:
                raise OfflineRestoreError("OFFLINE_ARCHIVE_TOO_LARGE")
            seen.add(member.name)
            with tar.extractfile(member) as source, _new_file(directory / member.name) as output:
                remaining = member.size
                while remaining:
                    chunk = source.read(min(1048576, remaining))
                    if not chunk:
                        raise OfflineRestoreError("OFFLINE_ARCHIVE_INVALID")
                    output.write(chunk)
                    remaining -= len(chunk)
                output.flush()
                os.fsync(output.fileno())
            end_offset = tar.offset
        if seen != MEMBERS:
            raise OfflineRestoreError("OFFLINE_ARCHIVE_INVALID")
    with archive.open("rb") as tail:
        tail.seek(end_offset)
        while chunk := tail.read(1048576):
            if any(chunk):
                raise OfflineRestoreError("OFFLINE_ARCHIVE_TRAILING_DATA")


def restore(cipher_path: str | Path, receipt_path: str | Path, identity_path: str | Path,
            age_bin: str | Path, work_root: str | Path, *, offline_confirmed: bool = False,
            max_bytes: int = MAX_BYTES) -> dict:
    if not offline_confirmed:
        raise OfflineRestoreError("OFFLINE_CONFIRMATION_REQUIRED")
    if type(max_bytes) is not int or not 16384 <= max_bytes <= 1024 * 1024 * 1024:
        raise OfflineRestoreError("OFFLINE_SIZE_LIMIT_INVALID")
    cipher, receipt, identity, binary = _file(cipher_path), _file(receipt_path), _file(identity_path), _file(age_bin, private=False)
    if len({cipher, receipt, identity, binary}) != 4:
        raise OfflineRestoreError("OFFLINE_INPUT_PATHS_MUST_DIFFER")
    report = _receipt(receipt, max_bytes)
    if cipher.stat().st_size != report["cipher_size_bytes"]:
        raise OfflineRestoreError("OFFLINE_CIPHER_SIZE_MISMATCH")
    with cipher.open("rb") as stream:
        if stream.read(len(AGE_HEADER)) != AGE_HEADER:
            raise OfflineRestoreError("OFFLINE_AGE_HEADER_REQUIRED")
    if not hmac.compare_digest(_hash(cipher), report["cipher_sha256"]):
        raise OfflineRestoreError("OFFLINE_CIPHER_HASH_MISMATCH")
    target = Path(work_root)
    try:
        target = local.checked_path(target, existing=False)
    except (local.BackupError, OSError):
        raise OfflineRestoreError("OFFLINE_NEW_DIRECTORY_REQUIRED") from None
    _private_parent(target.parent)
    # Validate all input before creating the exclusively owned recovery directory.
    target.mkdir(mode=0o700, exist_ok=False)
    plain, snapshot, restored = target / "snapshot.tar", target / "snapshot.db", target / "restored.db"
    owned_files = [plain, snapshot, Path(str(snapshot) + ".manifest.json"), restored, Path(str(restored) + ".manifest.json")]
    succeeded = False
    try:
        _decrypt(cipher, identity, binary, plain, max_bytes)
        _extract(plain, target, max_bytes)
        if not hmac.compare_digest(local.verify(snapshot)["database_sha256"], report["backup_sha256"]):
            raise OfflineRestoreError("OFFLINE_BACKUP_HASH_MISMATCH")
        result = local.restore(snapshot, restored, offline_confirmed=True)
        succeeded = True
        return {"status": "ok", "restore_directory": str(target), "database_sha256": result["database_sha256"],
                "source_cipher_sha256": report["cipher_sha256"], "auth_revocations": result["auth_revocations"]}
    finally:
        # Only files created inside this call's previously nonexistent directory.
        # On success keep only the revoked restore and its verified manifest.
        for path in owned_files[:3] if succeeded else reversed(owned_files):
            if path.exists() and not path.is_symlink() and path.is_file() and path.stat().st_nlink == 1:
                path.unlink()
        if not succeeded:
            try:
                target.rmdir()
            except OSError:
                pass


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cipher", required=True)
    parser.add_argument("--receipt", required=True)
    parser.add_argument("--identity", required=True, help="Private identity file path; contents never appear on argv")
    parser.add_argument("--age-bin", required=True)
    parser.add_argument("--work-root", required=True, help="Absolute nonexistent directory with an existing private parent")
    parser.add_argument("--offline-confirmed", action="store_true")
    parser.add_argument("--max-bytes", type=int, default=MAX_BYTES)
    args = parser.parse_args(argv)
    try:
        result = restore(args.cipher, args.receipt, args.identity, args.age_bin, args.work_root,
                         offline_confirmed=args.offline_confirmed, max_bytes=args.max_bytes)
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except Exception as error:
        code = str(error) if isinstance(error, OfflineRestoreError) else "OFFLINE_RESTORE_FAILED"
        print(json.dumps({"status": "error", "code": code}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
