"""CellGemma (Google DeepMind): everything about it that needs neither a GPU nor torch.

CellGemma predicts how the gene expression of a human cell changes when the cell meets a perturbation. It works in two stages
(model card: https://huggingface.co/google/cellgemma-e4b). Stage 1 is a language model: given a text prompt that holds the
perturbation, the baseline cell as its 1,000 most expressed genes ("Source:") and the dataset-wide mean response as a ranked gene
list ("Mean Global prediction:"), it writes a ranked list of residual differentially expressed genes, `+GENE` for up and `-GENE`
for down. Stage 2 is the ExpressionDecoder, a small network of one dataset that turns that list and the baseline into predicted
expression and log-fold-change vectors for every gene.

This module holds the parts that are plain arithmetic and text: the prompt (byte for byte the card's template), the parser of the
model's answer, the decoder (in numpy, with the BatchNorm of its eval mode), the reconstruction, the readouts Ligandry scores
with, the reader of the decoder weights, the table of the files of the pinned model commit and the choice of numeric precision
for a given amount of graphics memory. Only `ligandry/engines/cellgemma_worker.py` imports torch and transformers, and only to
generate text. It loads this file by its path (it runs in the engine's own environment, where `ligandry` is not installed), so
this module imports nothing from the package and imports numpy only when a function that needs it runs.

Nothing here was run against the real weights: the decoder was compared with the card's torch class on the real decoder files, the
rest is checked against the card's code by hand-computed values (tests/test_cellgemma_core.py).
"""

from __future__ import annotations

import hashlib
import json
import math
import random
import re
import struct
import sys
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple, Union

REPO = "google/cellgemma-e4b"
REVISION = "6212145e0131d3744171739ea5232afc6aaa7c76"          # the immutable commit every download is pinned to
MODEL_VERSION = f"e4b-{REVISION[:7]}"                           # what the engine reports as its version: the model, not the packages
MODEL_CARD_URL = "https://huggingface.co/google/cellgemma-e4b"
PRODUCT_URL = "https://deepmind.google/models/gemma/cellgemma/"
LICENCE = "Apache-2.0"
STUB_ENV = "LIGANDRY_CELLGEMMA_STUB"                              # "1": the worker writes synthetic answers (tests, trying the pipeline)
TABLE_PATH = Path(__file__).resolve().parent / "reference" / "cellgemma_files.json"

# ---- the prompt (model card, "Getting Started" and "Best Practices": the template must not change) ----------------------------
PREAMBLE = (
    "Examine how the single-cell sample, captured in 'Source:', responds "
    "transcriptionally to the perturbation under the stated experimental "
    "conditions. You are given the dataset-wide average prediction in 'Mean "
    "Global prediction:' and you need to predict the residual from that mean "
    "to the true final expression."
)
TOP_K_GENES = 1000
TASK_ONE_HOT = [0.0] * 7 + [1.0]                                  # the "mean_global residual" task is the eighth slot
DECODER_BN_EPS = 1e-5                                             # torch's default for nn.BatchNorm1d, which the card's class uses
DECODER_MAX_EXP_ARG = 88.0
DEFAULT_TEMPERATURE = 0.7                                         # "matches the evaluation setup" (card)
DEFAULT_MAX_NEW_TOKENS = 8192
CONCENTRATION_UNITS = ("pM", "nM", "uM", "mM", "M")
DEFAULT_CONCENTRATION_UM = 0.5                                    # the card's own example

# ---- files of the response a worker writes for each molecule ---------------------------------------------------------------------
RESPONSE_FILE = "response.json"
LFC_FILE = "predicted_lfc.csv"
ERROR_FILE = "error.json"
REQUEST_FILE = "request.json"
RESPONSE_SCHEMA = 1
RESERVED_NAMES = frozenset({REQUEST_FILE, "worker.log", "events.log"})


class CellGemmaError(Exception):
    """Something CellGemma-specific went wrong; `code` is stable, the message says what to do."""

    code = "E_CELLGEMMA"


class RequestError(CellGemmaError):
    code = "E_CELLGEMMA_REQUEST"


class DataError(CellGemmaError):
    code = "E_CELLGEMMA_DATA"


class LoadError(CellGemmaError):
    code = "E_CELLGEMMA_LOAD"


def _np():
    try:
        import numpy
    except ImportError as exc:                                    # the launcher environment has it; a bare Python may not
        raise CellGemmaError("numpy is not installed in this Python environment: install it, or run the engine's own environment") from exc
    return numpy


# ---- the datasets ----------------------------------------------------------------------------------------------------------------
@dataclass(frozen=True)
class Dataset:
    id: str                    # the folder of its decoder and the key of its example cells
    kind: str                  # small_molecule | genetic | cytokine | clinical
    label: str
    assay: str


DATASETS: Dict[str, Dataset] = {d.id: d for d in (
    Dataset("tahoe", "small_molecule", "Tahoe-100M", "single-cell, cancer cell lines, many doses"),
    Dataset("l1000", "small_molecule", "LINCS L1000", "bulk, cancer cell lines"),
    Dataset("emeraldbay", "small_molecule", "EmeraldBay", "single-cell cancer pharmacology"),
    Dataset("sciplex", "small_molecule", "SciPlex 3", "single-cell, A549, K562 and MCF7 cells"),
    Dataset("hepg2", "genetic", "Nadig and Replogle, HepG2", "CRISPR interference, Perturb-seq"),
    Dataset("jurkat", "genetic", "Nadig and Replogle, Jurkat", "CRISPR interference, Perturb-seq"),
    Dataset("k562", "genetic", "Nadig and Replogle, K562", "CRISPR interference, Perturb-seq"),
    Dataset("rpe1", "genetic", "Nadig and Replogle, RPE1", "CRISPR interference, Perturb-seq"),
    Dataset("vcc", "genetic", "Virtual Cell Challenge", "CRISPR knockdown, embryonic stem cells"),
    Dataset("norman", "genetic", "Norman", "CRISPR activation, K562, single and paired genes"),
    Dataset("parse", "cytokine", "Parse 10M PBMC", "cytokine stimulation of blood cells"),
    Dataset("dong", "cytokine", "Dong PBMC", "cytokine stimulation of blood cells"),
    Dataset("tisch", "clinical", "TISCH2 clinical cohorts", "tumour microenvironment under clinical therapies"),
)}
SMALL_MOLECULE_DATASETS: Tuple[str, ...] = tuple(d.id for d in DATASETS.values() if d.kind == "small_molecule")
DEFAULT_DATASET = "tahoe"


