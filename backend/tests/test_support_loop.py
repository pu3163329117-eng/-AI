"""Feedback owner replies: synthetic SQLite, no cloud/email/real secrets."""
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import json
import os
from pathlib import Path
import sqlite3
from uuid import uuid4

import pytest
from sqlalchemy import inspect, text

import backend.access as access
from backend.auth import service as auth
from backend.auth.models import AuthSession, AuthUser, utcnow
from backend.db.experience_models import SupportReply
from backend.db.session import Base
from backend.scripts import beta_support as support
from backend.tests.test_experience_support import beta, payload  # noqa: F401 - shared isolated fixture

MESSAGE = "您好，已经定位到手机页面按钮的问题，我们会在下一版修复。"


def case(beta, **overrides):
    return beta.client.post("/api/v1/support/feedback", json=payload(**overrides)).json()


def publish(beta, record, **overrides):
    return support._publish_reply(beta.path, record["id"], message=overrides.pop("message", MESSAGE),
        request_id=overrides.pop("request_id", str(uuid4())),
        expected_updated_at=overrides.pop("expected_updated_at", support.show(beta.path, record["id"])["updated_at"]), **overrides)


def detail(beta, record, **kwargs):
    return beta.client.get("/api/v1/support/feedback/" + record["id"], **kwargs)


def test_detail_contains_only_owner_contract_and_replies(beta):
    original = payload()
    record = beta.client.post("/api/v1/support/feedback", json=original).json()
    answer = detail(beta, record)
    assert answer.status_code == 200 and answer.headers["cache-control"] == "no-store"
    value = answer.json()
    assert set(value) == {"receipt", "category", "message", "page", "build_version", "updated_at", "replies"}
    assert value["receipt"] == record and value["message"] == original["message"] and value["replies"] == []
    for key in ("user_id", "email", "device", "request_id", "internalnotes", "content_digest"):
        assert key not in value
    published = publish(beta, record, status="in_progress")
    value = detail(beta, record).json()
    assert value["receipt"]["status"] == "in_progress"
    assert value["updated_at"].endswith("Z")
    assert value["replies"] == [{"id": published["reply_id"], "message": MESSAGE,
        "created_at": published["created_at"].replace("+00:00", "Z")}]
    assert set(value["replies"][0]) == {"id", "message", "created_at"}
    listed = beta.client.get("/api/v1/support/feedback").json()["items"][0]
    assert set(listed) == {"id", "reference", "kind", "status", "created_at"}
    assert listed["status"] == "in_progress"


def test_foreign_unknown_and_invalid_ids_are_indistinguishable(beta):
    record = case(beta)
    for record_id, headers in ((record["id"], {"x-synthetic-user": "user-b"}), (str(uuid4()), {}), ("not-a-valid-id", {})):
        answer = detail(beta, {"id": record_id}, headers=headers)
        assert answer.status_code == 404
        assert answer.json() == {"error": {"code": "RESOURCE_NOT_FOUND"}}
    assert detail(beta, record, headers={"x-synthetic-user": "anonymous"}).status_code == 401
    beta.settings.mode = "local"
    assert detail(beta, record).json()["error"]["code"] == "EXPERIENCE_ACCOUNT_REQUIRED"


def test_real_cookie_auth_csrf_expiry_and_no_learner_reply_write(beta, monkeypatch):
    monkeypatch.setattr(access, "current_session", auth.current_session)
    monkeypatch.setattr(access, "require_csrf", auth.require_csrf)
    token, csrf = "a" * 43, "b" * 64
    with beta.factory() as db:
        db.add(AuthSession(id="synthetic-real-cookie-session", token_hash=auth.token_hash(token), user_id="user-a",
            csrf_token=csrf, expires_at=utcnow() + timedelta(hours=1)))
        db.commit()
    beta.client.cookies.set(auth.COOKIE_NAME, token)
    assert beta.client.post("/api/v1/support/feedback", json=payload()).status_code == 403
    result = beta.client.post("/api/v1/support/feedback", json=payload(), headers={"x-csrf-token": csrf})
    assert result.status_code == 201
    record = result.json()
    assert detail(beta, record).status_code == 200
    assert beta.client.post("/api/v1/support/feedback/" + record["id"], json={"message": MESSAGE}).status_code in (404, 405)
    with beta.factory() as db:
        db.get(AuthSession, "synthetic-real-cookie-session").expires_at = utcnow() - timedelta(seconds=1)
        db.commit()
    assert detail(beta, record).status_code == 401


