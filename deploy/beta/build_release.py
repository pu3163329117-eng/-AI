"""Build a deployment archive from an explicit source allowlist, without data or secrets."""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
from pathlib import Path
import tarfile

ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIRS = ("ai", "auth", "collaboration", "db", "domain")
SCRIPTS = ("__init__.py", "beta_accounts.py", "beta_backup.py", "beta_preflight.py", "beta_capacity_probe.py",
           "beta_offsite_backup.py", "beta_ops_health.py", "beta_support.py")
HARNESS_TEMPLATES = ("package.json", "cordis.patch.yml", "pnpm-workspace.yaml")
STATIC_SUFFIXES = {".html", ".js", ".css", ".svg", ".png", ".jpg", ".jpeg", ".webp", ".ico", ".woff", ".woff2"}
DEPLOY_EXTRA_FILES = {"beta.env.example", "offsite.env.example", "wenyan-beta-ops-health.env.example",
                      "wenyan-beta-ops-onfailure.conf.example", "requirements-offsite.txt"}


def _static_root(root: Path, frontend_dist: Path | None) -> Path:
    path = Path(frontend_dist) if frontend_dist is not None else root / "frontend" / "dist"
    path = path.absolute()
    for item in (path, *path.parents):
        if item.is_symlink() or (hasattr(item, "is_junction") and item.is_junction()):
            raise ValueError("NON_REGULAR_RELEASE_FILE")
    return path.resolve()


def selected_files(root: Path, frontend_dist: Path | None = None) -> list[Path]:
    root = root.resolve()
    files = list((root / "backend").glob("*.py"))
    for directory in BACKEND_DIRS:
        files.extend(path for path in (root / "backend" / directory).rglob("*.py")
                     if not any(part in {"__pycache__", "tests", "harness_profile"} or part.startswith(".") for part in path.relative_to(root).parts))
    files.extend(root / "backend" / "scripts" / name for name in SCRIPTS if (root / "backend" / "scripts" / name).is_file())
    # runtime.py reads these public, reviewed templates at import time even with Harness disabled.
    files.extend(root / "backend" / "collaboration" / "harness_profile" / name for name in HARNESS_TEMPLATES)
    files.append(root / "backend" / "requirements.txt")
    files.extend(path for path in (root / "deploy" / "beta").iterdir()
                 if path.is_file() and (path.suffix in {".sh", ".conf", ".service", ".timer", ".py"}
                                        or path.name in DEPLOY_EXTRA_FILES))
    static_root = _static_root(root, frontend_dist)
    if not (static_root / "index.html").is_file():
        raise ValueError("FRONTEND_BUILD_REQUIRED")
    for path in static_root.rglob("*"):
        if path.is_file():
            if path.suffix.lower() not in STATIC_SUFFIXES or any(part.startswith(".") for part in path.relative_to(static_root).parts):
                raise ValueError("UNREVIEWED_STATIC_FILE")
            files.append(path)
    for path in files:
        for ancestor in (path, *path.parents):
            if ancestor.is_symlink() or (hasattr(ancestor, "is_junction") and ancestor.is_junction()):
                raise ValueError("NON_REGULAR_RELEASE_FILE")
        if not path.is_file() or not (root in path.resolve().parents or static_root in path.resolve().parents):
            raise ValueError("NON_REGULAR_RELEASE_FILE")
    return sorted(set(files), key=lambda path: str(path))


def build(destination: Path, *, root: Path = ROOT, frontend_dist: Path | None = None, domain: str = "beta.example.test") -> dict:
    if not re.fullmatch(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", domain):
        raise ValueError("INVALID_RELEASE_DOMAIN")
    root = root.resolve()
    static_root = _static_root(root, frontend_dist)
    if destination.exists():
        raise ValueError("RELEASE_ARCHIVE_ALREADY_EXISTS")
    destination.parent.mkdir(parents=True, exist_ok=True)
    manifest = {"schema": 1, "domain": domain, "contains_user_data": False, "files": {}}
    payloads = {}
    for path in selected_files(root, frontend_dist):
        name = ("frontend/dist/" + path.relative_to(static_root).as_posix()
                if static_root in path.parents else path.relative_to(root).as_posix())
        if name in payloads:
            raise ValueError("DUPLICATE_RELEASE_MEMBER")
        payload = path.read_bytes()
        if path.suffix == ".sh":
            payload = payload.replace(b"\r\n", b"\n")
        payloads[name] = payload
        manifest["files"][name] = {"sha256": hashlib.sha256(payload).hexdigest(), "size": len(payload)}
    payloads["release-manifest.json"] = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode()
    with destination.open("xb") as stream, tarfile.open(fileobj=stream, mode="w:gz") as archive:
        for name, payload in payloads.items():
            info = tarfile.TarInfo(name)
            info.size, info.mtime, info.uid, info.gid = len(payload), 0, 0, 0
            info.mode = 0o755 if name.endswith(".sh") else 0o644
            archive.addfile(info, io.BytesIO(payload))
    return {"archive": str(destination.resolve()), "sha256": hashlib.sha256(destination.read_bytes()).hexdigest(),
            "files": len(manifest["files"]), "bytes": destination.stat().st_size, "domain": manifest["domain"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--frontend-dist", type=Path, help="Use a reviewed static build without modifying frontend/dist")
    parser.add_argument("--domain", required=True, help="Intended site hostname without scheme or path")
    args = parser.parse_args()
    print(json.dumps(build(args.output, frontend_dist=args.frontend_dist, domain=args.domain), ensure_ascii=False, indent=2))
