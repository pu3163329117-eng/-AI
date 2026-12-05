"""Download only the three pinned DSH INT8 voice assets; never load a model.

Does not read DSH profiles, credentials, sessions, logs or learning databases.
Existing invalid files and filesystem links fail closed, with no overwrites.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import uuid


PACKAGE = Path(r"C:\Users\admin\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-experimental-speech-to-text-sensevoice")
DESTINATION = Path(r"C:\Users\admin\.dsh\speech-to-text\sensevoice")
MANIFEST_SHA = "d46d8e9dd0493725535997100bd2c1389fd3d0ddc5d2e2aefa5495a996d3f5d5"
ASSETS = (
    ("models/sensevoice-onnx/model.int8.onnx", "models", "int8"),
    ("models/sensevoice-onnx/tokens.txt", "tokens", None),
    ("models/silero/silero_vad.onnx", "vad", None),
)


def digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def reject_links(path):
    for component in (path, *path.parents):
        if component.is_symlink() or component.is_junction():
            raise RuntimeError("VOICE_ASSET_LINK_DENIED")


def plan():
    if os.name != "nt" or os.environ.get("DSH_HOME", "").strip():
        raise RuntimeError("DEFAULT_WINDOWS_DSH_HOME_REQUIRED")
    reject_links(PACKAGE)
    reject_links(DESTINATION)
    manifest = PACKAGE / "runtime" / "assets.json"
    reject_links(manifest)
    if digest(manifest) != MANIFEST_SHA:
        raise RuntimeError("PINNED_DSH_ASSET_MANIFEST_CHANGED")
    locked = json.loads(manifest.read_text(encoding="utf-8"))
    result = []
    for relative, section, key in ASSETS:
        asset = locked[section][key] if key else locked[section]
        target = DESTINATION / relative
        reject_links(target)
        if target.name != asset["name"] or not asset["url"].startswith("https://huggingface.co/csukuangfj/"):
            raise RuntimeError("VOICE_ASSET_SCOPE_DENIED")
        if target.exists() and (not target.is_file() or target.stat().st_size != asset["bytes"] or digest(target) != asset["sha256"]):
            raise RuntimeError("EXISTING_ASSET_INVALID_PRESERVED")
        result.append({**asset, "target": str(target), "already_present": target.exists()})
    return result


def segmented_download(curl, asset, partial, count):
    """Bounded, non-retrying byte ranges; preserve parts and verify full hash later."""
    width = (asset["bytes"] + count - 1) // count
    parts = []
    for index, start in enumerate(range(0, asset["bytes"], width)):
        end = min(asset["bytes"] - 1, start + width - 1)
        path = partial.with_name(partial.name + f".part-{index:03d}")
        reject_links(path)
        with path.open("xb"):
            pass
        parts.append((path, start, end))
    def transfer(part):
        path, start, end = part
        expected = end - start + 1
        result = subprocess.run([curl, "--disable", "--silent", "--show-error", "--fail", "--location",
            "--proto", "=https", "--proto-redir", "=https", "--connect-timeout", "20", "--max-time", "1200",
            "--max-filesize", str(expected), "--retry", "0", "--range", f"{start}-{end}",
            "--write-out", "%{http_code}", "--output", str(path), asset["url"]], capture_output=True, timeout=1210)
        reject_links(path)
        if result.returncode or result.stdout.strip() != b"206" or path.stat().st_size != expected:
            raise RuntimeError("VOICE_RANGE_RESPONSE_INVALID_NO_RETRY")
    with ThreadPoolExecutor(max_workers=count) as pool:
        list(pool.map(transfer, parts))
    with partial.open("wb") as output:
        for path, _, _ in parts:
            reject_links(path)
            with path.open("rb") as source:
                shutil.copyfileobj(source, output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--download", action="store_true")
    parser.add_argument("--approved-mirror", action="store_true", help="Explicitly approved continuation; original evidence must exist")
    parser.add_argument("--segments", type=int, choices=(1, 16), default=1)
    args = parser.parse_args()
    if args.segments != 1 and not (args.download and args.approved_mirror):
        raise RuntimeError("SEGMENTED_DOWNLOAD_REQUIRES_APPROVED_MIRROR")
    assets = plan()
    if not args.download:
        print(json.dumps({"status": "PREFLIGHT", "bytes": sum(item["bytes"] for item in assets), "assets": assets}, ensure_ascii=False))
        return
    # No private configuration, .curlrc, credentials or inference API is used.
    curl = shutil.which("curl.exe")
    if not curl or shutil.disk_usage(DESTINATION.anchor).free < 1_000_000_000:
        raise RuntimeError("CURL_OR_DISK_SPACE_UNAVAILABLE")
    report_dir = Path(__file__).resolve().parents[2] / "output" / "dsh-voice-assets-20261129"
    reject_links(report_dir)
    report_dir.mkdir(parents=True, exist_ok=True)
    original_evidence = None
    if args.approved_mirror:
        original_report = report_dir / "result.json"
        original_marker = report_dir / "download-started.json"
        reject_links(original_report)
        reject_links(original_marker)
        raw = original_report.read_bytes()
        original = json.loads(raw)
        if (original["status"] != "FAILED_NO_RETRY" or original["manifest_sha256"] != MANIFEST_SHA
                or json.loads(original_marker.read_bytes())["manifest_sha256"] != MANIFEST_SHA):
            raise RuntimeError("MIRROR_REQUIRES_PRESERVED_FAILED_DOWNLOAD")
        original_evidence = {"report_sha256": hashlib.sha256(raw).hexdigest(), "marker_sha256": digest(original_marker)}
        if args.segments != 1:
            for name in ("mirror-result.json", "mirror-started.json"):
                previous = report_dir / name
                reject_links(previous)
                content = previous.read_bytes()
                entry = json.loads(content)
                if entry["manifest_sha256"] != MANIFEST_SHA or (name == "mirror-result.json" and entry["status"] != "FAILED_NO_RETRY"):
                    raise RuntimeError("SEGMENTED_MIRROR_EVIDENCE_MISMATCH")
                original_evidence[name + "_sha256"] = hashlib.sha256(content).hexdigest()
        assets = [{**asset, "url": asset["url"].replace("https://huggingface.co/", "https://hf-mirror.com/", 1)} for asset in assets]
    stem = "mirror-segmented" if args.segments != 1 else "mirror" if args.approved_mirror else "download"
    marker = report_dir / f"{stem}-started.json"
    with marker.open("x", encoding="utf-8") as output:
        json.dump({"manifest_sha256": MANIFEST_SHA, "assets": assets, "original_evidence": original_evidence,
                   "segments": args.segments}, output, ensure_ascii=False, indent=2)
    report = {"status": "DOWNLOADING", "manifest_sha256": MANIFEST_SHA, "model_loaded": False,
              "recording_started": False, "inference_calls": 0, "assets": [],
              "source": "hf-mirror.com" if args.approved_mirror else "huggingface.co", "original_evidence": original_evidence,
              "segments": args.segments}
    report_file = report_dir / (f"{stem}-result.json" if args.approved_mirror else "result.json")
    def save():
        temporary = report_file.with_suffix(".tmp")
        temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(report_file)
    try:
        save()
        for asset in assets:
            target = Path(asset["target"])
            reject_links(target)
            if not asset["already_present"]:
                target.parent.mkdir(parents=True, exist_ok=True)
                partial = target.with_name(target.name + "." + str(uuid.uuid4()) + ".partial")
                report["active_asset"] = {"name": target.name, "partial": str(partial), "expected_bytes": asset["bytes"]}
                save()
                # Exclusive reservation of our own partial file, never a user file.
                with partial.open("xb"):
                    pass
                if args.segments != 1 and target.name == "model.int8.onnx":
                    segmented_download(curl, asset, partial, args.segments)
                else:
                    completed = subprocess.run([curl, "--disable", "--silent", "--show-error", "--fail", "--location",
                        "--proto", "=https", "--proto-redir", "=https", "--connect-timeout", "20", "--max-time", "1200",
                        "--max-filesize", str(asset["bytes"]), "--retry", "0", "--output", str(partial), asset["url"]], capture_output=True, timeout=1210)
                    if completed.returncode:
                        # Retain this exact partial as evidence, never delete or retry.
                        raise RuntimeError("VOICE_ASSET_DOWNLOAD_FAILED_NO_RETRY")
                reject_links(partial)
                if partial.stat().st_size != asset["bytes"] or digest(partial) != asset["sha256"]:
                    raise RuntimeError("VOICE_ASSET_SIZE_OR_HASH_MISMATCH")
                reject_links(target)
                if target.exists():
                    raise RuntimeError("VOICE_ASSET_TARGET_APPEARED_PRESERVED")
                # Windows rename refuses an existing target, unlike replace().
                partial.rename(target)
            if target.stat().st_size != asset["bytes"] or digest(target) != asset["sha256"]:
                raise RuntimeError("VOICE_ASSET_FINAL_CHECK_FAILED")
            report["assets"].append({"path": str(target), "bytes": asset["bytes"], "sha256": asset["sha256"],
                                     "status": "REUSED_VERIFIED" if asset["already_present"] else "DOWNLOADED_VERIFIED"})
            report.pop("active_asset", None)
            save()
        report["status"] = "PASS_DOWNLOAD_ONLY"
    except Exception as error:
        report.update(status="FAILED_NO_RETRY", error_type=type(error).__name__)
    finally:
        save()
    print(json.dumps({"status": report["status"], "assets_verified": len(report["assets"]), "report": str(report_file)}))
    if report["status"] != "PASS_DOWNLOAD_ONLY":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
