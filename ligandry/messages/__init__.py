"""The message catalogue: every user-facing sentence, keyed `domain.id.field`, shared by the API, the CLI and exports.

The browser renders codes the server emits; the sentences for those codes live here (UX_SPEC 9.4), split by domain
into one JSON file each (`install`, `engines`, `plan`, `flex`, `results`, `errors`, `ui`). A notice or error object is
built from an entry's `title`, `cause`, `effect` and `fixes` fields with `notice()`, so no module concatenates
sentence fragments of its own. Placeholders are `{name}`; a value that is not supplied is left in place so partial
rendering never raises.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

DOMAINS = ("install", "engines", "plan", "flex", "results", "errors", "ui")
SEVERITIES = ("info", "heads_up", "decision", "blocker", "failure", "invalid")
_DIR = Path(__file__).parent


class _Partial(dict):
    """`str.format_map` helper that keeps unknown placeholders verbatim instead of raising."""

    def __missing__(self, key: str) -> str:
        return "{" + key + "}"


def split_id(message_id: str) -> Tuple[str, str, str]:
    """`domain.code.field` -> (domain, code, field); the code may itself contain dots (`plan.box.too_big.title`)."""
    parts = message_id.split(".")
    if len(parts) < 3:
        raise ValueError(f"message id must be domain.id.field: {message_id!r}")
    return parts[0], ".".join(parts[1:-1]), parts[-1]


@dataclass(frozen=True)
class Catalog:
    messages: Dict[str, Any]

    def has(self, message_id: str) -> bool:
        return message_id in self.messages

    def get(self, message_id: str) -> Any:
        if message_id not in self.messages:
            raise KeyError(f"no catalogue entry {message_id!r}")
        return self.messages[message_id]

    def text(self, message_id: str, **values: Any) -> str:
        """The rendered sentence; plural entries ({"one", "other"}) pick by `values["n"]`."""
        raw = self.get(message_id)
        if isinstance(raw, dict) and "other" in raw:
            raw = raw["one"] if values.get("n") == 1 and "one" in raw else raw["other"]
        if not isinstance(raw, str):
            raise TypeError(f"{message_id!r} is not a sentence")
        return raw.format_map(_Partial(values))

    def fields(self, domain: str, code: str) -> Dict[str, Any]:
        """Every field of one code within a domain (`title`, `cause`, ...), raw."""
        prefix = f"{domain}.{code}."
        return {k[len(prefix):]: v for k, v in self.messages.items() if k.startswith(prefix) and "." not in k[len(prefix):]}

    def find(self, code: str) -> Optional[Tuple[str, Dict[str, Any]]]:
        """(domain, fields) of a code looked up across every domain; None when no domain holds it."""
        for domain in DOMAINS:
            found = self.fields(domain, code)
            if found:
                return domain, found
        return None

    def codes(self) -> Set[Tuple[str, str]]:
        return {split_id(k)[:2] for k in self.messages}

    def domain(self, domain: str) -> Dict[str, Any]:
        return {k: v for k, v in self.messages.items() if k.startswith(domain + ".")}


def _read(path: Path) -> Dict[str, Any]:
    doc = json.loads(path.read_text(encoding="utf-8"))
    domain = path.stem
    bad = [k for k in doc if not k.startswith(domain + ".") or len(k.split(".")) < 3]
    if bad:
        raise ValueError(f"{path.name}: ids must be '{domain}.<id>.<field>': {bad[:3]}")
    return doc


@lru_cache(maxsize=1)
def load() -> Catalog:
    messages: Dict[str, Any] = {}
    for domain in DOMAINS:
        messages.update(_read(_DIR / f"{domain}.json"))
    return Catalog(messages)


def text(message_id: str, **values: Any) -> str:
    return load().text(message_id, **values)


def _render_fixes(fixes: Iterable[Any], values: Dict[str, Any], extra: Optional[Dict[str, Dict[str, Any]]]) -> List[dict]:
    out = []
    for fix in fixes:
        item = dict(fix)
        item["label"] = str(item.get("label", "")).format_map(_Partial(values))
        if extra and item.get("id") in extra:                 # runtime details: a patch, a route, a command
            item.update(extra[item["id"]])
        out.append(item)
    return out


def notice(code: str, severity: str, subject: Optional[Dict[str, str]] = None, raw: Optional[str] = None,
           evidence: Optional[str] = None, persistent: bool = False, fixes: Optional[Dict[str, Dict[str, Any]]] = None,
           only: Optional[Iterable[str]] = None, **values: Any) -> Dict[str, Any]:
    """The one error / notice object of UX_SPEC 11.1 rule 2, with its sentences taken from the catalogue.

    `fixes` adds runtime details to the catalogue's fix entries by fix id (a JSON patch, a route, a command);
    `only` keeps just the listed fix ids (a rule may offer a subset of the catalogued fixes).
    """
    if severity not in SEVERITIES:
        raise ValueError(f"unknown severity {severity!r}")
    found = load().find(code)
    if found is None:
        raise KeyError(f"code {code!r} has no catalogue entry")
    _, fields = found
    def render(key: str) -> Optional[str]:
        raw = fields.get(key)
        if isinstance(raw, dict) and "other" in raw:               # a plural entry ({"one", "other"}) picks by `n`, as `Catalog.text` does
            raw = raw["one"] if values.get("n") == 1 and "one" in raw else raw["other"]
        return raw.format_map(_Partial(values)) if isinstance(raw, str) else None
    catalogued = fields.get("fixes", [])
    if only is not None:
        keep = set(only)
        catalogued = [f for f in catalogued if f.get("id") in keep]
    ident = f"{code}:{subject['id']}" if subject and subject.get("id") else code      # instance id (API_CONTRACT 2.3)
    return {"id": ident, "code": code, "severity": severity, "title": render("title") or code, "cause": render("cause"),
            "effect": render("effect"), "fixes": _render_fixes(catalogued, values, fixes), "raw": raw,
            "subject": subject, "evidence": evidence, "persistent": persistent}


__all__ = ["DOMAINS", "SEVERITIES", "Catalog", "load", "notice", "split_id", "text"]
