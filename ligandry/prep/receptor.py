"""Receptor preparation: PDB (or PDBQT) to the PDBQT that AutoGrid4 and Vina-style engines read.

PDB2PQR/PROPKA adds hydrogens at the requested pH when the file has none (Meeko needs them to pick the
protonation and tautomer of each residue), then Meeko assigns AutoDock atom types and charges. On the thesis
receptor (trypanothione reductase) this chain gives the same atom-type census as Meeko run on the thesis'
own hydrogens, i.e. the same histidine states.
"""

from __future__ import annotations

import json
import math
import shutil
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from . import receptor_analysis as ra
from .tools import PrepError, find_tool, run_tool

MIN_H_FRACTION = 0.2                 # proteins are about half hydrogen; a file below this was stripped
METALS = {"ZN", "MG", "MN", "FE", "CU", "NI", "CO", "CA", "CD", "HG"}
HIS_RESNAMES = {"HIS", "HID", "HIE", "HIP", "HSD", "HSE", "HSP"}
HIS_STATES = ("HID", "HIE", "HIP")
RING_HEAVY = ("CG", "ND1", "CD2", "CE1", "NE2")
METAL_COORD_DIST = 2.8
RING_FLIP_SHIFT = 0.3


def has_hydrogens(pdb: Path) -> bool:
    atoms = hydrogens = 0
    for line in Path(pdb).read_text(errors="ignore").splitlines():
        if line.startswith("ATOM"):
            atoms += 1
            element = line[76:78].strip() if len(line) >= 78 else ""
            if element == "H" or (not element and line[12:16].strip().startswith("H")):
                hydrogens += 1
    return atoms > 0 and hydrogens / atoms >= MIN_H_FRACTION


def _xyz(line: str) -> Tuple[float, float, float]:
    return float(line[30:38]), float(line[38:46]), float(line[46:54])


def _dist(a: Tuple[float, float, float], b: Tuple[float, float, float]) -> float:
    return math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2)


def _his_id(line: str) -> str:
    return f"{line[21].strip()}:{int(line[22:26])}{line[26].strip()}"


def _place_ring_h(n_xyz: Tuple[float, float, float], a_xyz: Tuple[float, float, float],
                  b_xyz: Tuple[float, float, float], length: float = 1.01) -> Tuple[float, float, float]:
    ua = [n_xyz[i] - a_xyz[i] for i in range(3)]
    ub = [n_xyz[i] - b_xyz[i] for i in range(3)]
    for u in (ua, ub):
        norm = math.sqrt(sum(c * c for c in u)) or 1.0
        for i in range(3):
            u[i] /= norm
    d = [ua[i] + ub[i] for i in range(3)]
    norm = math.sqrt(sum(c * c for c in d)) or 1.0
    return tuple(n_xyz[i] + length * d[i] / norm for i in range(3))       # type: ignore[return-value]


def _renumber(text: str) -> str:
    out, serial = [], 0
    for line in text.splitlines():
        if line.startswith(("ATOM", "HETATM")):
            serial += 1
            line = line[:6] + f"{serial % 100000:5d}" + line[11:]
        out.append(line)
    return "\n".join(out) + "\n"


def normalize_waters_to_hoh(pdb: Path) -> int:
    """Convert PDB2PQR `WAT` (`OW`, `HW`, `HW`) records into Meeko-compatible `HOH` (`O`, `H1`, `H2`)."""
    lines = Path(pdb).read_text(errors="ignore").splitlines()
    out: List[str] = []
    changed = 0
    water_keys = set()
    hw_idx = 0
    last_key: Optional[Tuple[str, str]] = None
    for line in lines:
        if line.startswith(("ATOM", "HETATM")) and line[17:20].strip() == "WAT":
            key = (line[21:22], line[22:27])
            if key != last_key:
                hw_idx = 0
                last_key = key
            water_keys.add(key)
            aname = line[12:16].strip()
            el = line[76:78].strip() if len(line) >= 78 else ""
            if aname in ("OW", "O"):
                new_name, new_el = " O  ", el or "O"
            elif aname.startswith("H"):
                hw_idx += 1
                new_name, new_el = (f" H{hw_idx} " if hw_idx <= 9 else f"H{hw_idx:<3}"), el or "H"
            else:
                new_name, new_el = line[12:16], el or "O"
            padded = line.ljust(78)
            line = padded[:12] + new_name[:4] + padded[16:17] + "HOH" + padded[20:76] + f"{new_el[:2]:>2s}" + padded[78:]
            changed += 1
        out.append(line)
    if changed:
        Path(pdb).write_text("\n".join(out) + "\n")
    return len(water_keys)


