"""Isolated pKasso/RDKit worker. Both inputs and results are small-molecule structures."""

from __future__ import annotations

import hashlib
import json
import math
import sys
from importlib.metadata import version
from pathlib import Path

from rdkit import Chem
from rdkit.Chem import rdDepictor
from rdkit.Chem.Draw import rdMolDraw2D

if __package__:
    from . import protonation_profiles as profiles
else:
    import protonation_profiles as profiles

CAP = 128
QUERCETIN = "O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12"
QUERCETIN_SITES = {3: "3-O", 9: "4′-O", 11: "3′-O", 17: "7-O", 20: "5-O"}
# A hydroxyl whose hydrogen can bond to a carbonyl oxygen through a six-membered ring (the 5-OH of a 5-hydroxyflavone, the OH of a
# 2-hydroxyacetophenone). Such a hydroxyl is usually the LEAST acidic one: in chrysin the 7-OH has a measured pKa of 7.15 and the 5-OH
# 12.04 (Fuguet et al., Talanta 253, 124096, Table 2). Predictors trained on calculated pKa values rank it too high, so the report flags it.
HBONDED_HYDROXYL = Chem.MolFromSmarts("[OX2H]c:c[#6X3]=[OX1]")


def hbonded_hydroxyls(mol):
    """Zero-based indices of the oxygens of hydroxyls hydrogen-bonded to a neighbouring carbonyl through a six-membered ring."""
    return {match[0] for match in mol.GetSubstructMatches(HBONDED_HYDROXYL)}


def skeleton(mol):
    """Remove protonation differences while retaining element, isotope, bonds and stereochemistry."""
    core = Chem.Mol(mol)
    for atom in core.GetAtoms():
        original = mol.GetAtomWithIdx(atom.GetIdx())
        stereo_h = (
            original.GetTotalNumHs() if original.GetChiralTag() != Chem.ChiralType.CHI_UNSPECIFIED else 0
        )
        atom.SetFormalCharge(0)
        atom.SetNoImplicit(True)
        atom.SetNumExplicitHs(stereo_h)
        atom.SetNumRadicalElectrons(0)
        atom.SetAtomMapNum(0)
    core.UpdatePropertyCache(strict=False)
    return core


def load_parent(request):
    value = request["structure"].strip()
    if request["format"] == "mol":
        if len([piece for piece in value.split("$$$$") if piece.strip()]) != 1:
            raise ValueError(
                "This tool analyzes one structure at a time. Choose a single molecule from the SDF."
            )
        # A molfile may have an empty title line. Preserve it.
        mol = Chem.MolFromMolBlock(request["structure"].split("$$$$")[0], removeHs=True)
    else:
        mol = Chem.MolFromSmiles(value)
    if mol is None or not mol.GetNumHeavyAtoms():
        raise ValueError(
            "The structure could not be read. Check the SMILES or upload an MDL MOL or single-molecule SDF file."
        )
    if len(Chem.GetMolFrags(mol)) != 1:
        raise ValueError(
            "The structure contains separate fragments. Remove the counterion or choose one connected molecule in the sketcher."
        )
    if mol.GetNumHeavyAtoms() > 100:
        raise ValueError("This interactive small-molecule calculation supports up to 100 heavy atoms.")
    if any(
        a.GetAtomicNum() not in {1, 5, 6, 7, 8, 9, 14, 15, 16, 17, 35, 53} or a.GetNumRadicalElectrons()
        for a in mol.GetAtoms()
    ):
        raise ValueError(
            "Use a closed-shell organic ligand. Metal complexes and radical states are outside this model."
        )
    if any(a.GetAtomicNum() == 1 and a.GetIsotope() for a in mol.GetAtoms()):
        raise ValueError("Explicit isotopic hydrogens require manual state preparation.")
    for a in mol.GetAtoms():
        a.SetAtomMapNum(0)
    return mol


def state_key(smiles):
    return hashlib.sha256(smiles.encode()).hexdigest()[:16]