def test_operator_filtering_metadata_only_and_no_sql_injection(beta):
    record = case(beta, kind="privacy", category="other")
    assert len(support.listing(beta.path, kind="privacy", category="other", status="received")["items"]) == 1
    assert support.listing(beta.path, kind="feedback")["items"] == []
    assert support.listing(beta.path, category="bug")["items"] == []
    assert "message" not in support.show(beta.path, record["id"])
    with pytest.raises(support.SupportError, match="LIST_FILTER_INVALID"):
        support.listing(beta.path, kind="privacy' OR 1=1 --")


def test_reply_retry_is_stable_and_does_not_override_later_status(beta):
    record = case(beta)
    version = support.show(beta.path, record["id"])["updated_at"]
    request_id = str(uuid4())
    first = publish(beta, record, request_id=request_id, expected_updated_at=version, status="in_progress")
    row = support.show(beta.path, record["id"])
    support.resolve(beta.path, record["id"], "resolved", expected_updated_at=row["updated_at"])
    assert publish(beta, record, request_id=request_id, expected_updated_at=version, status="in_progress") == first
    assert support.show(beta.path, record["id"])["status"] == "resolved"
    with pytest.raises(support.SupportError, match="IDEMPOTENCY_CONFLICT"):
        publish(beta, record, request_id=request_id, expected_updated_at=version, message="不同的合成回复内容，不允许覆盖原来的回复。", status="in_progress")
    assert len(detail(beta, record).json()["replies"]) == 1


def test_reply_and_status_cas_require_fresh_version(beta):
    record = case(beta)
    before = support.show(beta.path, record["id"])["updated_at"]
    publish(beta, record)
    with pytest.raises(support.SupportError, match="CASE_CHANGED"):
        publish(beta, record, expected_updated_at=before)
    with pytest.raises(support.SupportError, match="CASE_CHANGED"):
        support.resolve(beta.path, record["id"], "resolved", expected_updated_at=before)
    with pytest.raises(support.SupportError, match="EXPECTED_VERSION_REQUIRED"):
        support.resolve(beta.path, record["id"], "resolved")


@pytest.mark.parametrize("message", ["short", "x" * 2001, "key sk-" + "s" * 32, "验证码123456请勿发送", "Bearer " + "a" * 32, "a" * 43, "带有控制字符\x00的无效回复文本"])
def test_reply_rejects_invalid_and_obvious_sensitive_messages(beta, message):
    record = case(beta)
    with pytest.raises(support.SupportError):
        publish(beta, record, message=message)
    assert detail(beta, record).json()["replies"] == []


def test_parallel_replies_cas_prevents_lost_update(beta):
    record = case(beta)
    version = support.show(beta.path, record["id"])["updated_at"]
    def attempt(_):
        try:
            publish(beta, record, expected_updated_at=version)
            return "ok"
        except support.SupportError as error:
            return str(error)
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(attempt, range(6)))
    assert results.count("ok") == 1
    assert results.count("SUPPORT_CASE_CHANGED_REFRESH_REQUIRED") == 5


def test_parallel_identical_reply_replay_is_one_record(beta):
    record = case(beta)
    request_id = str(uuid4())
    version = support.show(beta.path, record["id"])["updated_at"]
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(lambda _: publish(beta, record, request_id=request_id, expected_updated_at=version), range(6)))
    assert len({result["reply_id"] for result in results}) == 1
    assert len(detail(beta, record).json()["replies"]) == 1


