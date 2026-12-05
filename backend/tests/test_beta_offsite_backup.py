"""Synthetic-only offsite workflow tests; external COS is always a memory fake."""
from dataclasses import replace
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tarfile
from types import SimpleNamespace

import pytest

from backend.scripts import beta_offsite_backup as offsite


class MemoryCos:
    def __init__(self):
        self.objects, self.calls, self.head_override = {}, [], None

    def put_object(self, **kwargs):
        self.calls.append(("PUT", kwargs["Key"]))
        assert kwargs["Metadata"]["x-cos-forbid-overwrite"] == "true"
        assert "ACL" not in kwargs and "SecretKey" not in kwargs
        key = kwargs["Key"]
        if key in self.objects:
            raise RuntimeError("forbidden overwrite")
        data = kwargs["Body"].read()
        assert data.startswith(offsite.AGE_HEADER)
        assert b"SYNTHETIC_LEARNING_ROW" not in data
        # SDK 1.9.44 preserves integer header values; requests rejects them
        # before transport. Do not let the in-memory provider hide this boundary.
        assert type(kwargs["ContentLength"]) is str
        assert len(data) == int(kwargs["ContentLength"])
        self.objects[key] = (data, kwargs["Metadata"]["x-cos-meta-sha256"])
        return {"ETag": "synthetic"}

    def head_object(self, **kwargs):
        self.calls.append(("HEAD", kwargs["Key"]))
        data, digest = self.objects[kwargs["Key"]]
        return self.head_override or {"Content-Length": str(len(data)), "x-cos-meta-sha256": digest}

    def get_object(self, **kwargs):
        self.calls.append(("GET", kwargs["Key"]))
        return {"Body": SimpleNamespace(get_raw_stream=lambda: io.BytesIO(self.objects[kwargs["Key"]][0]))}


@pytest.fixture
def setup(tmp_path):
    tmp_path.chmod(0o700)
    database = tmp_path / "synthetic.db"
    with sqlite3.connect(database) as db:
        db.executescript("""
            CREATE TABLE auth_users(id TEXT PRIMARY KEY);
            CREATE TABLE auth_sessions(id TEXT PRIMARY KEY, revoked_at TEXT);
            CREATE TABLE auth_invites(id TEXT PRIMARY KEY, revoked_at TEXT);
            CREATE TABLE auth_email_challenges(id TEXT PRIMARY KEY, revoked_at TEXT, deliverable INTEGER);
            CREATE TABLE learning(value TEXT);
            INSERT INTO auth_users VALUES('synthetic-user');
            INSERT INTO auth_sessions VALUES('synthetic-session',NULL);
            INSERT INTO auth_invites VALUES('synthetic-invite',NULL);
            INSERT INTO auth_email_challenges VALUES('synthetic-proof',NULL,1);
            INSERT INTO learning VALUES('SYNTHETIC_LEARNING_ROW');
        """)
    database.chmod(0o600)
    work = tmp_path / "private-work"
    work.mkdir(mode=0o700)
    identity = tmp_path / "synthetic-identity"
    identity.write_text("SYNTHETIC-IDENTITY-NOT-A-REAL-KEY")
    identity.chmod(0o600)
    config = offsite.Settings(region="ap-hongkong", bucket="synthetic-backups-1250000000", prefix="wenyan-beta/encrypted/",
                              recipient="age1" + "q" * 58, secret_id="SYNTHETIC_ID_NO_REAL_ACCOUNT", secret_key="SYNTHETIC_SECRET_NO_REAL_ACCOUNT",
                              age_bin=work / "synthetic-age", identity_path=identity, receipt_path=tmp_path / "success.json", max_bytes=8 * 1024 * 1024)
    return database, work, config, MemoryCos()


