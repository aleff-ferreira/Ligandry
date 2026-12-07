"""Pose-validity worker. Runs inside the `pose-validity` environment (RDKit + PoseBusters), not in Ligandry's own env.

    python validity_worker.py JOB.json

JOB.json: {"poses": path of one SDF holding every pose to check, in order,
           "protein": path of the receptor PDB the engines read,
           "planned": {"sdf": path | null, "smiles": str | null} | null,   # the molecule that was meant to be docked
           "reference": path of a crystal pose | null,                     # benchmarks only: adds the RMSD to it (and compares identity with it)
           "out": path of the JSON result to write,
           "workers": number of processes (0 or absent: one)}

It runs the shipped PoseBusters `redock` preset (Buttenschoen, Morris, Deane, Chem Sci 2024;15:3130) without its RMSD
module, because a screen has no crystal pose to measure against. The planned molecule takes the place of the crystal
ligand for the four identity checks (formula, bonds, tetrahedral chirality, double-bond stereochemistry).
The result keeps the paper's 18 checks apart from the checks the package added later, and carries the measured value
behind each check so the interface can say what happened, not only whether it passed.

Prints one JSON line: {"ok": true, "poses": n} or {"ok": false, "error": str}.
"""

import json
import math
import platform
import re
import sys
from pathlib import Path

_SDF_TERMINATOR = re.compile(r"^\$\$\$\$[^\r\n]*(?:\r?\n)?", re.MULTILINE)

# id, group, column of the PoseBusters report: the 18 checks of Table 4 of the paper, in the paper's order
PUBLISHED = (
    ("loaded", "chemistry", "mol_pred_loaded"),
    ("sanitization", "chemistry", "sanitization"),
    ("molecular_formula", "chemistry", "molecular_formula"),
    ("molecular_bonds", "chemistry", "molecular_bonds"),
    ("tetrahedral_chirality", "chemistry", "tetrahedral_chirality"),
    ("double_bond_stereochemistry", "chemistry", "double_bond_stereochemistry"),
    ("bond_lengths", "intramolecular", "bond_lengths"),
    ("bond_angles", "intramolecular", "bond_angles"),
    ("aromatic_ring_flatness", "intramolecular", "aromatic_ring_flatness"),
    ("double_bond_flatness", "intramolecular", "double_bond_flatness"),
    ("internal_steric_clash", "intramolecular", "internal_steric_clash"),
    ("internal_energy", "intramolecular", "internal_energy"),
    ("minimum_distance_to_protein", "intermolecular", "minimum_distance_to_protein"),
    ("minimum_distance_to_organic_cofactors", "intermolecular", "minimum_distance_to_organic_cofactors"),
    ("minimum_distance_to_inorganic_cofactors", "intermolecular", "minimum_distance_to_inorganic_cofactors"),
    ("volume_overlap_with_protein", "intermolecular", "volume_overlap_with_protein"),
    ("volume_overlap_with_organic_cofactors", "intermolecular", "volume_overlap_with_organic_cofactors"),
    ("volume_overlap_with_inorganic_cofactors", "intermolecular", "volume_overlap_with_inorganic_cofactors"),
)
# checks the package added after the paper: reported, never part of "passes the published checks"
ADDED = (
    ("inchi_convertible", "chemistry", "inchi_convertible"),
    ("all_atoms_connected", "chemistry", "all_atoms_connected"),
    ("no_radicals", "chemistry", "no_radicals"),
    ("non_aromatic_ring_non_flatness", "intramolecular", "non-aromatic_ring_non-flatness"),
    ("protein_ligand_maximum_distance", "intermolecular", "protein-ligand_maximum_distance"),
    ("minimum_distance_to_waters", "intermolecular", "minimum_distance_to_waters"),
    ("volume_overlap_with_waters", "intermolecular", "volume_overlap_with_waters"),
    # Ligandry's own checks, not PoseBusters columns (the empty column keeps them out of the report row): see `metal_contact_check`
    ("metal_contact", "intermolecular", ""),
    ("non_donor_metal_contact", "intermolecular", ""),
)
IDENTITY =("molecular_formula", "molecular_bonds", "tetrahedral_chirality", "double_bond_stereochemistry")
PUBLISHED_IDS_FLAT = [cid for cid, _group, _column in PUBLISHED]