def render_structure(parent, mol, folder, key, changes):
    mol = Chem.Mol(mol)
    mol.RemoveAllConformers()
    mol.AddConformer(Chem.Conformer(parent.GetConformer()), assignId=True)
    for change in changes:
        mol.GetAtomWithIdx(change["atom"] - 1).SetProp("atomNote", change.get("note", str(change["atom"])))
    width, height = 520, 300
    drawer = rdMolDraw2D.MolDraw2DCairo(width, height)
    drawer.drawOptions().padding = 0.12
    drawer.drawOptions().minFontSize = 12
    drawer.drawOptions().maxFontSize = 23
    highlight = [c["atom"] - 1 for c in changes]
    drawer.DrawMolecule(
        mol,
        highlightAtoms=highlight,
        highlightBonds=[],
        highlightAtomColors={i: (0.54, 0.86, 0.78) for i in highlight},
    )
    drawer.FinishDrawing()
    (folder / (key + ".png")).write_bytes(drawer.GetDrawingText())
    for a in mol.GetAtoms():
        if a.HasProp("atomNote"):
            a.ClearProp("atomNote")
    (folder / (key + ".mol")).write_text(Chem.MolToMolBlock(mol), encoding="utf-8")


def site_estimates(parent, labels):
    """MolGpKa estimates on the supplied microstate, keyed by original one-based atom number."""
    from pkasso.predict_pka import MolgpkaPredictor

    mapped = Chem.Mol(parent)
    for atom in mapped.GetAtoms():
        atom.SetAtomMapNum(atom.GetIdx() + 1)
    predictor = MolgpkaPredictor(mapped)
    omit_base, omit_acid = predictor.exclude_sites()
    bonded = hbonded_hydroxyls(parent)
    entries = []
    for kind, values, skip in (
        ("acid", predictor.pred_acid(), omit_acid),
        ("base", predictor.pred_base(), omit_base),
    ):
        for number, value in values.items():
            idx = int(number) - 1
            if number in skip or idx < 0 or idx >= parent.GetNumAtoms() or not math.isfinite(value):
                continue
            entries.append(
                dict(
                    atom=idx + 1,
                    element=parent.GetAtomWithIdx(idx).GetSymbol(),
                    site=labels.get(idx),
                    kind=kind,
                    pka=float(value),
                    hbond=kind == "acid" and idx in bonded,
                )
            )
    return sorted(entries, key=lambda row: (row["atom"], row["kind"]))


