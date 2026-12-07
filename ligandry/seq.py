"""Tiny sequence helpers (no third-party dependencies)."""

from __future__ import annotations

from pathlib import Path
from typing import Dict, Optional

from .prep import receptor_analysis as ra

THREE_TO_ONE = {
    "ALA": "A", "ARG": "R", "ASN": "N", "ASP": "D", "CYS": "C", "GLN": "Q", "GLU": "E", "GLY": "G",
    "HIS": "H", "ILE": "I", "LEU": "L", "LYS": "K", "MET": "M", "PHE": "F", "PRO": "P", "SER": "S",
    "THR": "T", "TRP": "W", "TYR": "Y", "VAL": "V", "MSE": "M", "HID": "H", "HIE": "H", "HIP": "H",
    "CYX": "C",
}


def residue_letter(resname: str) -> Optional[str]:
    """The one-letter code of a residue name: a standard residue, a force-field variant of one, or a modified residue (selenomethionine,
    phosphoserine...) by the standard residue it is treated as; None for a name that is none of those (an ion, a cofactor, a water)."""
    resname = resname.strip()
    return (THREE_TO_ONE.get(resname) or ra.ONE_LETTER.get(resname) or ra.ONE_LETTER.get(ra.NONSTANDARD.get(resname, ""))) or None


def pdb_chain_sequences(pdb_text: str) -> Dict[str, str]:
    """Chain id -> one-letter sequence from the CA records of residues (first model only).

    A residue counts whether its atoms are written as ATOM or HETATM: the cleaned receptor keeps the record type of a converted
    residue, so selenomethionine mapped to methionine stays a HETATM. A HETATM record counts only when its residue name is one of
    a protein's (a calcium ion named CA is not a residue). An ATOM residue with an unknown name becomes 'X'. Uses observed
    residues, so missing loops are not represented. A chain without an id is called 'A' unless chain A exists, then '_'.
    """
    seqs: Dict[str, list] = {}
    seen = set()
    for line in pdb_text.splitlines():
        if line.startswith("ENDMDL"):
            break
        if line.startswith(("ATOM", "HETATM")) and line[12:16].strip() == "CA":
            letter = residue_letter(line[17:20])
            if letter is None:
                if line.startswith("HETATM"):
                    continue
                letter = "X"
            chain = line[21].strip()
            key = (chain, line[22:27])         # residue number + insertion code
            if key in seen:
                continue
            seen.add(key)
            seqs.setdefault(chain, []).append(letter)
    blank = "_" if "A" in seqs else "A"                                       # a chain without an id, named so it cannot merge with chain A
    return {(c or blank): "".join(r) for c, r in seqs.items()}               # (in the order the chains appear)


def sequence_from_pdb(path: Path, chain: Optional[str] = None) -> str:
    seqs = pdb_chain_sequences(Path(path).read_text(errors="ignore"))
    if not seqs:
        raise ValueError(f"No ATOM/CA records found in {path}")
    if chain:
        if chain not in seqs:
            raise ValueError(f"Chain '{chain}' not in {path} (chains: {', '.join(seqs)})")
        return seqs[chain]
    return seqs[next(iter(seqs))]
