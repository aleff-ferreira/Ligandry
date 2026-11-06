# Ligandry interface proposal: Trust and Transparency (second edition)

Lens: **trust and transparency**. Scientific correctness first. Every computation is previewed ("exactly what will happen"),
explained and auditable afterwards ("exactly what happened"). Flexibility, protonation, grid, cutoffs, seeds and versions are
visible and controllable. Every screen is a reproducible record. The design makes silent behaviour impossible, in the
installer as much as in docking, and is still a pleasure to use.

Author role: senior product designer and front-end architect. Written 2026-10-25 against the uncommitted working tree of
`/home/aleff/vs/Ligandry` (git `HEAD` 5a3a609 plus the day's uncommitted work; `git status` lists 39 modified files and two
untracked paths, none of them this file **[ran]**). This edition replaces the 2026-10-13 edition of the same file, which stays
in git history at 5a3a609 and was written against research notes that have since been rewritten. Nothing in the repository
other than this file was changed to produce it. The product is **Ligandry**; no other name appears anywhere.

Owner directives this proposal answers (verbatim):

1. "The interface should be state of the art and user friendly to the point no documentation is necessary. Including the
   installation process (it should also be as modular and compatible as possible considering multiple machine
   configurations, and for now only linux ubuntu)."
2. "VS_UI docked small molecules as rigid bodies - this should never happen; the user must have full control and know what is
   happening."

Relationship to the other documents: `docs/UX_SPEC.md` (2026-10-13, reviewed 10-14) and `docs/API_CONTRACT.md` merged the
three first-edition proposals and are the build documents; they say an engineer must not implement from a proposal. This
edition therefore does two things: it restates the trust-and-transparency design in full, as the task asks, **grounded in the
second-edition research notes of 2026-10-25**, and it marks every place where those notes changed a fact that the
specification still carries from the first edition (Appendix C). Where this proposal and the specification differ, the
difference is listed in Appendix C for the owner to decide; nothing here silently overrides the specification.

## 0. How to read this document

### 0.1 Evidence tags

| Tag | Meaning |
|---|---|
| **[ran]** | I executed it today, 2026-10-25, on this host (WSL2, Ubuntu 24.04, RTX 5070 Laptop GPU, 24 CPUs, 20 GB RAM). Appendix B lists every command and result. Scratch `LIGANDRY_HOME` and `LIGANDRY_DATA` folders were used; `~/.ligandry` was not touched. |
| **[notes]** | A fact taken from the five research notes in `docs/design/notes/` (second editions, 2026-10-25). The note's own tag is kept: `[V]`/`[ran]` means the note ran it, `[R]`/`[code]`/`[src]` means it read the code, `[U]` upstream documentation, `[I]`/`[inf]` inferred. |
| **[spec]** | A decision already taken in `docs/UX_SPEC.md` or `docs/API_CONTRACT.md` that this proposal adopts. |
| **[inf]** | My inference or a design hypothesis that nobody has verified. Each one is repeated in section 12 or Appendix B. |

Design decisions (a wireframe, a rule, microcopy, a default) are choices, not claims about the world, and carry no tag.
**Numbers inside wireframes and sample microcopy are illustrative** unless tagged; the real values come from the server.
Microcopy in code blocks is a final draft, to be shipped as written after owner review. Requirement ids `R-n` are the
numbered requirements of `vsui-audit.md` section 7; invariants `I1` to `I15` and the flags are those of `flexibility.md`
section 6; installer states `S00` to `S47`, preflight checks `P01` to `P17` and host fixtures `HF01` to `HF14` are the
registries of `install-map.md` and `UX_SPEC.md` 3.7 and 3.12.

### 0.2 What changed between the editions (why a second edition was needed)

The 2026-10-13 notes described stubs; the 2026-10-25 notes describe a half-built product with real seams. The facts that
moved the design:

