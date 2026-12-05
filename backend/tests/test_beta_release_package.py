"""Minimal whitelist and static override checks; no app imports or live data."""
import importlib.util
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "deploy" / "beta" / "build_release.py"
spec = importlib.util.spec_from_file_location("beta_release_packager", SCRIPT)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


@pytest.fixture
def tree(tmp_path):
    root = tmp_path / "source"
    for path in ("backend", "deploy/beta", "frontend/dist", "backend/collaboration/harness_profile", "backend/scripts"):
        (root / path).mkdir(parents=True, exist_ok=True)
    for name in release.HARNESS_TEMPLATES:
        (root / "backend/collaboration/harness_profile" / name).write_text("{}")
    (root / "backend/requirements.txt").write_text("synthetic==1")
    (root / "backend/main.py").write_text("# synthetic only")
    (root / "frontend/dist/index.html").write_text("old-build-must-stay")
    (root / "backend/scripts/beta_offsite_backup.py").write_text("# ops")
    (root / "backend/scripts/beta_ops_health.py").write_text("# ops")
    (root / "backend/scripts/beta_support.py").write_text("# private support CLI")
    for name in release.DEPLOY_EXTRA_FILES:
        (root / "deploy/beta" / name).write_text("public-example-only")
    (root / "backend/.env").write_text("synthetic-secret-do-not-package")
    (root / "backend/private.db").write_text("synthetic-rows-do-not-package")
    (root / "deploy/beta/offsite.env").write_text("synthetic-secret-do-not-package")
    (root / "deploy/beta/identity.txt").write_text("synthetic-secret-do-not-package")
    override = tmp_path / "reviewed-dist"
    override.mkdir()
    (override / "index.html").write_text("approved-new-build")
    return root, override, tmp_path / "release.tar.gz"


def test_override_maps_into_dist_leaves_old_build_and_excludes_secrets(tree):
    root, override, destination = tree
    release.build(destination, root=root, frontend_dist=override)
    with tarfile.open(destination) as archive:
        manifest = json.load(archive.extractfile("release-manifest.json"))
        assert archive.extractfile("frontend/dist/index.html").read() == b"approved-new-build"
        assert {"backend/scripts/beta_ops_health.py", "backend/scripts/beta_offsite_backup.py", "backend/scripts/beta_support.py"} <= set(manifest["files"])
        assert {"deploy/beta/" + name for name in release.DEPLOY_EXTRA_FILES} <= set(manifest["files"])
        assert all("reviewed-dist" not in name for name in archive.getnames())
        assert not any(name.endswith((".db", "/.env", "/offsite.env", "/identity.txt")) for name in archive.getnames())
    assert (root / "frontend/dist/index.html").read_text() == "old-build-must-stay"


def test_unsafe_static_file_rejected_before_archive(tree):
    root, override, destination = tree
    (override / "private.env").write_text("synthetic-secret")
    with pytest.raises(ValueError, match="UNREVIEWED_STATIC_FILE"):
        release.build(destination, root=root, frontend_dist=override)
    assert not destination.exists()


def test_existing_archive_is_never_overwritten(tree):
    root, override, destination = tree
    destination.write_bytes(b"keep-existing")
    with pytest.raises(ValueError, match="ALREADY_EXISTS"):
        release.build(destination, root=root, frontend_dist=override)
    assert destination.read_bytes() == b"keep-existing"


def test_static_directory_symlink_rejected(tree):
    root, override, destination = tree
    link = override.parent / "symlink-dist"
    try:
        link.symlink_to(override, target_is_directory=True)
    except OSError:
        pytest.skip("Windows symlink privilege unavailable")
    with pytest.raises(ValueError, match="NON_REGULAR_RELEASE_FILE"):
        release.build(destination, root=root, frontend_dist=link)


def _validate_with_real_installer(archive_path, destination):
    # Run only the exact archive-validation Python block, never the shell's
    # root-only installation, package manager, service or environment operations.
    script = SCRIPT.with_name("install-release.sh").read_text(encoding="utf-8")
    validator = script.split("<<'PY'\n", 1)[1].split("\nPY\n", 1)[0]
    return subprocess.run([sys.executable, "-c", validator, str(archive_path), str(destination), "beta.example.test"],
                          capture_output=True, text=True, timeout=10)


def _single_file_archive(path, name):
    payload = b"public-synthetic-example-only"
    manifest = {"schema": 1, "domain": "beta.example.test", "files": {
        name: {"sha256": hashlib.sha256(payload).hexdigest(), "size": len(payload)}}}
    with tarfile.open(path, "w:gz") as archive:
        for entry_name, data in ((name, payload), ("release-manifest.json", json.dumps(manifest).encode())):
            member = tarfile.TarInfo(entry_name)
            member.size = len(data)
            archive.addfile(member, io.BytesIO(data))


@pytest.mark.parametrize("name", sorted(release.DEPLOY_EXTRA_FILES))
def test_real_installer_accepts_only_named_public_operational_examples(tmp_path, name):
    archive = tmp_path / "synthetic.tar.gz"
    _single_file_archive(archive, "deploy/beta/" + name)
    target = tmp_path / "new-extraction"
    target.mkdir()
    result = _validate_with_real_installer(archive, target)
    assert result.returncode == 0, result.stderr
    assert (target / "deploy/beta" / name).is_file()


@pytest.mark.parametrize("name", ["offsite.env", "private.env.example", "credentials.txt", "identity.txt", "private.json", "user.db"])
def test_real_installer_rejects_other_env_text_identity_and_database_files(tmp_path, name):
    archive = tmp_path / "synthetic.tar.gz"
    _single_file_archive(archive, "deploy/beta/" + name)
    target = tmp_path / "new-extraction"
    target.mkdir()
    result = _validate_with_real_installer(archive, target)
    assert result.returncode != 0
    assert "NON_ALLOWLIST_FILE" in result.stderr
    assert not (target / "deploy/beta" / name).exists()
