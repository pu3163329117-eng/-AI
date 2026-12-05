from pathlib import Path
import sqlite3

import pytest

from backend.scripts.mobile_browser_qa import (
    HARNESS_TEMPLATES, ROOT, WORKER_CODE, main, prepared_workspace, safe_environment,
)


def test_environment_forces_isolation_and_discards_all_credentials(tmp_path):
    environment = safe_environment({
        "PATH": "public-runtime", "SystemRoot": "windows",
        "RESEND_API_KEY": "never-copy", "DEEPSEEK_API_KEY": "never-copy",
        "WENYAN_ENV": "production", "WENYAN_ACCESS_MODE": "invite",
        "WENYAN_DATABASE_URL": "sqlite:///real.db", "WENYAN_AI_ENABLED": "1",
        "WENYAN_ADMIN_ENABLED": "1", "WENYAN_COLLABORATION_ENABLED": "1",
        "WENYAN_COLLABORATION_REAL_CALLS_ENABLED": "1", "VERCEL": "1",
        "PYTHONPATH": "unsafe", "HTTPS_PROXY": "unsafe", "COS_SECRET_KEY": "never-copy",
    }, tmp_path)
    assert environment["PATH"] == "public-runtime"
    assert environment["SystemRoot"] == "windows"
    assert environment["WENYAN_ENV"] == "test"
    assert environment["WENYAN_ACCESS_MODE"] == "local"
    for name in ("WENYAN_AI_ENABLED", "WENYAN_ADMIN_ENABLED", "WENYAN_COLLABORATION_ENABLED",
                 "WENYAN_COLLABORATION_REAL_CALLS_ENABLED"):
        assert environment[name] == "0"
    for name in ("RESEND_API_KEY", "DEEPSEEK_API_KEY", "VERCEL", "PYTHONPATH", "HTTPS_PROXY", "COS_SECRET_KEY"):
        assert name not in environment
    assert environment["WENYAN_DATABASE_URL"] == "sqlite:///" + (tmp_path / "qa.db").as_posix()


def test_fresh_workspace_has_sources_but_no_env_or_existing_database(tmp_path):
    source = tmp_path / "source"
    (source / "backend" / "collaboration" / "harness_profile").mkdir(parents=True)
    (source / "backend" / "__init__.py").write_text("")
    (source / "backend" / "main.py").write_text("PUBLIC = True")
    (source / "backend" / ".env").write_text("PRIVATE=never-read")
    (source / "backend" / "private.db").write_bytes(b"original")
    for name in HARNESS_TEMPLATES:
        (source / "backend" / "collaboration" / "harness_profile" / name).write_text("public")
    with prepared_workspace(source_root=source, environ={}) as (first, environment):
        assert (first / "backend" / "main.py").read_text() == "PUBLIC = True"
        assert not (first / "backend" / ".env").exists()
        assert not (first / "backend" / "private.db").exists()
        database = Path(environment["WENYAN_DATABASE_URL"].removeprefix("sqlite:///"))
        assert not database.exists()
        db = sqlite3.connect(database)
        try:
            db.execute("CREATE TABLE qa_only (value TEXT)")
            db.commit()
        finally:
            db.close()
        with prepared_workspace(source_root=source, environ={}) as (second, second_environment):
            assert second != first
            assert not Path(second_environment["WENYAN_DATABASE_URL"].removeprefix("sqlite:///")).exists()
    assert not first.exists()
    assert (source / "backend" / "private.db").read_bytes() == b"original"
    assert (source / "backend" / ".env").read_text() == "PRIVATE=never-read"


def test_opt_in_required_and_worker_is_loopback_without_ai_overrides():
    with pytest.raises(SystemExit) as error:
        main([])
    assert error.value.code == 2
    assert "host='127.0.0.1', port=8001" in WORKER_CODE
    assert "http://127.0.0.1:5174" in WORKER_CODE
    assert "dependency_overrides" not in WORKER_CODE
    assert "MockTransport" not in WORKER_CODE
    assert "from backend.main import app" in WORKER_CODE


def test_real_source_selection_copies_only_public_backend(tmp_path):
    # Preparation only: no uvicorn, subprocess, key read, DB initialization or email.
    from backend.scripts.mobile_browser_qa import copy_public_sources
    count = copy_public_sources(ROOT, tmp_path)
    assert count > 50
    assert not (tmp_path / "backend" / ".env").exists()
    assert not (tmp_path / "data").exists()
    assert not (tmp_path / "backend" / "scripts").exists()
    for name in HARNESS_TEMPLATES:
        assert (tmp_path / "backend" / "collaboration" / "harness_profile" / name).is_file()