| Fact | First edition assumed | Second-edition notes and today's checks |
|---|---|---|
| AutoDock-GPU torsion ceiling | 32, from the brief | **57 torsions, 256 atoms, 32 atom types, 256 grid points per axis** in the v1.6 build installed here, probed by `ligandry.plan.limits.probe_autodock_gpu` (57 docked, 58 refused) and read from `common/defines.h` [notes: flexibility 4.8, ran]. The number is a property of the build and is **never typed into the interface** (U12). |
| Preparation | hard-wired Meeko defaults, no audit | a per-bond audit built from the same Meeko setup that writes the file, parsed back, with reason codes, flags, `options_hash` reuse, intake audit of supplied PDBQT, `RIGID_BODY` as a blocking Decision, `ENGINE_DISAGREES` invalidating a score [notes: flexibility 2, 6.9]. The HTTP doors to it do not exist (`api/plan.py` has no routes; `flex_audit`, `bond_freeze`, `fixed_shape_mode`, `plan_api` are `False` **[ran]**). |
| Installer | a CLI without progress | a complete engine (`ligandry/installer/`: planner, journal, lock, Range-resume downloads, sha256, rollback, pause, cancel, verification) that **nothing calls**: the CLI skips the planner, the terminal prints one line per 36 s download, `ligandry/api/install.py` has no routes [notes: install-map 1.1 to 1.5]. |
| Message catalogue | three copies, missing files | one copy in `ligandry/messages/*.json` (7 files present **[ran]**), generated into `apps/web/messages/` [INTEGRATION_NOTES]. It still lacks the 171 engine parameter ids and the card ids, so `GET /api/engines` raises `KeyError: 'engines.adg.card.reads_file'` and answers `E_INTERNAL` **[ran]**; no screen can start until that copy exists [INTEGRATION_NOTES]. |
| API surface | stubs | 12 routers mounted (`session, jobs, install, plan, receptors, samples, libraries, runs, poses, exports, engines, messages`; `preflight` and `drafts` are named but have no module) **[ran]**; `install`, `plan`, `poses`, `samples` are empty routers [notes: api-map 4.9]. `GET /api/session` and `GET /api/components` answer 200 **[ran]**. |
| Tests | "153 pass" (brief) | **9 failed, 238 passed in 102 s [ran]**: five receptor assertions and four catalogue `KeyError`s, exactly the list in `docs/design/INTEGRATION_NOTES.md`. |
| Front end | nothing | `apps/web` has the toolchain, pinned dependencies, `node_modules` (587 entries), generated `packages/api-client/{openapi.json, schema.d.ts, events.d.ts}` (written today 17:31), `src/entities/*`, `src/shared/{api,lib,messages,theme,ui}`, built font subsets in `public/fonts/`, and **empty** `src/features/`, `src/routes/`, `e2e/specs/`, `e2e/fixtures/hosts/`, `fake-api/`, `gallery/` **[ran]**. `ligandry/web/index.html` is the 494-byte placeholder **[ran]**. |
| Palette | my first-edition engine hues | they failed the all-pairs colour-blind check (UX_SPEC MD10). I re-validated the specification's five hues with the repository's own checker (`node scripts/check-palette.mjs`: pass, worst colour-blind pair 8.5 dark, 8.4 light) and with an independent validator; three new candidate sets of mine failed again **[ran]**. This edition adopts the validated set (section 8). |

### 0.3 Vocabulary used by the interface

Fixed nouns, used the same way on every surface and in every export. The API's word is in parentheses when it differs.

