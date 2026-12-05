"""The export zip (UX_SPEC 6.10, API_CONTRACT 8.15): what you chose, previewed before anything is written.

Every file the zip holds is listed with a size estimate and every cap is stated first (`preview`); the build then
writes exactly that list. `record.json` travels by default so no file leaves without its provenance, and every
non-CSV file embeds the plan hash (an SDF property, a PDB `REMARK`, an HTML `<meta>`, a script comment, a JSON
field). The CSV is the one of `GET /api/runs/{id}/results.csv` (state column, flexibility columns, `record_hash`).
"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import time
import zipfile
from collections import Counter
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple

from . import poses as pose_layer
from .poses import PoseError
from .record import CITATIONS as RECORD_CITATIONS
from .results import ResultsTable, csv_text, parse_atoms, summary as results_summary
from .xlsx import results_xlsx_bytes

CITATIONS = {
    "autodock-gpu": ("Santos-Martins D, et al. Accelerating AutoDock4 with GPUs and gradient-based local search. "
                     "J Chem Theory Comput 2021;17:1060-1073.",
                     "@article{santosmartins2021autodockgpu, title={Accelerating AutoDock4 with GPUs and Gradient-Based Local Search}, "
                     "author={Santos-Martins, Diogo and Solis-Vasquez, Leonardo and Tillack, Andreas F and Sanner, Michel F and Koch, Andreas and Forli, Stefano}, "
                     "journal={Journal of Chemical Theory and Computation}, volume={17}, number={2}, pages={1060--1073}, year={2021}}"),
    "gnina": ("McNutt AT, Li Y, Meli R, Aggarwal R, Koes DR. GNINA 1.3: the next increment in molecular docking with deep learning. "
              "J Cheminform 2025;17:28. doi:10.1186/s13321-025-00973-x.",
              "@article{mcnutt2025gnina, title={GNINA 1.3: the next increment in molecular docking with deep learning}, "
              "author={McNutt, Andrew T and Li, Yanjing and Meli, Rocco and Aggarwal, Rishal and Koes, David Ryan}, "
              "journal={Journal of Cheminformatics}, volume={17}, pages={28}, year={2025}, doi={10.1186/s13321-025-00973-x}}"),
    "vina-gpu": ("Ding J, et al. Vina-GPU 2.0: further accelerating AutoDock Vina and its derivatives with graphics processing units. "
                 "J Chem Inf Model 2023;63:1982-1998.",
                 "@article{ding2023vinagpu2, title={Vina-GPU 2.0: Further Accelerating AutoDock Vina and Its Derivatives with Graphics Processing Units}, "
                 "author={Ding, Jiaying and Tang, Shidi and Mei, Zheming and Wang, Lingyue and Huang, Qinqin and Hu, Haifeng and Ling, Ming and Wu, Jiansheng}, "
                 "journal={Journal of Chemical Information and Modeling}, volume={63}, number={7}, pages={1982--1998}, year={2023}}"),
    "boltz2": ("Passaro S, et al. Boltz-2: towards accurate and efficient binding affinity prediction. bioRxiv 2025.",
               "@article{passaro2025boltz2, title={Boltz-2: Towards Accurate and Efficient Binding Affinity Prediction}, "
               "author={Passaro, Saro and Wohlwend, Jeremy and Corso, Gabriele and others}, journal={bioRxiv}, year={2025}}"),
    "dynamicbind": ("Lu W, et al. DynamicBind: predicting ligand-specific protein-ligand complex structure with a deep equivariant generative model. "
                    "Nat Commun 2024;15:1071.",
                    "@article{lu2024dynamicbind, title={DynamicBind: predicting ligand-specific protein-ligand complex structure with a deep equivariant generative model}, "
                    "author={Lu, Wei and Zhang, Jixian and Huang, Weifeng and others}, journal={Nature Communications}, volume={15}, pages={1071}, year={2024}}"),
    "cellgemma": ("Google DeepMind. CellGemma (cellgemma-e4b): a Gemma 4 E4B model that predicts cellular responses to perturbations. "
                  "Model card, Hugging Face, 2026. https://huggingface.co/google/cellgemma-e4b (the card cites no paper).",
                  "@misc{googledeepmind2026cellgemma, title={CellGemma (cellgemma-e4b): predicting cellular responses to perturbations}, "
                  "author={{Google DeepMind}}, year={2026}, howpublished={\\url{https://huggingface.co/google/cellgemma-e4b}}, note={Model card; no paper is cited on it}}"),
    "autogrid4": ("Morris GM, et al. AutoDock4 and AutoDockTools4: automated docking with selective receptor flexibility. "
                  "J Comput Chem 2009;30:2785-2791.",
                  "@article{morris2009autodock4, title={AutoDock4 and AutoDockTools4: Automated Docking with Selective Receptor Flexibility}, "
                  "author={Morris, Garrett M and Huey, Ruth and Lindstrom, William and others}, journal={Journal of Computational Chemistry}, volume={30}, pages={2785--2791}, year={2009}}"),
    "pdb2pqr": ("Jurrus E, et al. Improvements to the APBS biomolecular solvation software suite. Protein Sci 2018;27:112-128.",
                "@article{jurrus2018pdb2pqr, title={Improvements to the APBS Biomolecular Solvation Software Suite}, "
                "author={Jurrus, Elizabeth and Engel, Dave and Star, Keith and others}, journal={Protein Science}, volume={27}, pages={112--128}, year={2018}}"),
    "propka": (RECORD_CITATIONS["propka"]["text"], RECORD_CITATIONS["propka"]["bibtex"]),      # the one reference the Record names for PROPKA (record.CITATIONS)
    "meeko": ("Meeko: preparation of small molecules for AutoDock (Forli Lab). https://github.com/forlilab/Meeko",
              "@misc{meeko, title={Meeko}, author={{Forli Lab}}, howpublished={\\url{https://github.com/forlilab/Meeko}}}"),
    "rdkit": ("RDKit: Open-source cheminformatics. https://www.rdkit.org",
              "@misc{rdkit, title={RDKit: Open-source Cheminformatics}, howpublished={\\url{https://www.rdkit.org}}}"),
}
VIEWER_CAP = 30                       # complexes a viewer script loads before it is capped (stated, never silent)
POSE_BYTES, COMPLEX_BYTES, FLEX_BYTES, ROW_BYTES = 6_000, 60_000, 4_000, 400


def _safe(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", name).strip("._") or "molecule"


def _stem_map(names: Iterable[str]) -> Dict[str, str]:
    """The file stem of every molecule name of a screen. `_safe(name)` is lossy (`A/B` and `A_B` both give `A_B`), so a name that
    shares its stem with another one, compared without case because a zip is often unpacked on a case-insensitive disk, also carries
    a short hash of its own name; a name with no twin keeps the plain stem. Worked out over the whole screen, not the selection, so a
    molecule's file has the same name in every export of the screen."""
    groups: Dict[str, List[str]] = {}
    for name in dict.fromkeys(names):
        groups.setdefault(_safe(name).lower(), []).append(name)
    stems: Dict[str, str] = {}
    for members in groups.values():
        for name in members:
            stems[name] = _safe(name) if len(members) == 1 else f"{_safe(name)}-{hashlib.sha256(name.encode('utf-8')).hexdigest()[:6]}"
    return stems


