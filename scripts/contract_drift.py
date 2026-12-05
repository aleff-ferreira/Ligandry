#!/usr/bin/env python3
"""Compare the hand-maintained API contract with the OpenAPI document the application serves (audit F309, F259).

`packages/api-client/openapi.json` is the document the web client is typed from (`apps/web` generates `schema.d.ts` from it). It is
written by hand, because FastAPI's own document cannot replace it: FastAPI names a path parameter after the function argument (`{run_id}`
where every call site and the file say `{id}`) and gives colliding schemas a module prefix (`ligandry__api__app__HealthOut` where the file
says `Health`). A hand-written file drifts, so this module compares it with `app.openapi()` (the application, built in memory: no
server, no socket) by structure, and `tests/test_contract_parity.py` fails when the two disagree in a way that is not on the list of
known drift (`tests/data/contract_drift_allow.json`).

    python scripts/contract_drift.py --report            every difference, grouped by schema or operation, with counts
    python scripts/contract_drift.py --report --raw      one line per difference id, nothing else
    python scripts/contract_drift.py --check             exit 1 when a difference is not on the list, or a listed one is gone
    python scripts/contract_drift.py --update            rewrite tests/data/contract_drift_allow.json from the current differences

`--update` keeps the reason of every entry that is still a difference, gives a new one the reason of its category (`REASONS`, all of
them "known drift (audit F259)" and what is known about the cause; `--reason "..."` gives it another) and drops the ones that are fixed.
It refuses to write while the two documents serve different operations: that is fixed in openapi.json, never listed. The list is
sorted, one entry per difference, `{id: reason}`.

What is compared. Names are not: a schema's name, its `title`, `description`, `example`, `default`, `format`, its constraints
(`pattern`, `minimum`, `maxLength` ...) and every `x-*` key are ignored, and so are the 4xx and 5xx responses and the tags.

  * Operations. The (METHOD, path) sets, with every `{name}` of a path written `{}`. They must be equal; there is no list for this.
  * Per operation. The parameters (`in`, name, `required`; a path parameter is identified by its position in the path, because the
    file says `{id}` where FastAPI says `{run_id}`; a header name is case-insensitive); whether a request body exists, its media types
    and its `required`; the set of 2xx status codes; the media types of each 2xx response.
  * Per request body, per 2xx response and per parameter, the two schemas are walked in parallel, each side resolving its own `$ref`s.
    At an object: the set of property names and the `required` set (of the names both sides declare). At an array: `items` and
    `prefixItems`. `enum` and `const`: the sets of values. `type`: the set of JSON types, where `null` is taken out and compared as
    `nullable` (so `["string", "null"]`, `nullable: true` and `anyOf: [..., {"type": "null"}]` read the same; a parameter's
    nullability is not compared: leaving the parameter out is how it is null) and where `integer` on the application's side is
    accepted by `number` in the file. `allOf` is merged. A union (`anyOf` and `oneOf` are read the same) is compared branch by branch,
    by position when the branches are of the same kinds in the same order and by kind when only the order differs. An object that
    declares no properties (a free-form dict) is `untyped` against one that does. `additionalProperties`: a typed map is compared by
    its value schema; an application that accepts more than the file says is not a difference, a file that does is.
  * A schema that the file names (`components.schemas.Fix`) is compared once, wherever it is reached from: a difference inside it is
    reported against the schema, not against each of the operations that carry it (one drift in `Plan` is one entry, not forty, and it
    does not move when an operation is added). The pair of schemas compared is the file's schema and whatever the application has at
    that place, so the names the application gave its own schemas never appear.

Every difference has an id, `<scope> <location>: <what>`. The scope is `schema <Name>` for a schema of the file and
`<METHOD> <path> <request | 200 | param kind:name>` for what is inline in an operation. The location writes `.name` for a property,
`[]` for the items of an array, `{}` for the values of a map and `|1` for the second branch of a union (counted on the application's
side). Built from structure alone, an id is the same on every Python, FastAPI and Pydantic version:

    schema Plan audit: only in app                                    the file's schema Plan lacks `audit`, which the application's model has
    GET /api/runs/{}/results 200 rows[].flags: only in app            the same for a response that is described inline in the operation
    GET /api/runs param query:fields: only in file                    the file lists a parameter that the application does not take

`app` is what the application serves, `file` is openapi.json. What the sentence says:

    only in app / only in file           the property (or items, or additionalProperties) exists on one side only
    required only in app / in file       one side requires it, the other does not
    nullable only in app / in file       one side allows null, the other does not
    type app=... file=...                the JSON types differ
    enum app=[...] file=[...]            the allowed values differ (also `only in app` / `only in file` when one side lists none)
    untyped in app / in file             one side says nothing about the shape (`{}`, or a dict without properties)
    union kinds app=[...] file=[...]     the branches of a union differ in kind

A fix goes where the wrong side is. When the application sends a field the file does not list, or requires one the file calls
optional, the file is wrong: edit openapi.json, then `cd apps/web && npm run gen:api`, and let the typecheck show the call sites.
When a route promises something its own response model does not carry, the code is wrong. Either way the difference stops existing,
`--update` removes it from the list, and the list can only shrink.
"""

