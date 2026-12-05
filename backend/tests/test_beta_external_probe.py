"""Synthetic-only probe tests: no network, environment, real DB or mailbox."""
from email.message import Message
from io import BytesIO
import json
from pathlib import Path
import urllib.error

import pytest
from backend.scripts.public_site import public_origin


@pytest.mark.parametrize("value", ["http://demo.test", "https://user:password@demo.test",
                                  "https://demo.test/?code=secret", "https://demo.test/#/account", "https://demo.test/a"])
def test_shared_entry_origin_rejects_private_url_parts(value):
    with pytest.raises(ValueError):
        public_origin(value)


def test_shared_entry_origin_keeps_https_host():
    assert public_origin("https://reading.example.test/") == "https://reading.example.test"

from backend.scripts import beta_external_probe as probe


class Response(BytesIO):
    def __init__(self, body=b'{"status":"ok","service":"wenyan-api","database":"sqlite"}', status=200, content_type="application/json", url=probe.TARGET):
        super().__init__(body)
        self.status, self.url = status, url
        self.headers = Message()
        self.headers["Content-Type"] = content_type

    def geturl(self):
        return self.url


class Opener:
    def __init__(self, response=None, error=None):
        self.response, self.error = response, error
        self.request = None

    def open(self, request, timeout):
        self.request, self.timeout = request, timeout
        if self.error:
            raise self.error
        return self.response


def test_success_is_readonly_public_and_bounded():
    opener = Opener(Response())
    report = probe.inspect(opener=opener)
    assert report["code"] == "HEALTHY"
    assert report["mail_sent"] is False and report["continuous_monitor"] is False
    assert opener.request.full_url == probe.TARGET
    assert opener.request.get_method() == "GET"
    assert opener.request.data is None
    assert "Authorization" not in opener.request.headers
    assert "Cookie" not in opener.request.headers
    assert opener.timeout == 10


@pytest.mark.parametrize("response,expected", [
    (Response(status=503), "HTTP_ERROR"),
    (Response(url="https://example.com/login"), "REDIRECT"),
    (Response(b"<html>login</html>", content_type="text/html"), "UNEXPECTED_CONTENT"),
    (Response(b"not-json"), "INVALID_JSON"),
    (Response(b"\xff"), "INVALID_JSON"),
    (Response(b"[]"), "SERVICE_MISMATCH"),
    (Response(b'{"status":"ok","service":"other","database":"sqlite"}'), "SERVICE_MISMATCH"),
    (Response(b'{"status":"down","service":"wenyan-api","database":"sqlite"}'), "SERVICE_MISMATCH"),
    (Response(b'{"status":"ok","service":"wenyan-api","database":"postgres"}'), "SERVICE_MISMATCH"),
    (Response(b"x" * (probe.MAX_BODY + 1)), "RESPONSE_TOO_LARGE"),
])
def test_unhealthy_response_never_records_body(response, expected):
    report = probe.inspect(opener=Opener(response))
    assert report["code"] == expected
    assert set(report) == {"format", "checked_at_utc", "target", "code", "http_status", "continuous_monitor", "mail_sent"}


@pytest.mark.parametrize("error,expected", [
    (urllib.error.HTTPError(probe.TARGET, 302, "PRIVATE_BODY", {}, None), "REDIRECT"),
    (urllib.error.HTTPError(probe.TARGET, 403, "PRIVATE_BODY", {}, None), "HTTP_ERROR"),
    (TimeoutError("PRIVATE_BODY"), "TIMEOUT"),
    (urllib.error.URLError(TimeoutError("PRIVATE_BODY")), "TIMEOUT"),
    (urllib.error.URLError("PRIVATE_BODY"), "NETWORK_ERROR"),
    (OSError("PRIVATE_BODY"), "NETWORK_ERROR"),
])
def test_error_redacted(error, expected):
    report = probe.inspect(opener=Opener(error=error))
    assert report["code"] == expected
    assert "PRIVATE_BODY" not in json.dumps(report)


def test_no_redirect_handler_and_proxy_inheritance(monkeypatch):
    captured = []
    def build(*handlers):
        captured.extend(handlers)
        return Opener(Response())
    monkeypatch.setattr(probe.urllib.request, "build_opener", build)
    assert probe.inspect()["code"] == "HEALTHY"
    assert captured[0].proxies == {}
    assert captured[1].redirect_request(None, None, 302, "", {}, "https://example.com") is None


def test_config_is_target_not_deployment_or_email_proof():
    path = Path(__file__).resolve().parents[2] / "deploy/beta/external-monitor.expected.json"
    config = json.loads(path.read_text())
    assert config["status"] == "configuration_target_not_activation_proof"
    assert config["monitor"]["url"] == probe.TARGET
    assert config["monitor"]["type"] == "Keyword"
    assert config["monthly_price"] == 0
    assert config["notifications"]["uses_application_resend_quota"] is False
    assert config["acceptance"]["submission_http_200_does_not_prove_activation"] is True
    assert config["confirmation_policy"]["multi_region_quorum"] is False
