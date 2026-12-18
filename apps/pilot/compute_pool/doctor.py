"""Operator-only checks. No web route, private job data or account database."""
import argparse
import concurrent.futures
import json
import subprocess
import sys
import time
from pathlib import Path

from . import broker


def check_device(node, index):
    """Test one explicitly idle GPU, applying the worker's admission checks again."""
    try:
        with broker.connection(node, probe=index) as (header, _):
            if header.get("ok") is not True and header.get("reason") == "busy":
                return "busy"
            result = header.get("probe", {})
            if (header.get("ok") is True and header["gpu"]["index"] == index
                    and result["isolated"] is True and result["cuda_uuid_matches"] is True
                    and result["opencl_uuid_matches"] is True and result["cuda_bytes_verified"] == 1 << 20):
                return "passed"
    except (OSError, KeyError, TypeError, ValueError, EOFError, subprocess.SubprocessError):
        pass
    return "failed"


def report(node, verify):
    status = broker.inspect(node)
    if not status["ok"]:
        return status
    # The per-slot fingerprint belongs only to the live broker and supervisor.
    for gpu in status["gpus"]:
        gpu.pop("device_tag", None)
    status["missing"] = sorted(set(node.engines) - set(status["engines"]))
    if verify:
        for gpu in status["gpus"]:
            gpu["probe"] = (check_device(node, gpu["index"]) if gpu["state"] == "ready"
                            else "skipped")
    status["ok"] = (bool(status["gpus"]) and not status["missing"]
                    and all(g.get("probe") != "failed" for g in status["gpus"]))
    return status


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--keys", type=Path, default=Path.home() / ".config/amazoniaworks-ligandry/compute")
    parser.add_argument("--verify-idle", action="store_true",
                        help="Briefly reserve each available GPU to test isolation, CUDA memory and OpenCL identity.")
    args = parser.parse_args()
    nodes = broker.load_nodes(args.keys)
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(nodes)) as pool:
        results = list(pool.map(lambda node: report(node, args.verify_idle), nodes))
    print(json.dumps({"checked": int(time.time()), "nodes": results}, indent=2, allow_nan=False))
    return 0 if all(node["ok"] for node in results) else 1


if __name__ == "__main__":
    sys.exit(main())
