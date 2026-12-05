from __future__ import annotations

import json
from pathlib import Path
import sqlite3

import pytest

from backend.scripts.beta_backup import BackupError, backup, main, restore, verify
from backend.scripts import beta_preflight


@pytest.fixture(autouse=True)
def isolate_ai_settings_file(tmp_path, monkeypatch):
    monkeypatch.setattr(beta_preflight, "_backend_ai_env_file", lambda: tmp_path / "absent-ai.env")


def create_database(path: Path) -> None:
    with sqlite3.connect(path) as conn:
        conn.executescript("""
            PRAGMA foreign_keys=ON;
            CREATE TABLE auth_users(id TEXT PRIMARY KEY, username TEXT);
            CREATE TABLE auth_sessions(id TEXT PRIMARY KEY, user_id TEXT REFERENCES auth_users(id), token_hash TEXT, revoked_at TEXT);
            CREATE TABLE auth_invites(id TEXT PRIMARY KEY, used_at TEXT, revoked_at TEXT, used_by TEXT REFERENCES auth_users(id));
            CREATE TABLE attempts(id INTEGER PRIMARY KEY, user_id TEXT REFERENCES auth_users(id), reason TEXT);
            INSERT INTO auth_users VALUES ('user-one', 'synthetic learner');
            INSERT INTO auth_sessions VALUES ('session-one', 'user-one', 'synthetic-hash-no-key', NULL);
            INSERT INTO auth_invites VALUES ('invite-unused', NULL, NULL, NULL);
            INSERT INTO auth_invites VALUES ('invite-used', '2026-01-01', NULL, 'user-one');
            INSERT INTO attempts VALUES (1, 'user-one', 'SENSITIVE_SYNTHETIC_REASON_DO_NOT_PRINT');
        """)


def test_backup_manifest_verify_and_no_rows(tmp_path):
    source, target = tmp_path / "source.db", tmp_path / "snapshot.db"
    create_database(source)
    report = backup(source, target)
    assert verify(target) == report
    assert report["table_counts"]["attempts"] == 1
    assert report["integrity"] == "ok"
    assert len(report["database_sha256"]) == 64
    manifest = Path(str(target) + ".manifest.json").read_text(encoding="utf-8")
    assert "SENSITIVE_SYNTHETIC_REASON" not in manifest
    assert "synthetic-hash-no-key" not in manifest
    assert not Path(str(target) + "-wal").exists()


def test_wal_committed_pages_snapshotted_while_writer_open(tmp_path):
    source, target = tmp_path / "source.db", tmp_path / "snapshot.db"
    create_database(source)
    writer = sqlite3.connect(source)
    try:
        writer.execute("PRAGMA journal_mode=WAL")
        writer.execute("INSERT INTO attempts VALUES (2, 'user-one', 'wal committed')")
        writer.commit()
        writer.execute("INSERT INTO attempts VALUES (3, 'user-one', 'uncommitted')")
        assert Path(str(source) + "-wal").stat().st_size > 0
        backup(source, target)
        with sqlite3.connect(target) as conn:
            assert conn.execute("SELECT id FROM attempts ORDER BY id").fetchall() == [(1,), (2,)]
    finally:
        writer.rollback()
        writer.close()


@pytest.mark.parametrize("kind", ["backup", "manifest"])
def test_tampering_rejected(tmp_path, kind):
    source, target = tmp_path / "source.db", tmp_path / "snapshot.db"
    create_database(source)
    backup(source, target)
    if kind == "backup":
        with target.open("ab") as stream:
            stream.write(b"tampered")
    else:
        path = Path(str(target) + ".manifest.json")
        payload = json.loads(path.read_text())
        payload["table_counts"]["attempts"] = 99
        path.write_text(json.dumps(payload))
    with pytest.raises(BackupError):
        verify(target)
    with pytest.raises(BackupError):
        restore(target, tmp_path / "restored.db", offline_confirmed=True)
    assert not (tmp_path / "restored.db").exists()


def test_existing_targets_and_source_never_overwritten(tmp_path):
    source, target = tmp_path / "source.db", tmp_path / "exists.db"
    create_database(source)
    original = source.read_bytes()
    target.write_bytes(b"keep-me")
    with pytest.raises(BackupError):
        backup(source, source)
    with pytest.raises(BackupError):
        backup(source, target)
    assert source.read_bytes() == original
    assert target.read_bytes() == b"keep-me"
    snapshot = tmp_path / "snapshot.db"
    backup(source, snapshot)
    with pytest.raises(BackupError):
        restore(snapshot, source, offline_confirmed=True)
    with pytest.raises(BackupError):
        restore(snapshot, snapshot, offline_confirmed=True)
    assert source.read_bytes() == original


