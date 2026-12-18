"""Content keys for the public pages independently cached by browsers and the edge."""
from functools import cache
from hashlib import sha256

from django.conf import settings


@cache
def _asset_urls():
    # The deployed checkout is immutable for the lifetime of the gateway.
    names = {"bench": "bench.css", "page": "pilot.css", "viewer": "viewer.js", "mark": "mark.svg"}
    urls = {}
    for key, name in names.items():
        digest = sha256((settings.STATIC_ROOT / name).read_bytes()).hexdigest()[:16]
        urls[key] = f"{settings.STATIC_URL}{name}?v={digest}"
    return urls


def public_assets(request):
    return {"pilot_assets": _asset_urls()}
