"""The installer's sentences: one entry per error code and per host state (UX_SPEC 3.7, 3.7.1, 9.4).

The copy lives in the message catalogue (`ligandry/messages/install.json`, with the API's own codes in `errors.json`),
which `GET /api/messages`, the browser and the terminal face all read: one source of truth. This module turns a code
plus values into the `title`, `cause`, `effect` and `severity` of the one error object. The catalogue's placeholders
and the installer's value names differ in a few places (`{engine}` for `{component}`, `{elapsed}` for `{duration}`),
so every value is offered under both names; a value that is still missing stays visible as `{name}` rather than
being invented. `SEVERITY` is the installer's own table (the catalogue carries no severities), and `FALLBACK` holds
the final copy for ids the catalogue may lack, so rendering never fails; `missing_catalogue_ids()` lists those ids
for the contract test (HT16).
"""

from __future__ import annotations

import string
from typing import Any, Dict, Iterable, List, Optional

SEVERITIES = ("info", "heads_up", "decision", "blocker", "failure", "invalid")

# Codes the installer may emit (errors.py CODES plus the API-side ones used by the install endpoints) and their severity.
SEVERITY: Dict[str, str] = {
    "E_NET_UNREACHABLE": "blocker", "E_NET_HOST": "failure", "E_TLS": "failure", "E_OFFLINE": "blocker", "E_LOCALHOST_PROXIED": "heads_up",
    "E_CHECKSUM_MISMATCH": "failure", "E_DISK_FULL": "blocker", "E_BUILD_FAILED": "failure", "E_ENV_FAILED": "failure",
    "E_LIB_MISSING": "failure", "E_GLIBC_TOO_OLD": "failure", "E_GLIBCXX_TOO_OLD": "failure", "E_DRIVER_TOO_OLD": "blocker",
    "E_WRONG_ARCH": "failure", "E_STATE_CORRUPT": "heads_up", "E_LOCKED": "blocker", "E_SUDO_NEEDED": "blocker",
    "E_UNSUPPORTED_OS": "blocker", "E_NO_FETCHER": "blocker", "E_PREFIX_BAD": "blocker", "E_CANCELLED": "info",
    "E_PLAN_STALE": "invalid", "E_NOT_FOUND": "invalid", "E_INVALID": "invalid", "E_INTERNAL": "failure",
    "E_NOT_AVAILABLE": "invalid", "NOT_RUNNING": "invalid", "NOT_PAUSED": "invalid", "RUNNING": "invalid",
    "STEP_NOT_FAILED": "invalid", "NOT_INSTALLED": "invalid", "REFERENCED": "blocker", "PLAN_STALE": "invalid",
    # host states (3.7)
    "S00": "info", "S01": "info", "S02": "blocker", "S03": "blocker", "S04": "blocker", "S05": "heads_up", "S06": "blocker",
    "S07": "blocker", "S08": "heads_up", "S09": "blocker", "S10": "blocker", "S11": "heads_up", "S12": "blocker",
    "S13": "heads_up", "S14": "heads_up", "S15": "info", "S16": "blocker", "S17": "blocker", "S18": "blocker",
    "S19": "blocker", "S20": "blocker", "S21": "heads_up", "S22": "failure", "S23": "heads_up", "S24": "info",
    "S25": "info", "S26": "blocker", "S27": "blocker", "S28": "info", "S29": "failure", "S30": "failure", "S31": "failure",
    "S32": "heads_up", "S33": "blocker", "S33_STALE": "heads_up", "S34": "heads_up", "S35": "failure", "S36": "heads_up",
    "S37": "heads_up", "S38": "heads_up", "S39": "info", "S40": "info", "S41": "blocker", "S42": "heads_up",
    "S43": "info", "S44": "info", "S45": "info", "S46": "blocker", "S47": "blocker",
}

# The installer's value names and the catalogue's placeholder names for the same thing (both are always supplied).
ALIASES = {"component": ("engine",), "duration": ("elapsed",), "started": ("time",), "face": ("origin",),
           "attempts": ("n",), "hosts": ("sites",), "need": ("required",), "free": ("available",), "items": ("packages",),
           "reason": ("detail",), "version": ("distro_version",), "j": ("jobs",), "cpus": ("threads",)}