def test_existing_manifest_or_sidecar_prevents_backup(tmp_path):
    source, target = tmp_path / "source.db", tmp_path / "snapshot.db"
    create_database(source)
    manifest = Path(str(target) + ".manifest.json")
    manifest.write_bytes(b"keep-manifest")
    with pytest.raises(BackupError):
        backup(source, target)
    assert not target.exists()
    assert manifest.read_bytes() == b"keep-manifest"
    sidecar_target = tmp_path / "sidecar.db"
    Path(str(sidecar_target) + "-journal").write_bytes(b"keep-sidecar")
    with pytest.raises(BackupError, match="SIDECAR"):
        backup(source, sidecar_target)
    assert not sidecar_target.exists()


def test_restore_revokes_all_sessions_and_invites_keeps_learning(tmp_path):
    source, snapshot, destination = [tmp_path / name for name in ("source.db", "snapshot.db", "restore.db")]
    create_database(source)
    backup(source, snapshot)
    with pytest.raises(BackupError, match="OFFLINE"):
        restore(snapshot, destination)
    report = restore(snapshot, destination, offline_confirmed=True)
    assert report["auth_revocations"] == {"revoked_sessions": 1, "revoked_invitations": 2, "revoked_email_challenges": 0}
    with sqlite3.connect(destination) as conn:
        assert conn.execute("SELECT COUNT(*) FROM auth_sessions WHERE revoked_at IS NULL").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM auth_invites WHERE revoked_at IS NULL").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM auth_users").fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM attempts").fetchone()[0] == 1
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    with sqlite3.connect(snapshot) as conn:
        assert conn.execute("SELECT COUNT(*) FROM auth_sessions WHERE revoked_at IS NULL").fetchone()[0] == 1
    assert verify(destination) == report


def test_fk_corruption_rejected_without_outputs(tmp_path):
    source, target = tmp_path / "source.db", tmp_path / "snapshot.db"
    create_database(source)
    with sqlite3.connect(source) as conn:
        conn.execute("INSERT INTO attempts VALUES (2, 'missing-user', 'bad relation')")
    with pytest.raises(BackupError, match="FOREIGN_KEY"):
        backup(source, target)
    assert not target.exists()
    assert not Path(str(target) + ".manifest.json").exists()


def test_unsupported_auth_restore_fails_closed(tmp_path):
    source, snapshot, target = [tmp_path / name for name in ("source.db", "snapshot.db", "restore.db")]
    create_database(source)
    with sqlite3.connect(source) as conn:
        conn.execute("ALTER TABLE auth_sessions RENAME COLUMN revoked_at TO unknown_status")
    backup(source, snapshot)
    with pytest.raises(BackupError, match="AUTH_SESSION_SCHEMA"):
        restore(snapshot, target, offline_confirmed=True)
    assert not target.exists()


def test_missing_auth_table_restore_fails_closed(tmp_path):
    source, snapshot, target = [tmp_path / name for name in ("source.db", "snapshot.db", "restore.db")]
    create_database(source)
    with sqlite3.connect(source) as conn:
        conn.execute("DROP TABLE auth_sessions")
    backup(source, snapshot)
    with pytest.raises(BackupError, match="AUTH_CORE_TABLES_MISSING"):
        restore(snapshot, target, offline_confirmed=True)
    assert not target.exists()


def test_restore_revokes_all_email_codes_and_cancels_delivery(tmp_path):
    source, snapshot, target = [tmp_path / name for name in ("email-source.db", "email-snapshot.db", "email-restored.db")]
    create_database(source)
    with sqlite3.connect(source) as conn:
        conn.executescript("""
            CREATE TABLE auth_email_challenges(id TEXT PRIMARY KEY, code_digest TEXT, revoked_at TEXT, deliverable BOOLEAN);
            INSERT INTO auth_email_challenges VALUES ('pending', 'synthetic-otp-hmac', NULL, 1);
            INSERT INTO auth_email_challenges VALUES ('not-sent', 'synthetic-unsent-hmac', NULL, 0);
            INSERT INTO auth_email_challenges VALUES ('previously-revoked', 'old-hmac', '2026-01-01', 1);
        """)
    backup(source, snapshot)
    report = restore(snapshot, target, offline_confirmed=True)
    assert report["auth_revocations"]["revoked_email_challenges"] == 2
    with sqlite3.connect(target) as conn:
        assert conn.execute("SELECT COUNT(*) FROM auth_email_challenges WHERE revoked_at IS NULL OR deliverable != 0").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM attempts").fetchone()[0] == 1
    with sqlite3.connect(snapshot) as conn:
        assert conn.execute("SELECT COUNT(*) FROM auth_email_challenges WHERE revoked_at IS NULL").fetchone()[0] == 2
    assert verify(target) == report