@pytest.fixture
def fake_age(monkeypatch):
    # A clearly synthetic reversible transform tests file/network plumbing only.
    # Crypto validity is tested exclusively by the real age integration below.
    def run(config, source, target, *, decrypt=False):
        data = source.read_bytes()
        if decrypt:
            if not data.startswith(offsite.AGE_HEADER):
                raise offsite.OffsiteError("OFFSITE_AGE_FAILED")
            data = bytes(byte ^ 0xA5 for byte in data[len(offsite.AGE_HEADER):])
        else:
            data = offsite.AGE_HEADER + bytes(byte ^ 0xA5 for byte in data)
        with offsite._new_file(target) as stream:
            stream.write(data)
    monkeypatch.setattr(offsite, "_age", run)


def test_create_uploads_only_ciphertext_verifies_remote_and_atomic_success(setup, fake_age):
    source, work, config, client = setup
    report = offsite.create(source, work, config, client=client)
    assert report["format"] == offsite.FORMAT and report["status"] == "ok"
    assert report["object_key"].startswith(config.prefix)
    assert [method for method, _ in client.calls] == ["PUT", "HEAD", "GET"]
    assert json.loads(config.receipt_path.read_text()) == report
    assert not list(work.glob("*.age")) and not list(work.glob(".offsite-*"))
    if os.name != "nt":
        assert config.receipt_path.stat().st_mode & 0o777 == 0o600
    text = config.receipt_path.read_text()
    assert config.secret_key not in text and "SYNTHETIC_LEARNING_ROW" not in text


def test_repeat_runs_are_unique_and_preserve_prior_cloud_objects(setup, fake_age):
    source, work, config, client = setup
    first = offsite.create(source, work, config, client=client)
    second = offsite.create(source, work, config, client=client)
    assert first["object_key"] != second["object_key"]
    assert len(client.objects) == 2
    assert json.loads(config.receipt_path.read_text())["object_key"] == second["object_key"]


@pytest.mark.parametrize("fault", ["head_size", "head_hash", "download_hash", "upload_error"])
def test_remote_failure_never_updates_last_success_receipt(setup, fake_age, fault, monkeypatch):
    source, work, config, client = setup
    offsite.create(source, work, config, client=client)
    previous = config.receipt_path.read_bytes()
    if fault == "head_size":
        client.head_override = {"Content-Length": "0", "x-cos-meta-sha256": "f" * 64}
    elif fault == "head_hash":
        real_head = client.head_object
        monkeypatch.setattr(client, "head_object", lambda **kwargs: {**real_head(**kwargs), "x-cos-meta-sha256": "f" * 64})
    elif fault == "download_hash":
        monkeypatch.setattr(client, "get_object", lambda **kwargs: {"Body": SimpleNamespace(get_raw_stream=lambda: io.BytesIO(b"tampered"))})
    else:
        def fail(**kwargs):
            raise RuntimeError("SYNTHETIC_SECRET_MUST_NOT_LOG")
        monkeypatch.setattr(client, "put_object", fail)
    with pytest.raises((offsite.OffsiteError, RuntimeError)):
        offsite.create(source, work, config, client=client)
    assert config.receipt_path.read_bytes() == previous
    assert not list(work.glob("*.age")) and not list(work.glob(".offsite-*"))


def test_recover_uses_fresh_directory_revokes_all_auth_and_preserves_live(setup, fake_age):
    source, work, config, client = setup
    original = source.read_bytes()
    offsite.create(source, work, config, client=client)
    restored = offsite.recover(config.receipt_path, work, config, offline_confirmed=True, client=client)
    assert source.read_bytes() == original
    recovered = Path(restored["restore_directory"]) / "restored.db"
    assert recovered.parent.parent == work and recovered != source
    assert restored["auth_revocations"] == {"revoked_sessions": 1, "revoked_invitations": 1, "revoked_email_challenges": 1}
    with sqlite3.connect(recovered) as db:
        assert db.execute("SELECT value FROM learning").fetchone() == ("SYNTHETIC_LEARNING_ROW",)
        assert db.execute("SELECT COUNT(*) FROM auth_sessions WHERE revoked_at IS NULL").fetchone() == (0,)
        assert db.execute("SELECT deliverable FROM auth_email_challenges").fetchone() == (0,)