| Word | Meaning |
|---|---|
| **Target** (receptor) | The protein structure after the user's choices: chains, waters, additives, cofactors, non-standard residues, pH, histidines. |
| **Pocket** and **box** | Where the engines look: centre and size in Å, shown with intervals and grid points. Boltz-2 and DynamicBind do not use it and the interface says so every time they appear. |
| **Molecule set** (library) | The molecules to dock: small molecules from SMILES or structure files, peptides from sequences or k-mers, or files prepared elsewhere. |
| **Control** | A molecule in the set whose expected behaviour is known (binder or non-binder), prepared and docked exactly like the others. |
| **Free bond** (torsion, `BRANCH`) | A bond the engine may rotate. **Frozen bond**: a bond that could rotate but will not, always with a reason. **Rigid body**: a molecule docked as one piece although it has bonds that could twist; allowed only by the user's recorded choice. |
| **Engine** | AutoDock-GPU, GNINA, Vina-GPU, Boltz-2, DynamicBind. Each has a monogram (AD, GN, VG, B2, DB) and a fixed colour. |
| **Decision** | A question the software cannot answer safely. It has options with consequences, no risky preselection, blocks Start until answered, and is stored with the screen. |
| **Policy** | A named, visible answer the user gives once for a class of Decision ("skip molecules over the AutoDock-GPU limit"). A Policy can never make a molecule rigid. |
| **Plan** | The server's complete, sealed description of what will happen: the Sentence, steps, estimates with evidence, effective parameters and commands per engine, the per-molecule ledger, open Decisions. Start posts the Plan's id. |
| **Screen** (run) | One execution of a Plan. "Run" is only a verb in the interface. |
| **Receipt** | After the screen: one row per claim the Plan made, with what the engine actually did and a verdict. |
| **Record** | The sealed, hash-stamped description of a finished screen: inputs, versions, commands, seeds, flexibility, box, host. It regenerates the screen or a script. |
| **Figure** | Any number the interface shows. It has one of eight states (value, zero, estimated, missing, not applicable, not finite, pending, failed) and opens a provenance popover. |

### 0.4 Document map

Sections 1 to 12 follow the task's order. Appendix A is a copy deck, Appendix B the evidence log (what I ran and what I
inferred), Appendix C the deltas against `UX_SPEC.md` and `API_CONTRACT.md`, Appendix D a delivery order.

---

## 1. Concept and mechanisms

### 1.1 The idea: a glass box with a receipt

A docking platform asks a scientist to trust numbers it produced out of sight. VS_UI lost that trust in 55 catalogued ways
[notes: vsui-audit 4]: rigid ligands written by a converter flag, thesis values hard-coded over the files beside them, an
invented energy decomposition, a pose fallback that returned the control's coordinates for any unknown name, "Docking
converged" printed for every stop reason. None of those was a crash. Each was the software doing something *other than what
the screen said*. The design problem is therefore not "show more"; it is **make the screen and the computation the same
thing**, and make every divergence visible, blocking or stamped.

The glass box has three faces, and the interface is built so that the same text appears on all three:

1. **Before**: the Plan. The server, not the page, writes a Sentence ("Dock 1,204 molecules, all free to bend (median 7 free
   bonds), against chain A of 1BZL held rigid, in a 30 × 26 × 26 Å box at (58.99, 58.47, 49.19), with AutoDock-GPU (Balanced,
   seed 1129473343) and GNINA (Balanced, seed 88412); about 41 min; 3 molecules need your decision."). Every token is a link
   to the control that set it. Nothing starts until the Sentence is on screen and every Decision in it is answered.
2. **During**: counts, not adjectives. Per stage: input, prepared, docked, failed, skipped, with reasons; per molecule: free
   bonds planned and, when the engine reports it, free bonds confirmed; the engine's own words for anything it refused.
3. **After**: Receipts and the Record. Each claim of the Plan is checked against what the engine wrote (the DLG header's
   rotatable-bond count against the audited `BRANCH` count, the seed in the XML against the planned seed, the grid in the DLG
   against the box, versions, counts) and shown as a row with a verdict. The Record seals it all with hashes and regenerates the
   screen or a bash or SLURM script that reproduces it, including the flexibility options (I15).

### 1.2 Twelve laws (binding on every screen, the installer included)

