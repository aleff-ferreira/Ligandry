"""The Plan and the ledger (cluster B4 of the December 2026 review). Fixtures and fake engines are those of tests/test_plan.py."""

import pytest

from ligandry.messages import load as catalogue
from ligandry.plan import copy as plan_copy, presets as plan_presets
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, compute_plan
from test_plan import FakePdbqt, FakeSmiles, TEST_LIMIT, client, draft_doc, home, plan_of, supplied  # noqa: F401  (home and client are fixtures)


def sampled(tmp_path, **extra):
    return draft_doc(tmp_path, supplied(tmp_path, {f"m{i:02d}": 1 for i in range(12)}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}},
                     audit={"mode": "sample", "sample_size": 10, "seed": 7}, **extra)


# ---- F059: the second choice of the remainder radio is the one the screen follows -------------------------------------------------
def test_the_second_choice_of_the_remainder_is_what_the_plan_the_sentence_and_the_gate_use(client, tmp_path):
    draft = client.post("/api/drafts", json=sampled(tmp_path)).json()
    for option in ("skip_and_list", "fail_visibly"):
        r = client.patch(f"/api/drafts/{draft['id']}", json={"over_limit_remainder": option}, headers={"If-Match": draft["etag"]})
        assert r.status_code == 200, r.text
        draft = r.json()
    plan = client.post("/api/plan", json={"draft_id": draft["id"], "wait": True}).json()
    remainder = next(d for d in plan["decisions"] if d["kind"] == "over_limit_remainder")
    assert plan["audit"]["remaining_policy"] == "fail_visibly" and remainder["answered_by"]["option"] == "fail_visibly"
    assert "failed visibly" in plan["sentence_plain"] and "skipped and listed" not in plan["sentence_plain"] and plan["can_start"]
    r = client.patch(f"/api/drafts/{draft['id']}", json={"over_limit_remainder": None}, headers={"If-Match": draft["etag"]})
    plan = client.post("/api/plan", json={"draft_id": draft["id"], "wait": True}).json()
    assert plan["audit"]["remaining_policy"] is None and not plan["can_start"]                      # cleared: the person has to choose again


# ---- F167: a descending sort must not put the molecules without a count before the highest counts -------------------------------------
NUMERIC_SORTS = {"free": lambda r: r["free"], "atoms": lambda r: r["atoms"], "rdkit_strict": lambda r: r["rdkit_strict"],
                 "prep_seconds": lambda r: r["prep"]["seconds"]}


def test_a_descending_ledger_sort_lists_the_known_counts_first_and_the_unknown_last(client, tmp_path):
    counts = {f"m{i:02d}": i + 1 for i in range(12)}                                              # 1 to 12 free bonds
    doc = draft_doc(tmp_path, supplied(tmp_path, counts), decisions={"supplied_pdbqt": {"option": "dock_as_is"}}, audit={"mode": "sample", "sample_size": 10, "seed": 7})
    plan = plan_of(client, doc)
    url = f"/api/plan/{plan['plan_id']}/ligands"
    everything = client.get(url, params={"limit": 1000}).json()["rows"]
    unknown = [r["name"] for r in everything if r["free"] is None]
    assert len(unknown) == 2 and len(everything) == 12                                            # a sampled audit: two molecules have no count yet
    for key, value in NUMERIC_SORTS.items():
        for sign in ("", "-"):
            rows = client.get(url, params={"limit": 1000, "sort": sign + key}).json()["rows"]
            assert sorted(r["name"] for r in rows) == sorted(r["name"] for r in everything), (sign, key)
            known = [r for r in rows if value(r) is not None]
            missing = [r for r in rows if value(r) is None]
            assert rows == known + missing, (sign + key, "the molecules without a value are listed last in both directions")
            assert [value(r) for r in known] == sorted((value(r) for r in known), reverse=bool(sign)), (sign + key, "the known values are in order")
    top = client.get(url, params={"limit": 3, "sort": "-free"}).json()
    assert [r["free"] for r in top["rows"]] == [max(r["free"] for r in everything if r["free"] is not None)] + [r["free"] for r in top["rows"][1:]]
    assert all(r["free"] is not None for r in top["rows"])                                       # the highest counts, not the unknown ones
    low = client.get(url, params={"limit": 3, "sort": "free"}).json()
    assert [r["free"] for r in low["rows"]] == sorted(r["free"] for r in low["rows"]) and all(r["free"] is not None for r in low["rows"])