@pytest.mark.parametrize("field,value", [("bucket", "foreign-1250000000"), ("region", "ap-shanghai"),
    ("object_key", "foreign/file.tar.age"), ("object_key", "wenyan-beta/encrypted/../escape.tar.age"),
    ("cipher_size_bytes", 10**12), ("cipher_sha256", "not-a-hash")])
def test_untrusted_receipt_cannot_change_cloud_target_or_bounds(setup, fake_age, field, value):
    source, work, config, client = setup
    report = offsite.create(source, work, config, client=client)
    report[field] = value
    config.receipt_path.write_text(json.dumps(report))
    calls_before = list(client.calls)
    with pytest.raises(offsite.OffsiteError):
        offsite.recover(config.receipt_path, work, config, offline_confirmed=True, client=client)
    assert client.calls == calls_before


def test_recover_requires_offline_confirmation_and_local_identity(setup, fake_age):
    source, work, config, client = setup
    offsite.create(source, work, config, client=client)
    with pytest.raises(offsite.OffsiteError, match="OFFLINE_CONFIRMATION"):
        offsite.recover(config.receipt_path, work, config, client=client)
    with pytest.raises(offsite.OffsiteError, match="OFFLINE_IDENTITY"):
        offsite.recover(config.receipt_path, work, replace(config, identity_path=None), offline_confirmed=True, client=client)


@pytest.mark.parametrize("field,value", [("region", "https://attacker.test"), ("bucket", "../bucket"),
    ("prefix", ""), ("prefix", "../"), ("prefix", "safe//"), ("recipient", "ssh-ed25519 evil"),
    ("max_bytes", 10**12), ("secret_key", ""), ("age_bin", Path("relative-age"))])
def test_invalid_config_is_rejected_without_network(setup, field, value):
    source, work, config, client = setup
    with pytest.raises(offsite.OffsiteError):
        offsite.create(source, work, replace(config, **{field: value}), client=client)
    assert not client.calls


def test_hardlink_source_and_occupied_receipt_are_rejected(setup, fake_age):
    source, work, config, client = setup
    link = work / "linked.db"
    os.link(source, link)
    with pytest.raises(offsite.OffsiteError, match="UNSAFE_FILE"):
        offsite.create(source, work, config, client=client)
    link.unlink()
    config.receipt_path.write_text('{"unrelated":"do not overwrite"}')
    config.receipt_path.chmod(0o600)
    with pytest.raises(offsite.OffsiteError, match="TARGET_OCCUPIED"):
        offsite.create(source, work, config, client=client)
    assert json.loads(config.receipt_path.read_text()) == {"unrelated": "do not overwrite"}


def test_symlink_work_or_source_is_rejected(setup):
    source, work, config, client = setup
    link = source.parent / "symlink.db"
    try:
        link.symlink_to(source)
    except OSError:
        pytest.skip("Windows symlink privilege unavailable")
    with pytest.raises(offsite.OffsiteError):
        offsite.create(link, work, config, client=client)
    assert not client.calls


def test_oversize_source_rejected_before_encryption(setup):
    source, work, config, client = setup
    with pytest.raises(offsite.OffsiteError, match="SIZE_LIMIT"):
        offsite.create(source, work, replace(config, max_bytes=16384), client=client)
    assert not client.calls


def test_cli_never_prints_provider_exception_or_credentials(setup, monkeypatch, capsys):
    source, work, config, _ = setup
    monkeypatch.setattr(offsite, "settings", lambda: config)
    def fail(*args, **kwargs):
        raise RuntimeError("SYNTHETIC_SECRET_MUST_NOT_LOG")
    monkeypatch.setattr(offsite, "create", fail)
    assert offsite.main(["create", "--database", str(source), "--work-root", str(work)]) == 1
    output = capsys.readouterr()
    assert json.loads(output.err) == {"status": "error", "code": "OFFSITE_OPERATION_FAILED"}
    assert "SYNTHETIC_SECRET" not in output.err and config.secret_id not in output.err


