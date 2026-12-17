"""The hosted engine contract. Only scalar options cross the worker boundary.

File locations, environment variables, programs, device selection and output
names are owned by the station. An engine always sees a single logical GPU.
"""
import json
import math
import re
from pathlib import Path

from .wire import name_parts, require

MINIMUM = {"autodock-gpu": 512, "gnina": 640, "vina-gpu": 2560,
           "boltz2": 12288, "dynamicbind": 9216, "cellgemma": 19456}
VINA = "components/vina-gpu/Vina-GPU-2.1/AutoDock-Vina-GPU-2.1"
PROGRAMS = {
    "autodock-gpu": "components/autodock-gpu/autodock_gpu",
    "gnina": "components/gnina/gnina",
    "vina-gpu": VINA + "/AutoDock-Vina-GPU-2-1",
    "boltz2": "envs/boltz2/bin/python",
    "dynamicbind": "envs/dynamicbind/bin/python",
    "cellgemma": "envs/cellgemma/bin/python",
}
BOX = "center_x center_y center_z size_x size_y size_z "
OPTIONS = {
    "autodock-gpu": "nrun lsmet devnum heuristics autostop gbest xmloutput heurmax nev ngen asfreq stopstd psize lsit rmstol seed",
    "gnina": BOX + "cnn_scoring exhaustiveness num_modes minimize score_only cpu device seed",
    "vina-gpu": BOX + "thread num_modes search_depth seed",
    "dynamicbind": "header poses samples steps device seed rigid-protein",
    "boltz2": ("accelerator devices diffusion_samples recycling_steps sampling_steps output_format override "
               "diffusion_samples_affinity sampling_steps_affinity affinity_mw_correction use_potentials no_kernels seed num_workers"),
    "cellgemma": "",
}
SWITCHES = {"override", "affinity_mw_correction", "use_potentials", "no_kernels", "rigid-protein", "minimize", "score_only"}
CHOICES = {
    "cnn_scoring": {"none", "rescore", "refinement", "metrorescore", "metrorefine", "all"},
    "lsmet": {"ad", "sw", "sd", "fire"}, "output_format": {"pdb", "mmcif"},
    "device": {"0"}, "devnum": {"1"}, "devices": {"1"}, "accelerator": {"gpu"}, "num_workers": {"0"},
    "heuristics": {"0", "1"}, "autostop": {"0", "1"}, "gbest": {"0", "1"}, "xmloutput": {"0", "1"},
}
LIMITS = {
    "nrun": 50, "heurmax": 25000000, "nev": 25000000, "ngen": 50000, "psize": 256, "lsit": 500,
    "size_x": 45, "size_y": 45, "size_z": 45, "cpu": 4, "exhaustiveness": 16, "num_modes": 20,
    "thread": 16000, "search_depth": 100, "diffusion_samples": 2, "recycling_steps": 3, "sampling_steps": 200,
    "diffusion_samples_affinity": 5, "sampling_steps_affinity": 200, "samples": 10, "poses": 3, "steps": 20,
}


