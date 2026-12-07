"""The plan says where the entries of a molecule set went when the set left them out as repeats (`X-LIG-DUPLICATES`).

On 28 Nov 2026 a set of six PDBQT files reached the plan as two molecules and the Review said nothing about the other four. Merging
by structure is right for what Ligandry prepares itself, but a person who uploaded 10 entries and sees 6 has to be told which 4
were left out and why; a prepared PDBQT file is left out only for a file with the same content.
"""

from ligandry.api import libraries
from ligandry.libstore import DUPLICATES_RULE, LibStore
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, _library_repeats, _repeats_notice
from test_library_supplied_pdbqt import NEUTRAL, pdbqt_text, six_typings
from test_plan import FakePdbqt, client, draft_doc, home, plan_of  # noqa: F401  (home and client are fixtures)


def library(client, files: dict) -> str:
    r = client.post("/api/libraries", files=[("files", (name, text.encode())) for name, text in files.items()])
    assert r.status_code == 201, r.text
    return r.json()["id"]


def library_plan(client, tmp_path, library_id: str, engine: str = "fakepdbqt") -> dict:
    return plan_of(client, {"name": "t", "target": {"path": str(tmp_path / "rec.pdb")}, "molecules": {"library_id": library_id},
                            "engines": [{"id": engine}]})


def repeats_of(plan: dict) -> list:
    return [n for n in plan["notices"] + plan["blockers"] if n["code"] == "X-LIG-DUPLICATES"]


def test_a_repeated_file_is_named_in_the_plan_with_the_reason(client, tmp_path):
    text = pdbqt_text(NEUTRAL)
    lib_id = library(client, {"a.pdbqt": text, "b_copy.pdbqt": text, "c.pdbqt": pdbqt_text(NEUTRAL, ("N", "N"))})
    plan = library_plan(client, tmp_path, lib_id)
    (notice,) = repeats_of(plan)
    assert notice["severity"] == "heads_up" and notice["count"] == 1 and notice["ligands"] == ["b_copy"]
    assert notice["id"] == f"X-LIG-DUPLICATES:{lib_id}" and notice["subject"] == {"kind": "library", "id": lib_id}
    assert notice["title"] == "1 entry of this molecule set repeats another and is left out."
    assert notice["cause"] == "The set keeps the first of each group of repeats. Left out: b_copy repeats a: the same file content."
    assert "files that differ in atom types, charges or coordinates are separate molecules" in notice["effect"]
    assert [(f["kind"], f["to"]) for f in notice["fixes"]] == [("navigate", "molecules")]
    assert plan["molecules"]["selected"] == 2 and plan["blockers"] == []              # the plan holds the two files, and the notice blocks nothing


def test_six_typings_are_six_planned_molecules_and_nothing_is_left_out(client, tmp_path):
    """The case of 28 Nov: all six files are planned, so there is nothing to explain."""
    lib_id = library(client, six_typings())
    plan = library_plan(client, tmp_path, lib_id)
    assert repeats_of(plan) == [] and plan["molecules"]["selected"] == 6
    rows = client.get(f"/api/plan/{plan['plan_id']}/ligands").json()["rows"]
    assert sorted(r["name"] for r in rows) == ["I52_anion_both", "I52_anion_morphN", "I52_anion_orig", "I52_both", "I52_morphN", "I52_orig"]


def test_structure_repeats_name_their_file_and_the_list_is_cut_after_eight(client, tmp_path):
    lib_id = library(client, {"set.smi": "".join(f"{NEUTRAL} copy_{i}\n" for i in range(12))})            # 11 repeats of copy_0
    plan = library_plan(client, tmp_path, lib_id, engine="fakesmiles")
    (notice,) = repeats_of(plan)
    assert notice["title"] == "11 entries of this molecule set repeat another and are left out."
    assert notice["count"] == 11 and notice["ligands"] == [f"copy_{i}" for i in range(1, 12)]
    assert "copy_1 (set.smi) repeats copy_0: the same structure; copy_2 (set.smi) repeats copy_0" in notice["cause"]
    assert notice["cause"].count("repeats copy_0") == 8 and notice["cause"].endswith("; and 3 more.")
    assert plan["molecules"]["selected"] == 1


