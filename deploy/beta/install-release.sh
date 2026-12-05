#!/usr/bin/env bash
# Run as root on the purchased Ubuntu 24.04 host. Does not send mail.
set -euo pipefail
umask 077
fail() { printf '%s\n' "$1" >&2; exit 1; }
# Set this explicitly to the intended site before running on a new server.
[[ "${WENYAN_PUBLIC_HOST:-}" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ && ${#WENYAN_PUBLIC_HOST} -le 253 ]] || fail PUBLIC_HOST_REQUIRED
[[ "$EUID" == 0 && "$#" == 2 ]] || fail 'USAGE: sudo bash install-release.sh ARCHIVE SHA256'
task_archive="$(realpath -e -- "$1")"
task_expected="$2"
[[ "$task_expected" =~ ^[a-f0-9]{64}$ && -f "$task_archive" && ! -L "$1" ]] || fail INVALID_ARCHIVE
[[ "$(sha256sum -- "$task_archive" | cut -d ' ' -f 1)" == "$task_expected" ]] || fail ARCHIVE_HASH_MISMATCH
. /etc/os-release
[[ "$ID" == ubuntu && "$VERSION_ID" == 24.04 ]] || fail UBUNTU_24_04_REQUIRED
for task_path in /opt/wenyan /var/www/wenyan /var/lib/wenyan /var/backups/wenyan /etc/wenyan; do
  [[ ! -L "$task_path" ]] || fail UNSAFE_EXISTING_SYMLINK
done
[[ ! -L /etc/wenyan/beta.env ]] || fail UNSAFE_EXISTING_ENV_SYMLINK
if [[ -e /etc/wenyan/beta.env ]]; then
  [[ -f /etc/wenyan/beta.env ]] || fail PRIVATE_ENV_MUST_BE_REGULAR_FILE
  [[ "$(stat -c '%U:%G:%a' /etc/wenyan/beta.env)" == root:wenyan:640 ]] || fail PRIVATE_ENV_PERMISSIONS_REQUIRED
fi
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y --no-install-recommends python3-venv nginx certbot util-linux ca-certificates curl
id wenyan >/dev/null 2>&1 || useradd --system --home /var/lib/wenyan --shell /usr/sbin/nologin wenyan
install -d -o root -g root -m 0755 /opt/wenyan /opt/wenyan/releases /var/www/acme
install -d -o root -g wenyan -m 0750 /etc/wenyan
install -d -o wenyan -g wenyan -m 0700 /var/lib/wenyan /var/backups/wenyan /var/lib/wenyan-invites
task_id="$(date -u +%Y%m%dT%H%M%SZ)-${task_expected:0:12}-$(openssl rand -hex 3)"
task_release="/opt/wenyan/releases/$task_id"
install -d -m 0755 "$task_release/app"
python3 - "$task_archive" "$task_release/app" "$WENYAN_PUBLIC_HOST" <<'PY'
import hashlib, json, pathlib, sys, tarfile
archive, destination = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
public_deploy_examples = {
    'deploy/beta/beta.env.example',
    'deploy/beta/offsite.env.example',
    'deploy/beta/wenyan-beta-ops-health.env.example',
    'deploy/beta/wenyan-beta-ops-onfailure.conf.example',
    'deploy/beta/requirements-offsite.txt',
}
with tarfile.open(archive, 'r:gz') as tar:
    entries = tar.getmembers()
    names = [entry.name for entry in entries]
    if len(names) != len(set(names)) or len(names) > 1000:
        raise SystemExit('INVALID_ARCHIVE_MEMBERS')
    if sum(entry.size for entry in entries) > 64 * 1024 * 1024:
        raise SystemExit('ARCHIVE_TOO_LARGE')
    for entry in entries:
        path = pathlib.PurePosixPath(entry.name)
        if not entry.isfile() or path.is_absolute() or '..' in path.parts or '\\' in entry.name:
            raise SystemExit('UNSAFE_ARCHIVE_PATH')
    manifest = json.load(tar.extractfile('release-manifest.json'))
    if manifest.get('schema') != 1 or manifest.get('domain') != sys.argv[3]:
        raise SystemExit('INVALID_MANIFEST')
    if set(names) != set(manifest['files']) | {'release-manifest.json'}:
        raise SystemExit('ARCHIVE_MANIFEST_MISMATCH')
    for entry in entries:
        name = entry.name
        allowed = (name.startswith('backend/') and (name.endswith('.py') or name == 'backend/requirements.txt')
                   or name in {'backend/collaboration/harness_profile/package.json','backend/collaboration/harness_profile/cordis.patch.yml','backend/collaboration/harness_profile/pnpm-workspace.yaml'}
                   or name.startswith('frontend/dist/') and pathlib.PurePosixPath(name).suffix.lower() in {'.html','.js','.css','.svg','.png','.jpg','.jpeg','.webp','.ico','.woff','.woff2'}
                   or name.startswith('deploy/beta/') and (pathlib.PurePosixPath(name).suffix in {'.sh','.conf','.service','.timer','.py'} or name in public_deploy_examples)
                   or name == 'release-manifest.json')
        if not allowed or any(part.startswith('.') for part in pathlib.PurePosixPath(name).parts):
            raise SystemExit('NON_ALLOWLIST_FILE')
        data = tar.extractfile(entry).read()
        if name != 'release-manifest.json':
            expected = manifest['files'][name]
            if len(data) != expected['size'] or hashlib.sha256(data).hexdigest() != expected['sha256']:
                raise SystemExit('RELEASE_FILE_HASH_MISMATCH')
        target = destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        target.chmod(0o755 if name.endswith('.sh') else 0o644)
PY
python3 -m venv "$task_release/venv"
"$task_release/venv/bin/python" -m pip install --disable-pip-version-check -r "$task_release/app/backend/requirements.txt"
"$task_release/venv/bin/python" -m pip check
# Stage everything before touching the running release; never delete old releases or data.
cp -a -- "$task_release/app" "/opt/wenyan/app-next-$task_id"
cp -a -- "$task_release/app/frontend/dist" "/var/www/wenyan-next-$task_id"
if systemctl is-active --quiet wenyan-beta.service; then
  systemctl start wenyan-beta-backup.service
  systemctl stop wenyan-beta.service
fi
[[ ! -e /opt/wenyan/app ]] || mv -- /opt/wenyan/app "/opt/wenyan/app-previous-$task_id"
[[ ! -e /var/www/wenyan ]] || mv -- /var/www/wenyan "/var/www/wenyan-previous-$task_id"
if [[ -e /opt/wenyan/venv || -L /opt/wenyan/venv ]]; then
  mv -- /opt/wenyan/venv "/opt/wenyan/venv-previous-$task_id"
fi
mv -- "/opt/wenyan/app-next-$task_id" /opt/wenyan/app
mv -- "/var/www/wenyan-next-$task_id" /var/www/wenyan
ln -s -- "$task_release/venv" /opt/wenyan/venv
chown -R root:root /opt/wenyan/app /var/www/wenyan "$task_release"
chmod -R a+rX /opt/wenyan/app /var/www/wenyan "$task_release"
chmod -R go-w /opt/wenyan/app /var/www/wenyan "$task_release"
if [[ ! -e /etc/wenyan/beta.env ]]; then
  install -o root -g wenyan -m 0640 /opt/wenyan/app/deploy/beta/beta.env.example /etc/wenyan/beta.env
  python3 - <<'PY'
import pathlib,secrets
path=pathlib.Path('/etc/wenyan/beta.env')
data=path.read_text()
data=data.replace('REPLACE_WITH_UNIQUE_RANDOM_SECRET_AT_LEAST_32_BYTES',secrets.token_urlsafe(48))
path.write_text(data)
PY
fi
for task_unit in wenyan-beta.service wenyan-beta-backup.service wenyan-beta-backup.timer; do
  install -o root -g root -m 0644 "/opt/wenyan/app/deploy/beta/$task_unit" /etc/systemd/system/
done
install -o root -g root -m 0644 /opt/wenyan/app/deploy/beta/nginx-beta-api.conf /etc/nginx/snippets/wenyan-beta-api.conf
systemctl daemon-reload
printf '%s\n' 'RELEASE_INSTALLED: private environment, ACME certificate and explicit activation remain.'
printf '%s\n' 'Next: configure /etc/wenyan/beta.env, HTTP ACME site, issue certificate, then run activate-release.sh.'
