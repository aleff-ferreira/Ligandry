"""Cluster B3, the pure-Python med-chem profile (F281): hydrogens, molecular weight, TPSA and donors of N-substituted azoles and
thiophenes against RDKit, and the logP that says it is an estimate.

The golden values were computed with RDKit 2026.09 (Descriptors.MolWt, rdMolDescriptors.CalcTPSA, Lipinski.NumHDonors, the sum of
GetTotalNumHs) and the hand derivations are written beside the first of each kind. `test_agrees_with_rdkit_on_the_panel` redoes the
comparison with the real environment when ~/.ligandry has one."""

import json

import pytest

from ligandry.chem import medchem_profile, parse_smiles_graph
from ligandry.messages import load as catalogue

# smiles, total H, MW, TPSA, donors
GOLDEN = [
    # caffeine C8H10N4O2: 8 x 12.011 + 10 x 1.008 + 4 x 14.007 + 2 x 15.999 = 194.194; TPSA = three n with three bonds (3 x 4.93)
    # + the pyridine-type n (12.89) + two C=O (2 x 17.07) = 61.82. The old code gave the three-bonded n an H each: 13 H, 197.22, 94.40, 3 donors.
    ("Cn1cnc2c1c(=O)n(C)c(=O)n2C", 10, 194.19, 61.82, 0),
    ("Cn1c(=O)c2[nH]cnc2n(C)c1=O", 8, 180.17, 72.68, 1),                       # theophylline
    # 1-methylimidazole C4H6N2: 48.044 + 6.048 + 28.014 = 82.106; TPSA 4.93 + 12.89 = 17.82
    ("Cn1ccnc1", 6, 82.11, 17.82, 0),
    ("c1ccc(cc1)-n1cccc1", 9, 143.19, 4.93, 0),                                # N-phenylpyrrole C10H9N: 120.11 + 9.072 + 14.007
    ("c1cc[nH]c1", 5, 67.09, 15.79, 1),                                        # pyrrole: its own [nH] keeps the H and the donor
    ("Cn1cccc1", 7, 81.12, 4.93, 0),                                           # N-methylpyrrole
    # thiophene C4H4S: 48.044 + 4.032 + 32.06 = 84.136; no N or O, no TPSA. The old code gave the sulfur an H (5 H, 85.14).
    ("c1ccsc1", 4, 84.14, 0.0, 0),
    ("c1cscn1", 3, 85.13, 12.89, 0),                                           # thiazole
    ("c1ccc2scnc2c1", 5, 135.19, 12.89, 0),                                    # benzothiazole
    # nitrobenzene C6H5NO2: 72.066 + 5.04 + 14.007 + 31.998 = 123.111; TPSA: N+ with =O 3.01 + O 17.07 + O- 23.06 = 43.14
    ("[O-][N+](=O)c1ccccc1", 5, 123.11, 43.14, 0),
    ("O=C(Cn1ccnc1[N+](=O)[O-])NCc1ccccc1", 12, 260.25, 90.06, 1),              # benznidazole
    ("Cc1ncc([N+](=O)[O-])n1CCO", 9, 171.16, 81.19, 1),                        # metronidazole
    ("OC(Cn1cncn1)(Cn1cncn1)c1ccc(F)cc1F", 12, 306.28, 81.65, 1),               # fluconazole: two N-substituted triazoles
    ("Cc1ccc(NC(=O)c2ccc(CN3CCN(C)CC3)cc2)cc1Nc1nccc(-c2cccnc2)n1", 31, 493.62, 86.28, 2),      # imatinib
    ("Oc1cc(O)c2c(c1)oc(-c1ccc(O)c(O)c1)c(O)c2=O", 10, 302.24, 131.36, 5),     # quercetin
    ("CCCc1nn(C)c2c1nc([nH]c2=O)-c1cc(ccc1OCC)S(=O)(=O)N1CCN(C)CC1", 30, 474.59, 113.42, 1),  # sildenafil
    ("C[n+]1ccccc1", 8, 94.14, 3.88, 0),                                       # N-methylpyridinium: already right
    # charged N, by RDKit: a tertiary ammonium 4.44, a secondary 16.61, a primary 27.64; an aziridine NH 21.94
    ("C[NH+](C)C", 10, 60.12, 4.44, 1),
    ("C[NH2+]C", 8, 46.09, 16.61, 1),
    ("C[NH3+]", 6, 32.07, 27.64, 1),
    ("C1CN1", 5, 43.07, 21.94, 1),
]


