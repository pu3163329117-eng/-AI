"""Lost-response and SQLite contention recovery; synthetic account data only."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import sqlite3

import pytest
from sqlalchemy import func, select, text

import backend.experience_routes as routes
from backend.db.experience_models import SupportFeedback
from backend.tests.test_experience_support import beta, payload  # noqa: F401


ENDPOINT = "/api/v1/support/feedback"


def record_count(beta):
    with beta.factory() as db:
        return db.scalar(select(func.count()).select_from(SupportFeedback))


def test_waiting_writer_uses_admission_time_for_utc_daily_reset(beta, monkeypatch):
    now = datetime(2026, 10, 18, 23, 50, tzinfo=timezone.utc)
    monkeypatch.setattr(routes, "utcnow", lambda: now)
    for _ in range(5):
        assert beta.client.post(ENDPOINT, json=payload()).status_code == 201
        now += timedelta(minutes=1, seconds=1)
    now = datetime(2026, 10, 18, 23, 59, 59, tzinfo=timezone.utc)
    original_writer = routes.writer

    def admit_after_midnight(db):
        nonlocal now
        original_writer(db)
        # Deterministic stand-in for waiting on another SQLite writer, without
        # slowing the suite or touching a running database.
        now = datetime(2026, 10, 19, 0, 0, 1, tzinfo=timezone.utc)

    monkeypatch.setattr(routes, "writer", admit_after_midnight)
    result = beta.client.post(ENDPOINT, json=payload())
    assert result.status_code == 201
    assert result.json()["created_at"] == "2026-10-19T00:00:01Z"
    assert record_count(beta) == 6


def test_response_failure_after_commit_replays_original_receipt(beta, monkeypatch):
    body = payload()
    original_receipt = routes.receipt

    def lost_response(record):
        original_receipt(record)
        raise ConnectionError("synthetic lost response after committed write")

    with monkeypatch.context() as patch:
        patch.setattr(routes, "receipt", lost_response)
        with pytest.raises(ConnectionError, match="synthetic lost response"):
            beta.client.post(ENDPOINT, json=body)
    assert record_count(beta) == 1
    response = beta.client.post(ENDPOINT, json=body)
    assert response.status_code == 201
    assert beta.client.get(ENDPOINT).json()["items"] == [response.json()]
    assert record_count(beta) == 1


def test_waiting_writer_uses_admission_time_for_minute_window(beta, monkeypatch):
    now = datetime(2026, 10, 18, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(routes, "utcnow", lambda: now)
    assert beta.client.post(ENDPOINT, json=payload()).status_code == 201
    now += timedelta(seconds=59)
    original_writer = routes.writer

    def admit_after_rate_window(db):
        nonlocal now
        original_writer(db)
        now += timedelta(seconds=2)

    monkeypatch.setattr(routes, "writer", admit_after_rate_window)
    response = beta.client.post(ENDPOINT, json=payload())
    assert response.status_code == 201
    assert response.json()["created_at"] == "2026-10-18T12:01:01Z"
    assert record_count(beta) == 2


def test_real_sqlite_busy_is_retryable_and_does_not_create_receipt(beta, monkeypatch):
    original_writer = routes.writer

    def short_busy_timeout(db):
        db.execute(text("PRAGMA busy_timeout=1"))
        original_writer(db)

    monkeypatch.setattr(routes, "writer", short_busy_timeout)
    body = payload()
    with sqlite3.connect(beta.path) as lock:
        lock.execute("BEGIN IMMEDIATE")
        response = beta.client.post(ENDPOINT, json=body)
        assert response.status_code == 503
        assert response.json() == {"error": {"code": "BETA_BUSY"}}
        assert response.headers["retry-after"] == "2"
        assert response.headers["cache-control"] == "no-store"
        lock.rollback()
    assert record_count(beta) == 0
    assert beta.client.post(ENDPOINT, json=body).status_code == 201
    assert record_count(beta) == 1


def test_parallel_conflicting_replays_never_overwrite_committed_content(beta):
    original = payload()
    modified = {**original, "message": "另一份合成反馈内容，不能覆盖已提交的问题。"}
    with ThreadPoolExecutor(max_workers=8) as pool:
        responses = list(pool.map(lambda body: beta.client.post(ENDPOINT, json=body), [original, modified] * 4))
    assert [response.status_code for response in responses].count(201) == 4
    assert [response.status_code for response in responses].count(409) == 4
    for response in responses:
        if response.status_code == 409:
            assert response.json() == {"error": {"code": "SUPPORT_IDEMPOTENCY_CONFLICT"}}
    accepted_ids = {response.json()["id"] for response in responses if response.status_code == 201}
    assert len(accepted_ids) == 1 and record_count(beta) == 1
    detail = beta.client.get(ENDPOINT + "/" + accepted_ids.pop()).json()
    assert detail["message"] in (original["message"], modified["message"])


def test_same_request_id_is_independent_between_accounts(beta):
    body = payload()
    first = beta.client.post(ENDPOINT, json=body).json()
    second = beta.client.post(ENDPOINT, json=body, headers={"x-synthetic-user": "user-b"}).json()
    assert first["id"] != second["id"]
    assert beta.client.get(ENDPOINT).json()["items"] == [first]
    assert beta.client.get(ENDPOINT, headers={"x-synthetic-user": "user-b"}).json()["items"] == [second]
    assert beta.client.get(ENDPOINT + "/" + first["id"], headers={"x-synthetic-user": "user-b"}).status_code == 404
    assert record_count(beta) == 2


def test_rate_limited_request_can_retry_after_window_without_new_request_id(beta, monkeypatch):
    now = datetime(2026, 10, 18, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(routes, "utcnow", lambda: now)
    assert beta.client.post(ENDPOINT, json=payload()).status_code == 201
    blocked = payload()
    response = beta.client.post(ENDPOINT, json=blocked)
    assert response.status_code == 429
    assert response.json() == {"error": {"code": "SUPPORT_RATE_LIMIT"}}
    assert response.headers["retry-after"] == "60"
    now += timedelta(seconds=61)
    accepted = beta.client.post(ENDPOINT, json=blocked)
    assert accepted.status_code == 201
    assert beta.client.post(ENDPOINT, json=blocked).json() == accepted.json()
    assert record_count(beta) == 2


def test_replay_requires_fresh_auth_and_csrf_and_remains_owner_scoped(beta):
    body = payload()
    accepted = beta.client.post(ENDPOINT, json=body).json()
    assert beta.client.post(ENDPOINT, json=body, headers={"x-synthetic-user": "anonymous"}).status_code == 401
    assert beta.client.post(ENDPOINT, json=body, headers={"x-csrf-token": ""}).status_code == 403
    response = beta.client.post(ENDPOINT, json=body)
    assert response.status_code == 201 and response.json() == accepted
    assert record_count(beta) == 1