def test_a_descending_sort_pages_through_every_molecule_once(client, tmp_path):
    counts = {f"m{i:02d}": i + 1 for i in range(12)}
    doc = draft_doc(tmp_path, supplied(tmp_path, counts), decisions={"supplied_pdbqt": {"option": "dock_as_is"}}, audit={"mode": "sample", "sample_size": 10, "seed": 7})
    plan = plan_of(client, doc)
    url = f"/api/plan/{plan['plan_id']}/ligands"
    whole = [r["name"] for r in client.get(url, params={"limit": 1000, "sort": "-free"}).json()["rows"]]
    paged, cursor = [], None
    while True:
        page = client.get(url, params={"limit": 5, "sort": "-free", **({"cursor": cursor} if cursor else {})}).json()
        paged += [r["name"] for r in page["rows"]]
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert paged == whole and len(set(paged)) == 12
    by_name = [r["name"] for r in client.get(url, params={"limit": 1000, "sort": "-name"}).json()["rows"]]
    assert by_name == sorted(by_name, key=str.lower, reverse=True)                                  # the name sort is a plain sort in both directions


# ---- F062: the time of AutoDock-GPU is not one rate for every molecule ------------------------------------------------------------
class FakeAdg(FakePdbqt):
    """An installed engine with AutoDock-GPU's id, the one the preset tables and the rates are keyed on; it reads PDBQT like the real one."""
    id, name, component = "autodock-gpu", "AutoDock-GPU", "autodock-gpu"