# Final copy for the ids the catalogue may lack (UX_SPEC 3.7); the catalogue wins whenever it has the id.
FALLBACK: Dict[str, Dict[str, str]] = {
    "E_NET_UNREACHABLE": {"title": "This computer cannot reach the internet", "cause": "We tried {hosts}; none answered.",
                          "effect": "The interface works offline; installing needs a connection or an offline bundle."},
    "E_NET_HOST": {"title": "{host} is not answering", "cause": "No answer after {attempts} tries.", "effect": "Everything before this step is kept."},
    "E_TLS": {"title": "A secure connection could not be verified", "cause": "The certificate presented by {host} is not trusted by this computer.",
              "effect": "Downloads from {host} stop until the proxy's certificate file is chosen."},
    "E_OFFLINE": {"title": "Needs the internet. Working offline is turned on in Network settings.",
                  "cause": "Installing {component} downloads from {host}. Work offline is enabled.",
                  "effect": "Nothing was downloaded. Finished parts are kept."},
    "E_LOCALHOST_PROXIED": {"title": "Your proxy also catches local connections", "cause": "A proxy is set and no_proxy does not list 127.0.0.1.",
                            "effect": "The browser may fail to reach Ligandry on this computer."},
    "E_CHECKSUM_MISMATCH": {"title": "The downloaded file is damaged", "cause": "{file} does not match its published checksum.",
                            "effect": "It was deleted and will be downloaded again once."},
    "E_DISK_FULL": {"title": "Your disk is full", "cause": "Installing {component} needs {need} and {free} is free.",
                    "effect": "Free some space, then continue. Finished parts are kept."},
    "E_BUILD_FAILED": {"title": "{component} could not be built", "cause": "{tool} stopped after {duration} (see the last lines below).",
                       "effect": "{component} is not installed; everything else continues."},
    "E_ENV_FAILED": {"title": "{component} could not be installed", "cause": "The package tool stopped after {duration} (see the last lines below).",
                     "effect": "{component} is not installed; everything else continues."},
    "E_LIB_MISSING": {"title": "{component} was installed but cannot start", "cause": "It needs {library}, which {provider} provides.",
                      "effect": "{component} cannot be used until that is installed."},
    "E_GLIBC_TOO_OLD": {"title": "{component} was installed but cannot start", "cause": "{component} needs glibc {need}; this system has {have}.",
                        "effect": "It cannot work on this Ubuntu."},
    "E_GLIBCXX_TOO_OLD": {"title": "{component} was installed but cannot start", "cause": "{component} needs a newer C++ runtime ({need}) than this system has.",
                          "effect": "It cannot work on this Ubuntu."},
    "E_DRIVER_TOO_OLD": {"title": "Your graphics driver is too old for {component}",
                         "cause": "Your driver supports CUDA {have}. {component} needs CUDA {need}. We asked the driver the same way the program does.",
                         "effect": "GPU programs that need a newer CUDA are not offered until the driver is updated."},
    "E_WRONG_ARCH": {"title": "{component} was installed but cannot start", "cause": "The program was built for a different GPU generation or processor.",
                     "effect": "It must be rebuilt for this computer."},
    "E_STATE_CORRUPT": {"title": "Ligandry's install record was damaged", "cause": "state.json could not be read.", "effect": "We restored the last good copy{rebuilt}."},
    "E_LOCKED": {"title": "Another installation is running", "cause": "It started {started} from the {face}.",
                 "effect": "Only one installation can change this folder at a time."},
    "E_SUDO_NEEDED": {"title": "One-time system step", "cause": "{component} needs {items} that only an administrator can install.",
                      "effect": "Copy the command into your Ubuntu terminal, then check again."},
    "E_UNSUPPORTED_OS": {"title": "Ligandry does not support this system yet",
                         "cause": "Ligandry installs on Ubuntu 20.04, 22.04 and 24.04, and on Ubuntu inside WSL2. We found {distro} {version}.",
                         "effect": "Nothing was installed."},
    "E_NO_FETCHER": {"title": "No way to download", "cause": "Neither curl nor wget is installed, and Python could not reach the internet.",
                     "effect": "Ligandry needs one program that can download files. Nothing else is needed yet."},
    "E_PREFIX_BAD": {"title": "This folder cannot be used", "cause": "{reason}", "effect": "Choose another folder."},
    "E_CANCELLED": {"title": "Setup was cancelled", "cause": "You stopped it.", "effect": "Nothing is half-installed."},
    "E_PLAN_STALE": {"title": "The plan changed since you looked", "cause": "This computer or the choices changed after the plan was made.",
                     "effect": "Review the new plan before installing."},
    "E_NOT_FOUND": {"title": "Not found", "cause": "{what} does not exist.", "effect": "Nothing was changed."},
    "E_INVALID": {"title": "That request cannot be carried out", "cause": "{reason}", "effect": "Nothing was changed."},
    "E_INTERNAL": {"title": "Something unexpected happened in Ligandry", "cause": "{reason}", "effect": "Your screens and files are safe: nothing was changed."},
    "E_NOT_AVAILABLE": {"title": "Not available yet in this version", "cause": "{reason}", "effect": "Nothing was changed."},
    "NOT_RUNNING": {"title": "This installation is not running", "cause": "Its status is {status}.", "effect": "Nothing was changed."},
    "NOT_PAUSED": {"title": "This installation is not paused", "cause": "Its status is {status}.", "effect": "Nothing was changed."},
    "RUNNING": {"title": "This installation is still running", "cause": "Clean up is for an installation that stopped.", "effect": "Nothing was changed."},
    "STEP_NOT_FAILED": {"title": "That step did not fail", "cause": "Only a failed step can be retried on its own.", "effect": "Nothing was changed."},
    "NOT_INSTALLED": {"title": "{component} is not installed", "cause": "There is nothing to repair or remove.", "effect": "Nothing was changed."},
    "REFERENCED": {"title": "{component} is still needed", "cause": "{dependants} need it.", "effect": "Nothing was removed."},
    "PLAN_STALE": {"title": "The plan changed since you looked", "cause": "This computer, the folder or the choices changed after the plan was made.",
                   "effect": "Review the new plan before installing."},
    "S00": {"title": "This computer can run Ligandry", "cause": "", "effect": ""},
    "S01": {"title": "Found an existing Ligandry", "cause": "Found an existing Ligandry in {prefix}: {n} parts, {size}.", "effect": "We will only read it unless you ask for changes."},
    "S02": {"title": "One-time system step", "cause": "{component} needs {items} that only an administrator can install.", "effect": "Copy this into your Ubuntu terminal, then check again."},
    "S03": {"title": "No way to download", "cause": "Neither curl nor wget is installed, and Python could not reach the internet.",
            "effect": "Run the command once, then run the same command again. Or install from a bundle: ligandry install --offline {file}"},
    "S04": {"title": "Ligandry does not support this system yet",
            "cause": "Ligandry installs on Ubuntu 20.04, 22.04 and 24.04, and on Ubuntu inside WSL2. We found {distro} {version}.", "effect": "Nothing was installed."},
    "S05": {"title": "Supported, with limits", "cause": "GNINA needs glibc 2.35 and this computer has {glibc}, so GNINA is not offered. AutoDock-GPU is.",
            "effect": "Python 3.12 will be downloaded for Ligandry because this system has an older one."},
    "S06": {"title": "This is WSL version 1, which cannot use the graphics card", "cause": "The kernel reports WSL 1.",
            "effect": "In Windows PowerShell, run: wsl --set-version {name} 2 (this usually fixes it)."},
    "S07": {"title": "Ubuntu cannot see your graphics card", "cause": "nvidia-smi is not available inside this WSL2 system.",
            "effect": "Update the NVIDIA driver in Windows. Then, in Windows PowerShell, run wsl --update and then wsl --shutdown, and open Ubuntu again. Do not install a Linux NVIDIA driver inside WSL."},
    "S08": {"title": "No NVIDIA graphics card was found", "cause": "We looked: nvidia-smi is not installed and no OpenCL device is visible.",
            "effect": "Docking on a processor works but is far slower: GNINA was measured at about 93 s instead of 3 to 4 s per molecule with 24 threads."},
    "S09": {"title": "The NVIDIA driver is installed but not working", "cause": "NVIDIA's tool reported: {stderr}",
            "effect": "This often means the computer needs a restart after a driver update."},
    "S10": {"title": "Your graphics driver is too old for this program",
            "cause": "Your driver supports CUDA {have}. {component} needs CUDA {need}. We asked the driver the same way the program does.", "effect": "Update the driver, then restart."},
    "S11": {"title": "AutoDock-GPU must be built for your graphics card",
            "cause": "Your {gpu} (compute capability {cc}) is newer than the ready-made AutoDock-GPU, whose code stops at 9.0.", "effect": "Ligandry compiles it for exactly your GPU, once."},
    "S12": {"title": "This graphics card is too old for the CUDA programs", "cause": "The ready-made programs carry no kernels below compute capability 5.0; this card is {cc}.",
            "effect": "A processor plan is offered instead."},
    "S13": {"title": "This computer has more than one kind of graphics card", "cause": "Compute capabilities differ: {ccs}.", "effect": "The source build targets the checked set."},
    "S14": {"title": "This is an ARM computer", "cause": "The processor is aarch64.", "effect": "AutoDock-GPU (OpenCL) is available. GNINA is not."},
    "S15": {"title": "Compiling will use fewer threads", "cause": "Each build job needs a lot of memory.", "effect": "Compiling will use {j} of {cpus} threads."},
    "S16": {"title": "Not enough free space", "cause": "You have {free} free here. This plan needs {need} (including a safety margin).",
            "effect": "Install a smaller set, choose another folder, or free space."},
    "S17": {"title": "This folder is on a Windows or network drive", "cause": "{path} is on {fstype}.", "effect": "Programs are slower and some will not run there. Choose a folder inside Linux."},
    "S18": {"title": "Folder names with spaces break some tools", "cause": "{path} contains spaces or non-ASCII characters.", "effect": "Choose another folder."},
    "S19": {"title": "This computer cannot reach the internet", "cause": "We tried {n} sites; none answered.",
            "effect": "The interface works offline; installing needs a connection or an offline bundle."},
    "S20": {"title": "We reach {n} of {m} sites", "cause": "{failed} did not answer.",
            "effect": "If your network uses a proxy, set it here. If it re-signs secure connections, choose its certificate file."},
    "S21": {"title": "GitHub is limiting requests from your network", "cause": "The unauthenticated limit is {limit} requests per hour and {remaining} remain.",
            "effect": "Retry after {reset}, or add a free access token (optional)."},
    "S22": {"title": "{host} is not answering", "cause": "No answer after {attempts} tries.", "effect": "Everything before this step is kept."},
    "S23": {"title": "Slow connection", "cause": "Your measured speed is {speed}.", "effect": "At {speed} {component} would take about {time}. Downloads resume from where they stopped."},
    "S24": {"title": "Offline bundle", "cause": "Verified {n} files against checksums.", "effect": "No site will be contacted."},
    "S25": {"title": "Adding a private package manager", "cause": "Some parts come as conda packages.",
            "effect": "Adding a private package manager (micromamba, 18 MB). Your own conda is left alone."},
    "S26": {"title": "git is missing", "cause": "{component} downloads source code with git.", "effect": "Install git, then check again."},
    "S27": {"title": "A compiler is missing", "cause": "{component} is compiled on this computer.", "effect": "Install build-essential, then check again."},
    "S28": {"title": "Setup was cancelled", "cause": "You stopped it.", "effect": "Nothing is half-installed."},
    "S29": {"title": "{component} could not be installed", "cause": "{cause}", "effect": "The other parts continue."},
    "S30": {"title": "{component} could not be built for your GPU", "cause": "{cause}",
            "effect": "Docking with {component} is not available; preparing molecules and building maps still work."},
    "S31": {"title": "The downloaded file is damaged", "cause": "It does not match its published checksum.", "effect": "It was deleted and will be downloaded again once."},
    "S32": {"title": "Setup was interrupted", "cause": "Setup was interrupted while installing {component}.", "effect": "Resume skips the finished steps; Clean up removes the partial files."},
    "S33": {"title": "Another installation is running", "cause": "It started {started} from the {face}.", "effect": "Watch it, or wait for it to finish."},
    "S33_STALE": {"title": "A previous installation stopped without finishing", "cause": "Its lock file is left over (process {pid} no longer exists).",
                  "effect": "Clear it, or resume the installation."},
    "S34": {"title": "Ligandry's install record was damaged", "cause": "state.json could not be read.", "effect": "We restored the last good copy{rebuilt}."},
    "S35": {"title": "{component} was installed but cannot start", "cause": "{cause}", "effect": "{effect}"},
    "S36": {"title": "Restart needed", "cause": "The graphics driver changed.", "effect": "Restart this computer, then open Ligandry again. Setup will resume."},
    "S37": {"title": "Ligandry was started as the administrator", "cause": "This process runs as root.",
            "effect": "Run it as your normal user so the files belong to you. Installing as root puts files in /root."},
    "S38": {"title": "Lost connection to Ligandry", "cause": "The server at 127.0.0.1:{port} did not answer.",
            "effect": "An installation in progress keeps running. Run ligandry open to reopen this page."},
    "S39": {"title": "This folder also holds your data", "cause": "This folder also holds your screens and molecule sets ({paths}).",
            "effect": "We will never delete them during repair or uninstall."},
    "S40": {"title": "Newer than the versions Ligandry was tested on", "cause": "This is Ubuntu {version}.", "effect": "Prebuilt parts usually work. If a build step fails, the log will say why."},
    "S41": {"title": "Jetson boards are not supported", "cause": "This is an NVIDIA Jetson (L4T) system.", "effect": "Nothing can be installed here yet."},
    "S42": {"title": "The machine changed", "cause": "{component} {reason}.", "effect": "Press Rebuild for this computer."},
    "S43": {"title": "AutoDock-GPU works on this card", "cause": "Compute capability {cc}.",
            "effect": "AI engines (Boltz-2) are not offered: current PyTorch builds no longer include this generation."},
    "S44": {"title": "Small GPU memory", "cause": "{gpu} has {vram} of memory.", "effect": "{component} may not fit for large inputs."},
    "S45": {"title": "Temporary folder cannot run programs", "cause": "/tmp is mounted noexec.", "effect": "Ligandry will use {prefix}/tmp for temporary files."},
    "S46": {"title": "Ligandry cannot write to this folder", "cause": "{path} is not writable.", "effect": "Choose another folder."},
    "S47": {"title": "Your disk is full", "cause": "The disk filled up while installing {component}.", "effect": "Free some space, then continue. Finished parts are kept."},
}
CATALOGUE = FALLBACK                     # the historical name, kept for callers


