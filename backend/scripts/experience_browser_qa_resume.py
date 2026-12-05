"""Explicit local-only continuation of one already-authorized synthetic QA DB.

prepare creates a consistent SQLite backup and fresh public-source copy BEFORE
the old disposable supervisor may be stopped. serve never seeds QA identities,
never uses a TemporaryDirectory and never removes the prepared workspace.
Not part of any production deployment allowlist.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

from .mobile_browser_qa import ROOT, _regular, copy_public_sources, safe_environment
from .experience_browser_qa import qa_environment, require_free_loopback_ports, stop_owned_process

TABLES = ("auth_users", "auth_sessions", "learner_profiles", "training_sessions", "training_events",
          "command_receipts", "assessment_sessions", "assessment_receipts", "assessment_results",
          "account_tour_progress", "support_feedback", "support_replies")
MARKER = "synthetic-resume.json"
PREFIX = "wenyan-mobile-qa-resume-"
WORKER_CODE = """from pathlib import Path
assert Path('qa.db').is_file(), 'QA_EXISTING_DATABASE_REQUIRED'
assert not Path('backend/.env').exists(), 'QA_ENV_FILE_FORBIDDEN'
from backend.auth.settings import load_access_settings
settings = load_access_settings()
assert settings.mode == 'invite' and not settings.production
assert settings.login_method == 'password' and not settings.cookie_secure
assert not settings.admin_enabled
import os
assert os.environ['WENYAN_AI_ENABLED'] == '0'
assert os.environ['WENYAN_COLLABORATION_ENABLED'] == '0'
assert os.environ['WENYAN_COLLABORATION_REAL_CALLS_ENABLED'] == '0'
assert os.environ['WENYAN_AUTH_EMAIL_PROVIDER'] == 'mock'
assert 'RESEND_API_KEY' not in os.environ and 'DEEPSEEK_API_KEY' not in os.environ
from backend.main import app
import uvicorn
uvicorn.run(app, host='127.0.0.1', port=8001,
            proxy_headers=False, access_log=False)
"""


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def checked_workspace(value: str, *, resumed: bool) -> Path:
    path = Path(value).absolute()
    expected_parent = (ROOT / "output").resolve()
    if path.parent.resolve() != expected_parent or not path.name.startswith(PREFIX if resumed else "wenyan-mobile-qa-"):
        raise ValueError("EXACT_SYNTHETIC_QA_WORKSPACE_REQUIRED")
    _regular(path / "qa.db")
    _regular(path / "backend" / "main.py")
    if (path / "backend" / ".env").exists():
        raise ValueError("QA_ENV_FILE_FORBIDDEN")
    return path.resolve()


def read_only(path: Path):
    return sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=15)


def summary(connection) -> dict:
    tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    counts = {name: connection.execute('SELECT COUNT(*) FROM "' + name + '"').fetchone()[0] for name in TABLES if name in tables}
    assessments = []
    if "assessment_sessions" in tables:
        for status, version, snapshot in connection.execute("SELECT status, state_version, snapshot FROM assessment_sessions ORDER BY created_at"):
            payload = json.loads(snapshot)
            assessments.append({"status": status, "state_version": version,
                                "answered_count": len(payload.get("answers", {})),
                                "question_count": len(payload.get("questions", []))})
    return {"counts": counts, "assessments": assessments}


def prepare(value: str) -> dict:
    source = checked_workspace(value, resumed=False)
    output = ROOT / "output"
    if output.is_symlink() or (hasattr(output, "is_junction") and output.is_junction()):
        raise ValueError("QA_OUTPUT_LINK_FORBIDDEN")
    destination = Path(tempfile.mkdtemp(prefix=PREFIX, dir=output)).resolve()
    # Keep any failed preparation for operator inspection; never recursive-delete.
    copy_public_sources(ROOT, destination)
    expected_main = digest(ROOT / "backend" / "main.py")
    if digest(destination / "backend" / "main.py") != expected_main:
        raise ValueError("QA_SOURCE_CHANGED_DURING_COPY")
    target = destination / "qa.db"
    if target.exists():
        raise ValueError("QA_TARGET_MUST_BE_NEW")
    with read_only(source / "qa.db") as original, sqlite3.connect(target) as backup:
        original.execute("BEGIN")
        before = summary(original)
        original.backup(backup)
        if backup.execute("PRAGMA quick_check").fetchone() != ("ok",):
            raise ValueError("QA_BACKUP_INTEGRITY_FAILED")
        if summary(backup) != before:
            raise ValueError("QA_BACKUP_COUNTS_DIFFER")
        original.rollback()
    result = {"format": "wenyan-synthetic-qa-resume-v1", "source": str(source), "workspace": str(destination),
              "main_sha256": expected_main, "database_sha256": digest(target), **before}
    # Metadata only. Never print auth cookie/CSRF/password or learning contents.
    with (destination / MARKER).open("x", encoding="utf-8") as marker:
        json.dump(result, marker, ensure_ascii=False, indent=2)
    return result


def serve(value: str) -> int:
    directory = checked_workspace(value, resumed=True)
    _regular(directory / MARKER)
    marker = json.loads((directory / MARKER).read_text(encoding="utf-8"))
    if marker.get("format") != "wenyan-synthetic-qa-resume-v1" or marker.get("workspace") != str(directory):
        raise ValueError("QA_PREPARED_MARKER_REQUIRED")
    if digest(directory / "backend" / "main.py") != marker["main_sha256"] or digest(directory / "qa.db") != marker["database_sha256"]:
        raise ValueError("QA_PREPARED_FILES_CHANGED")
    require_free_loopback_ports()
    node = shutil.which("node")
    vite = ROOT / "frontend" / "node_modules" / "vite" / "bin" / "vite.js"
    config = ROOT / "frontend" / "vite.qa.config.ts"
    if not node or not vite.is_file() or not config.is_file():
        raise ValueError("QA_FRONTEND_RUNTIME_REQUIRED")
    environment = qa_environment(safe_environment(dict(os.environ), directory))
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    children = []
    try:
        children.append(subprocess.Popen([sys.executable, "-c", WORKER_CODE], cwd=directory, env=environment, creationflags=flags))
        children.append(subprocess.Popen([node, str(vite), "--config", str(config), "--mode", "qa"], cwd=ROOT / "frontend", env=environment, creationflags=flags))
        print("Resumed synthetic QA: http://127.0.0.1:5174; backend loopback 8001 only", flush=True)
        print("Persistent synthetic workspace: " + str(directory), flush=True)
        print(json.dumps({"counts": marker["counts"], "assessments": marker["assessments"]}), flush=True)
        while all(child.poll() is None for child in children):
            time.sleep(.5)
        return next((child.returncode for child in children if child.returncode is not None), 1)
    except KeyboardInterrupt:
        return 130
    finally:
        for child in reversed(children):
            stop_owned_process(child)
        print("Synthetic QA stopped; persistent workspace retained.", flush=True)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="action", required=True)
    subparsers.add_parser("prepare").add_argument("--source", required=True)
    subparsers.add_parser("serve").add_argument("--workspace", required=True)
    args = parser.parse_args(argv)
    if args.action == "prepare":
        print(json.dumps(prepare(args.source), ensure_ascii=False, indent=2), flush=True)
        return 0
    return serve(args.workspace)


if __name__ == "__main__":
    raise SystemExit(main())
