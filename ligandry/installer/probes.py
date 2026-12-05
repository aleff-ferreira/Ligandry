"""Facts that are slow or environment-bound and are measured on demand by the preflight (UX_SPEC SETUP.CHECK).

`detect()` is cheap and runs on every request; these probes contact the network, initialise CUDA, write a test file
or call sudo, so the preflight asks for them explicitly. The host simulator (`ligandry._testing`) supplies the same
interface from a fixture, which is how every host state of 3.7 is exercised on one machine (3.12).
"""

from __future__ import annotations

import json
import os
import tempfile
import time
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

from .. import settings
from ..runtime import CudaProbe, cudart_probe
from ..system import SystemInfo, localhost_proxied, measure_speed, probe_hosts, sudo_state
from .download import UV_URL, UV_VERSION, settings_opener, uv_triple

RATE_LIMIT_URL = "https://api.github.com/rate_limit"           # documented as not counted against the quota [N]


class HostProbes:
    """The real probes. Each method returns plain data with no side effects beyond the measurement itself."""

    def __init__(self, system: SystemInfo):
        self.system = system

    def network(self, hosts: List[str], timeout: float = 3.0) -> Dict[str, Dict[str, Any]]:
        """One request per host, through the proxy and with the certificate file of Settings, Network (the environment's, when none is set)."""
        network = settings.effective()["network"]
        return probe_hosts(hosts, timeout, proxy=settings.proxy_url(with_credentials=True), ca_file=network.get("ca_file"), no_proxy=network.get("no_proxy"))

    def speed(self) -> Optional[float]:
        """Bytes per second from a ranged download of at most 2 MB of a release file, capped at 3 s."""
        try:
            url = UV_URL.format(version=UV_VERSION, triple=uv_triple(self.system))
        except Exception:        # noqa: BLE001  an unsupported triple has no speed probe; the plan says "estimate"
            return None
        return measure_speed(url)

    def sudo(self) -> str:
        return sudo_state()

    def cudart(self, prefix: Path) -> CudaProbe:
        return cudart_probe(prefix)

    def writable(self, path: Path) -> bool:
        probe = Path(path)
        while not probe.exists() and probe != probe.parent:
            probe = probe.parent
        if not os.access(probe, os.W_OK):
            return False
        try:
            with tempfile.NamedTemporaryFile(dir=probe, prefix=".ligandry-write-test", delete=True):
                return True
        except OSError:
            return False

    def github_rate_limit(self, timeout: float = 3.0) -> Optional[Dict[str, Any]]:
        try:
            req = urllib.request.Request(RATE_LIMIT_URL, headers={"User-Agent": "ligandry"})
            with settings_opener(req, timeout=timeout) as resp:                       # through the proxy and the certificate file of Settings, Network
                core = json.load(resp)["resources"]["core"]
            return {"limit": core["limit"], "remaining": core["remaining"], "reset": core["reset"],
                    "reset_in_s": max(0, int(core["reset"] - time.time()))}
        except Exception:        # noqa: BLE001  the quota is informational
            return None

    def localhost_proxied(self) -> bool:
        return localhost_proxied()

    def pending_restart(self) -> bool:
        """Ubuntu writes /var/run/reboot-required after a driver or kernel update (UX_SPEC S36)."""
        return os.path.exists("/var/run/reboot-required")


def current_probes(system: SystemInfo) -> HostProbes:
    """Real probes, or the fixture's when `LIGANDRY_SIMULATE_HOST` is set (lazy import, UX_SPEC SEC-9)."""
    fixture = os.environ.get("LIGANDRY_SIMULATE_HOST")
    if fixture:
        from .._testing.simulate import simulated_probes
        return simulated_probes(fixture, system)
    return HostProbes(system)
