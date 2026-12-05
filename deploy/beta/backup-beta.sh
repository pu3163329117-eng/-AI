#!/usr/bin/env bash
set -euo pipefail
umask 077
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ "$(id -un)" == wenyan ]] || fail SERVICE_ACCOUNT_REQUIRED
[[ "$(pwd -P)" == /opt/wenyan/app ]] || fail FIXED_WORKING_DIRECTORY_REQUIRED
[[ "${WENYAN_DATABASE_URL:-}" == sqlite:////var/lib/wenyan/beta.db ]] || fail FIXED_PERSISTENT_DATABASE_REQUIRED
[[ -d /var/backups/wenyan && ! -L /var/backups/wenyan ]] || fail PRIVATE_BACKUP_DIRECTORY_REQUIRED
[[ -f /var/lib/wenyan/beta.db && ! -L /var/lib/wenyan/beta.db ]] || fail EXISTING_DATABASE_REQUIRED
exec 9>/var/backups/wenyan/.backup.lock
flock -n 9 || fail BACKUP_ALREADY_RUNNING
task_stamp="$(date -u +%Y%m%dT%H%M%SZ)"
task_nonce="$(/opt/wenyan/venv/bin/python -c 'import secrets; print(secrets.token_hex(8))')"
task_target="/var/backups/wenyan/beta-${task_stamp}-${task_nonce}.db"
/opt/wenyan/venv/bin/python -m backend.scripts.beta_backup backup \
  --database /var/lib/wenyan/beta.db --destination "$task_target"
/opt/wenyan/venv/bin/python -m backend.scripts.beta_backup verify --backup "$task_target"
# No automatic deletion and no plaintext remote upload. Operator must configure
# encrypted offsite copies and independently monitored failure notifications.