# ---- perturbation text -----------------------------------------------------------------------------------------------------------
def format_concentration(value: Any) -> str:
    """`0.5` -> `0.5`, `10.0` -> `10`, `1e-05` -> `0.00001`: a plain decimal, as the training prompts wrote it."""
    try:
        number = Decimal(str(value))
    except InvalidOperation:
        raise RequestError(f"the concentration {value!r} is not a number") from None
    if not number.is_finite() or number <= 0:
        raise RequestError(f"the concentration must be a number above zero, not {value!r}")
    return format(number.normalize(), "f")


def _one_line(value: Any, what: str, allow_spaces: bool = True) -> str:
    text = "" if value is None else str(value).strip()
    if not text:
        raise RequestError(f"{what} is empty")
    if "\n" in text or "\r" in text:
        raise RequestError(f"{what} must be one line")
    if not allow_spaces and re.search(r"\s", text):
        raise RequestError(f"{what} must not contain spaces: {text[:40]!r}")
    return text


def drug_perturbation_text(name: str, smiles: str, concentration: Any = DEFAULT_CONCENTRATION_UM, unit: str = "uM") -> str:
    """The small-molecule block of the prompt: name, SMILES and a concentration with its unit (card, "Describing Perturbations")."""
    if unit not in CONCENTRATION_UNITS:
        raise RequestError(f"the concentration unit must be one of {', '.join(CONCENTRATION_UNITS)}, not {unit!r}")
    return (f"Drug name: {_one_line(name, 'the molecule name')}\n"
            f"Drug SMILES: {_one_line(smiles, 'the SMILES', allow_spaces=False)}\n"
            f"Concentration: {format_concentration(concentration)} {unit}")


def _not_built(kind: str) -> NotImplementedError:
    return NotImplementedError(f"CellGemma {kind} prompts are not built in Ligandry yet: only small molecules are supported "
                               f"(datasets {', '.join(SMALL_MOLECULE_DATASETS)}). The model card describes the format; the decoders "
                               "of the other datasets are not installed by the component either.")


def genetic_perturbation_text(*_args: Any, **_kwargs: Any) -> str:
    """`Gene knockdown: <knowledge-graph sentence>`, one entry per gene for a combination (card): not built yet."""
    raise _not_built("gene knockdown")


def cytokine_perturbation_text(*_args: Any, **_kwargs: Any) -> str:
    """The cytokine's gene name followed by its knowledge-graph sentence (card): not built yet."""
    raise _not_built("cytokine")


def clinical_perturbation_text(*_args: Any, **_kwargs: Any) -> str:
    """A plain-text treatment name (card): not built yet."""
    raise _not_built("clinical treatment")


# ---- genes in, genes out ---------------------------------------------------------------------------------------------------------
def top_genes(values: Sequence[float], genes: Sequence[str], k: int = TOP_K_GENES) -> str:
    """The `k` genes with the highest value above zero, highest first, joined by single spaces (card: `top_genes`).

    The card ranks with `np.argsort(v)[::-1]`, whose order among equal values is not defined; here equal values keep the later
    gene first, which is exactly numpy's *stable* argsort reversed, so the prompt is the same on every machine."""
    numbers = values.tolist() if hasattr(values, "tolist") else list(values)
    ranked = [i for i, v in enumerate(numbers) if v > 0]                # NaN is never above zero
    ranked.sort(key=lambda i: (numbers[i], i), reverse=True)
    return " ".join(genes[i] for i in ranked[:k])


def build_prompt(perturbation_text: str, genes: Sequence[str], ctrl_expr: Sequence[float], baseline: Sequence[float]) -> str:
    """The user turn: preamble, perturbation, `Source:` (the cell), `Mean Global prediction:` (its baseline), `Target: `."""
    return (f"{PREAMBLE}\n\n{perturbation_text}\n\n"
            f"Source: {top_genes(ctrl_expr, genes)}\n\n"
            f"Mean Global prediction: {top_genes(baseline, genes)}\n"
            "Target: ")


def chat_text(prompt: str) -> str:
    """The Gemma 4 turn format around the prompt; tokenise it with `add_special_tokens=False` so `<bos>` is not added twice."""
    return f"<bos><|turn>user\n{prompt}<turn|>\n<|turn>model\n"


def parse_genes(text: str, gene_to_idx: Mapping[str, int]) -> Tuple[List[str], List[str]]:
    """The known upregulated and downregulated genes of the model's answer, in the order written (the rank matters)."""
    tokens = text.split()
    up = [t[1:].upper() for t in tokens if t.startswith("+")]
    down = [t[1:].upper() for t in tokens if t.startswith("-")]
    return [g for g in up if g in gene_to_idx], [g for g in down if g in gene_to_idx]


def parse_stats(text: str, gene_to_idx: Mapping[str, int]) -> Dict[str, int]:
    """How much of the answer was usable: signed tokens, those kept, those dropped because the dataset has no such gene."""
    tokens = text.split()
    signed = [t for t in tokens if t[:1] in ("+", "-")]
    up, down = parse_genes(text, gene_to_idx)
    return {"tokens": len(tokens), "signed": len(signed), "kept_up": len(up), "kept_down": len(down),
            "unknown": len(signed) - len(up) - len(down)}


