"""Ligand preparation and flexibility audit worker. Runs inside the `rdkit-meeko` env (RDKit + Meeko), not in Ligandry's own env.

    python meeko_worker.py JOB.json        one JSON object per ligand on stdout, as soon as it is done
    python meeko_worker.py --versions      {"meeko": "0.8.0", "rdkit": "2026.09.1"}

JOB.json:
    {"outdir": str, "seed": int, "optimize": bool, "formats": ["pdbqt", "sdf", "smiles"],
     "flexibility": {...},                   run default; missing keys take DEFAULT_FLEXIBILITY (mode "flexible")
     "reuse": bool,                          adopt <name>.pdbqt + <name>.flex.json already in outdir when the options_hash matches (I8)
     "dry_run": bool,                        audit only, write nothing (what-if and rule previews)
     "items": [{"name": str, "smiles": str | null, "path": str | null, "sequence": str | null,
                "flex": {...per-ligand overrides}, "audit_only": bool}]}
A job whose formats are only "smiles" skips 3D embedding and Meeko and just reports each canonical SMILES. An item with
"audit_only" reports the RDKit rotatable-bond counts of its SMILES (the intake audit of supplied PDBQT files).

Records:
    {"name", "ok": true, "pdbqt": path | null, "sdf": path | null, "flex_json": path | null, "smiles": canonical,
     "torsions": int (BRANCH lines in the written file), "torsdof": int, "audit": {...FlexAudit, API_CONTRACT 2.7...},
     "warnings": [], "seconds": float (monotonic), "reused": bool}
    {"name", "ok": false, "error": str, "code": str, "seconds": float}
Error codes: PREP_FAILED (anything the chemistry refused, in the worker's words), INVALID_SMARTS (a freeze pattern RDKit
cannot parse), UNEXPLAINED_FREEZE (I3), AUDIT_MISMATCH (I2/I14).

SMILES, peptide sequences (L-amino acids, neutral termini) and 2D structures are embedded in 3D with ETKDG and minimised
with MMFF94; 3D structures keep their coordinates. Meeko then assigns AutoDock atom types and Gasteiger charges and builds
the torsion tree. Protonation is taken as written: the state in the SMILES or structure file is what gets docked.

The audit (docs/design/notes/flexibility.md 6.7) is built from the SAME Meeko setup that writes the PDBQT: the bond
typer and `calc_flex` are wrapped to capture every bond's state, every bond of the RDKit molecule is classified as free,
frozen (with a reason), cut or merged hydrogen (I1), the written file is parsed back and must agree (I2, I14), and every
RDKit-strict rotor that was not written must have a reason or the molecule fails (I3). Nothing here ever falls back to a
rigid ligand: a failure is a failure (FX-12). The helpers above the chemistry section are pure Python and are imported by
`ligandry.prep.ligands` from the API's own environment, so the hash and the PDBQT reader exist exactly once.
"""

import hashlib
import json
import os
import re
import sys
import time
from pathlib import Path

SCHEMA = 1
AD4_TORSIONAL_KCAL_PER_BOND = 0.2983   # AutoDock4 torsional free-energy coefficient per written BRANCH (flexibility.md 4.8)
RIGID_SMARTS = "[*]~[*]"               # rigid body (your choice): every bond frozen through Meeko's own rule mechanism (FX-2)
RULE_SMARTS = {                        # named rules of the whole set (flexibility.md 4.6, validated); key = audit class
    "polar_h": "[!#1]-!@[#7,#8,#16;!H0;!$(*(-[!#1])~[!#1])]",
    "symmetric_top": "[C;$(C(F)(F)F),$(C(Cl)(Cl)Cl),$(C(Br)(Br)Br),$(C([CH3])([CH3])[CH3])]-!@[!#1]",
    "ester": "[OX2;!$([OH])]-[CX3]=O",
}
RULE_SETTING = {"polar_h": "polar_h_rotors", "symmetric_top": "symmetric_tops", "ester": "esters"}
DEFAULT_FLEXIBILITY = {
    "mode": "flexible", "amides": "frozen", "macrocycles": "open", "macrocycle_allow_aromatic_cut": False,
    "polar_h_rotors": "flexible", "symmetric_tops": "flexible", "esters": "flexible", "freeze": [], "ring_opening": None,
}
_VALUES = {"mode": ("flexible", "custom", "rigid"), "amides": ("frozen", "flexible"), "macrocycles": ("open", "rigid"),
           "polar_h_rotors": ("flexible", "frozen"), "symmetric_tops": ("flexible", "frozen"), "esters": ("flexible", "frozen")}
MEEKO_MAX_RING_SIZE = 33               # Meeko's default, not exposed (flexibility.md 3.2); rings above it stay rigid
# RDKit's own Strict rotatable-bond pattern (Lipinski.py): the bond SET behind CalcNumRotatableBonds(Strict).
RDKIT_STRICT_SMARTS = ("[!$(*#*)&!D1&!$(C(F)(F)F)&!$(C(Cl)(Cl)Cl)&!$(C(Br)(Br)Br)&!$(C([CH3])([CH3])[CH3])"
                       "&!$([CD3](=[N,O,S])-!@[#7,O,S!D1])&!$([#7,O,S!D1]-!@[CD3]=[N,O,S])&!$([CD3](=[N+])-!@[#7!D1])"
                       "&!$([#7!D1]-!@[CD3]=[N+])]-,:;!@[!$(*#*)&!D1&!$(C(F)(F)F)&!$(C(Cl)(Cl)Cl)&!$(C(Br)(Br)Br)"
                       "&!$(C([CH3])([CH3])[CH3])]")
_SAFE = re.compile(r"[^A-Za-z0-9_.-]")


