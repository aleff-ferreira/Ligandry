"""Engine parameters against the engine's own schema (F078, F079).

`POST /api/plan` takes `engines[].params` as free-form JSON and used to build the command without looking at a value:
`--nrun 99999`, `--asfreq 0` or `--seed -1` planned fine and then failed every batch. AutoDock-GPU stops with its own message
when a value is outside the range it enforces (read from `host/src/getparameters.cpp` and `common/defines.h` of the installed
source), and reads `--seed` as an unsigned 32-bit number, so -1 became 4294967295 and 4294967297 became 1 while the plan, the
record and the Methods said the seed that was typed. Boltz-2 does the other thing: a seed outside 0 to 4294967295 becomes 0
(pytorch-lightning's `seed_everything`).

A value is checked against the schema the engine publishes: its `minimum`, `maximum` and `exclusiveMaximum`, its `enum`, and
that a whole number is one. The result is one blocker per parameter, with the range in words, in the catalogue's sentences
(`engines.E_PARAM_INVALID`); the planner puts them in the engine's rules next to the rules of `engines.rules`.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Mapping, Optional, Sequence

from ..messages import notice
from .evidence import ENGINE_DOCS


def _number(value: Any) -> Optional[float]:
    """The number a value stands for, as the command line would carry it (`str(value)`); None when it is not one."""
    if isinstance(value, bool):
        return None
    if isinstance(value, str):
        try:
            value = float(value.strip())
        except ValueError:
            return None
    if isinstance(value, (int, float)) and math.isfinite(value):
        return float(value)
    return None


def _shown(x: Any) -> str:
    return f"{int(x):,}" if float(x).is_integer() else f"{x:g}"


def _range_words(prop: Mapping[str, Any]) -> str:
    """The values a numeric property accepts, in words."""
    kind = "a whole number" if prop.get("type") == "integer" else "a number"
    low, high, below = prop.get("minimum"), prop.get("maximum"), prop.get("exclusiveMaximum")
    if low is not None and high is not None:
        return f"{kind} from {_shown(low)} to {_shown(high)}"
    if low is not None and below is not None:
        return f"{kind} from {_shown(low)} up to but not including {_shown(below)}"
    if low is not None:
        return f"{kind} of at least {_shown(low)}"
    if high is not None:
        return f"{kind} of at most {_shown(high)}"
    if below is not None:
        return f"{kind} below {_shown(below)}"
    return kind


def violation(prop: Mapping[str, Any], value: Any) -> Optional[str]:
    """What the schema property wants instead of `value`, in words; None when the value is acceptable."""
    options = prop.get("enum")
    if options is not None:
        return None if value in options else "one of " + ", ".join(str(o) for o in options)
    if prop.get("type") not in ("integer", "number"):
        return None
    wants = _range_words(prop)
    number = _number(value)
    if number is None or (prop.get("type") == "integer" and not number.is_integer()):
        return wants
    low, high, below = prop.get("minimum"), prop.get("maximum"), prop.get("exclusiveMaximum")
    if (low is not None and number < low) or (high is not None and number > high) or (below is not None and number >= below):
        return wants
    return None


def beyond_the_rules(found: Sequence[Dict[str, Any]], rule_notices: Sequence[Mapping[str, Any]]) -> List[Dict[str, Any]]:
    """The parameter problems whose field a rule blocker (`engines.rules`) already names: the rule says it better, with the fix
    (GN-CNN-INVALID says that 'metrics_rescore' is not a scoring mode, which the schema's list of options says too)."""
    from .rules import RULE_META

    named = {field for n in rule_notices if n.get("severity") == "blocker" for field in RULE_META.get(n["code"], {}).get("fields", ())}
    return [p for p in found if p["id"].rsplit(":", 1)[-1] not in named]


def problems(engine: Any, params: Mapping[str, Any], seeds: Sequence[int] = ()) -> List[Dict[str, Any]]:
    """One blocker for every parameter the engine's schema does not accept. `seeds` are the seeds the plan will run (one per
    replicate): the first of them outside the seed's range is reported like a parameter."""
    props: Dict[str, Any] = dict(engine.schema().get("properties") or {})
    checked: Dict[str, Any] = {key: value for key, value in params.items() if value is not None}
    if "seed" in props:
        for value in [checked.get("seed"), *seeds]:
            if value is not None and violation(props["seed"], value) is not None:
                checked["seed"] = value
                break
    out: List[Dict[str, Any]] = []
    for key, value in checked.items():
        prop = props.get(key)
        wants = violation(prop, value) if prop else None
        if wants is None:
            continue
        label = (prop.get("x-ligandry") or {}).get("label") or prop.get("title") or key
        n = notice("E_PARAM_INVALID", "blocker", subject={"kind": "engine", "id": engine.id}, evidence=ENGINE_DOCS, engine=engine.name,
                   label=label, field=key, value=value if not isinstance(value, float) else f"{value:g}", range=wants)
        n["id"] = f"E_PARAM_INVALID:{engine.id}:{key}"              # one instance per parameter, unique in the plan
        out.append(n)
    return out
