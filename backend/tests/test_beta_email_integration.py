"""Full application/email/Cookie boundaries against an isolated file SQLite DB."""
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, update
from sqlalchemy.orm import sessionmaker

from backend.auth import email_service
from backend.auth.models import AuthAttempt, AuthUser, ProfileOwner, utcnow
from backend.auth.service import COOKIE_NAME, create_invite
from backend.db.assessment import seed_assessment_bank
from backend.db.models import LearnerProfile, Lesson, TrainingSession
from backend.db.seed import seed_lessons
from backend.db.session import Base, get_db
from backend.main import app

ORIGIN = "http://127.0.0.1:8017"


@pytest.fixture
def email_users(monkeypatch, tmp_path):
    for key, value in {"WENYAN_ENV": "test", "WENYAN_ACCESS_MODE": "invite", "WENYAN_AUTH_LOGIN_METHOD": "email_code",
            "WENYAN_AUTH_EMAIL_PROVIDER": "mock", "WENYAN_AUTH_OTP_SECRET": "synthetic-integration-secret-not-a-real-secret-32-plus",
            "WENYAN_AUTH_ORIGINS": ORIGIN, "WENYAN_AUTH_COOKIE_SECURE": "0", "WENYAN_ADMIN_ENABLED": "0",
            "WENYAN_AI_ENABLED": "0", "WENYAN_COLLABORATION_ENABLED": "0", "WENYAN_COLLABORATION_REAL_CALLS_ENABLED": "0"}.items():
        monkeypatch.setenv(key, value)
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.delenv("WENYAN_AUTH_EMAIL_DAILY_LIMIT", raising=False)
    engine = create_engine(f"sqlite:///{tmp_path / 'isolated-email-full-app.db'}", connect_args={"check_same_thread": False, "timeout": 15})
    Base.metadata.create_all(engine)
    factory = sessionmaker(engine, expire_on_commit=False)
    with factory() as db:
        seed_lessons(db)
        seed_assessment_bank(db)
        db.add(LearnerProfile(id="unclaimed-email-legacy", display_name="Unclaimed synthetic legacy", school_stage="SENIOR"))
        db.commit()
    previous = app.dependency_overrides.get(get_db)
    def dependency():
        with factory() as db:
            yield db
    app.dependency_overrides[get_db] = dependency
    sent = []
    monkeypatch.setattr(email_service, "send_code", lambda config, request, email, code, challenge_id: sent.append((email, code, challenge_id)))
    accounts = []
    try:
        for suffix in ("a", "b"):
            address = f"synthetic-{suffix}@example.com"
            with factory() as db:
                invitation, _ = create_invite(db, role="learner", email=address)
            client = TestClient(app, base_url=ORIGIN, headers={"X-Wenyan-Training-Contract":"guided-v1", "Origin": ORIGIN})
            accounts.append((client, address, None, None))
            requested = client.post("/api/v1/auth/email/request", json={"email": address, "purpose": "register", "invite_code": invitation})
            assert requested.status_code == 200, requested.text
            assert sent[-1][0] == address
            verified = client.post("/api/v1/auth/email/verify", json={"email": address, "challenge_id": requested.json()["challenge_id"], "code": sent[-1][1], "invite_code": invitation})
            assert verified.status_code == 200, verified.text
            auth = verified.json()
            assert auth["authenticated"] and auth["login_method"] == "email_code" and auth["user"]["email"] == address
            assert auth["profile_id"] is None
            assert "httponly" in verified.headers["set-cookie"].lower()
            client.headers["X-CSRF-Token"] = auth["csrf_token"]
            created = client.post("/api/v1/profiles", json={"display_name": f"Synthetic {suffix}", "school_stage": "SENIOR"})
            assert created.status_code == 201, created.text
            profile_id = created.json()["profile"]["id"]
            assert client.get("/api/v1/auth/session").json()["profile_id"] == profile_id
            accounts[-1] = (client, address, auth["user"]["id"], profile_id)
        yield factory, accounts, sent
    finally:
        for client, *_ in accounts:
            client.close()
        if previous is None:
            app.dependency_overrides.pop(get_db, None)
        else:
            app.dependency_overrides[get_db] = previous
        engine.dispose()


