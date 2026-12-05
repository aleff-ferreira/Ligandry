"""`x-ligandry` annotations for every engine parameter (UX_SPEC 10.7; API_CONTRACT 4.17): what the form generator needs
so that no documentation is necessary. The structure (level, group, bands, defaults, cross-field rules, kind, cost
kind) lives here; the words (label, help, unit, cost sentence, option labels) live in the message catalogue under
`engines.<engine>.param.<key>.*`, so the browser, the CLI and exports share them. A property without an annotation
fails `annotate()` loudly rather than shipping a nameless control.

Every property carries (`XLigandryProperty`): `label`, `help`, `unit`, `level` (`basic` shown by default, `advanced`
behind Fine-tuning, `managed` set by Ligandry and read-only in Review, `expert` only with Expert controls on),
`group` (one of the thirteen of 4.17), `recommended` (a `Range {low, high}` drawn on the control, separate from the
hard limit in the JSON schema), `engine_default` (what Reset restores; it can differ from Ligandry's default: `gbest`,
`thread`, `savings_per_complex`, `num_workers`), `requires` and `visible_if` (expressions, below), `warnings` (rule ids
the parameter takes part in), `cost_hint` (`{kind, text, evidence}` for the price tag), `honoured` (false when the
adapter ignores the value today), `index_base` (device fields), `kind` (which control to draw) and `presets` (preset
id -> the value that preset sets). The schema root carries `presets`, `groups`, `rules` and `managed`.

The tiny expression language of `requires` and `visible_if` (the browser evaluates the same strings locally; the
server enforces them in `POST /api/plan`): field names (dotted for host facts: `features.receptor_flex`), the
literals `true`, `false`, `null`, numbers and quoted strings, lists `[a, b]`, the comparisons `==`, `!=`, `<`, `<=`,
`>`, `>=`, `in`, `not in`, and `and`, `or`, `not` with parentheses. A bare name means "is set" (not null).
`evaluate()` and `holds()` implement it here.
"""

from __future__ import annotations

import re
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from ..messages import load
from .evidence import ENGINE_DOCS, ESTIMATE, UNVERIFIED

GROUPS: Tuple[Tuple[str, str], ...] = (                 # id, title; the order is the one the form uses
    ("inputs", "Inputs"), ("search_region", "Search region"), ("search_effort", "Search effort"), ("scoring", "Scoring"),
    ("protein", "Protein"), ("protein_flexibility", "Protein flexibility"), ("prediction", "Prediction"),
    ("affinity", "Affinity"), ("results", "Results"), ("hardware", "Hardware"), ("reproducibility", "Reproducibility"),
    ("mode", "Mode"), ("algorithm", "Algorithm"))
GROUP_TITLES = {gid: title for gid, title in GROUPS}
GROUP_IDS = {title: gid for gid, title in GROUPS}
LEVELS = ("basic", "advanced", "managed", "expert")
KINDS = ("file", "device", "seed", "number", "choice", "switch", "text", "residues")
COST_KINDS = ("time", "disk", "vram", "accuracy")
SHORT = {"autodock-gpu": "adg", "gnina": "gn", "vina-gpu": "vg", "boltz2": "b2", "dynamicbind": "db", "cellgemma": "cg"}
RECEPTOR_FLEX = "features.receptor_flex == true"       # visible only once flexible side chains work end to end (U14)
SCREENING_OFF = "mode != 'hts'"                        # DynamicBind: no effect in screening mode (API_CONTRACT 4.17)


# ---- the expression language ---------------------------------------------------------------------------------------
_TOKEN = re.compile(r"\s*(?:(?P<num>-?\d+(?:\.\d+)?)|(?P<str>'[^']*'|\"[^\"]*\")|(?P<name>[A-Za-z_][A-Za-z0-9_.]*)"
                    r"|(?P<op>==|!=|<=|>=|<|>|\(|\)|\[|\]|,))")
_KEYWORDS = {"and", "or", "not", "in", "true", "false", "null"}


class ExpressionError(ValueError):
    """The expression is not in the tiny language above."""