def test_concurrent_job_lock_rejects_second_creator(setup, fake_age):
    source, work, config, client = setup
    with offsite._locked(work):
        with pytest.raises(offsite.OffsiteError, match="ALREADY_RUNNING"):
            offsite.create(source, work, config, client=client)
    assert not client.calls


def test_private_json_env_override_and_no_credential_repr(setup):
    _, work, config, _ = setup
    values = {"WENYAN_OFFSITE_REGION": config.region, "WENYAN_OFFSITE_BUCKET": config.bucket,
              "WENYAN_OFFSITE_PREFIX": config.prefix, "WENYAN_OFFSITE_RECIPIENT": config.recipient,
              "WENYAN_OFFSITE_SECRET_ID": config.secret_id, "WENYAN_OFFSITE_SECRET_KEY": config.secret_key,
              "WENYAN_OFFSITE_AGE_BIN": str(work / "age")}
    path = work / "private-config.json"
    path.write_text(json.dumps(values))
    path.chmod(0o600)
    loaded = offsite.settings({"WENYAN_OFFSITE_CONFIG": str(path), "WENYAN_OFFSITE_MAX_BYTES": "1048576"})
    assert loaded.max_bytes == 1048576 and loaded.region == config.region
    assert config.secret_id not in repr(loaded) and config.secret_key not in repr(loaded)
    with pytest.raises(offsite.OffsiteError):
        offsite.settings({**values, "WENYAN_OFFSITE_SECRET_KEY": "REPLACE_REAL_SECRET"})


def test_sdk_is_https_verified_nonredirecting_without_ambient_proxy(setup, monkeypatch):
    _, _, config, _ = setup
    captured = {}
    class Session:
        trust_env = True
    def conf(**kwargs):
        captured["config"] = kwargs
        return kwargs
    def client(conf, **kwargs):
        captured.update(kwargs)
        return "synthetic-client"
    monkeypatch.setitem(sys.modules, "qcloud_cos", SimpleNamespace(CosConfig=conf, CosS3Client=client))
    monkeypatch.setitem(sys.modules, "requests", SimpleNamespace(Session=Session))
    assert offsite.cos_client(config) == "synthetic-client"
    assert captured["config"]["Scheme"] == "https" and captured["config"]["VerifySSL"] is True
    assert captured["config"]["AllowRedirects"] is False and captured["retry"] == 0
    assert captured["session"].trust_env is False


def test_upload_headers_pass_real_requests_prepare_without_transport(setup, fake_age, monkeypatch):
    requests = pytest.importorskip("requests")
    source, work, config, client = setup
    actual_put = client.put_object
    session = requests.Session()
    session.trust_env = False
    def forbidden_transport(*_args, **_kwargs):
        pytest.fail("the header regression test must never send a network request")
    monkeypatch.setattr(session, "send", forbidden_transport)
    def check_headers(**kwargs):
        # Mirror only pinned SDK's public mapped headers. Real requests performs
        # its own validation; a ContentLength int fails at prepare_headers.
        headers = {"Content-Length": kwargs["ContentLength"], "Content-Type": kwargs["ContentType"], **kwargs["Metadata"]}
        prepared = session.prepare_request(requests.Request("PUT", "https://synthetic.invalid", headers=headers, data=kwargs["Body"]))
        assert prepared.headers["Content-Length"] == kwargs["ContentLength"]
        return actual_put(**kwargs)
    monkeypatch.setattr(client, "put_object", check_headers)
    offsite.create(source, work, config, client=client)


