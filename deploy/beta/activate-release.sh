#!/usr/bin/env bash
set -euo pipefail
umask 077
fail() { printf '%s\n' "$1" >&2; exit 1; }
# Set this explicitly to the intended site before running on a new server.
[[ "${WENYAN_PUBLIC_HOST:-}" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ && ${#WENYAN_PUBLIC_HOST} -le 253 ]] || fail PUBLIC_HOST_REQUIRED
[[ "$EUID" == 0 ]] || fail ROOT_REQUIRED
[[ -s /etc/letsencrypt/live/$WENYAN_PUBLIC_HOST/fullchain.pem ]] || fail TLS_CERTIFICATE_REQUIRED
[[ -s /etc/letsencrypt/live/$WENYAN_PUBLIC_HOST/privkey.pem ]] || fail TLS_KEY_REQUIRED
[[ -f /etc/wenyan/beta.env && ! -L /etc/wenyan/beta.env ]] || fail PRIVATE_ENV_REQUIRED
[[ "$(stat -c '%U:%G:%a' /etc/wenyan/beta.env)" == root:wenyan:640 ]] || fail PRIVATE_ENV_PERMISSIONS_REQUIRED
systemd-run --quiet --wait --pipe --collect --unit="wenyan-preflight-$(date +%s)" \
  --property=User=wenyan --property=Group=wenyan --property=WorkingDirectory=/opt/wenyan/app \
  --property=EnvironmentFile=/etc/wenyan/beta.env \
  /opt/wenyan/venv/bin/python -m backend.scripts.beta_preflight
sed "s/beta\.example\.test/$WENYAN_PUBLIC_HOST/g" /opt/wenyan/app/deploy/beta/nginx-beta.conf > /etc/nginx/sites-available/wenyan-beta
chmod 0644 /etc/nginx/sites-available/wenyan-beta
# The caller must remove this project's bootstrap link and any conflicting default host first.
if [[ ! -e /etc/nginx/sites-enabled/wenyan-beta ]]; then
  ln -s /etc/nginx/sites-available/wenyan-beta /etc/nginx/sites-enabled/wenyan-beta
fi
nginx -t
systemctl enable --now wenyan-beta.service
for task_attempt in $(seq 1 30); do
  if curl --fail --silent --max-time 2 http://127.0.0.1:8000/api/health >/dev/null; then break; fi
  sleep 1
done
curl --fail --silent --max-time 3 http://127.0.0.1:8000/api/health >/dev/null || fail BACKEND_HEALTH_FAILED
systemctl reload nginx
systemctl start wenyan-beta-backup.service
systemctl enable --now wenyan-beta-backup.timer
printf '%s\n' 'ACTIVATED: verify external HTTPS, real mail, user isolation and restore before inviting testers.'
