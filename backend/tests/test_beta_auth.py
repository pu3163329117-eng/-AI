"""Independent synthetic auth DB: never reads a running profile database or key."""
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.db.session import Base, get_db
from backend.db import models as _learner_models  # noqa: F401
from backend.auth.models import AuthAttempt, AuthInvite, AuthSession, AuthUser, ProfileOwner, utcnow
from backend.auth.routes import router
from backend.auth.service import COOKIE_NAME, create_invite, hash_password, normalize_username, token_hash, verify_password
from backend.auth.settings import load_access_settings

ORIGIN = "http://127.0.0.1:5173"
PASSWORD = "Synthetic-only-passphrase-1234"


@pytest.fixture
def auth_env(monkeypatch):
    monkeypatch.setenv("WENYAN_ACCESS_MODE", "invite")
    monkeypatch.setenv("WENYAN_AUTH_ORIGINS", ORIGIN)
    monkeypatch.setenv("WENYAN_AUTH_COOKIE_SECURE", "false")
    monkeypatch.setenv("WENYAN_ENV", "test")
    monkeypatch.setenv("WENYAN_AI_ENABLED", "0")
    monkeypatch.setenv("WENYAN_COLLABORATION_ENABLED", "0")
    monkeypatch.setenv("WENYAN_COLLABORATION_REAL_CALLS_ENABLED", "0")
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.delenv("WENYAN_ADMIN_ENABLED", raising=False)


@pytest.fixture
def auth_app(auth_env):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    factory = sessionmaker(engine, expire_on_commit=False)
    app = FastAPI()
    app.include_router(router)
    def dependency():
        with factory() as db:
            yield db
    app.dependency_overrides[get_db] = dependency
    with TestClient(app, base_url="http://127.0.0.1", headers={"X-Wenyan-Training-Contract":"guided-v1", "Origin": ORIGIN}) as client:
        yield client, factory
    engine.dispose()


def invitation(factory, role="learner"):
    with factory() as db:
        token, row = create_invite(db, role=role)
        return token, row.id


def redeem(client, code, username="learner.one"):
    return client.post("/api/v1/auth/redeem", json={"invite_code": code, "username": username, "password": PASSWORD})


def test_redeem_session_cookie_logout_and_replay(auth_app):
    client, factory = auth_app
    code, invite_id = invitation(factory)
    result = redeem(client, code)
    assert result.status_code == 200
    payload = result.json()
    assert payload["user"]["role"] == "learner"
    assert payload["profile_id"] is None and payload["admin_enabled"] is False
    token = client.cookies.get(COOKIE_NAME)
    assert len(token) == 43 and "httponly" in result.headers["set-cookie"].lower()
    assert "samesite=lax" in result.headers["set-cookie"].lower()
    assert client.get("/api/v1/auth/session").headers["cache-control"] == "no-store"
    with factory() as db:
        invite = db.get(AuthInvite, invite_id)
        session = db.scalar(select(AuthSession))
        assert invite.used_at and invite.used_by == payload["user"]["id"]
        assert session.token_hash == token_hash(token) and session.token_hash != token
        assert not db.scalars(select(ProfileOwner)).all()
    assert redeem(client, code, "second.user").status_code == 400
    assert client.post("/api/v1/auth/logout").status_code == 403
    assert client.post("/api/v1/auth/logout", headers={"X-CSRF-Token": payload["csrf_token"]}).status_code == 200
    client.cookies.set(COOKIE_NAME, token)
    assert client.get("/api/v1/auth/session").json()["authenticated"] is False


def test_login_normalization_generic_failure_rotation(auth_app):
    client, factory = auth_app
    code, _ = invitation(factory, "admin")
    result = redeem(client, code, "Admin.One")
    assert result.status_code == 200
    assert result.json()["user"]["username"] == "admin.one"
    old_token = client.cookies.get(COOKIE_NAME)
    body = {"username": "missing.user", "password": "incorrect-password"}
    missing = client.post("/api/v1/auth/login", json=body)
    body["username"] = "admin.one"
    wrong = client.post("/api/v1/auth/login", json=body)
    assert missing.status_code == wrong.status_code == 401
    assert missing.json() == wrong.json()
    correct = client.post("/api/v1/auth/login", json={"username": " ADMIN.ONE ", "password": PASSWORD})
    assert correct.status_code == 200 and correct.json()["user"]["role"] == "admin"
    with factory() as db:
        assert db.scalar(select(AuthSession).where(AuthSession.token_hash == token_hash(old_token))).revoked_at


