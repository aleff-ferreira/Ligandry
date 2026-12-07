"""The NA-TZ reading in the rows, the run summary, the pose list and the report (ligandry/results.py, poses.py, report.py), read the way a page reads it.

The screens and the stand-in engine are those of tests/test_natz_run.py: the real SC-74020 control of the MMP-1 / MMP-2 study docked into the real 1HOV
AD4Zn grid, as prepared (a nitrogen on the TZ in 94 of 100 poses) and with the morpholine nitrogen retyped (2 of 100).
"""

from natz_data import MORPHOLINE_N, TZ
from ligandry import natz, poses, report, results as shaped
from test_natz_run import only_result, run_screen, simulated_adg  # noqa: F401  (simulated_adg is an autouse fixture)


# ---- the row, the summary, the pose list and the report ---------------------------------------------------
def table_of(store, rid):
    return shaped.ResultsTable(store.get_run(rid), store.results(rid), store.notices(rid))


def test_the_row_the_summary_and_the_report_carry_the_flag_and_the_counts(tmp_path):
    store, rid, _, _ = run_screen(tmp_path)
    table = table_of(store, rid)
    [row] = table.rows
    assert "ADG-NA-TZ-CAPTURE" in row["flags"] and row["engines"]["autodock-gpu"]["na_tz"]["pool_near"] == 94
    summary = shaped.summary(table)["na_tz"]
    assert (summary["measured"], summary["with_na"], summary["top_captured"], summary["captured"]) == (1, 1, 1, ["sc74020"])
    assert (summary["pool_poses"], summary["pool_near"], summary["retyped_molecules"]) == (100, 94, 0) and (summary["capture_A"], summary["near_A"]) == (1.0, 2.6)
    assert summary["text"].startswith("1 of 1 top-ranked pose has an NA-typed atom within 1 Å of a TZ pseudo-atom; 94 of 100 poses of the pool have one within 2.6 Å.")
    page = report.render(store.get_run(rid), {"status": "done", "sentence_plain": "s", "summary": "Finished. No problems."}, table)
    assert 'data-na-tz-capture="true"' in page and "AutoDock4Zn NA-TZ artefact (1 top pose(s))" in page and "94 of 100 poses of the pool" in page
    assert "Molecules: sc74020." in page and "0 execution or flexibility failures, but scientific cautions apply" in page and "held by a nitrogen typed NA" in page
    assert "No problems." not in page


def test_a_retyped_run_reports_no_capture_and_says_what_it_measured(tmp_path):
    store, rid, _, _ = run_screen(tmp_path, retype={"sc74020": [MORPHOLINE_N]})
    table = table_of(store, rid)
    assert "ADG-NA-TZ-CAPTURE" not in table.rows[0]["flags"]
    summary = shaped.summary(table)["na_tz"]
    assert (summary["top_captured"], summary["pool_near"], summary["retyped_molecules"]) == (0, 2, 1)
    page = report.render(store.get_run(rid), {"status": "done", "sentence_plain": "s", "summary": "Finished. No problems."}, table)
    assert 'data-na-tz-capture' not in page and 'data-na-tz="measured"' in page and "No top-ranked pose of 1 measured has an NA-typed atom within 1 Å" in page
    assert "No problems." in page                                                                          # nothing to caution about


def test_a_screen_without_tz_has_no_na_tz_in_its_summary(tmp_path):
    store, rid, _, _ = run_screen(tmp_path, tz=False)
    table = table_of(store, rid)
    assert "na_tz" not in shaped.summary(table) and table.rows[0]["engines"]["autodock-gpu"]["na_tz"] is None and "ADG-NA-TZ-CAPTURE" not in table.rows[0]["flags"]


def test_a_small_run_made_before_the_check_is_measured_from_its_dlgs(tmp_path):
    store, rid, _, _ = run_screen(tmp_path)
    old_rows = [{**r, "meta": {k: v for k, v in r["meta"].items() if k != "na_tz"}} for r in store.results(rid)]
    old_run = {**store.get_run(rid), "meta": {k: v for k, v in store.get_run(rid)["meta"].items() if k != "zinc_model"}}
    assert natz.run_zinc_model(old_run).positions == (TZ,)                                                  # found again from the run's own maps
    table = shaped.ResultsTable(old_run, old_rows, [])
    assert table.rows[0]["engines"]["autodock-gpu"]["na_tz"]["pool_near"] == 94 and "ADG-NA-TZ-CAPTURE" in table.rows[0]["flags"]
    bigger = shaped.NA_TZ_BACKFILL_MAX
    try:
        shaped.NA_TZ_BACKFILL_MAX = 0                                                                      # a screen too large to read on the fly says nothing
        assert shaped.ResultsTable(old_run, old_rows, []).rows[0]["engines"]["autodock-gpu"]["na_tz"] is None
    finally:
        shaped.NA_TZ_BACKFILL_MAX = bigger
    assert natz.run_zinc_model({"meta": {"zinc_model": {"has_tz": False, "positions": []}}, "config": old_run["config"]}) is None      # the run looked: none


def test_every_pose_of_the_molecule_carries_its_reading(tmp_path):
    store, rid, _, _ = run_screen(tmp_path)
    run, row = store.get_run(rid), only_result(store, rid)
    doc = poses.pose_list_doc(rid, [row], zinc_model=natz.run_zinc_model(run))["engines"]["autodock-gpu"]
    assert doc["na_tz"]["pool"] == 100 and doc["na_tz"]["pool_near"] == 94 and doc["na_tz"]["top"]["min_distance_A"] == 0.34
    top = next(p for p in doc["poses"] if p["is_best"])
    assert top["index"] == 81 and top["na_tz"] == {"min_distance_A": 0.34, "atom": MORPHOLINE_N, "n_na": 2, "captured": True, "near": True}
    assert sum(1 for p in doc["poses"] if p.get("na_tz", {}).get("captured")) == 94 and sum(1 for p in doc["poses"] if p.get("na_tz", {}).get("near")) == 94
    plain = poses.pose_list_doc(rid, [row])["engines"]["autodock-gpu"]                                     # no zinc model given: no reading, nothing else changes
    assert "na_tz" not in plain and all("na_tz" not in p for p in plain["poses"])