from __future__ import annotations

import argparse
import atexit
import collections
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Dict, FrozenSet, Iterable, List, Optional, Set, Tuple

ROOT = Path(__file__).resolve().parent.parent
CONTRACT = ROOT / "packages" / "api-client" / "openapi.json"
ALLOW_LIST = ROOT / "tests" / "data" / "contract_drift_allow.json"
DEFAULT_REASON = "known drift (audit F259)"
# What a new entry says on the list, by the category of the difference (`--update --reason` says something else; a reason written by hand is kept).
REASONS = {
    "untyped in app": DEFAULT_REASON + ": the route's model is a dict (or Any) where the file describes a record; type the model in the code",
    "required only in file": DEFAULT_REASON + ": the file calls it always present (API_CONTRACT 0.3) and the model gives it a default, which its schema calls optional; "
                             "make the model require it where the code always sets it, or relax the file",
    "nullable only in app": DEFAULT_REASON + ": the application's model allows null here, the file says never null",
    "only in file": DEFAULT_REASON + ": the file promises something the application's model does not declare",
    "only in app": DEFAULT_REASON + ": the model declares it and the file lacks it; not added mechanically (the schema stands for more than one model, "
                   "or is a branch of a union)",
    "required only in app": DEFAULT_REASON + ": the model requires it and the file does not; where the interface builds the document partially (fixtures, "
                            "the offline fallback in src/app/session.ts) tightening the file breaks its typecheck",
    "media type only in app": DEFAULT_REASON + ": the route sets no response class, so FastAPI declares JSON besides the real media type (code)",
    "body only in file": DEFAULT_REASON + ": the application takes no body on this route, the file still lists one",
}
HTTP_METHODS = ("get", "put", "post", "delete", "options", "head", "patch", "trace")
JSON = "application/json"
MAX_DEPTH = 24                      # a schema nested deeper than this is not walked further
LONG_VALUES = 240                   # an enum longer than this many characters is shortened in an id and followed by a digest of the whole


# ---- reading the two documents ---------------------------------------------------------------------------------------------------
def served_document() -> Dict[str, Any]:
    """What the application serves: `app.openapi()` of the module that `ligandry serve` runs, built in memory."""
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))
    from ligandry.api.app import app

    return app.openapi()


def contract_document() -> Dict[str, Any]:
    return json.loads(CONTRACT.read_text(encoding="utf-8"))


def normalise_path(path: str) -> str:
    """`/api/runs/{id}/results/{ligand}` and `/api/runs/{run_id}/results/{name}` are the same route."""
    return re.sub(r"\{[^}]*\}", "{}", path)


def path_parameters(path: str) -> List[str]:
    return re.findall(r"\{([^}]*)\}", path)


def canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


# ---- one schema, reduced to the facts that are compared ----------------------------------------------------------------------------
@dataclass
class Shape:
    """A schema node with its `$ref`, `allOf` and unions resolved to the facts that are compared. Child schemas stay as the raw nodes
    of their own document, to be resolved when the walk reaches them."""

    types: FrozenSet[str] = frozenset()          # JSON types without null; empty with `values` None means: anything
    nullable: bool = False
    null_only: bool = False                      # the schema is exactly null
    values: Optional[FrozenSet[str]] = None      # the allowed values (canonical JSON), null left out; None: no enum
    props: Dict[str, Any] = field(default_factory=dict)
    required: FrozenSet[str] = frozenset()
    additional: Any = None                       # None: closed or absent; True: any value; a node: every value is this
    items: Any = None
    prefix: Tuple[Any, ...] = ()
    variants: Tuple["Shape", ...] = ()           # two or more branches of a union (null is the `nullable` flag, never a branch)
    ref: Optional[str] = None                    # the name in components.schemas of the schema this was read from
    uid: int = 0                                 # the identity of that node

    def is_any(self) -> bool:
        return not (self.types or self.null_only or self.values is not None or self.props or self.additional is not None
                    or self.items is not None or self.prefix or self.variants)

    def is_number(self) -> bool:
        return bool(self.types) and self.types <= {"integer", "number"} and self.values is None and not self.variants