# ---- pure helpers (no RDKit; also imported by ligandry.prep.ligands) ------------------------------------------------
def canonical_json(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def sha256_text(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def safe_name(name):
    return _SAFE.sub("_", name)


def effective_flexibility(run_default=None, override=None):
    """The flexibility object in force for one ligand: screen default < per-ligand override (flexibility.md 6.4).

    Unknown keys or values raise ValueError so a misspelt option can never silently mean "default".
    """
    out = {k: (list(v) if isinstance(v, list) else v) for k, v in DEFAULT_FLEXIBILITY.items()}
    for layer in (run_default or {}, override or {}):
        for key, value in layer.items():
            if key not in out:
                raise ValueError(f"unknown flexibility option {key!r}")
            if key == "freeze":
                out["freeze"] = out["freeze"] + [_check_freeze(f) for f in (value or [])]
            elif key == "ring_opening":
                out["ring_opening"] = _check_ring_opening(value)
            elif key == "macrocycle_allow_aromatic_cut":
                out[key] = bool(value)
            else:
                if value not in _VALUES[key]:
                    raise ValueError(f"flexibility.{key} must be one of {_VALUES[key]}, not {value!r}")
                out[key] = value
    if out["mode"] == "flexible" and (out["freeze"] or any(out[k] != DEFAULT_FLEXIBILITY[k] for k in _VALUES if k != "mode")):
        out["mode"] = "custom"                           # "Keep some bonds fixed" becomes active when a rule or bond is frozen (5.4)
    return out


def _check_freeze(entry):
    if not isinstance(entry, dict) or not (("smarts" in entry) ^ ("atoms" in entry)):
        raise ValueError(f"a freeze entry is {{'smarts': ...}} or {{'atoms': [i, j]}}, not {entry!r}")
    if "atoms" in entry:
        a, b = entry["atoms"]
        return {"atoms": [int(a), int(b)]}
    if not isinstance(entry["smarts"], str) or not entry["smarts"].strip():
        raise ValueError("freeze.smarts must be a non-empty SMARTS string")
    return {"smarts": entry["smarts"].strip()}


def _check_ring_opening(value):
    if value in (None, False, "off"):
        return None
    size = int(value["min_ring_size"] if isinstance(value, dict) else value)
    if size < 3:
        raise ValueError("ring_opening.min_ring_size must be at least 3")
    return {"min_ring_size": size}


def is_default_flexibility(flex):
    """True when the effective settings equal plain defaults (then GNINA may read the SDF, UX_SPEC 5.8)."""
    return all(flex.get(k) == v for k, v in DEFAULT_FLEXIBILITY.items())


def meeko_options(flex):
    """Meeko `MoleculePreparation` keyword arguments for an effective flexibility object (flexibility.md 6.3).

    Returns (kwargs, rules); rules lists (class, SMARTS) in the order Meeko sees them, class being a rule key, "user" or "rigid".
    """
    rules = []
    if flex["mode"] == "rigid":
        rules.append(("rigid", RIGID_SMARTS))
    for cls, setting in RULE_SETTING.items():
        if flex[setting] == "frozen":
            rules.append((cls, RULE_SMARTS[cls]))
    for entry in flex["freeze"]:
        if "smarts" in entry:
            rules.append(("user", entry["smarts"]))
    kwargs = {"flexible_amides": flex["amides"] == "flexible",
              "rigid_macrocycles": flex["macrocycles"] == "rigid",
              "macrocycle_allow_A": bool(flex["macrocycle_allow_aromatic_cut"]),
              "rigidify_bonds_smarts": [s for _, s in rules],
              "rigidify_bonds_indices": [[0, 1] for _ in rules]}
    if flex["ring_opening"]:
        kwargs["min_ring_size"] = flex["ring_opening"]["min_ring_size"]
    return kwargs, rules


def source_sha(item):
    """Hash of what a ligand was built from: the structure file's bytes, the SMILES or the sequence (part of options_hash)."""
    if item.get("path"):
        return hashlib.sha256(Path(item["path"]).read_bytes()).hexdigest()
    if item.get("smiles"):
        return sha256_text("smiles:" + item["smiles"].strip())
    if item.get("sequence"):
        return sha256_text("sequence:" + item["sequence"].strip().upper())
    raise ValueError("no SMILES, sequence or structure file given")


def options_hash(flex, versions, seed, optimize, input_sha):
    """Identity of a prepared file: options + Meeko and RDKit versions + seed + source hash (I8)."""
    return sha256_text(canonical_json({"flexibility": flex, "meeko": versions["meeko"], "rdkit": versions["rdkit"],
                                       "seed": int(seed), "optimize": bool(optimize), "input_sha": input_sha}))


def read_pdbqt(text):
    """What can be read back from any PDBQT: BRANCH count, TORSDOF, atoms, glue pseudo-atoms, types, Meeko's REMARK SMILES."""
    branches = torsdof = atoms = pseudo = 0
    types, smiles = set(), None
    for line in text.splitlines():
        if line.startswith("BRANCH"):
            branches += 1
        elif line.startswith("TORSDOF"):
            torsdof = int(line.split()[1])
        elif line.startswith(("ATOM", "HETATM")):
            atoms += 1
            atype = line[77:].strip() if len(line) > 77 else ""
            if atype:
                types.add(atype)
            if re.fullmatch(r"G\d+", atype):
                pseudo += 1
        elif line.startswith("REMARK SMILES ") and not line.startswith("REMARK SMILES IDX"):
            smiles = line[len("REMARK SMILES "):].strip()
    return {"branches": branches, "torsdof": torsdof, "atoms": atoms, "pseudo_atoms": pseudo,
            "types": sorted(types), "smiles": smiles}


def emit(record):
    sys.stdout.write(json.dumps(record) + "\n")
    sys.stdout.flush()


def _fault(point):
    """Test-only fault injection: LIGANDRY_FAULT=meeko_raise makes Meeko fail, =mismatch corrupts the parse-back (I2)."""
    return os.environ.get("LIGANDRY_FAULT") == point


class AuditMismatch(RuntimeError):
    """The audit and the written file disagree (I2/I14): the molecule is failed rather than docked on a guess."""


class Unexplained(RuntimeError):
    """An RDKit-strict rotor is not written and nothing explains it (I3): Meeko changed behaviour."""


class InvalidSmarts(ValueError):
    """A freeze pattern RDKit cannot parse; refused before Meeko sees it, with the pattern named (flexibility.md 7.1)."""


# ---- chemistry (RDKit + Meeko, imported lazily so the helpers above load anywhere) ---------------------------------
def _rdkit():
    from rdkit import Chem
    return Chem


def versions():
    import meeko
    import rdkit
    return {"meeko": meeko.__version__, "rdkit": rdkit.__version__}


def embed(mol, seed, optimize):
    """Add hydrogens, embed in 3D and (optionally) minimise. Returns the molecule with one conformer and its provenance."""
    from rdkit.Chem import AllChem
    mol = _rdkit().AddHs(mol)
    params = AllChem.ETKDGv3()
    params.randomSeed = seed
    if AllChem.EmbedMolecule(mol, params) != 0:                       # large or strained molecules: random start
        params.useRandomCoords = True
        if AllChem.EmbedMolecule(mol, params) != 0:
            raise ValueError("could not generate 3D coordinates")
    provenance = f"ETKDGv3 seed {seed}"
    if not optimize:
        return mol, provenance + ", not minimised"
    if AllChem.MMFFHasAllMoleculeParams(mol):
        AllChem.MMFFOptimizeMolecule(mol, maxIters=2000)
        return mol, provenance + ", MMFF94"
    AllChem.UFFOptimizeMolecule(mol, maxIters=2000)
    return mol, provenance + ", UFF (no MMFF94 parameters)"


def read_structure(path):
    Chem = _rdkit()
    suffix = Path(path).suffix.lower()
    if suffix in (".sdf", ".sd", ".mol"):
        mol = next(iter(Chem.SDMolSupplier(str(path), removeHs=False)), None)
    elif suffix == ".mol2":
        mol = Chem.MolFromMol2File(str(path), removeHs=False)
    elif suffix == ".pdb":
        mol = Chem.MolFromPDBFile(str(path), removeHs=False)
    else:
        raise ValueError(f"unsupported structure file: {path}")
    if mol is None:
        raise ValueError(f"RDKit could not read {path}")
    return mol


def is_3d(mol):
    if mol.GetNumConformers() == 0:
        return False
    conf = mol.GetConformer()
    return conf.Is3D() and any(abs(conf.GetAtomPosition(i).z) > 1e-3 for i in range(mol.GetNumAtoms()))


def flat_molecule(item):
    """The molecule without 3D work: from a structure file, a SMILES or a peptide sequence."""
    Chem = _rdkit()
    if item.get("path"):
        return Chem.RemoveHs(read_structure(item["path"]))
    if item.get("smiles"):
        mol = Chem.MolFromSmiles(item["smiles"])
        if mol is None:
            raise ValueError("invalid SMILES")
        return mol
    if item.get("sequence"):
        mol = Chem.MolFromSequence(item["sequence"].strip().upper())
        if mol is None:
            raise ValueError("invalid peptide sequence (only the 20 standard residues are supported)")
        return mol
    raise ValueError("no SMILES, sequence or structure file given")


def build(item, seed, optimize):
    """The 3D molecule with explicit hydrogens plus the provenance sentence of its conformer (flexibility.md 6.5)."""
    Chem = _rdkit()
    if item.get("path"):
        mol = read_structure(item["path"])
        if is_3d(mol):
            if mol.GetNumAtoms() < Chem.AddHs(mol).GetNumAtoms():      # no or partial hydrogens (polar-H only, as GNINA writes)
                return Chem.AddHs(mol, addCoords=True), "your 3D file, with hydrogens added"
            return mol, "your 3D file, used as is"
        mol = Chem.RemoveHs(mol)                                       # flat or coordinate-less: rebuild in 3D
    else:
        mol = flat_molecule(item)
    return embed(mol, seed, optimize)


def source_kind(item, three_d=None):
    """`smiles`, `sequence`, `structure_3d` or `structure_2d` (API_CONTRACT 2.7); `three_d` says what the file held."""
    if item.get("path"):
        if three_d is None:
            try:
                three_d = is_3d(read_structure(item["path"]))
            except ValueError:
                three_d = False
        return "structure_3d" if three_d else "structure_2d"
    return "smiles" if item.get("smiles") else "sequence"


def source_file(item):
    return Path(item["path"]).name if item.get("path") else None


# peptide backbone: N-CA (phi) and CA-C (psi) of a residue whose carbonyl continues into the next residue or ends as
# the free acid; the amide N is a real amine or amide nitrogen (ring N allowed for proline), never an aromatic one
BACKBONE_SMARTS = "[NX3;!a;H1,H2,H3,$([NX3;R])]-[CX4;H1,H2]-[CX3](=[OX1])-[NX3,OX2H1,OX1-]"


def _side_sizes(mol, bond, heavy_index):
    """Heavy atoms on each side of an acyclic bond (None for a ring bond): what a rotation moves (flexibility.md 4.6)."""
    a, b = bond
    rd_bond = mol.GetBondBetweenAtoms(a, b)
    if rd_bond is None or rd_bond.IsInRing():
        return None
    seen, stack = {a}, [a]
    while stack:
        atom = stack.pop()
        for nb in mol.GetAtomWithIdx(atom).GetNeighbors():
            j = nb.GetIdx()
            if j == b and atom == a:
                continue
            if j not in seen:
                seen.add(j)
                stack.append(j)
    side_a = sum(1 for i in seen if i in heavy_index)
    return min(side_a, len(heavy_index) - side_a)


def _backbone_bonds(mol):
    """Bonds of a peptide backbone (phi, psi and the omega amide) as sorted index pairs; empty for non-peptides."""
    out = set()
    for n, ca, c, _o, x in mol.GetSubstructMatches(_rdkit().MolFromSmarts(BACKBONE_SMARTS), uniquify=True):
        out.add(tuple(sorted((n, ca))))
        out.add(tuple(sorted((ca, c))))
        if mol.GetAtomWithIdx(x).GetAtomicNum() == 7:
            out.add(tuple(sorted((c, x))))
    return out


def _order_label(order):
    return "aromatic" if order == 1.5 else int(order) if order in (1.0, 2.0, 3.0) else order


class Prepared:
    """One Meeko preparation with its bond snapshots: `chem` after the bond typer without any rule, `typed` after the
    rules and user freezes, `final` after `calc_flex`, plus the cut bonds. Hooks Meeko 0.8.0's private `_bond_typer`
    (flexibility.md 7.2); the golden tests pin the version."""

    def __init__(self, mol, flex, versions_):
        from meeko import MoleculePreparation, PDBQTWriterLegacy
        self.mol, self.flex = mol, flex
        kwargs, self.rules = meeko_options(flex)
        for _cls, smarts in self.rules:
            if _rdkit().MolFromSmarts(smarts) is None:
                raise InvalidSmarts(f"invalid SMARTS: {smarts}")
        self.pairs = [tuple(sorted(f["atoms"])) for f in flex["freeze"] if "atoms" in f]
        n = mol.GetNumAtoms()
        self.pairs_present = {p for p in self.pairs if p[0] < n and p[1] < n and mol.GetBondBetweenAtoms(*p) is not None}
        mk = MoleculePreparation(**kwargs)
        if not hasattr(mk, "_bond_typer") or not hasattr(mk, "calc_flex"):
            raise RuntimeError(f"Meeko {versions_['meeko']} has no bond-typer hook: the audit cannot be built")
        snap = {}
        original_typer, original_calc_flex = mk._bond_typer, mk.calc_flex

        def typer(setup, flexible_amides, smarts, indices):
            original_typer(setup, flexible_amides, [], [])              # chemistry only: amides, triple bonds, bond order
            snap["chem"] = {b: bi.rotatable for b, bi in setup.bond_info.items()}
            original_typer(setup, flexible_amides, smarts, indices)     # plus every rule, as Meeko applies them
            for pair in self.pairs_present:
                setup.bond_info[pair].rotatable = False                 # the single-bond freeze (7.2)
            snap["typed"] = {b: bi.rotatable for b, bi in setup.bond_info.items()}

        def calc_flex(setup, *args, **kw):
            result = original_calc_flex(setup, *args, **kw)
            snap["final"] = {b: bi.rotatable for b, bi in setup.bond_info.items()}
            snap["cut"] = [tuple(sorted(b)) for b in setup.ring_closure_info.bonds_removed]
            return result

        mk._bond_typer, mk.calc_flex = typer, calc_flex
        if _fault("meeko_raise"):
            raise RuntimeError("injected fault: Meeko failed")
        setups = mk.prepare(mol)
        if not setups:
            raise ValueError("Meeko produced no molecule setup")
        self.warning = f"{len(setups)} setups produced; the first was used" if len(setups) > 1 else None
        self.setup = setups[0]
        if not {"chem", "typed", "final"} <= set(snap):
            raise RuntimeError("Meeko did not call the bond typer or calc_flex: the audit hooks no longer apply")
        self.chem, self.typed, self.final, self.cut = snap["chem"], snap["typed"], snap["final"], set(snap["cut"])
        self.pdbqt, ok, err = PDBQTWriterLegacy.write_string(self.setup)
        if not ok:
            raise ValueError(f"Meeko could not write PDBQT: {err}")
        self.written = read_pdbqt(self.pdbqt)

    def free_bonds(self):
        """Bonds of the RDKit molecule that are torsions (rotatable after calc_flex and not a cut bond)."""
        n = self.mol.GetNumAtoms()
        return {b for b, r in self.final.items() if r and b not in self.cut and b[0] < n and b[1] < n}


def _pairs(mol, smarts, i=0, j=1):
    pattern = _rdkit().MolFromSmarts(smarts)
    if pattern is None:
        raise ValueError(f"invalid SMARTS: {smarts}")
    return {tuple(sorted((m[i], m[j]))) for m in mol.GetSubstructMatches(pattern, uniquify=False)}


def _amides(setup):
    """Meeko's amide set (amide, thioamide, urea, amidine, guanidine) and the tertiary ones it releases (bondtyper.py)."""
    amides = {tuple(sorted((m[0], m[1]))) for m in setup.find_pattern("[NX3]-[CX3]=[O,N,S]")}
    released = set()
    equivalent = setup.get_equivalent_atoms()
    for m in setup.find_pattern("[NX3]([!#1])([!#1])-[CX3]=[O,N,S]", uniquify=True):
        if equivalent[m[1]] != equivalent[m[2]]:
            released.add(tuple(sorted((m[0], m[3]))))
    return amides - released, released


def _rings_by_bond(setup):
    out = {}
    for ring in setup.rings:
        for bond in setup.get_bonds_in_ring(ring):
            out.setdefault(bond, []).append(ring)
    return out


def _strict_bonds(mol):
    """RDKit-strict rotatable bonds on the heavy-atom graph (as prepared-molecule index pairs) and both RDKit counts."""
    Chem = _rdkit()
    from rdkit.Chem import rdMolDescriptors
    from rdkit.Chem.rdMolDescriptors import NumRotatableBondsOptions
    tagged = Chem.RWMol(mol)
    for atom in tagged.GetAtoms():
        atom.SetIntProp("_prep_index", atom.GetIdx())
    heavy = Chem.RemoveHs(tagged.GetMol())
    strict = rdMolDescriptors.CalcNumRotatableBonds(heavy, NumRotatableBondsOptions.Strict)
    nonstrict = rdMolDescriptors.CalcNumRotatableBonds(heavy, NumRotatableBondsOptions.NonStrict)
    bonds = set()
    for m in heavy.GetSubstructMatches(Chem.MolFromSmarts(RDKIT_STRICT_SMARTS), uniquify=True):
        a, b = heavy.GetAtomWithIdx(m[0]).GetIntProp("_prep_index"), heavy.GetAtomWithIdx(m[1]).GetIntProp("_prep_index")
        bonds.add(tuple(sorted((a, b))))
    return bonds, strict, nonstrict, heavy.GetNumAtoms()


def _label(mol, bond):
    a, b = (mol.GetAtomWithIdx(i) for i in bond)
    return f"{a.GetSymbol()}{bond[0]}-{b.GetSymbol()}{bond[1]}"


_MACRO_REMEDY = {"no_cc_bond": "macrocycle_allow_aromatic_cut=true", "rigid_macrocycles": "macrocycles=open",
                 "too_large": "expert", "max_breaks": "expert"}


def classify(prepared, baseline=None):
    """Every bond of the RDKit molecule as exactly one of free, frozen (with a reason), cut or merged hydrogen (I1).

    Returns (bonds, counts). `baseline` is the bond table of the same molecule prepared with plain defaults; a bond that a
    rule or freeze turned off inherits the baseline's reason when it would have been frozen anyway (a terminal methyl in
    rigid mode is still "rotates nothing", not "fixed by you").
    """
    mol, setup, flex = prepared.mol, prepared.setup, prepared.flex
    n = mol.GetNumAtoms()
    merged = {a.index for a in setup.atoms if a.is_ignore and a.index < n}
    free = prepared.free_bonds()
    amides, released = _amides(setup)
    rings_by_bond = _rings_by_bond(setup)
    linear = _pairs(mol, "[*]-[*]#[*]-[*]", 0, 1) | _pairs(mol, "[*]-[*]#[*]-[*]", 2, 3) | _pairs(mol, "[*]-[*]#[*X1]", 0, 1)
    triple_axis = _pairs(mol, "[*]-[*]#[*]-[*]", 1, 2)
    rule_bonds = {cls: _pairs(mol, smarts) for cls, smarts in RULE_SMARTS.items()}
    user_smarts = {b for f in flex["freeze"] if "smarts" in f for b in _pairs(mol, f["smarts"])}
    strict_bonds, strict, nonstrict, heavy_atoms = _strict_bonds(mol)
    min_ring = flex["ring_opening"]["min_ring_size"] if flex["ring_opening"] else 7
    cut_rings = {ring for b in prepared.cut for ring in rings_by_bond.get(b, [])}
    base_rows = {(r["a"], r["b"]): r for r in (baseline or [])}

    def ring_size(bond):
        return min((len(r) for r in rings_by_bond.get(bond, [])), default=0)

    def macro_cause(bond):
        """Why a ring of `min_ring` or more atoms kept this bond fixed; the sub-cause names the remedy."""
        if flex["macrocycles"] == "rigid":
            return "rigid_macrocycles"
        if all(len(r) > MEEKO_MAX_RING_SIZE for r in rings_by_bond[bond]):
            return "too_large"
        eligible = {"C", "A"} if flex["macrocycle_allow_aromatic_cut"] else {"C"}
        for ring in rings_by_bond[bond]:
            if min_ring <= len(ring) <= MEEKO_MAX_RING_SIZE:
                for rb in setup.get_bonds_in_ring(ring):
                    if (prepared.typed.get(rb) and {setup.atoms[rb[0]].atom_type, setup.atoms[rb[1]].atom_type} <= eligible
                            and all(len(r) >= min_ring for r in rings_by_bond.get(rb, []))):
                        return "max_breaks"                            # a cuttable bond existed: Meeko's cut budget ran out
        return "no_cc_bond"

    def free_reason(bond):
        if bond in rings_by_bond:
            return {"reason": "ring_opened", "overridable": "macrocycles=rigid"}
        if bond in released:
            return {"reason": "released_amide", "sub": "x_pro"}
        if bond in amides:                                            # released by `amides: flexible`
            return {"reason": "released_amide", "sub": "amides_flexible", "overridable": "amides=frozen"}
        for cls in RULE_SMARTS:
            if bond in rule_bonds[cls]:
                return {"reason": cls, "overridable": f"{RULE_SETTING[cls]}=frozen"}
        if bond in triple_axis:
            return {"reason": "skeleton", "sub": "triple_bond_axis", "overridable": "freeze"}
        return {"reason": "skeleton", "sub": "skeleton" if bond in strict_bonds else "extra", "overridable": "freeze"}

    def frozen_reason(bond, order):
        if order != 1.0 and bond not in triple_axis:
            return {"reason": "order", "sub": {2.0: "double", 3.0: "triple", 1.5: "aromatic"}.get(order, "other")}
        if not prepared.chem.get(bond, False):                        # frozen by chemistry before any rule
            if bond in amides:
                return {"reason": "amide", "overridable": "amides=flexible"}
            return {"reason": "linear"} if bond in linear else {"reason": "order", "sub": "meeko"}
        if not prepared.typed.get(bond, False):                       # turned off by a rule or by the user
            base = base_rows.get(bond)
            if base is not None and base["state"] == "frozen":
                return {k: base[k] for k in ("reason", "sub", "overridable", "trivial") if k in base}
            if flex["mode"] == "rigid":
                return {"reason": "user", "sub": "rigid_mode", "overridable": "mode=flexible"}
            if bond in prepared.pairs_present or bond in user_smarts:
                return {"reason": "user", "sub": "pair" if bond in prepared.pairs_present else "smarts", "overridable": "unfreeze"}
            cls = next((c for c in RULE_SMARTS if bond in rule_bonds[c] and flex[RULE_SETTING[c]] == "frozen"), None)
            if cls:
                return {"reason": cls, "sub": "rule", "overridable": f"{RULE_SETTING[cls]}=flexible"}
            return {"reason": "order", "sub": "meeko"}                 # a typer rule not modelled here (none known in 0.8.0)
        if bond in rings_by_bond:
            size = ring_size(bond)
            if size < min_ring:
                return {"reason": "ring", "sub": str(size), "overridable": "ring_opening"}
            if any(r in cut_rings for r in rings_by_bond[bond]):
                return {"reason": "ring", "sub": "kept"}
            cause = macro_cause(bond)
            return {"reason": "macro_rigid", "sub": cause, "overridable": _MACRO_REMEDY[cause]}
        return {"reason": "terminal", "trivial": True}                 # rotation moves no atom (single-atom group)

    heavy_index = {a.GetIdx() for a in mol.GetAtoms() if a.GetAtomicNum() > 1}
    backbone = _backbone_bonds(mol)
    bonds, by_class, by_reason, merged_h = [], {}, {}, 0
    for rd_bond in mol.GetBonds():
        bond = tuple(sorted((rd_bond.GetBeginAtomIdx(), rd_bond.GetEndAtomIdx())))
        if bond[0] in merged or bond[1] in merged:
            merged_h += 1                                             # not a degree of freedom: counted once, not listed
            continue
        order = rd_bond.GetBondTypeAsDouble()
        size = ring_size(bond)
        row = {"a": bond[0], "b": bond[1], "atoms": _label(mol, bond), "order": _order_label(order),
               "aromatic": rd_bond.GetIsAromatic(), "ring": size, "ring_size": size or None, "strict": bond in strict_bonds,
               "sub": None, "overridable": None, "trivial": False, "backbone": bond in backbone,
               "moves_heavy_atoms": _side_sizes(mol, bond, heavy_index)}
        if bond in prepared.cut:
            row.update(state="cut", reason="cut", overridable="macrocycles=rigid")
        elif bond in free:
            row.update(state="free", **free_reason(bond))
            cls = row["reason"] if row["reason"] != "skeleton" else ("skeleton" if row["sub"] == "skeleton" else "other_extra")
            by_class[cls] = by_class.get(cls, 0) + 1
        else:
            row.update(state="frozen", **frozen_reason(bond, order))
            by_reason[row["reason"]] = by_reason.get(row["reason"], 0) + 1
        if row["reason"] == "polar_h":
            row["backbone"] = False                                   # an N-terminal NH3 rotor is not a phi or psi angle
        bonds.append(row)

    unexplained = [b["atoms"] for b in bonds if b["strict"] and b["state"] == "frozen" and b["reason"] == "terminal"]
    written = prepared.written
    counts = {
        "free": sum(by_class.values()), "rdkit_strict": strict, "rdkit_nonstrict": nonstrict,
        "torsdof": written["torsdof"], "skeleton": by_class.get("skeleton", 0), "polar_h": by_class.get("polar_h", 0),
        "symmetric_top": by_class.get("symmetric_top", 0), "ester": by_class.get("ester", 0),
        "released_amide": by_class.get("released_amide", 0), "ring_torsions": by_class.get("ring_opened", 0),
        "other_extra": by_class.get("other_extra", 0),
        "frozen": sum(by_reason.values()), "cut": sum(1 for b in bonds if b["state"] == "cut"), "merged_h": merged_h,
        "atoms": written["atoms"], "pseudo_atoms": written["pseudo_atoms"], "atom_types": len(written["types"]),
        "heavy_atoms": heavy_atoms, "bonds": mol.GetNumBonds(), "by_class": by_class, "frozen_by_reason": by_reason,
        "strict_not_written": sum(1 for b in bonds if b["strict"] and b["state"] != "free"),
        "unexplained_bonds": unexplained,
    }
    return bonds, counts


def requested_freezes(prepared, baseline_free):
    """What the user asked to freeze against what it changed (FREEZE_NOOP needs the comparison; Meeko is silent)."""
    applied, ignored = [], []

    def skip(rule, why, **more):
        ignored.append({**rule, "why": why, "reason": "no_match" if why in ("no_match", "no_such_bond") else "already_frozen",
                        "rule": rule, **more})

    for pair in prepared.pairs:
        rule = {"kind": "pair", "atoms": list(pair)}
        if pair not in prepared.pairs_present:
            skip(rule, "no_such_bond")
        elif pair in baseline_free:
            applied.append(rule)
        else:
            skip(rule, "already_frozen")
    for entry in prepared.flex["freeze"]:
        if "smarts" not in entry:
            continue
        rule = {"kind": "smarts", "smarts": entry["smarts"]}
        matched = _pairs(prepared.mol, entry["smarts"])
        hit = sorted(b for b in matched if b in baseline_free)
        if not matched:
            skip(rule, "no_match")
        elif not hit:
            skip(rule, "already_frozen", matched=len(matched))
        else:
            applied.append({**rule, "bonds": [list(b) for b in hit]})
    return {"freeze_applied": applied, "freeze_ignored": ignored}


def depiction(prepared, bonds=None):
    """2D coordinates of the kept atoms (heavy atoms and polar hydrogens) and one entry per drawn bond with its audit
    state, for the bond drawing (UX_SPEC 5.6, API_CONTRACT 2.7 `Drawing`)."""
    Chem = _rdkit()
    from rdkit.Chem import rdDepictor
    mol, setup = prepared.mol, prepared.setup
    n = mol.GetNumAtoms()
    rw = Chem.RWMol(mol)
    for atom in rw.GetAtoms():
        atom.SetIntProp("_prep_index", atom.GetIdx())
    for index in sorted((a.index for a in setup.atoms if a.is_ignore and a.index < n), reverse=True):
        rw.RemoveAtom(index)
    flat = rw.GetMol()
    flat.UpdatePropertyCache(strict=False)
    rdDepictor.Compute2DCoords(flat)
    conf = flat.GetConformer()
    atoms = []
    for atom in flat.GetAtoms():
        pos = conf.GetAtomPosition(atom.GetIdx())
        atoms.append({"i": atom.GetIntProp("_prep_index"), "el": atom.GetSymbol(), "x": round(pos.x, 3), "y": round(-pos.y, 3),
                      "charge": atom.GetFormalCharge(), "h": atom.GetTotalNumHs(includeNeighbors=True)})
    by_pair = {(row["a"], row["b"]): row for row in (bonds or [])}
    drawn = []
    for rd_bond in flat.GetBonds():
        a, b = rd_bond.GetBeginAtom().GetIntProp("_prep_index"), rd_bond.GetEndAtom().GetIntProp("_prep_index")
        row = by_pair.get(tuple(sorted((a, b))))
        drawn.append({"a": min(a, b), "b": max(a, b), "order": _order_label(rd_bond.GetBondTypeAsDouble()),
                      "state": row["state"] if row else "plain", "reason": row["reason"] if row else None})
    xs, ys = [a["x"] for a in atoms], [a["y"] for a in atoms]
    pad = 1.0
    return {"atoms": atoms, "bonds": drawn,
            "viewBox": f"{min(xs) - pad:.3f} {min(ys) - pad:.3f} {max(xs) - min(xs) + 2 * pad:.3f} {max(ys) - min(ys) + 2 * pad:.3f}"}


def flags_for(flex, counts, bonds, requested):
    flags = []
    if counts["free"] == 0 and counts["candidates"] > 0 and flex["mode"] != "rigid":
        flags.append("RIGID_BODY")                                    # I5: no silent zero
    if any(b["reason"] == "macro_rigid" and b["sub"] != "rigid_macrocycles" for b in bonds):
        flags.append("MACRO_KEPT_RIGID")
    if counts["torsdof"] != counts["free"]:
        flags.append("TORSDOF_MISMATCH")                              # I9: the engine reads BRANCH, not TORSDOF
    if flex["amides"] == "flexible" and any(b["state"] == "free" and b.get("sub") == "amides_flexible" for b in bonds):
        flags.append("AMIDES_FLEXIBLE")
    if requested["freeze_ignored"]:
        flags.append("FREEZE_NOOP")
    if counts["unexplained_bonds"]:
        flags.append("UNEXPLAINED_FREEZE")
    return flags


def audit_molecule(mol, flex, versions_):
    """The audit of one 3D molecule under `flex`, from the same setup that writes the file. Returns (prepared, core)."""
    prepared = Prepared(mol, flex, versions_)
    if is_default_flexibility(flex):
        baseline_bonds, baseline_free = None, prepared.free_bonds()
    else:                                                             # what the molecule could do with plain defaults
        plain = Prepared(mol, effective_flexibility(), versions_)
        baseline_bonds, _ = classify(plain)
        baseline_free = plain.free_bonds()
    bonds, counts = classify(prepared, baseline_bonds)
    counts["candidates"] = len(baseline_free)
    written = dict(prepared.written)
    if _fault("mismatch"):
        written["branches"] += 1
    problems = []
    if written["branches"] != counts["free"]:
        problems.append(f"the audit counts {counts['free']} free bonds but the written file has {written['branches']} BRANCH lines")
    if counts["frozen"] + counts["free"] + counts["cut"] + counts["merged_h"] != counts["bonds"]:
        problems.append("the bond accounting does not cover every bond")
    if written["pseudo_atoms"] != 2 * counts["cut"]:
        problems.append(f"{counts['cut']} cut bonds but {written['pseudo_atoms']} glue atoms were written")
    if problems:
        raise AuditMismatch("; ".join(problems))
    requested = requested_freezes(prepared, baseline_free)
    flags = flags_for(flex, counts, bonds, requested)
    if "UNEXPLAINED_FREEZE" in flags:
        raise Unexplained("a rotatable bond was left fixed and no rule explains it ("
                          + ", ".join(counts["unexplained_bonds"]) + "); not prepared")
    core = {"counts": counts, "bonds": bonds, "requested": requested, "flags": flags,
            "penalty_kcal": {"per_free_bond": AD4_TORSIONAL_KCAL_PER_BOND,
                             "total": round(AD4_TORSIONAL_KCAL_PER_BOND * counts["free"], 2), "engine": "autodock-gpu"},
            "drawing": depiction(prepared, bonds), "written": prepared.written,
            "file": {"format": "pdbqt", "sha256": sha256_text(prepared.pdbqt), "head": pdbqt_head(prepared.pdbqt)}}
    return prepared, core


def pdbqt_head(text, branches=3):
    """The torsion-tree head the drawer shows: ROOT, the first BRANCH lines, TORSDOF (UX_SPEC 5.6, File tab)."""
    head, seen = [], 0
    for line in text.splitlines():
        if line.startswith(("ROOT", "ENDROOT", "TORSDOF")):
            head.append(line)
        elif line.startswith("BRANCH") and seen < branches:
            head.append(line)
            seen += 1
    return head


def _reuse(flex_json, pdbqt, ohash):
    """An earlier preparation of the same source with the same options and versions (I8), re-read before trusting it."""
    try:
        audit = json.loads(flex_json.read_text())
    except (OSError, ValueError):
        return None
    if audit.get("options_hash") != ohash or not pdbqt.is_file():
        return None
    written = read_pdbqt(pdbqt.read_text())
    if written["branches"] != audit.get("counts", {}).get("free"):
        return None
    sdf = pdbqt.with_suffix(".sdf")
    return {"ok": True, "pdbqt": str(pdbqt), "sdf": str(sdf) if sdf.is_file() else None, "flex_json": str(flex_json),
            "reused": True, "smiles": written["smiles"], "torsions": written["branches"], "torsdof": written["torsdof"],
            "warnings": [], "audit": audit}


def prepare(item, job, versions_):
    """Prepare one ligand and audit it. Raises on any failure; never substitutes a rigid file (FX-12)."""
    Chem = _rdkit()
    outdir, formats = Path(job["outdir"]), job.get("formats", ["pdbqt"])
    seed, optimize = int(job.get("seed", 42)), bool(job.get("optimize", True))
    name = safe_name(item["name"])
    t0 = time.monotonic()
    if item.get("audit_only"):
        flat = flat_molecule(item)
        _, strict, nonstrict, heavy = _strict_bonds(Chem.AddHs(flat))
        return {"name": item["name"], "ok": True, "smiles": Chem.MolToSmiles(flat), "rdkit_strict": strict,
                "rdkit_nonstrict": nonstrict, "heavy_atoms": heavy, "seconds": round(time.monotonic() - t0, 3)}
    if not set(formats) - {"smiles"}:                                  # SMILES only: no 3D, no Meeko
        return {"name": item["name"], "ok": True, "pdbqt": None, "sdf": None, "flex_json": None, "warnings": [],
                "smiles": Chem.MolToSmiles(flat_molecule(item)), "seconds": round(time.monotonic() - t0, 3)}
    flex = effective_flexibility(job.get("flexibility"), item.get("flex"))
    input_sha = source_sha(item)
    ohash = options_hash(flex, versions_, seed, optimize, input_sha)
    flex_json = outdir / f"{name}.flex.json"
    if job.get("reuse") and not job.get("dry_run") and flex_json.is_file():
        reused = _reuse(flex_json, outdir / f"{name}.pdbqt", ohash)
        if reused is not None and ("sdf" not in formats or reused["sdf"] is not None):
            return {**reused, "name": item["name"], "seconds": round(time.monotonic() - t0, 3)}
    mol, conformer = build(item, seed, optimize)
    mol.SetProp("_Name", name)
    prepared, core = audit_molecule(mol, flex, versions_)
    seconds = round(time.monotonic() - t0, 3)
    warnings = [prepared.warning] if prepared.warning else []
    audit = {"schema": SCHEMA, "ligand": item["name"], "safe_name": name,
             "source": {"kind": source_kind(item, conformer.startswith("your 3D file")), "file": source_file(item),
                        "conformer": conformer, "input_sha": input_sha},
             "options": {**flex, "meeko": versions_["meeko"], "rdkit": versions_["rdkit"], "seed": seed, "optimize": optimize},
             "options_hash": ohash, **core, "limits": {}, "engines": {}, "prep_seconds": seconds,
             "prep": {"seconds": seconds, "worker": f"meeko {versions_['meeko']}, rdkit {versions_['rdkit']}",
                      "warnings": warnings, "ok": True, "error": None},
             "engine_confirmed": None, "frozen_verified": None}
    record = {"name": item["name"], "ok": True, "pdbqt": None, "sdf": None, "flex_json": None, "reused": False,
              "smiles": Chem.MolToSmiles(Chem.RemoveHs(mol)), "torsions": prepared.written["branches"],
              "torsdof": prepared.written["torsdof"], "warnings": warnings, "audit": audit, "seconds": seconds}
    if job.get("dry_run"):
        return record
    outdir.mkdir(parents=True, exist_ok=True)
    if "pdbqt" in formats:
        path = outdir / f"{name}.pdbqt"
        path.write_text(prepared.pdbqt)
        if read_pdbqt(path.read_text())["branches"] != audit["counts"]["free"]:
            path.unlink()
            raise AuditMismatch("the file on disk does not match the audit")
        record["pdbqt"] = str(path)
    if "sdf" in formats:
        path = outdir / f"{name}.sdf"
        path.write_text(Chem.MolToMolBlock(mol) + "$$$$\n")
        record["sdf"] = str(path)
    flex_json.write_text(json.dumps(audit))
    record["flex_json"] = str(flex_json)
    return record


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "--versions":
        emit(versions())
        return
    job = json.loads(Path(sys.argv[1]).read_text())
    versions_ = versions()
    for item in job["items"]:
        t0 = time.monotonic()
        try:
            emit(prepare(item, job, versions_))
        except Exception as exc:                                       # one bad ligand must not stop the chunk
            code = {"Unexplained": "UNEXPLAINED_FREEZE", "AuditMismatch": "AUDIT_MISMATCH",
                    "InvalidSmarts": "INVALID_SMARTS"}.get(type(exc).__name__, "PREP_FAILED")
            emit({"name": item["name"], "ok": False, "error": f"{type(exc).__name__}: {exc}", "code": code,
                  "seconds": round(time.monotonic() - t0, 3)})


if __name__ == "__main__":
    main()
