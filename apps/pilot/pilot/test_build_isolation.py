"""The gateway and station must both allow supervisor builds and deny user executables."""
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


def sandbox(root):
    from landlock import FSAccess as FS, Ruleset

    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from deploy.isolate import allow_builds

    state = root / "state"
    builds = state / "cabs-builds"
    user = state / "workspaces" / "0"
    read = FS.READ_FILE | FS.READ_DIR
    write = read | FS.WRITE_FILE | FS.MAKE_DIR | FS.MAKE_REG | FS.TRUNCATE
    system = ("/usr", sys.prefix)
    outer = Ruleset()
    outer.allow(*system, rules=read | FS.EXECUTE)
    outer.allow(state, rules=write)
    allow_builds(outer, root / "runtime", state)
    outer.apply()
    # An ordinary executable stands in for the trusted compiler's output.
    # A second, byte-identical file represents a tester-controlled upload.
    for folder in (builds, user):
        shutil.copyfile("/usr/bin/true", folder / "probe")
        (folder / "probe").chmod(0o700)
    account = Ruleset()
    account.allow(*system, rules=read | FS.EXECUTE)
    account.allow(builds, rules=read | FS.EXECUTE)
    account.allow(user, rules=write)
    account.apply()

    subprocess.run([builds / "probe"], check=True)
    (user / "result").write_text("ok")
    for forbidden in (lambda: subprocess.run([user / "probe"], check=True),
                      lambda: (builds / "probe").write_bytes(b"changed"),
                      lambda: (builds / "other").write_bytes(b"new")):
        try:
            forbidden()
        except PermissionError:
            continue
        raise AssertionError("Unexpected station access")


@unittest.skipUnless(sys.platform == "linux", "Linux hosted process")
class BuildIsolationTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.runtime = self.root / "runtime"
        self.state = self.root / "state"
        self.builds = self.state / "cabs-builds"
        self.user = self.state / "workspaces" / "0"
        self.user.mkdir(parents=True)

    def installed(self):
        for rel in ("envs/cabs-flex-build/bin/gfortran", "components/cabs-flex/CABSflex_standalone/CABS/data/data0.dat"):
            path = self.runtime / rel
            path.parent.mkdir(parents=True)
            path.touch()

    def test_absent_component_creates_no_executable_area(self):
        from deploy.isolate import cabs_environment

        self.assertEqual(cabs_environment(self.runtime, self.state), {})
        self.assertFalse(self.builds.exists())

    def test_reject_shared_or_redirected_builds(self):
        from deploy.isolate import cabs_environment

        self.installed()
        self.builds.symlink_to(self.user)
        with self.assertRaises(ValueError):
            cabs_environment(self.runtime, self.state)
        self.builds.unlink()
        self.builds.mkdir()
        self.builds.chmod(0o770)
        with self.assertRaises(ValueError):
            cabs_environment(self.runtime, self.state)

    def test_only_the_supervisor_can_supply_executables(self):
        from landlock import landlock_abi_version

        if landlock_abi_version() < 5:
            self.skipTest("Landlock ABI 5 required for a hosted station")
        self.installed()
        proc = subprocess.run([sys.executable, "-IB", __file__, str(self.root)], capture_output=True, text=True, timeout=15)
        self.assertEqual(proc.returncode, 0, proc.stderr)


class WorkstationCheckTests(unittest.IsolatedAsyncioTestCase):
    async def test_preexisting_files_survive_check_and_collision(self):
        from unittest.mock import AsyncMock, patch

        from django.test import override_settings
        import check_cabs

        with tempfile.TemporaryDirectory() as tmp, override_settings(STATE=Path(tmp)), \
                patch.object(check_cabs, "say"), patch.object(check_cabs, "check", new_callable=AsyncMock) as check:
            home, ipc = (Path(tmp) / name / "0" for name in ("workspaces", "sockets"))
            ipc.mkdir(parents=True)
            marker = ipc / "keep"
            marker.write_text("original")
            self.assertEqual(await check_cabs.main(), 1)
            check.assert_not_called()
            self.assertEqual(marker.read_text(), "original")
            self.assertFalse(home.exists())
            marker.unlink()
            ipc.rmdir()
            check.return_value = 0
            self.assertEqual(await check_cabs.main(), 0)
            check.assert_awaited_once()
            self.assertFalse(ipc.exists())
            self.assertFalse(home.exists())


if __name__ == "__main__":
    sandbox(Path(sys.argv[1]))