def _tokens(expr: str) -> List[Tuple[str, Any]]:
    out: List[Tuple[str, Any]] = []
    pos = 0
    text = expr.strip()
    while pos < len(text):
        m = _TOKEN.match(text, pos)
        if not m or m.end() == pos:
            raise ExpressionError(f"cannot read {text[pos:pos + 12]!r} in {expr!r}")
        pos = m.end()
        if m.group("num") is not None:
            raw = m.group("num")
            out.append(("num", float(raw) if "." in raw else int(raw)))
        elif m.group("str") is not None:
            out.append(("str", m.group("str")[1:-1]))
        elif m.group("name") is not None:
            name = m.group("name")
            out.append(("kw", name) if name in _KEYWORDS else ("name", name))
        else:
            out.append(("op", m.group("op")))
    return out


class _Parser:
    def __init__(self, expr: str, values: Mapping[str, Any]):
        self.tokens, self.pos, self.values, self.expr = _tokens(expr), 0, values, expr

    def _peek(self) -> Optional[Tuple[str, Any]]:
        return self.tokens[self.pos] if self.pos < len(self.tokens) else None

    def _take(self, kind: str, value: Any = None) -> Tuple[str, Any]:
        tok = self._peek()
        if tok is None or tok[0] != kind or (value is not None and tok[1] != value):
            raise ExpressionError(f"expected {value or kind} in {self.expr!r}")
        self.pos += 1
        return tok

    def _is(self, kind: str, value: Any) -> bool:
        tok = self._peek()
        return tok is not None and tok[0] == kind and tok[1] == value

    def parse(self) -> Any:
        value = self._or()
        if self._peek() is not None:
            raise ExpressionError(f"unexpected {self._peek()[1]!r} in {self.expr!r}")
        return value

    def _or(self) -> Any:
        left = self._and()
        while self._is("kw", "or"):
            self.pos += 1
            right = self._and()
            left = _truth(left) or _truth(right)
        return left

    def _and(self) -> Any:
        left = self._not()
        while self._is("kw", "and"):
            self.pos += 1
            right = self._not()
            left = _truth(left) and _truth(right)
        return left

    def _not(self) -> Any:
        if self._is("kw", "not"):
            self.pos += 1
            return not _truth(self._not())
        return self._comparison()

    def _comparison(self) -> Any:
        left = self._primary()
        tok = self._peek()
        if tok is None:
            return left
        if tok[0] == "op" and tok[1] in ("==", "!=", "<", "<=", ">", ">="):
            self.pos += 1
            right = self._primary()
            return _compare(tok[1], left, right)
        if tok[0] == "kw" and tok[1] == "in":
            self.pos += 1
            return _contains(self._primary(), left)
        if tok[0] == "kw" and tok[1] == "not" and self.pos + 1 < len(self.tokens) and self.tokens[self.pos + 1] == ("kw", "in"):
            self.pos += 2
            return not _contains(self._primary(), left)
        return left

    def _primary(self) -> Any:
        tok = self._peek()
        if tok is None:
            raise ExpressionError(f"unexpected end of {self.expr!r}")
        kind, value = tok
        if kind in ("num", "str"):
            self.pos += 1
            return value
        if kind == "kw" and value in ("true", "false", "null"):
            self.pos += 1
            return {"true": True, "false": False, "null": None}[value]
        if kind == "name":
            self.pos += 1
            return _lookup(self.values, value)
        if kind == "op" and value == "(":
            self.pos += 1
            inner = self._or()
            self._take("op", ")")
            return inner
        if kind == "op" and value == "[":
            self.pos += 1
            items: List[Any] = []
            while not self._is("op", "]"):
                items.append(self._or())
                if self._is("op", ","):
                    self.pos += 1
            self._take("op", "]")
            return items
        raise ExpressionError(f"unexpected {value!r} in {self.expr!r}")


def _lookup(values: Mapping[str, Any], dotted: str) -> Any:
    current: Any = values
    for part in dotted.split("."):
        if isinstance(current, Mapping) and part in current:
            current = current[part]
        else:
            return getattr(current, part, None) if not isinstance(current, Mapping) and current is not None else None
    return current