| # | Law | What it prevents |
|---|---|---|
| L1 | **Plan before action.** No control starts work (a screen, an install, a cleanup, a delete) without a readable Plan. Review is a step, never a modal. | surprise launches and installs |
| L2 | **No rules in the page.** The browser renders facts the server computed: limits, audits, defaults, thresholds, estimates, states. The page contains no engine limit, no scientific threshold, no default value and no sentence about chemistry. A literal fails lint. | a second, stale copy of the science |
| L3 | **Every number opens.** Click or focus on any Figure opens a provenance popover: what it is, how it was computed, how sure, what to compare it with, source. | invented or unexplained numbers |
| L4 | **Advanced hides controls, never facts.** Managed and advanced values are listed read-only in the Review. Flexibility controls are never inside Advanced. | hidden behaviour |
| L5 | **Decisions, not warnings.** Anything that changes the science and needs a human is a Decision with options, consequences and no preselected risky option. It blocks Start. It is stored. A Policy may answer it, visibly. | alarm fatigue and silent defaults |
| L6 | **Missing is not zero is not "not applicable".** Every Figure has one of eight states. A blank cell is a bug. Zero from an engine is a value. | silent blanks and the `== 0.0` bug of VS_UI |
| L7 | **Say what the engine did, not what we hoped.** Engine output is parsed and quoted, never rewritten. Where an engine does not report a fact, the interface says "not verifiable" or "estimated". | rewritten stop reasons; GNINA counts shown as confirmed |
| L8 | **Be honest about how much we know.** Estimates carry an evidence chip (`Measured here`, `From your runs`, `From the engine's documentation`, `Estimate`, `Not verified`). An unmeasured engine shows `No estimate yet`, never a plausible number. | fabricated time estimates |
| L9 | **Reproducible by default.** Seeds are concrete and recorded even when generated. The Plan is sealed at Start. The Record regenerates the screen. | unrecorded random seeds |
| L10 | **One door.** The browser, the CLI, exported scripts, resume and the legacy request body all pass the same server-side gate (audit, limits, Decisions). | directive 2 holding only in the browser |
| L11 | **Software and data are separate, and the installer says what it will not touch.** Screens, molecule sets and targets never live where repair, update or uninstall act. | losing results to a reinstall |
| L12 | **Nothing happens in silence.** Every long operation has a visible owner (a job with events), a cancel with stated consequences, and a resume. A 36-second download with one line of output is a defect. | the installer's blank terminal |

### 1.3 The mechanisms that make documentation unnecessary

"No documentation" is an engineering target, not a slogan. It is met when a first-time user completes the five tasks of 1.5
without help. These mechanisms carry that load:

| Mechanism | What it does | Where it comes from |
|---|---|---|
| **Margin notes** | Every control in the wizard has, in the margin, three lines: what it is, why it matters, what it costs (time, accuracy, disk). No tooltip is the only carrier of information. | the catalogue (`engines.<short>.param.<key>.label/.help/.cost`), served through `GET /api/engines/{id}/schema` `x-ligandry` [notes: engine-params 0.1] |
| **The Sentence** | One server-written paragraph that says what will happen, identical in Review, the run header, results and exports. Changed words flash once (static underline under reduced motion). | `POST /api/plan` → `plan.sentence[]` (package exists, route missing [notes: api-map 6.5]) |
| **Price tags** | Every setting that costs time shows `≈ +12 min for this set` next to it, with its evidence chip; a slow value is never hidden, it is priced. | `rules.gn_cnn_slow`, presets `seconds_per_molecule` with `evidence` [notes: engine-params 3] |
| **Decision cards** | A question, two to three options, each with its consequence sentence, a recommended one marked, the risky one never preselected, an "ask me every time / remember as a Policy" switch. | `TargetDoc.decisions[]` (exists), plan decisions (`plan/decisions.py`, no route) |
| **"Why not?"** | Every disabled control and every greyed engine states its reason in text beside it: `Not available here: Vina-GPU needs OpenCL and this WSL2 driver offers CUDA only.` with a link to the fix. | engine cards `availability.notice`, component `reasons[]` (exist) |
| **Show command** | Every engine panel and every install step can show the exact argument list, redacted paths, with a copy button. | run snapshot `commands{}`, `step.started.command` (exist) |
| **Receipts** | After a screen, each Plan claim with the observed value and a verdict. | `flex.engine_confirmed`, DLG and XML facts (exist); route missing (contract 7.12) |
| **Evidence chips** | `Measured here` (with a date), `From your runs`, `From the engine's documentation`, `Estimate`, `Not verified`, on every estimate and every engine claim. | `engines/evidence.py` tags [notes: engine-params item 8] |
| **Empty states that teach** | A new install opens on "Choose a target" with the Example one click away; no thesis data pretends to be the user's [R-11]. | `GET /api/samples` (stub) |
| **Plain words first** | Jargon is glossed on first use in each screen (`free bonds (torsions)`), units are always printed, a `Term` hovercard carries the longer definition. | catalogue `ui.*` |
| **The command palette** | ⌘K: every action, screen, molecule and setting is reachable by typing; the palette is also the search box. | client |