def _get(row, column):
    """A value of the report row as a plain Python value; missing, NaN and pandas NA all become None."""
    try:
        value = row[column]
    except (KeyError, IndexError):
        return None
    try:
        if value is None or value != value:
            return None
    except (TypeError, ValueError):
        return None
    if hasattr(value, "item"):
        try:
            value = value.item()
        except (ValueError, AttributeError):
            pass
    return value


def _num(row, column, digits=3):
    value = _get(row, column)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return round(float(value), digits)


def _count(row, column):
    value = _num(row, column, 0)
    return None if value is None else int(value)


def _state(value):
    return "not_evaluated" if value is None else ("pass" if bool(value) else "fail")


def load_config(with_rmsd=False):
    """The shipped `redock` preset without its RMSD module (a screen has no reference pose); a benchmark keeps it."""
    import posebusters
    import yaml
    path = Path(posebusters.__file__).parent / "config" / "redock.yml"
    config = yaml.safe_load(path.read_text(encoding="utf-8"))
    if not with_rmsd:
        config["modules"] = [m for m in config["modules"] if m.get("function") != "rmsd"]
    return config


def thresholds(config):
    """The limits the preset applies, read from the preset itself so the interface never states a number the tool does not use."""
    out = {}
    try:
        modules = {}
        for module in config["modules"]:
            if module.get("chosen_binary_test_output"):
                modules[module["name"]] = module.get("parameters") or {}
        geometry = modules["Geometry"]
        out["bond_lengths"] = {"lower_factor": round(1 - geometry["threshold_bad_bond_length"], 4),
                               "upper_factor": round(1 + geometry["threshold_bad_bond_length"], 4)}
        out["bond_angles"] = {"lower_factor": round(1 - geometry["threshold_bad_angle"], 4),
                              "upper_factor": round(1 + geometry["threshold_bad_angle"], 4)}
        out["internal_steric_clash"] = {"min_relative_distance": round(1 - geometry["threshold_clash"], 4)}
        out["aromatic_ring_flatness"] = {"max_deviation_A": modules["Ring flatness"]["threshold_flatness"]}
        out["double_bond_flatness"] = {"max_deviation_A": modules["Double bond flatness"]["threshold_flatness"]}
        out["internal_energy"] = {"max_ratio": modules["Energy ratio"]["threshold_energy_ratio"],
                                  "conformers": modules["Energy ratio"]["ensemble_number_conformations"]}
        out["minimum_distance_to_protein"] = {"min_relative_distance": modules["Distance to protein"]["clash_cutoff"], "radii": "van der Waals"}
        out["minimum_distance_to_organic_cofactors"] = {"min_relative_distance": modules["Distance to organic cofactors"]["clash_cutoff"], "radii": "van der Waals"}
        out["minimum_distance_to_inorganic_cofactors"] = {"min_relative_distance": modules["Distance to inorganic cofactors"]["clash_cutoff"], "radii": "covalent"}
        for key, name in (("volume_overlap_with_protein", "Volume overlap with protein"),
                          ("volume_overlap_with_organic_cofactors", "Volume overlap with organic cofactors"),
                          ("volume_overlap_with_inorganic_cofactors", "Volume overlap with inorganic cofactors")):
            out[key] = {"max_overlap_percent": round(100 * modules[name]["clash_cutoff"], 3), "vdw_scale": modules[name]["vdw_scale"]}
    except Exception as exc:                                  # noqa: BLE001  the preset changed shape: say so instead of guessing
        out["error"] = f"{type(exc).__name__}: {exc}"
    out["metal_contact"] = {"bond_factor": METAL_BOND_FACTOR, "radii": "covalent"}     # Ligandry's own check: the number it really uses
    out["non_donor_metal_contact"] = {"cutoff_A": NON_DONOR_METAL_CLASH_A}
    return out


