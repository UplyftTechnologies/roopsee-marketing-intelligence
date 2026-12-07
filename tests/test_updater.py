"""The Update button against a throwaway git remote (no network; the real repository is never touched).

Run:  .venv\\Scripts\\python -m unittest tests.test_updater -v
"""
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from mi import updater


def git(where, *args):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", *args], cwd=where, check=True, capture_output=True)


class Updating(unittest.TestCase):
    def setUp(self):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, ignore_errors=True)
        origin, self.dev, self.here = tmp / "origin.git", tmp / "dev", tmp / "here"
        git(tmp, "init", "--bare", "-b", "main", str(origin))
        git(tmp, "clone", str(origin), str(self.dev))
        self.push("one")
        git(tmp, "clone", str(origin), str(self.here))
        (self.here / "dashboard" / "node_modules").mkdir(parents=True)  # nothing to install
        for p in (patch.object(updater, "ROOT", self.here), patch.dict(updater.STATE, {"running": False, "error": None})):
            p.start()
            self.addCleanup(p.stop)

    def push(self, text):
        (self.dev / "code.txt").write_text(text, encoding="utf-8")
        git(self.dev, "add", "code.txt")
        git(self.dev, "commit", "-m", text)
        git(self.dev, "push", "origin", "HEAD:main")

    def code(self):
        return (self.here / "code.txt").read_text(encoding="utf-8")

    def test_sees_a_newer_version_and_pulls_it(self):
        self.assertEqual(updater.status(check=True)["behind"], 0)
        self.push("two")
        now = updater.status(check=True)
        self.assertEqual((now["behind"], now["blocked"]), (1, None))
        with patch.object(updater, "_build"):
            self.assertTrue(updater.update())
        self.assertEqual(self.code(), "two")

    def test_own_code_changes_are_never_overwritten(self):
        self.push("two")
        (self.here / "code.txt").write_text("mine", encoding="utf-8")
        self.assertIn("code.txt", updater.status(check=True)["blocked"])

    def test_a_failed_build_keeps_the_old_version(self):
        self.push("two")
        with patch.object(updater, "_build", side_effect=RuntimeError("boom")):
            self.assertFalse(updater.update())
        self.assertEqual(self.code(), "one")
        self.assertIn("boom", updater.STATE["error"])


if __name__ == "__main__":
    unittest.main()