### 1.4 Control and knowledge, degree of freedom by degree of freedom

Directive 2 says "full control" and "know what is happening". This table is the acceptance checklist: every degree of freedom
of the computation must be **seen** (where), **changeable** (where, or why not) and **recorded**. A gap is a defect.

| Degree of freedom | Seen | Changeable | Recorded |
|---|---|---|---|
| Ligand free bonds per molecule | Flexibility step ledger and drawer; every result row; pose viewer | mode, rules, per-molecule override, per-bond freeze (5) | `flex` on every result, audit JSON in exports |
| Which engine moves which bonds | engine capability panel ("honours / changes / decides itself"), `reads_file` per engine | `reads_file` for GNINA; exclude an engine for a molecule | plan `engines[].honours`, Receipts |
| Macrocycle opening | audit reason `cut`/`ring_opened`, `MACRO_KEPT_RIGID`, `GN-MACRO-FIXED` | `macrocycles`, `macrocycle_allow_aromatic_cut` | audit |
| Amides, polar-H rotors, symmetric tops, esters | rules panel with live counts | each rule | audit `options` |
| Starting conformer | drawer "Starting 3D: ETKDGv3 seed 42, MMFF94" or "your 3D file, used as is" | prep seed, optimise on/off, keep my 3D | audit `source.conformer` |
| What is not sampled (ring puckers, cis/trans, E/Z, tautomers, protonation) | the `NOT_SAMPLED` paragraph in Review and the Record | not available (stated) | Record |
| Ligand protonation | `X-LIG-PROTONATION` heads-up with count | edit SMILES in the set; no pH tool yet (stated) | set document |
| Receptor rigidity | `X-REC-RIGID` line on every docking engine card and in the Sentence | not yet (`receptor_flex` false: control shown disabled with the reason) | Record |
| Receptor chemistry (waters, additives, cofactors, non-standard residues, altlocs, model, pH, histidines) | Target report with "What we changed" | per item; cofactors are Decisions | target document, Record |
| Box centre, size, spacing, padding | 3D box, fields in Å and points, check list, cost | all four, drag in 3D (`box_drag` false today) | plan `box`, Record |
| Atom types and maps | "Extra maps are built for Cl, F" note; map cost | none (managed) | grid cache key |
| Search effort | preset chip with the exact values it sets; bucket table by free bonds | preset or any parameter | effective params per engine |
| Seeds | per engine, with source `generated`/`given` | per engine; replicates 1/3/5 | `seeds{}` |
| Device | device picker with names and free memory; index-base conversion shown in "Show command" | per engine | `devices{}` |
| Versions (engine, Meeko, RDKit, AutoGrid, PDB2PQR) | engine cards, Review footer, Record | install/update | `versions{}` |
| Scoring definitions and directions | column headers (`lower is better`), score popover | consensus weights and method | ranking spec |
| Cutoffs (hit rule, control margin) | summary card with the rule in words | hit rule editor | saved with results view |
| Stochastic spread | `X-STOCHASTIC` paragraph; replicate spread when replicates ran | replicates | Record |

### 1.5 What "no documentation is necessary" means, and how we will know

Five tasks, timed with people who have never seen Ligandry, no help given. The thin-slice gate (M2) uses tasks 1 and 2; the
full gate (M4) all five. A task fails if the person asks a question the screen should have answered.

1. Install on a fresh Ubuntu 24.04 machine with an NVIDIA card: from the one-line command to the Test step reporting a real
   docking, without opening a terminal twice.
2. Dock the Example (the thesis receptor and five sample molecules) and say, from the results page alone, how many free bonds
   benznidazole had and whether the protein moved.
3. Bring a PDBQT folder made by another tool and discover, before Start, that its molecules are rigid, then choose what to do.
4. Change the box so that a reference ligand fits, and explain the cost of the larger box from what the screen says.
5. Export a script that reproduces a finished screen on a cluster, and point to the seed and the flexibility settings inside it.