def selected_names(table: ResultsTable, what: Dict[str, Any]) -> List[str]:
    """The molecules an export covers: everything, the current filter, a selection, or the top N of the main ranking."""
    kind = what.get("kind", "all")
    if kind == "selected":
        wanted = set(what.get("names") or [])
        return [r["ligand"] for r in table.rows if r["ligand"] in wanted]
    if kind == "top":
        return table.ranked_names[: int(what.get("n") or 50)]
    if kind == "filter":
        clauses = [c for c in (what.get("filter") or "").split(";") if c.strip() and not c.strip().startswith("v=")]
        rows = table.filter(table.rows, clauses, what.get("q"))
        return [r["ligand"] for r in table.sort(rows, None)]
    return [r["ligand"] for r in table.sort(table.rows, None)]


def _plan_hash(run: Dict[str, Any]) -> str:
    record = run.get("record") if isinstance(run.get("record"), dict) else {}
    return run.get("plan_hash") or record.get("plan_hash") or ""


def _done_cells(table: ResultsTable, names: Sequence[str]) -> List[tuple]:
    out = []
    wanted = set(names)                                  # once: a set built for every row made this quadratic
    for row in table.rows:
        if row["ligand"] not in wanted:
            continue
        for engine, cell in row["engines"].items():
            if cell.get("has_pose"):
                out.append((row["ligand"], engine, cell))
    return out


