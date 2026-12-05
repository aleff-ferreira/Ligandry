"""What the API may send to another computer (UX_SPEC 7.4, L10; API_CONTRACT 5.1).

Settings, Privacy lists every feature that contacts a host and promises it sends nothing else; Settings, Network has Work
offline, a proxy, a list of hosts that skip it and a certificate file. The page used to be the only thing that listened:
a script, the CLI or another tab reached the PDB, AlphaFold DB or PubChem whatever the switches said. A route that opens a
connection to a host asks ``require`` first, so the refusal is the server's (409 ``E_OFFLINE``, before anything is sent),
and opens it with ``open_url``, so the proxy and the certificate file apply. ``tests/test_fx_b9_settings.py`` lists every
module that opens a connection and the Privacy feature it belongs to.
"""

from __future__ import annotations

import ssl
import urllib.request
from pathlib import Path
from typing import Any, Optional
from urllib.parse import urlsplit

from .. import settings
from ..messages import load
from .errors import Fix, LigandryError


def require(feature: str, *, to: Optional[str] = None) -> None:
    """Refuse with 409 ``E_OFFLINE`` when Work offline is on or the Privacy switch of ``feature`` is off (a feature of
    ``settings.SENDS``). ``to`` is the page the 'upload instead' fix opens, for a feature that has such an alternative."""
    reason = settings.outbound_refusal(feature)
    if reason is None:
        return
    cat = load()
    source = "work_offline" if reason == "work_offline" else feature          # whose words say why: Work offline, or the switch
    fixes = [Fix(id=f["id"], label=f["label"], kind=f["kind"], to=to)
             for f in cat.fields("errors", f"E_OFFLINE.{feature}").get("fixes", []) if to]
    raise LigandryError(409, "E_OFFLINE", cat.text(f"errors.E_OFFLINE.{source}.title"),
                        cause=cat.text(f"errors.E_OFFLINE.{source}.cause"), effect=cat.text(f"errors.E_OFFLINE.{feature}.effect"),
                        fixes=fixes)


def _bypasses_proxy(host: str, no_proxy: Optional[str]) -> bool:
    """Settings, Network, no-proxy list: comma-separated hosts, a leading dot or the bare domain covering its subdomains, `*` for all."""
    host = host.lower().rstrip(".")
    for entry in (no_proxy or "").split(","):
        entry = entry.strip().lower().lstrip(".")
        if entry and (entry == "*" or host == entry or host.endswith("." + entry)):
            return True
    return False


def open_url(url: str, *, timeout: float) -> Any:
    """``urllib.request.urlopen`` that honours Settings, Network: the proxy (with its stored credentials), the hosts that skip
    it and the certificate file. With none of them set it is plain ``urlopen``, so the environment's proxy variables apply
    as they always did."""
    network = settings.effective()["network"]
    proxy = settings.proxy_url(with_credentials=True)
    handlers = []
    if proxy:
        host = urlsplit(url).hostname or ""
        handlers.append(urllib.request.ProxyHandler({} if _bypasses_proxy(host, network.get("no_proxy")) else {"http": proxy, "https": proxy}))
    ca_file = network.get("ca_file")
    if ca_file and Path(ca_file).is_file():
        handlers.append(urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile=str(ca_file))))
    if not handlers:
        return urllib.request.urlopen(url, timeout=timeout)                       # noqa: S310  a fixed host
    return urllib.request.build_opener(*handlers).open(url, timeout=timeout)