# ---- metal contacts: an atom that cannot coordinate a metal must not sit within bonding distance of one -------------------
# PoseBusters judges a metal by the covalent radii of the pair and fails a contact only below 0.75 of their sum, so a carbon 2.3 A
# from a zinc ion (the covalent sum is 1.98 A) still passes. This check asks the other question: is an atom that cannot donate to
# a metal close enough that a bond-perception routine would join the two? RDKit's `DetermineConnectivity` does so below 1.3 times
# the sum of the covalent radii (`covFactor`), and that is the multiplier used here. It is a statement about chemistry, not about a
# force field: a donor (N, O, S, P, Se, As or a halogen) may sit at any distance, because that is what coordination is.
METAL_BOND_FACTOR = 1.3
NON_DONOR_METAL_CLASH_A = 2.8
METAL_DONORS = frozenset({"N", "O", "S", "Se", "P", "As", "F", "Cl", "Br", "I"})
# the ions a few donors hold, for which "within bonding distance" means something at this factor (not the s-block ions)
METAL_IONS = frozenset({"Zn", "Fe", "Mn", "Co", "Ni", "Cu", "Cd"})
# Magnesium and calcium are held by donors as well (Mg-O 2.0 to 2.1 A, Ca-O 2.3 to 2.5 A), so a donor beside one is judged by the radii of the pair
# (`poses._metal_pair`) and not by a flat cut-off that calls a Mg-O bond a clash. The other half of what `METAL_IONS` stands for, "an atom that cannot
# donate must not come within bonding distance", is calibrated on the transition metals and not on these (a bidentate carboxylate holds a carbon 2.3
# to 2.5 A from a magnesium): the two metal checks of this worker do not read these ions, and such an atom keeps the flat cut-off beside them.
ALKALINE_EARTH_IONS = frozenset({"Mg", "Ca"})


def read_metal_ions(pdb_path):
    """[(element, x, y, z)] of the transition-metal ions in the receptor file the engines read. The element column decides; a
    record without one counts only when it is a HETATM whose residue name is the metal itself (never a protein atom named CD)."""
    ions = []
    try:
        lines = Path(pdb_path).read_text(errors="ignore").splitlines()
    except OSError:
        return ions
    for line in lines:
        record = line[:6]
        if record not in ("HETATM", "ATOM  "):
            continue
        element = line[76:78].strip().capitalize()
        if not element and record == "HETATM":
            element = line[17:20].strip().capitalize()
        if element not in METAL_IONS:
            continue
        try:
            ions.append((element, float(line[30:38]), float(line[38:46]), float(line[46:54])))
        except ValueError:
            continue
    return ions


def metal_contact_check(atoms, ions, radius):
    """The `metal_contact` check of one pose.

    atoms:  [(element, (x, y, z))] of the pose's atoms, in file order (hydrogens are skipped)
    ions:   what `read_metal_ions` returned
    radius: element symbol -> covalent radius in angstrom
    Fails when an atom that is not a donor lies closer to a metal ion than METAL_BOND_FACTOR times the sum of the covalent radii of
    the pair. The detail names the closest such pair, so the interface can say "carbon 2.26 Å from zinc".
    """
    if not ions:
        return _check("not_applicable", reason="no transition-metal ion in the receptor the engines read")
    closest, in_range = None, 0
    for index, (element, (x, y, z)) in enumerate(atoms):
        if element in METAL_DONORS or element == "H":
            continue
        for metal, mx, my, mz in ions:
            distance = math.sqrt((x - mx) ** 2 + (y - my) ** 2 + (z - mz) ** 2)
            limit = METAL_BOND_FACTOR * (radius(element) + radius(metal))
            relative = distance / limit
            in_range += relative < 1.0
            if closest is None or relative < closest[0]:
                closest = (relative, distance, limit, index, element, metal)
    if closest is None:                                       # nothing but donors: no atom this check can speak about
        return _check("pass")
    relative, distance, limit, index, element, metal = closest
    detail = {"closest_A": round(distance, 3), "limit_A": round(limit, 3), "relative": round(relative, 3), "ligand_atom": index,
              "ligand_element": element, "metal_element": metal, "atoms_in_range": int(in_range), "is_donor": element in METAL_DONORS}
    return _check("fail" if relative < 1.0 else "pass", detail)


