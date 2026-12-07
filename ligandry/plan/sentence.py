"""The Sentence: one server-written, tokenised text for "what will happen" and "what happened" (UX_SPEC 2.8, MD2).

The same facts render in the future tense on Review and in the past tense on the run header, results, exports and the
Record (HT10). Each token carries its clause status (default, chosen, decision) and a reference to the control it came
from; the page styles and links, never rewrites.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence, Tuple

from .models import SentenceRef, SentenceToken

Tokens = List[SentenceToken]


def fmt_int(n: int) -> str:
    return f"{n:,}"


def fmt_molecules(n: int) -> str:
    return f"{fmt_int(n)} molecule{'s' if n != 1 else ''}"


def fmt_duration(seconds: float) -> str:
    seconds = max(0, int(round(seconds)))
    if seconds < 60:
        return f"{seconds} s"
    minutes = seconds // 60
    if minutes < 60:
        return f"{minutes} min"
    hours, minutes = divmod(minutes, 60)
    if hours < 24:
        return f"{hours} h {minutes} min" if minutes else f"{hours} h"
    days, hours = divmod(hours, 24)
    return f"{days} d {hours} h" if hours else f"{days} d"


def fmt_box(size: Sequence[float], center: Sequence[float]) -> str:
    return (f"{size[0]:.1f} × {size[1]:.1f} × {size[2]:.1f} Å at "
            f"{center[0]:.2f}, {center[1]:.2f}, {center[2]:.2f}")


def fmt_box_exact(size: Sequence[float], center: Sequence[float]) -> str:
    """The box as the engine received it, up to three decimals, for the Methods paragraph: a reader who types these numbers back gets the
    same grid. The one-line sentence keeps `fmt_box` (two decimals), which is enough to recognise a box and too coarse to rebuild one:
    a centre of 9.165 read back as 9.16 moves every map point."""

    def number(value: float) -> str:
        text = f"{float(value):.3f}".rstrip("0").rstrip(".")
        return "0" if text in ("", "-0") else text

    return f"{' × '.join(number(v) for v in size)} Å at {', '.join(number(v) for v in center)}"


def _tok(text: str, status: Optional[str] = None, step: Optional[str] = None, field: str = "") -> SentenceToken:
    ref = SentenceRef(step=step, field=field) if step else None       # type: ignore[arg-type]
    return SentenceToken(text=text, status=status, ref=ref)           # type: ignore[arg-type]


def plain(tokens: Tokens) -> str:
    return "".join(t.text for t in tokens)


def join_names(names: Sequence[str]) -> str:
    names = list(names)
    if not names:
        return ""
    if len(names) == 1:
        return names[0]
    return ", ".join(names[:-1]) + " and " + names[-1]


def headline(n: int, mode: str, median: Optional[float], longest: Optional[int], rigid_bodies: int, needs_you: int,
             frozen_by_user: int, rules_changed: int, audited: int, status: str) -> Tuple[Tokens, Tokens]:
    """The flexibility headline (5.5) and the short form used inside the Sentence. Returns (headline, clause)."""
    if mode == "rigid":
        clause = [_tok("rigid bodies (your choice)", "chosen", "flexibility", "mode")]
    elif audited == 0:
        clause = [_tok("free bonds not audited yet", "decision", "flexibility", "mode")]
    else:
        stats = f"median {median:g} free bonds, longest {longest}" if median is not None else "free bonds being counted"
        if mode == "custom":
            parts = []
            if rules_changed:
                parts.append(f"{rules_changed} rule{'s' if rules_changed != 1 else ''} changed")
            if frozen_by_user:
                parts.append(f"{frozen_by_user} bond{'s' if frozen_by_user != 1 else ''} frozen by you")
            clause = [_tok("flexible, " + join_names(parts) + f": {stats}", "chosen", "flexibility", "mode")]
        else:
            clause = [_tok(f"all free to bend: {stats}", status, "flexibility", "mode")]
    head = [_tok(f"{fmt_molecules(n)}: ", None, "molecules", "count")] + clause + [
        _tok(f". {rigid_bodies} rigid bod{'y' if rigid_bodies == 1 else 'ies'}.", "chosen" if rigid_bodies else "default",
             "flexibility", "rigid"),
        _tok(f" {needs_you} need{'s' if needs_you == 1 else ''} your decision.", "decision" if needs_you else "default",
             "flexibility", "decisions")]
    return head, clause


def sentence(facts: Dict[str, Any], tense: str = "future") -> Tuple[Tokens, str]:
    """Build the Sentence from the facts of a Plan. `facts` keys: n, flex_clause (tokens), chains (str or None),
    receptor (name or None), box ((size, center) or None), engines ([(name, role)]), protein (str), removed ([str]),
    kept ([str]), seed (int or None), seed_status, estimate ((seconds, evidence) or None), policies ([str]), remainder (str or None),
    engines_status, molecules_status; `cell_only` (every engine predicts a cell's response: nothing is docked, no protein or box is used)."""
    past = tense == "past"
    cell_only = bool(facts.get("cell_only"))
    if cell_only:
        tokens: Tokens = [_tok("Predicted how cells responded to " if past else "Predicting how cells respond to ")]
    else:
        tokens = [_tok("Docked " if past else "Docking ")]
    tokens.append(_tok(fmt_molecules(facts['n']), facts.get("molecules_status", "chosen"), "molecules", "count"))
    if not cell_only:
        tokens.append(_tok(" ("))
        tokens.extend(facts["flex_clause"])
        tokens.append(_tok(")"))
    if cell_only:
        pass                                                   # the target stays in the plan but is not part of what is predicted
    elif facts.get("receptor"):
        where = f" into the pocket of {facts['chains']} of " if facts.get("chains") else " into the pocket of "
        if not facts.get("box") and not facts.get("needs_box", True):
            where = " using "
        tokens.append(_tok(where))
        tokens.append(_tok(facts["receptor"], facts.get("target_status", "chosen"), "target", "receptor"))
        if facts.get("box"):
            tokens.append(_tok(" ("))
            tokens.append(_tok(fmt_box(*facts["box"]), "chosen", "pocket", "box"))
            tokens.append(_tok(")"))
        elif facts.get("needs_box", True):
            tokens.append(_tok(" (pocket not chosen)", "decision", "pocket", "box"))
    else:
        tokens.append(_tok(" into a protein not chosen yet", "decision", "target", "receptor"))
    if facts.get("engines"):
        tokens.append(_tok(" with "))
        for i, (name, role) in enumerate(facts["engines"]):
            if i:
                tokens.append(_tok(" and " if i == len(facts["engines"]) - 1 else ", "))
            tokens.append(_tok(f"{name} ({role})" if role else name, facts.get("engines_status", "default"), "engines", name))
    else:
        tokens.append(_tok(" with no engine chosen yet", "decision", "engines", "engines"))
    tokens.append(_tok("."))
    tokens.append(_tok(" " + (facts.get("protein") or "The protein is held rigid.").replace(" is ", " was " if past else " is "),
                       "default", "target", "flexibility"))
    removed = [] if cell_only else (facts.get("removed") or [])
    if removed:
        names = join_names(removed)
        tokens.append(_tok(f" {names[0].upper()}{names[1:]} {'were' if past else 'are'} removed.",
                           facts.get("hetero_status", "default"), "target", "hetero"))
    kept = [] if cell_only else (facts.get("kept") or [])
    if kept:
        tokens.append(_tok(f" {join_names(kept)} {'were' if past else 'are'} kept as part of the protein.",
                           facts.get("hetero_status", "chosen"), "target", "hetero"))
    if facts.get("seed") is not None:
        tokens.append(_tok(f" Seed {facts['seed']}.", facts.get("seed_status", "default"), "engines", "seed"))
    for text in facts.get("policies") or []:
        tokens.append(_tok(" " + text, "chosen", "review", "policy"))
    if facts.get("remainder"):
        tokens.append(_tok(" " + facts["remainder"], "chosen", "review", "remainder"))
    if facts.get("estimate") and not past:
        seconds, evidence = facts["estimate"]
        label = {"measured_here": "measured here", "your_history": "from your runs", "estimate": "estimate, measured on similar",
                 "engine_docs": "from the engine's documentation", "unverified": "not verified"}[evidence]
        tokens.append(_tok(f" About {fmt_duration(seconds)} on this computer ({label}).", "default", "review", "estimate"))
    if facts.get("rigid_ack") and not past:
        tokens.append(_tok(" Every result will carry the tag \"Rigid body (your choice)\".", "chosen", "flexibility", "mode"))
    return tokens, plain(tokens)


def methods(facts: Dict[str, Any]) -> str:
    """The copyable Methods paragraph (4.6), from the same facts; unmeasured engines are named without claims."""
    parts = []
    tools = facts.get("tools") or {}
    cell_only = bool(facts.get("cell_only"))
    if cell_only:
        parts.append("Each molecule was given to the model as its SMILES string and its name; no structure was built.")
    else:
        if facts.get("supplied_ligands"):
            parts.append(f"{facts['supplied_ligands']} ligand PDBQT files used the charges and torsions supplied at intake.")
        if not facts.get("supplied_ligands") or facts.get("n", 0) > facts["supplied_ligands"]:
            parts.append(_ligand_preparation(facts, tools))
    if facts.get("receptor") and not cell_only:
        treatment = facts.get("protein") or "The protein is held rigid."
        chains_note = f" ({facts['chains']})" if facts.get("chains") else ""
        if treatment == "The protein is held rigid.":
            parts.append(f"The protein {facts['receptor']}{chains_note} was held rigid" + (f" ({facts['protein_prep']})" if facts.get("protein_prep") else "") + ".")
        else:
            parts.append(f"The input protein was {facts['receptor']}{chains_note}.")
            parts.append(treatment.replace(" is ", " was "))
        if facts.get("prep_ph") is not None:
            prep = facts.get("prep_tools") or {}                  # the versions the preparation card names, for the ones it knows
            named = " and ".join(f"{label}{' ' + prep[key] if prep.get(key) else ''}" for key, label in (("pdb2pqr", "PDB2PQR"), ("propka", "PROPKA")))
            parts.append(f"Hydrogens were added at pH {facts['prep_ph']:g} with {named}.")
        if facts.get("kept"):
            waters = ", ".join(facts.get("selected_waters") or [])
            kept = [f"selected waters ({waters})" if waters and k == "selected waters" else k for k in facts["kept"]]      # which ones, so that a reader can find them
            parts.append(f"Kept as part of the receptor: {join_names(kept)}.")
        if facts.get("removed"):
            parts.append(f"Removed before docking: {join_names(facts['removed'])}.")
        if facts.get("histidine_overrides"):
            his_list = ", ".join(f"{k}={v}" for k, v in sorted(facts["histidine_overrides"].items()))
            parts.append(f"Histidine protonation overrides: {his_list}.")
    if facts.get("box"):
        size, center = facts["box"]
        parts.append(f"The search box was {fmt_box_exact(size, center)} ({facts.get('spacing', 0.375)} Å grid spacing).")
    for name, detail in facts.get("engine_methods") or []:
        parts.append(f"Docking used {name} ({detail}).")
    for name, detail in facts.get("response_methods") or []:
        parts.append(f"{name} predicted how a cell's gene expression responds to each molecule ({detail}); the protein and the box were not used.")
    for name, detail in facts.get("metal_treatments") or []:
        parts.append(f"{name} scored the zinc ion as a plain ion ({detail}).")
    retyped = facts.get("na_tz_retype")
    if retyped:
        n, m = retyped["atoms"], retyped["molecules"]
        what = f" ({retyped['kinds']})" if retyped.get("kinds") else ""
        parts.append(f"{n} nitrogen atom{'s' if n != 1 else ''} in {m} molecule{'s' if m != 1 else ''}{what} had their AutoDock type changed from NA to N "
                     f"before {retyped['engine']} (your choice), so that the NA-TZ term of the AutoDock4Zn maps could not draw them onto a TZ "
                     f"pseudo-atom{' (every tertiary-amine and sulfonamide nitrogen of the molecules)' if retyped.get('rule') else ''}; "
                     f"the list of atoms has SHA-256 {str(retyped.get('sha256') or '')[:12]}.")
        if retyped.get("rule") and retyped.get("checked", 0) < retyped.get("total", 0):      # a rule reaches molecules that were not prepared yet
            parts[-1] = parts[-1][:-1] + (f", counted among the {retyped['checked']:,} of {retyped['total']:,} molecules prepared when the plan was made; "
                                          "the run's record lists every atom retyped.")
    for engine, sha in (facts.get("supplied_grids") or {}).items():
        parts.append(f"{engine} used supplied AutoGrid maps (SHA-256 {sha}).")
    if facts.get("seed") is not None:
        parts.append(f"Random seed {facts['seed']}.")
    return " ".join(parts)


def _ligand_preparation(facts: Dict[str, Any], tools: Dict[str, Any]) -> str:
    if tools.get("meeko") and tools.get("rdkit"):
        return (f"Molecules were prepared with Meeko {tools['meeko']} and RDKit {tools['rdkit']} "
                     f"({facts.get('conformer', 'one 3D conformer per molecule')}; flexibility: {facts.get('flex_text', 'default')}).")
    return "Molecules were prepared with Meeko and RDKit (versions recorded at start)."