class Document:
    """One OpenAPI document: follows its `$ref`s and reads schemas into `Shape`s (cached, as the nodes live as long as the document)."""

    def __init__(self, doc: Dict[str, Any]):
        self.doc = doc
        self.names = {id(s): n for n, s in doc.get("components", {}).get("schemas", {}).items() if isinstance(s, dict)}
        self._shapes: Dict[int, Shape] = {}
        self._busy: Set[int] = set()

    def deref(self, node: Any) -> Any:
        for _ in range(64):
            if not (isinstance(node, dict) and isinstance(node.get("$ref"), str)):
                return node
            ref = node["$ref"]
            if not ref.startswith("#/"):
                raise ValueError(f"only local references are read, not {ref!r}")
            target: Any = self.doc
            for part in ref[2:].split("/"):
                target = target[part.replace("~1", "/").replace("~0", "~")]
            node = target
        raise ValueError("a chain of $refs that never ends")

    def shape(self, node: Any) -> Shape:
        node = self.deref(node)
        if not isinstance(node, dict):
            return Shape() if node is not False else Shape(types=frozenset({"never"}))
        key = id(node)
        cached = self._shapes.get(key)
        if cached is not None:
            return cached
        if key in self._busy:                    # a composition that contains itself says nothing
            return Shape()
        self._busy.add(key)
        try:
            built = self._build(node)
        finally:
            self._busy.discard(key)
        if not built.uid:                        # a single-branch union keeps the identity of its branch, anything else gets its own
            built.uid, built.ref = key, self.names.get(key)
        self._shapes[key] = built
        return built

    def _build(self, node: Dict[str, Any]) -> Shape:
        types: Set[str] = set()
        nullable = node.get("nullable") is True                       # the OpenAPI 3.0 spelling
        declared = node.get("type")
        for t in ([declared] if isinstance(declared, str) else declared if isinstance(declared, list) else []):
            if t == "null":
                nullable = True
            else:
                types.add(t)
        null_only = declared == "null" or (declared is None and "const" in node and node["const"] is None)
        values: Optional[FrozenSet[str]] = None
        if isinstance(node.get("enum"), list):
            if any(v is None for v in node["enum"]):
                nullable = True
            values = frozenset(canonical(v) for v in node["enum"] if v is not None)
            if not values and nullable:
                null_only = True
        if "const" in node:
            if node["const"] is None:
                nullable = True
                null_only = null_only or not types
            else:
                only = frozenset({canonical(node["const"])})
                values = only if values is None else values & only
        if declared is None and not types and ("contentMediaType" in node or "contentEncoding" in node or node.get("format") == "binary"):
            types.add("string")                                           # a file or bytes, however the version of Pydantic spells it
        props = node.get("properties") if isinstance(node.get("properties"), dict) else {}
        required = frozenset(r for r in node.get("required", ()) if isinstance(r, str)) if isinstance(node.get("required"), list) else frozenset()
        extra = node.get("additionalProperties")
        additional: Any = None if extra is None or extra is False else (True if extra is True or extra == {} else extra)
        items = node.get("items") if isinstance(node.get("items"), (dict, bool)) else None
        prefix = tuple(node.get("prefixItems") or ())
        shape = Shape(frozenset(types), nullable, null_only, values, dict(props), required, additional, items, prefix)

        for part in node.get("allOf") or ():                          # a $ref with company: the members are one schema
            shape = self._merge(shape, self.shape(part))
        alternatives = [alt for key in ("anyOf", "oneOf") for alt in (node.get(key) or ())]
        if alternatives:
            shape = self._union(shape, alternatives)
        if not shape.types and not shape.null_only:
            shape = replace(shape, types=self._infer(shape))
        return shape

    @staticmethod
    def _merge(a: Shape, b: Shape) -> Shape:
        values = b.values if a.values is None else a.values if b.values is None else a.values & b.values
        return Shape(a.types | b.types, a.nullable or b.nullable, a.null_only and b.null_only, values, {**b.props, **a.props},
                     a.required | b.required, a.additional if a.additional is not None else b.additional,
                     a.items if a.items is not None else b.items, a.prefix or b.prefix, a.variants or b.variants)

    def _union(self, base: Shape, alternatives: List[Any]) -> Shape:
        branches: List[Shape] = []
        null = base.nullable
        for alt in alternatives:
            s = self.shape(alt)
            if s.null_only:
                null = True
                continue
            null = null or s.nullable
            branches.extend(replace(v, nullable=False) for v in (s.variants or (s,)))
        numbers = [i for i, v in enumerate(branches) if v.is_number()]
        if len(numbers) > 1:                                          # [integer, number] is a number
            merged = replace(branches[numbers[0]], types=frozenset({"number"}))
            branches = [merged if i == numbers[0] else v for i, v in enumerate(branches) if i == numbers[0] or i not in numbers]
        if not branches:
            return replace(base, nullable=True, null_only=True)
        if len(branches) == 1:
            return replace(branches[0], nullable=null)
        return Shape(nullable=null, variants=tuple(branches))

    @staticmethod
    def _infer(shape: Shape) -> FrozenSet[str]:
        """A schema that says `properties` or lists values without a `type` still has one."""
        if shape.props or shape.additional is not None:
            return frozenset({"object"})
        if shape.items is not None or shape.prefix:
            return frozenset({"array"})
        if shape.values:
            kinds = set()
            for text in shape.values:
                v = json.loads(text)
                kinds.add("boolean" if isinstance(v, bool) else "integer" if isinstance(v, int) else "number" if isinstance(v, float)
                          else "string" if isinstance(v, str) else "array" if isinstance(v, list) else "object")
            return frozenset(kinds)
        return frozenset()