def _truth(value: Any) -> bool:
    return value if isinstance(value, bool) else value is not None and value is not False


def _compare(op: str, left: Any, right: Any) -> bool:
    if op == "==":
        return left == right
    if op == "!=":
        return left != right
    if left is None or right is None:
        return False
    try:
        return {"<": left < right, "<=": left <= right, ">": left > right, ">=": left >= right}[op]
    except TypeError:
        return False


def _contains(container: Any, item: Any) -> bool:
    if isinstance(container, (list, tuple, set, frozenset)):
        return item in container
    if isinstance(container, str) and isinstance(item, str):
        return item in container
    return False


def evaluate(expr: str, values: Mapping[str, Any]) -> Any:
    """The value of an expression over `values` (parameter values plus host facts under `features`)."""
    return _Parser(expr, values).parse()


def holds(expr: str, values: Mapping[str, Any]) -> bool:
    """Whether a `requires` or `visible_if` expression is satisfied; a bare name holds when the field is set."""
    return _truth(evaluate(expr, values))


# ---- the annotation table -------------------------------------------------------------------------------------------
def _p(level: str, group: str, engine_default: Any = None, *, kind: Optional[str] = None,
       recommended: Optional[Tuple[float, float]] = None, requires: Sequence[str] = (), visible_if: Optional[str] = None,
       warnings: Sequence[str] = (), cost: Optional[Tuple[str, str]] = None, unit: Optional[str] = None,
       honoured: bool = True, index_base: Optional[int] = None, options: Optional[Sequence[str]] = None,
       decision: Optional[str] = None) -> Dict[str, Any]:
    if level not in LEVELS or group not in GROUP_TITLES:
        raise ValueError(f"bad level/group {level!r}/{group!r}")
    if kind is not None and kind not in KINDS:
        raise ValueError(f"bad kind {kind!r}")
    if cost is not None and cost[0] not in COST_KINDS:
        raise ValueError(f"bad cost kind {cost[0]!r}")
    return {"level": level, "group": group, "engine_default": engine_default, "kind": kind, "recommended": recommended,
            "requires": list(requires), "visible_if": visible_if, "warnings": list(warnings), "cost": cost, "unit": unit,
            "honoured": honoured, "index_base": index_base, "options": list(options) if options else None, "decision": decision}


_TIME, _DISK, _VRAM, _ACC = "time", "disk", "vram", "accuracy"

