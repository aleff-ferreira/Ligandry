"""A routing preference is a station name, optionally pinned to one physical GPU.

The web interface uses a station and a numeric index. The trusted gateway
adds the inventory tag from the private snapshot. A reordered device must
never satisfy a reservation for the previous occupant of its index.
"""
import re
from dataclasses import dataclass

from .wire import require

REQUEST = re.compile(r"([a-z][a-z0-9-]{0,23})(?::(0|[1-9][0-9]?))?")
TICKET = re.compile(r"([a-z][a-z0-9-]{0,23})(?::(0|[1-9][0-9]?)\.([0-9a-f]{16}))?")
MAX_PACKET = 48


@dataclass(frozen=True)
class Placement:
    node: str = ""
    index: int | None = None
    tag: str = ""

    @property
    def label(self):
        if self.index is None:
            return self.node or "auto"
        return f"{self.node}:{self.index}"

    @property
    def token(self):
        return self.node if self.index is None else f"{self.label}.{self.tag}"

    def accepts(self, node, gpu):
        if not self.node:
            return True
        return self.node == node and (self.index is None or
                                      (self.index == gpu.get("index") and self.tag == gpu.get("device_tag")))


def parse(value):
    """Decode internal tickets. Invalid pins may never degrade to automatic routing."""
    if value == "":
        return Placement()
    require(isinstance(value, str))
    found = TICKET.fullmatch(value)
    require(found is not None and found[1] != "auto")
    require(found[1] != "coordinator" or found[2] in (None, "0"))
    return Placement(found[1], int(found[2]) if found[2] is not None else None, found[3] or "")
