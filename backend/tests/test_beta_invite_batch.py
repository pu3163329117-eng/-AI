from datetime import datetime, timedelta, timezone
import hashlib
import json
from uuid import uuid4

import pytest

from backend.scripts import beta_invite_batch as batch

NOW = datetime(2026, 10, 18, 0, 0, tzinfo=timezone.utc)


def manifest():
    return {"format": batch.FORMAT, "batch_id": str(uuid4()), "count": 30,
            "expires_at": "2026-10-25T00:00:00Z",
            "invites": [{"id": str(uuid4()), "role": "learner",
                         "token_hash": hashlib.sha256(f"synthetic-{index}".encode()).hexdigest()}
                        for index in range(30)]}


def test_valid_and_small_upper_clock_tolerance():
    value = manifest()
    assert batch.validate_manifest(value, now=NOW) is value
    batch.validate_manifest(value, now=NOW - timedelta(seconds=120))
    with pytest.raises(batch.InviteBatchError):
        batch.validate_manifest(value, now=NOW - timedelta(seconds=121))


@pytest.mark.parametrize("change", [
    lambda x: x.update(token="secret"),
    lambda x: x.update(count=29),
    lambda x: x.update(count=True),
    lambda x: x["invites"].pop(),
    lambda x: x.update(batch_id="not-uuid"),
    lambda x: x.update(expires_at="2026-10-25T00:00:00+00:00"),
    lambda x: x.update(expires_at="2026-10-17T23:59:59Z"),
    lambda x: x.update(expires_at="2026-10-26T00:00:00Z"),
    lambda x: x["invites"][0].update(role="admin"),
    lambda x: x["invites"][0].update(token="secret"),
    lambda x: x["invites"][0].update(token_hash="A" * 64),
    lambda x: x["invites"][0].update(token_hash="g" * 64),
    lambda x: x["invites"][0].update(id=x["batch_id"]),
    lambda x: x["invites"][1].update(id=x["invites"][0]["id"]),
    lambda x: x["invites"][1].update(token_hash=x["invites"][0]["token_hash"]),
    lambda x: x["invites"].__setitem__(0, "wrong-type"),
])
def test_bad_manifest_rejected_without_echo(change):
    value = manifest()
    change(value)
    with pytest.raises(batch.InviteBatchError) as error:
        batch.validate_manifest(value, now=NOW)
    assert "secret" not in str(error.value)


def test_prepare_only_synthetic_output_and_old_files_untouched(tmp_path, monkeypatch, capsys):
    parent = tmp_path / "private"
    parent.mkdir(mode=0o700)
    untouched = parent / "old.txt"
    untouched.write_text("keep")
    sequence = iter(f"SYNTHETIC-TOKEN-{index:02d}" for index in range(30))
    sizes = []
    def synthetic(size):
        sizes.append(size)
        return next(sequence)
    monkeypatch.setattr(batch.secrets, "token_urlsafe", synthetic)
    result = batch.prepare(parent, private_parent_confirmed=True, now=NOW, _project=tmp_path / "repo")
    assert sizes == [32] * 30
    assert result["count"] == 30
    assert untouched.read_text() == "keep"
    markdown = batch.Path(result["private_markdown"]).read_text(encoding="utf-8")
    value = json.loads(batch.Path(result["registration_manifest"]).read_text(encoding="utf-8"))
    batch.validate_manifest(value, now=NOW)
    for index, row in enumerate(value["invites"]):
        token = f"SYNTHETIC-TOKEN-{index:02d}"
        assert token in markdown
        assert row["token_hash"] == hashlib.sha256(token.encode("utf-8")).hexdigest()
        assert token not in json.dumps(value)
        assert token not in json.dumps(result)
    assert capsys.readouterr().out == ""


def test_confirmation_project_relative_and_existing_refused(tmp_path, monkeypatch):
    parent = tmp_path / "private"
    parent.mkdir(mode=0o700)
    with pytest.raises(batch.InviteBatchError):
        batch.prepare(parent)
    with pytest.raises(batch.InviteBatchError):
        batch.prepare(batch.Path("relative"), private_parent_confirmed=True)
    with pytest.raises(batch.InviteBatchError):
        batch.prepare(parent, private_parent_confirmed=True, _project=tmp_path)
    fixed_id = uuid4()
    (parent / ("batch-" + str(fixed_id))).mkdir()
    monkeypatch.setattr(batch.uuid, "uuid4", lambda: fixed_id)
    with pytest.raises(batch.InviteBatchError):
        batch.prepare(parent, private_parent_confirmed=True, now=NOW, _project=tmp_path / "repo")
    target = parent / "existing.txt"
    target.write_text("keep")
    with pytest.raises(FileExistsError):
        batch._exclusive(target)
    assert target.read_text() == "keep"


def test_linked_parent_refused_before_token_generation(tmp_path, monkeypatch):
    parent = tmp_path / "private"
    parent.mkdir(mode=0o700)
    original = batch.Path.is_symlink
    monkeypatch.setattr(batch.Path, "is_symlink", lambda self: self == parent or original(self))
    def forbidden(_size):
        pytest.fail("unsafe path must fail before generating tokens")
    monkeypatch.setattr(batch.secrets, "token_urlsafe", forbidden)
    with pytest.raises(batch.InviteBatchError, match="BATCH_LINK_FORBIDDEN"):
        batch.prepare(parent, private_parent_confirmed=True, now=NOW, _project=tmp_path / "repo")


def test_import_has_no_database_env_network_dependencies():
    import ast
    source = batch.Path(batch.__file__).read_text(encoding="utf-8")
    names = [node.module for node in ast.walk(ast.parse(source)) if isinstance(node, ast.ImportFrom)]
    assert not any(name and (name.startswith("backend.auth") or name.startswith("backend.db")) for name in names)
    assert "os.environ" not in source
    assert "requests" not in source
    assert "urllib" not in source
