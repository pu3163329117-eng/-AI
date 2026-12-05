"""Atomically register a validated hash-only 30-learner invitation manifest.

No token generation, .env loading, schema creation, migration or learning reads.
Use a dedicated idle SQLite engine; the CLI requires an explicit existing DB.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import sqlite3
import sys

from backend.scripts.beta_invite_batch import InviteBatchError, validate_manifest
from backend.scripts.beta_backup import BackupError, checked_path

REQUIRED_COLUMNS = {"id", "token_hash", "role", "email", "created_at", "expires_at", "used_at", "used_by", "revoked_at"}


class InviteImportError(ValueError):
    """Constant operator-safe failure; never echo manifest hashes or SQL."""


def load_manifest(value: str | Path) -> dict:
    try:
        path = checked_path(value, existing=True)
    except (BackupError, OSError):
        raise InviteImportError("IMPORT_MANIFEST_PATH_INVALID") from None
    if path.stat().st_size > 32768:
        raise InviteImportError("IMPORT_MANIFEST_TOO_LARGE")
    if os.name != "nt" and path.stat().st_mode & 0o037:
        raise InviteImportError("IMPORT_PRIVATE_MANIFEST_REQUIRED")
    def pairs(items):
        output = {}
        for key, value in items:
            if key in output:
                raise InviteImportError("IMPORT_MANIFEST_DUPLICATE_KEY")
            output[key] = value
        return output
    try:
        return validate_manifest(json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=pairs))
    except (ValueError, UnicodeError, OSError):
        raise InviteImportError("IMPORT_MANIFEST_INVALID") from None


def apply_manifest(engine, manifest: dict, *, now: datetime | None = None) -> dict:
    current = now or datetime.now(timezone.utc)
    try:
        value = validate_manifest(deepcopy(manifest), now=current)
    except (InviteBatchError, TypeError):
        raise InviteImportError("IMPORT_MANIFEST_INVALID") from None
    expiry = datetime.fromisoformat(value["expires_at"].replace("Z", "+00:00"))
    if expiry > current + timedelta(hours=168):
        raise InviteImportError("IMPORT_EXPIRY_EXCEEDS_168_HOURS")
    if engine.dialect.name != "sqlite":
        raise InviteImportError("IMPORT_SQLITE_REQUIRED")
    database = engine.url.database
    if database not in (None, "", ":memory:"):
        try:
            checked_path(database, existing=True)
        except (BackupError, OSError):
            raise InviteImportError("IMPORT_EXISTING_DATABASE_REQUIRED") from None
    rows = value["invites"]
    expires = expiry.replace(tzinfo=None).isoformat(" ", timespec="microseconds")
    # Raw DBAPI intentionally avoids SQLAlchemy SQL/parameter logging, including
    # on errors. The database source is selected by the caller, never manifest.
    try:
        connection = engine.raw_connection()
    except Exception:
        raise InviteImportError("IMPORT_DATABASE_CONNECTION_FAILED") from None
    transaction_started = False
    try:
        db = connection.driver_connection
        if not isinstance(db, sqlite3.Connection):
            raise InviteImportError("IMPORT_SQLITE_REQUIRED")
        if db.in_transaction:
            raise InviteImportError("IMPORT_IDLE_CONNECTION_REQUIRED")
        db.execute("BEGIN IMMEDIATE")
        transaction_started = True
        table = db.execute("SELECT type FROM sqlite_master WHERE name='auth_invites'").fetchone()
        if table != ("table",):
            raise InviteImportError("IMPORT_EXISTING_AUTH_TABLE_REQUIRED")
        columns = {row[1] for row in db.execute("PRAGMA table_info(auth_invites)")}
        if not REQUIRED_COLUMNS <= columns:
            raise InviteImportError("IMPORT_AUTH_SCHEMA_UNSUPPORTED")
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='trigger' AND tbl_name='auth_invites' LIMIT 1").fetchone():
            raise InviteImportError("IMPORT_AUTH_TRIGGER_UNSUPPORTED")
        marks = ",".join("?" for _ in rows)
        found = db.execute(f"SELECT id,token_hash,role,email,expires_at,used_at,used_by,revoked_at FROM auth_invites WHERE id IN ({marks}) OR token_hash IN ({marks})",
                           tuple(row["id"] for row in rows) + tuple(row["token_hash"] for row in rows)).fetchall()
        if found:
            by_id = {row[0]: row for row in found}
            exact = len(found) == 30 and all(
                row["id"] in by_id and by_id[row["id"]][1] == row["token_hash"]
                and by_id[row["id"]][2] == "learner" and by_id[row["id"]][3] is None
                and by_id[row["id"]][4] == expires for row in rows)
            if not exact:
                raise InviteImportError("IMPORT_BATCH_CONFLICT")
            # Never reset dates, used/revoked flags or a historical used_by.
            unused = sum(row[5] is None and row[6] is None and row[7] is None for row in found)
            db.rollback()
            transaction_started = False
            status = "already_registered"
        else:
            created = current.astimezone(timezone.utc).replace(tzinfo=None).isoformat(" ", timespec="microseconds")
            db.executemany("INSERT INTO auth_invites (id,token_hash,role,email,created_at,expires_at,used_at,used_by,revoked_at) VALUES (?,?,?,NULL,?,?,NULL,NULL,NULL)",
                           [(row["id"], row["token_hash"], "learner", created, expires) for row in rows])
            db.commit()
            transaction_started = False
            unused, status = 30, "registered"
        return {"batch_id": value["batch_id"], "count": 30, "expires_at": value["expires_at"],
                "status": status, "unused_count": unused}
    except InviteImportError:
        raise
    except (sqlite3.Error, OSError):
        raise InviteImportError("IMPORT_TRANSACTION_FAILED") from None
    finally:
        if transaction_started:
            connection.rollback()
        connection.close()


def _configured_engine():
    # The shared access loader consults backend/.env. An operator import must
    # never load that file: published code has none; refuse if one was copied.
    env_file = Path(__file__).resolve().parents[1] / ".env"
    if env_file.exists() or env_file.is_symlink():
        raise InviteImportError("IMPORT_ENV_FILE_FORBIDDEN")
    from backend.auth.settings import load_access_settings
    try:
        access = load_access_settings()
    except ValueError:
        raise InviteImportError("IMPORT_ACCESS_CONFIGURATION_INVALID") from None
    if access.mode != "invite":
        raise InviteImportError("IMPORT_INVITE_MODE_REQUIRED")
    url = os.environ.get("WENYAN_DATABASE_URL", "")
    if not url.startswith("sqlite:///") or "?" in url or "#" in url:
        raise InviteImportError("IMPORT_EXPLICIT_SQLITE_REQUIRED")
    try:
        checked_path(url[len("sqlite:///"):], existing=True)
    except (BackupError, OSError):
        raise InviteImportError("IMPORT_EXISTING_DATABASE_REQUIRED") from None
    from sqlalchemy import create_engine
    return create_engine(url, connect_args={"timeout": 15}, echo=False, hide_parameters=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--apply", action="store_true", required=True)
    args = parser.parse_args(argv)
    engine = None
    try:
        value = load_manifest(args.manifest)
        engine = _configured_engine()
        result = apply_manifest(engine, value)
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except Exception as error:
        code = str(error) if isinstance(error, InviteImportError) else "IMPORT_OPERATION_FAILED"
        print(json.dumps({"status": "error", "code": code}), file=sys.stderr)
        return 1
    finally:
        if engine is not None:
            engine.dispose()


if __name__ == "__main__":
    raise SystemExit(main())