def histidine_states(pdb: Path) -> Dict[str, str]:
    """Return `{his_id: 'HID'|'HIE'|'HIP'}` for all histidines in a PDB file."""
    by_res: Dict[str, Dict[str, Any]] = {}
    for line in Path(pdb).read_text(errors="ignore").splitlines():
        if line.startswith(("ATOM", "HETATM")) and line[17:20].strip() in HIS_RESNAMES:
            try:
                hid = _his_id(line)
            except ValueError:
                continue
            entry = by_res.setdefault(hid, {"resname": line[17:20].strip(), "atoms": set()})
            entry["atoms"].add(line[12:16].strip())
    states: Dict[str, str] = {}
    for hid, entry in by_res.items():
        names, rn = entry["atoms"], entry["resname"]
        if "HD1" in names and "HE2" in names:
            states[hid] = "HIP"
        elif "HD1" in names:
            states[hid] = "HID"
        elif "HE2" in names:
            states[hid] = "HIE"
        elif rn in ("HID", "HSD"):
            states[hid] = "HID"
        elif rn in ("HIE", "HSE"):
            states[hid] = "HIE"
        elif rn in ("HIP", "HSP"):
            states[hid] = "HIP"
    return states


def apply_histidine_states(pdb: Path, states: Dict[str, str], unmatched: Optional[List[str]] = None) -> Dict[str, str]:
    """Rewrite the ring hydrogens of chosen histidines in place (HID: HD1 only, HIE: HE2 only, HIP: both) and return the
    forms that were applied, `{his_id: state}`.

    A missing ring hydrogen is placed 1.01 Å from its nitrogen, in the ring plane, away from the two ring neighbours.
    The residue is named HIS so Meeko reads the form from the hydrogens, as it does for files that bring their own.
    An id that names no histidine of the file, or a histidine without the ring atoms a hydrogen needs, is not applied
    and is appended to `unmatched` (when given), so a caller never records a form that was not set.
    """
    pdb = Path(pdb)
    lines = pdb.read_text(errors="ignore").splitlines()
    by_res: Dict[str, List[int]] = {}
    for i, line in enumerate(lines):
        if line.startswith(("ATOM", "HETATM")) and line[17:20].strip() in HIS_RESNAMES:
            try:
                by_res.setdefault(_his_id(line), []).append(i)
            except ValueError:
                continue
    out: List[Optional[str]] = list(lines)
    applied: Dict[str, str] = {}
    for his_id, state in states.items():
        idx = by_res.get(his_id)
        if not idx or state not in HIS_STATES:
            if unmatched is not None:
                unmatched.append(his_id)
            continue
        atoms = {lines[i][12:16].strip(): i for i in idx}
        want = {"HD1": state in ("HID", "HIP"), "HE2": state in ("HIE", "HIP")}
        ring = {"HD1": ("ND1", ("CG", "CE1")), "HE2": ("NE2", ("CD2", "CE1"))}
        if any(keep and hname not in atoms and not (ring[hname][0] in atoms and all(n in atoms for n in ring[hname][1]))
               for hname, keep in want.items()):
            if unmatched is not None:                                   # the hydrogen cannot be placed: say so, change nothing
                unmatched.append(his_id)
            continue
        for i in idx:
            out[i] = out[i][:17] + "HIS" + out[i][20:]                  # type: ignore[index]
        for hname, keep in want.items():
            if not keep and hname in atoms:
                out[atoms[hname]] = None
            elif keep and hname not in atoms:
                n_name, nb = ring[hname]
                n_line = lines[atoms[n_name]]
                pos = _place_ring_h(_xyz(n_line), _xyz(lines[atoms[nb[0]]]), _xyz(lines[atoms[nb[1]]]))
                new = (f"ATOM  {0:5d}  {hname:<3s} HIS {n_line[21]}{n_line[22:27]}   {pos[0]:8.3f}{pos[1]:8.3f}{pos[2]:8.3f}"
                       f"  1.00  0.00           H")
                out[atoms[n_name]] = out[atoms[n_name]] + "\n" + new    # type: ignore[operator]
        applied[his_id] = state
    pdb.write_text(_renumber("\n".join(l for l in out if l is not None) + "\n"))
    return applied