@pytest.mark.parametrize("smiles,hydrogens,mw,tpsa,donors", GOLDEN, ids=[g[0][:28] for g in GOLDEN])
def test_hydrogens_weight_tpsa_and_donors_match_rdkit(smiles, hydrogens, mw, tpsa, donors):
    graph = parse_smiles_graph(smiles)
    profile = medchem_profile(smiles)
    assert sum(graph.total_h) == hydrogens
    assert graph.mw == pytest.approx(mw, abs=0.011)
    assert profile["mw"] == graph.mw and profile["tpsa"] == pytest.approx(tpsa, abs=0.011) and profile["hbd"] == donors


def test_a_ring_n_that_gave_its_lone_pair_to_the_ring_is_not_an_acceptor():
    # caffeine: two C=O oxygens and the pyridine-type n; the three N-methylated ring n are not acceptors by RDKit's count (3),
    # and the profile counts them as it counted before the hydrogen rule changed: it must not rise to every N and O (6)
    assert medchem_profile("Cn1cnc2c1c(=O)n(C)c(=O)n2C")["hba"] == 3
    assert medchem_profile("Cn1ccnc1")["hba"] == 1 and medchem_profile("c1cc[nH]c1")["hba"] == 0


def test_the_lipinski_count_and_qed_use_the_right_hydrogens():
    caffeine = medchem_profile("Cn1cnc2c1c(=O)n(C)c(=O)n2C")
    assert caffeine["hbd"] == 0 and caffeine["lipinski_passes"] == 4 and 0.3 < caffeine["qed_estimate"] < 0.9


# ---- the logP is an estimate and says so --------------------------------------------------------------------------------------
def test_the_logp_label_says_estimate_not_crippen():
    cat = catalogue()
    label = cat.get("results.molecule.prop_logp")
    assert "estimate" in label.lower() and "crippen" not in label.lower()
    assert "estimat" in cat.get("results.molecule.medchem_subtitle").lower()


# ---- the same comparison with the real RDKit -----------------------------------------------------------------------------------
CHECK = """
import json, sys
from rdkit import Chem
from rdkit.Chem import Descriptors, Lipinski, rdMolDescriptors
out = {}
for smi in json.loads(sys.argv[1]):
    m = Chem.MolFromSmiles(smi)
    out[smi] = [sum(a.GetTotalNumHs() for a in m.GetAtoms()), round(Descriptors.MolWt(m), 2), round(rdMolDescriptors.CalcTPSA(m), 2),
                Lipinski.NumHDonors(m)]
print(json.dumps(out))
"""


def test_agrees_with_rdkit_on_the_panel():
    from fx_b3_support import run_rdkit

    smiles = [g[0] for g in GOLDEN]
    ref = json.loads(run_rdkit(CHECK, json.dumps(smiles)))
    for smi in smiles:
        graph, profile = parse_smiles_graph(smi), medchem_profile(smi)
        got = [sum(graph.total_h), graph.mw, profile["tpsa"], profile["hbd"]]
        assert got[0] == ref[smi][0] and got[3] == ref[smi][3], (smi, got, ref[smi])
        assert got[1] == pytest.approx(ref[smi][1], abs=0.011) and got[2] == pytest.approx(ref[smi][2], abs=0.011), (smi, got, ref[smi])
