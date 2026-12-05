"""Bind legacy integration tests before collection, never to the running DB.

Individual modules setting an environment variable after another module has
imported backend.main cannot change its already-created engine.  A temporary
*file* database is intentional: a few legacy modules dispose the shared engine,
which destroys an in-memory SQLite database and makes later modules fail with
misleading ``no such table`` errors.  The file contains synthetic test data
only, lives under the ignored output tree, and is removed when pytest exits.
Tests with their own isolated dependency overrides remain unchanged.
"""
import atexit
import os
from pathlib import Path
import shutil
import tempfile

_output = Path(__file__).resolve().parents[2] / 'output' / 'test-runs'
_output.mkdir(parents=True, exist_ok=True)
_workspace = Path(tempfile.mkdtemp(prefix='pytest-shared-', dir=_output))
atexit.register(shutil.rmtree, _workspace, ignore_errors=True)
_url = 'sqlite:///' + (_workspace / 'shared.db').as_posix()
os.environ['WENYAN_DATABASE_URL'] = _url

from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402
import backend.db.session as database  # noqa: E402

database.engine.dispose()
database.engine = create_engine(_url, connect_args={'check_same_thread': False, 'timeout': 15})
database.SessionLocal = sessionmaker(bind=database.engine, autocommit=False, autoflush=False, expire_on_commit=False)
