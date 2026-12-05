"""Opt-in real TCP / disposable SQLite training acceptance, never production.

Run: python -m backend.scripts.inkroom_http_acceptance --run
Only copies public sources via mobile_browser_qa; binds 127.0.0.1:8003. All
accounts are synthetic password fixtures in invite mode, NOT production email
login. No model, mail, Harness, dependency override, TestClient or user DB.
The printed summary contains only allowlisted booleans/counts, never cookies,
CSRF tokens, passwords, invite codes, profile identifiers or learning bodies.
"""
from __future__ import annotations

import argparse
from contextlib import closing
from dataclasses import dataclass
from http.cookiejar import CookieJar
import json
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import HTTPCookieProcessor, HTTPRedirectHandler, ProxyHandler, Request, build_opener
from unicodedata import category
from uuid import uuid4

from .mobile_browser_qa import prepared_workspace

PORT = 8003
ORIGIN = f"http://127.0.0.1:{PORT}"
PASSWORD = "InkroomSynthetic-Only-2026!"
ACCOUNTS = ("inkroom_http_one", "inkroom_http_two")
LESSON = "lesson-junior-cong-01"
WORKER = r"""
from pathlib import Path
import os
assert not Path('backend/.env').exists(), 'QA_ENV_FORBIDDEN'
assert os.environ['WENYAN_ENV'] == 'test'
assert os.environ['WENYAN_DATABASE_URL'] == 'sqlite:///' + (Path.cwd() / 'qa.db').as_posix()
from backend.auth.settings import load_access_settings
s = load_access_settings()
assert s.mode == 'invite' and s.login_method == 'password'
assert not s.production and not s.admin_enabled and not s.cookie_secure
if not Path('qa.db').exists():
    from backend.db.init import init_db
    from backend.db.session import SessionLocal
    from backend.auth.models import AuthUser
    from backend.auth.service import hash_password
    init_db()
    with SessionLocal() as db:
        for username in ('inkroom_http_one', 'inkroom_http_two'):
            db.add(AuthUser(username=username, password_hash=hash_password('InkroomSynthetic-Only-2026!'), role='learner'))
        db.commit()
from backend.main import app
import uvicorn
uvicorn.run(app, host='127.0.0.1', port=8003, proxy_headers=False, access_log=False, log_level='error')
"""


def check(condition: bool, code: str) -> None:
    if not condition:
        # Deliberately exclude response bodies / account identifiers in errors.
        raise AssertionError(code)


def require_free_port() -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        try:
            # Match the POSIX server on a restart while old connections are in TIME_WAIT.
            # listen() still rejects an active listener. Windows retains its exclusive probe.
            if os.name == "posix":
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            probe.bind(("127.0.0.1", PORT))
            probe.listen(1)
        except OSError:
            raise RuntimeError("INKROOM_QA_PORT_OCCUPIED_8003") from None


def qa_environment(base: dict[str, str]) -> dict[str, str]:
    environment = dict(base)
    environment.update({"WENYAN_ACCESS_MODE": "invite", "WENYAN_AUTH_LOGIN_METHOD": "password",
                        "WENYAN_AUTH_ORIGINS": ORIGIN, "WENYAN_AUTH_COOKIE_SECURE": "0"})
    return environment


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise RuntimeError("INKROOM_QA_REDIRECT_FORBIDDEN")


@dataclass
class Reply:
    status: int
    payload: dict
    raw: bytes


class Client:
    def __init__(self):
        self.cookies = CookieJar()
        self.opener = build_opener(ProxyHandler({}), NoRedirect(), HTTPCookieProcessor(self.cookies))
        self.csrf: str | None = None

    def send(self, method: str, path: str, body=None, *, key=None, csrf=True, origin=ORIGIN) -> Reply:
        if not path.startswith('/api/') or any(c in path for c in ('\\', '\r', '\n')):
            raise ValueError("INKROOM_QA_PATH_FORBIDDEN")
        headers = {"Origin": origin, "X-Wenyan-Training-Contract": "guided-v1"}
        if csrf and self.csrf:
            headers["X-CSRF-Token"] = self.csrf
        if key:
            headers["Idempotency-Key"] = key
        encoded = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            encoded = json.dumps(body, ensure_ascii=False).encode('utf-8')
        try:
            response = self.opener.open(Request(ORIGIN + path, data=encoded, headers=headers, method=method), timeout=10)
        except HTTPError as error:
            response = error
        with response:
            raw = response.read(2_000_001)
            check(len(raw) <= 2_000_000, "INKROOM_QA_RESPONSE_TOO_LARGE")
            payload = json.loads(raw)
            check(isinstance(payload, dict), "INKROOM_QA_RESPONSE_NOT_OBJECT")
            return Reply(response.status, payload, raw)

    def expect(self, method, path, body=None, *, status=200, **kwargs) -> Reply:
        reply = self.send(method, path, body, **kwargs)
        check(reply.status == status, f"INKROOM_QA_HTTP_EXPECTED_{status}_ACTUAL_{reply.status}")
        return reply

    def login(self, index: int):
        result = self.expect('POST', '/api/v1/auth/login', {"username": ACCOUNTS[index], "password": PASSWORD})
        check(result.payload['authenticated'] is True, 'INKROOM_QA_LOGIN_FAILED')
        check(result.payload['admin_enabled'] is False, 'INKROOM_QA_ADMIN_EXPOSED')
        self.csrf = result.payload['csrf_token']