class _SafeFormatter(string.Formatter):
    def get_value(self, key, args, kwargs):         # a missing value stays visible as {key}: never invented
        return kwargs.get(key, "{" + str(key) + "}") if isinstance(key, str) else super().get_value(key, args, kwargs)


_fmt = _SafeFormatter()


def _with_aliases(values: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(values)
    for name, others in ALIASES.items():
        if name in values:
            for other in others:
                out.setdefault(other, values[name])
        else:
            for other in others:
                if other in values:
                    out.setdefault(name, values[other])
    return out


def _catalogue_fields(code: str) -> Dict[str, Any]:
    """`title`, `cause`, `effect`, `todo` of a code from the JSON catalogue (install domain first, then errors)."""
    try:
        from ..messages import load
        cat = load()
    except Exception:            # noqa: BLE001  a damaged catalogue must not take the installer down
        return {}
    for domain in ("install", "errors"):
        fields = cat.fields(domain, code)
        if fields:
            return fields
    return {}


def _text(value: Any, values: Dict[str, Any]) -> str:
    if isinstance(value, dict) and "other" in value:
        value = value["one"] if values.get("n") == 1 and "one" in value else value["other"]
    return _fmt.vformat(str(value), (), values) if isinstance(value, str) else ""


def render(code: str, **values: Any) -> Dict[str, str]:
    """Title, cause, effect and severity for a code or state, with values filled in (catalogue first, fallback second)."""
    values = _with_aliases(values)
    fields = _catalogue_fields(code)
    fallback = FALLBACK.get(code) or FALLBACK["E_INTERNAL"]
    title = fields.get("title", fallback["title"])
    cause = fields.get("cause", fallback["cause"]) if "title" in fields else fallback["cause"]
    effect = fields.get("effect", fallback["effect"]) if "title" in fields else fallback["effect"]
    out = {"title": _text(title, values), "cause": _text(cause, values), "effect": _text(effect, values),
           "severity": SEVERITY.get(code, "failure")}
    if fields.get("todo"):
        out["todo"] = _text(fields["todo"], values)
    return out


def error_object(code: str, *, fixes: Optional[List[dict]] = None, raw: str = "", subject: Optional[dict] = None,
                 severity: Optional[str] = None, cause: Optional[str] = None, effect: Optional[str] = None,
                 title: Optional[str] = None, **values: Any) -> Dict[str, Any]:
    """The one error object of UX_SPEC 11.1 rule 2: {code, severity, title, cause, effect, fixes[], raw, subject}."""
    text = render(code, **values)
    return {"code": code, "severity": severity or text["severity"], "title": title or text["title"],
            "cause": cause if cause is not None else text["cause"], "effect": effect if effect is not None else text["effect"],
            "fixes": fixes or [], "raw": raw or None, "subject": subject}


def fix(id: str, label: str, kind: str = "apply", **extra: Any) -> dict:
    """A Fix of 11.4: kind apply | navigate | command | link | recheck."""
    return {"id": id, "label": label, "kind": kind, **extra}


def command_fix(id: str, label: str, text: str, needs_root: bool = True) -> dict:
    return fix(id, label, "command", command={"text": text, "needs_root": needs_root})


def missing_catalogue_ids(codes: Optional[Iterable[str]] = None) -> List[str]:
    """Codes and states the installer can emit that the JSON catalogue has no `title` for (the contract test, HT16)."""
    return [code for code in (codes or SEVERITY) if "title" not in _catalogue_fields(code)]
