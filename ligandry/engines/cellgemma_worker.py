"""The CellGemma worker: loads the model once and writes a predicted response for every molecule of a batch.

    python cellgemma_worker.py --request <workdir>/request.json --workdir <workdir> [--model-dir <model folder>]

It runs under the engine's own Python (`envs/cellgemma/bin/python`), where torch, transformers and bitsandbytes live and where
`ligandry` is not installed: the plain logic is loaded from `ligandry/cellgemma.py` by its path. torch and transformers are
imported only when a real model is loaded, so this file imports and runs without them in the test mode.

Output. One JSON object per line on stdout (`event`: `loading`, `loaded`, `warning`, `ligand_start`, `sample`, `ligand_done`,
`ligand_error`, `done`, `error`; times in seconds from a monotonic clock, never the wall clock). For each molecule, in
`<workdir>/<folder>/` (the folder name comes from `cellgemma.ligand_dirnames`, so the adapter finds it): `response.json` (the ranked
`+` and `-` genes of every sampled answer, the readouts, the settings and where the baseline came from), `predicted_lfc.csv`
(gene, baseline, predicted_expression, lfc; the mean of the samples; skipped with `save_expression: false`) or, when the molecule
failed, `error.json`. One molecule failing never stops the batch.

Exit code: 0 once the batch has been worked through, whatever the molecules did; 2 when nothing can be done at all: an unusable
request, missing dataset files, or a model that cannot be loaded (the last event says why and what to do).

Test mode: `LIGANDRY_CELLGEMMA_STUB=1` replaces the model by a deterministic generator seeded by the molecule's name and, when the
model folder lacks the dataset files, by a synthetic dataset and decoder. Every file it writes says `"stub": true`.
Nothing in the real path was run against the weights: `docs/design/notes/cellgemma.md` lists what to check.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sys
import time
import traceback
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

HERE = Path(__file__).resolve().parent
CORE_PATH = HERE.parent / "cellgemma.py"
Emit = Callable[..., None]


def load_core() -> Any:
    """`ligandry.cellgemma`: imported when the package is importable (the tests, the launcher), else loaded by path."""
    try:
        from ligandry import cellgemma                         # noqa: PLC0415
        return cellgemma
    except ImportError:
        pass
    name = "ligandry_cellgemma_core"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, CORE_PATH)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {CORE_PATH}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module                                 # dataclasses look their module up here
    spec.loader.exec_module(module)
    return module


# ---- events --------------------------------------------------------------------------------------------------------------------
class Events:
    """One JSON object per line on stdout, flushed at once, with seconds since the worker started (monotonic)."""

    def __init__(self, stream: Any = None) -> None:
        self.start = time.monotonic()
        self.stream = stream or sys.stdout

    def __call__(self, event: str, **fields: Any) -> None:
        line = json.dumps({"event": event, "t": round(time.monotonic() - self.start, 2), **fields}, ensure_ascii=False, default=str)
        self.stream.write(line + "\n")
        self.stream.flush()


# ---- generators ----------------------------------------------------------------------------------------------------------------
class StubGenerator:
    """The test mode's stand-in for the model: a made-up answer in the model's format (cellgemma.stub_generate)."""

    stub = True
    precision = "stub"

    def __init__(self, core: Any, genes: List[str]) -> None:
        self.core, self.genes = core, genes

    def generate(self, prompt: str, seed: int, temperature: float, max_new_tokens: int, ligand: str = "", sample: int = 0) -> Tuple[str, Dict[str, Any]]:
        text = self.core.stub_generate(ligand, self.genes, seed, sample, max_new_tokens)
        return text, {"prompt_tokens": len(prompt.split()), "new_tokens": len(text.split()), "finish": "eos"}

    def recover(self) -> None:
        return None


def _find_module(model: Any, attribute: str) -> Optional[Any]:
    for _name, module in model.named_modules():
        if _name.rsplit(".", 1)[-1] == attribute:
            return module
    return None


def keep_per_layer_embeddings_on_cpu(model: Any, torch: Any, emit: Emit) -> bool:
    """Make the per-layer embedding table (about 6 GB, only ever looked up) a plain table on the processor whose answers are
    copied to the card, instead of a module that accelerate would move to the card at every step.

    When the table was placed on the processor by a `device_map`, accelerate offloads it: the parameter is a placeholder and a hook
    copies the whole table to the card before each forward. That cannot work on a small card, so the hook is removed and the table is
    taken from the hook's weight map. This relies on accelerate's internals and was never run: if anything differs it says so (a
    `warning` event) and leaves the model as loaded."""
    table_module = _find_module(model, "embed_tokens_per_layer")
    if table_module is None:
        emit("warning", code="CG-PLE-NOT-FOUND", message="the model has no module called embed_tokens_per_layer; nothing was moved")
        return False
    try:
        hook = getattr(table_module, "_hf_hook", None)
        weight = getattr(table_module, "weight", None)
        if hook is not None:
            table = None
            try:
                table = hook.weights_map["weight"]
            except Exception:                                   # noqa: BLE001  the weight map's shape differs between accelerate versions
                table = None
            if table is None:                                   # leave accelerate's hook in place: without the table the module would be empty
                emit("warning", code="CG-PLE-OFFLOADED",
                     message="the per-layer embedding table is still offloaded through accelerate: expect an out-of-memory error or a very slow run")
                return False
            from accelerate.hooks import remove_hook_from_module   # noqa: PLC0415
            remove_hook_from_module(table_module, recurse=True)
            if weight is None or weight.device.type == "meta":
                table_module.weight = torch.nn.Parameter(table.to("cpu"), requires_grad=False)
            weight = table_module.weight
        if weight is None or weight.device.type == "meta":
            emit("warning", code="CG-PLE-OFFLOADED",
                 message="the per-layer embedding table is on the meta device and no weight map was found: expect an error at the first step")
            return False
        table_module.to("cpu")                                 # also the scale buffer, so the lookup runs on one device
        target = model.get_input_embeddings().weight.device
        table_module.register_forward_pre_hook(lambda _m, args: (args[0].to("cpu"),) + tuple(args[1:]))
        table_module.register_forward_hook(lambda _m, _args, out: out.to(target))
        return True
    except Exception as exc:                                   # noqa: BLE001
        emit("warning", code="CG-PLE-FAILED", message=f"could not keep the per-layer embedding table on the processor: {type(exc).__name__}: {exc}")
        return False


class TorchGenerator:
    """The real model. Loads once; `generate` is the model card's call (sampling at temperature 0.7, up to 8192 new tokens; top-k
    and top-p are the model's own generation_config defaults, which the card leaves untouched)."""

    stub = False

    def __init__(self, core: Any, model_dir: Path, precision: str, max_gpu_gib: Optional[float], emit: Emit) -> None:
        self.core, self.emit = core, emit
        t0 = time.monotonic()
        try:
            import torch                                       # noqa: PLC0415
            from transformers import AutoModelForCausalLM, AutoTokenizer      # noqa: PLC0415
        except ImportError as exc:
            raise core.LoadError(f"the CellGemma environment is incomplete ({exc}): reinstall the component from Setup") from exc
        self.torch = torch
        free_gib = total_gib = None
        if torch.cuda.is_available():
            free, total = torch.cuda.mem_get_info(0)
            free_gib, total_gib = free / core.GIB, total / core.GIB
        plan = core.plan_precision(precision, free_gib, importlib.util.find_spec("bitsandbytes") is not None, max_gpu_gib)
        self.plan = plan
        self.precision = plan.name
        emit("loading", precision=plan.name, placement=plan.placement, per_layer_tables_on_cpu=plan.ple_on_cpu,
             estimated_gpu_gib=plan.estimated_gpu_gib, free_gpu_gib=round(free_gib, 2) if free_gib is not None else None,
             total_gpu_gib=round(total_gib, 2) if total_gib is not None else None, why=plan.describe())
        # Transformers 5 auto-selects optional Hub kernels even when its
        # checkpoints are local. Use native torch operations for offline runs.
        kwargs: Dict[str, Any] = {"dtype": torch.bfloat16, "use_kernels": False}
        if plan.placement == "gpu":
            kwargs["device_map"] = {"": 0}
        else:
            index = json.loads((model_dir / "model.safetensors.index.json").read_text(encoding="utf-8"))
            gpu_layers = None
            if plan.placement == "offload":
                n_layers = 42
                per_layer_gib = core.BODY_BYTES / core.GIB / n_layers
                budget = (plan.max_memory_gib or 1.0) - core.EMBED_BYTES / core.GIB
                gpu_layers = max(0, min(n_layers, int(budget / per_layer_gib)))
            kwargs["device_map"] = core.device_map_for(index["weight_map"], gpu=0, gpu_layers=gpu_layers)
        if plan.name in ("4bit", "8bit"):
            from transformers import BitsAndBytesConfig        # noqa: PLC0415
            offload = plan.ple_on_cpu or plan.placement != "gpu"
            if plan.name == "4bit":
                kwargs["quantization_config"] = BitsAndBytesConfig(
                    load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=torch.bfloat16,
                    bnb_4bit_use_double_quant=True, llm_int8_enable_fp32_cpu_offload=offload)
            else:
                kwargs["quantization_config"] = BitsAndBytesConfig(load_in_8bit=True, llm_int8_enable_fp32_cpu_offload=offload)
        try:
            self.tokenizer = AutoTokenizer.from_pretrained(str(model_dir))
            self.model = AutoModelForCausalLM.from_pretrained(str(model_dir), **kwargs).eval()
        except Exception as exc:                               # noqa: BLE001
            raise core.LoadError(f"the model could not be loaded as {plan.name} ({type(exc).__name__}: {exc}). {self._advice(plan)}") from exc
        if plan.ple_on_cpu:
            keep_per_layer_embeddings_on_cpu(self.model, torch, emit)
        self.load_seconds = time.monotonic() - t0
        import resource                                        # noqa: PLC0415
        emit("loaded", precision=plan.name, placement=plan.placement, seconds=round(self.load_seconds, 1),
             gpu_allocated_gib=round(torch.cuda.memory_allocated(0) / core.GIB, 2), cpu_peak_rss_gib=round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024 ** 2, 2),
             generation_defaults={k: getattr(self.model.generation_config, k, None) for k in ("top_k", "top_p", "temperature")})

    @staticmethod
    def _advice(plan: Any) -> str:
        if plan.name == "bf16":
            return "Try precision 4bit, close other programs that use the graphics card, or check that the model files are complete."
        return "Try precision bf16 with fewer programs on the card, or check that bitsandbytes matches the installed PyTorch."

    def generate(self, prompt: str, seed: int, temperature: float, max_new_tokens: int, ligand: str = "", sample: int = 0) -> Tuple[str, Dict[str, Any]]:
        torch, tokenizer, model = self.torch, self.tokenizer, self.model
        inputs = tokenizer(self.core.chat_text(prompt), return_tensors="pt", add_special_tokens=False).to(model.device)
        eos = [tokenizer.eos_token_id, tokenizer.convert_tokens_to_ids("<turn|>")]
        torch.manual_seed(seed)
        torch.cuda.reset_peak_memory_stats()
        with torch.no_grad():
            out = model.generate(**inputs, max_new_tokens=max_new_tokens, do_sample=True, temperature=temperature,
                                 pad_token_id=tokenizer.pad_token_id, eos_token_id=eos)
        prompt_tokens = int(inputs["input_ids"].shape[1])
        new = out[0, prompt_tokens:]
        text = tokenizer.decode(new, skip_special_tokens=True).strip()
        finish = "eos" if len(new) and int(new[-1]) in eos else "length"
        return text, {"prompt_tokens": prompt_tokens, "new_tokens": int(len(new)), "finish": finish,
                      "gpu_peak_gib": round(torch.cuda.max_memory_allocated(0) / self.core.GIB, 2)}

    def recover(self) -> None:
        try:
            self.torch.cuda.empty_cache()
        except Exception:                                      # noqa: BLE001
            pass


