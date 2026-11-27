"""The copyable Methods paragraph (UX_SPEC 4.6): what a reader needs to rebuild the run is printed exactly."""

from ligandry.plan.sentence import fmt_box, fmt_box_exact, methods

FACTS = {
    "n": 2,
    "tools": {"meeko": "0.8.0", "rdkit": "2026.09.1"},
    "conformer": "ETKDGv3 seed 42 + MMFF94 for every molecule",
    "flex_text": "Meeko defaults",
    "receptor": "3SHI_M_dry.pdbqt",
    "protein": "The protein is held rigid.",
    "box": ((24.0, 24.0, 24.0), (9.165, -10.655, 38.398)),
    "spacing": 0.375,
    "engine_methods": [("AutoDock-GPU", "Max accuracy: nrun 100, seed 173, stopstd 0.05")],
    "seed": 173,
}


def test_the_methods_box_keeps_the_centre_a_reader_needs_to_rebuild_the_maps():
    text = methods(FACTS)
    assert "The search box was 24 × 24 × 24 Å at 9.165, -10.655, 38.398 (0.375 Å grid spacing)." in text
    # The one-line sentence stays short; it is not what a reader rebuilds a grid from.
    assert fmt_box(*FACTS["box"]) == "24.0 × 24.0 × 24.0 Å at 9.16, -10.65, 38.40"


def test_a_round_box_prints_without_trailing_zeros_and_a_fractional_edge_keeps_its_digits():
    assert fmt_box_exact((30.0, 26.25, 26.25), (58.99, 58.47, 49.19)) == "30 × 26.25 × 26.25 Å at 58.99, 58.47, 49.19"
    assert fmt_box_exact((20.0, 20.0, 20.0), (0.0, -0.0, 1.5)) == "20 × 20 × 20 Å at 0, 0, 1.5"
    assert fmt_box_exact((24.0, 24.0, 24.0), (9.1654, -10.6551, 38.3979)) == "24 × 24 × 24 Å at 9.165, -10.655, 38.398"


def test_the_rest_of_the_paragraph_is_unchanged():
    text = methods(FACTS)
    assert text.startswith("Molecules were prepared with Meeko 0.8.0 and RDKit 2026.09.1 (ETKDGv3 seed 42 + MMFF94 for every molecule;")
    assert "Docking used AutoDock-GPU (Max accuracy: nrun 100, seed 173, stopstd 0.05)." in text
    assert text.endswith("Random seed 173.")


def test_methods_includes_chains_waters_ph_and_histidine_overrides():
    text = methods({
        **FACTS,
        "chains": "chains M",
        "prep_ph": 7.4,
        "kept": ["ZN", "waters"],
        "removed": ["GOL"],
        "histidine_overrides": {"M:222": "HID"},
    })
    assert "3SHI_M_dry.pdbqt (chains M)" in text
    assert "Hydrogens were added at pH 7.4 with PDB2PQR and PROPKA." in text
    assert "Kept as part of the receptor: ZN and waters." in text
    assert "Removed before docking: GOL." in text
    assert "Histidine protonation overrides: M:222=HID." in text