# ---- what the walk finds ------------------------------------------------------------------------------------------------------------
def category(what: str) -> str:
    """`type app=integer file=string` -> `type`, `enum only in app [a,b]` -> `enum only in app`: what the report counts."""
    what = re.sub(r"^(media type only in \w+) \S+$", r"\1", what)
    what = re.sub(r"^status \d+ ", "status ", what)
    return re.sub(r"( app=| file=| \[).*", "", what)


class Sink:
    """The differences (id -> category), where each belongs (id -> scope), and which operations reach each schema of the file."""

    def __init__(self) -> None:
        self.category: Dict[str, str] = {}
        self.scope: Dict[str, str] = {}
        self.reached: Dict[str, Set[str]] = collections.defaultdict(set)
        self.visited: Set[Tuple[Any, str, bool]] = set()

    def add(self, scope: str, path: str, what: str) -> None:
        ident = f"{scope} {path}: {what}" if path else f"{scope}: {what}"
        self.category[ident] = category(what)
        self.scope[ident] = scope


def fmt_values(values: Iterable[str]) -> str:
    text = ",".join(sorted(values))
    if len(text) > LONG_VALUES:
        text = text[:LONG_VALUES] + "…#" + hashlib.sha1(text.encode("utf-8")).hexdigest()[:8]
    return "[" + text + "]"


def fmt_types(types: FrozenSet[str]) -> str:
    return "|".join(sorted(types)) or "any"


