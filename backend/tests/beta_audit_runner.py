"""Opt-in synthetic audit; never opens real .env, user databases or external sockets."""
from __future__ import annotations

import os
from pathlib import Path
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
OUTPUT = (ROOT / "output").resolve()
REAL_ENV = (ROOT / "backend" / ".env").resolve()
original_exists = Path.exists


def isolated_exists(path):
    if path.resolve() == REAL_ENV:
        return False
    return original_exists(path)


Path.exists = isolated_exists


def audit(event, args):
    if event == "open" and isinstance(args[0], (str, bytes, os.PathLike)):
        if Path(os.fsdecode(args[0])).name == ".env":
            raise RuntimeError("REAL_ENV_ACCESS_FORBIDDEN")
    if event == "sqlite3.connect":
        database = str(args[0])
        if database != ":memory:" and OUTPUT not in Path(database).resolve().parents:
            raise RuntimeError("NON_SYNTHETIC_SQLITE_FORBIDDEN")
    if event == "socket.connect":
        target = args[1]
        if isinstance(target, tuple) and target[0] not in ("127.0.0.1", "::1", "localhost"):
            raise RuntimeError("EXTERNAL_NETWORK_FORBIDDEN")


sys.addaudithook(audit)
for name in ("DEEPSEEK_API_KEY", "RESEND_API_KEY", "VERCEL", "WENYAN_AUTH_LOGIN_METHOD"):
    os.environ.pop(name, None)
os.environ.update({"WENYAN_ENV": "test", "WENYAN_ACCESS_MODE": "local", "WENYAN_AI_ENABLED": "0",
                   "WENYAN_COLLABORATION_ENABLED": "0", "WENYAN_COLLABORATION_REAL_CALLS_ENABLED": "0"})
artifact_directory = OUTPUT / "account-isolation-20261018"
artifact_directory.mkdir(parents=True, exist_ok=True)
run_directory = Path(tempfile.mkdtemp(prefix="run-", dir=artifact_directory))
os.environ["WENYAN_DATABASE_URL"] = "sqlite:///" + (run_directory / "shared.db").as_posix()

import pytest

targets = [
    "backend/tests/test_beta_auth.py",
    "backend/tests/test_beta_email_auth.py",
    "backend/tests/test_beta_email_integration.py",
    "backend/tests/test_beta_access.py",
    "backend/tests/test_beta_user_flows.py",
    "backend/tests/test_beta_public_response.py",
    "backend/tests/test_beta_recommendation_response.py",
]
raise SystemExit(pytest.main([*targets, "-q", "-p", "no:cacheprovider", "--basetemp", str(run_directory / "fixtures"),
                             "--junitxml", str(run_directory / "results.xml")]))