def non_donor_metal_contact_check(atoms, ions, radius):
    """Ligandry's 2.80 A non-donor metal clash check (catches C-Zn clashes in [2.574, 2.80) A while preserving crystal 2.82 A)."""
    if not ions:
        return _check("not_applicable", reason="no transition-metal ion in the receptor the engines read")
    closest, in_range = None, 0
    for index, (element, (x, y, z)) in enumerate(atoms):
        if element in METAL_DONORS or element == "H":
            continue
        for metal, mx, my, mz in ions:
            distance = math.sqrt((x - mx) ** 2 + (y - my) ** 2 + (z - mz) ** 2)
            cov_limit = METAL_BOND_FACTOR * (radius(element) + radius(metal))
            in_range += distance < NON_DONOR_METAL_CLASH_A
            if closest is None or distance < closest[0]:
                closest = (distance, cov_limit, index, element, metal)
    if closest is None:
        return _check("pass")
    distance, cov_limit, index, element, metal = closest
    detail = {
        "closest_A": round(distance, 3),
        "limit_A": NON_DONOR_METAL_CLASH_A,
        "covalent_limit_A": round(cov_limit, 3),
        "ligand_atom": index,
        "ligand_element": element,
        "metal_element": metal,
        "atoms_in_range": int(in_range),
        "is_donor": False,
    }
    return _check("fail" if distance < NON_DONOR_METAL_CLASH_A else "pass", detail)


def pose_metal_checks(poses_path, ions):
    """One `(metal_contact, non_donor_metal_contact)` tuple per pose of the SDF, in file order; None for a record RDKit cannot read."""
    from rdkit import Chem
    table = Chem.GetPeriodicTable()
    radius = lambda element: table.GetRcovalent(element)      # noqa: E731
    out = []
    for mol in Chem.SDMolSupplier(str(poses_path), removeHs=False, sanitize=False):
        if mol is None or mol.GetNumConformers() == 0:
            out.append((None, None))
            continue
        xyz = mol.GetConformer().GetPositions()
        atoms = [(a.GetSymbol(), tuple(xyz[a.GetIdx()])) for a in mol.GetAtoms()]
        per_pose_ions = ions(len(out)) if callable(ions) else ions
        out.append((metal_contact_check(atoms, per_pose_ions, radius), non_donor_metal_contact_check(atoms, per_pose_ions, radius)))
    return out


def load_planned(spec):
    """(molecule, how it was built). The prepared 3D file wins (it is exactly what the engine was given); a SMILES is the fallback."""
    from rdkit import Chem
    if not spec:
        return None, None
    mol, how = None, None
    if spec.get("sdf") and Path(spec["sdf"]).is_file():
        mol = Chem.MolFromMolFile(spec["sdf"], sanitize=True, removeHs=False)
        how = "sdf"
    if mol is None and spec.get("smiles"):
        mol = Chem.MolFromSmiles(spec["smiles"])
        how = "smiles"
    return mol, how


