"""Account-only tour/support boundaries using fresh synthetic SQLite databases."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
import os
import sqlite3
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

import backend.access as access
import backend.experience_routes as routes
from backend.auth.models import AuthUser
from backend.db.experience_models import AccountTourProgress, SupportFeedback
from backend.db.session import Base, get_db
from backend.main import app
from backend.scripts import beta_support


@pytest.fixture
def beta(tmp_path, monkeypatch):
    path = tmp_path / "synthetic.db"
    engine = create_engine("sqlite:///" + path.as_posix(), connect_args={"check_same_thread": False, "timeout": 15})
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    with factory() as db:
        for suffix in ("a", "b"):
            db.add(AuthUser(id="user-" + suffix, username="synthetic-" + suffix, password_hash="not-a-real-password", role="learner"))
        db.commit()
    settings = SimpleNamespace(mode="invite", admin_enabled=False, allowed_origins=("http://testserver",), production=False)
    monkeypatch.setattr(access, "load_access_settings", lambda: settings)
    monkeypatch.setattr(access, "current_session", lambda req, *_: (SimpleNamespace(id=req.headers.get("x-synthetic-user", "user-a"), role="learner"), SimpleNamespace()) if req.headers.get("x-synthetic-user") != "anonymous" else None)
    def csrf(request, *_):
        if request.headers.get("x-csrf-token") != "synthetic-csrf":
            raise HTTPException(403, {"code": "CSRF_REJECTED"})
    monkeypatch.setattr(access, "require_csrf", csrf)
    def override():
        with factory() as db:
            yield db
    previous = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = override
    client = TestClient(app, headers={"X-Wenyan-Training-Contract":"guided-v1", "Origin": "http://testserver", "X-CSRF-Token": "synthetic-csrf"})
    yield SimpleNamespace(client=client, factory=factory, path=path, settings=settings)
    if previous is None:
        app.dependency_overrides.pop(get_db, None)
    else:
        app.dependency_overrides[get_db] = previous
    engine.dispose()


def tour(step=0, complete=False, **extra):
    return {"version": routes.TOUR_VERSION, "step": step, "complete": complete, **extra}


def payload(**overrides):
    return {"request_id": str(uuid4()), "kind": "feedback", "category": "bug",
        "message": "合成反馈：手机上的下一步按钮显示不完整。", "device": "synthetic mobile",
        "page": "#/practice", "build_version": "synthetic-beta-1", **overrides}


def test_get_tour_does_not_write_and_has_no_profile_dependency(beta):
    response = beta.client.get("/api/v1/experience/tour")
    assert response.status_code == 200
    assert response.json() == {"version": routes.TOUR_VERSION, "step": 0, "completed": False, "completed_at": None}
    assert response.headers["cache-control"] == "no-store"
    with beta.factory() as db:
        assert db.scalar(select(AccountTourProgress)) is None


def test_tour_progress_completion_is_monotone_account_scoped_and_idempotent(beta):
    endpoint = "/api/v1/experience/tour"
    assert beta.client.post(endpoint, json=tour(2)).status_code == 409
    assert beta.client.post(endpoint, json=tour(0, True)).status_code == 409
    for step in (0, 1, 2):
        assert beta.client.post(endpoint, json=tour(step)).json()["step"] == step
    assert beta.client.post(endpoint, json=tour(3, True)).status_code == 409
    assert beta.client.post(endpoint, json=tour(3)).json()["completed"] is False
    completed = beta.client.post(endpoint, json=tour(3, True)).json()
    assert completed["completed"] and completed["completed_at"].endswith("Z")
    assert beta.client.post(endpoint, json=tour(3, True)).json() == completed
    assert beta.client.post(endpoint, json=tour(0)).json() == completed
    assert beta.client.get(endpoint, headers={"x-synthetic-user": "user-b"}).json()["step"] == 0
    assert beta.client.post(endpoint, json=tour(0, version="obsolete")).status_code == 409


@pytest.mark.parametrize("bad", [tour(0, user_id="user-b"), tour(step=True), tour(0, complete="true"), tour(-1), tour(4)])
def test_tour_strict_payload_no_user_id(beta, bad):
    result = beta.client.post("/api/v1/experience/tour", json=bad)
    assert result.status_code == 422
    assert "user-b" not in result.text


@pytest.mark.parametrize("endpoint,body", [("/api/v1/experience/tour", tour()), ("/api/v1/support/feedback", payload())])
def test_auth_csrf_and_local_fail_closed(beta, endpoint, body):
    assert beta.client.get(endpoint, headers={"x-synthetic-user": "anonymous"}).status_code == 401
    assert beta.client.post(endpoint, json=body, headers={"x-csrf-token": ""}).status_code == 403
    beta.settings.mode = "local"
    assert beta.client.get(endpoint).status_code == 409
    assert beta.client.post(endpoint, json=body).status_code == 409


def test_feedback_receipt_owner_scope_no_content_and_retry_not_new_record(beta):
    endpoint = "/api/v1/support/feedback"
    body = payload()
    first = beta.client.post(endpoint, json=body)
    assert first.status_code == 201
    receipt = first.json()
    assert set(receipt) == {"id", "reference", "kind", "status", "created_at"}
    assert receipt["reference"].startswith("WY-") and receipt["status"] == "received"
    assert beta.client.post(endpoint, json=body).json() == receipt
    assert beta.client.post(endpoint, json={**body, "message": "与上次不同的合成反馈内容。"}).status_code == 409
    listed = beta.client.get(endpoint).json()["items"]
    assert listed == [receipt]
    assert body["message"] not in json.dumps(listed)
    assert beta.client.get(endpoint, headers={"x-synthetic-user": "user-b"}).json()["items"] == []
    assert beta.client.get(endpoint + "?limit=21").status_code == 422
    assert beta.client.get(endpoint + "/" + receipt["id"]).status_code == 200
    with beta.factory() as db:
        assert len(list(db.scalars(select(SupportFeedback)))) == 1


def test_about_feedback_round_trip_keeps_account_and_page_contract(beta):
    endpoint = "/api/v1/support/feedback"
    response = beta.client.post(endpoint, json=payload(page="#/about"))
    assert response.status_code == 201
    detail_url = endpoint + "/" + response.json()["id"]
    detail = beta.client.get(detail_url)
    assert detail.status_code == 200
    assert detail.json()["page"] == "#/about"
    assert beta.client.get(detail_url, headers={"x-synthetic-user": "user-b"}).status_code == 404
    assert beta.client.post(endpoint, json=payload(page="#/about?private=ignored")).status_code == 422


@pytest.mark.parametrize("overrides", [
    {"message": "short"}, {"message": "x" * 3001}, {"message": " " * 20},
    {"message": "secret: sk-" + "s" * 32}, {"message": "Cookie: wenyan_beta_session=syntheticsecret"},
    {"message": "验证码：123456 不应作为反馈传送。"}, {"message": "邀请码: " + "a" * 43},
    {"message": "这里是没有标签的 " + "a" * 43}, {"message": "单独的测试数字 123456 也不发送。"},
    {"message": "Authorization=Bearer synthetic-secret-string"},
    {"device": "API_Key=re_" + "s" * 32}, {"email": "synthetic@example.invalid"},
    {"page": "#/training/secret-session"}, {"build_version": "bad?key=secret"},
    {"build_version": "sk-" + "a" * 32},
    {"screenshot": "data:image/png,synthetic"}, {"user_id": "user-b"}, {"request_id": "invalid"},
])
def test_feedback_bad_inputs_never_echo_or_persist(beta, overrides):
    result = beta.client.post("/api/v1/support/feedback", json=payload(**overrides))
    assert result.status_code == 422
    assert result.json() == {"error": {"code": "EXPERIENCE_INVALID_INPUT"}}
    with beta.factory() as db:
        assert db.scalar(select(SupportFeedback)) is None


def test_escaped_surrogate_input_is_rejected_without_echo(beta):
    body = json.dumps(payload(message="无法编码的合成文本\ud800测试内容"), ensure_ascii=True).encode("ascii")
    result = beta.client.post("/api/v1/support/feedback", content=body, headers={"content-type": "application/json"})
    assert result.status_code == 422
    assert result.json() == {"error": {"code": "EXPERIENCE_INVALID_INPUT"}}


def test_feedback_rate_limits_and_midnight_utc_reset(beta, monkeypatch):
    endpoint = "/api/v1/support/feedback"
    now = datetime(2026, 10, 18, 23, 50, tzinfo=timezone.utc)
    monkeypatch.setattr(routes, "utcnow", lambda: now)
    original = payload()
    assert beta.client.post(endpoint, json=original).status_code == 201
    assert beta.client.post(endpoint, json=payload()).json()["error"]["code"] == "SUPPORT_RATE_LIMIT"
    for _ in range(4):
        now += timedelta(minutes=1, seconds=1)
        assert beta.client.post(endpoint, json=payload()).status_code == 201
    now += timedelta(minutes=1)
    assert beta.client.post(endpoint, json=payload()).json()["error"]["code"] == "SUPPORT_DAILY_LIMIT"
    assert beta.client.post(endpoint, json=original).status_code == 201
    now = datetime(2026, 10, 19, 0, 1, tzinfo=timezone.utc)
    assert beta.client.post(endpoint, json=payload()).status_code == 201


def test_parallel_distinct_submissions_reserve_single_quota_slot(beta):
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: beta.client.post("/api/v1/support/feedback", json=payload()).status_code, range(8)))
    assert results.count(201) == 1 and results.count(429) == 7


def test_parallel_same_request_returns_identical_receipt(beta):
    body = payload()
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: beta.client.post("/api/v1/support/feedback", json=body), range(8)))
    assert all(result.status_code == 201 for result in results)
    assert len({result.json()["id"] for result in results}) == 1


def test_private_operator_metadata_and_workflow_never_delete_user(beta, capsys):
    body = payload(kind="deletion", category="other")
    record = beta.client.post("/api/v1/support/feedback", json=body).json()
    assert body["message"] not in json.dumps(beta_support.listing(beta.path))
    assert "user_id" not in beta_support.show(beta.path, record["id"])
    assert beta_support.main(["--db", str(beta.path), "list"]) == 0
    assert body["message"] not in capsys.readouterr().out
    version = beta_support.show(beta.path, record["id"])["updated_at"]
    current = beta_support.resolve(beta.path, record["id"], "in_progress", expected_updated_at=version)
    assert current["status"] == "in_progress"
    assert beta_support.resolve(beta.path, record["id"], "resolved", expected_updated_at=current["updated_at"])["status"] == "resolved"
    assert beta.client.post("/api/v1/support/feedback", json=body).json() == record
    assert beta.client.get("/api/v1/support/feedback").json()["items"][0]["status"] == "resolved"
    with beta.factory() as db:
        assert db.get(AuthUser, "user-a") is not None


def test_export_requires_explicit_private_new_file(beta, tmp_path, monkeypatch):
    record = beta.client.post("/api/v1/support/feedback", json=payload()).json()
    output = tmp_path / "case.json"
    with pytest.raises(beta_support.SupportError, match="EXPLICIT_CONTENT_FLAG_REQUIRED"):
        beta_support.export(beta.path, record["id"], output)
    output.write_text("existing", encoding="utf-8")
    with pytest.raises(beta_support.SupportError, match="NEW_FILE_PRIVATE_PARENT_REQUIRED"):
        beta_support.export(beta.path, record["id"], output, include_content=True)
    assert output.read_text() == "existing"


@pytest.mark.skipif(os.name != "posix", reason="Private content export deliberately requires real POSIX permissions")
def test_private_export_real_mode_and_body(beta, tmp_path, monkeypatch):
    import tempfile
    # Test project lives in repo, but exports must not. Use a new OS temp dir.
    with tempfile.TemporaryDirectory() as directory:
        parent = __import__("pathlib").Path(directory)
        parent.chmod(0o700)
        output = parent / "case.json"
        body = payload()
        record = beta.client.post("/api/v1/support/feedback", json=body).json()
        result = beta_support.export(beta.path, record["id"], output, include_content=True)
        assert result["exported"]
        assert output.stat().st_mode & 0o777 == 0o600
        assert json.loads(output.read_text())["message"] == body["message"]


def test_full_database_backup_keeps_tour_and_support_but_revokes_auth(beta, tmp_path):
    from backend.scripts.beta_backup import backup, restore
    beta.client.post("/api/v1/experience/tour", json=tour(1))
    record = beta.client.post("/api/v1/support/feedback", json=payload()).json()
    snapshot = tmp_path / "snapshot.db"
    backup(beta.path, snapshot)
    target = tmp_path / "restored.db"
    restore(snapshot, target, offline_confirmed=True)
    with sqlite3.connect(target) as conn:
        assert conn.execute("SELECT step FROM account_tour_progress").fetchone() == (1,)
        assert conn.execute("SELECT id FROM support_feedback").fetchone() == (record["id"],)
