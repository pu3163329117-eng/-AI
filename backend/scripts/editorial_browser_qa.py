"""Disposable, loopback-only LOCAL editorial QA; never an invitation deployment.

Reuses public-source copying, sanitized environment, port checks and process
cleanup from existing QA launchers. No .env, live database, mail or model access.
"""
from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
import time

from .experience_browser_qa import require_free_loopback_ports, stop_owned_process
from .mobile_browser_qa import ROOT, prepared_workspace

WORKER = """from pathlib import Path
assert not Path('backend/.env').exists() and not Path('qa.db').exists()
from backend.auth.settings import load_access_settings
settings = load_access_settings()
assert settings.mode == 'local' and not settings.production and settings.admin_enabled
from backend.db.init import init_db
init_db()
from backend.main import app
import uvicorn
uvicorn.run(app, host='127.0.0.1', port=8001, proxy_headers=False, access_log=False)
"""


def editorial_environment(base):
    environment = dict(base)
    environment.update(WENYAN_ACCESS_MODE='local', WENYAN_ADMIN_ENABLED='1',
                       WENYAN_AUTH_ORIGINS='http://127.0.0.1:5174',
                       VITE_API_ROOT='', VITE_BUILD_VERSION='synthetic-editorial-qa')
    return environment


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--serve', action='store_true', required=True)
    parser.parse_args(argv)
    require_free_loopback_ports()
    node = shutil.which('node')
    vite = ROOT / 'frontend/node_modules/vite/bin/vite.js'
    config = ROOT / 'frontend/vite.qa.config.ts'
    if not node or not vite.is_file() or not config.is_file():
        raise RuntimeError('QA_FRONTEND_RUNTIME_REQUIRED')
    with prepared_workspace() as (directory, base):
        environment = editorial_environment(base)
        children = []
        flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
        try:
            children.append(subprocess.Popen([sys.executable, '-c', WORKER], cwd=directory,
                                             env=environment, creationflags=flags))
            children.append(subprocess.Popen([node, str(vite), '--config', str(config), '--mode', 'qa'],
                                             cwd=ROOT / 'frontend', env=environment, creationflags=flags))
            print('LOCAL EDITORIAL QA ONLY: http://127.0.0.1:5174/#/admin', flush=True)
            print('Fresh synthetic workspace: ' + str(directory), flush=True)
            print('No production, invite authentication, mail, AI or existing database.', flush=True)
            while all(child.poll() is None for child in children):
                time.sleep(.5)
            return next((child.returncode for child in children if child.returncode is not None), 1)
        except KeyboardInterrupt:
            return 130
        finally:
            for child in reversed(children):
                stop_owned_process(child)


if __name__ == '__main__':
    raise SystemExit(main())
