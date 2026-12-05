from copy import deepcopy
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import create_engine

from backend.scripts import beta_invite_import as importer
from backend.scripts.beta_invite_batch import FORMAT


@pytest.fixture
def batch():
    now = datetime.now(timezone.utc).replace(microsecond=0)
    return {"format": FORMAT, "batch_id": str(uuid4()), "count": 30,
            "expires_at": (now + timedelta(hours=168)).isoformat().replace("+00:00", "Z"),
            "invites": [{"id": str(uuid4()), "token_hash": hashlib.sha256(f"synthetic-import-hash-{index}".encode()).hexdigest(),
                         "role": "learner"} for index in range(30)]}


@pytest.fixture
def engine(tmp_path):
    path = tmp_path / "isolated-invite-import.db"
    result = create_engine("sqlite:///" + path.as_posix(), hide_parameters=True)
    with result.begin() as db:
        db.exec_driver_sql("""CREATE TABLE auth_invites (
            id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, role TEXT NOT NULL,
            email TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
            used_at TEXT, used_by TEXT, revoked_at TEXT)""")
        db.exec_driver_sql("CREATE TABLE learning_sentinel (value TEXT)")
        db.exec_driver_sql("INSERT INTO learning_sentinel VALUES ('synthetic-do-not-read-or-write')")
    yield result
    result.dispose()


def rows(engine):
    with engine.connect() as db:
        return db.exec_driver_sql("SELECT * FROM auth_invites ORDER BY id").fetchall()


def test_full_atomic_insert_and_safe_repeat_without_expiry_restart(engine, batch):
    first = importer.apply_manifest(engine, batch)
    assert first == {"batch_id": batch["batch_id"], "count": 30, "expires_at": batch["expires_at"],
                     "status": "registered", "unused_count": 30}
    original = rows(engine)
    second = importer.apply_manifest(engine, batch)
    assert second["status"] == "already_registered" and second["unused_count"] == 30
    assert rows(engine) == original
    assert all(row[2] == "learner" and row[3] is None for row in original)
    output = json.dumps(second)
    assert not any(row["token_hash"] in output for row in batch["invites"])


def test_used_and_revoked_invites_never_revived(engine, batch):
    importer.apply_manifest(engine, batch)
    with engine.begin() as db:
        db.exec_driver_sql("UPDATE auth_invites SET used_at='2026-10-18 00:00:00',used_by='synthetic-user' WHERE id=?", (batch["invites"][0]["id"],))
        db.exec_driver_sql("UPDATE auth_invites SET revoked_at='2026-10-18 00:00:00' WHERE id=?", (batch["invites"][1]["id"],))
    before = rows(engine)
    result = importer.apply_manifest(engine, batch)
    assert result["status"] == "already_registered" and result["unused_count"] == 28
    assert rows(engine) == before


@pytest.mark.parametrize("conflict", ["partial", "wrong_hash", "same_hash_other_id", "role", "email", "expiry"])
def test_any_partial_or_identity_collision_rolls_back_whole_batch(engine, batch, conflict):
    importer.apply_manifest(engine, batch)
    with engine.begin() as db:
        identity = batch["invites"][0]["id"]
        if conflict == "partial":
            db.exec_driver_sql("DELETE FROM auth_invites WHERE id != ?", (identity,))
        elif conflict == "wrong_hash":
            db.exec_driver_sql("UPDATE auth_invites SET token_hash=? WHERE id=?", ("e" * 64, identity))
        elif conflict == "same_hash_other_id":
            db.exec_driver_sql("UPDATE auth_invites SET id=? WHERE id=?", (str(uuid4()), identity))
        elif conflict == "role":
            db.exec_driver_sql("UPDATE auth_invites SET role='admin' WHERE id=?", (identity,))
        elif conflict == "email":
            db.exec_driver_sql("UPDATE auth_invites SET email='synthetic@example.test' WHERE id=?", (identity,))
        else:
            db.exec_driver_sql("UPDATE auth_invites SET expires_at='2099-01-01 00:00:00.000000' WHERE id=?", (identity,))
    before = rows(engine)
    with pytest.raises(importer.InviteImportError, match="BATCH_CONFLICT"):
        importer.apply_manifest(engine, batch)
    assert rows(engine) == before


@pytest.mark.parametrize("mutation", ["expired", "over_limit", "clock_tolerance", "no_z", "extra_token", "role", "count"])
def test_invalid_manifest_fails_before_any_insert(engine, batch, mutation):
    now = datetime.now(timezone.utc).replace(microsecond=0)
    if mutation == "expired":
        batch["expires_at"] = (now - timedelta(seconds=1)).isoformat().replace("+00:00", "Z")
    elif mutation in {"over_limit", "clock_tolerance"}:
        batch["expires_at"] = (now + timedelta(hours=169) if mutation == "over_limit" else now + timedelta(hours=168, seconds=30)).isoformat().replace("+00:00", "Z")
    elif mutation == "no_z":
        batch["expires_at"] = batch["expires_at"].replace("Z", "+00:00")
    elif mutation == "extra_token":
        batch["invites"][0]["token"] = "synthetic-never-log"
    elif mutation == "role":
        batch["invites"][0]["role"] = "admin"
    else:
        batch["count"] = 29
    with pytest.raises(importer.InviteImportError) as error:
        importer.apply_manifest(engine, batch, now=now)
    assert "synthetic-never-log" not in str(error.value)
    assert rows(engine) == []