def analyze(request, folder):
    from pkasso import scan_pH
    from pkasso.main import combine_pkas_macro

    parent = load_parent(request)
    parent_smiles = Chem.MolToSmiles(parent)
    core = skeleton(parent)
    core_id = Chem.MolToSmiles(core)
    ref_core = skeleton(Chem.MolFromSmiles(QUERCETIN))
    match = core.GetSubstructMatch(ref_core, useChirality=True)
    is_quercetin = bool(match) and core_id == Chem.MolToSmiles(ref_core)
    mode = request.get("population_basis", "auto")
    custom_steps = request.get("measured_pkas") or []
    conditions = request.get("measurement_conditions")
    source_ref = request.get("measurement_source")
    site_order = request.get("site_order")
    if site_order is not None:
        if not isinstance(site_order, list) or any(
            not isinstance(a, int) or isinstance(a, bool) or a < 1 or a > parent.GetNumAtoms()
            for a in site_order
        ):
            raise ValueError("Site order entries must be valid 1-based atom indices for this molecule.")
        if len(set(site_order)) != len(site_order):
            raise ValueError("Site order cannot repeat atom indices.")
    has_custom = mode == "custom" or (mode == "auto" and bool(custom_steps))
    if mode == "custom" and not custom_steps:
        raise ValueError("Provide at least one measured pKa transition for a custom profile.")
    if mode == "titration25" and not is_quercetin:
        raise ValueError("This measured titration series is available for quercetin.")
    calibrated = has_custom or (is_quercetin and mode != "model")
    sites = {match[idx]: label for idx, label in QUERCETIN_SITES.items()} if is_quercetin else {}
    rdDepictor.Compute2DCoords(parent)
    points = request["points"]
    method = dict(
        model={"molgpka": {}},
        nthreads=1,
        tautomer_search=False,
        strip_fragments=False,
        cutoff_export=0,
        max_states_individual=CAP,
        max_states_combined=CAP,
    )
    # The displayed range can change without changing the reference for a reported macroscopic pKa.
    macro_grid = [i / 2 for i in range(29)]
    anchor = request.get("conditional_ph", profiles.SHARES_PH)
    scan_parent = Chem.MolToSmiles(Chem.MolFromSmiles(QUERCETIN)) if (is_quercetin and calibrated) else parent_smiles
    scan_points = set(points) | set(macro_grid)
    if calibrated:
        scan_points.add(anchor)
    scan = scan_pH(scan_parent, pHs=sorted(scan_points), **method)
    macro_values = combine_pkas_macro(
        macro_grid, [scan.microstate_distributions[ph].freqs_macro for ph in macro_grid]
    )

    states, ignored = {}, set()
    supplied = state_key(parent_smiles)

    def add(mol):
        smi = Chem.MolToSmiles(mol)
        key = state_key(smi)
        if key in states or key in ignored:
            return key
        skel = skeleton(mol)
        order = skel.GetSubstructMatch(core, useChirality=True) if Chem.MolToSmiles(skel) == core_id else ()
        if len(order) != parent.GetNumAtoms():
            ignored.add(key)
            return key
        aligned = Chem.RenumberAtoms(mol, list(order))
        changes = []
        for i, a in enumerate(parent.GetAtoms()):
            b = aligned.GetAtomWithIdx(i)
            before, after = a.GetTotalNumHs(), b.GetTotalNumHs()
            if before != after or a.GetFormalCharge() != b.GetFormalCharge():
                changes.append(
                    dict(
                        atom=i + 1,
                        element=a.GetSymbol(),
                        site=sites.get(i),
                        before_h=before,
                        after_h=after,
                        before_q=a.GetFormalCharge(),
                        after_q=b.GetFormalCharge(),
                    )
                )
        states[key] = dict(
            id=key,
            smiles=smi,
            charge=Chem.GetFormalCharge(mol),
            supplied=key == supplied,
            changes=changes,
            populations=[None] * len(points),
        )
        render_structure(parent, aligned, folder, key, changes)
        return key

    add(parent)
    coverage, counts = [], []
    for i, ph in enumerate(points):
        prediction = scan.molecule_at(ph)
        seen = set()
        for mol in prediction.mols:
            key = add(mol)
            if key not in states:
                continue
            probability = float(mol.GetProp("Probability"))
            if not math.isfinite(probability) or not 0 <= probability <= 1 + 1e-8:
                raise ValueError("The predictor returned an invalid probability.")
            # Different internal microstates may export the same isomeric molecular graph.
            row = states[key]["populations"]
            row[i] = (row[i] or 0.0) + probability
            seen.add(key)
        coverage.append(sum(states[key]["populations"][i] for key in seen))
        counts.append(len(prediction.mols))
    if not any(coverage):
        raise ValueError("No predicted structure retained the supplied heavy-atom graph and stereochemistry.")
    macro = sorted(
        (
            dict(from_charge=int(q) + 1, to_charge=int(q), pka=float(v))
            for q, v in macro_values.items()
            if math.isfinite(v)
        ),
        key=lambda item: item["pka"],
    )
    reference = dict(profiles.REFERENCE_37) if is_quercetin else None
    if reference is not None:
        reference["mixed_scale"] = False
    basis = {"id": "model", "raw_macro": macro, "mixed_scale": False}
    if calibrated:
        weights = {}
        for mol in scan.molecule_at(anchor).mols:
            key = add(mol)
            if key in states:
                weights[key] = weights.get(key, 0.0) + float(mol.GetProp("Probability"))
        if has_custom:
            macro, reference = profiles.custom_profile(
                macro,
                custom_steps,
                conditions=conditions,
                source=source_ref,
                site_order=site_order,
                name=request.get("name"),
            )
            charges = [macro[0]["from_charge"], *(r["to_charge"] for r in macro)]
            for q in charges:
                total_q = math.fsum(weights.get(s["id"], 0.0) for s in states.values() if s["charge"] == q)
                if not math.isfinite(total_q) or total_q <= 0:
                    raise ValueError(
                        f"Custom measured-pKa calibration requires positive model weight for charge {q} at reference pH {anchor}."
                    )
            calibrated_states = [
                s for s in states.values()
                if s["charge"] in charges and weights.get(s["id"], 0.0) > 0
            ]
            cal_weights = {s["id"]: weights[s["id"]] for s in calibrated_states}
            for s in states.values():
                if s["id"] not in cal_weights:
                    s["populations"] = [None] * len(points)
            coverage = profiles.mass_action_populations(calibrated_states, cal_weights, macro, points)
            counts = [len(calibrated_states)] * len(points)
            basis.update(
                id="custom",
                mixed_scale=bool(reference.get("mixed_scale")),
                conditions=reference.get("conditions"),
                source=reference.get("source"),
                site_order=reference.get("site_order"),
                reference=reference,
                conditional_model="MolGpKa",
                conditional_ph=anchor,
                conditional_input_smiles=scan_parent,
            )
        else:
            macro, reference = profiles.quercetin_profile(mode, macro)
            if len(weights) != 32 or set(weights) != set(states) or ignored:
                raise ValueError("Measurement-informed estimates require all 32 quercetin protonation graphs. Choose model only to inspect a partial prediction.")
            coverage = profiles.mass_action_populations(list(states.values()), weights, macro, points)
            counts = [len(states)] * len(points)
            basis.update(
                id="reference37" if mode == "auto" else mode,
                mixed_scale=bool(reference.get("mixed_scale")),
                conditions=reference.get("conditions"),
                source=reference.get("url"),
                reference=reference,
                conditional_model="MolGpKa",
                conditional_ph=anchor,
                conditional_input_smiles=scan_parent,
            )
    charge_values = sorted({s["charge"] for s in states.values()}, reverse=True)
    charge_totals = []
    for q in charge_values:
        q_states = [s for s in states.values() if s["charge"] == q]
        pops = []
        for i in range(len(points)):
            vals = [s["populations"][i] for s in q_states if s["populations"][i] is not None]
            pops.append(math.fsum(vals) if vals else None)
        charge_totals.append({"charge": q, "states": len(q_states), "populations": pops})
    site_pkas = site_estimates(parent, sites)
    annotations = {}
    for site in site_pkas:
        annotations.setdefault(site["atom"], []).append(f"{site['pka']:.2f}")
    render_structure(
        parent,
        parent,
        folder,
        "sites",
        [{"atom": atom, "note": " / ".join(values)} for atom, values in annotations.items()],
    )
    return dict(
        schema=2,
        site_pkas=site_pkas,
        parent_smiles=parent_smiles,
        supplied_id=supplied,
        points=points,
        states=list(states.values()),
        charge_totals=charge_totals,
        macro=macro,
        coverage=coverage,
        returned=counts,
        rejected=len(ignored),
        state_cap=CAP,
        method=dict(
            predictor="pKasso",
            version=version("pkasso"),
            model="MolGpKa",
            rdkit=version("rdkit"),
            torch=version("torch"),
            settings=method,
            macro_grid={"lower": 0, "upper": 14, "step": 0.5},
            population_basis=basis,
        ),
        reference=reference,
    )


if __name__ == "__main__":
    directory = Path(sys.argv[1])
    try:
        result = analyze(json.load(sys.stdin), directory)
    except Exception as error:
        (directory / "error.json").write_text(json.dumps({"message": str(error)[:400]}))
        sys.exit(1)
    (directory / "result.json").write_text(json.dumps(result, allow_nan=False), encoding="utf-8")