def test_email_users_full_app_training_receipt_and_ownership(email_users):
    factory, ((a, _, a_id, a_profile), (b, _, _, b_profile)), _ = email_users
    with factory() as db:
        lesson_id = db.scalar(select(Lesson.id).where(Lesson.school_stage == "SENIOR", Lesson.status == "PUBLISHED"))
    created = b.post("/api/v1/training/sessions", json={"profile_id": b_profile, "lesson_id": lesson_id})
    assert created.status_code == 201, created.text
    session_id, snapshot = created.json()["session_id"], created.json()["session"]
    assert not {"correct_answer", "hint_ladder", "transfer_content"} & snapshot.keys()
    command = {"type": "DEFER_VARIABLE", "expected_state_version": snapshot["state_version"], "payload": {}}
    commanded = b.post(f"/api/v1/training/sessions/{session_id}/commands", json=command, headers={"Idempotency-Key": "synthetic-email-full-app-command"})
    assert commanded.status_code == 200, commanded.text
    replayed = b.post(f"/api/v1/training/sessions/{session_id}/commands", json=command, headers={"Idempotency-Key": "synthetic-email-full-app-command"})
    assert replayed.status_code == 200 and replayed.json()["state_version"] == commanded.json()["state_version"]
    for path in (f"/api/v1/profiles/{b_profile}", f"/api/v1/training/sessions/{session_id}",
                 f"/api/v1/training/sessions/{session_id}/reasoning", "/api/v1/profiles/unclaimed-email-legacy"):
        assert a.get(path).status_code == 404
    denied = a.post(f"/api/v1/training/sessions/{session_id}/commands", json=command,
                    headers={"Idempotency-Key": "synthetic-email-full-app-command", "X-User-Id": a_id, "X-Role": "admin"})
    assert denied.status_code == 404
    assert a.post("/api/v1/training/sessions", json={"profile_id": b_profile}).status_code == 404
    assert a.get("/api/v1/admin/lessons").status_code == 404
    assert a.get(f"/api/v1/profiles/{a_profile}").status_code == 200
    with factory() as db:
        assert db.get(TrainingSession, session_id).state_version == commanded.json()["state_version"]
        assert db.get(ProfileOwner, "unclaimed-email-legacy") is None


def test_email_logout_old_cookie_denied_and_login_restores_same_profile(email_users):
    factory, ((a, address, user_id, profile_id), _), sent = email_users
    old_cookie = a.cookies.get(COOKIE_NAME)
    assert old_cookie
    assert a.post("/api/v1/auth/logout").status_code == 200
    attacker = TestClient(app, base_url=ORIGIN, headers={"X-Wenyan-Training-Contract":"guided-v1", "Origin": ORIGIN})
    try:
        attacker.cookies.set(COOKIE_NAME, old_cookie)
        assert attacker.get(f"/api/v1/profiles/{profile_id}").status_code == 401
        assert not attacker.get("/api/v1/auth/session").json()["authenticated"]
    finally:
        attacker.close()
    with factory() as db:
        db.execute(update(AuthAttempt).where(AuthAttempt.key.startswith("cooldown:")).values(expires_at=utcnow()-timedelta(seconds=1)))
        db.commit()
    requested = a.post("/api/v1/auth/email/request", json={"email": address, "purpose": "login"})
    assert requested.status_code == 200
    signed_in = a.post("/api/v1/auth/email/verify", json={"email": address, "challenge_id": requested.json()["challenge_id"], "code": sent[-1][1]})
    assert signed_in.status_code == 200, signed_in.text
    assert signed_in.json()["user"]["id"] == user_id and signed_in.json()["profile_id"] == profile_id
    assert a.cookies.get(COOKIE_NAME) != old_cookie
    assert a.get(f"/api/v1/profiles/{profile_id}").status_code == 200
    with factory() as db:
        assert len(db.scalars(select(AuthUser)).all()) == 2
        assert len(db.scalars(select(ProfileOwner)).all()) == 2