Automated honesty tests (`HT01` to `HT22` of the specification) back the gates: no blank Figure, no literal limit, no `-xr`
anywhere, the Start label and the server's 409 agree, every table and export carries the flexibility fields.

### 1.6 What we deliberately do not do

- No telemetry dashboards, no "AI assistant", no marketing page. The product's first screen is Setup or Home.
- No thesis numbers in the product. The Example is built from the sample files by the same parsers as everything else [R-6].
- No automatic choice among scientific alternatives: not "rigidify if over the limit", not "fall back to the processor", not
  "use the bundled maps if AutoGrid fails" [R-4].
- No feature behind a capability flag is drawn as working: it is shown disabled with its reason, never hidden and never faked
  [spec 0.6].

---

## 2. Information architecture and route map

### 2.1 Objects and how they relate

```
Install  ──►  Components ──► Engines (cards, self-tests, limits)        Doctor, Settings, Policies, Storage, Network
                                 │
Target ──┐                       ▼
Pocket ──┼──► Draft ──► Plan (sealed) ──► Screen ──► Results ──► Record, Receipts, Exports
Set   ───┘      ▲                            │                      │
(controls)      └──── duplicate / follow-up ◄┘        Compare (two screens) ◄┘
```

Targets, pockets (saved boxes) and molecule sets are reusable; a Draft references them by id and carries the engines,
flexibility, seeds and decisions; `POST /api/plan` turns a Draft into an immutable Plan (id = content hash); `POST /api/runs
{plan_id}` starts a Screen. Everything on the right is read-only after Start.

### 2.2 Shell layout

Two modes share one shell [spec MD1, MD13]: **Guided** (default; one question per step, margin notes, one next action on
Home) and **Workbench** (data pages full-width, compact density, the Status Strip, provenance everywhere). The choice is a
setting and a palette command, never a different product.

```
┌────────┬───────────────────────────────────────────────────────────────────────┐
│ Rail   │ Top bar: breadcrumb · search / ⌘K · Decisions inbox (badge) · theme   │
│ Home   ├───────────────────────────────────────────────────────────────────────┤
│ Screens│                                                                       │
│ Targets│   Content (scrolls inside; the top bar never leaves the screen)       │
│ Sets   │                                                                       │
│ Engines│                                                                       │
│ Setup  │                                                                       │
│ ⋯      ├───────────────────────────────────────────────────────────────────────┤
│        │ Status Strip (Workbench): GPU free 6,999 MB · AD ready · GN ready ·   │
│        │ VG not available here · 1 screen running · disk 436 GB free          │
└────────┴───────────────────────────────────────────────────────────────────────┘
```

The Decisions inbox in the top bar lists every open Decision across targets, drafts and running screens; its badge is the
only red thing in the shell. The Status Strip polls `GET /api/status` (missing today; `GET /api/system` runs `nvidia-smi` on
every call and is not cached [notes: api-map 4.1], so the strip must not poll it).

### 2.3 Route map