def stereo_elements(mol):
    """What the planned molecule says about stereochemistry: how many stereocentres and stereo double bonds it has, and how many
    of each it leaves open. A pose settles an open one by its own coordinates, which says nothing about the molecule that was meant."""
    from rdkit import Chem
    out = {"tetra": 0, "tetra_open": 0, "double": 0, "double_open": 0}
    try:
        info = Chem.FindPotentialStereo(mol)
    except Exception:                                        # noqa: BLE001  unknown is reported as no element found
        return out
    for item in info:
        kind = "tetra" if item.type == Chem.StereoType.Atom_Tetrahedral else "double" if item.type == Chem.StereoType.Bond_Double else None
        if kind:
            out[kind] += 1
            out[kind + "_open"] += item.specified != Chem.StereoSpecified.Specified
    return out


def _check(state, detail=None, reason=None):
    out = {"state": state}
    if reason:
        out["reason"] = reason
    if detail:
        out["detail"] = {k: v for k, v in detail.items() if v is not None}
    return out


def one_pose(row, planned_info, metal=None, non_donor_metal=None):
    """The checks of one pose from its PoseBusters report row; `metal` and `non_donor_metal` are Ligandry's own metal checks."""
    checks = {}
    loaded = _get(row, "mol_pred_loaded")
    for cid, _group, column in PUBLISHED + ADDED:
        checks[cid] = _check(_state(_get(row, column)))
    if loaded is not True:                                   # nothing else can be said about a pose that did not load
        for cid in checks:
            if cid != "loaded":
                checks[cid] = _check("not_evaluated", reason="the pose did not load")
        return checks
    if metal is not None:
        checks["metal_contact"] = metal
    if non_donor_metal is not None:
        checks["non_donor_metal_contact"] = non_donor_metal
    # the molecule had nothing to compare with, had no such stereo element, or left it open
    if planned_info["missing"]:
        for cid in IDENTITY:
            checks[cid] = _check("not_applicable", reason="no planned molecule to compare with")
    else:
        stereo = planned_info["stereo"]
        for cid, kind, what in (("tetrahedral_chirality", "tetra", "stereocentre"), ("double_bond_stereochemistry", "double", "double-bond geometry")):
            if stereo[kind] == 0:
                checks[cid] = _check("not_applicable", reason=f"the planned molecule has no {what} to preserve")
            elif stereo[kind + "_open"] and checks[cid]["state"] != "pass":
                checks[cid] = _check("not_applicable", reason=f"the planned molecule leaves a {what} unspecified")
        failed = [cid for cid in IDENTITY if checks[cid]["state"] == "fail"]
        if failed:
            detail = {"planned_inchi": _get(row, "inchi_crystal"), "pose_inchi": _get(row, "inchi_docked")}
            for cid in failed:
                checks[cid]["detail"] = {k: v for k, v in detail.items() if v}
    # measured values
    n = _count(row, "number_bonds")
    checks["bond_lengths"].setdefault("detail", {}).update({k: v for k, v in {
        "outliers": None if n is None else (_count(row, "number_short_outlier_bonds") or 0) + (_count(row, "number_long_outlier_bonds") or 0),
        "of": n, "shortest_relative": _num(row, "shortest_bond_relative_length"), "longest_relative": _num(row, "longest_bond_relative_length")}.items() if v is not None})
    checks["bond_angles"].setdefault("detail", {}).update({k: v for k, v in {
        "outliers": _count(row, "number_outlier_angles"), "of": _count(row, "number_angles"),
        "most_extreme_relative": _num(row, "most_extreme_relative_angle")}.items() if v is not None})
    checks["internal_steric_clash"].setdefault("detail", {}).update({k: v for k, v in {
        "clashes": _count(row, "number_clashes"), "of": _count(row, "number_noncov_pairs"),
        "shortest_relative": _num(row, "shortest_noncovalent_relative_distance")}.items() if v is not None})
    rings = _count(row, "number_aromatic_rings_checked")
    if rings == 0:
        checks["aromatic_ring_flatness"] = _check("not_applicable", reason="no aromatic five- or six-membered ring")
    else:
        checks["aromatic_ring_flatness"].setdefault("detail", {}).update({k: v for k, v in {
            "rings": rings, "max_deviation_A": _num(row, "aromatic_ring_maximum_distance_from_plane")}.items() if v is not None})
    bonds = _count(row, "number_double_bonds_checked")
    if bonds == 0:
        checks["double_bond_flatness"] = _check("not_applicable", reason="no C=C double bond to check")
    else:
        checks["double_bond_flatness"].setdefault("detail", {}).update({k: v for k, v in {
            "double_bonds": bonds, "max_deviation_A": _num(row, "double_bond_maximum_distance_from_plane")}.items() if v is not None})
    checks["internal_energy"].setdefault("detail", {}).update({k: v for k, v in {
        "ratio": _num(row, "energy_ratio"), "pose_energy": _num(row, "mol_pred_energy", 2),
        "reference_energy": _num(row, "ensemble_avg_energy", 2)}.items() if v is not None})
    for cid, suffix in (("minimum_distance_to_protein", "protein"), ("minimum_distance_to_organic_cofactors", "organic_cofactors"),
                        ("minimum_distance_to_inorganic_cofactors", "inorganic_cofactors"), ("minimum_distance_to_waters", "waters")):
        closest = _num(row, f"smallest_distance_{suffix}")
        if suffix == "protein" and closest is None:
            continue
        if closest is None and suffix != "protein":
            checks[cid] = _check("not_applicable", reason="no such atoms in the receptor the engines read")
            continue
        checks[cid].setdefault("detail", {}).update({k: v for k, v in {
            "closest_A": closest, "relative": _num(row, f"most_extreme_relative_distance_{suffix}"),
            "pairs_in_clash": _count(row, f"num_pairwise_clashes_{suffix}"),
            "ligand_atom": _count(row, f"most_extreme_ligand_atom_id_{suffix}"), "protein_atom": _count(row, f"most_extreme_protein_atom_id_{suffix}"),
            "ligand_element": _get(row, f"most_extreme_ligand_element_{suffix}"), "protein_element": _get(row, f"most_extreme_protein_element_{suffix}")}.items()
            if v is not None})
    if _num(row, "smallest_distance_protein") is None:        # no receptor atom within range: a clash check would pass for lack of anything to touch
        for cid in ("minimum_distance_to_protein", "volume_overlap_with_protein"):
            checks[cid] = _check("not_applicable", reason="the pose is not within contact range of any atom of the receptor, so there is nothing to measure")
    for cid, suffix in (("volume_overlap_with_protein", "protein"), ("volume_overlap_with_organic_cofactors", "organic_cofactors"),
                        ("volume_overlap_with_inorganic_cofactors", "inorganic_cofactors"), ("volume_overlap_with_waters", "waters")):
        overlap = _num(row, f"volume_overlap_{suffix}", 6)
        if suffix == "protein" and checks[cid]["state"] == "not_applicable":
            continue
        if overlap is None and suffix != "protein":
            checks[cid] = _check("not_applicable", reason="no such atoms in the receptor the engines read")
        elif overlap is not None:
            checks[cid].setdefault("detail", {})["overlap_percent"] = round(100 * overlap, 3)
    return checks