class Walker:
    """Walks two schemas in parallel. A schema of the file that has a name is compared once, whoever reaches it, and what is found in
    it is reported against that name; what is inline is reported against the operation it is in."""

    def __init__(self, app: Document, file: Document, sink: Sink, nullable_matters: bool = True):
        self.app, self.file, self.sink, self.nullable_matters = app, file, sink, nullable_matters
        self._where = ""

    def run(self, where: str, a_node: Any, b_node: Any, schemaless_ok: bool = False) -> None:
        """Compare the body or parameter schemas `a_node` (application) and `b_node` (file) of `where` (`GET /api/x 200`).
        `schemaless_ok`: a text, bytes or event-stream body says nothing in an OpenAPI document, so a missing schema is no difference."""
        if schemaless_ok and (self.app.shape(a_node).is_any() or self.file.shape(b_node).is_any()):
            return
        self._where = where
        self._walk(a_node, b_node, where, "", 0)

    def _walk(self, a_node: Any, b_node: Any, scope: str, path: str, depth: int) -> None:
        if depth <= MAX_DEPTH:
            self._compare(self.app.shape(a_node), self.file.shape(b_node), scope, path, depth)

    # the place a schema is at: is it there, may it be null, which kind is it
    def _compare(self, a: Shape, b: Shape, scope: str, path: str, depth: int) -> None:
        if a.is_any() or b.is_any():
            if a.is_any() != b.is_any():
                self.sink.add(scope, path, "untyped in app" if a.is_any() else "untyped in file")
            return
        if self.nullable_matters and a.nullable != b.nullable:
            self.sink.add(scope, path, "nullable only in app" if a.nullable else "nullable only in file")
        if not (a.variants or b.variants):
            self._single(a, b, scope, path, depth)
            return
        va, vb = a.variants or (a,), b.variants or (b,)
        pairs = self._pair(va, vb, scope, path)
        entered = self._enter(a, b, scope, path)
        if entered is None:
            return
        scope, path = entered
        for i, j in pairs:
            self._single(va[i], vb[j], scope, f"{path}|{i}", depth)

    def _single(self, a: Shape, b: Shape, scope: str, path: str, depth: int) -> None:
        if a.is_any() or b.is_any():
            if a.is_any() != b.is_any():
                self.sink.add(scope, path, "untyped in app" if a.is_any() else "untyped in file")
            return
        ta = a.types or (frozenset({"null"}) if a.null_only else frozenset())
        tb = b.types or (frozenset({"null"}) if b.null_only else frozenset())
        if "integer" in ta and "number" in tb and "number" not in ta:         # an integer is a number: the file may say so
            ta = (ta - {"integer"}) | {"number"}
        if ta != tb:
            self.sink.add(scope, path, f"type app={fmt_types(ta)} file={fmt_types(tb)}")
            return
        entered = self._enter(a, b, scope, path)
        if entered is None:
            return
        scope, path = entered
        if a.values != b.values:
            if b.values is None:
                self.sink.add(scope, path, f"enum only in app {fmt_values(a.values or ())}")
            elif a.values is None:
                self.sink.add(scope, path, f"enum only in file {fmt_values(b.values)}")
            else:
                self.sink.add(scope, path, f"enum app={fmt_values(a.values)} file={fmt_values(b.values)}")
        if "object" in ta:
            self._object(a, b, scope, path, depth)
        if "array" in ta:
            self._array(a, b, scope, path, depth)

    def _enter(self, a: Shape, b: Shape, scope: str, path: str) -> Optional[Tuple[str, str]]:
        """Into the schema the file names here (what is found inside belongs to it), or None when this pair was compared already."""
        if not b.ref:
            return scope, path
        name = f"schema {b.ref}"
        self.sink.reached[name].add(self._where)
        key = (a.ref or a.uid, b.ref, self.nullable_matters)
        if key in self.sink.visited:
            return None
        self.sink.visited.add(key)
        return name, ""

    # unions
    def _kind(self, doc: Document, shape: Shape) -> str:
        types = {"number" if t == "integer" else t for t in shape.types} or ({"null"} if shape.null_only else set())
        kind = "|".join(sorted(types)) or ("enum" if shape.values is not None else "any")
        if "object" in types:                                        # a tagged union: the constants of its properties tell the branches apart
            tags = []
            for name in sorted(shape.props):
                child = doc.shape(shape.props[name])
                if child.values is not None and len(child.values) == 1:
                    tags.append(f"{name}={next(iter(child.values))}")
            if tags:
                kind += "{" + ",".join(tags) + "}"
        return kind

    def _pair(self, va: Tuple[Shape, ...], vb: Tuple[Shape, ...], scope: str, path: str) -> List[Tuple[int, int]]:
        """Which branch of the application's union is compared with which of the file's: by position when the kinds agree in order, by
        kind when only the order differs, and by kind among the ones both have when they do not agree (that is a difference)."""
        ka = [self._kind(self.app, v) for v in va]
        kb = [self._kind(self.file, v) for v in vb]
        if ka == kb:
            return list(zip(range(len(va)), range(len(vb))))
        if sorted(ka) == sorted(kb):
            return list(zip(sorted(range(len(va)), key=lambda i: (ka[i], i)), sorted(range(len(vb)), key=lambda j: (kb[j], j))))
        self.sink.add(scope, path, f"union kinds app=[{';'.join(ka)}] file=[{';'.join(kb)}]")
        by_kind: Dict[str, List[int]] = collections.defaultdict(list)
        for j, kind in enumerate(kb):
            by_kind[kind].append(j)
        return [(i, by_kind[kind].pop(0)) for i, kind in enumerate(ka) if by_kind.get(kind)]

    # objects and arrays
    @staticmethod
    def _free_form(shape: Shape) -> bool:
        return not shape.props and not isinstance(shape.additional, dict)

    def _object(self, a: Shape, b: Shape, scope: str, path: str, depth: int) -> None:
        fa, fb = self._free_form(a), self._free_form(b)
        if fa or fb:
            if fa != fb:                                              # a dict on one side, a record on the other
                self.sink.add(scope, path, "untyped in app" if fa else "untyped in file")
            return

        def at(name: str) -> str:
            return f"{path}.{name}" if path else name

        for name in sorted(set(a.props) - set(b.props)):
            self.sink.add(scope, at(name), "only in app")
        for name in sorted(set(b.props) - set(a.props)):
            self.sink.add(scope, at(name), "only in file")
        for name in sorted(set(a.props) & set(b.props)):
            if (name in a.required) != (name in b.required):
                self.sink.add(scope, at(name), "required only in app" if name in a.required else "required only in file")
            self._walk(a.props[name], b.props[name], scope, at(name), depth + 1)
        aa, ab = a.additional, b.additional
        if aa is None and ab is None:
            return
        if isinstance(aa, dict) and isinstance(ab, dict):
            self._walk(aa, ab, scope, path + "{}", depth + 1)
        elif aa is True and ab is None:
            return                                                    # the application accepts more than the file says: not a contradiction
        elif aa is None and ab is not None:
            self.sink.add(scope, path + "{}", "additionalProperties only in file")
        elif ab is None:
            self.sink.add(scope, path + "{}", "additionalProperties only in app")
        elif aa is True and ab is not True:
            self.sink.add(scope, path + "{}", "additionalProperties untyped in app")
        elif ab is True and aa is not True:
            self.sink.add(scope, path + "{}", "additionalProperties untyped in file")

    def _array(self, a: Shape, b: Shape, scope: str, path: str, depth: int) -> None:
        if a.items is not None and b.items is not None:
            self._walk(a.items, b.items, scope, path + "[]", depth + 1)
        elif (a.items is None) != (b.items is None):
            self.sink.add(scope, path + "[]", "untyped in app" if a.items is None else "untyped in file")
        for index in range(max(len(a.prefix), len(b.prefix))):
            if index >= len(b.prefix):
                self.sink.add(scope, f"{path}[{index}]", "only in app")
            elif index >= len(a.prefix):
                self.sink.add(scope, f"{path}[{index}]", "only in file")
            else:
                self._walk(a.prefix[index], b.prefix[index], scope, f"{path}[{index}]", depth + 1)


