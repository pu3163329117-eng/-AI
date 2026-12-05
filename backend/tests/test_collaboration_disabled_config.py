"""Disabled cloud deployments do not parse machine-specific Harness settings."""
from __future__ import annotations

import importlib

import pytest

from backend.collaboration import config


@pytest.mark.parametrize("switch", [None, "0", "false", "off"])
def test_disabled_collaboration_skips_all_runtime_path_parsing(monkeypatch, switch):
    def forbidden(*_args, **_kwargs):
        pytest.fail("disabled collaboration must not parse a runtime path")

    monkeypatch.setattr(config, "_path", forbidden)
    env = {
        "WENYAN_COLLABORATION_DSH_BIN": r"C:\developer-machine\dsh\bin.js",
        "WENYAN_COLLABORATION_DSH_HOME": "invalid-relative-path",
        "WENYAN_COLLABORATION_WORKSPACE": "invalid-relative-path",
        "WENYAN_COLLABORATION_BUDGET_POLICY_PATH": "invalid-relative-path",
        "WENYAN_COLLABORATION_REAL_CALLS_ENABLED": "unused-invalid-switch",
        "WENYAN_COLLABORATION_MAX_TOKENS": "unused-invalid-number",
    }
    if switch is not None:
        env["WENYAN_COLLABORATION_ENABLED"] = switch
    settings = config.load_settings(env)
    assert not settings.enabled
    assert not settings.real_calls_enabled
    assert settings.token == ""


def test_disabled_controller_starts_without_database_or_worker(monkeypatch):
    controller_module = importlib.import_module("backend.collaboration.controller")
    monkeypatch.setenv("WENYAN_COLLABORATION_ENABLED", "0")
    monkeypatch.setenv("WENYAN_COLLABORATION_DSH_BIN", "invalid-relative-path")

    def forbidden(*_args, **_kwargs):
        pytest.fail("disabled collaboration must not create a database or worker")

    monkeypatch.setattr(controller_module, "create_collaboration_database", forbidden)
    monkeypatch.setattr(controller_module, "CollaborationWorker", forbidden)
    instance = controller_module.CollaborationController()
    instance.startup()
    assert instance.settings is not None and not instance.settings.enabled
    assert instance.engine is None and instance.service is None and instance.worker is None
    instance.shutdown()


def test_invalid_enable_switch_still_fails_closed():
    with pytest.raises(ValueError, match="WENYAN_COLLABORATION_ENABLED_INVALID"):
        config.load_settings({"WENYAN_COLLABORATION_ENABLED": "enable-maybe"})


def test_enabled_collaboration_still_rejects_relative_runtime_path():
    with pytest.raises(ValueError, match="WENYAN_COLLABORATION_DSH_BIN_INVALID"):
        config.load_settings({
            "WENYAN_COLLABORATION_ENABLED": "1",
            "WENYAN_COLLABORATION_DSH_BIN": "invalid-relative-path",
        })