| Route | Purpose | Reads | Writes | State today **[ran]** / [notes] |
|---|---|---|---|---|
| `/setup` | Installer wizard: Check, Choose, Review, Install, Test, Done | `GET /api/preflight`, `/api/profiles`, `/api/components`, `POST /api/install/plan`, `GET /api/install/{id}/events` | `POST /api/install`, pause/resume/cancel/retry-step/skip/cleanup | only `GET /api/components` and `/api/system` exist; the installer engine exists and is uncalled |
| `/home` | Next best action, attention items (open Decisions, stale self-tests, interrupted installs, low disk), recent screens | `GET /api/home`, `/api/runs?limit=` | | `GET /api/runs` exists; `/api/home` missing |
| `/targets`, `/targets/{id}` | Target list and report: analysis, choices, Decisions, preparation, saved boxes | receptors API (14 routes) | `PATCH`, `prepare`, boxes | **exists** [notes: api-map 4.4] |
| `/sets`, `/sets/{id}` | Molecule sets: intake, funnel, problems, preview, controls | libraries API | upload, paths (advanced), k-mers | exists in old shape; no funnel, problems, depictions, roles |
| `/screens/new/{target,pocket,molecules,engines,flexibility,review}` | The six-step wizard over one Draft | drafts, plan, engines, schema, audit | `PATCH /api/drafts/{id}` with `If-Match` | engines API 500s on the catalogue; drafts and plan routes missing |
| `/screens` | List with status, counts, tags, search | `GET /api/runs` | `PATCH` name/tags/notes | exists |
| `/screens/{id}` | Live screen: stages, per-engine progress, log, problems, controls | `GET /api/runs/{id}`, `/events`, `/ledger`, `/log` | stop, pause, resume, restart, retry, `PATCH /decisions` | exists except mid-run decisions |
| `/screens/{id}/results` | Results explorer: grid, charts, summary, hit rule, consensus | `/results` (paged), `/summary`, `/aggregates`, `/ranking` | `POST /ranking` | exists [notes: api-map 4.7, patched] |
| `/screens/{id}/molecules/{name}` | Molecule page: scores per engine, explain, flexibility audit, poses, contacts | `/results/{ligand}`, `/explain`, `/flex`, `/poses`, `/contacts` | | the first two exist; `flex`, poses, contacts 404 although advertised in `urls` |
| `/screens/{id}/receipts`, `/record` | Receipts; the sealed Record with verify | `/receipts`, `/record`, `POST /record/verify` | | missing (`record_sealed: true` and `plan_hash` exist in the snapshot) |
| `/screens/{id}/export` | Exports: CSV, poses, record, report, scripts | `POST /api/runs/{id}/exports`, `GET /api/exports/{id}` | | CSV and the AutoDock-GPU-only script exist; export jobs, report missing |
| `/compare?a=&b=` | Two screens side by side with comparability checks | `GET /api/compare` | | missing |
| `/engines`, `/engines/{id}` | Engine cards and facts: state, self-test, limits with source and date, honours, presets, notices | `GET /api/engines`, `/{id}`, `/health`, `POST /selftest`, `/probe-limits` | | routes exist; 500 until the catalogue has the ids |
| `/components` | Component manager: installed, sizes, compatibility, add, remove, repair, rebuild | `GET /api/components`, `/components/lock` | `POST /components/{id}/repair`, `DELETE` | list exists (old shape); actions missing |
| `/doctor` | Checks, self-tests, repairs, support report | `POST /api/doctor`, `GET /api/doctor/report` | | missing (CLI `doctor` exists and is wrong about `core` [notes: install-map 1.7]) |
| `/settings` | Appearance, motion, density, contrast; network (proxy, CA, mirrors, test); storage; policies; advanced (server paths) | `GET /api/settings`, `/network`, `/storage`, `/settings/policies` | `PUT` | missing |
| `/example` | Opens the Example as a draft | `GET /api/samples`, `POST /api/samples/{id}/open` | | stub router |

### 2.4 Navigation rules

1. The stepper's steps are links; a step with an open Decision shows the diamond glyph and the count.
2. The URL holds the explorer's state (sort, filters, selected molecule, pose, chart brush) so a link reproduces the view.
3. Back never loses work: drafts autosave with `If-Match` ETags; a conflict shows the server's version and a diff.
4. Deleting anything shows the preview the server returns (`DELETE /api/runs/{id}?confirm=false` gives files, bytes, results)
   and names what stays (the Record of a screen is never deleted silently).
5. A screen's results route works offline from the server's cache of its own data; the only online features (PDB fetch,
   the ColabFold MSA server) are labelled and disabled offline with the reason.

### 2.5 Home: the next-step engine

Home is one card with one verb, computed by the server (`GET /api/home`) from these rules in order: an interrupted install
(S32) → "Resume setup"; an engine that was never self-tested → "Test AutoDock-GPU (about a second)"; open Decisions → "Answer
3 decisions"; a running screen → its progress card; no target yet → "Choose a target" with "Open the Example" beside it; a
finished screen not yet looked at → "See results"; else "New screen". Under it, the attention strip (stale self-tests older
than 7 days or after a GPU change, S42 machine changed, disk under 10 GB, a driver that needs a restart S36), then recent
screens. Nothing on Home is pre-filled with sample data [R-11].
