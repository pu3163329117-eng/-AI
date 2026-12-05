"""Opt-in, disposable loopback student UI QA; never a production deployment.

Run from a fresh terminal: python -m backend.scripts.mobile_browser_qa --serve
Use a frontend on 127.0.0.1:5174 with VITE_API_ROOT=http://127.0.0.1:8001.
Only public Python sources/templates are copied, so backend/.env is not loaded.
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
SOURCE_DIRECTORIES = ("ai", "auth", "collaboration", "db", "domain")
HARNESS_TEMPLATES = ("package.json", "cordis.patch.yml", "pnpm-workspace.yaml")
PROCESS_ENVIRONMENT = frozenset({
    "PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "USERPROFILE",
    "LOCALAPPDATA", "APPDATA", "PROGRAMDATA", "PROGRAMFILES", "VIRTUAL_ENV",
    "PATHEXT", "COMSPEC", "LANG", "LC_ALL",
})

WORKER_CODE = """from pathlib import Path
assert not Path('backend/.env').exists(), 'QA_ENV_FILE_FORBIDDEN'
from backend.main import app
from fastapi.middleware.cors import CORSMiddleware
app.add_middleware(CORSMiddleware,
    allow_origins=['http://127.0.0.1:5174'],
    allow_methods=['GET', 'POST', 'OPTIONS'], allow_headers=['*'])
import uvicorn
uvicorn.run(app, host='127.0.0.1', port=8001,
            proxy_headers=False, access_log=False)
"""


def safe_environment(source: dict[str, str], directory: Path) -> dict[str, str]:
    # Do not inherit arbitrary provider secrets, Python import paths or proxies.
    inherited = dict(source)
    inherited.pop("RESEND_API_KEY", None)
    inherited.pop("DEEPSEEK_API_KEY", None)
    environment = {key: value for key, value in inherited.items()
                   if key.upper() in PROCESS_ENVIRONMENT}
    environment.update({
        "WENYAN_ENV": "test", "WENYAN_ACCESS_MODE": "local",
        "WENYAN_ADMIN_ENABLED": "0", "WENYAN_AI_ENABLED": "0",
        "WENYAN_AI_DATA_POLICY": "synthetic_only",
        "WENYAN_COLLABORATION_ENABLED": "0",
        "WENYAN_COLLABORATION_REAL_CALLS_ENABLED": "0",
        "WENYAN_ASSESSMENT_ENABLED": "1",
        "WENYAN_AUTH_EMAIL_PROVIDER": "mock",
        "WENYAN_DATABASE_URL": "sqlite:///" + (directory / "qa.db").as_posix(),
        "PYTHONDONTWRITEBYTECODE": "1",
    })
    return environment


def _regular(path: Path) -> None:
    for ancestor in (path, *path.parents):
        if ancestor.is_symlink() or (hasattr(ancestor, "is_junction") and ancestor.is_junction()):
            raise ValueError("QA_SOURCE_LINK_FORBIDDEN")
    if not path.is_file():
        raise ValueError("QA_SOURCE_FILE_REQUIRED")


def copy_public_sources(source_root: Path, destination: Path) -> int:
    backend = source_root / "backend"
    files = list(backend.glob("*.py"))
    for name in SOURCE_DIRECTORIES:
        files.extend(path for path in (backend / name).rglob("*.py")
                     if not any(part in {"tests", "__pycache__", "harness_profile"}
                                or part.startswith(".") for part in path.relative_to(backend).parts))
    files.extend(backend / "collaboration" / "harness_profile" / name for name in HARNESS_TEMPLATES)
    for path in files:
        _regular(path)
        target = destination / path.relative_to(source_root)
        target.parent.mkdir(parents=True, exist_ok=True)
        # Never overwrite a file, even in our newly-created workspace.
        with path.open("rb") as source, target.open("xb") as output:
            shutil.copyfileobj(source, output)
    if not (destination / "backend" / "main.py").is_file():
        raise ValueError("QA_MAIN_REQUIRED")
    return len(files)


@contextmanager
def prepared_workspace(*, source_root: Path = ROOT, environ=None):
    output = source_root / "output"
    output.mkdir(exist_ok=True)
    if output.is_symlink() or (hasattr(output, "is_junction") and output.is_junction()):
        raise ValueError("QA_OUTPUT_LINK_FORBIDDEN")
    # Cleanup can only touch this exact fresh directory owned by this context.
    with TemporaryDirectory(prefix="wenyan-mobile-qa-", dir=output) as fresh:
        directory = Path(fresh).resolve()
        copy_public_sources(source_root, directory)
        environment = safe_environment(dict(os.environ) if environ is None else environ, directory)
        if (directory / "qa.db").exists() or (directory / "backend" / ".env").exists():
            raise ValueError("QA_WORKSPACE_NOT_FRESH")
        yield directory, environment


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serve", action="store_true", required=True,
                        help="Explicitly start only the disposable loopback QA server")
    parser.parse_args(argv)
    with prepared_workspace() as (directory, environment):
        print("Disposable student QA: http://127.0.0.1:8001; no mail, model, admin or production data.", flush=True)
        child = subprocess.Popen([sys.executable, "-c", WORKER_CODE],
                                 cwd=directory, env=environment)
        try:
            return child.wait()
        except KeyboardInterrupt:
            return 130
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=5)


if __name__ == "__main__":
    raise SystemExit(main())
