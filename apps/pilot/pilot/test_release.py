"""Checks for the source package used by the confined station."""
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from deploy.stamp_release import stamp


@unittest.skipUnless(shutil.which("git"), "Git is required only on the deployment machine")
class ReleaseStampTests(unittest.TestCase):
    def test_clean_checkout_only(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder) / "source"
            pkg = root / "ligandry"
            pkg.mkdir(parents=True)
            (pkg / "core.py").write_bytes(b"example")
            (root / ".gitignore").write_text("ligandry/_build_info.json\nligandry/leftover.py\n")

            def git(*args):
                return subprocess.check_output(["git", "-C", str(root), "-c", "user.name=test",
                                                "-c", "user.email=test@example.org", *args], stderr=subprocess.STDOUT)

            git("init")
            git("add", ".")
            git("commit", "-m", "fixture")
            revision = git("rev-parse", "HEAD").decode().strip()
            with self.assertRaises(ValueError):
                stamp(root, revision)
            root = root.rename(root.parent / revision)
            digest = stamp(root, revision)
            self.assertEqual(digest, stamp(root, revision))
            pkg = root / "ligandry"
            info = json.loads((pkg / "_build_info.json").read_text())
            self.assertEqual((info["commit"], info["sha256"]), (revision, digest))
            (pkg / "leftover.py").write_bytes(b"ignored by git")
            with self.assertRaisesRegex(ValueError, "Packaged files"):
                stamp(root, revision)
            (pkg / "leftover.py").unlink()
            (pkg / "core.py").write_bytes(b"different")
            with self.assertRaisesRegex(ValueError, "tracked files"):
                stamp(root, revision)