ANNOTATIONS: Dict[str, Dict[str, Dict[str, Any]]] = {
    "autodock-gpu": {
        "maps_fld": _p("managed", "search_region", kind="file", cost=(_TIME, ESTIMATE)),
        "flexres": _p("advanced", "protein_flexibility", kind="file", visible_if=RECEPTOR_FLEX),
        "nrun": _p("basic", "search_effort", 20, recommended=(20, 100), warnings=["ADG-RUNS-LOW"], cost=(_TIME, ESTIMATE)),
        "lsmet": _p("advanced", "search_effort", "ad", warnings=["ADG-LS-HEUR", "ADG-LS-NOT-DOCKING"],
                    options=["ad", "sw", "sd", "fire"], requires=["lsmet in ['ad', 'sw'] or heuristics == false"]),
        "heuristics": _p("basic", "search_effort", True, warnings=["ADG-LS-HEUR"]),
        "heurmax": _p("advanced", "search_effort", 12_000_000, recommended=(12_000_000, 50_000_000),
                      warnings=["ADG-BUDGET-CAP"], cost=(_TIME, ESTIMATE)),
        "nev": _p("basic", "search_effort", None, recommended=(500_000, 1_000_000), visible_if="heuristics == false",
                  cost=(_TIME, ESTIMATE)),
        "ngen": _p("advanced", "search_effort", 42_000),
        "autostop": _p("advanced", "search_effort", True, cost=(_TIME, ESTIMATE)),
        "asfreq": _p("advanced", "search_effort", 5, recommended=(5, 5)),
        "stopstd": _p("advanced", "search_effort", 0.15, recommended=(0.05, 0.3), unit="kcal/mol"),
        "psize": _p("advanced", "search_effort", 150, recommended=(150, 150), cost=(_TIME, ESTIMATE)),
        "lsit": _p("advanced", "search_effort", 300, recommended=(100, 300), cost=(_TIME, ESTIMATE)),
        "rmstol": _p("advanced", "results", 2.0, recommended=(1.5, 2.5), unit="Å"),
        "gbest": _p("managed", "results", False),
        "xmloutput": _p("managed", "results", True),
        "device": _p("advanced", "hardware", 1, kind="device", index_base=1),
        "all_devices": _p("advanced", "hardware", False),
        "seed": _p("basic", "reproducibility", None, kind="seed"),
    },
    "gnina": {
        "exhaustiveness": _p("basic", "search_effort", 8, recommended=(4, 64), warnings=["GN-EXH-BOX"], cost=(_TIME, ESTIMATE)),
        "num_modes": _p("advanced", "results", 9, recommended=(3, 9)),
        "cnn_scoring": _p("basic", "scoring", "rescore", warnings=["GN-CNN-SLOW", "GN-CNN-INVALID"],
                          options=["none", "rescore", "refinement", "metrorescore", "metrorefine", "all"], cost=(_TIME, ESTIMATE)),
        "autobox_ligand": _p("managed", "search_region", kind="file"),
        "autobox_add": _p("advanced", "search_region", 4.0, recommended=(3, 8), unit="Å"),
        "flexdist_ligand": _p("advanced", "protein_flexibility", kind="file", visible_if=RECEPTOR_FLEX,
                              requires=["flexdist != null"], warnings=["GN-FLEX-PAIR"]),
        "flexdist": _p("advanced", "protein_flexibility", visible_if=RECEPTOR_FLEX, requires=["flexdist_ligand != null"],
                       warnings=["GN-FLEX-PAIR"], recommended=(3.0, 4.0), unit="Å", cost=(_TIME, ESTIMATE)),
        "minimize": _p("advanced", "mode", False),
        "score_only": _p("advanced", "mode", False),
        "cpu": _p("advanced", "hardware", None, warnings=["GN-CPU-OVERSUB"], cost=(_TIME, ESTIMATE)),
        "device": _p("advanced", "hardware", 0, kind="device", index_base=0),
        "seed": _p("basic", "reproducibility", None, kind="seed"),
    },
    "vina-gpu": {
        "variant": _p("managed", "algorithm", "AutoDock-Vina-GPU-2.1", honoured=False,
                      options=["AutoDock-Vina-GPU-2.1", "QuickVina2-GPU-2.1", "QuickVina-W-GPU-2.1"]),
        "thread": _p("basic", "search_effort", 8000, recommended=(4000, 10000), cost=(_TIME, ENGINE_DOCS)),
        "search_depth": _p("advanced", "search_effort", None, cost=(_TIME, ENGINE_DOCS)),
        "num_modes": _p("advanced", "results", 9),
        "opencl_binary_path": _p("managed", "hardware", kind="file"),
        "seed": _p("basic", "reproducibility", None, kind="seed"),
    },
    "boltz2": {
        "protein_chain": _p("basic", "protein", None, warnings=["B2-CHAINS"]),
        "protein_sequence": _p("advanced", "protein"),
        "predict_affinity": _p("basic", "prediction", True, cost=(_TIME, UNVERIFIED)),
        "primary_score": _p("basic", "prediction", "binder_probability", options=["binder_probability", "affinity_value"]),
        "msa": _p("basic", "prediction", "server", decision="msa_server", cost=(_TIME, UNVERIFIED)),
        "msa_cache": _p("managed", "protein", kind="file"),
        "pocket_residues": _p("advanced", "prediction", kind="residues"),
        "pocket_max_distance": _p("advanced", "prediction", 6, recommended=(6, 8), unit="Å"),
        "pocket_force": _p("advanced", "prediction", False),
        "diffusion_samples": _p("advanced", "search_effort", 1, cost=(_TIME, UNVERIFIED)),
        "recycling_steps": _p("advanced", "search_effort", 3, cost=(_TIME, UNVERIFIED)),
        "sampling_steps": _p("advanced", "search_effort", 200, cost=(_TIME, UNVERIFIED)),
        "diffusion_samples_affinity": _p("advanced", "affinity", 5, cost=(_TIME, UNVERIFIED)),
        "sampling_steps_affinity": _p("advanced", "affinity", 200, cost=(_TIME, UNVERIFIED)),
        "affinity_mw_correction": _p("advanced", "affinity", False),
        "use_potentials": _p("advanced", "search_effort", False, cost=(_TIME, UNVERIFIED)),
        "devices": _p("advanced", "hardware", 1),
        "accelerator": _p("advanced", "hardware", "gpu", options=["gpu", "cpu"]),
        "no_kernels": _p("advanced", "hardware", False),
        "output_format": _p("managed", "results", "mmcif", options=["pdb", "mmcif"]),
        "seed": _p("basic", "reproducibility", None, kind="seed"),
    },
    "dynamicbind": {
        "savings_per_complex": _p("advanced", "results", 10),
        "samples_per_complex": _p("basic", "search_effort", 10, recommended=(5, 40), cost=(_TIME, UNVERIFIED)),
        "inference_steps": _p("advanced", "search_effort", 20, recommended=(20, 20), cost=(_TIME, UNVERIFIED)),
        "device": _p("advanced", "hardware", 0, kind="device", index_base=0),
        "num_workers": _p("managed", "hardware", 20, honoured=False, visible_if=SCREENING_OFF),
        "no_relax": _p("managed", "results", False, honoured=False, visible_if=SCREENING_OFF),
        "rigid_protein": _p("basic", "protein_flexibility", False),
        "seed": _p("basic", "reproducibility", 42, kind="seed"),
        "python": _p("managed", "hardware", kind="file"),
        "relax_python": _p("managed", "hardware", kind="file"),
    },
    "cellgemma": {
        "dataset": _p("basic", "inputs", "tahoe", options=["tahoe", "l1000", "emeraldbay", "sciplex"]),
        "concentration": _p("basic", "inputs", 0.5, unit="µM"),
        "cell_index": _p("advanced", "inputs", 0),
        "baseline_file": _p("advanced", "inputs", kind="file"),
        "readout": _p("basic", "results", "response_strength", options=["response_strength", "signature"], warnings=["CG-NO-SIGNATURE"],
                      requires=["readout != 'signature' or up_genes != null or down_genes != null"]),
        "up_genes": _p("basic", "results", kind="text", visible_if="readout == 'signature'"),
        "down_genes": _p("basic", "results", kind="text", visible_if="readout == 'signature'"),
        "n_samples": _p("basic", "search_effort", 1, recommended=(1, 5), cost=(_TIME, UNVERIFIED)),
        "temperature": _p("advanced", "search_effort", 0.7, recommended=(0.7, 0.7)),
        "max_new_tokens": _p("advanced", "search_effort", 8192, recommended=(8192, 8192), cost=(_TIME, UNVERIFIED)),
        "seed": _p("basic", "reproducibility", None, kind="seed"),
        "precision": _p("managed", "hardware", "auto", options=["auto", "bf16", "8bit", "4bit"], warnings=["CG-SMALL-GPU"], cost=(_VRAM, UNVERIFIED)),
        "max_gpu_memory_gb": _p("advanced", "hardware", unit="GB"),
        "device": _p("advanced", "hardware", 0, kind="device", index_base=0),
        "save_expression": _p("advanced", "results", True),
    },
}


