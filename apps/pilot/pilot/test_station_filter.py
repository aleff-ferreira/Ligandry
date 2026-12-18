"""Cold starts must tolerate an unreadable loader cache, never a missing filter."""
import errno
import socket
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch


def check_confined_process():
    from landlock import FSAccess as FS, Ruleset

    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    import station_filter

    # A stricter version of the service's Landlock domain. Replacing its
    # permitted cache file leaves the new one unreadable to every child.
    access = Ruleset()
    access.allow("/usr", sys.prefix, rules=FS.READ_FILE | FS.READ_DIR | FS.EXECUTE)
    access.apply()
    try:
        Path("/etc/ld.so.cache").read_bytes()
    except (PermissionError, FileNotFoundError):
        pass
    else:
        raise AssertionError("Loader cache visible during test")
    station_filter.install()

    def blocked(call):
        try:
            call()
        except PermissionError as exc:
            if exc.errno == errno.EPERM:
                return
            raise
        raise AssertionError("Station filter missing")

    with socket.socket(socket.AF_UNIX) as local:
        blocked(lambda: local.connect("/nonexistent-ligandry-test.sock"))
    blocked(lambda: socket.socket(socket.AF_INET))
    blocked(lambda: socket.socket(socket.AF_INET6))
    channel, peer = socket.socketpair()
    with channel, peer:
        channel.sendall(b"ready")
        if peer.recv(5) != b"ready":
            raise AssertionError("Local channel unavailable")


@unittest.skipUnless(sys.platform == "linux", "Linux hosted process")
class StationFilterTests(unittest.TestCase):
    def test_cold_start_without_loader_cache(self):
        from landlock import landlock_abi_version

        if landlock_abi_version() < 5:
            self.skipTest("Landlock ABI 5 required for a hosted station")
        # The real filter and filesystem rules must affect this subprocess only.
        result = subprocess.run([sys.executable, "-IB", __file__], capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_filter_errors_abort_startup_and_release_the_context(self):
        import station_filter

        for failure in ("seccomp_syscall_resolve_name", "seccomp_rule_add_array", "seccomp_load"):
            with self.subTest(failure=failure):
                lib = Mock()
                lib.seccomp_init.return_value = 1
                lib.seccomp_syscall_resolve_name.return_value = 2
                lib.seccomp_rule_add_array.return_value = 0
                getattr(lib, failure).return_value = -1
                with patch.object(station_filter, "_library", return_value=lib), self.assertRaises(RuntimeError):
                    station_filter.install()
                lib.seccomp_release.assert_called_once_with(1)
                if failure != "seccomp_load":
                    lib.seccomp_load.assert_not_called()

    def test_missing_library_or_context_never_starts_a_station(self):
        import station_filter

        with patch.object(station_filter, "_library", side_effect=OSError()), self.assertRaises(OSError):
            station_filter.install()
        with patch.object(station_filter, "_library") as library, self.assertRaises(RuntimeError):
            library.return_value.seccomp_init.return_value = None
            station_filter.install()


if __name__ == "__main__":
    check_confined_process()
