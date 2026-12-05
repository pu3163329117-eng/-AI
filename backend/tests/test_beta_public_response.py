"""Student projections never rewrite frozen grading records."""
from types import SimpleNamespace
import asyncio

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

import backend.access as access
from backend.domain.public_training import learner_training_response
from backend.main import app, api_error
from backend.scripts.beta_backup import BackupError


def test_projection_is_allowlisted_and_does_not_mutate_nested_server_state():
    private = {'session_id': 'synthetic', 'session': {
        'stage': 'CORE', 'state': 'AWAITING_INITIAL_ATTEMPT',
        'choices': ['one', 'two'], 'lesson': {'id': 'lesson'},
        'correct_answer': 'two', 'hint_ladder': ['private hint'],
        'transfer_content': {'answer': 'later'}, 'lesson_summary': 'later',
        'validated_feedback': 'later', 'evidence': 'private match rule',
        'future_private_field': 'must not leak',
    }}
    public = learner_training_response(private)
    assert public['session_id'] == 'synthetic'
    assert set(public['session']) == {'stage', 'state', 'choices', 'lesson', 'evidence'}
    assert public['session']['evidence'] == ''
    public['session']['choices'].append('changed')
    public['session']['lesson']['id'] = 'changed'
    assert private['session']['choices'] == ['one', 'two']
    assert private['session']['lesson']['id'] == 'lesson'
    assert private['session']['correct_answer'] == 'two'


@pytest.mark.parametrize('payload', [{}, {'session': None}, {'session': []}])
def test_non_training_envelope_is_unchanged(payload):
    assert learner_training_response(payload) == payload


def test_only_invite_mode_projects_legacy_receipts(monkeypatch):
    payload = {'session': {'correct_answer': 'private'}}
    monkeypatch.setattr(access, 'load_access_settings', lambda: SimpleNamespace(mode='local'))
    assert access.student_response(payload) is payload
    monkeypatch.setattr(access, 'load_access_settings', lambda: SimpleNamespace(mode='invite'))
    assert access.student_response(payload) == {'session': {'evidence': ''}}


def test_local_admin_switch_is_enforced_before_database(monkeypatch):
    monkeypatch.setattr(access, 'load_access_settings', lambda: SimpleNamespace(mode='local', admin_enabled=False, production=False))
    response = TestClient(app, headers={"X-Wenyan-Training-Contract": "guided-v1"}).get('/api/v1/admin/lessons')
    assert response.status_code == 404
    assert response.json()['error']['code'] == 'ADMIN_DISABLED'


def test_http_error_retains_rate_limit_retry_header():
    response = asyncio.run(api_error(None, HTTPException(429, detail={'code': 'RATE_LIMITED'}, headers={'Retry-After': '900'})))
    assert response.status_code == 429
    assert response.headers['Retry-After'] == '900'


def test_synchronous_auth_database_work_never_runs_on_event_loop(monkeypatch):
    import threading
    from starlette.requests import Request
    monkeypatch.setattr(access, 'load_access_settings', lambda: SimpleNamespace(mode='invite'))
    def identity(*_):
        assert threading.current_thread() is not threading.main_thread()
        return SimpleNamespace(id='synthetic', role='learner'), SimpleNamespace()
    monkeypatch.setattr(access, 'current_session', identity)
    request = Request({'type': 'http', 'method': 'GET', 'path': '/api/v1/lessons', 'headers': [], 'query_string': b''})
    asyncio.run(access.authorize_request(request, None))


def test_production_startup_rejects_missing_or_ephemeral_storage(monkeypatch):
    settings = SimpleNamespace(production=True)
    monkeypatch.delenv('VERCEL', raising=False)
    monkeypatch.delenv('WENYAN_DATABASE_URL', raising=False)
    with pytest.raises(BackupError):
        access.require_production_storage(settings)
    monkeypatch.setenv('WENYAN_DATABASE_URL', 'sqlite:///:memory:')
    with pytest.raises(BackupError):
        access.require_production_storage(settings)
    monkeypatch.setenv('VERCEL', '1')
    with pytest.raises(ValueError, match='BETA_REQUIRES_PERSISTENT_SERVER_STORAGE'):
        access.require_production_storage(settings)


def test_production_storage_check_does_not_open_or_seed_database(monkeypatch):
    from pathlib import Path
    from uuid import uuid4
    target = Path(__file__).resolve().parents[2] / 'data' / ('not-created-' + uuid4().hex + '.db')
    monkeypatch.delenv('VERCEL', raising=False)
    monkeypatch.setenv('WENYAN_DATABASE_URL', 'sqlite:///' + target.as_posix())
    access.require_production_storage(SimpleNamespace(production=True))
    assert not target.exists()