def _atom_xyz(pdb: Optional[Path], his_id: str, name: str) -> Optional[Tuple[float, float, float]]:
    """Coordinates of one named atom of one histidine of a PDB file, or None."""
    if pdb is None:
        return None
    for line in Path(pdb).read_text(errors="ignore").splitlines():
        if line.startswith(("ATOM", "HETATM")) and line[12:16].strip() == name and line[17:20].strip() in HIS_RESNAMES:
            try:
                if _his_id(line) == his_id:
                    return _xyz(line)
            except ValueError:
                continue
    return None


def metal_override_warnings(cleaned: Path, applied: Dict[str, str], prepared: Optional[Path] = None) -> List[Dict[str, str]]:
    """The histidine forms the user chose that put a hydrogen on the ring nitrogen a kept metal binds.

    `cleaned` is the heavy-atom structure before protonation (it names the metals and the ring nitrogens within reach of
    them, `_find_metal_coordinating_histidines`); `applied` the forms that were set, `{his_id: state}`, in that file's
    residue ids; `prepared` the file they were set in (it tells how far the hydrogen sits from the metal). The default
    guard of `protonate_pdb` keeps that nitrogen free; a chosen form is applied afterwards and wins, so the choice is
    reported (`T-HIS-METAL-OVERRIDE`) instead of undoing it. The form that keeps the nitrogen free is not a conflict.
    """
    if not applied:
        return []
    coord = _find_metal_coordinating_histidines(Path(cleaned))
    out: List[Dict[str, str]] = []
    for his_id, state in applied.items():
        info = coord.get(his_id)
        if info is None or state == info["enforced_state"]:
            continue
        n_atom = info["coord_atom"]
        h_name = "HE2" if n_atom == "NE2" else "HD1"
        h_xyz = _atom_xyz(prepared, his_id, h_name)
        reach = f" {h_name} then sits {_dist(h_xyz, info['metal_xyz']):.1f} Å from it." if h_xyz is not None else ""
        out.append({"code": "T-HIS-METAL-OVERRIDE", "his_id": his_id, "metal": info["metal_label"], "state": state, "enforced": info["enforced_state"],
                    "text": (f"HIS {his_id} is {state} as you chose, but its {n_atom} binds {info['metal_label']}.{reach} "
                             f"{info['enforced_state']} keeps that nitrogen free.")})
    return out


def apply_chosen_histidines(source: Path, chosen: Dict[str, str], cleaned: Path,
                            id_map: Optional[ra.IdMap] = None) -> Tuple[Dict[str, str], List[str], List[Dict[str, str]]]:
    """Set the histidine forms the user chose, given by the residue ids of the file they uploaded, in `source` (protonated, or
    carrying its own hydrogens), whose ids are those of the cleaned structure `cleaned` (`id_map` says how the two differ).

    Returns `(applied, unmatched, overrides)`: the forms that were set and the ids that could not be, both in the file's ids,
    and the `T-HIS-METAL-OVERRIDE` warnings in the cleaned structure's ids (the frame the guard's own warnings are in;
    `warnings_to_file` brings a list of them to the file's)."""
    idm = id_map or ra.IdMap()
    todo: Dict[str, str] = {}
    back: Dict[str, str] = {}
    lost: List[str] = []
    for file_id, state in chosen.items():
        cleaned_id = idm.id_to_cleaned(file_id)
        if cleaned_id is None:
            lost.append(file_id)
            continue
        todo[cleaned_id] = state
        back[cleaned_id] = file_id
    if not todo:
        return {}, lost, []
    unmatched: List[str] = []
    applied = apply_histidine_states(source, todo, unmatched=unmatched)
    overrides = metal_override_warnings(cleaned, applied, source)
    return ({back[k]: v for k, v in applied.items()}, lost + [back[k] for k in unmatched], overrides)


def cleaned_id_map(cleaned: Path) -> ra.IdMap:
    """The id map of a cleaned structure, from the record written beside it (`cleaned.json`, made with `cleaned.pdb` by the
    target and by each of its variants); none when the file is not one of those or has nothing to map."""
    cleaned = Path(cleaned)
    record = cleaned.with_name("cleaned.json")
    if cleaned.name != "cleaned.pdb" or not record.is_file():
        return ra.IdMap()
    try:
        return ra.IdMap(json.loads(record.read_text()).get("id_map"))
    except (OSError, ValueError, AttributeError):
        return ra.IdMap()


