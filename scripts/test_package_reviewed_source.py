import hashlib
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path


class SourceZipTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.work = Path(temporary.name)
        self.repo = self.work / "repo"
        scripts = self.repo / "scripts"
        scripts.mkdir(parents=True)
        for name in ("sec_eng_diff_guard.py", "package_reviewed_source.py"):
            shutil.copyfile(Path(__file__).with_name(name), scripts / name)
        self.git("init", "-q")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.invalid")
        self.git("config", "core.autocrlf", "false")
        (self.repo / "README.md").write_bytes("文言\n".encode())
        self.git("add", "README.md", "scripts")
        self.git("commit", "-qm", "fixture")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo)

    def bundle(self, name, check=True):
        return subprocess.run([sys.executable, "scripts/package_reviewed_source.py", str(self.work / name)],
                              cwd=self.repo, capture_output=True, check=check)

    def test_zip_is_repeatable_and_contains_only_committed_bytes(self):
        (self.repo / "README.md").write_bytes(b"later draft")
        (self.repo / "scratch.txt").write_bytes(b"untracked")
        self.bundle("first.zip")
        self.bundle("second.zip")
        first = self.work / "first.zip"
        self.assertEqual(hashlib.sha256(first.read_bytes()).digest(),
                         hashlib.sha256((self.work / "second.zip").read_bytes()).digest())
        with zipfile.ZipFile(first) as archive:
            commit = self.git("rev-parse", "HEAD").strip()
            self.assertEqual(archive.comment, commit)
            self.assertEqual(len(archive.namelist()), 3)
            self.assertEqual(archive.read(f"wenyan-{commit[:12].decode()}/README.md"), "文言\n".encode())
        self.assertNotEqual(self.bundle("first.zip", check=False).returncode, 0)

    def test_tracked_private_or_unclassified_paths_block_packaging(self):
        for index, name in enumerate(("backend/.env", "scratch.txt")):
            with self.subTest(name=name):
                path = self.repo / name
                path.parent.mkdir(exist_ok=True)
                path.write_bytes(b"synthetic")
                self.git("add", "-f", name)
                self.git("commit", "-qm", "fixture only")
                destination = f"blocked-{index}.zip"
                self.assertNotEqual(self.bundle(destination, check=False).returncode, 0)
                self.assertFalse((self.work / destination).exists())
                self.git("rm", name)
                self.git("commit", "-qm", "remove fixture")
