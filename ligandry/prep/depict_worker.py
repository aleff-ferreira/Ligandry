"""Long-lived RDKit worker for molecule sets. Runs inside the `rdkit-meeko` env (the API env has no RDKit).

    python depict_worker.py            # one JSON request per stdin line, one JSON answer per stdout line

Request  {"id": n, "op": "ping"|"validate"|"describe"|"depict"|"read"|"peptide"|"desalt", "items": [...]}
Answer   {"id": n, "ok": true, "result": ...}   or   {"id": n, "ok": false, "error": "..."}

Ops (each item carries a `key` the caller uses to match answers):
    validate  {"smiles"}    -> ok, canonical SMILES, fragment count, largest fragment; or a plain-words reason + the raw RDKit text
    describe  {"smiles"}    -> validate plus descriptors (MW, heavy atoms, strict rotatable bonds on the heavy-atom graph,
                               HBD, HBA, logP, formal charge, elements) and the pre-check flags of UX_SPEC 4.3
    depict    {"smiles"}    -> 2D coordinates, bond list and a viewBox for the thumbnail drawn by the browser
    read      {"path"}      -> the molecule of a staged SDF/MOL/MOL2/PDB file: canonical SMILES, is_3d, descriptors, flags
    peptide   {"sequence"}  -> the molecule of a linear peptide (standard residues): SMILES and descriptors
    desalt    {"path", "out", "name"} -> writes the largest fragment of a structure file to `out` (SDF, coordinates kept)

Nothing here decides anything scientific: flags name facts (`SALT`, `ELEMENT`, `ATOMTYPE_NO_MAP`, `IONISABLE_DRAWN_NEUTRAL`,
`NO_STRUCTURE`); the Plan turns them into notices and Decisions. The RDKit baseline for rotatable bonds is always the
heavy-atom graph, as flexibility.md 4.2 requires.
"""

import io
import json
import logging
import sys
from pathlib import Path

from rdkit import Chem, rdBase
from rdkit.Chem import Crippen, Descriptors, Lipinski, rdDepictor, rdMolDescriptors

rdBase.LogToPythonLogger()
_LOG = logging.getLogger("rdkit")
_LOG.setLevel(logging.DEBUG)
_LOG.propagate = False
_CAPTURE = io.StringIO()
_LOG.addHandler(logging.StreamHandler(_CAPTURE))

COMMON_ELEMENTS = {"C", "H", "N", "O", "S", "P", "F", "Cl", "Br", "I"}
EXTRA_MAP_ELEMENTS = {"F", "Cl", "Br", "I", "P", "B", "Si"}           # AutoGrid maps beyond the thesis set of eight types
ACID = [Chem.MolFromSmarts(s) for s in ("[CX3](=O)[OX2H1]", "[SX4](=O)(=O)[OX2H1]", "[PX4](=O)[OX2H1]", "c1nn[nH]n1")]
AMINE = Chem.MolFromSmarts("[NX3;+0;H2,H1,H0;!$(N[C,S,P]=[O,S,N]);!$(N-a);!$(N=*);!$(N#*);!$(N-[N,O,S]);!$(N-C=C)]")
AMIDINE = Chem.MolFromSmarts("[NX3;+0][CX3]=[NX2;+0]")
STRICT = rdMolDescriptors.NumRotatableBondsOptions.Strict


def plain_reason(raw):
    """RDKit's message in plain words; the raw text travels with it."""
    text = raw.lower()
    if "extra open parentheses" in text or "extra close parentheses" in text:
        return "the brackets do not match"
    if "unclosed ring" in text:
        return "a ring is opened but never closed"
    if "duplicate ring closure" in text or "ring closure" in text:
        return "a ring closure number is used twice in a row"
    if "explicit valence" in text:
        return "an atom has more bonds than it can carry (valence)"
    if "syntax error" in text or "failed parsing" in text:
        pos = ""
        for line in raw.splitlines():
            if "around position" in line:
                pos = " near position " + line.rsplit("position", 1)[1].strip(" :")
                break
        return "the SMILES has a syntax error" + pos
    if "kekul" in text:
        return "an aromatic ring cannot be kekulized (check the ring atoms and hydrogens)"
    if "non-ring atom" in text and "aromatic" in text:
        return "an aromatic atom is written outside a ring"
    return raw.strip().splitlines()[0][:160] if raw.strip() else "RDKit could not read this SMILES"


def brackets_mismatch(smiles):
    """True when `(`/`)` or `[`/`]` do not pair up: the one syntax error worth naming in plain words."""
    depth = {"(": 0, "[": 0}
    for ch in smiles:
        if ch in "([":
            depth[ch] += 1
        elif ch == ")":
            depth["("] -= 1
        elif ch == "]":
            depth["["] -= 1
        if depth["("] < 0 or depth["["] < 0:
            return True
    return depth["("] != 0 or depth["["] != 0


