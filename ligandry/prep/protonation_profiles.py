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
    return active, dict(reference)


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