def test_no_notice_for_a_set_without_repeats_or_for_molecules_given_in_the_draft(client, tmp_path):
    lib_id = library(client, {"set.smi": f"{NEUTRAL} one\nCCO two\n"})
    assert repeats_of(library_plan(client, tmp_path, lib_id, engine="fakesmiles")) == []
    inline = plan_of(client, draft_doc(tmp_path, [{"name": "ethanol", "smiles": "CCO"}], engines=("fakesmiles",)))
    assert repeats_of(inline) == []


def test_the_notice_words_a_repeated_sequence_and_a_file_that_the_name_does_not_say():
    rows = [{"name": "pep_2", "source_file": "peptides.fa", "format": "fasta", "sequence": "ACDE", "duplicate_of": "pep_1"},
            {"name": "x__2", "source_file": "x.pdbqt", "format": "pdbqt", "sequence": None, "duplicate_of": "x"}]
    notice = _repeats_notice("0123456789ab", 2, rows)
    assert notice.title == "2 entries of this molecule set repeat another and are left out."
    assert ("Left out: pep_2 (peptides.fa) repeats pep_1: the same sequence; x__2 (x.pdbqt) repeats x: the same file content."
            in notice.cause)
    assert notice.ligands == ["pep_2", "x__2"] and notice.persistent and notice.group == "X-LIG-DUPLICATES"


def test_a_plan_that_cannot_reach_the_api_store_reads_the_set_from_its_own_data_folder(tmp_path):
    folder = tmp_path / "libraries" / "0123456789ab"
    folder.mkdir(parents=True)
    store = LibStore(folder / "set.sqlite")
    store.insert([{"name": "first", "smiles": "CCO", "format": "smi", "source_file": "a.smi"},
                  {"name": "second", "smiles": "CCO", "format": "smi", "source_file": "a.smi"}])
    store.mark_duplicates()
    store.close()
    draft = Draft.model_validate({"name": "x", "molecules": {"library_id": "0123456789ab"}})
    count, first, rule = _library_repeats(draft, PlanContext(prefix=tmp_path, data_dir=tmp_path))
    assert count == 1 and [(r["name"], r["duplicate_of"]) for r in first] == [("second", "first")] and rule == DUPLICATES_RULE
    assert _library_repeats(Draft.model_validate({"name": "x", "molecules": {"library_id": "ba9876543210"}}),
                            PlanContext(prefix=tmp_path, data_dir=tmp_path)) == (0, [], DUPLICATES_RULE)
    assert _library_repeats(Draft.model_validate({"name": "x"}), PlanContext(prefix=tmp_path, data_dir=tmp_path)) == (0, [], DUPLICATES_RULE)


def test_a_set_made_under_the_first_rule_does_not_claim_its_files_were_compared_by_content(client, tmp_path):
    """The marks of a set made before files were compared by content are the structure-only ones, and the set carries no rule: its Plan
    says what was done (a match by structure) and that the left-out files may differ, never `the same file content`."""
    lib_id = library(client, {"a.pdbqt": pdbqt_text(NEUTRAL, ("NA", "NA")), "b.pdbqt": pdbqt_text(NEUTRAL, ("N", "N"))})
    assert repeats_of(library_plan(client, tmp_path, lib_id)) == []                       # made now: two files, two molecules
    store = libraries._store(libraries._dir(lib_id))
    store.update_where("name = 'b'", (), duplicate_of="a", selected=0)                    # what the structure-only rule did to the two typings
    store.set_meta("duplicates_rule", 1)
    (notice,) = repeats_of(library_plan(client, tmp_path, lib_id))
    assert notice["cause"] == "The set keeps the first of each group of repeats. Left out: b was matched with a by the structure it was made from."
    assert notice["effect"].startswith("They are not docked. This set was made before prepared PDBQT files were compared by content")
    assert "Upload the files again as a new molecule set to dock all of them." in notice["effect"]
    smiles = _repeats_notice("0123456789ab", 1, [{"name": "dup", "source_file": "x.smi", "format": "smi", "sequence": None, "duplicate_of": "first"}], rule=1)
    assert "the same structure" in smiles.cause and smiles.effect.startswith("They are not docked. A SMILES, a sequence or a structure file repeats")