def parse(smiles):
    """(mol, reason, raw) for a SMILES; the reason is None when it parses."""
    _CAPTURE.truncate(0)
    _CAPTURE.seek(0)
    mol = Chem.MolFromSmiles(smiles) if smiles and smiles.strip() else None
    raw = _CAPTURE.getvalue().strip()
    if mol is None:
        if not (smiles and smiles.strip()):
            return None, "the SMILES is empty", raw
        if brackets_mismatch(smiles):
            return None, "the brackets do not match", raw
        return None, plain_reason(raw), raw
    return mol, None, raw


def fragments(mol):
    frags = Chem.GetMolFrags(mol, asMols=True, sanitizeFrags=False)
    largest = max(frags, key=lambda m: m.GetNumHeavyAtoms()) if len(frags) > 1 else mol
    return len(frags), Chem.MolToSmiles(largest) if len(frags) > 1 else None


def describe(mol):
    heavy = Chem.RemoveHs(mol)
    elements = sorted({a.GetSymbol() for a in heavy.GetAtoms()})
    flags = []
    if any(e not in COMMON_ELEMENTS for e in elements):
        flags.append("ELEMENT")
    if any(e in EXTRA_MAP_ELEMENTS for e in elements):
        flags.append("ATOMTYPE_NO_MAP")
    if any(heavy.HasSubstructMatch(p) for p in ACID) or heavy.HasSubstructMatch(AMINE) or heavy.HasSubstructMatch(AMIDINE):
        flags.append("IONISABLE_DRAWN_NEUTRAL")
    return {"mw": round(Descriptors.MolWt(heavy), 2), "heavy_atoms": heavy.GetNumHeavyAtoms(),
            "atoms_with_h": Chem.AddHs(heavy).GetNumAtoms(),
            "rotatable_bonds": int(rdMolDescriptors.CalcNumRotatableBonds(heavy, STRICT)),
            "hbd": int(Lipinski.NumHDonors(heavy)), "hba": int(Lipinski.NumHAcceptors(heavy)),
            "logp": round(Crippen.MolLogP(heavy), 2), "charge": int(Chem.GetFormalCharge(heavy)),
            "elements": elements, "flags": flags, "formula": rdMolDescriptors.CalcMolFormula(heavy)}


def op_validate(item, with_descriptors=False):
    mol, reason, raw = parse(item.get("smiles"))
    if mol is None:
        return {"key": item["key"], "ok": False, "reason": reason, "raw": raw}
    n_frag, largest = fragments(mol)
    out = {"key": item["key"], "ok": True, "canonical": Chem.MolToSmiles(mol), "fragments": n_frag, "largest": largest}
    if with_descriptors:
        out.update(describe(mol))
        if n_frag > 1:
            out["flags"] = ["SALT"] + out["flags"]
    return out


def op_depict(item):
    mol, reason, raw = parse(item.get("smiles"))
    if mol is None:
        return {"key": item["key"], "ok": False, "reason": reason, "raw": raw}
    mol = Chem.RemoveHs(mol)
    rdDepictor.SetPreferCoordGen(False)
    rdDepictor.Compute2DCoords(mol)
    conf = mol.GetConformer()
    Chem.WedgeMolBonds(mol, conf)       # a molecule read from a SMILES has chiral tags but no wedge or hash bond until this: without it
                                        # the two enantiomers are one flat drawing
    atoms = []
    for a in mol.GetAtoms():
        p = conf.GetAtomPosition(a.GetIdx())
        rec = {"i": a.GetIdx(), "el": a.GetSymbol(), "x": round(p.x, 3), "y": round(-p.y, 3)}     # y down, as SVG draws
        if a.GetFormalCharge():
            rec["charge"] = a.GetFormalCharge()
        if a.GetTotalNumHs() and a.GetSymbol() != "C":
            rec["h"] = a.GetTotalNumHs()
        atoms.append(rec)
    bonds = []
    for b in mol.GetBonds():
        rec = {"a": b.GetBeginAtomIdx(), "b": b.GetEndAtomIdx(), "order": int(b.GetBondTypeAsDouble()) if not b.GetIsAromatic() else 1,
               "aromatic": bool(b.GetIsAromatic()), "ring": bool(b.IsInRing())}
        if b.GetBondDir() in (Chem.BondDir.BEGINWEDGE, Chem.BondDir.BEGINDASH):
            rec["wedge"] = "up" if b.GetBondDir() == Chem.BondDir.BEGINWEDGE else "down"
        bonds.append(rec)
    xs = [a["x"] for a in atoms] or [0.0]
    ys = [a["y"] for a in atoms] or [0.0]
    margin = 0.8
    return {"key": item["key"], "ok": True, "atoms": atoms, "bonds": bonds,
            "viewBox": f"{min(xs) - margin:.3f} {min(ys) - margin:.3f} {max(xs) - min(xs) + 2 * margin:.3f} {max(ys) - min(ys) + 2 * margin:.3f}"}


