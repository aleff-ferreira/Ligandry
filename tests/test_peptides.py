import pytest

from ligandry.library import ingest
from ligandry.peptides import estimate_charge, estimate_mw, generate_kmers

PROTEIN = "MNVFFMFSKPGGKLADDDRNPLEEECFREETDYEEEFLEIAAKNGLSSTTSNPKRVVI"        # Reference demo sequence (58 residues)


def brute_force(seq, lo, hi, step=1):
    seen, out = set(), []
    for k in range(lo, hi + 1):
        for i in range(0, len(seq) - k + 1, step):
            frag = seq[i:i + k]
            if frag not in seen:
                seen.add(frag)
                out.append((i + 1, frag, i + k))
    return out


def test_matches_an_independent_enumeration():
    res = generate_kmers(f">4E0V_demo toxin\n{PROTEIN}\n", min_len=3, max_len=6)
    assert [(f.start, f.sequence, f.end) for f in res.fragments] == brute_force(PROTEIN, 3, 6)
    assert res.total_generated == sum(len(PROTEIN) - k + 1 for k in range(3, 7)) == 218
    assert res.unique_count + res.duplicates_removed == res.total_generated
    assert sum(res.length_distribution.values()) == res.unique_count and res.num_source_proteins == 1
    assert res.fragments[0].name == "4E0V_demo_1_MNV_3" and res.fragments[0].source == "4E0V_demo"


def test_repeats_are_kept_once_at_their_first_occurrence():
    res = generate_kmers([("p", "AAAAA")], min_len=3, max_len=3)
    assert [f.sequence for f in res.fragments] == ["AAA"] and res.duplicates_removed == 2 and res.fragments[0].start == 1
    kept = generate_kmers([("p", "AAAAA")], min_len=3, max_len=3, remove_duplicates=False)
    assert kept.unique_count == 3 and kept.duplicates_removed == 0


def test_duplicates_are_removed_across_proteins():
    res = generate_kmers([("a", "ACDEF"), ("b", "XXCDEF".replace("X", "G"))], min_len=4, max_len=4)
    assert [f.sequence for f in res.fragments] == ["ACDE", "CDEF", "GGCD", "GCDE"] and res.duplicates_removed == 1


def test_step_and_short_proteins():
    assert [f.start for f in generate_kmers([("p", "ACDEFGHIK")], 3, 3, step=3).fragments] == [1, 4, 7]
    res = generate_kmers([("p", "AC"), ("q", "ACDE")], min_len=3, max_len=9)
    assert [f.sequence for f in res.fragments] == ["ACD", "CDE", "ACDE"]          # AC is too short for any window


def test_invalid_ranges_are_rejected():
    for args in ((0, 5, 1), (5, 3, 1), (3, 5, 0)):
        with pytest.raises(ValueError):
            generate_kmers("ACDEFG", *args)


def test_mass_and_charge_estimates():
    assert estimate_mw("GG") == pytest.approx(2 * 57.05 + 18.02)
    assert estimate_mw("kkfw") == estimate_mw("KKFW") == pytest.approx(128.18 * 2 + 147.18 + 186.21 + 18.02)
    assert estimate_mw("XX") == pytest.approx(2 * 110.0 + 18.02)                    # unknown residues at the mean mass
    assert estimate_charge("KKFW") == 2 and estimate_charge("DDEE") == -4 and estimate_charge("GGGG") == 0


def test_export_formats_and_hand_over_to_the_library_reader(tmp_path):
    res = generate_kmers(">toxin\nKKFWG\n", min_len=4, max_len=4)
    assert res.fragments[0].fasta_header() == ">toxin_1_KKFW_4;source=toxin;pos=1-4;len=4;mw=" + str(res.fragments[0].mw)
    assert [l.sequence for l in res.ligands()] == ["KKFW", "KFWG"]
    fasta = tmp_path / "kmers.fasta"
    fasta.write_text(res.to_fasta())
    lib = ingest([fasta], tmp_path / "s")                                           # the file this writes is a valid library
    assert [(l.name, l.sequence) for l in lib.ligands] == [("toxin_1_KKFW_4", "KKFW"), ("toxin_2_KFWG_5", "KFWG")]