@pytest.mark.parametrize("kind", ["expired", "revoked", "used"])
def test_invalid_invites_never_enroll(auth_app, kind):
    client, factory = auth_app
    code, invite_id = invitation(factory)
    with factory() as db:
        invite = db.get(AuthInvite, invite_id)
        setattr(invite, {"expired": "expires_at", "revoked": "revoked_at", "used": "used_at"}[kind], utcnow()-timedelta(days=1))
        db.commit()
    assert redeem(client, code).status_code == 400
    with factory() as db:
        assert not db.scalars(select(AuthUser)).all()


def test_duplicate_username_does_not_consume_invitation(auth_app):
    client, factory = auth_app
    first, _ = invitation(factory)
    second, second_id = invitation(factory)
    assert redeem(client, first).status_code == 200
    assert redeem(client, second).status_code == 400
    with factory() as db:
        assert db.get(AuthInvite, second_id).used_at is None
    assert redeem(client, second, "another.user").status_code == 200


@pytest.mark.parametrize("field", ["expires_at", "revoked_at", "disabled"])
def test_server_side_expiry_revocation_and_disabled(auth_app, field):
    client, factory = auth_app
    code, _ = invitation(factory)
    assert redeem(client, code).status_code == 200
    with factory() as db:
        target = db.scalar(select(AuthUser if field == "disabled" else AuthSession))
        setattr(target, field, True if field == "disabled" else utcnow()-timedelta(seconds=1))
        db.commit()
    assert client.get("/api/v1/auth/session").json()["authenticated"] is False


@pytest.mark.parametrize("origin", [None, "null", "http://127.0.0.1:5173.evil.test", "http://evil.test", ORIGIN+"/"])
def test_exact_origin_guard_before_hash(auth_app, monkeypatch, origin):
    client, _ = auth_app
    monkeypatch.setattr("backend.auth.routes.verify_password", lambda *_: pytest.fail("must reject before hashing"))
    headers = {} if origin is None else {"Origin": origin}
    client.headers.pop("Origin", None)
    result = client.post("/api/v1/auth/login", headers=headers, json={"username": "someone", "password": PASSWORD})
    assert result.status_code == 403


def test_persistent_username_limiter_ignores_forwarded_for(auth_app, monkeypatch):
    client, factory = auth_app
    monkeypatch.setattr("backend.auth.routes.verify_password", lambda *_: False)
    for i in range(10):
        assert client.post("/api/v1/auth/login", headers={"X-Forwarded-For": f"192.0.2.{i}"}, json={"username": "same.user", "password": PASSWORD}).status_code == 401
    assert client.post("/api/v1/auth/login", json={"username": "same.user", "password": PASSWORD}).status_code == 429
    with factory() as db:
        assert max(db.scalars(select(AuthAttempt.attempts)).all()) == 11


def test_strong_scrypt_hash_and_validation():
    encoded = hash_password(PASSWORD)
    assert encoded.startswith("scrypt$131072$8$1$")
    assert verify_password(PASSWORD, encoded)
    assert not verify_password("incorrect-password", encoded)
    assert PASSWORD not in encoded
    for value in ["short", "x"*129]:
        with pytest.raises(ValueError):
            hash_password(value)
    for value in ["中文名字", "Kelvin", "../name", "_leading", "ab"]:
        with pytest.raises(ValueError):
            normalize_username(value)


@pytest.mark.parametrize("changes", [
    {"WENYAN_ACCESS_MODE": "anything"},
    {"WENYAN_ENV": "prod"},
    {"WENYAN_ENV": "production"},
    {"WENYAN_AUTH_ORIGINS": ""},
    {"WENYAN_AUTH_ORIGINS": "https://*.example.com"},
    {"WENYAN_AUTH_ORIGINS": "https://example.com/path"},
    {"WENYAN_AUTH_ORIGINS": "https://user:pass@example.com"},
    {"WENYAN_AUTH_ORIGINS": "https://example.com", "WENYAN_AUTH_COOKIE_SECURE": "false"},
])
def test_configuration_fails_closed(auth_env, monkeypatch, changes):
    for key, value in changes.items():
        monkeypatch.setenv(key, value)
    with pytest.raises(ValueError):
        load_access_settings()


def test_production_secure_config(auth_env, monkeypatch):
    monkeypatch.setenv("WENYAN_ENV", "production")
    monkeypatch.setenv("WENYAN_AUTH_ORIGINS", "https://beta.example.com")
    monkeypatch.setenv("WENYAN_AUTH_COOKIE_SECURE", "true")
    config = load_access_settings()
    assert config.production and config.cookie_secure and not config.admin_enabled


