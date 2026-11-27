"""Aqueous macroscopic measurements and a mass-action population calculation."""

import math

REFERENCE_37 = {
    "name": "Quercetin",
    "pka": 7.08,
    "sd": 0.04,
    "from_charge": 0,
    "to_charge": -1,
    "conditions": "Aqueous phosphate buffer, 37 °C, ionic strength 159.1 mM",
    "url": "https://pmc.ncbi.nlm.nih.gov/articles/PMC4911888/",
}
REFERENCE_25 = {
    **REFERENCE_37,
    "pka": 7.24,
    "sd": 0.05,
    "conditions": "Fast UV titration, 25 °C, ionic strength 0.18 M (Fuguet et al., Table 3)",
    "url": "https://diposit.ub.edu/dspace/bitstream/2445/197004/1/728878.pdf",
}
TITRATION_25 = [(7.24, 0.05), (8.44, 0.04), (9.89, 0.10), (10.79, 0.03), (11.95, 0.10)]
SHARES_PH = 7.5


def is_mixed_scale(macro):
    """True when measured macroscopic pKas are combined with uncalibrated model transitions."""
    sources = {row.get("source") for row in macro if row.get("source")}
    return "measurement" in sources and "model" in sources


def quercetin_profile(mode, raw_transitions):
    """Keep each temperature and its experimental coverage distinct."""
    rows = sorted(raw_transitions, key=lambda row: -row["from_charge"])
    if [(r["from_charge"], r["to_charge"]) for r in rows] != [(-i, -i - 1) for i in range(5)]:
        raise ValueError("The model did not recover all five quercetin charge transitions.")
    if mode == "auto":
        reference, measured = REFERENCE_37, [(REFERENCE_37["pka"], REFERENCE_37["sd"])]
    elif mode == "titration25":
        reference, measured = REFERENCE_25, TITRATION_25
    else:
        raise ValueError("Unknown measurement profile.")
    active = [dict(row, source="model") for row in rows]
    for row, (pka, sd) in zip(active, measured):
        row.update(pka=pka, sd=sd, source="measurement")
    ref = dict(reference)
    ref["mixed_scale"] = is_mixed_scale(active)
    return active, ref


def custom_profile(raw_transitions, measured_pkas, *, conditions=None, source=None, site_order=None, name=None):
    """Merge user-supplied macroscopic pKa measurements onto modeled transitions for any molecule."""
    if not measured_pkas:
        raise ValueError("Provide at least one measured pKa transition for a custom profile.")
    rows = sorted(raw_transitions, key=lambda row: -row["from_charge"])
    active_by_pair = {(int(r["from_charge"]), int(r["to_charge"])): dict(r, source="model") for r in rows}
    seen_pairs = set()
    cleaned_steps = []
    for step in measured_pkas:
        fq = int(step["from_charge"])
        tq = int(step["to_charge"])
        if tq != fq - 1:
            raise ValueError(f"Transition {fq} -> {tq} must change formal charge by -1.")
        if (fq, tq) in seen_pairs:
            raise ValueError(f"Duplicate measured pKa transition {fq} -> {tq}.")
        seen_pairs.add((fq, tq))
        pka = float(step["pka"])
        if not math.isfinite(pka) or not (0.0 <= pka <= 14.0):
            raise ValueError("Measured pKa values must lie between 0 and 14.")
        sd_val = step.get("sd")
        entry = {"from_charge": fq, "to_charge": tq, "pka": pka, "source": "measurement"}
        if sd_val is not None:
            sd = float(sd_val)
            if not math.isfinite(sd) or sd < 0.0:
                raise ValueError("Measured pKa SD must be non-negative.")
            entry["sd"] = sd
        active_by_pair[(fq, tq)] = entry
        cleaned_steps.append(entry)
    active = sorted(active_by_pair.values(), key=lambda r: -int(r["from_charge"]))
    for a, b in zip(active, active[1:]):
        if int(a["to_charge"]) != int(b["from_charge"]):
            raise ValueError("Measured and modeled charge transitions must form a contiguous charge ladder.")
    cleaned_steps.sort(key=lambda s: -s["from_charge"])
    first = cleaned_steps[0]
    src_text = source.strip() if isinstance(source, str) and source.strip() else None
    cond_text = conditions.strip() if isinstance(conditions, str) and conditions.strip() else "User-supplied measurement"
    ref = {
        "name": name or "Custom measurement",
        "pka": first["pka"],
        "sd": first.get("sd"),
        "from_charge": first["from_charge"],
        "to_charge": first["to_charge"],
        "measured_steps": cleaned_steps,
        "conditions": cond_text,
        "source": src_text,
        "url": src_text if src_text and src_text.startswith(("http://", "https://")) else None,
        "site_order": list(site_order) if site_order else None,
        "mixed_scale": is_mixed_scale(active),
    }
    return active, ref


def mass_action_populations(states, weights, macro, points):
    """Apply adjacent charge equilibria and fixed conditional fractions for each charge."""
    first_charge = macro[0]["from_charge"]
    charges = [first_charge, *(r["to_charge"] for r in macro)]
    totals = {q: math.fsum(weights[s["id"]] for s in states if s["charge"] == q) for q in charges}
    if set(weights) != {s["id"] for s in states} or any(
        not math.isfinite(w) or w <= 0 for w in weights.values()
    ) or any(total <= 0 for total in totals.values()):
        raise ValueError("Complete within-charge model populations are required for this profile.")
    conditional = {s["id"]: weights[s["id"]] / totals[s["charge"]] for s in states}
    coverage = []
    for i, ph in enumerate(points):
        logs = [0.0]
        for row in macro:
            logs.append(logs[-1] + ph - row["pka"])
        highest = max(logs)
        scaled = {q: 10 ** (v - highest) for q, v in zip(charges, logs)}
        norm = math.fsum(scaled.values())
        for state in states:
            state["populations"][i] = scaled[state["charge"]] / norm * conditional[state["id"]]
        coverage.append(math.fsum(s["populations"][i] for s in states))
    return coverage
