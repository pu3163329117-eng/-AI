from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sqlite3
from types import SimpleNamespace

import pytest

from backend.scripts import beta_ops_health as ops


NOW = 1800000000.0


@pytest.fixture
def config(tmp_path):
    folder = tmp_path / "synthetic-ops"
    folder.mkdir()
    return {"state": folder / "health-state.json", "synthetic_outbox": folder / "outbox.json",
            "cooldown_seconds": 3600, "reminder_seconds": 21600, "daily_limit": 4,
            "sender": "ops@auth.example.com", "recipient": "synthetic@example.com", "api_key": "SYNTHETIC-KEY"}


def test_incident_dedup_cooldown_and_one_recovery(config, monkeypatch):
    deliveries = []
    monkeypatch.setattr(ops, "send_alert", lambda *args: deliveries.append(args[1]))
    assert ops.process(config, ["DISK_LOW"], {}, NOW)["alert"] == "sent"
    assert ops.process(config, ["DISK_LOW"], {}, NOW + 3700)["alert"] == "not_needed"
    assert ops.process(config, ["DISK_LOW", "BACKUP_FAILED"], {}, NOW + 3800)["alert"] == "sent"
    assert ops.process(config, [], {}, NOW + 4000)["alert"] == "cooldown"
    assert ops.process(config, [], {}, NOW + 7500)["alert"] == "sent"
    assert ops.process(config, [], {}, NOW + 15000)["alert"] == "not_needed"
    assert deliveries == ["INCIDENT", "INCIDENT", "RECOVERY"]


def test_failed_delivery_is_bounded_and_never_emits_exception_or_recipient(config, monkeypatch, capsys):
    config["daily_limit"] = 2
    def fail(*args):
        raise RuntimeError("SYNTHETIC-SECRET synthetic@example.com")
    monkeypatch.setattr(ops, "send_alert", fail)
    assert ops.process(config, ["DISK_LOW"], {}, NOW)["alert"] == "delivery_failed"
    assert ops.process(config, ["DISK_LOW"], {}, NOW + 60)["alert"] == "cooldown"
    assert ops.process(config, ["DISK_LOW"], {}, NOW + 3700)["alert"] == "delivery_failed"
    assert ops.process(config, ["DISK_LOW"], {}, NOW + 7400)["alert"] == "daily_limit"
    state = json.loads(config["state"].read_text())
    assert state["attempts"] == 2
    assert "SECRET" not in config["state"].read_text() and "@" not in config["state"].read_text()
    assert not capsys.readouterr().out


def test_daily_budget_resets_at_utc_midnight(config, monkeypatch):
    config["daily_limit"] = 1
    monkeypatch.setattr(ops, "send_alert", lambda *args: None)
    assert ops.process(config, ["DISK_LOW"], {}, NOW)["alert"] == "sent"
    assert ops.process(config, ["DISK_LOW", "SERVICE_FAILED"], {}, NOW + 3700)["alert"] == "daily_limit"
    assert ops.process(config, ["DISK_LOW", "SERVICE_FAILED"], {}, NOW + 86400)["alert"] == "sent"


def test_no_recipient_means_no_email(config, monkeypatch):
    config["recipient"] = ""
    monkeypatch.setattr(ops, "send_alert", lambda *args: pytest.fail("must not send"))
    report = ops.process(config, ["BACKUP_FAILED"], {}, NOW)
    assert report["alert"] == "recipient_not_configured"
    assert json.loads(config["state"].read_text())["attempts"] == 0
    assert ops.process(config, [], {}, NOW + 60)["alert"] == "recipient_not_configured"


def test_synthetic_cli_cannot_read_live_configuration_or_network(config, monkeypatch, capsys):
    monkeypatch.setattr(ops, "configuration", lambda: pytest.fail("no real key/config"))
    monkeypatch.setattr(ops, "inspect", lambda *args: pytest.fail("no live checks"))
    monkeypatch.setattr(ops, "send_alert", lambda *args: pytest.fail("no real network"))
    args = ["--synthetic", "DISK_LOW", "--state", str(config["state"]), "--outbox", str(config["synthetic_outbox"])]
    assert ops.main(args) == 1
    report = json.loads(capsys.readouterr().out)
    assert report["synthetic"] and report["alert"] == "synthetic_recorded"
    assert json.loads(config["synthetic_outbox"].read_text()) == {"synthetic": True, "event": "INCIDENT", "findings": ["DISK_LOW"]}
    assert "@" not in config["synthetic_outbox"].read_text()


def test_synthetic_rejects_nonisolated_paths(config, capsys):
    assert ops.main(["--synthetic", "DISK_LOW", "--state", str(config["state"].parent.parent / "health-state.json"),
                     "--outbox", str(config["synthetic_outbox"])]) == 2
    assert json.loads(capsys.readouterr().out) == {"error": "OPS_CHECK_FAILED"}