@pytest.mark.parametrize("schema", [
    "CREATE TABLE auth_email_challenges(id TEXT, revoked_at TEXT)",
    "CREATE TABLE auth_future_delivery_queue(id TEXT, revoked_at TEXT)",
])
def test_unknown_email_or_auth_schema_fails_restore_closed(tmp_path, schema):
    source, snapshot, target = [tmp_path / name for name in ("source.db", "snapshot.db", "restored.db")]
    create_database(source)
    with sqlite3.connect(source) as conn:
        conn.execute(schema)
    backup(source, snapshot)
    with pytest.raises(BackupError, match="AUTH_"):
        restore(snapshot, target, offline_confirmed=True)
    assert not target.exists()


def test_reject_relative_and_symlink_paths(tmp_path):
    source = tmp_path / "source.db"
    create_database(source)
    with pytest.raises(BackupError, match="ABSOLUTE"):
        backup(source, "relative.db")
    link = tmp_path / "linked.db"
    try:
        link.symlink_to(source)
    except OSError:
        pytest.skip("symlink creation not permitted on this host")
    with pytest.raises(BackupError, match="LINK"):
        backup(link, tmp_path / "snapshot.db")
    directory_link = tmp_path / "linked-dir"
    directory_link.symlink_to(tmp_path, target_is_directory=True)
    with pytest.raises(BackupError, match="LINK"):
        backup(source, directory_link / "snapshot.db")


def test_cli_error_and_success_never_leak_rows(tmp_path, capsys):
    source, target = tmp_path / "source.db", tmp_path / "snapshot.db"
    create_database(source)
    assert main(["backup", "--database", str(source), "--destination", str(target)]) == 0
    assert main(["backup", "--database", str(source), "--destination", str(target)]) == 1
    captured = capsys.readouterr()
    assert "SENSITIVE_SYNTHETIC_REASON" not in captured.out + captured.err
    assert "synthetic-hash-no-key" not in captured.out + captured.err
    assert "DESTINATION_ALREADY_EXISTS" in captured.err


def safe_environment(path):
    return {
        "WENYAN_ENV": "production", "WENYAN_ACCESS_MODE": "invite",
        "WENYAN_AUTH_ORIGINS": "https://beta.example.test", "WENYAN_AUTH_COOKIE_SECURE": "1",
        "WENYAN_ADMIN_ENABLED": "0", "WENYAN_AI_ENABLED": "0",
        "WENYAN_COLLABORATION_ENABLED": "0", "WENYAN_COLLABORATION_REAL_CALLS_ENABLED": "0",
        "WENYAN_DATABASE_URL": f"sqlite:///{path}", "DEEPSEEK_API_KEY": "DO_NOT_PRINT_SECRET",
        "WENYAN_AUTH_LOGIN_METHOD": "email_code", "WENYAN_AUTH_EMAIL_PROVIDER": "resend",
        "WENYAN_AUTH_OTP_SECRET": "synthetic-only-HMAC-secret-20261017-not-a-real-key",
        "RESEND_API_KEY": "re_synthetic_test_credential_not_real_20261017",
        "WENYAN_AUTH_EMAIL_FROM": "login@auth.wenyan-synthetic.org",
        "WENYAN_AUTH_EMAIL_DAILY_LIMIT": "80",
    }