def run(job):
    import posebusters
    import rdkit
    from posebusters import PoseBusters
    reference = job.get("reference")
    config = load_config(with_rmsd=bool(reference))
    planned, how = load_planned({"sdf": reference, "smiles": None} if reference else job.get("planned"))
    info = {"missing": planned is None, "stereo": stereo_elements(planned) if planned is not None else None, "how": how}
    if planned is None:                                                    # PoseBusters needs a true molecule only for the identity module
        config["modules"] = [m for m in config["modules"] if m.get("function") != "identity"]
    workers = int(job.get("workers") or 0)
    poses_path = Path(job["poses"])
    raw_sdf = poses_path.read_text(errors="ignore")
    count = raw_sdf.count("$$$$")
    # PoseBusters parallelises over chunks of poses: without a smaller chunk a single file is one chunk and runs on one core
    buster = PoseBusters(config=config, max_workers=workers if workers > 0 else 0,
                         chunk_size=max(1, math.ceil(count / workers)) if workers > 0 and count else 100)
    proteins = job.get("proteins")
    ions_cache = {}

    def ions_for_path(prot_path):
        key = str(prot_path)
        if key not in ions_cache:
            ions_cache[key] = read_metal_ions(key)
        return ions_cache[key]

    if isinstance(proteins, list) and len(proteins) > 0 and len(set(proteins)) > 1:
        records = [
            blk + ("$$$$\n" if blk.endswith("\n") else "\n$$$$\n")
            for blk in _SDF_TERMINATOR.split(raw_sdf)
            if blk.strip()
        ]
        by_protein = {}
        for idx, prot in enumerate(proteins):
            by_protein.setdefault(str(prot or job["protein"]), []).append(idx)
        rows_by_pos = {}
        sub_dir = poses_path.parent / "_paired_pb"
        sub_dir.mkdir(parents=True, exist_ok=True)
        for g_idx, (prot_path, indices) in enumerate(by_protein.items()):
            sub_sdf = sub_dir / f"group_{g_idx}.sdf"
            sub_sdf.write_text("".join(records[i] for i in indices if i < len(records)), encoding="utf-8")
            sub_frame = buster.bust(sub_sdf, planned, Path(prot_path), full_report=True)
            for local_idx, (_, row) in enumerate(sub_frame.iterrows()):
                if local_idx < len(indices):
                    rows_by_pos[indices[local_idx]] = row
        try:                                                                   # Ligandry's own checks; a failure here never costs the PoseBusters answer
            metal = pose_metal_checks(poses_path, lambda i: ions_for_path(proteins[i] if i < len(proteins) else job["protein"]))
        except Exception:                                                      # noqa: BLE001
            metal = []
        poses = []
        for index in range(len(proteins)):
            row = rows_by_pos.get(index)
            if row is None:
                continue
            m_pair = metal[index] if index < len(metal) else (None, None)
            entry = {"position": index, "ok": True,
                     "checks": one_pose(row, info, m_pair[0], m_pair[1])}
            if reference:
                entry["rmsd_A"] = _num(row, "rmsd")
            poses.append(entry)
    else:
        protein_path = proteins[0] if isinstance(proteins, list) and proteins else job["protein"]
        frame = buster.bust(poses_path, planned, Path(protein_path), full_report=True)
        try:                                                                   # Ligandry's own checks; a failure here never costs the PoseBusters answer
            metal = pose_metal_checks(poses_path, ions_for_path(protein_path))
        except Exception:                                                      # noqa: BLE001
            metal = []
        poses = []
        for index, (_, row) in enumerate(frame.iterrows()):
            position = _count(row, "position")
            m_pair = metal[index] if index < len(metal) else (None, None)
            entry = {"position": index if position is None else position, "ok": True,
                     "checks": one_pose(row, info, m_pair[0], m_pair[1])}
            if reference:
                entry["rmsd_A"] = _num(row, "rmsd")
            poses.append(entry)
    return {"ok": True,
            "versions": {"posebusters": getattr(posebusters, "__version__", None), "rdkit": rdkit.__version__,
                         "python": platform.python_version(), "preset": "redock without the RMSD module"},
            "planned": {"how": info["how"], "stereo": info["stereo"]},
            "thresholds": thresholds(config), "poses": poses,
            "published": [[cid, group] for cid, group, _ in PUBLISHED], "added": [[cid, group] for cid, group, _ in ADDED]}


def main():
    job = json.loads(Path(sys.argv[1]).read_text())
    result = run(job)
    Path(job["out"]).write_text(json.dumps(result))
    print(json.dumps({"ok": True, "poses": len(result["poses"])}))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:                                  # noqa: BLE001  the caller shows this to the user
        print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}))
        sys.exit(1)