def preview(run: Dict[str, Any], table: ResultsTable, names: Sequence[str], request: Dict[str, Any]) -> Dict[str, Any]:
    """The files the zip will hold with size estimates, and every cap, before anything is produced."""
    include, what = request.get("include", {}), request.get("what", {})
    folder = _folder(run)
    cells = _done_cells(table, names)
    files: List[Dict[str, Any]] = []
    caps: List[Dict[str, Any]] = []
    if include.get("table_csv", True):
        files.append({"path": f"{folder}/table.csv", "bytes_estimate": ROW_BYTES * max(1, len(names)), "count": len(names)})
    if include.get("record_json", True):
        files.append({"path": f"{folder}/record.json", "bytes_estimate": 20_000, "count": None})
    if include.get("table_xlsx", True):
        files.append({"path": f"{folder}/table.xlsx", "bytes_estimate": 6_000 + ROW_BYTES * max(1, len(names)), "count": len(names)})
    if include.get("best_pose_sdf", True):
        files.append({"path": f"{folder}/poses/", "bytes_estimate": POSE_BYTES * len(cells), "count": len(cells)})
    all_poses = include.get("all_poses")
    if all_poses:
        cap = int((all_poses or {}).get("max") or 9)
        files.append({"path": f"{folder}/poses_all/", "bytes_estimate": POSE_BYTES * len(cells) * cap, "count": len(cells) * cap})
        caps.append({"item": "all_poses", "cap": cap, "of": None, "text": f"At most {cap} poses per molecule and engine are written."})
    if include.get("pdbqt_poses"):
        files.append({"path": f"{folder}/poses_pdbqt/", "bytes_estimate": POSE_BYTES * len(cells), "count": len(cells)})
    if include.get("complexes_pdb", True):
        files.append({"path": f"{folder}/complexes/", "bytes_estimate": COMPLEX_BYTES * len(cells), "count": len(cells)})
    viewer = include.get("viewer_script")
    if viewer and cells:
        loaded = min(VIEWER_CAP, len(cells))
        files.append({"path": f"{folder}/complexes/load.{'pml' if viewer == 'pymol' else 'cxc'}", "bytes_estimate": 2_000, "count": loaded})
        if len(cells) > VIEWER_CAP:
            caps.append({"item": "viewer_script", "cap": VIEWER_CAP, "of": len(cells),
                         "text": f"The {'PyMOL' if viewer == 'pymol' else 'ChimeraX'} script loads {VIEWER_CAP} of {len(cells)} complexes; every complex is still in complexes/."})
    if include.get("report_html", True):
        files.append({"path": f"{folder}/report.html", "bytes_estimate": 60_000, "count": None})
    if include.get("script"):
        fmt = (include.get("script") or {}).get("format", "bash")
        files.append({"path": f"{folder}/run.{'sbatch' if fmt == 'slurm' else 'sh'}", "bytes_estimate": 60_000, "count": None})
        _, receptor_source = _receptor_input(run)               # the script reads the molecules and the receptor from inputs/
        files.append({"path": f"{folder}/inputs/", "bytes_estimate": ROW_BYTES * max(1, len(names)) + (receptor_source.stat().st_size if receptor_source else 300),
                      "count": 2})
    if include.get("flex_audit_json", True):
        audited = _audit_files(run, names)
        files.append({"path": f"{folder}/flexibility/", "bytes_estimate": FLEX_BYTES * len(audited), "count": len(audited)})
    if include.get("citations_bibtex"):
        files.append({"path": f"{folder}/citations.bib", "bytes_estimate": 2_000, "count": None})
    if include.get("engine_outputs"):
        outputs = _engine_outputs(table, names)
        files.append({"path": f"{folder}/engine_outputs/", "bytes_estimate": sum(p.stat().st_size for _, _, p in outputs if p.is_file()), "count": len(outputs)})
    if include.get("maps"):
        maps = _map_files(run)
        files.append({"path": f"{folder}/maps/", "bytes_estimate": sum(p.stat().st_size for p in maps), "count": len(maps)})
    if include.get("figures"):
        fig_count = 2
        if results_summary(table).get("enrichment"):
            fig_count += 1
        if len(table.engines) >= 2:
            fig_count += 1
        files.append({"path": f"{folder}/figures/", "bytes_estimate": 15_000 * fig_count, "count": fig_count})
    # The build ends with the crate descriptor and the manifest of everything above (and of the descriptor itself), whatever was chosen.
    files.append({"path": f"{folder}/ro-crate-metadata.json", "bytes_estimate": 1_500 + 300 * (len(files) + 1), "count": None})
    files.append({"path": f"{folder}/MANIFEST.json", "bytes_estimate": 600 + 250 * (len(files) + 1), "count": None})
    return {"files": files, "total_bytes_estimate": sum(f["bytes_estimate"] for f in files), "caps": caps, "molecules": len(names),
            "what": what.get("kind", "all")}


def _folder(run: Dict[str, Any]) -> str:
    return f"ligandry_{_safe(run.get('name') or run['id'])[:60]}"