def test_otp_budget_reads_only_current_utc_counter(tmp_path):
    database = tmp_path / "synthetic.db"
    digest = hashlib.sha256(b"email:send:global").hexdigest()
    with sqlite3.connect(database) as db:
        db.execute("CREATE TABLE auth_attempts(key TEXT PRIMARY KEY, attempts INTEGER)")
        db.execute("CREATE TABLE auth_users(email TEXT)")
        db.execute("INSERT INTO auth_users VALUES ('synthetic-secret@example.com')")
        db.executemany("INSERT INTO auth_attempts VALUES (?,?)", [(f"{int(NOW)//86400}:{digest}", 67),
                (f"{int(NOW)//86400-1}:{digest}", 999), ("SYNTHETIC-UNRELATED-KEY", 100)])
    assert ops.email_budget(database, NOW, 80) == {"otp_attempts": 67, "otp_limit": 80, "otp_remaining": 13}
    assert ops.email_budget(database, NOW + 86400, 80)["otp_attempts"] == 0


def test_offsite_receipt_requires_success_freshness_schema_and_hash(tmp_path):
    receipt = tmp_path / "offsite.json"
    good = {"format": "wenyan-offsite-receipt-v1", "status": "ok", "backup_sha256": "b" * 64,
            "cipher_sha256": "c" * 64, "cipher_size_bytes": 128,
            "completed_at_utc": datetime.fromtimestamp(NOW, timezone.utc).isoformat()}
    receipt.write_text(json.dumps(good))
    assert ops._fresh_offsite(receipt, NOW, 30)
    assert not ops._fresh_offsite(receipt, NOW + 31 * 3600, 30)
    assert not ops._fresh_offsite(receipt, NOW - 600, 30)
    for field, value in [("status", "error"), ("format", "unknown"), ("backup_sha256", "bad"),
                         ("cipher_sha256", "bad"), ("cipher_size_bytes", 0)]:
        receipt.write_text(json.dumps({**good, field: value}))
        assert not ops._fresh_offsite(receipt, NOW, 30)


def test_local_backup_hash_is_verified_not_just_recent_mtime(tmp_path):
    database = tmp_path / "beta-synthetic.db"
    database.write_bytes(b"synthetic-snapshot")
    manifest = Path(str(database) + ".manifest.json")
    manifest.write_text(json.dumps({"format": "wenyan-sqlite-backup-v1", "integrity": "ok", "foreign_keys": "ok",
        "database_size_bytes": database.stat().st_size, "database_sha256": hashlib.sha256(database.read_bytes()).hexdigest(),
        "created_at_utc": datetime.fromtimestamp(NOW, timezone.utc).isoformat()}))
    assert ops._fresh_backup(tmp_path, NOW, 30)
    database.write_bytes(b"tampered-snapshot!")
    assert not ops._fresh_backup(tmp_path, NOW, 30)


def test_provider_payload_contains_only_allowlisted_aggregate_details(config, monkeypatch):
    captured = []
    class Response:
        status = 200
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def read(self, size): return b'{"id":"synthetic-receipt"}'
    def open_request(request, timeout):
        assert request.full_url == "https://api.resend.com/emails" and timeout == 5
        assert request.get_header("User-agent") == "wenyan-beta-ops/1.0"
        captured.append(json.loads(request.data))
        return Response()
    monkeypatch.setattr(ops.urllib.request, "build_opener", lambda *args: SimpleNamespace(open=open_request))
    ops.send_alert(config, "INCIDENT", ["DISK_LOW", "SYNTHETIC-PRIVATE-ROW"],
        {"disk_free_mib": 10, "otp_remaining": 3, "email": "synthetic-secret@example.com", "otp_limit": "SYNTHETIC-SECRET"}, NOW)
    text = captured[0]["text"]
    assert "SYNTHETIC" not in text and "@" not in text
    assert json.loads(text)["metrics"] == {"disk_free_mib": 10, "otp_remaining": 3}


def test_health_checks_never_follow_nonloopback_urls(config):
    config["health_url"] = "https://untrusted.invalid/"
    with pytest.raises(ValueError, match="LOOPBACK"):
        ops.inspect(config, NOW)


def test_corrupt_state_fails_closed_without_sending(config, monkeypatch):
    config["state"].write_text('{"active": ["SYNTHETIC-PRIVATE-ROW"]}')
    monkeypatch.setattr(ops, "send_alert", lambda *args: pytest.fail("must not send"))
    with pytest.raises(ValueError, match="OPS_STATE_INVALID"):
        ops.process(config, ["DISK_LOW"], {}, NOW)