def validate_options(engine, values):
    require(engine in MINIMUM and isinstance(values, list) and len(values) <= 70)
    require(all(isinstance(v, str) and 0 < len(v) < 64 for v in values))
    allowed = OPTIONS[engine].split()
    seen = set()
    args = iter(values)
    for option in args:
        key = option.removeprefix("--")
        require(option.startswith("--") and key in allowed and key not in seen, "Unsupported worker option")
        seen.add(key)
        if key in SWITCHES:
            continue
        value = next(args, None)
        require(value is not None)
        if key in CHOICES:
            require(value in CHOICES[key], "Unsupported worker setting")
        elif key == "header":
            require(re.fullmatch(r"batch_[0-9]{5,10}", value))
        else:
            require(re.fullmatch(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?", value))
            require(math.isfinite(float(value)))
            if key in LIMITS:
                require(0 < float(value) <= LIMITS[key], "Workstation limit exceeded")


def input_ok(engine, name):
    p = name_parts(name)
    if engine == "autodock-gpu":
        return (name == "filelist.txt" or
                (len(p) == 2 and ((p[0] == "maps" and name.endswith((".map", ".fld", ".xyz"))) or
                                  (p[0] == "ligands" and name.endswith(".pdbqt")))))
    if engine in ("gnina", "vina-gpu"):
        return bool(re.fullmatch(r"input/(?:ligand|receptor)\.(?:sdf|mol2|pdbqt|pdb)", name))
    if engine == "boltz2":
        return len(p) == 2 and p[0] == "inputs" and name.endswith(".yaml")
    if engine == "dynamicbind":
        return name in ("ligands.csv", "input/receptor.pdb", "input/receptor.cif")
    return engine == "cellgemma" and name == "request.json"


def output_ok(engine, name):
    p = name_parts(name)
    if engine == "autodock-gpu":
        return len(p) == 1 and name.endswith((".dlg", ".xml", ".pdbqt"))
    if engine == "gnina":
        return name == "result.sdf.gz"
    if engine == "vina-gpu":
        return name == "result.pdbqt"
    if engine == "boltz2":
        return p[:2] == ["boltz_results_inputs", "predictions"] and name.endswith((".json", ".cif", ".pdb", ".npz", ".sdf"))
    if engine == "dynamicbind":
        return p[0] == "results" and name.endswith((".csv", ".sdf", ".pdb"))
    return engine == "cellgemma" and len(p) == 2 and p[1] in {"response.json", "predicted_lfc.csv", "error.json"}


def prepared_maps(job):
    files = {"filelist.txt": job / "filelist.txt"}
    for directory in ("maps", "ligands"):
        source = job / directory
        require(source.is_dir() and not source.is_symlink())
        for path in source.iterdir():
            files[directory + "/" + path.name] = path
    return files


def check_filelist(inputs, args):
    require("filelist.txt" in inputs and len(inputs) <= 160)
    source = inputs["filelist.txt"]
    require(not source.is_symlink() and source.stat().st_size <= 32768)
    lines = source.read_text().splitlines()
    require(3 <= len(lines) <= 65 and len(lines) % 2 == 1)
    require(lines[0].endswith(".fld") and lines[0] in inputs)
    for path, label in zip(lines[1::2], lines[2::2]):
        require(path == "ligands/" + label + ".pdbqt" and path in inputs)
        require(len(name_parts(label)) == 1)
    if "--heuristics" in args and args[args.index("--heuristics") + 1] == "0":
        # The separate teaching example has a fixed evaluation budget.
        require("--nev" in args and args[args.index("--nev") + 1] == "250000")


def invocation(engine, inputs, args):
    """Construct only trusted executables and paths in the private mount namespace."""
    validate_options(engine, args)
    require(all(input_ok(engine, name) for name in inputs))
    command = ["/runtime/" + PROGRAMS[engine]]
    cwd = "/job"

    def one(prefix):
        paths = [name for name in inputs if name.startswith(prefix)]
        require(len(paths) == 1)
        return "/job/" + paths[0]

    if engine == "autodock-gpu":
        check_filelist(inputs, args)
        command += ["--filelist", "filelist.txt"]
    elif engine in ("gnina", "vina-gpu"):
        flags = ["-r", "-l", "-o"] if engine == "gnina" else ["--receptor", "--ligand", "--out"]
        output = "/job/result.sdf.gz" if engine == "gnina" else "/job/result.pdbqt"
        command += [flags[0], one("input/receptor."), flags[1], one("input/ligand."), flags[2], output]
    elif engine == "boltz2":
        require(1 <= len(inputs) <= 2 and "--no_kernels" in args)
        command += ["/runtime/envs/boltz2/bin/boltz", "predict", "/job/inputs", "--out_dir", "/job",
                    "--cache", "/runtime/components/boltz2/models"]
    elif engine == "dynamicbind":
        require("ligands.csv" in inputs)
        cwd = "/runtime/components/dynamicbind/DynamicBind"
        command += ["/code/engines/dynamicbind_worker.py", "--source", cwd, "--receptor", one("input/receptor."),
                    "--ligands", "/job/ligands.csv", "--workdir", "/job", "--esm",
                    "/runtime/components/dynamicbind/models/esm2_t33_650M_UR50D.pt"]
    elif engine == "cellgemma":
        require("request.json" in inputs)
        require(inputs["request.json"].stat().st_size <= 1 << 20)
        request = json.loads(inputs["request.json"].read_text())
        require(isinstance(request, dict) and not any(request.get(k) for k in ("baseline_file", "stub", "model_dir")))
        require(0 < len(request["ligands"]) <= 2 and request.get("n_samples", 1) == 1)
        require(0 < request.get("max_new_tokens", 8192) <= 8192)
        command += ["/code/engines/cellgemma_worker.py", "--request", "/job/request.json", "--workdir",
                    "/job", "--model-dir", "/runtime/components/cellgemma/model"]
    return cwd, command + args


def package(engine, account, job, argv):
    """Select just this command's inputs after the desktop adapter has prepared them."""
    account = Path(account).resolve(strict=True)
    job = Path(job).resolve(strict=True)
    require(job.is_relative_to(account / "runs") and engine in job.relative_to(account / "runs").parts)
    inputs = {}
    result = None
    if engine == "autodock-gpu":
        args = argv[3:]
        inputs = prepared_maps(job)
    elif engine in ("gnina", "vina-gpu"):
        args = argv[7:]
        for kind, filename in zip(("receptor", "ligand"), (argv[2], argv[4])):
            path = Path(filename)
            inputs[f"input/{kind}{path.suffix.lower()}"] = path
        result = Path(argv[6])
        require(result.parent.resolve(strict=True) == job)
    elif engine == "boltz2":
        args = argv[5:]
        pos = args.index("--cache")
        args = args[:pos] + args[pos + 2:]
        inputs = {"inputs/" + p.name: p for p in (job / "inputs").glob("*.yaml")}
    elif engine == "dynamicbind":
        args = argv[12:]
        receptor = Path(argv[5])
        inputs = {"input/receptor" + receptor.suffix.lower(): receptor, "ligands.csv": job / "ligands.csv"}
    elif engine == "cellgemma":
        args = []
        inputs = {"request.json": job / "request.json"}
    else:
        raise ValueError("Unrecognized engine")
    for name, path in inputs.items():
        require(path.resolve(strict=True).is_relative_to(account) and path.is_file() and not path.is_symlink())
        require(input_ok(engine, name))
    invocation(engine, inputs, args)
    return args, inputs, result