def test_parallel_status_updates_require_single_cas_winner(beta):
    record = case(beta)
    version = support.show(beta.path, record["id"])["updated_at"]
    def update(status):
        try:
            return support.resolve(beta.path, record["id"], status, expected_updated_at=version)["status"]
        except support.SupportError as error:
            return str(error)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(update, ("in_progress", "resolved")))
    assert results.count("SUPPORT_CASE_CHANGED_REFRESH_REQUIRED") == 1


def test_twenty_reply_limit_and_replay_does_not_consume_limit(beta):
    record = case(beta)
    request_id = str(uuid4())
    first = publish(beta, record, request_id=request_id)
    for _ in range(19):
        publish(beta, record)
    with pytest.raises(support.SupportError, match="CASE_LIMIT"):
        publish(beta, record)
    assert publish(beta, record, request_id=request_id) == first
    assert len(detail(beta, record).json()["replies"]) == 20


def test_cli_never_accepts_plaintext_argument_and_outputs_no_content(beta, monkeypatch, capsys):
    record = case(beta)
    version = support.show(beta.path, record["id"])["updated_at"]
    monkeypatch.setattr(support, "_private_message_file", lambda path: MESSAGE)
    args = ["--db", str(beta.path), "reply", "--id", record["id"], "--request-id", str(uuid4()),
        "--expected-updated-at", version, "--message-file", "synthetic-private-input-only"]
    assert support.main(args) == 0
    assert MESSAGE not in capsys.readouterr().out
    with pytest.raises(SystemExit):
        support.main([*args, "--message", MESSAGE])
    assert MESSAGE not in capsys.readouterr().err


def test_resolved_deletion_request_never_deletes_account_or_learning_data(beta):
    record = case(beta, kind="deletion", category="other")
    publish(beta, record, status="resolved", message="删除申请已核对。这是申请处理状态，不表示已自动删除账户或学习数据。")
    with beta.factory() as db:
        assert db.get(AuthUser, "user-a") is not None
    assert detail(beta, record).json()["receipt"]["status"] == "resolved"


def test_new_reply_table_is_additive_and_backup_restore_keeps_replies(beta, tmp_path):
    from backend.scripts.beta_backup import backup, restore
    with beta.factory() as db:
        engine = db.get_bind()
        old_columns = [column["name"] for column in inspect(engine).get_columns("support_feedback")]
        SupportReply.__table__.drop(engine)
        Base.metadata.create_all(engine)
        assert [column["name"] for column in inspect(engine).get_columns("support_feedback")] == old_columns
    record = case(beta)
    reply = publish(beta, record)
    snapshot, destination = tmp_path / "backup.db", tmp_path / "restored.db"
    backup(beta.path, snapshot)
    restore(snapshot, destination, offline_confirmed=True)
    with sqlite3.connect(destination) as conn:
        assert conn.execute("SELECT id, message FROM support_replies").fetchall() == [(reply["reply_id"], MESSAGE)]
        assert conn.execute("SELECT COUNT(*) FROM auth_users").fetchone()[0] == 2


@pytest.mark.skipif(os.name != "posix", reason="Private input/output require verified Linux POSIX permissions")
def test_linux_private_file_reply_and_private_export_include_thread(beta):
    import tempfile
    with tempfile.TemporaryDirectory() as directory:
        parent = Path(directory)
        parent.chmod(0o700)
        message = parent / "reply.txt"
        message.write_text(MESSAGE, encoding="utf-8")
        message.chmod(0o600)
        record = case(beta)
        result = support.reply(beta.path, record["id"], message_file=message, request_id=str(uuid4()),
            expected_updated_at=support.show(beta.path, record["id"])["updated_at"])
        assert result["published"]
        output = parent / "thread.json"
        support.export(beta.path, record["id"], output, include_content=True)
        assert json.loads(output.read_text())["replies"][0]["message"] == MESSAGE
        assert output.stat().st_mode & 0o777 == 0o600
        message.chmod(0o644)
        with pytest.raises(support.SupportError, match="PRIVATE_REPLY_FILE_REQUIRED"):
            support.reply(beta.path, record["id"], message_file=message, request_id=str(uuid4()),
                expected_updated_at=support.show(beta.path, record["id"])["updated_at"])
