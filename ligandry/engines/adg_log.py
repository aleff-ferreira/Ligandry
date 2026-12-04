"""What AutoDock-GPU v1.6 writes to its standard output, as regular expressions, in one place.

The engine signals a ligand it refused with `Error:` lines and a closing list of unsuccessful jobs, then exits 0
(engine-params 5, item 4), so the words it prints are the only record of why a molecule has no DLG. The limits probe
and the self-test read them here; the adapter's result parsing (B5) can reuse them to quote the engine instead of
saying "no DLG produced". Every pattern was checked against the output of the build in this prefix.
"""

from __future__ import annotations

import re
from typing import Dict, List, Optional

RE_VERSION = re.compile(r"AutoDock-GPU version:\s*(\S+)")
RE_DEVICE = re.compile(r"^\s*(?:Cuda device|OpenCL device|Device):\s+(.+?)\s*$", re.MULTILINE)
RE_TOO_MANY_TORSIONS = re.compile(r"Error: Ligand includes too many rotatable bonds \(more than (\d+)\)")
RE_TOO_MANY_ATOMS = re.compile(r"Error: System consists of too many atoms")
RE_MAX_ATOMS = re.compile(r"Maximum number of atoms is (\d+)")
RE_ERROR_LINE = re.compile(r"^\s*Error:.*$", re.MULTILINE)
RE_UNSUCCESSFUL = re.compile(r"The following jobs were not successful:\s*\n((?:\s*Job \d+: \S+\s*\n?)+)")
RE_FAILED_JOB = re.compile(r"Job (\d+): (\S+)")
SECONDS = r"[+-]?(?:\d+\.?\d*|\.\d+)"           # a time as the engine prints it: negative when the wall clock stepped back during the job
RE_JOB_TOOK = re.compile(rf"Job #(\d+) took ({SECONDS}) sec")
RE_BUDGET_CAP = re.compile(r"set number of evals is ([\d.]+)% of the uncapped heuristics estimate")
RE_ALL_OK = re.compile(r"All jobs ran without errors")


def version(text: str) -> Optional[str]:
    m = RE_VERSION.search(text)
    return m.group(1) if m else None


def device(text: str) -> Optional[str]:
    m = RE_DEVICE.search(text)
    return m.group(1) if m else None


def error_lines(text: str) -> List[str]:
    """Every `Error:` line, verbatim, so a molecule's failure can quote the engine (L7)."""
    return [m.group(0).strip() for m in RE_ERROR_LINE.finditer(text)]


def failed_jobs(text: str) -> Dict[int, str]:
    """Job number -> ligand file for the jobs the engine listed as unsuccessful."""
    m = RE_UNSUCCESSFUL.search(text)
    if not m:
        return {}
    return {int(job): path for job, path in RE_FAILED_JOB.findall(m.group(1))}


def stated_limits(text: str) -> Dict[str, int]:
    """Limits the engine itself named while refusing a ligand (`more than 57`, `Maximum number of atoms is 256`)."""
    out: Dict[str, int] = {}
    m = RE_TOO_MANY_TORSIONS.search(text)
    if m:
        out["max_torsions"] = int(m.group(1))
    m = RE_MAX_ATOMS.search(text)
    if m:
        out["max_atoms"] = int(m.group(1))
    return out


def job_seconds(text: str) -> Dict[int, float]:
    return {int(job): float(seconds) for job, seconds in RE_JOB_TOOK.findall(text)}


def budget_caps(text: str) -> List[float]:
    """Percentages from every `set number of evals is X% ...` warning, in order of appearance (ADG-BUDGET-CAP)."""
    return [float(v) for v in RE_BUDGET_CAP.findall(text)]