def _audit_files(run: Dict[str, Any], names: Sequence[str]) -> List[tuple]:
    from .api.runstate import run_dir
    meta = run.get("meta") or {}
    safe_of = {original: safe for safe, original in (meta.get("names") or {}).items()}
    dirs = [run_dir(run["id"]) / "prep" / "ligands"]
    if (run.get("config") or {}).get("ligand_dir"):
        dirs.insert(0, Path(run["config"]["ligand_dir"]))
    out = []
    for name in names:
        safe = safe_of.get(name, _safe(name))
        for d in dirs:
            path = d / f"{safe}.flex.json"
            if path.is_file():
                out.append((name, path))
                break
    return out


def _engine_outputs(table: ResultsTable, names: Sequence[str]) -> List[tuple]:
    """(ligand, engine, output file) of every docked pair: the engine's own file (DLG, SDF.gz, PDBQT, PDB)."""
    out = []
    run_id = table.run["id"]
    for ligand, engine, _cell in _done_cells(table, names):
        row = _result_row(run_id, ligand, engine)
        if not row or not row.get("pose_path"):
            continue
        pose = Path(row["pose_path"])
        artifacts = [pose]
        if engine == "autodock-gpu":
            dlg = pose_layer._dlg_path(row)
            if dlg is not None:
                artifacts.extend((dlg, dlg.with_suffix(".xml")))
        out.extend((ligand, engine, path) for path in dict.fromkeys(artifacts) if path.is_file())
    return out


def _map_files(run: Dict[str, Any]) -> List[Path]:
    from .api.runstate import run_dir
    from .engines.autodock_gpu import fld_map_files

    staged = sorted((run_dir(run["id"]) / "autodock-gpu").glob("batch_*/maps/*.maps.fld"))
    if not staged:
        return []
    fld = staged[0]
    files = [fld] + [fld.parent / name for name in fld_map_files(fld) if Path(name).name == name]
    return [path for path in files if path.is_file()]


def _complex_pdb(receptor_text: str, pose_pdb: str, ligand: str, engine: str, plan_hash: str) -> str:
    body = [l for l in receptor_text.splitlines() if l.startswith(("ATOM", "HETATM", "TER"))]
    lig = [l for l in pose_pdb.splitlines() if l.startswith(("ATOM", "HETATM"))]
    lig = [("HETATM" + l[6:17] + "LIG L 999" + l[26:]) if len(l) > 26 else l for l in lig]
    head = [f"REMARK   Ligandry complex: {ligand} docked by {engine}", f"REMARK   plan_hash {plan_hash or 'none (legacy screen)'}",
            "REMARK   receptor as prepared (docking frame); ligand pose as HETATM LIG"]
    return "\n".join(head + body + ["TER"] + lig + ["END"]) + "\n"


def _viewer_script(kind: str, files: Sequence[str]) -> str:
    if kind == "pymol":
        lines = ["# Ligandry: load the exported complexes (PyMOL)"] + [f"load {f}" for f in files] + ["hide everything", "show cartoon", "show sticks, resn LIG", "zoom resn LIG, 8"]
    else:
        lines = ["# Ligandry: load the exported complexes (ChimeraX)"] + [f"open {f}" for f in files] + ["cartoon", "show :LIG atoms", "view :LIG"]
    return "\n".join(lines) + "\n"


GNINA_1_0_CITATION: Tuple[str, str] = (
    "McNutt AT, et al. GNINA 1.0: molecular docking with deep learning. J Cheminform 2021;13:43.",
    "@article{mcnutt2021gnina, title={GNINA 1.0: molecular docking with deep learning}, author={McNutt, Andrew T and Francoeur, Paul and "
    "Aggarwal, Rishal and Masuda, Tomohide and Meli, Rocco and Ragoza, Matthew and Sunseri, Jocelyn and Koes, David Ryan}, "
    "journal={Journal of Cheminformatics}, volume={13}, number={1}, pages={43}, year={2021}}",
)


def _gnina_citation(version: Optional[str] = None) -> Tuple[str, str]:
    m = re.search(r"(\d+)\.(\d+)", str(version or ""))
    if m and (int(m.group(1)), int(m.group(2))) < (1, 3):
        return GNINA_1_0_CITATION
    return CITATIONS["gnina"]


def preparation_tools(run: Dict[str, Any]) -> List[str]:
    """The tools the Record says prepared the protein, to be cited with the engines: when it says PDB2PQR added the hydrogens
    (`inputs.receptor.preparation.hydrogens_added`) it was with PROPKA's pKa values, the same rule as the Record's own `citations`
    (`record._citations`); a receptor the Record knows nothing about preparing (a supplied PDBQT) names none."""
    record = run.get("record") if isinstance(run.get("record"), dict) else {}
    preparation = (((record.get("inputs") or {}).get("receptor") or {}).get("preparation")) or {}
    return ["pdb2pqr", "propka"] if isinstance(preparation, dict) and preparation.get("hydrogens_added") else []


