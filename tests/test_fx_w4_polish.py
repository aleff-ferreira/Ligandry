"""Things found by reading the finished app in a browser (5 Dec 2026): a start-up warning shown as a tool's version, one molecule counted as "1 molecules",
one water as "1 waters"."""

from __future__ import annotations

from fx_b2_data import client, home, pdb_atom, upload_text  # noqa: F401  (client and home are fixtures)
from ligandry.messages import notice
from ligandry.runtime import banner_line, clean_version
from test_fx_b2_groups import fragment_with

WARNING = "/home/u/.ligandry/envs/ligand-protonation/lib/python3.12/site-packages/svgutils/compose.py:379: SyntaxWarning: invalid escape sequence '\\.'"


# ---- the version a card shows ----------------------------------------------------------------------------------------
def test_a_start_up_warning_recorded_as_a_version_is_not_shown_as_one():
    """An install made before `banner_line` skipped start-up warnings recorded the warning; the Engines page showed it on the Ligand protonation card."""
    assert clean_version(WARNING) is None
    assert clean_version(WARNING + "\n  re.compile('\\.')\n") is None


def test_the_banner_after_a_warning_is_the_version():
    out = WARNING + "\n  _RE = re.compile('\\.')\nligand-protonation 2.1.0\n"
    assert banner_line(out) == "ligand-protonation 2.1.0"
    assert clean_version(out) == "ligand-protonation 2.1.0"


def test_a_plain_version_is_kept_and_nothing_stays_nothing():
    assert clean_version("1.6.2") == "1.6.2"
    assert clean_version("  v1.3.3 ") == "v1.3.3"
    assert clean_version(None) is None and clean_version("") is None and clean_version("   \n ") is None


# ---- one is one ---------------------------------------------------------------------------------------------------------
def test_a_notice_that_counts_molecules_says_molecule_for_one():
    """"1 molecules have 10 or more free bonds" was on the Review page of a screen with one such molecule."""
    one = notice("ADG-RUNS-LOW", "heads_up", n=1, free_bonds=10, nrun=20, runs=50)
    many = notice("ADG-RUNS-LOW", "heads_up", n=3, free_bonds=10, nrun=20, runs=50)
    assert one["cause"].startswith("1 molecule has 10 or more free bonds") and "its score" in one["cause"]
    assert many["cause"].startswith("3 molecules have 10 or more free bonds") and "their scores" in many["cause"]
    assert one["title"] == many["title"] == "Fewer than 50 runs with molecules of 10+ free bonds"
    size_one = notice("B2-LIG-SIZE", "blocker", n=1, trained=56, limit=128)
    size_many = notice("B2-LIG-SIZE", "blocker", n=2, trained=56, limit=128)
    assert size_one["cause"].startswith("1 molecule is over 56 heavy atoms") and size_many["cause"].startswith("2 molecules are over 56 heavy atoms")


def test_a_notice_field_that_is_not_plural_is_still_rendered_as_it_was():
    plain = notice("E_NOT_INSTALLED", "failure", engine="GNINA", component="gnina")
    assert plain["title"] and plain["cause"]


def test_one_water_is_one_water(client):
    doc = upload_text(client, fragment_with([pdb_atom(900, "O", "HOH", "W", 1, 67.0, 84.0, 108.0, "O", record="HETATM")]), "one-water.pdb").json()
    removed = client.patch(f"/api/receptors/{doc['id']}", json={"waters": "remove"}).json()
    assert next(n for n in removed["notices"] if n["code"] == "T-WATER")["title"].startswith("1 water is removed")
    kept = client.patch(f"/api/receptors/{doc['id']}", json={"waters": "keep"}).json()
    assert next(n for n in kept["notices"] if n["code"] == "T-WATER")["title"].startswith("1 water is kept as part of the protein")