def warnings_to_file(warnings: List[Dict[str, str]], id_map: Optional[ra.IdMap]) -> None:
    """Rewrite, in place, the residue ids that metal warnings name (`his_id`, `metal`, the sentence) from the cleaned structure's
    to the file's, so a person reads the ids of the file they uploaded."""
    if not id_map:
        return
    for w in warnings:
        w["his_id"] = id_map.id_to_file(w["his_id"]) or w["his_id"]
        w["metal"] = id_map.text_to_file(w.get("metal", ""))
        w["text"] = id_map.text_to_file(w.get("text", ""))


def replace_guard_warnings(metal_warnings: List[Dict[str, str]], overrides: Sequence[Dict[str, str]]) -> None:
    """Put `overrides` (from `metal_override_warnings`) into `metal_warnings`, dropping the guard's own warning about the same
    histidine: it says the nitrogen was kept free, which the chosen form has since undone."""
    ids = {w["his_id"] for w in overrides}
    metal_warnings[:] = [w for w in metal_warnings
                         if not (w.get("his_id") in ids and w.get("code") in ("T-HIS-METAL-FLIP", "T-HIS-METAL-CLASH"))] + list(overrides)


def _find_metal_coordinating_histidines(pdb: Path) -> Dict[str, Dict[str, Any]]:
    """Identify histidines with ND1 or NE2 within `METAL_COORD_DIST` Å of a kept metal atom."""
    lines = Path(pdb).read_text(errors="ignore").splitlines()
    metals: List[Tuple[str, Tuple[float, float, float]]] = []
    his_ring: Dict[str, Dict[str, Tuple[float, float, float]]] = {}
    for line in lines:
        if not line.startswith(("ATOM", "HETATM")):
            continue
        rn = line[17:20].strip().upper()
        el = (line[76:78].strip().upper() if len(line) >= 78 else "")
        try:
            xyz = _xyz(line)
        except ValueError:
            continue
        if el in METALS or (not el and rn in METALS):
            chain = line[21].strip() or "?"
            resseq = line[22:26].strip()
            metals.append((f"{rn} {chain}:{resseq}", xyz))
        elif rn in HIS_RESNAMES:
            aname = line[12:16].strip()
            if aname in RING_HEAVY:
                try:
                    hid = _his_id(line)
                except ValueError:
                    continue
                his_ring.setdefault(hid, {})[aname] = xyz
    if not metals:
        return {}
    coord: Dict[str, Dict[str, Any]] = {}
    for hid, ring in his_ring.items():
        best: Optional[Tuple[float, str, str, Tuple[float, float, float]]] = None
        for n_name in ("ND1", "NE2"):
            if n_name not in ring:
                continue
            for m_label, m_xyz in metals:
                d = _dist(ring[n_name], m_xyz)
                if d <= METAL_COORD_DIST and (best is None or d < best[0]):
                    best = (d, n_name, m_label, m_xyz)
        if best is not None:
            d, coord_atom, m_label, m_xyz = best
            coord[hid] = {
                "coord_atom": coord_atom,
                "enforced_state": "HID" if coord_atom == "NE2" else "HIE",
                "metal_label": m_label,
                "metal_xyz": m_xyz,
                "orig_n_dist": d,
                "ring": ring,
            }
    return coord


