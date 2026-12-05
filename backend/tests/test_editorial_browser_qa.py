"""No workers are launched: verify the opt-in isolation contract."""
import pytest

from backend.scripts.editorial_browser_qa import editorial_environment, main, WORKER
from backend.scripts.mobile_browser_qa import safe_environment


def test_editorial_environment_inherits_only_sanitized_values(tmp_path):
    base = safe_environment({
        'PATH': 'runtime', 'RESEND_API_KEY': 'synthetic-not-a-key',
        'DEEPSEEK_API_KEY': 'synthetic-not-a-key', 'PYTHONPATH': 'unsafe',
        'WENYAN_DATABASE_URL': 'sqlite:///existing.db',
        'HTTP_PROXY': 'unsafe', 'VITE_API_ROOT': 'https://invalid.example',
    }, tmp_path)
    environment = editorial_environment(base)
    assert environment['WENYAN_ACCESS_MODE'] == 'local'
    assert environment['WENYAN_ADMIN_ENABLED'] == '1'
    assert environment['WENYAN_ENV'] == 'test'
    assert environment['WENYAN_DATABASE_URL'] == 'sqlite:///' + (tmp_path / 'qa.db').as_posix()
    assert environment['VITE_API_ROOT'] == ''
    assert environment['WENYAN_AUTH_ORIGINS'] == 'http://127.0.0.1:5174'
    assert environment['WENYAN_AI_ENABLED'] == '0'
    assert environment['WENYAN_AUTH_EMAIL_PROVIDER'] == 'mock'
    for key in ('RESEND_API_KEY', 'DEEPSEEK_API_KEY', 'PYTHONPATH', 'HTTP_PROXY'):
        assert key not in environment
    assert base['WENYAN_ADMIN_ENABLED'] == '0'


def test_missing_explicit_opt_in_never_reaches_runtime(monkeypatch):
    monkeypatch.setattr('backend.scripts.editorial_browser_qa.require_free_loopback_ports',
                        lambda: pytest.fail('must not inspect or start services'))
    with pytest.raises(SystemExit) as error:
        main([])
    assert error.value.code == 2


def test_worker_requires_fresh_local_workspace_and_loopback():
    assert "not Path('backend/.env').exists()" in WORKER
    assert "not Path('qa.db').exists()" in WORKER
    assert "settings.mode == 'local' and not settings.production and settings.admin_enabled" in WORKER
    assert "host='127.0.0.1', port=8001" in WORKER
    assert 'proxy_headers=False' in WORKER