def adg_plan(home, tmp_path, counts, preset="balanced", replicates=1):
    doc = draft_doc(tmp_path, supplied(tmp_path, counts), ("autodock-gpu",), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    doc["engines"][0].update(preset=preset, replicates=replicates)
    return compute_plan(Draft(**doc), PlanContext(prefix=home, data_dir=home, wait=True, engines={"autodock-gpu": FakeAdg()}))[0]


def test_drug_like_molecules_keep_the_measured_rate_and_its_evidence(home, tmp_path):
    plan = adg_plan(home, tmp_path, {"a": 5, "b": 8})
    estimate = plan.engines[0].estimate
    assert (estimate.per_ligand_s.low, estimate.per_ligand_s.high, estimate.evidence) == (1.0, 2.0, "estimate")
    assert (estimate.seconds.low, estimate.seconds.high) == (2.0, 4.0)
    assert plan.estimates.evidence == "estimate" and "(estimate, measured on similar)" in plan.sentence_plain
    assert plan.can_start and "not verified" not in plan.start_label and "about" in plan.start_label
    assert estimate.basis.startswith("measured on 31 drug-like molecules")
    three = adg_plan(home, tmp_path / "r", {"a": 5, "b": 8}, replicates=3)
    assert (three.engines[0].estimate.seconds.low, three.engines[0].estimate.seconds.high) == (6.0, 12.0)


def test_a_peptide_plan_is_timed_by_the_molecule_and_says_it_is_not_verified(home, tmp_path):
    """One rate per molecule said '1 to 2 s' and 'estimate, measured on similar' for a 30-bond peptide next to the notice that says 20 to 100 s."""
    plan = adg_plan(home, tmp_path, {"pep": 30})
    estimate = plan.engines[0].estimate
    low, high = plan_presets.ADG_SLOW_SECONDS[3]
    assert (estimate.per_ligand_s.low, estimate.per_ligand_s.high) == (low, high) and low >= 20 and high >= 100
    assert (estimate.seconds.low, estimate.seconds.high) == (low, high) and estimate.evidence == "unverified"
    assert plan.estimates.evidence == "unverified" and plan.estimates.seconds.high >= high
    assert "measured on similar" not in plan.sentence_plain and "(not verified)" in plan.sentence_plain
    assert plan.can_start and plan.start_label.endswith("(not verified)") and "about" in plan.start_label
    assert [s.evidence for s in plan.steps if s.id == "dock"] == ["unverified"]
    assert "16 or more free bonds" in estimate.basis and "not verified" in estimate.basis and estimate.basis.startswith("measured on 31 drug-like molecules")
    assert [b.evidence for b in plan.engines[0].buckets] == ["estimate", "estimate", "unverified", "unverified"]


def test_a_mixed_library_is_the_average_of_its_buckets_and_as_weak_as_the_weakest(home, tmp_path):
    plan = adg_plan(home, tmp_path, {"a": 5, "b": 30})
    estimate = plan.engines[0].estimate
    (low, high), (slow_low, slow_high) = (1.0, 2.0), plan_presets.ADG_SLOW_SECONDS[3]
    assert estimate.per_ligand_s.low == pytest.approx((low + slow_low) / 2) and estimate.per_ligand_s.high == pytest.approx((high + slow_high) / 2)
    assert estimate.seconds.low == pytest.approx(low + slow_low) and estimate.seconds.high == pytest.approx(high + slow_high)    # two molecules
    assert estimate.evidence == "unverified" and plan.estimates.evidence == "unverified"
    middle = adg_plan(home, tmp_path / "m", {"a": 5, "b": 20})                                          # 16 to 24 free bonds: slower than drug-like, not measured either
    assert middle.engines[0].estimate.per_ligand_s.high == pytest.approx((2.0 + plan_presets.ADG_SLOW_SECONDS[2][1]) / 2)
    assert middle.engines[0].estimate.evidence == "unverified"
    assert adg_plan(home, tmp_path / "n", {"a": 5, "b": 12}).engines[0].estimate.evidence == "estimate"   # 9 to 15 free bonds are inside what was measured


def test_the_notice_and_the_estimate_quote_the_same_seconds():
    low, high = plan_presets.ADG_SLOW_SECONDS[3]
    quoted = f"{low:g} to {high:g} s"                           # the notice says it as what was measured (at 20 runs), not as what every preset will take (N042)
    assert quoted in plan_copy.FLAGS["ADG-TORS-UNRELIABLE"][1] and quoted in catalogue().text("plan.ADG-TORS-UNRELIABLE.title")
    assert "At 20 runs" in plan_copy.FLAGS["ADG-TORS-UNRELIABLE"][1] and plan_copy.FLAGS["ADG-TORS-UNRELIABLE"][1] == catalogue().text("plan.ADG-TORS-UNRELIABLE.title")


def test_the_rate_of_a_preset_is_averaged_over_the_free_bonds_of_the_molecules_that_will_dock():
    rate = plan_presets.seconds_per_molecule
    assert rate("autodock-gpu", "balanced", []) == plan_presets.RATES["autodock-gpu"]["balanced"]       # nothing is known yet: the preset rate, as before
    assert rate("autodock-gpu", "balanced", [3, 8, 12]) == plan_presets.RATES["autodock-gpu"]["balanced"]
    assert rate("gnina", "balanced", [40]) == plan_presets.RATES["gnina"]["balanced"] and rate("vina-gpu", "balanced", [40]) is None
    low, high, evidence = rate("autodock-gpu", "max_accuracy", [5, 30])
    assert (low, high, evidence) == (pytest.approx((1.8 + 20.0) / 2), pytest.approx((3.0 + 100.0) / 2), "unverified")
    assert rate("autodock-gpu", "custom", [30]) == plan_presets.RATES["autodock-gpu"]["custom"]        # no buckets: the person's own values


# ---- F068, F069: the fixes and the answers of a Plan are patches of the draft, and a patch of the draft must say what it means -------------
def apply_ops(document, ops):
    """What the browser does with a Plan's `apply` fix (apps/web/src/shared/plan/patch.ts): RFC 6902 `add`, `replace` and `remove` on the draft, with `-`
    for the end of a list and `~0`, `~1` unescaped in every segment; then the whole top-level parts the operations touched as a merge patch."""
    import copy

    from ligandry.plan.store import merge_patch

    patched = copy.deepcopy(document)
    for op in ops:
        parts = [part.replace("~1", "/").replace("~0", "~") for part in op["path"].lstrip("/").split("/")]
        parent = patched
        for part in parts[:-1]:
            parent = parent[int(part)] if isinstance(parent, list) else parent[part]          # a path through something that is not there would raise: no skipping
        last = parts[-1]
        if isinstance(parent, list):
            index = len(parent) if last == "-" else int(last)
            if op["op"] == "add":
                parent.insert(index, copy.deepcopy(op["value"]))
            elif op["op"] == "replace":
                parent[index] = copy.deepcopy(op["value"])
            else:
                del parent[index]
        elif op["op"] == "remove":
            del parent[last]
        else:
            parent[last] = copy.deepcopy(op["value"])
    return merge_patch(document, {top: patched[top] for top in {op["path"].lstrip("/").split("/")[0] for op in ops}})


def failing_preparation(monkeypatch, failures, seconds=1.25):
    """The audit of molecules that are given as SMILES, with `failures` (name -> (why, code)) the molecules the worker could not prepare."""
    from pathlib import Path
    from types import SimpleNamespace

    from ligandry.plan import plan as plan_module

    class Job:
        id, state, error = "audit1", "done", None
        started, finished = 1.0, 2.0
        job = SimpleNamespace(error=None)

        def __init__(self, ligands):
            sent = {l.name for l in ligands}                                                           # only the molecules it was given can fail
            self.done = self.total = len(ligands)
            self.seconds = seconds                                                                     # measured by the job with a clock that does not step back
            self.result = SimpleNamespace(errors={n: why for n, (why, _) in failures.items() if n in sent},
                                          codes={n: code for n, (_, code) in failures.items() if n in sent})

        def wait(self, timeout=None):
            pass

    monkeypatch.setattr(plan_module, "worker_python", lambda prefix: Path("worker"))
    monkeypatch.setattr(plan_module, "worker_script", lambda: Path("worker.py"))
    monkeypatch.setattr(plan_module, "tool_versions", lambda python, script: {"meeko": "0.8.0", "rdkit": "2026.09.1"})
    monkeypatch.setattr(plan_module, "start_audit", lambda key, ligands, *args, **kwargs: Job(ligands))


def test_leaving_out_failed_molecules_keeps_the_exclusions_the_person_already_made(home, tmp_path, monkeypatch):
    failures = {"bad1": ("RDKit could not embed this molecule", "EMBED_FAILED"), "bad2": ("RDKit could not embed this molecule", "EMBED_FAILED"),
                "bad3": ("the SMILES did not parse", "PARSE_FAILED")}
    failing_preparation(monkeypatch, failures)
    ligands = [{"name": n, "smiles": "CCO"} for n in ("good", "kept_out_by_hand", *failures)]
    doc = draft_doc(tmp_path, ligands, ("fakepdbqt",))
    doc["molecules"]["exclude"] = ["kept_out_by_hand"]
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakepdbqt": FakePdbqt()})
    plan = compute_plan(Draft(**doc), ctx)[0]
    groups = {n.id: n for n in plan.notices if n.code == "PREP_FAILED"}
    assert set(groups) == {"PREP_FAILED:EMBED_FAILED", "PREP_FAILED:PARSE_FAILED"} and groups["PREP_FAILED:EMBED_FAILED"].count == 2
    [embed], [parse] = groups["PREP_FAILED:EMBED_FAILED"].fixes, groups["PREP_FAILED:PARSE_FAILED"].fixes
    assert embed.id == "leave_out" and embed.kind == "apply"
    assert all(op["op"] == "add" and op["path"] == "/molecules/exclude/-" for op in embed.patch + parse.patch)    # appended to what is there: nothing replaced
    after_one = apply_ops(doc, embed.patch)
    assert sorted(after_one["molecules"]["exclude"]) == ["bad1", "bad2", "kept_out_by_hand"]                    # the person's own exclusion is still there
    both = apply_ops(after_one, parse.patch)                                                                     # the second group, from the same Plan, does not drop the first
    assert sorted(both["molecules"]["exclude"]) == ["bad1", "bad2", "bad3", "kept_out_by_hand"]
    final = compute_plan(Draft(**both), ctx)[0]
    assert not any(n.code == "PREP_FAILED" for n in final.notices) and final.molecules.selected == 1


def test_a_decision_about_a_molecule_with_a_slash_in_its_name_can_be_answered_by_the_patch_of_its_option():
    """`(+/-)-warfarin` was written into the path as three segments: the browser walked decisions -> 'rigid_body_found:(+' -> ... and skipped
    the operation, so the Re-prepare, Dock rigid and Leave out buttons did nothing and the plan stayed blocked."""
    from ligandry.plan import decisions as D

    name = "(+/-)-warfarin~x"
    escaped = "(+~1-)-warfarin~0x"
    for decision in (D.rigid_body_found(name, 3, True), D.prep_failed(name, "boom", "EMBED_FAILED")):
        assert decision.id.endswith(name)
        for option in decision.options:
            [op] = option.patch
            assert op["path"] == f"/decisions/{decision.id.split(':')[0]}:{escaped}", option.id
            assert apply_ops({"decisions": {}}, option.patch)["decisions"] == {decision.id: {"option": option.id}}      # one answer, under the molecule's own id
    plain = D.rigid_body_found("warfarin", 3, True).options[0].patch                                         # names without either character are written as before
    assert plain == [{"op": "add", "path": "/decisions/rigid_body_found:warfarin", "value": {"option": "re_prepare"}}]
    assert D.over_limit("adg", "AutoDock-GPU", ["m"], "free bonds", 57, 60, "2026-12-01T00:00:00", "probe").options[0].patch[0]["path"] == "/decisions/over_limit:adg"


# ---- F326: a duration of ours is measured with a clock that does not step back ---------------------------------------------------------
def test_the_seconds_of_an_audit_come_from_a_monotonic_clock_and_are_never_negative(monkeypatch, tmp_path):
    """This WSL2's wall clock steps back by a second or two about every thirty seconds: `finished - started` of two `time.time()` readings was
    -1.5 s for an audit during which it did, and the Plan's `audit.seconds` said so."""
    from types import SimpleNamespace

    from ligandry.engines import Ligand
    from ligandry.plan import audit as audit_module

    wall = {"now": 1000.0}
    monkeypatch.setattr(audit_module.time, "time", lambda: wall["now"])

    def prepare(ligands, directory, prefix, formats, **kwargs):
        wall["now"] -= 1.5                                                                             # the wall clock steps back while the molecules are prepared
        return SimpleNamespace(errors={}, codes={}, audits={}, ligands=list(ligands))

    monkeypatch.setattr(audit_module, "prepare_ligands", prepare)
    job = audit_module.start_audit("fx-b4-wall-clock", [Ligand("a", "CCO")], tmp_path, tmp_path, {}, {}, 42, True)
    job.wait(20)
    assert job.state == "done" and job.finished is not None and job.finished < job.started                 # the wall readings do go backwards ...
    assert job.seconds is not None and 0 <= job.seconds < 5                                                  # ... the duration does not


def test_the_plan_reports_the_audit_seconds_of_the_job_and_never_a_negative_one(home, tmp_path, monkeypatch):
    failing_preparation(monkeypatch, {})
    doc = draft_doc(tmp_path, [{"name": "m", "smiles": "CCO"}], ("fakepdbqt",))
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakepdbqt": FakePdbqt()})
    assert compute_plan(Draft(**doc), ctx)[0].audit.seconds == 1.25
    failing_preparation(monkeypatch, {}, seconds=-3.0)                                                       # a duration that was measured negative is clamped
    assert compute_plan(Draft(**doc), ctx)[0].audit.seconds == 0.0


def test_the_last_run_of_a_sample_does_not_show_a_negative_duration(monkeypatch):
    from ligandry import targets
    from ligandry.api import samples

    run = {"id": "r1", "status": "done", "config": {"sample_id": "s1"}, "finished": 1000.0, "started": 1001.5, "created": 999.0}   # the clock stepped back
    monkeypatch.setattr(targets, "run_configs", lambda: [run])
    assert samples._last_run("s1")["seconds"] == 0.0
    monkeypatch.setattr(targets, "run_configs", lambda: [{**run, "started": 990.0}])
    assert samples._last_run("s1")["seconds"] == 10.0


# ---- plan ids and hashes do not move for a draft whose inputs did not change -----------------------------------------------------------
GOLDEN = {
    # (draft_hash, plan_id, the engine's seeds), from the baseline of this review (release 0.3.7 and the NA-TZ guard); a change to what enters a hash is a
    # change to the identity of every plan, so it is made on purpose, versioned, and this table is then regenerated with it
    "plain": ({}, "898e9b2b5ab179646ed9d03bd10f0db46cea5b167046359a9ab08c2365502b64", "c63d34859968", [59914]),
    "sampled audit with a remainder": ({"over_limit_remainder": "fail_visibly", "audit": {"mode": "sample", "sample_size": 10, "seed": 7}},
                                       "87872f6c707ece9954018074f10bbda09b6241be1072503465e1ab911c491781", "67d712a7cca4", [46582]),
    "a chosen seed and a shape seed": ({"engines": [{"id": "fakesmiles", "seeds": [11], "replicates": 3}], "molecules": {"shape_seed": 9}},
                                       "4991949e6ce6c75195254316ba26254c523b6549c30f67077ce848c7ce18d93c", "b9914d0f0c09", [11, 12, 13]),
}


def test_the_identity_of_a_plan_is_the_one_it_had_before_this_review(home, tmp_path, monkeypatch):
    """The plan id (the first twelve hex of the plan hash), the draft hash and the managed seed of a draft whose inputs did not change are what the
    baseline computed: the changes of this review to drafts, decisions, seeds and presets moved none of them."""
    from ligandry.plan.plan import ReceptorInfo, draft_hash

    monkeypatch.delenv("LIGANDRY_MEEKO_PYTHON", raising=False)
    ligands = [{"name": "ethanol", "smiles": "CCO"}, {"name": "propanol", "smiles": "CCCO"}]
    for tag, (change, dhash, plan_id, seeds) in GOLDEN.items():
        doc = {"name": "golden", "molecules": {"ligands": ligands}, "engines": [{"id": "fakesmiles"}], "target": {}}
        for key, value in change.items():
            doc[key] = {**doc[key], **value} if isinstance(value, dict) and isinstance(doc.get(key), dict) else value
        draft = Draft(**doc)
        ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakesmiles": FakeSmiles()},
                          resolve_receptor=lambda target: ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "ab" * 32))
        plan = compute_plan(draft, ctx)[0]
        assert (draft_hash(draft), plan.plan_id, plan.engines[0].seeds) == (dhash, plan_id, seeds), tag