def read_structure(path):
    suffix = Path(path).suffix.lower()
    if suffix in (".sdf", ".sd", ".mol"):
        mol = next(iter(Chem.SDMolSupplier(str(path), removeHs=False)), None)
    elif suffix == ".mol2":
        mol = Chem.MolFromMol2File(str(path), removeHs=False)
    elif suffix == ".pdb":
        mol = Chem.MolFromPDBFile(str(path), removeHs=False)
    else:
        raise ValueError(f"unsupported structure file: {Path(path).name}")
    if mol is None:
        raise ValueError(f"RDKit could not read {Path(path).name}")
    return mol


def op_read(item):
    try:
        mol = read_structure(item["path"])
    except Exception as exc:                                       # noqa: BLE001  one bad file must not stop the batch
        return {"key": item["key"], "ok": False, "reason": str(exc), "raw": str(exc)}
    conf = mol.GetConformer() if mol.GetNumConformers() else None
    is_3d = bool(conf and conf.Is3D() and any(abs(conf.GetAtomPosition(i).z) > 1e-3 for i in range(mol.GetNumAtoms())))
    heavy = Chem.RemoveHs(mol)
    n_frag, largest = fragments(heavy)
    out = {"key": item["key"], "ok": True, "canonical": Chem.MolToSmiles(heavy), "fragments": n_frag, "largest": largest, "is_3d": is_3d}
    out.update(describe(heavy))
    if n_frag > 1:
        out["flags"] = ["SALT"] + out["flags"]
    return out


def op_peptide(item):
    mol = Chem.MolFromSequence((item.get("sequence") or "").strip().upper())
    if mol is None:
        return {"key": item["key"], "ok": False, "reason": "invalid peptide sequence (only the 20 standard residues are supported)", "raw": ""}
    out = {"key": item["key"], "ok": True, "canonical": Chem.MolToSmiles(mol), "fragments": 1, "largest": None}
    out.update(describe(mol))
    return out


def op_desalt(item):
    """'Keep the largest piece' for a molecule that comes from a structure file: the piece with the most heavy atoms (the one
    `fragments` names), written to `out` as an SDF with its coordinates and hydrogens. The preparation reads that file, so it
    must hold one piece: Meeko refuses a file with several."""
    try:
        mol = read_structure(item["path"])
    except Exception as exc:                                       # noqa: BLE001  one bad file is this item's answer
        return {"key": item["key"], "ok": False, "reason": str(exc), "raw": str(exc)}
    frags = Chem.GetMolFrags(mol, asMols=True)
    largest = max(frags, key=lambda m: m.GetNumHeavyAtoms())
    largest.SetProp("_Name", str(item.get("name") or ""))
    Path(item["out"]).write_text(Chem.MolToMolBlock(largest) + "$$$$\n")
    heavy = Chem.RemoveHs(largest)
    return {"key": item["key"], "ok": True, "fragments": len(frags), "canonical": Chem.MolToSmiles(heavy), "heavy_atoms": heavy.GetNumHeavyAtoms()}


OPS = {"validate": lambda i: op_validate(i, False), "describe": lambda i: op_validate(i, True), "depict": op_depict,
       "read": op_read, "peptide": op_peptide, "desalt": op_desalt}


def handle(request):
    op = request.get("op")
    if op == "ping":
        return {"rdkit": rdBase.rdkitVersion, "python": sys.version.split()[0]}
    if op not in OPS:
        raise ValueError(f"unknown op {op}")
    fn = OPS[op]
    results = []
    for item in request.get("items", []):
        try:
            results.append(fn(item))
        except Exception as exc:                                   # noqa: BLE001  per item, never per batch
            results.append({"key": item.get("key"), "ok": False, "reason": f"{type(exc).__name__}: {exc}", "raw": str(exc)})
    return {"results": results}


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
            answer = {"id": request.get("id"), "ok": True, "result": handle(request)}
        except Exception as exc:                                   # noqa: BLE001  a bad request must not kill the worker
            answer = {"id": (request.get("id") if isinstance(request, dict) else None), "ok": False, "error": f"{type(exc).__name__}: {exc}"}
        sys.stdout.write(json.dumps(answer) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
