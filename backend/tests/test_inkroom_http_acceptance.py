"""Run explicitly with unittest, outside legacy pytest/conftest DB imports.

python -m unittest backend.tests.test_inkroom_http_acceptance -v
Real HTTP test uses a new source copy/database and only 127.0.0.1:8003.
"""
from __future__ import annotations

import json
from pathlib import Path
import socket
import unittest

from backend.scripts import inkroom_http_acceptance as qa
from backend.scripts.mobile_browser_qa import safe_environment


class SafetyContracts(unittest.TestCase):
    def test_safe_environment_drops_secrets_proxies_import_path_and_external_database(self):
        base = safe_environment({'PATH': 'synthetic-path', 'RESEND_API_KEY': 'not-real',
            'DEEPSEEK_API_KEY': 'not-real', 'WENYAN_DATABASE_URL': 'do-not-use',
            'PYTHONPATH': 'do-not-use', 'HTTP_PROXY': 'http://untrusted.invalid',
            'WENYAN_ENV': 'production'}, Path('synthetic-fresh'))
        actual = qa.qa_environment(base)
        for forbidden in ('RESEND_API_KEY', 'DEEPSEEK_API_KEY', 'PYTHONPATH', 'HTTP_PROXY'):
            self.assertNotIn(forbidden, actual)
        self.assertEqual(actual['WENYAN_ENV'], 'test')
        self.assertEqual(actual['WENYAN_AUTH_ORIGINS'], 'http://127.0.0.1:8003')
        self.assertEqual(actual['WENYAN_ADMIN_ENABLED'], '0')
        self.assertEqual(actual['WENYAN_AI_ENABLED'], '0')
        self.assertEqual(actual['WENYAN_COLLABORATION_ENABLED'], '0')
        self.assertEqual(actual['WENYAN_DATABASE_URL'], 'sqlite:///synthetic-fresh/qa.db')

    def test_worker_is_explicitly_test_only_and_has_no_dependency_override(self):
        self.assertIn("assert not Path('backend/.env').exists()", qa.WORKER)
        self.assertIn("Path.cwd() / 'qa.db'", qa.WORKER)
        self.assertIn("host='127.0.0.1', port=8003", qa.WORKER)
        self.assertNotIn('dependency_overrides', qa.WORKER)
        self.assertNotIn('TestClient', qa.WORKER)

    def test_redirects_and_non_api_paths_fail_closed_before_transport(self):
        with self.assertRaisesRegex(RuntimeError, 'REDIRECT_FORBIDDEN'):
            qa.NoRedirect().redirect_request(None)
        for path in ('https://untrusted.invalid/api/', '//untrusted.invalid', '/api/\\x', '/api/\nx'):
            with self.assertRaisesRegex(ValueError, 'PATH_FORBIDDEN'):
                qa.Client().send('GET', path)

    def test_database_probe_rejects_non_owned_directory(self):
        with self.assertRaisesRegex(AssertionError, 'DATABASE_NOT_OWNED'):
            qa.database_counts(Path('not-a-qa-workspace'))

    def test_reasoning_span_uses_actual_original_text_and_unicode_positions(self):
        paragraph = '𠀀子曰：三人行，必有我师焉；择其善者而从之，其不善者而改之。'
        payload = qa.reasoning_payload({'passage': '三人行，必有我师焉；择其善者而从之。',
            'reading_context': {'paragraphs': [paragraph]}}, '跟随、学习')
        self.assertEqual(payload['start'], 4)
        self.assertEqual(paragraph[payload['start']:payload['end']], '三人行，必有我师焉；择其善者而从之')
        self.assertEqual(payload['conclusion'], '跟随、学习')
        self.assertGreaterEqual(len(payload['reason']), 5)
        with self.assertRaisesRegex(AssertionError, 'PASSAGE_NOT_FOUND'):
            qa.reasoning_payload({'passage': '不在原文', 'reading_context': {'paragraphs': ['无关原文']}}, '判断')

    def test_occupied_port_is_refused_without_stopping_any_process(self):
        # Skip only if another owned acceptance is currently running; never kill it.
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            try:
                listener.bind(('127.0.0.1', qa.PORT))
            except OSError:
                self.skipTest('QA_PORT_8003_ALREADY_IN_USE')
            listener.listen()
            with self.assertRaisesRegex(RuntimeError, 'PORT_OCCUPIED_8003'):
                qa.require_free_port()


class RealHttpAcceptance(unittest.TestCase):
    def test_invite_training_replay_conflict_isolation_and_two_restarts(self):
        result = qa.run_acceptance()
        self.assertEqual(set(result), {'version', 'transport', 'database', 'checks', 'counts',
                                       'earned_points', 'email_or_model_calls'})
        self.assertEqual(result['version'], 'inkroom-http-acceptance-v1')
        self.assertEqual(result['transport'], 'real-loopback-http')
        self.assertEqual(result['database'], 'fresh-disposable-sqlite')
        self.assertEqual(result['email_or_model_calls'], 0)
        self.assertEqual(len(result['checks']), 7)
        self.assertTrue(all(value is True for value in result['checks'].values()))
        self.assertEqual(result['counts']['training_sessions'], 1)
        self.assertEqual(result['counts']['command_receipts'], 7)
        self.assertEqual(result['counts']['stage_observations'], 2)
        self.assertGreater(result['counts']['training_events'], 7)
        self.assertEqual(result['earned_points'], 20)
        serialized = json.dumps(result)
        for private in ('csrf_token', 'session_id', 'profile_id', qa.PASSWORD, *qa.ACCOUNTS):
            self.assertNotIn(private, serialized)
        # The successful run has already stopped only its own server.
        qa.require_free_port()


if __name__ == '__main__':
    unittest.main()