def test_full_app_email_validation_never_echoes_otp_or_invitation(email_users):
    _, ((a, address, _, _), _), _ = email_users
    sensitive_code = "SYNTHETIC-OTP-MUST-NOT-BE-ECHOED"
    sensitive_invite = "SYNTHETIC-INVITATION-MUST-NOT-BE-ECHOED"
    invalid = a.post("/api/v1/auth/email/verify", json={"email": address, "challenge_id": "bad-challenge", "code": sensitive_code, "invite_code": sensitive_invite})
    assert invalid.status_code == 422
    assert invalid.json() == {"error": {"code": "AUTH_INVALID_INPUT"}}
    assert sensitive_code not in invalid.text and sensitive_invite not in invalid.text
    invalid = a.post("/api/v1/auth/email/request", json={"email": address, "purpose": "not-a-purpose", "invite_code": sensitive_invite})
    assert invalid.status_code == 422 and sensitive_invite not in invalid.text
    # Origin and CSRF are distinct: public proof endpoints require the former;
    # learned data still requires an authenticated Cookie and mutation CSRF.
    a.headers["Origin"] = "https://untrusted.example"
    assert a.post("/api/v1/auth/email/request", json={"email": address, "purpose": "login"}).status_code == 403


@pytest.mark.parametrize("attack", ["missing_origin", "foreign_origin", "missing_csrf", "wrong_csrf", "other_user_csrf"])
def test_email_cookie_mutations_require_own_csrf_and_exact_origin(email_users, attack):
    factory, ((a, _, _, a_profile), (b, _, _, _)), _ = email_users
    with factory() as db:
        lesson_id = db.scalar(select(Lesson.id).where(Lesson.school_stage == "SENIOR", Lesson.status == "PUBLISHED"))
    headers = dict(a.headers)
    try:
        if attack == "missing_origin":
            a.headers.pop("Origin")
        elif attack == "foreign_origin":
            a.headers["Origin"] = "https://attacker.example"
        elif attack == "missing_csrf":
            a.headers.pop("X-CSRF-Token")
        elif attack == "wrong_csrf":
            a.headers["X-CSRF-Token"] = "synthetic-incorrect-csrf"
        else:
            a.headers["X-CSRF-Token"] = b.headers["X-CSRF-Token"]
        denied = a.post("/api/v1/training/sessions", json={"profile_id": a_profile, "lesson_id": lesson_id})
        assert denied.status_code == 403
        assert denied.headers["Cache-Control"] == "no-store"
        with factory() as db:
            assert not db.scalars(select(TrainingSession)).all()
    finally:
        a.headers.clear()
        a.headers.update(headers)
    allowed = a.post("/api/v1/training/sessions", json={"profile_id": a_profile, "lesson_id": lesson_id})
    assert allowed.status_code == 201, allowed.text


def test_email_cookie_ignores_spoofed_admin_identity_headers(email_users, monkeypatch):
    _, ((a, _, _, a_profile), (_, _, _, b_profile)), _ = email_users
    spoof = {"X-Role": "admin", "X-User-Id": "synthetic-admin", "X-Profile-Id": b_profile,
             "X-Forwarded-For": "127.0.0.1", "Authorization": "Bearer synthetic-not-a-session"}
    assert a.get(f"/api/v1/profiles/{b_profile}", headers=spoof).status_code == 404
    assert a.get("/api/v1/admin/lessons", headers=spoof).status_code == 404
    # Even a separately enabled management surface still checks the real Cookie role.
    monkeypatch.setenv("WENYAN_ADMIN_ENABLED", "1")
    assert a.get("/api/v1/admin/lessons", headers=spoof).status_code == 403
    assert a.get(f"/api/v1/profiles/{a_profile}", headers=spoof).status_code == 200
