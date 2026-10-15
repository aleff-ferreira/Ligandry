"""Sliding-window peptide libraries: the thesis' overlapping 3-to-9-mer fragments of source proteins and toxins.

Ported from VS_UI's `kmer_generator`. Fragments are ordered by length, then by position; a sequence that occurs more
than once (within a protein or across proteins) is kept once, at its first occurrence.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Sequence, Tuple, Union

from .engines.base import Ligand
from .library import _short_name, parse_fasta

# Average residue masses (Da). Anything else is counted at the mean residue mass, as VS_UI did.
AA_WEIGHTS = {
    "A": 71.08, "R": 156.20, "N": 114.11, "D": 115.09, "C": 103.14, "E": 129.12, "Q": 128.13, "G": 57.05,
    "H": 137.14, "I": 113.17, "L": 113.17, "K": 128.18, "M": 131.20, "F": 147.18, "P": 97.12, "S": 87.08,
    "T": 101.11, "W": 186.21, "Y": 163.18, "V": 99.13,
}
WATER = 18.02
UNKNOWN_RESIDUE = 110.0


def estimate_mw(sequence: str) -> float:
    """Average molecular weight (Da) of a linear peptide, including the terminal water."""
    return round(sum(AA_WEIGHTS.get(aa, UNKNOWN_RESIDUE) for aa in sequence.upper().strip()) + WATER, 2)


def estimate_charge(sequence: str) -> int:
    """Approximate net charge at pH 7: K and R count +1, H +0.1, D and E -1, plus the two termini."""
    seq = sequence.upper()
    positive = seq.count("K") + seq.count("R") + 0.1 * seq.count("H") + 1.0
    negative = seq.count("D") + seq.count("E") + 1.0
    return round(positive - negative)


@dataclass
class Fragment:
    name: str                # <source>_<start>_<sequence>_<end>
    sequence: str
    source: str
    start: int               # 1-based, inclusive
    end: int

    @property
    def length(self) -> int:
        return len(self.sequence)

    @property
    def mw(self) -> float:
        return estimate_mw(self.sequence)

    @property
    def charge_ph7(self) -> int:
        return estimate_charge(self.sequence)

    def to_ligand(self) -> Ligand:
        return Ligand(self.name, sequence=self.sequence)

    def fasta_header(self) -> str:
        return f">{self.name};source={self.source};pos={self.start}-{self.end};len={self.length};mw={self.mw}"


@dataclass
class KmerResult:
    fragments: List[Fragment] = field(default_factory=list)
    total_generated: int = 0                              # windows before deduplication
    duplicates_removed: int = 0
    length_distribution: Dict[int, int] = field(default_factory=dict)
    num_source_proteins: int = 0

    @property
    def unique_count(self) -> int:
        return len(self.fragments)

    def ligands(self) -> List[Ligand]:
        return [f.to_ligand() for f in self.fragments]

    def to_fasta(self) -> str:
        return "\n".join(f"{f.fasta_header()}\n{f.sequence}" for f in self.fragments)


def generate_kmers(proteins: Union[str, Iterable[Tuple[str, str]]], min_len: int = 3, max_len: int = 9,
                   step: int = 1, remove_duplicates: bool = True) -> KmerResult:
    """Fragments of every protein, as FASTA text or (header, sequence) pairs."""
    if min_len < 1 or max_len < min_len or step < 1:
        raise ValueError("need 1 <= min_len <= max_len and step >= 1")
    entries: Sequence[Tuple[str, str]] = parse_fasta(proteins) if isinstance(proteins, str) else list(proteins)
    result = KmerResult(length_distribution={k: 0 for k in range(min_len, max_len + 1)}, num_source_proteins=len(entries))
    seen = set()
    for header, seq in entries:
        source = _short_name(header, "pep")
        for k in range(min_len, min(max_len, len(seq)) + 1):
            for i in range(0, len(seq) - k + 1, step):
                result.total_generated += 1
                fragment = seq[i:i + k]
                if remove_duplicates and fragment in seen:
                    result.duplicates_removed += 1
                    continue
                seen.add(fragment)
                result.length_distribution[k] += 1
                result.fragments.append(Fragment(f"{source}_{i + 1}_{fragment}_{i + k}", fragment, source, i + 1, i + k))
    return result
