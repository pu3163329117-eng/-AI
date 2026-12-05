#!/usr/bin/env bash
set -euo pipefail
umask 077
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ "$(id -un)" == wenyan ]] || fail SERVICE_ACCOUNT_REQUIRED
[[ "$(pwd -P)" == /opt/wenyan/app ]] || fail FIXED_WORKING_DIRECTORY_REQUIRED
[[ -x /opt/wenyan/venv/bin/python ]] || fail PRIVATE_VENV_REQUIRED
[[ -d /var/lib/wenyan && ! -L /var/lib/wenyan ]] || fail PRIVATE_DATA_DIRECTORY_REQUIRED
[[ "${WENYAN_DATABASE_URL:-}" == sqlite:////var/lib/wenyan/beta.db ]] || fail FIXED_PERSISTENT_DATABASE_REQUIRED
[[ -s /var/www/wenyan/index.html ]] || fail FRONTEND_BUILD_REQUIRED
/opt/wenyan/venv/bin/python -m backend.scripts.beta_preflight
exec /opt/wenyan/venv/bin/python -m uvicorn backend.main:app \
  --host 127.0.0.1 --port 8000 --workers 1 \
  --proxy-headers --forwarded-allow-ips=127.0.0.1 --no-access-log
