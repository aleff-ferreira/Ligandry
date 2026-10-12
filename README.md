# ScreenForge

Unified, multi-engine virtual screening platform. Combines the pipeline of
[VS_UI](https://github.com/aleff-ferreira/VS_UI) and the DynamicBind workflow of
[DBSA](https://github.com/aleff-ferreira/DBSA) and adds more engines behind one UI.

| Engine | Component | Notes |
|---|---|---|
| AutoDock-GPU | `autodock-gpu`, `autogrid4` | prebuilt CUDA/OpenCL binaries |
| AutoDock-Vina-GPU 2.1 | `vina-gpu` | built from source (OpenCL) |
| GNINA | `gnina` | CNN-scored docking, static CUDA binary |
| Boltz-2 | `boltz2` | co-folding + affinity |
| DynamicBind | `dynamicbind` | DBSA workflow, flexible-protein docking |

## Portable, pick-what-you-install

Nothing is installed that you did not select. No root, no system Python packages: the installer
bootstraps [uv](https://github.com/astral-sh/uv) into the prefix (default `~/.screenforge`) and gives every
engine its own isolated environment.

```bash
./install.sh                          # interactive checklist
./install.sh --profile docking        # presets: minimal | docking | full | hpc-worker
./install.sh --with gnina,boltz2 --without dynamicbind
screenforge list                      # components, sizes, compatibility with this host
screenforge install --with gnina --dry-run
screenforge status | doctor | uninstall <id>
```

Compatibility ratings are advisory (`✓` ok, `!` caveats, `✗` unavailable here). Engines that the local
hardware cannot run well can be configured for a remote backend instead.

## Development

```bash
python -m venv .venv && .venv/bin/pip install -e ".[dev,server]"
.venv/bin/python -m pytest
.venv/bin/screenforge serve        # API on http://127.0.0.1:8000/docs
```

Components are declared in `screenforge/components/*.toml`; engines implement
`screenforge.engines.base.Engine`.
