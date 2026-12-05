"""One-shot public acceptance probe, NOT a continuously running monitor.

No application/.env imports, API tokens, account identifiers, cookies or DB access.
The persistent outside-host scheduler and notifications belong to UptimeRobot.
The command checks the health path on the supplied HTTPS origin. Redirects and
proxy inheritance are off.
"""
from __future__ import annotations

from datetime import datetime, timezone
import json
import argparse
import socket
import urllib.error
import urllib.request
try:
    from .public_site import public_origin
except ImportError:
    from public_site import public_origin


TARGET = "https://beta.example.invalid/api/health"
MAX_BODY = 8192
TIMEOUT_SECONDS = 10


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def inspect(*, opener=None, target=TARGET) -> dict:
    """Return bounded non-sensitive evidence, never a response or exception body."""
    opener = opener or urllib.request.build_opener(
        urllib.request.ProxyHandler({}), _NoRedirect()
    )
    code, http_status = "NETWORK_ERROR", None
    request = urllib.request.Request(target, method="GET", headers={
        "User-Agent": "Wenyan-Public-Acceptance/1.0",
        "Accept": "application/json",
        "Cache-Control": "no-cache",
    })
    try:
        with opener.open(request, timeout=TIMEOUT_SECONDS) as response:
            http_status = response.status
            if response.geturl() != target:
                code = "REDIRECT"
            elif http_status != 200:
                code = "HTTP_ERROR"
            elif response.headers.get_content_type() != "application/json":
                code = "UNEXPECTED_CONTENT"
            else:
                body = response.read(MAX_BODY + 1)
                if len(body) > MAX_BODY:
                    code = "RESPONSE_TOO_LARGE"
                else:
                    try:
                        value = json.loads(body)
                    except (ValueError, UnicodeError, RecursionError):
                        code = "INVALID_JSON"
                    else:
                        code = "HEALTHY" if (
                            isinstance(value, dict) and
                            value.get("status") == "ok" and
                            value.get("service") == "wenyan-api" and
                            value.get("database") == "sqlite"
                        ) else "SERVICE_MISMATCH"
    except urllib.error.HTTPError as error:
        http_status = error.code
        code = "REDIRECT" if 300 <= error.code < 400 else "HTTP_ERROR"
    except (TimeoutError, socket.timeout):
        code = "TIMEOUT"
    except urllib.error.URLError as error:
        code = "TIMEOUT" if isinstance(error.reason, (TimeoutError, socket.timeout)) else "NETWORK_ERROR"
    except (OSError, ValueError):
        code = "NETWORK_ERROR"
    return {
        "format": "wenyan-public-probe-v1",
        "checked_at_utc": datetime.now(timezone.utc).isoformat(),
        "target": target,
        "code": code,
        "http_status": http_status,
        "continuous_monitor": False,
        "mail_sent": False,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", required=True, type=public_origin, help="Public HTTPS site origin")
    args = parser.parse_args()
    report = inspect(target=args.origin + "/api/health")
    print(json.dumps(report, sort_keys=True))
    return 0 if report["code"] == "HEALTHY" else 1


if __name__ == "__main__":
    raise SystemExit(main())