def _guard_metal_histidines(out_pdb: Path, coord_his: Dict[str, Dict[str, Any]],
                            metal_warnings: Optional[List[Dict[str, str]]] = None,
                            log: Optional[Callable[[str], None]] = None) -> None:
    """Restore metal-coordinating histidine ring coordinates if PDB2PQR flipped them and avoid coordinating-N protonation."""
    if not coord_his:
        return
    lines = Path(out_pdb).read_text(errors="ignore").splitlines()
    by_res: Dict[str, List[int]] = {}
    for i, line in enumerate(lines):
        if line.startswith(("ATOM", "HETATM")) and line[17:20].strip() in HIS_RESNAMES:
            try:
                by_res.setdefault(_his_id(line), []).append(i)
            except ValueError:
                continue
    out: List[Optional[str]] = list(lines)
    modified = False
    for hid, info in coord_his.items():
        idx = by_res.get(hid)
        if not idx:
            continue
        atom_idx: Dict[str, int] = {}
        out_ring: Dict[str, Tuple[float, float, float]] = {}
        for i in idx:
            aname = lines[i][12:16].strip()
            atom_idx[aname] = i
            if aname in RING_HEAVY:
                try:
                    out_ring[aname] = _xyz(lines[i])
                except ValueError:
                    pass
        shifts = [_dist(out_ring[a], info["ring"][a]) for a in RING_HEAVY if a in out_ring and a in info["ring"]]
        flipped = bool(shifts and max(shifts) > RING_FLIP_SHIFT)
        coord_atom = info["coord_atom"]
        if not flipped and coord_atom in out_ring:
            new_n_dist = _dist(out_ring[coord_atom], info["metal_xyz"])
            c_dists = [_dist(out_ring[c], info["metal_xyz"]) for c in ("CE1", "CD2") if c in out_ring]
            if new_n_dist > info["orig_n_dist"] + RING_FLIP_SHIFT and c_dists and min(c_dists) < new_n_dist:
                flipped = True
        has_d, has_e = "HD1" in atom_idx, "HE2" in atom_idx
        cur_state = "HIP" if (has_d and has_e) else ("HID" if has_d else ("HIE" if has_e else ""))
        enforced = info["enforced_state"]
        clash = cur_state != enforced
        if not flipped and not clash:
            continue
        modified = True
        if flipped:
            for aname, i in list(atom_idx.items()):
                if aname in info["ring"]:
                    x, y, z = info["ring"][aname]
                    out[i] = lines[i][:30] + f"{x:8.3f}{y:8.3f}{z:8.3f}" + lines[i][54:]
            for hname in ("HD1", "HE2", "HD2", "HE1"):
                if hname in atom_idx:
                    out[atom_idx[hname]] = None
            for i in idx:
                if out[i] is not None:
                    out[i] = out[i][:17] + enforced + out[i][20:]
            ring = {a: info["ring"].get(a) or out_ring.get(a) for a in RING_HEAVY}
            placements: List[Tuple[str, str, Tuple[float, float, float]]] = []
            if enforced == "HID" and ring["ND1"] and ring["CG"] and ring["CE1"]:
                placements.append(("ND1", "HD1", _place_ring_h(ring["ND1"], ring["CG"], ring["CE1"], 1.01)))
            if enforced == "HIE" and ring["NE2"] and ring["CD2"] and ring["CE1"]:
                placements.append(("NE2", "HE2", _place_ring_h(ring["NE2"], ring["CD2"], ring["CE1"], 1.01)))
            if ring["CD2"] and ring["CG"] and ring["NE2"]:
                placements.append(("CD2", "HD2", _place_ring_h(ring["CD2"], ring["CG"], ring["NE2"], 1.09)))
            if ring["CE1"] and ring["ND1"] and ring["NE2"]:
                placements.append(("CE1", "HE1", _place_ring_h(ring["CE1"], ring["ND1"], ring["NE2"], 1.09)))
            for anchor, hname, pos in placements:
                ai = atom_idx.get(anchor)
                if ai is not None and out[ai] is not None:
                    ref = lines[ai]
                    new_line = (f"ATOM  {0:5d}  {hname:<3s} {enforced} {ref[21]}{ref[22:27]}   "
                                f"{pos[0]:8.3f}{pos[1]:8.3f}{pos[2]:8.3f}  1.00  0.00           H")
                    out[ai] = out[ai] + "\n" + new_line
            msg = (f"kept metal-coordinating geometry for HIS {hid} near {info['metal_label']} "
                   f"(prevented ring flip; set {enforced})")
            if log:
                log(msg)
            if metal_warnings is not None:
                metal_warnings.append({"code": "T-HIS-METAL-FLIP", "his_id": hid, "metal": info["metal_label"],
                                       "state": enforced, "text": msg})
        else:
            for i in idx:
                if out[i] is not None:
                    out[i] = out[i][:17] + enforced + out[i][20:]
            want = {"HD1": enforced == "HID", "HE2": enforced == "HIE"}
            for hname, keep in want.items():
                if not keep and hname in atom_idx:
                    out[atom_idx[hname]] = None
                elif keep and hname not in atom_idx:
                    n_name, nb = ("ND1", ("CG", "CE1")) if hname == "HD1" else ("NE2", ("CD2", "CE1"))
                    if n_name in out_ring and all(n in out_ring for n in nb) and n_name in atom_idx:
                        pos = _place_ring_h(out_ring[n_name], out_ring[nb[0]], out_ring[nb[1]], 1.01)
                        ref = lines[atom_idx[n_name]]
                        new_line = (f"ATOM  {0:5d}  {hname:<3s} {enforced} {ref[21]}{ref[22:27]}   "
                                    f"{pos[0]:8.3f}{pos[1]:8.3f}{pos[2]:8.3f}  1.00  0.00           H")
                        out[atom_idx[n_name]] = (out[atom_idx[n_name]] or ref) + "\n" + new_line
            msg = (f"set HIS {hid} to {enforced} near {info['metal_label']} so {coord_atom} "
                   f"stays unprotonated for coordination")
            if log:
                log(msg)
            if metal_warnings is not None:
                metal_warnings.append({"code": "T-HIS-METAL-CLASH", "his_id": hid, "metal": info["metal_label"],
                                       "state": enforced, "text": msg})
    if modified:
        text = "\n".join(l for l in out if l is not None) + "\n"
        Path(out_pdb).write_text(_renumber(text))


