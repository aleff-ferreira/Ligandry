"""Read a small local capacity snapshot. Browser traffic never starts SSH."""
import json
import os
import re
import time
from pathlib import Path


def snapshot():
    """Expose capacity only, never host addresses, processes or identifiers."""
    empty = {"checked": None, "nodes": [], "ready": 0, "total": 0}
    socket_path = os.environ.get("LIGANDRY_POOL_SOCKET")
    if not socket_path:
        return empty
    try:
        path = Path(socket_path).with_name("status.json")
        if path.is_symlink() or not path.is_file() or path.stat().st_size > 65536:
            return empty
        data = json.loads(path.read_bytes())
        checked = int(data["checked"])
        if not 0 <= time.time() - checked < 75:
            return empty
        nodes = []
        total = ready = 0
        for row in data["nodes"]:
            name = row["node"]
            if not re.fullmatch(r"[a-z][a-z0-9-]{0,23}", name):
                continue
            node = {"name": name.capitalize(), "online": row["ok"] is True, "gpus": []}
            if node["online"]:
                node.update(cpu_threads=int(row["cpu_threads"]), ram_mib=int(row["ram_mib"]))
                for entry in row["gpus"]:
                    available = entry["state"] == "ready" and bool(entry["eligible"])
                    node["gpus"].append({"index": int(entry["index"]), "name": entry["name"][:64],
                                         "memory_mib": int(entry["memory_mib"]), "ready": available})
                    total += 1
                    ready += int(available)
            nodes.append(node)
        return {"checked": checked, "nodes": nodes, "ready": ready, "total": total}
    except (OSError, KeyError, TypeError, ValueError, OverflowError):
        return empty