# ---- operations ---------------------------------------------------------------------------------------------------------------------
@dataclass
class Operation:
    method: str
    path: str                                    # as the document writes it
    spec: Dict[str, Any]
    shared: List[Any]                            # parameters declared on the path item

    @property
    def key(self) -> Tuple[str, str]:
        return self.method, normalise_path(self.path)

    @property
    def name(self) -> str:
        return f"{self.method} {normalise_path(self.path)}"


def operations(doc: Dict[str, Any]) -> Dict[Tuple[str, str], Operation]:
    found: Dict[Tuple[str, str], Operation] = {}
    for path, item in doc.get("paths", {}).items():
        for method, spec in item.items():
            if method.lower() in HTTP_METHODS:
                op = Operation(method.upper(), path, spec, list(item.get("parameters", ())))
                if op.key in found:
                    raise ValueError(f"{op.name} is served twice: {found[op.key].path} and {path}")
                found[op.key] = op
    return found


def parameter_table(doc: Document, op: Operation) -> Dict[str, Tuple[bool, Any]]:
    """`in:name -> (required, schema)`; a path parameter is `path[position]`, a header `header:lower-case-name`."""
    template = path_parameters(op.path)
    table: Dict[str, Tuple[bool, Any]] = {}
    for raw in list(op.shared) + list(op.spec.get("parameters", ())):
        p = doc.deref(raw)
        where, name = p.get("in", "query"), str(p.get("name", ""))
        if where == "path":
            key = f"path[{template.index(name)}]" if name in template else f"path:{name}"
        elif where == "header":
            key = f"header:{name.lower()}"
        else:
            key = f"{where}:{name}"
        table[key] = (bool(p.get("required", False)), p.get("schema", {}))
    return table


def media(content: Dict[str, Any]) -> Dict[str, Any]:
    """`media type -> schema node` with the parameters of the type (`; charset=utf-8`) left off and the case folded."""
    return {mt.split(";")[0].strip().lower(): body.get("schema", {}) for mt, body in (content or {}).items()}


