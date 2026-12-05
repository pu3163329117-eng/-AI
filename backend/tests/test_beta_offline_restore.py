"""Offline recovery against generated keys and synthetic SQLite only."""
from datetime import datetime, timezone
import builtins
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess

import pytest

from backend.scripts import beta_backup as local
from backend.scripts import beta_offline_restore as offline


@pytest.fixture
def package(tmp_path):
    age, keygen = shutil.which("age"), shutil.which("age-keygen")
    if not age or not keygen:
        pytest.skip("real age binaries required for offline crypto integration")
    tmp_path.chmod(0o700)
    identity = tmp_path / "synthetic-identity.txt"
    assert subprocess.run([keygen, "-o", str(identity)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15).returncode == 0
    identity.chmod(0o600)
    recipient = subprocess.run([keygen, "-y", str(identity)], capture_output=True, text=True, timeout=15, check=True).stdout.strip()
    source = tmp_path / "live-synthetic.db"
    with sqlite3.connect(source) as db:
        db.executescript("""
            CREATE TABLE auth_users(id TEXT PRIMARY KEY);
            CREATE TABLE auth_sessions(id TEXT PRIMARY KEY, revoked_at TEXT);
            CREATE TABLE auth_invites(id TEXT PRIMARY KEY, revoked_at TEXT);
            CREATE TABLE auth_email_challenges(id TEXT PRIMARY KEY, revoked_at TEXT, deliverable INTEGER);
            CREATE TABLE learning(value TEXT);
            INSERT INTO auth_users VALUES('synthetic-user');
            INSERT INTO auth_sessions VALUES('synthetic-session',NULL);
            INSERT INTO auth_invites VALUES('synthetic-invite',NULL);
            INSERT INTO auth_email_challenges VALUES('synthetic-otp',NULL,1);
            INSERT INTO learning VALUES('SYNTHETIC_PRIVATE_LEARNING_ROW');
        """)
    source.chmod(0o600)
    snapshot = tmp_path / "snapshot.db"
    metadata = local.backup(source, snapshot)
    import tarfile
    archive = tmp_path / "synthetic.tar"
    with tarfile.open(archive, "w") as tar:
        for path in (snapshot, Path(str(snapshot) + ".manifest.json")):
            tar.add(path, arcname=path.name, recursive=False)
    archive.chmod(0o600)
    cipher = tmp_path / "downloaded.age"
    with archive.open("rb") as stdin, cipher.open("xb") as stdout:
        assert subprocess.run([age, "--encrypt", "--recipient", recipient], stdin=stdin, stdout=stdout,
                              stderr=subprocess.DEVNULL, timeout=15).returncode == 0
    cipher.chmod(0o600)
    report = {"format": offline.FORMAT, "status": "ok", "completed_at_utc": datetime.now(timezone.utc).isoformat(),
              "backup_sha256": metadata["database_sha256"], "cipher_sha256": hashlib.sha256(cipher.read_bytes()).hexdigest(),
              "cipher_size_bytes": cipher.stat().st_size, "bucket": "not-used-offline", "region": "not-used-offline",
              "object_key": "not-used-offline"}
    receipt = tmp_path / "trusted-receipt.json"
    receipt.write_text(json.dumps(report))
    receipt.chmod(0o600)
    return {"identity": identity, "recipient": recipient, "source": source, "cipher": cipher, "receipt": receipt,
            "age": Path(age).resolve(), "keygen": keygen, "root": tmp_path / "new-private-recovery", "report": report}


def run(package, **kwargs):
    return offline.restore(package["cipher"], package["receipt"], package["identity"], package["age"], package["root"],
                           offline_confirmed=True, **kwargs)


def test_real_offline_restore_has_no_network_or_python_identity_read(package, monkeypatch):
    original = package["source"].read_bytes()
    def forbidden_network(*_args, **_kwargs):
        pytest.fail("offline restore must never create a network connection")
    monkeypatch.setattr(socket.socket, "connect", forbidden_network)
    monkeypatch.setattr(socket, "create_connection", forbidden_network)
    original_builtin, original_io = builtins.open, io.open
    def guarded(original):
        def open_file(file, *args, **kwargs):
            if isinstance(file, (str, bytes, os.PathLike)):
                path = Path(os.fsdecode(file))
                assert path.resolve() != package["identity"].resolve(), "Python must not read identity contents"
                assert path.name != ".env", "offline restore must not read environment files"
            return original(file, *args, **kwargs)
        return open_file
    monkeypatch.setattr(builtins, "open", guarded(original_builtin))
    monkeypatch.setattr(io, "open", guarded(original_io))
    result = run(package)
    assert result["status"] == "ok"
    assert result["auth_revocations"] == {"revoked_sessions": 1, "revoked_invitations": 1, "revoked_email_challenges": 1}
    assert package["source"].read_bytes() == original
    assert {path.name for path in package["root"].iterdir()} == {"restored.db", "restored.db.manifest.json"}
    with sqlite3.connect(package["root"] / "restored.db") as db:
        assert db.execute("SELECT value FROM learning").fetchone() == ("SYNTHETIC_PRIVATE_LEARNING_ROW",)
        assert db.execute("SELECT COUNT(*) FROM auth_sessions WHERE revoked_at IS NULL").fetchone() == (0,)
        assert db.execute("SELECT COUNT(*) FROM auth_invites WHERE revoked_at IS NULL").fetchone() == (0,)
        assert db.execute("SELECT deliverable FROM auth_email_challenges").fetchone() == (0,)


@pytest.mark.parametrize("field,value", [("cipher_sha256", "0" * 64), ("cipher_size_bytes", 1),
    ("format", "unknown"), ("status", "error"), ("completed_at_utc", "2026-10-18T00:00:00"),
    ("backup_sha256", "0" * 64)])
def test_wrong_trusted_receipt_is_rejected_without_retaining_plaintext(package, field, value):
    report = {**package["report"], field: value}
    package["receipt"].write_text(json.dumps(report))
    with pytest.raises(offline.OfflineRestoreError):
        run(package)
    assert not package["root"].exists()


def test_tampering_with_recomputed_receipt_still_fails_real_age_authentication(package):
    data = bytearray(package["cipher"].read_bytes())
    data[-1] ^= 1
    package["cipher"].write_bytes(data)
    package["report"]["cipher_sha256"] = hashlib.sha256(data).hexdigest()
    package["receipt"].write_text(json.dumps(package["report"]))
    with pytest.raises(offline.OfflineRestoreError, match="AGE_DECRYPT_FAILED"):
        run(package)
    assert not package["root"].exists()


def test_wrong_private_key_fails_without_retaining_plaintext(package):
    wrong = package["identity"].parent / "different-synthetic-identity"
    assert subprocess.run([package["keygen"], "-o", str(wrong)], stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, timeout=15).returncode == 0
    wrong.chmod(0o600)
    package["identity"] = wrong
    with pytest.raises(offline.OfflineRestoreError, match="AGE_DECRYPT_FAILED"):
        run(package)
    assert not package["root"].exists()


def test_existing_recovery_directory_and_live_database_are_never_overwritten(package):
    package["root"].mkdir(mode=0o700)
    sentinel = package["root"] / "keep.txt"
    sentinel.write_text("keep existing")
    with pytest.raises(offline.OfflineRestoreError, match="NEW_DIRECTORY"):
        run(package)
    assert sentinel.read_text() == "keep existing"
    original = package["source"].read_bytes()
    package["root"] = package["source"]
    with pytest.raises(offline.OfflineRestoreError, match="NEW_DIRECTORY"):
        run(package)
    assert package["source"].read_bytes() == original


def test_offline_confirmation_is_mandatory(package):
    with pytest.raises(offline.OfflineRestoreError, match="CONFIRMATION"):
        offline.restore(package["cipher"], package["receipt"], package["identity"], package["age"], package["root"])
    assert not package["root"].exists()


@pytest.mark.parametrize("which", ["cipher", "receipt", "identity"])
def test_hardlinked_input_is_rejected(package, which):
    alias = package["cipher"].parent / "hardlink-input"
    os.link(package[which], alias)
    with pytest.raises(offline.OfflineRestoreError, match="UNSAFE_FILE"):
        run(package)
    assert not package["root"].exists()


def test_symlinked_recovery_directory_is_rejected(package):
    existing = package["cipher"].parent / "existing-private"
    existing.mkdir(mode=0o700)
    try:
        package["root"].symlink_to(existing, target_is_directory=True)
    except OSError:
        pytest.skip("Windows symlink creation privilege unavailable")
    with pytest.raises(offline.OfflineRestoreError):
        run(package)
    assert not list(existing.iterdir())


@pytest.mark.parametrize("attack", ["traversal", "symlink", "hardlink", "duplicate", "extra", "trailing"])
def test_encrypted_archive_traversal_links_and_extra_data_rejected(package, attack):
    import tarfile
    malicious = package["cipher"].parent / "malicious.tar"
    with tarfile.open(malicious, "w") as tar:
        names = ["snapshot.db", "snapshot.db.manifest.json"]
        if attack == "traversal":
            names[0] = "../escape.db"
        if attack == "duplicate":
            names.append("snapshot.db")
        if attack == "extra":
            names.append("extra.txt")
        for name in names:
            entry = tarfile.TarInfo(name)
            if name == "snapshot.db" and attack in {"symlink", "hardlink"}:
                entry.type = tarfile.SYMTYPE if attack == "symlink" else tarfile.LNKTYPE
                entry.linkname = "../escape.db"
            tar.addfile(entry)
    if attack == "trailing":
        with malicious.open("ab") as stream:
            stream.write(b"nonzero-ignored-trailer")
    # Re-encrypt with a generated public recipient. Only the trusted receipt's
    # ciphertext hash changes; the archive validator must reject before SQLite.
    with malicious.open("rb") as source, package["cipher"].open("wb") as target:
        assert subprocess.run([str(package["age"]), "--encrypt", "--recipient", package["recipient"]],
                              stdin=source, stdout=target, stderr=subprocess.DEVNULL, timeout=15).returncode == 0
    package["report"].update(cipher_sha256=hashlib.sha256(package["cipher"].read_bytes()).hexdigest(),
                             cipher_size_bytes=package["cipher"].stat().st_size)
    package["receipt"].write_text(json.dumps(package["report"]))
    with pytest.raises(offline.OfflineRestoreError, match="ARCHIVE"):
        run(package)
    assert not package["root"].exists() and not (package["root"].parent / "escape.db").exists()


def test_receipt_cloud_credentials_or_path_fields_have_no_authority(package):
    package["report"].update(bucket="https://synthetic.invalid", region="not-a-cloud-region", object_key="/not-a-local-output-path")
    package["receipt"].write_text(json.dumps(package["report"]))
    result = run(package)
    assert Path(result["restore_directory"]) == package["root"]
    assert "synthetic.invalid" not in json.dumps(result)


def test_receipt_rejects_credential_and_output_control_fields(package):
    package["report"].update(secret_key="SYNTHETIC-NOT-A-REAL-SECRET", work_root="/not-authorized")
    package["receipt"].write_text(json.dumps(package["report"]))
    with pytest.raises(offline.OfflineRestoreError, match="RECEIPT_INVALID"):
        run(package)
    assert not package["root"].exists()


@pytest.mark.skipif(os.name != "nt", reason="Windows junction-specific filesystem check")
def test_windows_junction_parent_is_rejected_without_following_target(package):
    existing = package["cipher"].parent / "junction-target"
    existing.mkdir()
    junction = package["cipher"].parent / "junction-parent"
    result = subprocess.run(["cmd.exe", "/d", "/c", "mklink", "/J", str(junction), str(existing)],
                            capture_output=True, timeout=10)
    if result.returncode:
        pytest.skip("Windows junction creation unavailable")
    package["root"] = junction / "new-recovery"
    with pytest.raises(offline.OfflineRestoreError):
        run(package)
    assert not list(existing.iterdir())


def test_cli_suppresses_external_exception_text(package, monkeypatch, capsys):
    def failed(*args, **kwargs):
        raise RuntimeError("SYNTHETIC-KEY-CONTENTS-MUST-NOT-LOG")
    monkeypatch.setattr(offline, "restore", failed)
    assert offline.main(["--cipher", str(package["cipher"]), "--receipt", str(package["receipt"]),
                         "--identity", str(package["identity"]), "--age-bin", str(package["age"]),
                         "--work-root", str(package["root"]), "--offline-confirmed"]) == 1
    output = capsys.readouterr()
    assert json.loads(output.err) == {"status": "error", "code": "OFFLINE_RESTORE_FAILED"}
    assert "KEY-CONTENTS" not in output.err and "SYNTHETIC_PRIVATE_LEARNING_ROW" not in output.err