def _citations(engines: Sequence[str], versions: Optional[Dict[str, Any]] = None, tools: Sequence[str] = ()) -> str:
    keys = [e for e in engines if e in CITATIONS]
    if "autodock-gpu" in engines and "autogrid4" not in keys:
        keys.append("autogrid4")
    for tool in (*tools, "meeko", "rdkit"):
        if tool not in keys:
            keys.append(tool)
    gnina_ver = (versions or {}).get("gnina")
    entries = [_gnina_citation(gnina_ver)[1] if k == "gnina" else CITATIONS[k][1] for k in keys]
    return "\n\n".join(entries) + "\n"


def _ro_crate(run: Dict[str, Any], folder: str, plan_hash: str, files: Sequence[Dict[str, Any]], created_at: str) -> Dict[str, Any]:
    """W3C Research Object Crate 1.1 metadata descriptor for peer-reviewed archival (Zenodo / Figshare / Dryad)."""
    run_id = run["id"]
    record_hash = run.get("record_hash")
    parts = []
    file_entities = []
    for f in files:
        rel = f["path"][len(folder) + 1:] if f["path"].startswith(f"{folder}/") else f["path"]
        parts.append({"@id": rel})
        file_entities.append({
            "@id": rel,
            "@type": "File",
            "contentSize": str(f["bytes"]),
            "sha256": f.get("sha256"),
        })
    return {
        "@context": "https://w3id.org/ro/crate/1.1/context",
        "@graph": [
            {
                "@id": "ro-crate-metadata.json",
                "@type": "CreativeWork",
                "conformsTo": {"@id": "https://w3id.org/ro/crate/1.1"},
                "about": {"@id": "./"},
            },
            {
                "@id": "./",
                "@type": "Dataset",
                "name": run.get("name") or f"Ligandry screen {run_id}",
                "datePublished": created_at,
                "identifier": record_hash or plan_hash or run_id,
                "description": ((run.get("record") or {}).get("sentence_plain") if isinstance(run.get("record"), dict) else None)
                or f"Molecular docking virtual screen {run_id} exported by Ligandry.",
                "hasPart": parts,
            },
            *file_entities,
        ],
    }


def build(run_id: str, request: Dict[str, Any], names: Sequence[str], out: Path, ctx: Any = None) -> Dict[str, Any]:
    """Write the zip at `out`. `ctx` (a job context) gets progress and one `export.file` event per file.

    The zip is written to `<out>.part` and moved into place when it is whole: a build that is cancelled (`JobCancelled`) or fails
    leaves no `.part` behind, and the exception goes on."""
    tmp = out.with_suffix(".part")
    try:
        return _build(run_id, request, names, out, tmp, ctx)
    except BaseException:
        try:
            tmp.unlink()
        except OSError:                                              # not written yet, or already gone
            pass
        raise