# ---- one molecule -----------------------------------------------------------------------------------------------------------------
def write_atomic(path: Path, text: str) -> None:
    """Write a file so that a reader (or a crash) sees all of it or none of it: a stopped batch keeps the molecules it finished."""
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(text, encoding="utf-8")
    os.replace(temporary, path)


def _csv_lines(genes: List[str], baseline: Any, predicted: Any, lfc: Any) -> str:
    rows = ["gene,baseline,predicted_expression,lfc"]
    rows += [f"{g},{b:.7g},{p:.7g},{l:.7g}" for g, b, p, l in zip(genes, baseline.tolist(), predicted.tolist(), lfc.tolist())]
    return "\n".join(rows) + "\n"


def process_ligand(core: Any, settings: Dict[str, Any], bundle: Any, generator: Any, ligand: Dict[str, Any], folder: Path, emit: Emit) -> Dict[str, Any]:
    """Predict one molecule: build its prompt, sample `n_samples` answers, parse and decode each, average the predicted changes,
    score the readouts and write the files. Raises on failure (the caller writes `error.json`)."""
    import numpy as np                                          # noqa: PLC0415
    t0 = time.monotonic()
    name = ligand["name"]
    perturbation = core.drug_perturbation_text(name, ligand.get("smiles"), settings["concentration"], settings.get("concentration_unit", "uM"))
    prompt = core.build_prompt(perturbation, bundle.genes, bundle.ctrl_expr, bundle.baseline)
    up_wanted, down_wanted = settings.get("up_genes") or [], settings.get("down_genes") or []
    samples: List[Dict[str, Any]] = []
    expressions, lfcs = [], []
    for k in range(int(settings["n_samples"])):
        seed = core.derive_seed(settings.get("seed"), name, k)
        s0 = time.monotonic()
        text, info = generator.generate(prompt, seed, float(settings["temperature"]), int(settings["max_new_tokens"]), ligand=name, sample=k)
        up, down = core.parse_genes(text, bundle.gene_to_idx)
        stats = core.parse_stats(text, bundle.gene_to_idx)
        expr, lfc = core.reconstruct(up, down, bundle.genes, bundle.ctrl_expr, bundle.baseline, bundle.decoder, bundle.gene_to_idx)
        expressions.append(expr)
        lfcs.append(lfc)
        seconds = time.monotonic() - s0
        samples.append({"index": k, "seed": seed, "seconds": round(seconds, 2), "up": up, "down": down, "parse": stats,
                        "text_head": text[:300], "response_strength": core.response_strength(lfc), **info})
        emit("sample", ligand=name, sample=k, seconds=round(seconds, 2), n_up=len(up), n_down=len(down), new_tokens=info.get("new_tokens"), finish=info.get("finish"))
    usable = [s for s in samples if s["up"] or s["down"]]
    if not usable:
        heads = "; ".join(f"sample {s['index']}: {s['text_head'][:60]!r}" for s in samples[:2])
        raise core.DataError(f"none of the {len(samples)} sampled answers contained a gene of the {bundle.dataset} dataset ({heads})")
    expression = np.mean(np.stack([e.astype(np.float64) for e in expressions]), axis=0)
    mean_lfc = np.mean(np.stack([l.astype(np.float64) for l in lfcs]), axis=0)
    scores = core.readouts(mean_lfc, bundle.genes, up_wanted, down_wanted)
    scores.update({"n_up": sum(len(s["up"]) for s in samples) / len(samples), "n_down": sum(len(s["down"]) for s in samples) / len(samples),
                   "n_samples": len(samples), "n_empty_samples": len(samples) - len(usable)})
    folder.mkdir(parents=True, exist_ok=True)
    seconds = time.monotonic() - t0
    document = {"schema": core.RESPONSE_SCHEMA, "ligand": name, "smiles": ligand.get("smiles"), "dataset": bundle.dataset,
                "concentration": settings["concentration"], "concentration_unit": settings.get("concentration_unit", "uM"), "cell": bundle.cell,
                "model": {"repo": core.REPO, "revision": core.REVISION}, "precision": generator.precision, "stub": bool(generator.stub or bundle.synthetic),
                "generation": {"temperature": settings["temperature"], "max_new_tokens": settings["max_new_tokens"], "do_sample": True},
                "readout_lists": {"up_genes": up_wanted, "down_genes": down_wanted},
                "samples": samples, "readouts": scores, "seconds": round(seconds, 2), "prompt_chars": len(prompt)}
    if settings.get("save_expression", True):                  # the table first: the response file is what says the molecule is done
        write_atomic(folder / core.LFC_FILE, _csv_lines(bundle.genes, bundle.baseline.astype(np.float64), expression, mean_lfc))
    write_atomic(folder / core.RESPONSE_FILE, json.dumps(document, indent=1, allow_nan=False) + "\n")
    return {"seconds": seconds, "n_up": scores["n_up"], "n_down": scores["n_down"], "readouts": scores}