@pytest.mark.parametrize("attack", ["traversal", "symlink", "extra_entry", "duplicate_entry"])
def test_decrypted_archive_is_strict_allowlist_without_extraction_escape(setup, fake_age, attack):
    source, work, config, client = setup
    report = offsite.create(source, work, config, client=client)
    body = io.BytesIO()
    with tarfile.open(fileobj=body, mode="w") as tar:
        names = ["snapshot.db", "snapshot.db.manifest.json"]
        if attack == "traversal":
            names[0] = "../escape.db"
        elif attack == "extra_entry":
            names.append("extra-private-file")
        elif attack == "duplicate_entry":
            names.append("snapshot.db")
        for name in names:
            entry = tarfile.TarInfo(name)
            if attack == "symlink" and name == "snapshot.db":
                entry.type, entry.linkname = tarfile.SYMTYPE, "../escape.db"
            tar.addfile(entry)
    encrypted = offsite.AGE_HEADER + bytes(byte ^ 0xA5 for byte in body.getvalue())
    report["cipher_sha256"] = hashlib.sha256(encrypted).hexdigest()
    report["cipher_size_bytes"] = len(encrypted)
    client.objects[report["object_key"]] = (encrypted, report["cipher_sha256"])
    config.receipt_path.write_text(json.dumps(report))
    with pytest.raises(offsite.OffsiteError, match="ARCHIVE_INVALID"):
        offsite.recover(config.receipt_path, work, config, offline_confirmed=True, client=client)
    assert not (work / "escape.db").exists()
    assert not list(work.glob("restore-*/restored.db"))


def test_age_subprocess_does_not_inherit_secrets_or_log_stderr(setup, monkeypatch):
    source, work, config, _ = setup
    binary = work / "synthetic-age"
    binary.write_bytes(b"synthetic-placeholder")
    monkeypatch.setenv("RESEND_API_KEY", "SYNTHETIC_NO_REAL_KEY")
    def run(command, **kwargs):
        assert "RESEND_API_KEY" not in kwargs["env"] and "WENYAN_OFFSITE_SECRET_KEY" not in kwargs["env"]
        assert kwargs["stderr"] == subprocess.DEVNULL and not kwargs.get("shell")
        kwargs["stdout"].write(offsite.AGE_HEADER + b"synthetic")
        return SimpleNamespace(returncode=0)
    monkeypatch.setattr(subprocess, "run", run)
    offsite._age(replace(config, age_bin=binary), source, work / "cipher.age")


def test_real_age_roundtrip_and_tamper_failure_when_available(setup):
    age, keygen = shutil.which("age"), shutil.which("age-keygen")
    if not age or not keygen:
        pytest.skip("real age/age-keygen unavailable; target Ubuntu must run crypto integration")
    source, work, config, client = setup
    identity = source.parent / "actual-synthetic-identity"
    result = subprocess.run([keygen, "-o", str(identity)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
    assert result.returncode == 0
    identity.chmod(0o600)
    recipient = subprocess.run([keygen, "-y", str(identity)], capture_output=True, text=True, timeout=15, check=True).stdout.strip()
    config = replace(config, recipient=recipient, identity_path=identity, age_bin=Path(age).resolve())
    report = offsite.create(source, work, config, client=client)
    restored = offsite.recover(config.receipt_path, work, config, offline_confirmed=True, client=client)
    assert (Path(restored["restore_directory"]) / "restored.db").is_file()
    original, _ = client.objects[report["object_key"]]
    tampered = bytearray(original)
    tampered[-1] ^= 1
    tampered = bytes(tampered)
    # Update remote hash/receipt as an untrusted cloud might; age authentication
    # still must reject the modified ciphertext before restoring any database.
    report["cipher_sha256"] = hashlib.sha256(tampered).hexdigest()
    client.objects[report["object_key"]] = (tampered, report["cipher_sha256"])
    config.receipt_path.write_text(json.dumps(report))
    with pytest.raises(offsite.OffsiteError, match="AGE_FAILED"):
        offsite.recover(config.receipt_path, work, config, offline_confirmed=True, client=client)