def protonate_pdb(pdb: Path, outdir: Path, prefix: Path, ph: float = 7.4, keep_waters: bool = False,
                  log: Optional[Callable[[str], None]] = None, timeout: float = 900,
                  metal_warnings: Optional[List[Dict[str, str]]] = None) -> Path:
    """Protonate a heavy-atom PDB with PDB2PQR/PROPKA, normalizing kept waters and protecting metal-coordinating histidines."""
    pdb = Path(pdb)
    outdir = Path(outdir)
    outdir.mkdir(parents=True, exist_ok=True)
    stem = pdb.stem
    out_pdb = outdir / f"{stem}_h.pdb"
    coord_his = _find_metal_coordinating_histidines(pdb)
    cmd = [find_tool(prefix, "pdb2pqr"), "--ff", "AMBER", "--ffout", "AMBER", "--with-ph", str(ph),
           "--titration-state-method", "propka", "--keep-chain"]
    if not keep_waters:
        cmd.append("--drop-water")
    cmd.extend(["--pdb-output", out_pdb, pdb, outdir / f"{stem}_h.pqr"])
    run_tool(cmd, timeout=timeout, log=log)
    if keep_waters:
        normalize_waters_to_hoh(out_pdb)
    _guard_metal_histidines(out_pdb, coord_his, metal_warnings=metal_warnings, log=log)
    return out_pdb


def prepare_receptor(receptor: Path, outdir: Path, prefix: Path, ph: float = 7.4, keep_waters: bool = False,
                     log: Optional[Callable[[str], None]] = None, timeout: float = 900,
                     metal_warnings: Optional[List[Dict[str, str]]] = None) -> Path:
    """Return the path of the prepared receptor PDBQT inside `outdir`."""
    receptor = Path(receptor)
    outdir.mkdir(parents=True, exist_ok=True)
    stem = receptor.stem
    target = outdir / f"{stem}.pdbqt"
    if receptor.suffix.lower() == ".pdbqt":
        if receptor.resolve() != target.resolve():
            shutil.copy2(receptor, target)
        return target
    if receptor.suffix.lower() != ".pdb":
        raise PrepError(f"receptor must be a .pdb or .pdbqt file, got {receptor.name}")
    pdb = receptor
    if not has_hydrogens(receptor):
        if log:
            log(f"{receptor.name} has no hydrogens: protonating with PDB2PQR/PROPKA at pH {ph}")
        pdb = protonate_pdb(receptor, outdir, prefix, ph=ph, keep_waters=keep_waters, log=log, timeout=timeout,
                            metal_warnings=metal_warnings)
    elif keep_waters:
        staged = outdir / f"{stem}_watfix.pdb"
        shutil.copy2(receptor, staged)
        if normalize_waters_to_hoh(staged):
            pdb = staged
        else:
            staged.unlink(missing_ok=True)
    run_tool([find_tool(prefix, "mk_prepare_receptor"), "--read_pdb", pdb, "-o", outdir / stem, "-p"],
             cwd=outdir, timeout=timeout, log=log)
    if not target.is_file():
        raise PrepError(f"Meeko wrote no PDBQT for {receptor.name}")
    return target
