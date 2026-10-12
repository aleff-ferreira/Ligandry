"""Tiny sequence helpers (no third-party dependencies)."""

from __future__ import annotations

from pathlib import Path
from typing import Dict, Optional

THREE_TO_ONE = {
    "ALA": "A", "ARG": "R", "ASN": "N", "ASP": "D", "CYS": "C", "GLN": "Q", "GLU": "E", "GLY": "G",
    "HIS": "H", "ILE": "I", "LEU": "L", "LYS": "K", "MET": "M", "PHE": "F", "PRO": "P", "SER": "S",
    "THR": "T", "TRP": "W", "TYR": "Y", "VAL": "V", "MSE": "M", "HID": "H", "HIE": "H", "HIP": "H",
    "CYX": "C",
}


def pdb_chain_sequences(pdb_text: str) -> Dict[str, str]:
    """Chain id -> one-letter sequence from ATOM CA records (first model only).

    Unknown residues become 'X'. Uses observed residues, so missing loops are not represented.
    """
    seqs: Dict[str, list] = {}
    seen = set()
    for line in pdb_text.splitlines():
        if line.startswith("ENDMDL"):
            break
        if line.startswith("ATOM") and line[12:16].strip() == "CA":
            chain = line[21].strip() or "A"
            key = (chain, line[22:27])         # residue number + insertion code
            if key in seen:
                continue
            seen.add(key)
            seqs.setdefault(chain, []).append(THREE_TO_ONE.get(line[17:20].strip(), "X"))
    return {c: "".join(r) for c, r in seqs.items()}


def sequence_from_pdb(path: Path, chain: Optional[str] = None) -> str:
    seqs = pdb_chain_sequences(Path(path).read_text(errors="ignore"))
    if not seqs:
        raise ValueError(f"No ATOM/CA records found in {path}")
    if chain:
        if chain not in seqs:
            raise ValueError(f"Chain '{chain}' not in {path} (chains: {', '.join(seqs)})")
        return seqs[chain]
    return seqs[next(iter(seqs))]
