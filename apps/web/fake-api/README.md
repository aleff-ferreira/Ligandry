# `fake-api` (owner W9)

A dependency-free Node server that answers every P0 endpoint of `docs/API_CONTRACT.md` with canned data, so every web
stream can build and every journey can be driven by Playwright before the Python side exists (UX_SPEC 10.3 rule 5).

It is a **test double**: it holds no rules. Every limit, threshold, estimate and audit it sends is recorded data from
the specification or from the notes, so the page can render facts without inventing any (L2, L11).

```bash
npm run fake-api                      # 127.0.0.1:8001
node fake-api/server.mjs --port 8001 --static ../../ligandry/web   # also serves the built page with the SPA fallback
node fake-api/server.mjs --host HF06 --state fresh --fault driver_old
npm run dev:fake                      # Vite on 5173 proxying /api to 8001
```

## The three selectors

| Selector | Values | What it decides |
|---|---|---|
| `host` | `HF01` to `HF14` | the simulated machine. `e2e/fixtures/hosts/HF##.json` is the one source (UX_SPEC 3.12); the server reads those files, so a fixture change reaches the fake API and `ligandry serve --simulate-host` alike. |
| `state` | `fresh`, `installing`, `interrupted_install`, `ready`, `running`, `interrupted_run`, `draft_decisions`, `screens`, `attention` | which situation the server is in. It decides the Home rule of 2.5 (rule 6 for `fresh`, rule 7 for `ready`, ...), which engines are ready, and which screens and drafts exist. |
| `fault` | `disk_full`, `net_down`, `build_fail`, `checksum`, `glibc_old`, `driver_old`, `no_git`, `slow_net`, `host_down`, `state_corrupt`, `stale_lock`, `step_killed`, `gpu_changed`, `port_busy`, `cancel`, `no_session`, `token_used`, `home_down` | the injected failure (HF13 of 3.12, plus the two the interface's own states need). Several at once, comma separated. |

Any request may carry them in the query string (`/api/home?state=fresh`), and the server then sets them as cookies, so
the single-page app inherits the scenario on its own calls. `POST /__fake/select {host,state,fault}` switches them at
runtime, `GET /__fake/state` reports them and `GET /__fake/host` returns the raw fixture.

## What it serves

- **Session, system, status** (contract 4.1 to 4.4): `POST /api/session` answers **201** with `Set-Cookie`, the system
  document is built from the host fixture, and `GET /api/status` is the cheap polled strip of 2.2.
- **Capability flags** (11.5): `features` in `GET /api/system`. `fixed_shape_mode` is **false** here as everywhere
  until the audit worker ships (FX-2): the fake API never opens the rigid path.
- **Install** (4.5 to 4.13): preflight `P01` to `P17` with the fixture's overrides, profiles, components, the plan with
  its blockers, and five event timelines: success, a failed build (`build_fail`, S29), a full disk (`disk_full`, S47),
  a checksum mismatch (`checksum`, S22) and a cancel after the current part (`cancel`).
- **Engines** (4.16 to 4.20): `describe()` with **probed limits and their date**, the quality bands, and the parameter
  schemas with the `x-ligandry` annotations of 10.7 (label, help, unit, level, group, recommended band,
  `engine_default`, presets with per-count estimates and evidence). Vina-GPU, Boltz-2 and DynamicBind carry
  `verified: false`, so the interface shows `Not verified` and prints no time estimate for them.
- **Messages** (4.24): the one catalogue, read from `ligandry/messages/*.json`.
- **Targets and molecule sets** (5, 6): `tr.pdb` with its thesis pocket, a cofactor fixture with **FAD and NDP** (so
  the `hetero_group` Decision is real), the Example set, the rehearsal set and a **100,000-row** set with cursor paging.
- **Drafts and the Plan** (7): drafts with an `ETag` (a wrong `If-Match` answers **412** with the current document),
  the Example plan with no Decisions, and the rehearsal plan with five: over the limit, a supplied rigid PDBQT, a
  macrocycle GNINA cannot honour and the two hetero groups. `POST /api/runs` answers **409 `DECISIONS_OPEN`** while any
  of them is open and **409 `PLAN_STALE`** for a stale plan (HT08, HT09).
- **The audit** (2.7, 7.5): benznidazole with 5 free bonds and its bond list, muscone with 14 `BRANCH` and `TORSDOF 0`
  (HT05), a 15-mer with 62 free bonds over the limit (HT04), a supplied PDBQT with 0 (HT03) and adamantane.
- **Runs and results** (8, 11.2): run documents, SSE timelines (running, finished with problems, paused awaiting a
  Decision), and result rows that carry **all eight `Figure` states** plus one `ENGINE_DISAGREES` row (HT01, L6).
- **Poses** (9): the repository's own fixtures. `tests/data/gnina_benznidazole_out.sdf.gz` is decompressed on the way
  out and `tests/data/receptor_fragment.pdb` is the receptor, so the viewer loads real files.
  `?meta=1` answers with `bond_roles` and the measured `frozen_check` / `moved_bonds` (contract 9.2) from `data/bond-roles.json`:
  the answers the server's own code gives (the audit's bonds placed on this pose, the three reasons it cannot be, and the
  check on the real AutoDock-GPU run: verified, or with `?fault=frozen_moved` the amide turned 38 degrees, or with
  `?fault=frozen_unmeasured` the prepared file gone), held to it by `tests/test_poses.py`. Only
  benznidazole's pose has a drawing that fits the one pose file the fake serves; any other molecule has no audit here.
- **Record, Receipts, Export, Compare, Consensus presets, Doctor, Jobs, Settings, Policies, Home, Network, Storage.**

## Layout

```
fake-api/
  server.mjs          routing, cookies, the SSE replay (id, event, keepalive, reset, end) and the static SPA
  data/scenarios.mjs  the situations and the capability flags
  data/system.mjs     system, status, devices, network, storage, preflight, profiles, components, doctor
  data/engines.mjs    engine descriptions, schemas with x-ligandry, consensus presets, the message catalogue
  data/install.mjs    the install plan, its state and the five timelines
  data/screens.mjs    targets, molecule sets, drafts, the Plan, the per-molecule audit, samples, settings, Home
  data/runs.mjs       runs, run timelines, results, poses, ledger, record, receipts, compare, export
```

## Rules for anyone adding to it

1. **Shapes come from the contract.** A field that is not in `docs/API_CONTRACT.md` does not belong here; if the
   interface needs one, the contract changes first (10.3 rule 2) with a line in `docs/CONTRACTS_CHANGELOG.md`.
2. **No invented facts.** A number the specification does not record is `null` with a reason, or carries
   `evidence: 'estimate'`. Never a plausible-looking measurement.
3. **Faults are named**, never random: a test that fails must fail the same way on the next run.
4. **Nothing leaves the machine.** The server binds `127.0.0.1` and makes no outbound request (HT13).
