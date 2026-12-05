"""Parse an operator-provided site origin without copying URL credentials."""
import re
from urllib.parse import urlsplit


def public_origin(value: str) -> str:
    p = urlsplit(value)
    if (p.scheme != "https" or not p.hostname or not re.fullmatch(r"[A-Za-z0-9.-]+", p.hostname)
            or p.username is not None or p.password is not None or p.port == 0
            or p.path not in {"", "/"} or p.query or p.fragment or any(c.isspace() for c in value)):
        raise ValueError("Expected an HTTPS origin without an account, path, query or fragment")
    return "https://" + p.hostname + (f":{p.port}" if p.port is not None else "")
