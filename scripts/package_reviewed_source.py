"""Package a committed source tree reproducibly using only its Git objects."""
import argparse
import hashlib
import os
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile, ZipInfo

from sec_eng_diff_guard import classify


def package(destination: Path) -> tuple[str, int, str]:
    root = Path(__file__).resolve().parents[1]
    destination = destination.resolve()
    if destination.is_relative_to(root) or destination.exists():
        raise ValueError("Choose a new ZIP file outside this checkout")

    def git(*args: str) -> bytes:
        return subprocess.check_output(["git", *args], cwd=root)

    commit = git("rev-parse", "--verify", "HEAD^{commit}").decode("ascii").strip()
    entries = git("ls-tree", "-rz", commit).split(b"\0")
    objects = []
    for entry in filter(None, entries):
        meta, raw_path = entry.split(b"\t", 1)
        mode, kind, oid = meta.split()
        name = raw_path.decode("utf8")
        scope = classify(name)
        if (kind != b"blob" or mode not in (b"100644", b"100755") or scope == "private"
                or (scope == "outside-scope" and name not in {".gitignore", "DEPLOYMENT.md"})
                or "\\" in name or ":" in name or name.startswith("/") or ".." in name.split("/")):
            raise ValueError(f"Unsupported or private entry: {name}")
        objects.append((name, mode, oid))
    contents = subprocess.run(["git", "cat-file", "--batch"], cwd=root, check=True,
                              input=b"".join(oid + b"\n" for _, _, oid in objects),
                              stdout=subprocess.PIPE).stdout
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as tmp:
        partial = Path(tmp.name)
    try:
        position = 0
        with ZipFile(partial, "w", compression=ZIP_STORED) as archive:
            archive.comment = commit.encode("ascii")
            for name, mode, oid in objects:
                end = contents.index(b"\n", position)
                actual_oid, kind, size = contents[position:end].split()
                if (actual_oid, kind) != (oid, b"blob"):
                    raise ValueError("Object identity mismatch")
                position = end + 1 + int(size)
                if contents[position:position+1] != b"\n":
                    raise ValueError("Incomplete Git object")
                info = ZipInfo(f"wenyan-{commit[:12]}/{name}", (1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = int(mode, 8) << 16
                archive.writestr(info, contents[end+1:position])
                position += 1
        if position != len(contents):
            raise ValueError("Unexpected trailing Git output")
        digest = hashlib.sha256(partial.read_bytes()).hexdigest()
        os.link(partial, destination)
    finally:
        partial.unlink(missing_ok=True)
    return commit, len(objects), digest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    sha, count, digest = package(parser.parse_args().destination)
    print(f"commit={sha} files={count} zip_sha256={digest}")