def success_codes(spec: Dict[str, Any]) -> List[str]:
    return sorted(code for code in spec.get("responses", {}) if str(code).upper().startswith("2"))


def compare_operation(app: Document, file: Document, a: Operation, b: Operation, sink: Sink) -> None:
    name = a.name

    def note(where: str, what: str) -> None:
        sink.add(name, where, what)

    # parameters
    ta, tb = parameter_table(app, a), parameter_table(file, b)
    for key in sorted(set(ta) - set(tb)):
        note(f"param {key}", "only in app")
    for key in sorted(set(tb) - set(ta)):
        note(f"param {key}", "only in file")
    for key in sorted(set(ta) & set(tb)):
        if ta[key][0] != tb[key][0]:
            note(f"param {key}", "required only in app" if ta[key][0] else "required only in file")
        Walker(app, file, sink, nullable_matters=False).run(f"{name} param {key}", ta[key][1], tb[key][1])

    # request body
    ra, rb = app.deref(a.spec.get("requestBody")), file.deref(b.spec.get("requestBody"))
    if (ra is None) != (rb is None):
        note("request", "body only in app" if rb is None else "body only in file")
    elif ra is not None:
        ma, mb = media(ra.get("content", {})), media(rb.get("content", {}))
        for mt in sorted(set(ma) - set(mb)):
            note("request", f"media type only in app {mt}")
        for mt in sorted(set(mb) - set(ma)):
            note("request", f"media type only in file {mt}")
        if bool(ra.get("required", False)) != bool(rb.get("required", False)):
            note("request", "body required only in app" if ra.get("required") else "body required only in file")
        for mt in sorted(set(ma) & set(mb)):
            Walker(app, file, sink).run(f"{name} request" + ("" if mt == JSON else f" {mt}"), ma[mt], mb[mt], schemaless_ok=mt != JSON)

    # 2xx responses
    ca, cb = success_codes(a.spec), success_codes(b.spec)
    for code in sorted(set(ca) - set(cb)):
        note("responses", f"status {code} only in app")
    for code in sorted(set(cb) - set(ca)):
        note("responses", f"status {code} only in file")
    for code in sorted(set(ca) & set(cb)):
        pa, pb = app.deref(a.spec["responses"][code]), file.deref(b.spec["responses"][code])
        ma, mb = media(pa.get("content", {})), media(pb.get("content", {}))
        if (not ma) != (not mb):
            note(code, "body only in app" if ma else "body only in file")
            continue
        for mt in sorted(set(ma) - set(mb)):
            note(code, f"media type only in app {mt}")
        for mt in sorted(set(mb) - set(ma)):
            note(code, f"media type only in file {mt}")
        for mt in sorted(set(ma) & set(mb)):
            Walker(app, file, sink).run(f"{name} {code}" + ("" if mt == JSON else f" {mt}"), ma[mt], mb[mt], schemaless_ok=mt != JSON)


@dataclass
class Result:
    operations: List[str]                        # differences of the operation sets: never listed
    drift: Dict[str, str]                        # id -> category: listed in tests/data/contract_drift_allow.json until fixed
    scope: Dict[str, str]                        # id -> the schema or operation it belongs to
    reached: Dict[str, List[str]]                # schema of the file -> the places (operation and status) that reach it


def compare(app_doc: Dict[str, Any], file_doc: Dict[str, Any]) -> Result:
    """Every difference between the document the application serves and the one in the repository."""
    app, file = Document(app_doc), Document(file_doc)
    served, written = operations(app_doc), operations(file_doc)
    ops = [f"{m} {p}: only in app" for m, p in sorted(set(served) - set(written))]
    ops += [f"{m} {p}: only in file" for m, p in sorted(set(written) - set(served))]
    sink = Sink()
    for key in sorted(set(served) & set(written)):
        compare_operation(app, file, served[key], written[key], sink)
    ids = sorted(sink.category)
    return Result(ops, {i: sink.category[i] for i in ids}, {i: sink.scope[i] for i in ids},
                  {name: sorted(places) for name, places in sorted(sink.reached.items())})


# ---- the list of known drift ----------------------------------------------------------------------------------------------------------
def load_allow_list(path: Path = ALLOW_LIST) -> Dict[str, str]:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def reason_for(category_name: str) -> str:
    return REASONS.get(category_name, DEFAULT_REASON)