def parse_gene_list(text: Any) -> List[str]:
    """A list of HGNC symbols typed or pasted by a person: separated by commas, semicolons or spaces; upper case, no repeats."""
    if text is None:
        return []
    items = text if isinstance(text, (list, tuple)) else re.split(r"[,;\s]+", str(text))
    return list(dict.fromkeys(str(g).strip().upper() for g in items if str(g).strip()))


# ---- safetensors, read without the safetensors package -----------------------------------------------------------------------------
_ST_DTYPES = {"F64": "<f8", "F32": "<f4", "F16": "<f2", "I64": "<i8", "I32": "<i4", "I16": "<i2", "I8": "i1", "U8": "u1",
              "U16": "<u2", "U32": "<u4", "U64": "<u8", "BOOL": "?"}
_ST_NAMES = {"float64": "F64", "float32": "F32", "float16": "F16", "int64": "I64", "int32": "I32", "int16": "I16", "int8": "I8",
             "uint8": "U8", "uint16": "U16", "uint32": "U32", "uint64": "U64", "bool": "BOOL"}
MAX_SAFETENSORS_READ = 256 * 1024 * 1024                          # this reader is for decoders (12 KB); the weight shards go through transformers


def read_safetensors(path: Union[str, Path]) -> Dict[str, Any]:
    """A `.safetensors` file as `{name: numpy array}` (BF16 becomes float32). The layout is: an 8-byte little-endian length, a
    JSON header of dtype, shape and byte offsets, then the bytes. Everything is checked; a damaged file raises `DataError`."""
    np = _np()
    path = Path(path)
    size = path.stat().st_size
    if size > MAX_SAFETENSORS_READ:
        raise DataError(f"{path.name} is {size:,} bytes: this reader is for the small decoder files only")
    data = path.read_bytes()
    if len(data) < 8:
        raise DataError(f"{path.name} is too short to be a safetensors file")
    (header_len,) = struct.unpack("<Q", data[:8])
    if header_len > len(data) - 8 or header_len > 100_000_000:
        raise DataError(f"{path.name}: the header says {header_len:,} bytes but the file has {len(data) - 8:,} after it")
    try:
        header = json.loads(data[8:8 + header_len].decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise DataError(f"{path.name}: the header is not JSON ({exc})") from None
    body, base = len(data) - 8 - header_len, 8 + header_len
    tensors: Dict[str, Any] = {}
    for name, meta in header.items():
        if name == "__metadata__":
            continue
        try:
            dtype, shape, (begin, end) = meta["dtype"], [int(n) for n in meta["shape"]], [int(n) for n in meta["data_offsets"]]
        except (KeyError, TypeError, ValueError):
            raise DataError(f"{path.name}: the entry {name!r} is malformed") from None
        if not 0 <= begin <= end <= body:
            raise DataError(f"{path.name}: {name!r} points outside the file")
        count = 1
        for n in shape:
            count *= n
        if dtype == "BF16":
            if end - begin != count * 2:
                raise DataError(f"{path.name}: {name!r} has {end - begin} bytes for shape {shape}")
            raw = np.frombuffer(data, dtype="<u2", count=count, offset=base + begin).astype(np.uint32) << 16
            tensors[name] = raw.view(np.float32).reshape(shape).copy()
            continue
        if dtype not in _ST_DTYPES:
            raise DataError(f"{path.name}: {name!r} has the unsupported type {dtype}")
        npdtype = np.dtype(_ST_DTYPES[dtype])
        if end - begin != count * npdtype.itemsize:
            raise DataError(f"{path.name}: {name!r} has {end - begin} bytes for shape {shape} of {dtype}")
        tensors[name] = np.frombuffer(data, dtype=npdtype, count=count, offset=base + begin).reshape(shape).copy()
    return tensors


def write_safetensors(path: Union[str, Path], tensors: Mapping[str, Any]) -> None:
    """Write arrays in the same layout (used for the synthetic decoder of the test mode and by the tests)."""
    np = _np()
    header: Dict[str, Any] = {}
    chunks: List[bytes] = []
    offset = 0
    for name in sorted(tensors):
        arr = np.asarray(tensors[name])                          # (ascontiguousarray would turn a 0-d tensor into a 1-d one)
        kind = _ST_NAMES.get(str(arr.dtype))
        if kind is None:
            raise DataError(f"cannot write {name!r}: unsupported dtype {arr.dtype}")
        raw = arr.astype(arr.dtype.newbyteorder("<"), copy=False).tobytes()
        header[name] = {"dtype": kind, "shape": list(arr.shape), "data_offsets": [offset, offset + len(raw)]}
        chunks.append(raw)
        offset += len(raw)
    blob = json.dumps(header, separators=(",", ":")).encode("utf-8")
    blob += b" " * (-len(blob) % 8)
    Path(path).write_bytes(struct.pack("<Q", len(blob)) + blob + b"".join(chunks))


# ---- the ExpressionDecoder in numpy ------------------------------------------------------------------------------------------------
class ExpressionDecoder:
    """The card's `ExpressionDecoder` forward pass: BatchNorm1d (eval) over `[features, control]`, Linear + ReLU per hidden layer,
    a last Linear to one number `x`, and the ELU-like output that keeps `baseline + delta` above zero. float32 throughout, as torch."""

    def __init__(self, bn: Mapping[str, Any], layers: Sequence[Tuple[Any, Any]], input_dim: int,
                 max_exp_arg: float = DECODER_MAX_EXP_ARG, bn_eps: float = DECODER_BN_EPS) -> None:
        np = _np()
        f32 = np.float32
        self.input_dim = int(input_dim)
        self.max_exp_arg = f32(max_exp_arg)
        self.bn_eps = f32(bn_eps)
        self.bn_weight, self.bn_bias = np.asarray(bn["weight"], dtype=f32), np.asarray(bn["bias"], dtype=f32)
        self.bn_mean, self.bn_var = np.asarray(bn["running_mean"], dtype=f32), np.asarray(bn["running_var"], dtype=f32)
        self.layers = [(np.asarray(w, dtype=f32), np.asarray(b, dtype=f32)) for w, b in layers]
        width = self.input_dim + 1
        for arr in (self.bn_weight, self.bn_bias, self.bn_mean, self.bn_var):
            if arr.shape != (width,):
                raise DataError(f"the decoder's BatchNorm has {arr.shape} values, expected ({width},)")
        for i, (w, b) in enumerate(self.layers):
            if w.ndim != 2 or w.shape[1] != width or b.shape != (w.shape[0],):
                raise DataError(f"decoder layer {i} has weights {w.shape} and bias {b.shape}, expected (n, {width})")
            width = w.shape[0]
        if width != 1:
            raise DataError(f"the decoder ends in {width} outputs, expected 1")

    def __call__(self, features: Any, control_expression: Any) -> Any:
        """`features` is (n, input_dim); `control_expression` is (n,). Returns the (n,) change in expression."""
        np = _np()
        f32 = np.float32
        feats = np.asarray(features, dtype=f32)
        ctrl = np.asarray(control_expression, dtype=f32).reshape(-1, 1)
        if feats.ndim != 2 or feats.shape[1] != self.input_dim or feats.shape[0] != ctrl.shape[0]:
            raise DataError(f"decoder input has {feats.shape} features and {ctrl.shape} controls, expected (n, {self.input_dim}) and (n, 1)")
        with np.errstate(over="ignore", divide="ignore", invalid="ignore"):
            x = np.concatenate([feats, ctrl], axis=1)
            x = (x - self.bn_mean) / np.sqrt(self.bn_var + self.bn_eps) * self.bn_weight + self.bn_bias
            for i, (w, b) in enumerate(self.layers):
                x = x @ w.T + b
                if i < len(self.layers) - 1:
                    x = np.maximum(x, f32(0.0))
            eps = f32(1e-6)
            ctrl_safe = ctrl - np.where(x >= 0, eps, -eps)
            exp_term = np.minimum(x / ctrl_safe, self.max_exp_arg)
            neg_delta = ctrl_safe * (np.exp(exp_term) - f32(1.0))
            out = np.where(x > 0, x, neg_delta) + eps
        return out.reshape(-1).astype(f32)


def decoder_from_state(state: Mapping[str, Any], input_dim: int, hidden_dims: Sequence[int]) -> ExpressionDecoder:
    """Build the decoder from a torch state dict read as numpy arrays. `bn0.*` and `mlp.0.*` are the same module saved under two
    names; the Linear layers are `mlp.1`, `mlp.3`, ... (a ReLU sits at every even index after the BatchNorm)."""
    prefix = "bn0." if "bn0.weight" in state else "mlp.0."
    try:
        bn = {k: state[prefix + k] for k in ("weight", "bias", "running_mean", "running_var")}
    except KeyError as exc:
        raise DataError(f"the decoder has no BatchNorm entry {exc.args[0]!r}") from None
    indices = sorted(int(m.group(1)) for k in state for m in [re.fullmatch(r"mlp\.(\d+)\.weight", k)]
                     if m and getattr(state[k], "ndim", 0) == 2)
    if len(indices) != len(hidden_dims) + 1:
        raise DataError(f"the decoder has {len(indices)} Linear layers, its config says {len(hidden_dims)} hidden layers (+1 output)")
    layers = []
    for n in indices:
        if f"mlp.{n}.bias" not in state:
            raise DataError(f"the decoder has no bias for mlp.{n}")
        layers.append((state[f"mlp.{n}.weight"], state[f"mlp.{n}.bias"]))
    expected = list(hidden_dims) + [1]
    if [w.shape[0] for w, _ in layers] != expected:
        raise DataError(f"the decoder's layer widths {[w.shape[0] for w, _ in layers]} do not match its config {expected}")
    return ExpressionDecoder(bn, layers, input_dim)


def load_decoder(model_dir: Union[str, Path], dataset: str) -> ExpressionDecoder:
    folder = Path(model_dir) / "decoders" / dataset
    try:
        config = json.loads((folder / "config.json").read_text(encoding="utf-8"))
        input_dim, hidden = int(config["input_dim"]), [int(h) for h in config["hidden_dims"]]
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise DataError(f"the decoder settings of {dataset!r} cannot be read from {folder / 'config.json'}: {exc}") from None
    try:
        state = read_safetensors(folder / "model.safetensors")
    except OSError as exc:
        raise DataError(f"the decoder weights of {dataset!r} cannot be read: {exc}") from None
    return decoder_from_state(state, input_dim, hidden)


def synthetic_decoder_state(input_dim: int = 12, hidden_dims: Sequence[int] = (32, 32, 32)) -> Dict[str, Any]:
    """A decoder built by hand, not trained, in the layout of the real ones. For an upregulated gene it outputs a positive
    change that shrinks slowly with rank, for a downregulated gene a negative one bounded by the baseline, so the test mode
    produces values of the right sign. It is used only when the real files are absent and the test mode is on."""
    np = _np()
    f32 = np.float32
    width = input_dim + 1
    state: Dict[str, Any] = {}
    for prefix in ("bn0.", "mlp.0."):
        state[prefix + "weight"], state[prefix + "bias"] = np.ones(width, f32), np.zeros(width, f32)
        state[prefix + "running_mean"], state[prefix + "running_var"] = np.zeros(width, f32), np.ones(width, f32)
        state[prefix + "num_batches_tracked"] = np.array(0, dtype=np.int64)
    previous, index = width, 1
    dims = list(hidden_dims) + [1]
    for step, size in enumerate(dims):
        w, b = np.zeros((size, previous), f32), np.zeros(size, f32)
        if step == 0:
            w[0, 0] = 1.0                    # is_up
            w[1, 0], b[1] = -1.0, 1.0        # 1 - is_up
            w[2, 1] = 0.01                   # rank
        elif step < len(dims) - 1:
            for k in range(min(3, size, previous)):
                w[k, k] = 1.0                # pass the three signals through
        else:
            w[0, 0], w[0, 1], w[0, 2] = 0.5, -0.5, -0.002
        state[f"mlp.{index}.weight"], state[f"mlp.{index}.bias"] = w, b
        previous, index = size, index + 2
    return state


def reconstruct(up: Sequence[str], down: Sequence[str], genes: Sequence[str], ctrl_expr: Any, baseline: Any,
                decoder: ExpressionDecoder, gene_to_idx: Optional[Mapping[str, int]] = None) -> Tuple[Any, Any]:
    """`(predicted_expression, predicted_lfc)` as the card's `reconstruct`: every listed gene gets a change from the decoder given
    its direction, its rank and the two list lengths; all other genes keep the baseline. A gene listed twice keeps its last value."""
    np = _np()
    index = gene_to_idx if gene_to_idx is not None else {g: i for i, g in enumerate(genes)}
    baseline, ctrl_expr = np.asarray(baseline, dtype=np.float32), np.asarray(ctrl_expr, dtype=np.float32)
    residual = np.zeros_like(baseline)
    if up or down:
        feats: List[List[float]] = []
        ctrl_values: List[float] = []
        idxs: List[int] = []
        for is_up, listed in ((1.0, up), (0.0, down)):
            for rank, gene in enumerate(listed):
                i = index[gene]
                feats.append([is_up, float(rank), float(len(up)), float(len(down))] + TASK_ONE_HOT)
                ctrl_values.append(baseline[i])
                idxs.append(i)
        deltas = decoder(np.asarray(feats, dtype=np.float32), np.asarray(ctrl_values, dtype=np.float32))
        residual[idxs] = deltas.reshape(-1)
    predicted = baseline + residual
    return predicted, predicted - ctrl_expr


# ---- readouts ----------------------------------------------------------------------------------------------------------------------
def response_strength(lfc: Any) -> float:
    """The root mean square of the predicted log-fold change over every gene: how strongly the cell is predicted to respond, in
    either direction. It says nothing about which genes move."""
    np = _np()
    arr = np.asarray(lfc, dtype=np.float64)
    if arr.size == 0:
        raise DataError("there is no predicted change to score")
    return float(math.sqrt(float(np.mean(arr * arr))))


def signature_score(lfc: Any, genes: Sequence[str], up_genes: Sequence[str], down_genes: Sequence[str]) -> float:
    """Mean predicted change of the wanted-up genes minus mean predicted change of the wanted-down genes. With one list only, the
    other term is left out (so a down-only signature scores the negated mean). Higher means a closer match to the signature."""
    np = _np()
    if not up_genes and not down_genes:
        raise RequestError("a signature needs at least one gene in the up list or the down list")
    at = {g: i for i, g in enumerate(genes)}
    arr = np.asarray(lfc, dtype=np.float64)

    def mean_of(wanted: Sequence[str], what: str) -> float:
        found = [at[g] for g in wanted if g in at]
        if not found:
            raise RequestError(f"none of the {what} genes ({', '.join(list(wanted)[:5])}) is in this dataset's gene list")
        return float(np.mean(arr[found]))

    up_mean = mean_of(up_genes, "up") if up_genes else 0.0
    down_mean = mean_of(down_genes, "down") if down_genes else 0.0
    return up_mean - down_mean


def readouts(lfc: Any, genes: Sequence[str], up_genes: Sequence[str] = (), down_genes: Sequence[str] = ()) -> Dict[str, Optional[float]]:
    return {"response_strength": response_strength(lfc),
            "signature_score": signature_score(lfc, genes, up_genes, down_genes) if (up_genes or down_genes) else None}


# ---- the baseline cell -------------------------------------------------------------------------------------------------------------
@dataclass
class DatasetBundle:
    """Everything one dataset contributes to a prediction: its genes, one baseline cell, its mean response and its decoder."""
    dataset: str
    genes: List[str]
    gene_to_idx: Dict[str, int]
    ctrl_expr: Any
    baseline: Any
    decoder: ExpressionDecoder
    cell: Dict[str, Any] = field(default_factory=dict)          # where the baseline came from, for the record
    synthetic: bool = False


def read_controls(path: Union[str, Path], dataset: str) -> Tuple[List[str], List[Any]]:
    """The gene list (upper case) and the expression vectors of the control cells of one dataset in `controls_sample.json`."""
    try:
        document = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise DataError(f"the example control cells cannot be read from {path}: {exc}") from None
    section = document.get(dataset) if isinstance(document, dict) else None
    if section is None and isinstance(document, dict):
        section = next((v for k, v in document.items() if str(k).lower() == dataset.lower()), None)
    if not isinstance(section, dict) or "genes" not in section or "cells" not in section:
        known = ", ".join(sorted(str(k) for k in document)) if isinstance(document, dict) else "none"
        raise DataError(f"{Path(path).name} has no example cells for the dataset {dataset!r} (it holds: {known})")
    genes = [str(g).upper() for g in section["genes"]]
    cells = []
    listed = section["cells"]
    for i, cell in enumerate(list(listed.values()) if isinstance(listed, dict) else listed):
        values = cell.get("expression") if isinstance(cell, dict) else cell
        if not isinstance(values, list) or len(values) != len(genes):
            raise DataError(f"example cell {i} of {dataset!r} has {len(values) if isinstance(values, list) else 'no'} values for {len(genes)} genes")
        cells.append(values)
    if not cells:
        raise DataError(f"{Path(path).name} holds no example cells for {dataset!r}")
    return genes, cells


def read_mean_deltas(path: Union[str, Path]) -> Dict[str, float]:
    try:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        return {str(k).upper(): float(v) for k, v in raw.items()}
    except (OSError, ValueError, AttributeError) as exc:
        raise DataError(f"the mean response cannot be read from {path}: {exc}") from None


def read_baseline_csv(path: Union[str, Path], genes: Sequence[str]) -> Tuple[Any, Dict[str, Any]]:
    """A baseline of the person's own: a CSV or TSV of `gene,expression` (a header is optional) holding log1p of library-size
    normalised values. Genes are upper-cased; genes the dataset does not know are ignored, genes the file lacks get zero."""
    np = _np()
    try:
        text = Path(path).read_text(encoding="utf-8-sig")
    except OSError as exc:
        raise DataError(f"the baseline file cannot be read: {exc}") from None
    at = {g: i for i, g in enumerate(genes)}
    values = np.zeros(len(genes), dtype=np.float32)
    seen: Dict[str, int] = {}
    ignored = 0
    for n, line in enumerate(text.splitlines(), start=1):
        if not line.strip():
            continue
        parts = [p.strip() for p in re.split(r"[,\t;]", line)]
        if len(parts) < 2:
            raise DataError(f"baseline file line {n}: expected 'gene,expression', got {line[:40]!r}")
        try:
            value = float(parts[1])
        except ValueError:
            if n == 1:
                continue                                         # the header
            raise DataError(f"baseline file line {n}: {parts[1]!r} is not a number") from None
        gene = parts[0].upper()
        if not math.isfinite(value) or value < 0:
            raise DataError(f"baseline file line {n}: {gene} has {parts[1]}; expression must be a finite number from zero up (log1p of normalised counts)")
        if gene in seen:
            raise DataError(f"baseline file line {n}: {gene} appears twice (first on line {seen[gene]})")
        seen[gene] = n
        if gene in at:
            values[at[gene]] = value
        else:
            ignored += 1
    matched = sum(1 for g in seen if g in at)
    if matched == 0:
        raise DataError("none of the genes in the baseline file is in this dataset's gene list: use HGNC symbols such as TP53")
    return values, {"genes_in_file": len(seen), "genes_matched": matched, "genes_ignored": ignored, "genes_in_dataset": len(genes)}


def _synthetic_cell(dataset: str, n_genes: int = 300) -> Tuple[List[str], Any, Dict[str, float]]:
    np = _np()
    rng = random.Random(f"cellgemma-synthetic/{dataset}")
    genes = [f"GENE{i:04d}" for i in range(1, n_genes + 1)]
    expression = np.array([0.0 if rng.random() < 0.15 else rng.uniform(0.05, 6.0) for _ in genes], dtype=np.float32)
    mean = {g: rng.uniform(-0.05, 0.05) for g in genes}
    return genes, expression, mean


def load_bundle(model_dir: Union[str, Path], dataset: str, cell_index: int = 0, baseline_file: Optional[Union[str, Path]] = None,
                stub: bool = False) -> DatasetBundle:
    """One dataset's genes, baseline and decoder from the model folder. With `stub` and missing files a synthetic dataset is made
    instead (marked `synthetic`), so the test mode runs without the model; a real run never falls back."""
    np = _np()
    model_dir = Path(model_dir)
    if dataset not in DATASETS:
        raise RequestError(f"unknown dataset {dataset!r}; the datasets are {', '.join(DATASETS)}")
    folder = model_dir / "decoders" / dataset
    controls_path = model_dir / "controls_sample.json"
    have = controls_path.is_file() and (folder / "mean_delta_global.json").is_file() and (folder / "model.safetensors").is_file()
    if stub and not have:
        genes, ctrl, mean = _synthetic_cell(dataset)
        decoder = decoder_from_state(synthetic_decoder_state(), 12, (32, 32, 32))
        cell = {"source": "synthetic", "index": 0, "label": "synthetic test cell"}
        if baseline_file:
            ctrl, extra = read_baseline_csv(baseline_file, genes)
            cell = {"source": "baseline_file", "file": Path(baseline_file).name, **extra}
        mean_vec = np.array([mean[g] for g in genes], dtype=np.float32)
        return DatasetBundle(dataset, genes, {g: i for i, g in enumerate(genes)}, ctrl, np.maximum(0.0, ctrl + mean_vec), decoder, cell, True)
    genes, cells = read_controls(controls_path, dataset)
    mean_deltas = read_mean_deltas(folder / "mean_delta_global.json")
    missing = [g for g in genes if g not in mean_deltas]
    if missing:
        raise DataError(f"{len(missing)} genes of the {dataset} example cells have no mean response (first: {', '.join(missing[:5])})")
    if baseline_file:
        ctrl, extra = read_baseline_csv(baseline_file, genes)
        cell = {"source": "baseline_file", "file": Path(baseline_file).name, **extra}
    else:
        if not isinstance(cell_index, int) or isinstance(cell_index, bool) or not 0 <= cell_index < len(cells):
            raise RequestError(f"cell_index {cell_index!r} is not available: the {dataset} sample holds {len(cells)} control cells (0 to {len(cells) - 1})")
        ctrl = np.array(cells[cell_index], dtype=np.float32)
        cell = {"source": "controls_sample", "index": cell_index, "cells_available": len(cells)}
    mean_vec = np.array([mean_deltas[g] for g in genes], dtype=np.float32)
    baseline = np.maximum(0.0, ctrl + mean_vec)
    if not (baseline > 0).any():
        raise DataError("the baseline cell has no expressed gene: the prompt would be empty")
    cell["genes"] = len(genes)
    return DatasetBundle(dataset, genes, {g: i for i, g in enumerate(genes)}, ctrl, baseline, load_decoder(model_dir, dataset), cell, False)


# ---- the files of the pinned commit -------------------------------------------------------------------------------------------------
@dataclass(frozen=True)
class FileEntry:
    path: str
    size: int
    sha256: str
    role: str                  # model | controls | kg | decoder
    dataset: Optional[str] = None


@lru_cache(maxsize=1)
def load_table(path: Optional[str] = None) -> Dict[str, Any]:
    return json.loads(Path(path or TABLE_PATH).read_text(encoding="utf-8"))


def expected_files(datasets: Iterable[str] = SMALL_MOLECULE_DATASETS, table: Optional[Mapping[str, Any]] = None) -> List[FileEntry]:
    """The files a working install holds: the model, the example cells, the decoder of each dataset (and the gene sentences when
    a genetic or cytokine dataset is wanted). The default is what the component installs today."""
    table = table if table is not None else load_table()
    wanted = list(datasets)
    needs_sentences = any(DATASETS[d].kind in ("genetic", "cytokine") for d in wanted if d in DATASETS)
    out = []
    for f in table["files"]:
        role = f["role"]
        if role == "decoder" and f.get("dataset") not in wanted:
            continue
        if role == "kg" and not needs_sentences:
            continue
        out.append(FileEntry(f["path"], int(f["size"]), f["sha256"], role, f.get("dataset")))
    return out


def check_model_dir(model_dir: Union[str, Path], files: Optional[Sequence[FileEntry]] = None) -> List[str]:
    """What is wrong with a model folder: a line per missing file or file of the wrong size (the sizes were read from the Hub)."""
    root = Path(model_dir)
    problems: List[str] = []
    for f in files if files is not None else expected_files():
        try:
            size = (root / f.path).stat().st_size
        except OSError:
            problems.append(f"missing: {f.path}")
            continue
        if size != f.size:
            problems.append(f"wrong size: {f.path} ({size:,} bytes, expected {f.size:,})")
    return problems


def summarize_problems(problems: Sequence[str], limit: int = 3) -> str:
    shown = "; ".join(problems[:limit])
    return shown + (f" (and {len(problems) - limit} more)" if len(problems) > limit else "")


# ---- names, seeds -------------------------------------------------------------------------------------------------------------------
def safe_component(name: str) -> str:
    text = re.sub(r"[^A-Za-z0-9._-]+", "_", str(name)).strip("._")
    return text[:80] or "molecule"


def ligand_dirnames(names: Sequence[str]) -> List[str]:
    """One folder name per molecule, in order: a file-safe form of the name, made unique (case-insensitively) with its position.
    The adapter and the worker both call this, so each finds the other's files."""
    used = {n.lower() for n in RESERVED_NAMES}
    out = []
    for i, name in enumerate(names):
        base = safe_component(name)
        candidate = base if base.lower() not in used else f"{base}-{i}"
        while candidate.lower() in used:
            candidate += "_"
        used.add(candidate.lower())
        out.append(candidate)
    return out


def derive_seed(base: Optional[int], ligand: str, sample: int) -> int:
    """The random seed of one sampled generation: a pure function of the run's seed, the molecule and the sample number."""
    digest = hashlib.sha256(f"{0 if base is None else int(base)}|{ligand}|{sample}".encode("utf-8")).digest()
    return int.from_bytes(digest[:8], "big") & ((1 << 63) - 1)


def stub_generate(ligand: str, genes: Sequence[str], seed: int, sample: int = 0, max_tokens: int = DEFAULT_MAX_NEW_TOKENS) -> str:
    """A made-up answer in the model's format, from the molecule's name and the gene list: ranked `+GENE` and `-GENE` tokens, mixed,
    a few of them genes the dataset does not have (as a real answer sometimes does). Deterministic. Not a prediction."""
    rng = random.Random(derive_seed(0, ligand, sample) ^ (seed & 0xFFFFFFFF))
    pool = list(genes)
    rng.shuffle(pool)
    n_up = min(len(pool) // 3, rng.randint(12, 40))
    n_down = min(len(pool) // 4, rng.randint(8, 30))
    tokens = [f"+{g}" for g in pool[:n_up]] + [f"-{g}" for g in pool[n_up:n_up + n_down]]
    rng.shuffle(tokens)
    tokens.insert(rng.randrange(len(tokens) + 1), "+NOTAGENE")
    return " ".join(tokens[:max(1, max_tokens)])


# ---- precision and memory ------------------------------------------------------------------------------------------------------------
GIB = 1024 ** 3
MODEL_BYTES_TOTAL = 15_461_062_740            # model.safetensors.index.json: metadata.total_size
PLE_BYTES = 282_240 * (42 * 256) * 2          # embed_tokens_per_layer: vocabulary x (layers x 256) in bf16; it is the whole second shard
EMBED_BYTES = 282_240 * 2_560 * 2             # embed_tokens, tied with the output layer: used at every step, so it stays on the card
BODY_BYTES = MODEL_BYTES_TOTAL - PLE_BYTES - EMBED_BYTES      # the 42 decoder layers
RUNTIME_GIB = 1.0                             # CUDA context, a key-value cache of about 10,000 tokens (0.3 GiB) and activations
BF16_MIN_FREE_GIB = 18.0                      # the whole model in bf16 on the card, with margin (it needs about 15.4)
QUANT_FACTOR = {"bf16": 1.0, "8bit": 0.5 * 1.02, "4bit": 0.25 * 1.06}     # bytes per bf16 byte of the layers once their Linear modules are quantised
PRECISIONS = ("auto", "bf16", "8bit", "4bit")


@dataclass(frozen=True)
class PrecisionPlan:
    name: str                                 # bf16 | 8bit | 4bit
    placement: str                            # gpu: all on the card | split: per-layer embeddings on the processor | offload: layers spill to RAM too
    ple_on_cpu: bool
    estimated_gpu_gib: float
    free_gib: float
    reasons: Tuple[str, ...]
    max_memory_gib: Optional[float] = None    # the card's budget for weights when layers may spill to RAM

    def describe(self) -> str:
        where = {"gpu": "all on the graphics card", "split": "per-layer embedding tables on the processor, the rest on the card",
                 "offload": "per-layer embedding tables and some layers on the processor"}[self.placement]
        return f"{self.name} ({where}): {' '.join(self.reasons)}"


def estimate_gpu_gib(precision: str, ple_on_cpu: bool) -> float:
    """Graphics memory in GiB the weights and the generation need. An estimate from the checkpoint's sizes, not a measurement."""
    ple = 0.0 if ple_on_cpu else PLE_BYTES / GIB
    return round(EMBED_BYTES / GIB + BODY_BYTES / GIB * QUANT_FACTOR[precision] + ple + RUNTIME_GIB, 1)


def plan_precision(requested: str, free_gib: Optional[float], has_bitsandbytes: bool, max_gpu_gib: Optional[float] = None) -> PrecisionPlan:
    """Choose how to load the model. `auto` is the whole model in bf16 when 18 GiB or more of graphics memory is free, else 4-bit
    NF4 through bitsandbytes with the per-layer embedding tables on the processor, else bf16 with layers spilled to RAM (slow).
    An explicit choice is honoured or refused with the numbers; nothing is silently downgraded."""
    if requested not in PRECISIONS:
        raise RequestError(f"precision must be one of {', '.join(PRECISIONS)}, not {requested!r}")
    if free_gib is None:
        raise LoadError("no CUDA graphics card was found. CellGemma needs one: on a processor alone a single molecule would take hours.")
    usable = float(free_gib) if max_gpu_gib is None else min(float(free_gib), float(max_gpu_gib))
    capped = f", capped at {max_gpu_gib:g} GiB by you" if max_gpu_gib is not None and max_gpu_gib < free_gib else ""
    free_text = f"{usable:.1f} GiB of graphics memory are usable{capped}"

    def quantised(name: str, why: str) -> PrecisionPlan:
        if not has_bitsandbytes:
            raise LoadError(f"precision {name} needs bitsandbytes, which is not installed in the CellGemma environment: reinstall the "
                            "component from Setup, or choose bf16 (slow on a small card).")
        on_card = estimate_gpu_gib(name, ple_on_cpu=False)
        split = estimate_gpu_gib(name, ple_on_cpu=True)
        if usable >= on_card:
            return PrecisionPlan(name, "gpu", False, on_card, usable, (f"{free_text}; {name} needs about {on_card} GiB. {why}",))
        if usable >= split:
            return PrecisionPlan(name, "split", True, split, usable,
                                 (f"{free_text}; {name} with the per-layer embedding tables on the processor needs about {split} GiB. {why}",))
        raise LoadError(f"{free_text}, but {name} needs about {split} GiB even with the per-layer embedding tables on the processor. "
                        "Close other programs that use the graphics card, free memory, or use a bigger card.")

    if requested in ("8bit", "4bit"):
        return quantised(requested, f"You asked for {requested}.")
    full = estimate_gpu_gib("bf16", ple_on_cpu=False)
    if usable >= BF16_MIN_FREE_GIB:
        return PrecisionPlan("bf16", "gpu", False, full, usable,
                             (f"{free_text}, at least {BF16_MIN_FREE_GIB:g}: the whole model fits in bf16 (about {full} GiB).",))
    if requested == "auto" and has_bitsandbytes:
        return quantised("4bit", f"Below {BF16_MIN_FREE_GIB:g} GiB, automatic mode quantises the layers to 4 bits.")
    split = estimate_gpu_gib("bf16", ple_on_cpu=True)
    who = "You asked for bf16" if requested == "bf16" else "bitsandbytes is not installed"
    if usable >= split:
        return PrecisionPlan("bf16", "split", True, split, usable,
                             (f"{free_text}; bf16 needs about {full} GiB, or {split} GiB with the per-layer embedding tables on the processor. {who}.",))
    return PrecisionPlan("bf16", "offload", True, split, usable,
                         (f"{free_text}; bf16 needs about {split} GiB even with the per-layer embedding tables on the processor, so some layers spill "
                          f"to RAM, which is slow. {who}.",), max_memory_gib=max(1.0, usable - RUNTIME_GIB))


def device_map_for(weight_names: Iterable[str], gpu: Union[int, str] = 0, cpu_modules: Sequence[str] = ("embed_tokens_per_layer",),
                   gpu_layers: Optional[int] = None) -> Dict[str, Union[int, str]]:
    """A complete `device_map` from the checkpoint's tensor names: every decoder layer and every other module on the card, the
    modules named in `cpu_modules` on the processor. `lm_head` is tied to the embedding and is placed with it. With `gpu_layers`
    only the first that many decoder layers stay on the card; the rest spill to the processor (the slow path)."""
    modules: Dict[str, Union[int, str]] = {}
    for name in weight_names:
        m = re.match(r"model\.layers\.(\d+)\.", name)
        module = f"model.layers.{m.group(1)}" if m else name.rsplit(".", 1)[0]
        if any(c in module for c in cpu_modules) or (m and gpu_layers is not None and int(m.group(1)) >= gpu_layers):
            modules[module] = "cpu"
        else:
            modules[module] = gpu
    modules.setdefault("lm_head", gpu)
    return dict(sorted(modules.items()))


# ---- command line: `python -m ligandry.cellgemma verify <model_dir>` is the last step of the component's install -----------------
def main(argv: Optional[Sequence[str]] = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if len(args) == 2 and args[0] == "verify":
        problems = check_model_dir(args[1])
        if problems:
            print("The CellGemma files are not complete:")
            for line in problems:
                print("  " + line)
            return 1
        print(f"CellGemma model files: {len(expected_files())} files present with the published sizes (commit {REVISION[:7]})")
        return 0
    print("usage: python -m ligandry.cellgemma verify <model_dir>", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
