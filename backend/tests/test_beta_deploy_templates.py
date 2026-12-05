"""Portable template checks; these do not substitute for nginx -t on Ubuntu."""
from pathlib import Path
import shutil
import subprocess

import pytest


ROOT = Path(__file__).resolve().parents[2]
DEPLOY = ROOT / "deploy" / "beta"


def read(name):
    return (DEPLOY / name).read_text(encoding="utf-8")


def test_nginx_same_origin_loopback_proxy_preserves_client_and_origin():
    api = read("nginx-beta-api.conf")
    assert "proxy_pass http://127.0.0.1:8000;" in api
    assert "proxy_set_header Host $http_host;" in api
    assert "proxy_set_header Origin $http_origin;" in api
    assert "proxy_set_header X-Forwarded-For $remote_addr;" in api
    assert "proxy_set_header X-Forwarded-Proto $scheme;" in api
    assert "$proxy_add_x_forwarded_for" not in api
    assert "proxy_cache off;" in api and 'Cache-Control "no-store"' in api
    assert "proxy_read_timeout 30s;" in api


def test_nginx_serves_dist_only_and_blocks_private_files():
    conf = read("nginx-beta.conf")
    assert "root /var/www/wenyan;" in conf
    assert "root /opt/wenyan/app" not in conf
    assert "client_max_body_size 256k;" in conf
    assert "autoindex off;" in conf and "disable_symlinks on;" in conf
    assert "location ~ /\\." in conf
    assert "db|sqlite|sqlite3|env|pem|key|bak|log|map" in conf
    assert "ssl_reject_handshake on;" in conf
    assert "limit_req_status 429;" in conf
    assert "rate=20r/s" in conf and "burst=200" in conf
    assert "wenyan_private" in conf and "$request_uri $status" not in conf
    assert "$uri $status" in conf


def test_services_are_unprivileged_private_and_single_worker():
    for name in ("wenyan-beta.service", "wenyan-beta-backup.service"):
        service = read(name)
        assert "User=wenyan" in service and "Group=wenyan" in service
        assert "WorkingDirectory=/opt/wenyan/app" in service
        assert "EnvironmentFile=/etc/wenyan/beta.env" in service
        assert "UMask=0077" in service
        assert "ProtectSystem=strict" in service and "NoNewPrivileges=true" in service
        assert "PrivateTmp=true" in service and "ProtectHome=true" in service
        assert "CapabilityBoundingSet=" in service
    launcher = read("start-beta.sh")
    assert "--host 127.0.0.1" in launcher and "--workers 1" in launcher
    assert "--forwarded-allow-ips=127.0.0.1" in launcher
    assert "--no-access-log" in launcher and "--reload" not in launcher
    assert launcher.index("backend.scripts.beta_preflight") < launcher.index("exec /opt/wenyan/venv/bin/python -m uvicorn")
    assert "FIXED_PERSISTENT_DATABASE_REQUIRED" in launcher
    assert "FRONTEND_BUILD_REQUIRED" in launcher


def test_backup_is_private_verified_non_destructive_and_scheduled():
    script = read("backup-beta.sh")
    assert "flock -n 9" in script
    assert "secrets.token_hex(8)" in script
    assert "backend.scripts.beta_backup backup" in script
    assert "backend.scripts.beta_backup verify" in script
    assert "--database /var/lib/wenyan/beta.db" in script
    assert "set -euo pipefail" in script
    assert "rm " not in script and "find " not in script
    timer = read("wenyan-beta-backup.timer")
    assert "OnCalendar=*-*-* 03:10:00 UTC" in timer
    assert "Persistent=true" in timer and "Unit=wenyan-beta-backup.service" in timer


def test_environment_template_is_deliberately_not_deployable_without_private_values():
    conf = read("beta.env.example")
    assert "WENYAN_AUTH_LOGIN_METHOD=email_code" in conf
    assert "WENYAN_AUTH_EMAIL_PROVIDER=resend" in conf
    assert "REPLACE_WITH_UNIQUE_RANDOM_SECRET" in conf
    assert "RESEND_API_KEY=re_REPLACE" in conf
    assert "WENYAN_ADMIN_ENABLED=0" in conf
    assert "WENYAN_AUTH_EMAIL_DAILY_LIMIT=80" in conf


def test_invitation_api_has_bounded_asgi_backpressure_contract():
    middleware = (ROOT / "backend" / "concurrency.py").read_text(encoding="utf-8")
    app = (ROOT / "backend" / "main.py").read_text(encoding="utf-8")
    assert "BetaConcurrencyLimit" in app and "app.add_middleware(BetaConcurrencyLimit)" in app
    assert "maximum: int = 12" in middleware
    assert "queue_seconds: float = 10" in middleware
    assert "'BETA_BUSY'" in middleware and "'Retry-After': '2'" in middleware
    assert "path == '/api/health'" in middleware


@pytest.mark.parametrize("name", ["start-beta.sh", "backup-beta.sh"])
def test_bash_syntax_when_available(name):
    git_bash = Path("C:/Program Files/Git/bin/bash.exe")
    shell = str(git_bash) if git_bash.is_file() else shutil.which("bash")
    if not shell:
        pytest.skip("Bash unavailable; run bash -n on target Ubuntu")
    result = subprocess.run([shell, "-n", (DEPLOY / name).as_posix()], capture_output=True, text=True, timeout=15)
    assert result.returncode == 0, result.stderr
