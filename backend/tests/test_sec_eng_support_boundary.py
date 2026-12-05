"""SEC-ENG-20261101-A: synthetic integration checks for the released support boundary.

Run from an isolated copy of public source, with a fresh synthetic database.
No real accounts, sessions, invitations, email, or network are used.
"""
from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import backend.access as access
import backend.auth.routes as auth_routes
import backend.support_admin_access as support_access
import backend.support_admin_routes as support_routes
from backend.auth.models import AuthSession, AuthUser, utcnow
from backend.auth.service import COOKIE_NAME, token_hash
from backend.db.session import Base, get_db
from backend.main import app


@pytest.fixture
def support_boundary(monkeypatch):
    engine = create_engine('sqlite:///:memory:', connect_args={'check_same_thread': False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False)
    settings = SimpleNamespace(mode='invite', admin_enabled=False, allowed_origins=('http://testserver',),
                               production=False, cookie_secure=False, login_method='email_code')
    identities = {
        'owner': ('a' * 43, 'admin', "owner@demo.test"),
        'other_admin': ('b' * 43, 'admin', 'other-admin@example.invalid'),
        'learner': ('c' * 43, 'learner', 'learner@example.invalid'),
    }
    with factory() as db:
        for name, (token, role, email) in identities.items():
            db.add(AuthUser(id=name, username='synthetic-' + name, email=email, password_hash='unused', role=role))
            db.add(AuthSession(id=str(uuid4()), user_id=name, token_hash=token_hash(token),
                               csrf_token='csrf-' + name, expires_at=utcnow() + timedelta(hours=1)))
        db.commit()
    for module in (access, auth_routes, support_access, support_routes):
        monkeypatch.setattr(module, 'load_access_settings', lambda: settings)
    monkeypatch.setenv('WENYAN_SUPPORT_ADMIN_ENABLED', '1')
    monkeypatch.setenv("WENYAN_SUPPORT_OWNER_EMAIL", "owner@demo.test")

    def override():
        with factory() as db:
            yield db

    previous = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = override

    def client(name=None):
        headers = {'Origin': 'http://testserver'}
        if name:
            headers['X-CSRF-Token'] = 'csrf-' + name
        result = TestClient(app, headers=headers, follow_redirects=False)
        if name:
            result.cookies.set(COOKIE_NAME, identities[name][0])
        return result

    yield SimpleNamespace(settings=settings, client=client)
    if previous is None:
        app.dependency_overrides.pop(get_db, None)
    else:
        app.dependency_overrides[get_db] = previous
    engine.dispose()


@pytest.mark.parametrize('teaching_enabled', [False, True])
def test_support_is_narrow_and_independent_of_teaching_admin(support_boundary, teaching_enabled):
    support_boundary.settings.admin_enabled = teaching_enabled
    base = support_routes.PREFIX
    assert support_boundary.client().get(base).status_code == 401
    assert support_boundary.client('owner').get(base).status_code == 200
    assert support_boundary.client('other_admin').get(base).status_code == 403
    assert support_boundary.client('learner').get(base).status_code == 403
    assert support_boundary.client('owner').get('/api/v1/admin/lessons').status_code == (200 if teaching_enabled else 404)


def test_support_capability_and_disabled_or_invalid_switch(support_boundary, monkeypatch):
    owner = support_boundary.client('owner')
    other = support_boundary.client('other_admin')
    assert owner.get('/api/v1/auth/session').json()['support_admin_enabled'] is True
    assert other.get('/api/v1/auth/session').json()['support_admin_enabled'] is False
    monkeypatch.setenv('WENYAN_SUPPORT_ADMIN_ENABLED', '0')
    assert owner.get(support_routes.PREFIX).status_code == 404
    monkeypatch.setenv('WENYAN_SUPPORT_ADMIN_ENABLED', 'invalid')
    assert owner.get(support_routes.PREFIX).status_code == 503


@pytest.mark.parametrize(('method', 'suffix'), [
    ('get', ''), ('get', '/00000000-0000-0000-0000-000000000001'),
    ('post', '/00000000-0000-0000-0000-000000000001/status'),
    ('post', '/00000000-0000-0000-0000-000000000001/reply'),
])
def test_all_support_actions_reject_other_admin_even_if_teaching_enabled(support_boundary, method, suffix):
    support_boundary.settings.admin_enabled = True
    request = getattr(support_boundary.client('other_admin'), method)
    response = request(support_routes.PREFIX + suffix, **({'json': {}} if method == 'post' else {}))
    assert response.status_code == 403


def test_support_mutations_require_real_csrf_and_origin(support_boundary):
    owner = support_boundary.client('owner')
    path = support_routes.PREFIX + '/00000000-0000-0000-0000-000000000001/status'
    assert owner.post(path, json={}, headers={'X-CSRF-Token': ''}).status_code == 403
    assert owner.post(path, json={}, headers={'Origin': 'http://attacker.invalid'}).status_code == 403