def write_allow_list(drift: Dict[str, str], path: Path = ALLOW_LIST, reason: Optional[str] = None) -> Dict[str, str]:
    """The list as it is after `--update`: the reason of an entry that survives is kept (one that is still the bare default is made the
    reason of its category), a new entry gets `reason`, or the one of its category."""
    previous = load_allow_list(path)
    fresh = {}
    for ident in sorted(drift):
        kept = previous.get(ident)
        if kept is None or (kept == DEFAULT_REASON and reason is None):
            fresh[ident] = reason or reason_for(drift[ident])
        else:
            fresh[ident] = kept
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(fresh, indent=1, ensure_ascii=False, sort_keys=True) + "\n", encoding="utf-8")
    return fresh


def check(result: Result, allow: Dict[str, str]) -> Tuple[List[str], List[str]]:
    """(differences that are not on the list, listed entries that are not differences any more)."""
    return sorted(set(result.drift) - set(allow)), sorted(set(allow) - set(result.drift))


# ---- the command line ----------------------------------------------------------------------------------------------------------------
def report(result: Result, allow: Dict[str, str], raw: bool = False) -> str:
    if raw:
        return "\n".join(list(result.operations) + list(result.drift))
    lines: List[str] = []
    if result.operations:
        lines += ["OPERATIONS (never listed; fix openapi.json):"] + [f"  {o}" for o in result.operations] + [""]
    by_scope: Dict[str, List[str]] = collections.defaultdict(list)
    for ident, scope in result.scope.items():
        by_scope[scope].append(ident[len(scope):].lstrip(": "))
    lines.append(f"{len(result.drift)} differences in {len(by_scope)} schemas and operations ({len(allow)} on the list):")
    lines += [f"  {n:5d}  {kind}" for kind, n in collections.Counter(result.drift.values()).most_common()]
    lines.append("")
    for scope, rest in sorted(by_scope.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        places = result.reached.get(scope, [])
        lines.append(f"{scope}  ({len(rest)})" + (f"  reached from {len(places)}: {', '.join(places[:3])}{' ...' if len(places) > 3 else ''}" if places else ""))
        lines += [f"    {r}" for r in rest]
    new, stale = check(result, allow)
    lines += ["", f"not on the list: {len(new)}; on the list and gone: {len(stale)}"]
    return "\n".join(lines)


def _isolate_home(force: bool = False) -> None:
    """The application is only built, never run, but nothing here may read or write the owner's installation either. A process that
    has imported `ligandry` already (the test suite) has a home of its own, and the variable `LIGANDRY_DRIFT_KEEP_HOME` keeps yours."""
    if not force and ("ligandry" in sys.modules or os.environ.get("LIGANDRY_DRIFT_KEEP_HOME")):
        return
    home = tempfile.mkdtemp(prefix="ligandry-drift-")
    atexit.register(shutil.rmtree, home, ignore_errors=True)
    os.environ["LIGANDRY_HOME"] = home
    os.environ["LIGANDRY_DATA"] = os.path.join(home, "data")
    os.environ["XDG_DATA_HOME"] = os.path.join(home, "xdg")


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--report", action="store_true", help="print every difference (the default)")
    mode.add_argument("--check", action="store_true", help="exit 1 when the differences and the list disagree")
    mode.add_argument("--update", action="store_true", help="rewrite the list of known drift from the current differences")
    parser.add_argument("--raw", action="store_true", help="with --report: only the ids")
    parser.add_argument("--reason", default=None, help="with --update: the reason given to new entries (default: the one of their category)")
    args = parser.parse_args(argv)
    _isolate_home()
    result = compare(served_document(), contract_document())
    allow = load_allow_list()
    if args.update:
        if result.operations:
            print("The two documents serve different operations; fix openapi.json first (they are never listed):", file=sys.stderr)
            print("\n".join(f"  {o}" for o in result.operations), file=sys.stderr)
            return 1
        fresh = write_allow_list(result.drift, reason=args.reason)
        added, dropped = len(set(fresh) - set(allow)), len(set(allow) - set(fresh))
        print(f"{ALLOW_LIST.relative_to(ROOT)}: {len(fresh)} entries (was {len(allow)}; {added} added, {dropped} dropped)")
        return 0
    if args.check:
        new, stale = check(result, allow)
        print(f"{len(result.operations)} operation differences, {len(new)} differences not on the list, {len(stale)} listed entries gone")
        for line in result.operations + new + [f"gone: {s}" for s in stale]:
            print("  " + line)
        return 1 if result.operations or new or stale else 0
    print(report(result, allow, raw=args.raw))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