def _kind_of(key: str, prop: Mapping[str, Any], meta: Mapping[str, Any]) -> str:
    if meta.get("kind"):
        return meta["kind"]
    if key == "seed":
        return "seed"
    if prop.get("enum") or meta.get("options"):
        return "choice"
    typ = prop.get("type")
    if typ == "boolean":
        return "switch"
    if typ in ("integer", "number"):
        return "number"
    if typ == "array":
        return "residues"
    return "text"


def _copy(engine_id: str, key: str, meta: Dict[str, Any]) -> Dict[str, Any]:
    """label, help, unit, cost_hint and option labels from the catalogue; label and help are mandatory."""
    cat, short = load(), SHORT[engine_id]
    base = f"engines.{short}.param.{key}"
    out: Dict[str, Any] = {"label": cat.text(f"{base}.label"), "help": cat.text(f"{base}.help")}
    out["unit"] = meta.get("unit") or (cat.text(f"{base}.unit") if cat.has(f"{base}.unit") else None)
    if meta.get("cost"):
        kind, evidence = meta["cost"]
        out["cost_hint"] = {"kind": kind, "text": cat.text(f"{base}.cost"), "evidence": evidence}
    else:
        out["cost_hint"] = None
    if meta.get("options"):
        out["option_labels"] = {v: cat.text(f"{base}.option.{v}") for v in meta["options"]}
    return out