def test_missing_table_fails_without_creating_or_migrating(engine, batch):
    with engine.begin() as db:
        db.exec_driver_sql("DROP TABLE auth_invites")
    with pytest.raises(importer.InviteImportError, match="EXISTING_AUTH_TABLE"):
        importer.apply_manifest(engine, batch)
    with engine.connect() as db:
        assert db.exec_driver_sql("SELECT name FROM sqlite_master WHERE type='table'").fetchall() == [("learning_sentinel",)]


def test_insert_failure_rolls_back_earlier_rows(engine, batch):
    # A constraint fails on an intermediate row; executemany must not leave a prefix.
    with engine.begin() as db:
        db.exec_driver_sql("DROP TABLE auth_invites")
        db.exec_driver_sql("""CREATE TABLE auth_invites (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE,
            role TEXT, email TEXT, created_at TEXT, expires_at TEXT, used_at TEXT, used_by TEXT, revoked_at TEXT,
            CHECK(token_hash != '""" + batch["invites"][15]["token_hash"] + "'))")
    with pytest.raises(importer.InviteImportError, match="TRANSACTION_FAILED"):
        importer.apply_manifest(engine, batch)
    assert rows(engine) == []


def test_rejects_other_database_dialects_before_connection(batch):
    with pytest.raises(importer.InviteImportError, match="SQLITE_REQUIRED"):
        importer.apply_manifest(SimpleNamespace(dialect=SimpleNamespace(name="postgresql")), batch)


def test_file_manifest_validation_and_cli_safe_summary(engine, batch, tmp_path, monkeypatch, capsys):
    path = tmp_path / "synthetic-hash-only-manifest.json"
    path.write_text(json.dumps(batch))
    path.chmod(0o600)
    assert importer.load_manifest(path) == batch
    monkeypatch.setattr(importer, "_configured_engine", lambda: engine)
    assert importer.main(["--manifest", str(path), "--apply"]) == 0
    output = capsys.readouterr()
    assert json.loads(output.out)["unused_count"] == 30
    assert not any(row["token_hash"] in output.out + output.err for row in batch["invites"])


def test_cli_failure_never_prints_provider_sql_or_manifest_hash(engine, batch, tmp_path, monkeypatch, capsys):
    path = tmp_path / "synthetic-manifest.json"
    path.write_text(json.dumps(batch))
    path.chmod(0o600)
    def failure():
        raise RuntimeError(batch["invites"][0]["token_hash"])
    monkeypatch.setattr(importer, "_configured_engine", failure)
    assert importer.main(["--manifest", str(path), "--apply"]) == 1
    output = capsys.readouterr()
    assert json.loads(output.err) == {"status": "error", "code": "IMPORT_OPERATION_FAILED"}
    assert batch["invites"][0]["token_hash"] not in output.err


def test_learning_rows_are_not_read_or_written(engine, batch):
    statements = []
    raw = engine.raw_connection()
    raw.driver_connection.set_trace_callback(statements.append)
    raw.close()
    importer.apply_manifest(engine, batch)
    assert not any("learning_sentinel" in sql for sql in statements)
    assert sum(sql == "BEGIN IMMEDIATE" for sql in statements) == 1
    assert sum(sql == "COMMIT" for sql in statements) == 1


def test_missing_database_is_not_created(tmp_path, batch):
    path = tmp_path / "must-not-be-created.db"
    engine = create_engine("sqlite:///" + path.as_posix())
    try:
        with pytest.raises(importer.InviteImportError, match="EXISTING_DATABASE"):
            importer.apply_manifest(engine, batch)
        assert not path.exists()
    finally:
        engine.dispose()


def test_manifest_rejects_relative_path_duplicate_json_keys_and_plaintext(tmp_path, batch):
    with pytest.raises(importer.InviteImportError, match="PATH_INVALID"):
        importer.load_manifest(Path("relative-manifest.json"))
    path = tmp_path / "invalid-manifest.json"
    path.write_text('{"count":30,"count":29}')
    path.chmod(0o600)
    with pytest.raises(importer.InviteImportError):
        importer.load_manifest(path)
    value = deepcopy(batch)
    value["invites"][0]["token"] = "SYNTHETIC-NOT-A-REAL-CODE"
    path.write_text(json.dumps(value))
    with pytest.raises(importer.InviteImportError) as error:
        importer.load_manifest(path)
    assert "SYNTHETIC-NOT-A-REAL-CODE" not in str(error.value)


def test_copied_backend_env_is_refused_before_access_loader(monkeypatch):
    env = Path(importer.__file__).resolve().parents[1] / ".env"
    original = Path.exists
    monkeypatch.setattr(Path, "exists", lambda path: path == env or original(path))
    with pytest.raises(importer.InviteImportError, match="ENV_FILE_FORBIDDEN"):
        importer._configured_engine()


def test_apply_flag_is_required_before_any_database_access(monkeypatch):
    def forbidden():
        pytest.fail("must not select a database without explicit --apply")
    monkeypatch.setattr(importer, "_configured_engine", forbidden)
    with pytest.raises(SystemExit):
        importer.main(["--manifest", "unused-synthetic.json"])


def test_auth_table_triggers_are_refused_without_running_them(engine, batch):
    with engine.begin() as db:
        db.exec_driver_sql("CREATE TRIGGER unexpected_invite_trigger AFTER INSERT ON auth_invites BEGIN INSERT INTO learning_sentinel VALUES('must-not-happen'); END")
    with pytest.raises(importer.InviteImportError, match="TRIGGER_UNSUPPORTED"):
        importer.apply_manifest(engine, batch)
    assert rows(engine) == []