def _build(run_id: str, request: Dict[str, Any], names: Sequence[str], out: Path, tmp: Path, ctx: Any) -> Dict[str, Any]:
    from .api import results as results_api
    from .api.runstate import get_run, prefix_dir, run_dir
    from . import record as record_module
    from . import report as report_module

    run = get_run(run_id)
    table = results_api.ranked_table_for(run_id)         # the screen's ranking, when one is saved: the files follow it (UX_SPEC 6.6)
    ranking = ({"score_table": table.score_table(derived=True), "terms": table.recipe_terms(), "method": table.recipe["method"]}
               if table.recipe is not None else {})
    include, csv_opts = request.get("include", {}), request.get("csv", {})
    folder = _folder(run)
    plan_hash = _plan_hash(run)
    stems = _stem_map(r["ligand"] for r in table.rows)
    files: List[Dict[str, Any]] = []
    seen: set = set()
    out.parent.mkdir(parents=True, exist_ok=True)

    def progress(phase: str, done: int, total: int) -> None:
        if ctx is not None:
            ctx.progress(phase, done, total, label=phase)

    def claim(path: str) -> str:
        """A name the zip has not used: two files under one name would leave the reader the last one (F111)."""
        if path in seen:
            raise ValueError(f"the export would write {path} twice")
        seen.add(path)
        return path

    def add_bytes(zf: zipfile.ZipFile, path: str, data: bytes, count: Optional[int] = None) -> None:
        sha = hashlib.sha256(data).hexdigest()
        zf.writestr(claim(f"{folder}/{path}"), data)
        files.append({"path": f"{folder}/{path}", "bytes": len(data), "sha256": sha, "count": count})
        if ctx is not None:
            ctx.emit("export.file", path=f"{folder}/{path}", bytes=len(data), sha256=sha, count=count)

    def add_text(zf: zipfile.ZipFile, path: str, text: str, count: Optional[int] = None) -> None:
        add_bytes(zf, path, text.encode("utf-8"), count=count)

    def add_file(zf: zipfile.ZipFile, path: str, source: Path) -> None:
        zf.write(source, claim(f"{folder}/{path}"))
        size = source.stat().st_size
        h = hashlib.sha256()
        with source.open("rb") as fh:
            for chunk in iter(lambda: fh.read(65536), b""):
                h.update(chunk)
        sha = h.hexdigest()
        files.append({"path": f"{folder}/{path}", "bytes": size, "sha256": sha, "count": None})
        if ctx is not None:
            ctx.emit("export.file", path=f"{folder}/{path}", bytes=size, sha256=sha, count=None)

    if ctx is not None:
        ctx.check_cancel()
    with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        if include.get("table_csv", True):
            progress("table", 0, 1)
            add_text(
                zf,
                "table.csv",
                csv_text(
                    run,
                    table,
                    names=names,
                    header_comments=bool(csv_opts.get("header_comments")),
                    bom=bool(csv_opts.get("bom")),
                    **ranking,
                ),
                count=len(names),
            )
        if include.get("record_json", True):
            record = run.get("record") if isinstance(run.get("record"), dict) else {"run_id": run_id, "legacy": True}
            sealed = {**record, "record_hash": run.get("record_hash"), "plan_hash": plan_hash or record.get("plan_hash")}
            shipped = _public(sealed)                                # the server's folders replaced by <ligandry> and <home>
            # `exported_at` and `export` are outside the hash recipe (record.EXPORT_KEYS): the record is verified without them, and
            # `export.hashes` states the recipe and both hashes, the sealed one and the one of this redacted file (record.verify_shipped).
            shipped["exported_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            shipped["export"] = {"what": request.get("what"), "molecules": len(names), "hashes": record_module.export_hashes(sealed, shipped)}
            add_text(zf, "record.json", json.dumps(shipped, indent=2, default=str))
        if include.get("table_xlsx", True):
            add_bytes(zf, "table.xlsx", results_xlsx_bytes(run, table, names=names, **ranking), count=len(names))
        cells = _done_cells(table, names)
        receptor_text = None
        try:
            receptor_text, _ = pose_layer.receptor_pdb(run, run_dir(run_id))
        except PoseError:
            receptor_text = None
        rows_by_name = {r["ligand"]: r for r in table.rows}
        box = (run.get("config") or {}).get("box")
        want_best = include.get("best_pose_sdf", True)
        want_all = include.get("all_poses")
        want_pdbqt = include.get("pdbqt_poses")
        want_complex = include.get("complexes_pdb", True)
        complex_files: List[str] = []
        for i, (ligand, engine, cell) in enumerate(cells):
            if ctx is not None:
                ctx.check_cancel()
            progress("poses", i, len(cells))
            row = _result_row(run_id, ligand, engine)
            if row is None:
                continue
            listing = pose_layer.list_poses(row, receptor_text=receptor_text)
            if not listing.get("available"):
                continue
            best = int(listing.get("best") or 1)
            best_pose_dict = next((p for p in listing.get("poses", []) if int(p["n"]) == best), {})
            props = {
                "ligandry_engine": engine,
                "ligandry_ligand": ligand,
                "score": row.get("score"),
                "coordinate_frame": listing.get("frame", "receptor"),
                "backbone_rmsd_A": best_pose_dict.get("backbone_rmsd_angstrom"),
                "pocket_backbone_rmsd_A": best_pose_dict.get("pocket_backbone_rmsd_angstrom"),
                "plddt_mean": best_pose_dict.get("plddt_mean"),
                "flex_free_bonds": (row.get("flex") or {}).get("free_bonds"),
                "flex_options_hash": (row.get("flex") or {}).get("options_hash"),
                "seed": ",".join(str(s) for s in ((row.get("meta") or {}).get("seeds") or [])) or None,
                "plan_hash": plan_hash,
            }
            stem = f"{stems.get(ligand) or _safe(ligand)}_{engine}"
            if want_best:
                try:
                    text, _ = pose_layer.pose_file(row, best, "sdf", prefix_dir(), properties=props, receptor_text=receptor_text)
                    add_text(zf, f"poses/{stem}.sdf", text, count=1)
                except PoseError as exc:                              # no converter: the PDBQT form, said plainly in its name
                    try:
                        text, _ = pose_layer.pose_file(row, best, "pdbqt", prefix_dir(), receptor_text=receptor_text)
                        add_text(zf, f"poses/{stem}.pdbqt", f"REMARK  plan_hash {plan_hash}\nREMARK  SDF not available: {exc.cause or exc.title}\n" + text, count=1)
                    except PoseError:
                        pass
            if want_all:
                cap = int((want_all or {}).get("max") or 9)
                kept = [p for p in listing["poses"]][:cap]
                for p in kept:
                    try:
                        text, _ = pose_layer.pose_file(row, int(p["n"]), "sdf", prefix_dir(), properties={**props, "pose_index": p["n"]}, receptor_text=receptor_text)
                        add_text(zf, f"poses_all/{stem}_pose{int(p['n']):03d}.sdf", text, count=1)
                    except PoseError as exc:
                        try:
                            text, _ = pose_layer.pose_file(row, int(p["n"]), "pdbqt", prefix_dir(), receptor_text=receptor_text)
                            add_text(zf, f"poses_all/{stem}_pose{int(p['n']):03d}.pdbqt",
                                     f"REMARK  plan_hash {plan_hash}\nREMARK  SDF not available: {exc.cause or exc.title}\n" + text, count=1)
                        except PoseError:
                            break
            if want_pdbqt:
                try:
                    text, _ = pose_layer.pose_file(row, best, "pdbqt", prefix_dir(), receptor_text=receptor_text)
                    add_text(zf, f"poses_pdbqt/{stem}.pdbqt", f"REMARK  plan_hash {plan_hash}\n" + text, count=1)
                except PoseError:
                    pass
            if want_complex and receptor_text:
                try:
                    pose_pdb, _ = pose_layer.pose_file(row, best, "pdb", prefix_dir(), receptor_text=receptor_text)
                    comp_rec = receptor_text
                    if best_pose_dict.get("has_induced_receptor"):
                        try:
                            induced_rec, _ = pose_layer.pose_file(row, best, "pdb", prefix_dir(), receptor_text=receptor_text, part="protein")
                            if induced_rec.strip():
                                comp_rec = induced_rec
                        except PoseError:
                            pass
                    path = f"complexes/{stem}.pdb"
                    add_text(zf, path, _complex_pdb(comp_rec, pose_pdb, ligand, engine, plan_hash), count=1)
                    complex_files.append(f"{stem}.pdb")
                except PoseError:
                    pass
        viewer = include.get("viewer_script")
        if viewer and complex_files:
            add_text(zf, f"complexes/load.{'pml' if viewer == 'pymol' else 'cxc'}", _viewer_script(viewer, complex_files[:VIEWER_CAP]),
                     count=min(VIEWER_CAP, len(complex_files)))
        if include.get("report_html", True):
            progress("report", 0, 1)
            from .api.runs import run_document
            add_text(zf, "report.html", report_module.render(run, run_document(run), table, top=20, names=names))
        if include.get("script"):
            from .export import generate_run_script
            fmt = (include.get("script") or {}).get("format", "bash")
            flavor = (include.get("script") or {}).get("flavor", "ligandry")
            library_file, library_text = _library_file(run, names)
            if library_text is not None:
                add_text(zf, f"inputs/{library_file}", library_text, count=len(names))
            receptor_file, receptor_source = _receptor_input(run)
            if receptor_source is not None:                          # the script reads the receptor from the zip, never from this server
                add_file(zf, f"inputs/{receptor_file}", receptor_source)
            else:
                add_text(zf, "inputs/RECEPTOR_NOT_BUNDLED.txt",
                         f"The receptor of this screen is no longer on disk, so it could not be added to this archive.\n"
                         f"Put the prepared receptor at inputs/{receptor_file} before you run the script.\nplan_hash {plan_hash}\n")
            name = f"run.{'sbatch' if fmt == 'slurm' else 'sh'}"
            try:
                add_text(zf, name, generate_run_script(run, fmt=fmt, flavor=flavor, library=f"inputs/{library_file}", workdir="./ligandry_run",
                                                       receptor=f"inputs/{receptor_file}"))
            except (ValueError, KeyError) as exc:                    # said in the zip, never silently dropped
                add_text(zf, f"{name}.NOT_GENERATED.txt", f"The script could not be generated from this screen: {exc}\nplan_hash {plan_hash}\n")
        if include.get("flex_audit_json", True):
            audits = _audit_files(run, names)
            for i, (name, path) in enumerate(audits):
                try:
                    doc = json.loads(path.read_text())
                except ValueError:
                    continue
                add_text(zf, f"flexibility/{stems.get(name) or _safe(name)}.flex.json", json.dumps({**doc, "plan_hash": plan_hash}, indent=1), count=1)
        if include.get("citations_bibtex"):
            add_text(zf, "citations.bib", f"% Ligandry export, plan_hash {plan_hash}\n"
                     + _citations(table.engines, (run.get("meta") or {}).get("versions"), preparation_tools(run)))
        if include.get("engine_outputs"):
            outputs = _engine_outputs(table, names)
            shared = Counter((engine, path.name) for _, engine, path in outputs)
            for ligand, engine, path in outputs:
                # Two molecules' files can share a name (DynamicBind's rank1_ligand_*.sdf): each then goes into a folder of its molecule.
                where = f"{stems.get(ligand) or _safe(ligand)}/" if shared[(engine, path.name)] > 1 else ""
                add_file(zf, f"engine_outputs/{engine}/{where}{path.name}", path)
        if include.get("maps"):
            for path in _map_files(run):
                add_file(zf, f"maps/{path.name}", path)
        if include.get("figures"):
            add_text(zf, "figures/scores.svg", report_module.distribution_svg(table), count=1)
            add_text(zf, "figures/size_vs_score.svg", report_module.size_scatter_svg(table), count=1)
            enr = results_summary(table).get("enrichment")
            if isinstance(enr, dict):
                add_text(zf, "figures/enrichment_roc.svg", report_module.enrichment_svg(table, enr), count=1)
            if len(table.engines) >= 2:
                add_text(zf, "figures/engine_agreement.svg", report_module.agreement_svg(table), count=1)
        created_at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        add_text(zf, "ro-crate-metadata.json", json.dumps(_ro_crate(run, folder, plan_hash, list(files), created_at), indent=2))
        add_text(zf, "MANIFEST.json", json.dumps({"plan_hash": plan_hash, "record_hash": run.get("record_hash"), "run_id": run_id,
                                                  "files": list(files), "created_at": created_at}, indent=1))
    shutil.move(str(tmp), str(out))
    digest = hashlib.sha256(out.read_bytes()).hexdigest()
    filename = f"{folder}_{(run.get('record_hash') or plan_hash or run_id)[:8]}.zip"
    return {"files": files, "bytes": out.stat().st_size, "sha256": digest, "filename": filename, "molecules": len(names)}


def _public(doc: Any) -> Any:
    from .api.runstate import redact
    return redact(doc)


def _result_row(run_id: str, ligand: str, engine: str) -> Optional[Dict[str, Any]]:
    from .api.runstate import store
    rows = store().results(run_id, engine=engine, ligand=ligand)
    return rows[0] if rows else None


def _receptor_input(run: Dict[str, Any]) -> Tuple[str, Optional[Path]]:
    """The receptor the exported script reads: its file name inside the zip (`inputs/<name>`, the screen's own receptor file name made
    safe, its suffix kept because the script treats `.pdbqt` and PDB receptors differently) and the file on this server, None when it is gone."""
    raw = (run.get("config") or {}).get("receptor")
    source = Path(str(raw)) if raw else None
    stem = re.sub(r"[^A-Za-z0-9_.-]", "_", source.stem).strip("._") if source else ""
    suffix = re.sub(r"[^A-Za-z0-9.]", "", source.suffix.lower()) if source else ""
    return f"{stem or 'receptor'}{suffix or '.pdb'}", (source if source is not None and source.is_file() else None)


def _library_file(run: Dict[str, Any], names: Sequence[str]) -> tuple:
    """The molecules as a `.smi` (SMILES + name) or `.fasta` the exported script can read; None when they are files only."""
    config = run.get("config") or {}
    wanted = set(names)
    ligands: List[Dict[str, Any]] = [l for l in config.get("ligands", []) if isinstance(l, dict)]
    if config.get("library_id"):
        try:
            from .api.libraries import load_ligands
            ligands = [{"name": l.name, "smiles": l.smiles, "sequence": l.sequence} for l in load_ligands(config["library_id"])]
        except Exception:                                             # noqa: BLE001  the set is gone: the script says so
            ligands = []
    ligands = [l for l in ligands if l.get("name") in wanted]
    if ligands and all(l.get("sequence") for l in ligands) and not all(l.get("smiles") for l in ligands):
        return "library.fasta", "".join(f">{_safe(l['name'])}\n{l['sequence']}\n" for l in ligands)
    lines = [f"{l['smiles']} {_safe(l['name'])}" for l in ligands if l.get("smiles")]
    without = [l["name"] for l in ligands if not l.get("smiles")]
    head = [f"# {len(without)} molecule(s) have no SMILES recorded (structure files only); the script cannot rebuild them: "
            + ", ".join(_safe(n) for n in without[:20])] if without else []
    if not ligands:
        head = ["# the molecule set of this screen is no longer available"]
    return "library.smi", "\n".join(head + lines) + "\n"