def test_inspection_collects_only_operational_aggregates(config, tmp_path, monkeypatch):
    config.update(health_url="http://127.0.0.1:8000/api/health", backup_dir=tmp_path,
        offsite_receipt=tmp_path / "absent.json", backup_hours=30, disk_path=tmp_path,
        disk_min_mib=2048, database=tmp_path / "db.db", otp_limit=70, otp_warning=20)
    class Response:
        status = 200
        def __enter__(self): return self
        def __exit__(self, *args): pass
    monkeypatch.setattr(ops.urllib.request, "build_opener", lambda *args: SimpleNamespace(open=lambda *a, **kw: Response()))
    monkeypatch.setattr(ops.shutil, "disk_usage", lambda path: SimpleNamespace(total=10000 * 1024**2, free=500 * 1024**2))
    monkeypatch.setattr(ops, "email_budget", lambda *args: {"otp_attempts": 63, "otp_limit": 70, "otp_remaining": 7})
    monkeypatch.setattr(ops.subprocess, "run", lambda args, **kw: SimpleNamespace(stdout="failed" if args[-1] == "wenyan-beta-backup.service" else "active"))
    findings, metrics = ops.inspect(config, NOW)
    assert findings == ["BACKUP_FAILED", "DISK_LOW", "EMAIL_BUDGET_LOW", "LOCAL_BACKUP_STALE", "OFFSITE_BACKUP_STALE"]
    assert metrics == {"disk_free_mib": 500, "disk_free_percent": 5.0, "otp_attempts": 63, "otp_limit": 70, "otp_remaining": 7}


def test_delivery_failure_does_not_claim_recovery(config, monkeypatch):
    monkeypatch.setattr(ops, "send_alert", lambda *args: (_ for _ in ()).throw(OSError("synthetic failure")))
    assert ops.process(config, ["DISK_LOW"], {}, NOW)["alert"] == "delivery_failed"
    assert ops.process(config, [], {}, NOW + 4000)["alert"] == "not_needed"


def test_same_incident_reminder_after_six_hours(config, monkeypatch):
    sent = []
    monkeypatch.setattr(ops, "send_alert", lambda *args: sent.append(args[1]))
    assert ops.process(config, ["DISK_LOW"], {}, NOW)["alert"] == "sent"
    assert ops.process(config, ["DISK_LOW"], {}, NOW + 21601)["alert"] == "sent"
    assert sent == ["INCIDENT", "INCIDENT"]


def test_ops_unit_templates_do_not_add_public_listener_or_root():
    root = Path(__file__).resolve().parents[2] / "deploy" / "beta"
    for filename in ("wenyan-beta-ops-health.service", "wenyan-beta-ops-failure@.service", "wenyan-beta-ops-alert-test.service"):
        unit = (root / filename).read_text()
        assert "User=wenyan" in unit and "ReadWritePaths=/var/lib/wenyan-ops" in unit
        assert "EnvironmentFile=/etc/wenyan/beta.env" in unit
        assert "EnvironmentFile=-/etc/wenyan/ops-health.env" in unit
        assert "ReadOnlyPaths=/var/lib/wenyan /var/backups/wenyan" in unit
        assert "OnFailure=" not in unit and "--host" not in unit
    assert "OnFailure=wenyan-beta-ops-failure@%n.service" in (root / "wenyan-beta-ops-onfailure.conf.example").read_text()
    assert "--test-alert" in (root / "wenyan-beta-ops-alert-test.service").read_text()


def test_production_paths_cannot_collide_with_receipt_or_leave_private_namespace(monkeypatch):
    monkeypatch.setenv("WENYAN_OPS_STATE", "/var/lib/wenyan-ops/offsite-success.json")
    with pytest.raises(ValueError, match="FIXED_PRIVATE"):
        ops.configuration()


def test_explicit_delivery_test_is_bounded_and_does_not_create_recovery(config, monkeypatch):
    sent = []
    monkeypatch.setattr(ops, "send_alert", lambda *args: sent.append((args[1], args[2], args[3])))
    assert ops.process(config, [], {}, NOW, test_alert=True)["alert"] == "sent"
    assert ops.process(config, [], {}, NOW + 100, test_alert=True)["alert"] == "cooldown"
    assert ops.process(config, [], {}, NOW + 4000)["alert"] == "not_needed"
    assert sent == [("DELIVERY_TEST", [], {})]
    assert json.loads(config["state"].read_text())["attempts"] == 1


def test_delivery_test_preserves_existing_notified_incident(config, monkeypatch):
    monkeypatch.setattr(ops, "send_alert", lambda *args: None)
    ops.process(config, ["DISK_LOW"], {}, NOW)
    assert ops.process(config, [], {}, NOW + 4000, test_alert=True)["alert"] == "sent"
    state = json.loads(config["state"].read_text())
    assert state["active"] == ["DISK_LOW"] and state["last_notified"] == ["DISK_LOW"] and state["notified_incident"]


def test_delivery_test_cli_does_not_probe_database_or_systemd(config, monkeypatch, capsys):
    monkeypatch.setattr(ops, "configuration", lambda: config)
    monkeypatch.setattr(ops, "inspect", lambda *args: pytest.fail("no real DB for delivery test"))
    monkeypatch.setattr(ops, "send_alert", lambda *args: None)
    assert ops.main(["--test-alert"]) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["alert"] == "sent" and report["event"] == "DELIVERY_TEST" and not report["synthetic"]
