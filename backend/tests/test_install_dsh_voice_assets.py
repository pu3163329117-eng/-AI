"""Synthetic local files and fake curl only; no personal DSH data or network."""
import hashlib
import json
from pathlib import Path
import shutil
from types import SimpleNamespace

import pytest

from backend.scripts import install_dsh_voice_assets as install


@pytest.fixture
def voice_files(tmp_path, monkeypatch):
    root = tmp_path
    # Model the supported platform only inside the installer.  Never change
    # the process-wide os.name (pathlib and pytest retain their native paths).
    monkeypatch.setattr(install, "os", SimpleNamespace(name="nt", environ={}))
    package = root / "package"
    (package / "runtime").mkdir(parents=True)
    payloads = {name: ("synthetic-" + name).encode() for name in ("model.int8.onnx", "tokens.txt", "silero_vad.onnx")}
    def entry(name):
        data = payloads[name]
        return {"name": name, "url": "https://huggingface.co/csukuangfj/synthetic/resolve/fixed/" + name,
                "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
    manifest = {"models": {"int8": entry("model.int8.onnx")}, "tokens": entry("tokens.txt"), "vad": entry("silero_vad.onnx")}
    raw = json.dumps(manifest).encode()
    (package / "runtime" / "assets.json").write_bytes(raw)
    monkeypatch.setattr(install, "PACKAGE", package)
    monkeypatch.setattr(install, "DESTINATION", root / "cache")
    monkeypatch.setattr(install, "MANIFEST_SHA", hashlib.sha256(raw).hexdigest())
    monkeypatch.setattr(install, "__file__", str(root / "backend" / "scripts" / "installer.py"))
    calls = []
    def fake_curl(args, **kwargs):
        assert args[1] == "--disable" and args[args.index("--retry") + 1] == "0"
        assert "--max-filesize" in args and kwargs["timeout"] == 1210
        target = Path(args[args.index("--output") + 1])
        assert target.resolve().is_relative_to(root)
        target.write_bytes(payloads[args[-1].rsplit("/", 1)[1]])
        calls.append(args)
        return SimpleNamespace(returncode=0)
    monkeypatch.setattr(install, "subprocess", SimpleNamespace(run=fake_curl))
    monkeypatch.setattr(install, "shutil", SimpleNamespace(
        which=lambda _: "synthetic-curl.exe",
        disk_usage=lambda _: SimpleNamespace(free=2_000_000_000),
        copyfileobj=shutil.copyfileobj,
    ))
    return root, payloads, calls


def test_preflight_does_not_download_or_create_cache(voice_files, monkeypatch):
    _, _, calls = voice_files
    monkeypatch.setattr("sys.argv", ["installer"])
    install.main()
    assert calls == [] and not install.DESTINATION.exists()


def test_fixed_three_assets_only_and_no_second_execution(voice_files, monkeypatch):
    root, _, calls = voice_files
    monkeypatch.setattr("sys.argv", ["installer", "--download"])
    install.main()
    assert len(calls) == 3
    report = json.loads((root / "output" / "dsh-voice-assets-20261129" / "result.json").read_text(encoding="utf-8"))
    assert report["status"] == "PASS_DOWNLOAD_ONLY" and report["inference_calls"] == 0
    assert report["model_loaded"] is False and report["recording_started"] is False
    with pytest.raises(FileExistsError):
        install.main()
    assert len(calls) == 3


def test_existing_bad_resource_is_preserved(voice_files):
    target = install.DESTINATION / install.ASSETS[0][0]
    target.parent.mkdir(parents=True)
    target.write_bytes(b"preexisting-user-file")
    with pytest.raises(RuntimeError, match="EXISTING_ASSET_INVALID_PRESERVED"):
        install.plan()
    assert target.read_bytes() == b"preexisting-user-file"


def test_manifest_change_fails_before_download(voice_files):
    (install.PACKAGE / "runtime" / "assets.json").write_text("{}")
    with pytest.raises(RuntimeError, match="MANIFEST_CHANGED"):
        install.plan()


def test_custom_home_refuses_default_destination(voice_files, monkeypatch):
    monkeypatch.setitem(install.os.environ, "DSH_HOME", "synthetic-custom-home")
    with pytest.raises(RuntimeError, match="DEFAULT_WINDOWS_DSH_HOME_REQUIRED"):
        install.plan()


def test_unsupported_platform_refuses_before_access_or_download(voice_files, monkeypatch):
    _, _, calls = voice_files
    monkeypatch.setattr(install.os, "name", "posix")
    monkeypatch.setattr(install, "reject_links", lambda _: pytest.fail("unexpected filesystem access"))
    with pytest.raises(RuntimeError, match="DEFAULT_WINDOWS_DSH_HOME_REQUIRED"):
        install.plan()
    assert calls == [] and not install.DESTINATION.exists()


def test_invalid_download_never_publishes_or_retries(voice_files, monkeypatch):
    root, _, calls = voice_files
    def corrupt(args, **_):
        calls.append(args)
        Path(args[args.index("--output") + 1]).write_bytes(b"corrupt")
        return SimpleNamespace(returncode=0)
    monkeypatch.setattr(install.subprocess, "run", corrupt)
    monkeypatch.setattr("sys.argv", ["installer", "--download"])
    with pytest.raises(SystemExit) as ended:
        install.main()
    assert ended.value.code == 1 and len(calls) == 1
    assert not (install.DESTINATION / install.ASSETS[0][0]).exists()
    report = json.loads((root / "output" / "dsh-voice-assets-20261129" / "result.json").read_text(encoding="utf-8"))
    assert report["status"] == "FAILED_NO_RETRY" and Path(report["active_asset"]["partial"]).exists()


def test_explicit_mirror_continuation_preserves_original_evidence(voice_files, monkeypatch):
    root, _, calls = voice_files
    good = install.subprocess.run
    def failed(args, **_):
        calls.append(args)
        Path(args[args.index("--output") + 1]).write_bytes(b"original-partial")
        return SimpleNamespace(returncode=1)
    monkeypatch.setattr(install.subprocess, "run", failed)
    monkeypatch.setattr("sys.argv", ["installer", "--download"])
    with pytest.raises(SystemExit):
        install.main()
    directory = root / "output" / "dsh-voice-assets-20261129"
    old_report = (directory / "result.json").read_bytes()
    old_marker = (directory / "download-started.json").read_bytes()
    partial = Path(json.loads(old_report)["active_asset"]["partial"])
    monkeypatch.setattr(install.subprocess, "run", good)
    monkeypatch.setattr("sys.argv", ["installer", "--download", "--approved-mirror"])
    install.main()
    assert all(args[-1].startswith("https://hf-mirror.com/") for args in calls[1:])
    assert (directory / "result.json").read_bytes() == old_report
    assert (directory / "download-started.json").read_bytes() == old_marker
    assert partial.read_bytes() == b"original-partial"
    assert json.loads((directory / "mirror-result.json").read_text(encoding="utf-8"))["status"] == "PASS_DOWNLOAD_ONLY"
    with pytest.raises(FileExistsError):
        install.main()
    assert len(calls) == 4


def test_mirror_cannot_skip_original_evidence(voice_files, monkeypatch):
    monkeypatch.setattr("sys.argv", ["installer", "--download", "--approved-mirror"])
    with pytest.raises(FileNotFoundError):
        install.main()
    assert voice_files[2] == []


def test_segmented_download_enforces_exact_ranges_and_reassembles(voice_files, monkeypatch):
    root, _, _ = voice_files
    data = b"synthetic-range-resource" * 8
    def ranged(args, **_):
        start, end = map(int, args[args.index("--range") + 1].split("-"))
        Path(args[args.index("--output") + 1]).write_bytes(data[start:end + 1])
        return SimpleNamespace(returncode=0, stdout=b"206")
    monkeypatch.setattr(install.subprocess, "run", ranged)
    partial = root / "own.partial"
    partial.touch()
    install.segmented_download("synthetic", {"bytes": len(data), "url": "https://hf-mirror.com/synthetic"}, partial, 16)
    assert partial.read_bytes() == data


def test_segmented_download_rejects_ignored_range(voice_files, monkeypatch):
    root, _, _ = voice_files
    def ignored(args, **_):
        Path(args[args.index("--output") + 1]).write_bytes(b"x")
        return SimpleNamespace(returncode=0, stdout=b"200")
    monkeypatch.setattr(install.subprocess, "run", ignored)
    partial = root / "own.partial"
    partial.touch()
    with pytest.raises(RuntimeError, match="RANGE_RESPONSE_INVALID"):
        install.segmented_download("synthetic", {"bytes": 16, "url": "https://hf-mirror.com/synthetic"}, partial, 16)
    assert partial.read_bytes() == b""