def property_annotation(engine_id: str, key: str, prop: Mapping[str, Any]) -> Dict[str, Any]:
    """The complete `x-ligandry` block of one property (API_CONTRACT 4.17 `XLigandryProperty`)."""
    from . import presets as _presets

    meta = ANNOTATIONS[engine_id][key]
    band = meta.get("recommended")
    x = {**_copy(engine_id, key, meta), "level": meta["level"], "group": GROUP_TITLES[meta["group"]],
         "recommended": {"low": band[0], "high": band[1]} if band else None, "engine_default": meta.get("engine_default"),
         "requires": list(meta.get("requires", [])), "visible_if": meta.get("visible_if"),
         "warnings": list(meta.get("warnings", [])), "honoured": bool(meta.get("honoured", True)),
         "index_base": meta.get("index_base"), "kind": _kind_of(key, prop, meta),
         "presets": _presets.values_by_property(engine_id).get(key, {})}
    if meta.get("decision"):
        x["decision"] = meta["decision"]
    return x


def root_annotation(engine_id: str, props: Mapping[str, Any]) -> Dict[str, Any]:
    """The schema root's `x-ligandry` (API_CONTRACT 4.17 `XLigandryRoot`): presets, groups, rules, managed."""
    from . import presets as _presets
    from . import rules as _rules

    table = ANNOTATIONS[engine_id]
    used = {table[k]["group"] for k in props}
    groups = [{"id": gid, "title": title, "order": i} for i, (gid, title) in enumerate(GROUPS) if gid in used]
    managed = [k for k in props if table[k]["level"] == "managed"]
    return {"presets": _presets.describe_presets(engine_id), "groups": groups, "rules": _rules.rule_docs(engine_id),
            "managed": managed}


def annotate(engine_id: str, schema: Dict[str, Any]) -> Dict[str, Any]:
    """The schema with a complete `x-ligandry` block on every property and on the root; raises when one is missing.
    `required` never lists a managed property (`maps_fld`: the platform builds the maps, defect 6.1.1 [N])."""
    table = ANNOTATIONS[engine_id]
    props: Dict[str, Any] = schema.get("properties", {})
    missing = sorted(set(props) - set(table))
    if missing:
        raise KeyError(f"{engine_id}: no x-ligandry annotation for {missing}")
    out = {**schema, "properties": {}}
    for key, prop in props.items():
        out["properties"][key] = {**prop, "x-ligandry": property_annotation(engine_id, key, prop)}
    managed = {k for k in props if table[k]["level"] == "managed"}
    out["required"] = [k for k in schema.get("required", []) if k not in managed]
    out["x-ligandry"] = root_annotation(engine_id, props)
    return out


def annotated_keys(engine_id: str) -> List[str]:
    return list(ANNOTATIONS[engine_id])


def managed_keys(engine_id: str) -> List[str]:
    return [k for k, meta in ANNOTATIONS[engine_id].items() if meta["level"] == "managed"]