def test_local_mode_remains_explicitly_unauthenticated(auth_app, monkeypatch):
    client, _ = auth_app
    monkeypatch.setenv("WENYAN_ACCESS_MODE", "local")
    result = client.get("/api/v1/auth/session").json()
    assert result["mode"] == "local" and not result["authenticated"] and result["admin_enabled"]
    assert client.post("/api/v1/auth/login", json={"username": "user", "password": PASSWORD}).status_code == 404


def test_single_invitation_concurrent_redemption_is_atomic(auth_env, tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'synthetic-race.sqlite'}", connect_args={"check_same_thread": False, "timeout": 20})
    Base.metadata.create_all(engine)
    factory = sessionmaker(engine, expire_on_commit=False)
    app = FastAPI()
    app.include_router(router)
    def dependency():
        with factory() as db:
            yield db
    app.dependency_overrides[get_db] = dependency
    # The cryptography has its own real-parameter test; isolate the transaction
    # race here without holding two 128 MiB password derivations simultaneously.
    encoded = hash_password(PASSWORD)
    monkeypatch.setattr("backend.auth.routes.hash_password", lambda _: encoded)
    token, _ = invitation(factory)
    def attempt(name):
        with TestClient(app, base_url="http://127.0.0.1", headers={"X-Wenyan-Training-Contract":"guided-v1", "Origin": ORIGIN}) as client:
            return redeem(client, token, name).status_code
    with ThreadPoolExecutor(max_workers=2) as executor:
        outcomes = list(executor.map(attempt, ["concurrent.one", "concurrent.two"]))
    assert sorted(outcomes) == [200, 400]
    with factory() as db:
        assert len(db.scalars(select(AuthUser)).all()) == 1
        assert len(db.scalars(select(AuthSession)).all()) == 1
    engine.dispose()


@pytest.mark.parametrize("setting", ["WENYAN_AI_ENABLED", "WENYAN_COLLABORATION_ENABLED", "WENYAN_COLLABORATION_REAL_CALLS_ENABLED"])
def test_beta_prohibits_paid_or_tool_features(auth_env, monkeypatch, setting):
    monkeypatch.setenv(setting, "1")
    with pytest.raises(ValueError, match="disabled"):
        load_access_settings()


def test_production_requires_invite_even_with_secure_origin(auth_env, monkeypatch):
    monkeypatch.setenv("WENYAN_ENV", "production")
    monkeypatch.setenv("WENYAN_ACCESS_MODE", "local")
    with pytest.raises(ValueError, match="Production requires"):
        load_access_settings()


def test_cli_invite_requires_private_new_output_file(auth_env, tmp_path, monkeypatch, capsys):
    from backend.scripts import beta_accounts
    engine = create_engine(f"sqlite:///{tmp_path / 'synthetic-cli.sqlite'}")
    Base.metadata.create_all(engine)
    factory = sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(beta_accounts, "engine", engine)
    monkeypatch.setattr(beta_accounts, "SessionLocal", factory)
    # Model a separate project root so the test is portable even when pytest's
    # temporary directory itself happens to live beneath the real repository.
    monkeypatch.setattr(beta_accounts, "__file__", str(tmp_path / "synthetic-project" / "backend" / "scripts" / "beta_accounts.py"))
    # tmp_path is the isolated test temp directory, outside the repository.
    secret = tmp_path / "synthetic-invite.secret"
    assert beta_accounts.main(["invite", "--role", "admin", "--output", str(secret)]) == 0
    token = secret.read_text(encoding="utf-8").strip()
    assert len(token) == 43 and token not in capsys.readouterr().out
    with factory() as db:
        invite = db.scalar(select(AuthInvite))
        assert invite.role == "admin" and invite.token_hash == token_hash(token)
        invite_id = invite.id
    with pytest.raises(FileExistsError):
        beta_accounts.main(["invite", "--role", "learner", "--output", str(secret)])
    assert beta_accounts.main(["revoke-invite", "--id", invite_id]) == 0
    with factory() as db:
        assert db.get(AuthInvite, invite_id).revoked_at
    engine.dispose()


def test_vercel_cannot_silently_start_in_local_mode(auth_env, monkeypatch):
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setenv("WENYAN_ACCESS_MODE", "local")
    with pytest.raises(ValueError, match="Production requires"):
        load_access_settings()