class OwnedServer:
    def __init__(self, directory: Path, environment: dict[str, str]):
        self.directory, self.environment, self.child = directory, environment, None

    def start(self):
        require_free_port()
        self.child = subprocess.Popen([sys.executable, '-c', WORKER], cwd=self.directory,
            env=self.environment, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        deadline, probe = time.monotonic() + 35, Client()
        while time.monotonic() < deadline:
            if self.child.poll() is not None:
                raise RuntimeError('INKROOM_QA_OWNED_SERVER_EXITED')
            try:
                if probe.send('GET', '/api/health').payload.get('status') == 'ok':
                    return
            except (URLError, TimeoutError, OSError):
                pass
            time.sleep(.1)
        raise RuntimeError('INKROOM_QA_OWNED_SERVER_START_TIMEOUT')

    def stop(self):
        if self.child is None or self.child.poll() is not None:
            return
        # Only our exact Popen child is stopped, never a listener discovered by port.
        self.child.terminate()
        try:
            self.child.wait(timeout=15)
        except subprocess.TimeoutExpired:
            self.child.kill()
            self.child.wait(timeout=5)


def error_code(reply: Reply) -> str | None:
    return reply.payload.get('error', reply.payload.get('detail', {})).get('code')


def database_counts(directory: Path) -> dict[str, int]:
    # The caller passes only prepared_workspace's fresh owned directory.
    database = directory / 'qa.db'
    check(directory.name.startswith('wenyan-mobile-qa-') and database.is_file()
          and not database.is_symlink(), 'INKROOM_QA_DATABASE_NOT_OWNED')
    with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as connection:
        check(connection.execute('PRAGMA integrity_check').fetchone()[0] == 'ok', 'INKROOM_QA_SQLITE_INTEGRITY')
        return {name: connection.execute(f'SELECT COUNT(*) FROM {name}').fetchone()[0]
                for name in ('training_sessions', 'training_events', 'command_receipts', 'stage_observations')}


def reasoning_payload(snapshot: dict, answer: str) -> dict:
    # Teaching quotation punctuation differs from the original reading unit
    # (e.g. ; versus 。). Match wording, then return offsets into ORIGINAL text.
    passage = ''.join(char for char in snapshot['passage'] if category(char)[0] in 'LN')
    check(bool(passage), 'INKROOM_QA_PUBLIC_PASSAGE_EMPTY')
    for index, paragraph in enumerate(snapshot['reading_context']['paragraphs']):
        positions = [position for position, char in enumerate(paragraph) if category(char)[0] in 'LN']
        normalized = ''.join(paragraph[position] for position in positions)
        start = normalized.find(passage)
        if start >= 0:
            return {'paragraph_index': index, 'start': positions[start], 'end': positions[start + len(passage) - 1] + 1,
                    'reason': '合成验收理由：结合人物与前后行为判断词义，此理由未作教师审核。', 'conclusion': answer}
    raise AssertionError('INKROOM_QA_PUBLIC_PASSAGE_NOT_FOUND')


def run_acceptance() -> dict:
    """One independent real HTTP flow with owned cleanup even on failure."""
    require_free_port()
    checks = {}
    with prepared_workspace() as (directory, base):
        server = OwnedServer(directory, qa_environment(base))
        try:
            server.start()
            anonymous, first, second = Client(), Client(), Client()
            denied = anonymous.expect('GET', '/api/v1/lessons', status=401)
            check(error_code(denied) == 'AUTH_REQUIRED', 'INKROOM_QA_ANONYMOUS_NOT_DENIED')
            first.login(0); second.login(1)
            profile_body = {'display_name': '合成联调甲', 'school_stage': 'JUNIOR'}
            first.expect('POST', '/api/v1/profiles', profile_body, csrf=False, status=403)
            first.expect('POST', '/api/v1/profiles', profile_body, origin='https://untrusted.invalid', status=403)
            profile = first.expect('POST', '/api/v1/profiles', profile_body, status=201).payload['profile']
            profile_id = profile['id']
            second.expect('POST', '/api/v1/profiles', {'display_name': '合成联调乙', 'school_stage': 'JUNIOR'}, status=201)
            second.expect('GET', f'/api/v1/profiles/{profile_id}', status=404)
            second.expect('POST', '/api/v1/training/sessions', {'profile_id': profile_id}, status=404)
            admin = first.expect('GET', '/api/v1/admin/lessons', status=404)
            check(error_code(admin) == 'ADMIN_DISABLED', 'INKROOM_QA_ADMIN_NOT_DISABLED')
            checks['invite_cookie_isolation_csrf_and_admin_denial'] = True

            started = first.expect('POST', '/api/v1/training/sessions',
                {'profile_id': profile_id, 'lesson_id': LESSON}, status=201).payload
            session_id, snapshot = started['session_id'], started['session']
            path = f'/api/v1/training/sessions/{session_id}'
            check(snapshot['state'] == 'AWAITING_INITIAL_ATTEMPT' and snapshot['stage'] == 'CORE', 'INKROOM_QA_INITIAL_STATE')
            check('correct_answer' not in snapshot and 'transfer_content' not in snapshot, 'INKROOM_QA_PRIVATE_KEY_EXPOSED')
            second.expect('GET', path, status=404)
            second.expect('GET', path + '/reasoning', status=404)

            def command(action, payload=None, key=None, expected=None, status=200):
                nonlocal snapshot
                body = {'type': action, 'expected_state_version': snapshot['state_version'] if expected is None else expected,
                        'payload': payload or {}}
                response = first.expect('POST', path + '/commands', body, key=key or uuid4().hex, status=status)
                if status == 200:
                    snapshot = response.payload['session']
                return body, response

            before_version = snapshot['state_version']
            key = uuid4().hex
            first_body, first_reply = command('SUBMIT_ATTEMPT', {'answer': '跟从求教'}, key)
            check(snapshot['state'] == 'AWAITING_REASONING', 'INKROOM_QA_FIRST_ANSWER_SKIPPED_REASON')
            before = database_counts(directory)
            replay = first.expect('POST', path + '/commands', first_body, key=key)
            check(replay.raw == first_reply.raw, 'INKROOM_QA_REPLAY_NOT_EXACT')
            check(database_counts(directory) == before, 'INKROOM_QA_REPLAY_WROTE_DATA')
            conflicting = {**first_body, 'payload': {'answer': '来自'}}
            reused = first.expect('POST', path + '/commands', conflicting, key=key, status=409)
            check(error_code(reused) == 'IDEMPOTENCY_KEY_REUSED', 'INKROOM_QA_KEY_REUSE_NOT_REJECTED')
            _, conflict = command('REQUEST_HINT', expected=before_version, status=409)
            check(error_code(conflict) == 'VERSION_CONFLICT', 'INKROOM_QA_STALE_VERSION_NOT_REJECTED')
            check(database_counts(directory) == before, 'INKROOM_QA_CONFLICT_WROTE_DATA')
            checks['first_answer_exact_replay_key_reuse_and_version_conflict'] = True

            reason = reasoning_payload(snapshot, '跟从求教')
            reason_key = uuid4().hex
            reason_body, reason_reply = command('SAVE_REASONING', reason, reason_key)
            check(snapshot['reasoning_graph']['reason_review_status'] == 'UNREVIEWED', 'INKROOM_QA_REASON_MISLABELLED')
            check(snapshot['reasoning_graph']['reason'] == reason['reason'], 'INKROOM_QA_REASON_NOT_SAVED')
            check(snapshot['evidence_selected'] is True, 'INKROOM_QA_REASON_NOT_RULE_MATCHED')
            check(len(first.expect('GET', path + '/reasoning').payload['records']) == 1, 'INKROOM_QA_REASON_COUNT')
            checks['saved_reason_is_persisted_and_explicitly_unreviewed'] = True

            # Stop the exact owned backend and relaunch the same public copy + QA DB.
            frozen, pre_restart = snapshot, database_counts(directory)
            server.stop(); server.start()
            restored = first.expect('GET', path).payload['session']
            check(restored == frozen and database_counts(directory) == pre_restart, 'INKROOM_QA_RESTART_NOT_PERSISTENT')
            checks['reason_and_cookie_survive_backend_restart'] = True

            command('SUBMIT_ATTEMPT', {'answer': '跟从求教'})
            check(snapshot['state'] == 'ANSWER_VALIDATED' and snapshot['transfer_ready'], 'INKROOM_QA_CORE_NOT_VALIDATED')
            command('CONTINUE_TO_TRANSFER')
            check(snapshot['stage'] == 'TRANSFER' and snapshot['state'] == 'AWAITING_TRANSFER_ATTEMPT', 'INKROOM_QA_TRANSFER_NOT_STARTED')
            check(snapshot.get('reasoning_graph') is None, 'INKROOM_QA_CORE_REASON_LEAKED_TO_TRANSFER')
            command('SAVE_REASONING', reasoning_payload(snapshot, '跟随、学习'))
            command('SUBMIT_ATTEMPT', {'answer': '跟随、学习'})
            check(snapshot['state'] == 'TRANSFER_VALIDATED' and snapshot['summary_ready'], 'INKROOM_QA_TRANSFER_NOT_VALIDATED')
            complete_key = uuid4().hex
            complete_body, complete_reply = command('COMPLETE_SESSION', key=complete_key)
            check(snapshot['completed'] is True and snapshot['state'] == 'SESSION_COMPLETED', 'INKROOM_QA_NOT_COMPLETED')
            earned = snapshot['summary']['earned_points']
            after_profile = first.expect('GET', f'/api/v1/profiles/{profile_id}').payload['profile']
            check(after_profile['total_points'] == profile['total_points'] + earned
                  and after_profile['completed_levels'] == profile['completed_levels'] + 1, 'INKROOM_QA_AWARD_INCORRECT')
            completed_counts = database_counts(directory)
            for _ in range(2):
                replay = first.expect('POST', path + '/commands', complete_body, key=complete_key)
                check(replay.raw == complete_reply.raw, 'INKROOM_QA_COMPLETION_REPLAY_NOT_EXACT')
            _, duplicate_complete = command('COMPLETE_SESSION', status=409)
            check(error_code(duplicate_complete) == 'SESSION_COMPLETED', 'INKROOM_QA_NEW_COMPLETION_NOT_REJECTED')
            check(database_counts(directory) == completed_counts, 'INKROOM_QA_DUPLICATE_COMPLETION_WROTE_DATA')
            check(first.expect('GET', f'/api/v1/profiles/{profile_id}').payload['profile'] == after_profile, 'INKROOM_QA_DUPLICATE_AWARD')
            checks['core_transfer_completion_and_single_points_award'] = True

            # A stale pre-transfer receipt must replay its original stage, not current state.
            old_reason = first.expect('POST', path + '/commands', reason_body, key=reason_key)
            check(old_reason.raw == reason_reply.raw and old_reason.payload['session']['stage'] == 'CORE',
                  'INKROOM_QA_HISTORICAL_RECEIPT_MUTATED')
            second.expect('POST', path + '/commands', complete_body, key=complete_key, status=404)
            check(second.expect('GET', '/api/v1/auth/session').payload['profile_id'] != profile_id, 'INKROOM_QA_IDENTITY_LEAK')
            records = first.expect('GET', path + '/reasoning').payload['records']
            check(len(records) == 2 and {row['graph']['stage'] for row in records} == {'CORE', 'TRANSFER'}, 'INKROOM_QA_REASON_STAGE_HISTORY')
            checks['immutable_stage_reason_history_and_cross_account_receipt_denial'] = True
            server.stop(); server.start()
            check(first.expect('GET', path).payload['session'] == snapshot, 'INKROOM_QA_COMPLETION_RESTART_STATE')
            check(first.expect('GET', f'/api/v1/profiles/{profile_id}').payload['profile'] == after_profile, 'INKROOM_QA_COMPLETION_RESTART_POINTS')
            check(database_counts(directory) == completed_counts, 'INKROOM_QA_RESTART_ROW_COUNTS')
            checks['completed_state_and_points_survive_second_restart'] = True
            return {'version': 'inkroom-http-acceptance-v1', 'transport': 'real-loopback-http',
                    'database': 'fresh-disposable-sqlite', 'checks': checks, 'counts': completed_counts,
                    'earned_points': earned, 'email_or_model_calls': 0}
        finally:
            server.stop()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run', action='store_true', required=True)
    parser.parse_args(argv)
    print(json.dumps(run_acceptance(), ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