def test_preflight_valid_config_and_private_storage_probe(tmp_path, monkeypatch):
    monkeypatch.setattr(beta_preflight, "_temporary_roots", lambda: [])
    report = beta_preflight.run_preflight(safe_environment(tmp_path / "durable.db"))
    assert report["configuration_checks_passed"]
    assert not report["release_ready"]  # Static checks never imply actual release approval.
    assert report["manual_release_gates"]
    assert "DO_NOT_PRINT_SECRET" not in json.dumps(report)
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("field,value", [
    ("WENYAN_AUTH_ORIGINS", "https://*.example.test"),
    ("WENYAN_AUTH_ORIGINS", "http://beta.example.test"),
    ("WENYAN_AUTH_ORIGINS", "https://beta.example.test/"),
    ("WENYAN_AUTH_ORIGINS", "https://user:secret@beta.example.test"),
    ("WENYAN_ACCESS_MODE", "local"), ("WENYAN_AUTH_COOKIE_SECURE", "0"),
    ("WENYAN_ADMIN_ENABLED", "1"), ("WENYAN_AI_ENABLED", "1"),
    ("WENYAN_COLLABORATION_ENABLED", "1"), ("WENYAN_COLLABORATION_REAL_CALLS_ENABLED", "1"),
    ("WENYAN_DATABASE_URL", "sqlite:///:memory:"),
    ("WENYAN_DATABASE_URL", "postgresql://secret:password@host/db"),
    ("VERCEL", "1"),
    ("WENYAN_AUTH_LOGIN_METHOD", "password"), ("WENYAN_AUTH_EMAIL_PROVIDER", "mock"),
    ("WENYAN_AUTH_OTP_SECRET", "too-short"), ("WENYAN_AUTH_OTP_SECRET", "REPLACE_WITH_A_RANDOM_SECRET_AT_LEAST_32_BYTES"),
    ("RESEND_API_KEY", "re_REPLACE_WITH_PRIVATE_SENDING_KEY"),
    ("RESEND_API_KEY", "re_has embedded whitespace_and_is_not_valid"),
    ("WENYAN_AUTH_EMAIL_FROM", "login@auth.example.test"),
    ("WENYAN_AUTH_EMAIL_FROM", "Bad\nInjected: value"),
    ("WENYAN_AUTH_EMAIL_FROM", "login@broken..domain.org"),
    ("WENYAN_AUTH_EMAIL_FROM", "login@中文.org"),
    ("WENYAN_AUTH_EMAIL_DAILY_LIMIT", "0"), ("WENYAN_AUTH_EMAIL_DAILY_LIMIT", "NaN"),
])
def test_preflight_unsafe_config_rejected_without_values(tmp_path, monkeypatch, field, value):
    monkeypatch.setattr(beta_preflight, "_temporary_roots", lambda: [])
    env = safe_environment(tmp_path / "durable.db")
    env[field] = value
    report = beta_preflight.run_preflight(env)
    assert not report["configuration_checks_passed"]
    assert "password@host" not in json.dumps(report)
    assert "re_synthetic_test_credential" not in json.dumps(report)


def test_preflight_rejects_temp_database_and_skipped_probe(tmp_path, monkeypatch):
    monkeypatch.setattr(beta_preflight, "_temporary_roots", lambda: [tmp_path])
    report = beta_preflight.run_preflight(safe_environment(tmp_path / "temporary.db"))
    assert not report["configuration_checks_passed"]
    assert not report["release_ready"]
    assert not beta_preflight.run_preflight(safe_environment(tmp_path / "temporary.db"), check_storage=False)["configuration_checks_passed"]


def test_manifest_missing_and_unrecognized_data_rejected(tmp_path):
    source, target = tmp_path / "source.db", tmp_path / "snapshot.db"
    create_database(source)
    with pytest.raises(BackupError):
        verify(source)
    source.write_bytes(b"not a database")
    with pytest.raises(sqlite3.DatabaseError):
        backup(source, target)
    assert not target.exists()
    assert not Path(str(target) + ".manifest.json").exists()


def test_link_guard_executes_without_windows_symlink_privilege(tmp_path, monkeypatch):
    source = tmp_path / "source.db"
    create_database(source)
    original = Path.is_symlink
    monkeypatch.setattr(Path, "is_symlink", lambda path: path == source or original(path))
    with pytest.raises(BackupError, match="LINK"):
        backup(source, tmp_path / "snapshot.db")


def test_preflight_checks_effective_backend_env_without_secret_output(tmp_path, monkeypatch):
    path = tmp_path / "ai.env"
    path.write_text("WENYAN_AI_ENABLED=1\nDEEPSEEK_API_KEY=DO_NOT_PRINT_REALISTIC_SECRET\n", encoding="utf-8")
    monkeypatch.setattr(beta_preflight, "_backend_ai_env_file", lambda: path)
    monkeypatch.setattr(beta_preflight, "_temporary_roots", lambda: [])
    env = safe_environment(tmp_path / "durable.db")
    del env["WENYAN_AI_ENABLED"]
    del env["DEEPSEEK_API_KEY"]
    result = beta_preflight.run_preflight(env)
    check = next(item for item in result["checks"] if item["check"] == "effective_ai_disabled")
    assert not check["passed"]
    assert not result["configuration_checks_passed"]
    assert "DO_NOT_PRINT_REALISTIC_SECRET" not in json.dumps(result)
    env["WENYAN_AI_ENABLED"] = "0"
    assert beta_preflight.run_preflight(env)["configuration_checks_passed"]
