"""Pure narrow support capability tests; synthetic identities, no database."""
from types import SimpleNamespace

import pytest
from fastapi import HTTPException, Request, Response

from backend import support_admin_access as access


CASE = "11111111-2222-4333-8444-555555555555"


def request(method="GET", path=access.PREFIX):
    value = Request({"type": "http", "method": method, "path": path, "headers": [], "scheme": "http", "server": ("testserver", 80)})
    value.state.auth_user_id = "synthetic-owner"
    value.state.auth_role = "admin"
    return value


def user(**changes):
    return SimpleNamespace(**{"id": "synthetic-owner", "email": "owner@demo.test",
                              "role": "admin", "disabled": False, **changes})


@pytest.fixture
def enabled(monkeypatch):
    monkeypatch.setenv("WENYAN_SUPPORT_ADMIN_ENABLED", "true")
    monkeypatch.setenv("WENYAN_SUPPORT_OWNER_EMAIL", "owner@demo.test")
    return SimpleNamespace(mode="invite", admin_enabled=False)


@pytest.mark.parametrize("value,wanted", [("true", True), ("TRUE", True), ("1", True), ("on", True),
    ("false", False), ("FALSE", False), ("0", False), ("off", False)])
def test_strict_boolean(value, wanted):
    assert access.support_enabled({"WENYAN_SUPPORT_ADMIN_ENABLED": value}) is wanted
    assert access.support_enabled({}) is False


@pytest.mark.parametrize("value", ["", " true ", "yes", "enabled", "2", None, True, 1])
def test_invalid_flags_do_not_fall_back_to_teaching_admin(value):
    with pytest.raises(ValueError, match="^SUPPORT_ACCESS_CONFIGURATION_INVALID$"):
        access.support_enabled({"WENYAN_SUPPORT_ADMIN_ENABLED": value})


@pytest.mark.parametrize("method,path", [("GET", access.PREFIX), ("GET", access.PREFIX + "/" + CASE),
    ("POST", access.PREFIX + "/" + CASE + "/status"), ("POST", access.PREFIX + "/" + CASE + "/reply")])
def test_exact_four_actions(method, path):
    assert access.is_support_route(method, path)


@pytest.mark.parametrize("method,path", [("HEAD", access.PREFIX), ("POST", access.PREFIX), ("DELETE", access.PREFIX + "/" + CASE),
    ("GET", access.PREFIX + "/"), ("GET", access.PREFIX + "/" + CASE + "/status"),
    ("GET", access.PREFIX + "/" + CASE + "/reply"), ("POST", access.PREFIX + "/" + CASE),
    ("GET", access.PREFIX + "/{feedback_id}"), ("GET", access.PREFIX + "/" + CASE.replace("-", "")),
    ("GET", access.PREFIX + "/" + "FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF"),
    ("GET", "/api/v1/admin/knowledge/annotations"), ("GET", access.PREFIX + "-extra"),
    ("POST", access.PREFIX + "/" + CASE + "/status/extra")])
def test_nearby_and_unknown_routes_fail_closed(method, path, enabled):
    assert not access.is_support_route(method, path)
    with pytest.raises(HTTPException) as raised:
        access.authorize_support(request(method, path), settings=enabled, user=user())
    assert raised.value.status_code == 404 and raised.value.detail == {"code": "SUPPORT_ROUTE_UNAVAILABLE"}


def test_owner_only_capability_and_router_state_recheck(enabled):
    owner = user()
    assert access.support_available(owner, enabled)
    value = request()
    response = Response()
    access.authorize_support(value, response, enabled, user=owner)
    assert response.headers["cache-control"] == "no-store" and value.state.auth_support_admin is True
    access.authorize_support(value, settings=enabled)  # Redundant router check.
    assert enabled.admin_enabled is False  # No broad teaching-admin mutation.


@pytest.mark.parametrize("changes", [{"email": "other@example.invalid"}, {"email": "OWNER@demo.test"},
    {"email": None}, {"role": "learner"}, {"disabled": True}, {"disabled": None}])
def test_other_admins_or_unverified_state_do_not_get_owner_capability(enabled, changes):
    assert not access.support_available(user(**changes), enabled)
    value = request()
    with pytest.raises(HTTPException) as raised:
        access.authorize_support(value, settings=enabled, user=user(**changes))
    assert raised.value.status_code == 403 and raised.value.detail == {"code": "SUPPORT_ADMIN_REQUIRED"}
    assert value.state.auth_support_admin is False


def test_identity_mismatch_cannot_inherit_stale_true_state(enabled):
    value = request()
    value.state.auth_support_admin = True
    with pytest.raises(HTTPException):
        access.authorize_support(value, settings=enabled, user=user(id="different-synthetic-id"))
    assert value.state.auth_support_admin is False


def test_router_missing_live_global_state_cannot_infer_identity_from_cookie(enabled):
    value = request()
    with pytest.raises(HTTPException) as raised:
        access.authorize_support(value, settings=enabled)
    assert raised.value.status_code == 403 and raised.value.detail == {"code": "SUPPORT_ADMIN_REQUIRED"}
    value.state.auth_user_id = None
    with pytest.raises(HTTPException) as raised:
        access.authorize_support(value, settings=enabled)
    assert raised.value.status_code == 401


def test_learner_local_anonymous_and_disabled_remain_closed(enabled, monkeypatch):
    value = request()
    value.state.auth_role = "learner"
    with pytest.raises(HTTPException) as raised:
        access.authorize_support(value, settings=enabled)
    assert raised.value.detail == {"code": "ADMIN_REQUIRED"}
    enabled.mode = "local"
    assert not access.support_available(user(), enabled)
    with pytest.raises(HTTPException) as raised:
        access.authorize_support(request(), settings=enabled, user=user())
    assert raised.value.status_code == 401
    enabled.mode = "invite"
    monkeypatch.delenv("WENYAN_SUPPORT_ADMIN_ENABLED")
    assert not access.support_available(user(), enabled)
    with pytest.raises(HTTPException) as raised:
        access.authorize_support(request(), settings=enabled, user=user())
    assert raised.value.status_code == 404 and raised.value.detail == {"code": "ADMIN_DISABLED"}


def test_configuration_error_safe_code_and_recheck_after_flag_revocation(enabled, monkeypatch):
    value = request()
    access.authorize_support(value, settings=enabled, user=user())
    monkeypatch.setenv("WENYAN_SUPPORT_ADMIN_ENABLED", "false")
    with pytest.raises(HTTPException) as raised:
        access.authorize_support(value, settings=enabled)
    assert raised.value.status_code == 404
    monkeypatch.setenv("WENYAN_SUPPORT_ADMIN_ENABLED", "private-invalid-value")
    with pytest.raises(HTTPException) as raised:
        access.authorize_support(value, settings=enabled)
    assert raised.value.detail == {"code": "ACCESS_CONFIGURATION_INVALID"}
    assert raised.value.headers == {"Cache-Control": "no-store"}
    # A bad support-only setting closes the capability on a learner session.
    # The protected admin endpoint above still reports its configuration error.
    assert access.support_available(None, enabled) is False