# ---- the batch -----------------------------------------------------------------------------------------------------------------------
DEFAULTS = {"concentration": 0.5, "concentration_unit": "uM", "cell_index": 0, "baseline_file": None, "readout": "response_strength",
            "up_genes": [], "down_genes": [], "temperature": 0.7, "max_new_tokens": 8192, "n_samples": 1, "seed": None,
            "precision": "auto", "max_gpu_memory_gb": None, "device": 0, "save_expression": True}


def prepare_environment(request: Dict[str, Any]) -> None:
    """Variables that must be set before torch is imported: the card to use, no network, a friendlier allocator."""
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
    if request.get("device") is not None and os.environ.get("LIGANDRY_CELLGEMMA_STUB") != "1":
        # A hosted worker has already isolated its one card by UUID.
        if os.environ.get("LIGANDRY_HOSTED") != "1" or not os.environ.get("CUDA_VISIBLE_DEVICES", "").startswith("GPU-"):
            os.environ["CUDA_VISIBLE_DEVICES"] = str(int(request["device"]))


def run(request: Dict[str, Any], workdir: Path, emit: Optional[Emit] = None, core: Any = None,
        generator_factory: Optional[Callable[[Any, Dict[str, Any], Any, Emit], Any]] = None) -> int:
    """Work through a request; returns the exit code. `generator_factory(core, settings, bundle, emit)` replaces the model (tests)."""
    emit = emit or Events()
    core = core or load_core()
    settings = {**DEFAULTS, **{k: v for k, v in request.items() if k != "ligands"}}
    ligands = request.get("ligands") or []
    stub = os.environ.get(core.STUB_ENV) == "1"
    try:
        if not ligands:
            raise core.RequestError("the request lists no molecules")
        if settings.get("dataset") not in core.SMALL_MOLECULE_DATASETS:
            raise core.RequestError(f"dataset {settings.get('dataset')!r} is not available: Ligandry builds small-molecule prompts for "
                                    f"{', '.join(core.SMALL_MOLECULE_DATASETS)}")
        if int(settings["n_samples"]) < 1:
            raise core.RequestError("n_samples must be 1 or more")
        if not float(settings["temperature"]) > 0:
            raise core.RequestError("temperature must be above zero")
        if int(settings["max_new_tokens"]) < 1:
            raise core.RequestError("max_new_tokens must be 1 or more")
        if not settings.get("model_dir"):
            raise core.RequestError("the request has no model_dir")
        model_dir = Path(settings["model_dir"])
        bundle = core.load_bundle(model_dir, settings["dataset"], int(settings["cell_index"] or 0), settings.get("baseline_file"), stub=stub)
        up_wanted, down_wanted = core.parse_gene_list(settings.get("up_genes")), core.parse_gene_list(settings.get("down_genes"))
        settings["up_genes"], settings["down_genes"] = up_wanted, down_wanted
        if settings.get("readout") == "signature" or up_wanted or down_wanted:
            import numpy as np                                 # noqa: PLC0415
            core.signature_score(np.zeros(len(bundle.genes)), bundle.genes, up_wanted, down_wanted)      # raises before any generation if the lists cannot be scored
        folders = core.ligand_dirnames([str(l["name"]) for l in ligands])
        if stub:
            generator: Any = StubGenerator(core, bundle.genes)
            emit("loaded", precision="stub", stub=True, synthetic_dataset=bundle.synthetic, seconds=0.0,
                 message="test mode: the answers are made up and are not predictions")
        elif generator_factory is not None:
            generator = generator_factory(core, settings, bundle, emit)
        else:
            emit("loading", dataset=settings["dataset"], genes=len(bundle.genes), cell=bundle.cell)
            generator = TorchGenerator(core, model_dir, str(settings["precision"]), settings.get("max_gpu_memory_gb"), emit)
    except (core.CellGemmaError, ValueError, TypeError, KeyError, OSError) as exc:
        emit("error", code=getattr(exc, "code", "E_CELLGEMMA_REQUEST"), message=str(exc))
        print(f"CellGemma worker stopped: {exc}", file=sys.stderr)
        return 2
    done = failed = 0
    for i, (ligand, folder_name) in enumerate(zip(ligands, folders)):
        name, folder = str(ligand["name"]), Path(workdir) / folder_name
        emit("ligand_start", ligand=name, index=i, total=len(ligands))
        t0 = time.monotonic()
        try:
            result = process_ligand(core, settings, bundle, generator, ligand, folder, emit)
            done += 1
            emit("ligand_done", ligand=name, index=i, seconds=round(result["seconds"], 2), n_up=result["n_up"], n_down=result["n_down"])
        except Exception as exc:                                # noqa: BLE001  one molecule must never stop the batch
            failed += 1
            folder.mkdir(parents=True, exist_ok=True)
            code = getattr(exc, "code", "E_CELLGEMMA_MOLECULE")
            tail = traceback.format_exc().strip().splitlines()[-6:]
            write_atomic(folder / core.ERROR_FILE, json.dumps({"schema": core.RESPONSE_SCHEMA, "ligand": name, "code": code, "error": str(exc),
                                                               "type": type(exc).__name__, "traceback_tail": tail,
                                                               "seconds": round(time.monotonic() - t0, 2)}, indent=1) + "\n")
            emit("ligand_error", ligand=name, index=i, code=code, error=str(exc), seconds=round(time.monotonic() - t0, 2))
            generator.recover()
    emit("done", done=done, failed=failed, total=len(ligands))
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--request", type=Path, required=True, help="request.json written by the adapter")
    parser.add_argument("--workdir", type=Path, required=True, help="folder that receives one subfolder per molecule")
    parser.add_argument("--model-dir", type=Path, help="the model folder; overrides `model_dir` of the request")
    args = parser.parse_args(argv)
    emit = Events()
    try:
        request = json.loads(args.request.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        emit("error", code="E_CELLGEMMA_REQUEST", message=f"the request cannot be read: {exc}")
        print(f"CellGemma worker stopped: the request cannot be read: {exc}", file=sys.stderr)
        return 2
    if args.model_dir:
        request["model_dir"] = str(args.model_dir)
    prepare_environment(request)
    args.workdir.mkdir(parents=True, exist_ok=True)
    try:
        return run(request, args.workdir, emit)
    except Exception as exc:                                    # noqa: BLE001  the model cannot be loaded, or something we did not foresee
        code = getattr(exc, "code", "E_CELLGEMMA_LOAD")
        emit("error", code=code, message=str(exc), traceback_tail=traceback.format_exc().strip().splitlines()[-6:])
        print(f"CellGemma worker stopped: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.path[:] = [p for p in sys.path if Path(p or ".").resolve() != HERE]    # this folder holds modules named base, health, rules...
    sys.exit(main())
