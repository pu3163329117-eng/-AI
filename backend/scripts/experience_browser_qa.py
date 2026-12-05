"""Disposable invite-mode product tour / feedback browser QA.

Explicit launch: python -m backend.scripts.experience_browser_qa --serve
Frontend http://127.0.0.1:5174 proxies only /api to 127.0.0.1:8001.
Uses public source copies, a fresh synthetic database and ordinary password
login cookies. Never reads backend/.env, provider keys or a learning database.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time

from .mobile_browser_qa import ROOT, prepared_workspace

QA_ACCOUNTS = (
    ("qa_tour_one", "WenyanSynthetic-One-2026!"),
    ("qa_tour_two", "WenyanSynthetic-Two-2026!"),
)

WORKER_CODE = """from pathlib import Path
assert not Path('backend/.env').exists(), 'QA_ENV_FILE_FORBIDDEN'
assert not Path('qa.db').exists(), 'QA_DATABASE_MUST_BE_NEW'
from backend.db.init import init_db
from backend.auth.models import AuthUser
from backend.auth.service import hash_password
from backend.db.session import SessionLocal
from backend.auth.settings import load_access_settings
settings = load_access_settings()
assert settings.mode == 'invite' and not settings.production
assert settings.login_method == 'password' and not settings.cookie_secure
assert not settings.admin_enabled
init_db()
with SessionLocal() as db:
    for username, password in (
        ('qa_tour_one', 'WenyanSynthetic-One-2026!'),
        ('qa_tour_two', 'WenyanSynthetic-Two-2026!'),
    ):
        db.add(AuthUser(username=username, password_hash=hash_password(password), role='learner'))
    db.commit()
from backend.main import app
import uvicorn
uvicorn.run(app, host='127.0.0.1', port=8001,
            proxy_headers=False, access_log=False)
"""


def qa_environment(environment: dict[str, str]) -> dict[str, str]:
    environment = dict(environment)
    environment.update({
        "WENYAN_ACCESS_MODE": "invite",
        "WENYAN_AUTH_LOGIN_METHOD": "password",
        "WENYAN_AUTH_ORIGINS": "http://127.0.0.1:5174",
        "WENYAN_AUTH_COOKIE_SECURE": "0",
        # Vite's envDir:false is a second, independent .env exclusion.
        "VITE_API_ROOT": "",
        "VITE_BUILD_VERSION": "synthetic-experience-qa",
    })
    return environment


def require_free_loopback_ports() -> None:
    for port in (8001, 5174):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as candidate:
            try:
                candidate.bind(("127.0.0.1", port))
            except OSError:
                raise RuntimeError(f"QA_PORT_ALREADY_IN_USE_{port}") from None


def stop_owned_process(child: subprocess.Popen) -> None:
    if child.poll() is not None:
        return
    child.terminate()
    try:
        child.wait(timeout=15)
    except subprocess.TimeoutExpired:
        child.kill()
        child.wait(timeout=5)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serve", action="store_true", required=True,
                        help="Start only disposable loopback invite QA")
    parser.parse_args(argv)
    require_free_loopback_ports()
    node = shutil.which("node")
    vite = ROOT / "frontend" / "node_modules" / "vite" / "bin" / "vite.js"
    config = ROOT / "frontend" / "vite.qa.config.ts"
    if not node or not vite.is_file() or not config.is_file():
        raise RuntimeError("QA_FRONTEND_RUNTIME_REQUIRED")
    # This context copies only allowlisted public source files and owns cleanup
    # of exactly its fresh output/wenyan-mobile-qa-* directory, never user data.
    with prepared_workspace() as (directory, base_environment):
        environment = qa_environment(base_environment)
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        children: list[subprocess.Popen] = []
        try:
            children.append(subprocess.Popen([sys.executable, "-c", WORKER_CODE],
                            cwd=directory, env=environment, creationflags=flags))
            children.append(subprocess.Popen([node, str(vite), "--config", str(config), "--mode", "qa"],
                            cwd=ROOT / "frontend", env=environment, creationflags=flags))
            print("Disposable invite QA: http://127.0.0.1:5174", flush=True)
            print("Backend: 127.0.0.1:8001; no mail, AI, admin, Harness or real data.", flush=True)
            print("Fresh synthetic workspace: " + str(directory), flush=True)
            for username, password in QA_ACCOUNTS:
                print(f"SYNTHETIC ONLY username={username} password={password}", flush=True)
            while all(child.poll() is None for child in children):
                time.sleep(.5)
            return next((child.returncode for child in children if child.returncode is not None), 1)
        except KeyboardInterrupt:
            return 130
        finally:
            for child in reversed(children):
                stop_owned_process(child)


if __name__ == "__main__":
    raise SystemExit(main())
