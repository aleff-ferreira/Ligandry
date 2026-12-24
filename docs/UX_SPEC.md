# Ligandry UX specification

Status: authoritative build specification for the Ligandry interface, installer experience and the contracts they need.
Date: 2026-10-13; completeness review 2026-10-14 (see the section "Open questions and known limits" at the end, and Appendix B.4
for what that review ran and what it only read). Owner review pending. Nothing in this document was built; where a statement is a fact
about the world it carries an evidence tag (section 0.3). Where this document and `docs/API_CONTRACT.md` describe the same thing, the
contract holds the field names and status codes and this document holds the screens and copy; a difference between them is a defect
and the review of 2026-10-14 removed every one it found.

This document supersedes the three design proposals in `docs/design/proposals/` (`guided-first.md`, `instrument-panel.md`,
`trust-and-transparency.md`). They remain in the repository as **rationale only**. If a proposal and this document differ, this
document wins and an engineer MUST NOT implement from the proposal. The research notes in `docs/design/notes/` remain the source of
engine, installer and flexibility facts; this document cites them as `[N]`.

The product is called **Ligandry**; no earlier working name is used in the product, in code, in copy or in this document.

## At a glance

1. **One authoritative specification** that merges the three proposals: a guided wizard by default, instrument-panel power features (Workbench layout, Status Strip, density, host simulator) on demand, and transparency as the spine (Sentence, Decisions, Receipts, Record, a `Figure` for every number).
2. **Installer (section 3):** a one-line bootstrap, a detached server and a browser wizard (Check, Choose, Review, Install, Test) with a **Starter** profile, a mirrored terminal face, a one-time-token session model, and **48 catalogued machine states `S00` to `S47`** each with exact copy, buttons, plan effect and a simulated-host fixture (`HF01` to `HF14`).
3. **New screen (section 4):** Target, Pocket, Molecules, Engines, Flexibility, Review. The server writes the Sentence and computes the Plan; **Start posts a `plan_id` and the server answers 409 on open Decisions or a stale plan**.
4. **Directive 2 (section 5):** flexible by default; **rigid body only through a recorded acknowledgement**; 16 binding requirements `FX-1` to `FX-16`, a 22-row degrees-of-freedom matrix, invariants `I1` to `I15`, interface rules `U1` to `U14`, and one front door for the UI, CLI, scripts and resume.
5. **Results (section 6):** live run with honest progress, a 100,000-row grid, per-engine groups, Receipts (plan claim against engine output), a sealed Record, exports that carry `record.json`.
6. **Design system (section 8):** exact dark and light tokens with measured contrast; an engine palette that **passes all-pairs colour-blind and normal-vision checks (re-run here)**; one 95.7 KB Inter subset; type, spacing, radii, shadows, motion and a component inventory with owners.
7. **Architecture (section 10):** React 18.3.1, Vite 8.3.4, TypeScript 5.9.3, Tailwind 4.3.3, TanStack Table 8.21.3 behind our grid; **16 streams (10 web, 6 backend)** with directory ownership and import rules so eight or more people can work in parallel.
8. **Backend contract (section 11):** the operations summarised here and specified in `docs/API_CONTRACT.md` (its Appendix A is the count of record: 141 operations, 119 new, 22 changed, plus the unchanged `GET /api/health`), 28 capability flags, the event scopes and payload shapes; the interface ships behind flags against a fake API.
9. **Build order and QA (sections 12 and 13):** milestones `M0` to `M6` with two usability gates (thin slice at M2, full journey at M4), an honesty suite `HT01` to `HT22`, a host-simulator install matrix, a visual-check matrix and release gates.
10. **Open and unverified (section 14, Appendix B):** 14 owner decisions with defaults, 18 risks, and an explicit list of what was verified by running and what was not. **Nothing here was built or user-tested.**

## Contents

- [0. How to read this document](#0-how-to-read-this-document)
- [1. Directives, laws, vocabulary, modes](#1-directives-laws-vocabulary-modes)
- [2. Information architecture, shell and cross-cutting behaviour](#2-information-architecture-shell-and-cross-cutting-behaviour)
- [3. Installer and Setup wizard](#3-installer-and-setup-wizard)
- [4. The new-screen journey](#4-the-new-screen-journey)
- [5. Flexibility model (binding requirements)](#5-flexibility-model-binding-requirements)
- [6. Running, results, comparison, record, export](#6-running-results-comparison-record-export)
- [7. Engines and tools, Doctor, Notices, Settings, lists, Examples](#7-engines-and-tools-doctor-notices-settings-lists-examples)
- [8. Design system](#8-design-system)
- [9. Accessibility, performance, offline operation, error philosophy](#9-accessibility-performance-offline-operation-error-philosophy)
- [10. Frontend architecture and file ownership](#10-frontend-architecture-and-file-ownership)
- [11. Backend contract](#11-backend-contract)
- [12. Build order](#12-build-order)
- [13. Test and QA plan](#13-test-and-qa-plan)
- [14. Risks and owner decisions](#14-risks-and-owner-decisions)
- [Appendix A. Registries and indexes](#appendix-a-registries-and-indexes)
- [Appendix B. What was verified by running, and what was not](#appendix-b-what-was-verified-by-running-and-what-was-not)
- [Open questions and known limits](#open-questions-and-known-limits)

---

## 0. How to read this document

### 0.1 What this document is for

Eight or more engineers must be able to build the interface in parallel without asking questions. Therefore:

- Every screen has a fixed anatomy (section 0.4): purpose, route, layout, controls with default, validation and microcopy,
  states, keyboard, acceptance criteria.
- Every acceptance criterion has an id (`AC-<screen>-<n>`). Test code names the id it proves (section 13).
- Every user-visible sentence in a **copy** block is final unless an owner decision (section 14) says otherwise. Copy lives in the
  message catalogue (section 9.4), never in components.
- Requirement words: **MUST**, **MUST NOT**, **SHOULD**, **MAY** are used in their RFC 2119 sense.

### 0.2 The merge: what was taken from which proposal

Winner by the judges' scoring: **guided-first**. The merge is: guided wizard by default, instrument-panel power features on
demand, transparency as the spine.

| # | Decision in this spec | Taken from | Why |
|---|---|---|---|
| MD1 | One question per step, margin notes, one next action on Home, Starter profile, goal cards, start-while-installing | guided-first | the only design for a first-time user; attacks time to first success |
| MD2 | The Sentence is server-written, tokenised, identical in wizard, run header, results, exports, record | guided-first, trust-and-transparency | one text for "what will happen" and "what happened" |
| MD3 | Reviewed is executed: `POST /api/runs {plan_id}`; the server answers 409 on open Decisions or a stale plan | guided-first, trust-and-transparency | a disabled button is not a gate |
| MD4 | Degrees-of-freedom matrix (seen, changed, recorded) is the acceptance checklist for directive 2; a gap is a defect | trust-and-transparency | makes "full control, know what is happening" checkable |
| MD5 | Receipts (planned claim, observed value, verdict) and a sealed Record with hashes | trust-and-transparency | trust is verified after the run, not asserted |
| MD6 | `Figure` component with eight value states; provenance popover with five parts and "Compare it with"; no blank cell | trust-and-transparency | missing is not zero is not "not applicable" |
| MD7 | Hetero groups other than water and a listed set of additives are a no-default Decision | trust-and-transparency, instrument-panel | a cofactor can define the pocket; there is no safe default |
| MD8 | Named, visible Policies that pre-answer a class of Decision | trust-and-transparency | removes alarm fatigue without silence |
| MD9 | Over-limit policy for unaudited remainder is a radio group with no preselection that blocks Start | instrument-panel | resolves the "skip and list" versus "stop and decide" inconsistency: the radio has two answers, skip and list or fail visibly, and none that stops the run |
| MD10 | Engine accent palette that passes all-pairs in both themes (section 8.3) | instrument-panel | guided-first and trust palettes fail all-pairs [V] |
| MD11 | Host simulator (`HF01` to `HF14`) with fault injection, Playwright drives every install row on one machine | instrument-panel | the matrix is testable without 14 machines |
| MD12 | Manifest fields `relocatable`, `rebuild_on`, `driver_min.verified`, `selftest`, `est_seconds`; host-fingerprint "machine changed, rebuild" | instrument-panel | hardware-bound builds must be detectable |
| MD13 | Minimal Status Strip, launch bar whose label states the consequence, generated Methods paragraph, live freeze preview | instrument-panel | power features on demand, without the telemetry dashboards |
| MD14 | Installer: "Existing installation" read-only card, "Sites contacted", "Will not touch", "Cancel after this component", diagnostics preview, stable state ids `S00` to `S47`, never clean caches Ligandry did not create | trust-and-transparency | protects the owner's real `~/.ligandry` |
| MD15 | Stack pins: TanStack Table 8.21.3 behind our `DataGrid`, TypeScript 5.9.x, React 18.3.1; Table 9, TypeScript 7 and Vitest majors are separate, tested upgrades | trust-and-transparency (and [V] here) | the registry's latest majors break the chosen toolchain |
| MD16 | One `EventSource` per page scope with epoch and `Last-Event-ID`; snapshot is truth; close on the terminal event. Status Strip polls | merge | multiplexing with Web Locks leader election was over-built |
| MD17 | Detached server and install job; closing the terminal never stops Ligandry or an install | instrument-panel (fixes a guided-first defect) | a novice closes the terminal as soon as the browser opens |
| MD18 | No legacy front door: the CLI, exported scripts, resume and the legacy `POST /api/runs` body all pass the same server-side audit gate | judges | directive 2 must hold outside the browser |
| MD19 | Product copy contains no reference to the previous interface; the owner's word "rigid body" is used for the explicit mode | judges | "fixed shape" hid the owner's own word |
| MD20 | Provenance marks are shown only when a value differs from its default or is derived, detected or managed; every figure still opens | merge | seven always-visible marks were a legend to learn |

### 0.3 Evidence tags

| Tag | Meaning |
|---|---|
| **[V]** | Verified by running it while writing this specification. Appendix B lists every check. |
| **[N]** | Established by a research note that ran it (`docs/design/notes/`, on this WSL2 host) |
| **[I]** | Inference. Not verified. MUST be verified before it is stated to a user as a fact |
| **[D]** | A decision of this specification (not a fact about the world) |

Every engine claim about Vina-GPU, Boltz-2 or DynamicBind is **[I]** and appears in the product with the chip "Not verified". No time
estimate is printed for them until a measurement exists.

### 0.4 Anatomy of a screen specification

Each screen section uses these headings in this order. Anything not listed is the global behaviour of section 2.9.

1. **Header line**: id, route, module owner (section 10.3), milestone (section 12), capability flags.
2. **Purpose** and **Entry and exit**.
3. **Layout**: an ASCII wireframe. Numbers inside wireframes are illustrative; real values come from the server.
4. **Controls**: table `control | default | validation | microcopy`. Microcopy in code format is final.
5. **States**: empty, loading, error, success and partial, where they differ from the global rule.
6. **Keyboard**.
7. **Acceptance criteria**: `AC-<screen>-<n>`, each testable by the layer named in brackets (U unit, C component, E2E, A11Y, V visual).

### 0.5 Mapping to `docs/PLAN.md` section 4b

The owner's plan names six screens; this specification keeps their purpose and gives them these homes.

| Plan section 4b | Where it lives here |
|---|---|
| **Command Center** (engine and backend health, device map, queue, recent runs) | `HOME` (next best action in Guided; the Bridge in Workbench), `ENGINES`, `DOCTOR`, the Status Strip. There is no queue and no scheduler yet, so none is drawn (11.2 lists what exists). |
| **Project Setup** (receptor, pocket in 3D, ligand library, engines and backends) | `NEW.*`: Target, Pocket, Molecules, Engines, then Flexibility and Review. Backends are not selectable until one exists. |
| **Engine Config** (schema-driven forms, presets, cost and time estimates) | `NEW.ENGINES`, with presets "Fast triage", "Balanced", "Max accuracy" and price tags |
| **Live Run** (pipeline graph, SSE log, per-engine progress, ETA) | `RUN.LIVE`, `RUN.PROBLEMS` |
| **Results Explorer** (virtualised table linked to charts, 3D pose viewer, pose compare, consensus view) | `RESULTS`, `MOLECULE`, `CONSENSUS`, `COMPARE`, `RECEIPTS`, `RECORD` |
| **Reports and Export** (CSV, PDBQT, SDF, PDF or HTML report, SLURM or bash) | `EXPORT` |
| Look and feel (dark-first "lab instrument", per-engine accent, tabular numerals, command palette, WCAG AA, reduced motion, Lighthouse 95 or above, brand identity, illustrated empty states, landing page) | section 8 and section 9; the landing page is `/setup` for a new install and `HOME` afterwards (there is no separate marketing page) |

### 0.6 Global conventions

- Units: angstrom is printed `Å`; energy `kcal/mol`; negative numbers use U+2212 `−`, never a hyphen; units are non-breaking and in a lighter weight.
- Dates and durations: relative text ("2 min ago") with the absolute time in the `title` and in the accessible description.
- Stable ids: notices and flags `ADG-*`, `GN-*`, `VG-*`, `B2-*`, `DB-*`, `X-*`, `T-*`, `E_*`, the Needs attention items `ENG-*`, `DISK-*`, `RUN-*` and `DRAFT-*` (2.5), flexibility flags (section 5.7), installer states `S00` to `S47`,
  preflight `P01` to `P17`, host fixtures `HF01` to `HF14`, honesty tests `HT01` to `HT22`, invariants `I1` to `I15` (ligand model) and `U1` to `U14` (interface),
  owner decisions `OD1` to `OD14`, milestones `M0` to `M6`.
- The API says **run**; the interface says **screen**. The word "run" appears in the interface only as a verb and in expert command lines.
- Capability flags (section 11.5) gate every feature whose backend does not exist yet. A gated control is shown disabled with a visible
  reason ("Not available yet in this version"); it is never hidden and never fake. A setting that is stored and shown but read by nothing in this version is the same case (7.4: `not_applied`).

---

## 1. Directives, laws, vocabulary, modes

### 1.1 The owner's directives (verbatim) and what they mean operationally

> 1. "The interface should be state of the art and user friendly to the point no documentation is necessary. Including the installation
>    process (it should also be as modular and compatible as possible considering multiple machine configurations, and for now only linux ubuntu)."
> 2. "VS_UI docked small molecules as rigid bodies - this should never happen; the user must have full control and know what is happening."

| Directive | Operational reading (binding) | Proof |
|---|---|---|
| 1a. No documentation necessary | A first-time wet-lab user finishes install, the Example, and her own screen using only what is on screen. Any question a participant asks aloud is a defect. There is no `/help` route and no documentation link that is required to finish a task. | usability protocol T1 to T5 (section 1.6) |
| 1b. Installation included | The installer has the same standard: terminal and browser faces, every failure with a stable code, one plain sentence, a cause, an effect and a fix button or copy-paste command. | section 3, host simulator (13.4) |
| 1c. Modular and compatible | Components are chosen by goal; the plan excludes what cannot run on this machine; every machine configuration in section 3.7 has defined behaviour. | `HF01` to `HF14` |
| 1d. Linux Ubuntu only for now | Ubuntu 20.04, 22.04, 24.04 and Ubuntu on WSL2; x86_64 first; aarch64 degrades. Everything else is refused with a reason (S04). | S04, S06, S14 |
| 2a. Never rigid silently | No code path in the interface, the server, the CLI, exported scripts or resume lowers a molecule's free-bond count without a recorded cause chosen by the user. | invariants I1 to I15, U1 to U14, HT03 to HT08 |
| 2b. Full control | Every scientific degree of freedom is visible, changeable and recorded (section 5.2). A gap is a defect. | the matrix in 5.2 is the acceptance checklist |
| 2c. Know what is happening | The Sentence, the run banner, the per-molecule audit, the engine-confirmed count and Receipts. | section 5.10, 6.8 |

### 1.2 The laws

These bind design and code. Each has a test (section 13). Violating one fails CI.

| # | Law | Prevents |
|---|---|---|
| L1 | **Plan before action.** No control starts work (a screen, an install, a cleanup) without showing a Plan the user can read. Review is a step, not a modal. | surprise installs and launches |
| L2 | **No rules in the page.** The browser renders facts the server computed (limits, audits, defaults, thresholds, estimates). The page contains no engine limit, no scientific threshold, no default value of its own. A lint rule forbids literals such as `57`, `256`, `2.0` used as limits. | a page that disagrees with the engine; the brief's "32 torsions" against the 57 the installed build accepts [N] |
| L3 | **Every number opens.** Hovering, clicking or pressing `Enter` on any figure opens a provenance popover (8.12). | invented or unexplained numbers |
| L4 | **Advanced hides controls, never facts.** Managed and advanced values are listed read-only in the Review. Flexibility controls are never inside "Advanced". | hidden behaviour |
| L5 | **Decisions, not warnings.** Anything that changes the science and needs a human is a Decision with options, consequences and no preselected risky option. It blocks Start. It is stored. A flag cannot be dismissed for good (I13). | the molecule that quietly docked rigid |
| L6 | **Missing is not zero is not "not applicable".** Every figure renders as one of eight states (8.12). A blank cell is a bug. Zero from an engine is a value. | silent blanks |
| L7 | **Say what the engine did, not what we hoped.** Engine output is parsed and quoted, never rewritten. Where an engine does not report a fact, the interface says "not verifiable". | rewritten stop reasons; GNINA prints no torsion count |
| L8 | **Be honest about how much we know.** Estimates and advice carry an evidence chip. An unmeasured engine shows "No estimate yet", never a plausible number. | fabricated time estimates |
| L9 | **Reproducible by default.** Seeds are concrete and recorded. The Plan is sealed at Start. The Record regenerates a screen or a script. | unrecorded random seeds |
| L10 | **The interface only touches what you chose.** No fallback changes the target, library, maps or pose silently; no telemetry; no network call not listed in Settings, Privacy (that list includes the PDB, AlphaFold DB and PubChem lookups, the connectivity probe behind `GET /api/network` and the install-time speed probe, 7.4, and the server refuses a call of its own to those hosts while Work offline or the switch of that feature is off); no `sudo`, ever. | substituted maps, silent downloads |
| L11 | **Server decides, browser renders.** One authority for validity: `POST /api/plan`. The browser validates syntax only. | duplicate rules drifting apart |
| L12 | **Colour is data.** A hue means an engine or a state, always with a glyph and a word. Everything is legible without colour and without motion. | colour-only meaning |

### 1.3 Vocabulary

The interface uses these words. The technical term lives in the popover, in Workbench expert views and in export column names.

| Interface word | Technical term | One-line popover (final copy) |
|---|---|---|
| **free bond** | torsion, `BRANCH` record | `A bond the docking engine is allowed to twist.` |
| **frozen bond** | non-rotatable bond that could rotate in principle | `A bond that could twist in principle but is held still, always with a reason.` |
| **rigid body (your choice)** | 0 torsions by explicit mode | `The molecule is docked as one fixed piece because you chose that.` |
| **no bond can rotate** | rigid by chemistry (no candidate bond) | `This molecule has nothing that twists, so one shape is all there is.` |
| **starting shape** | the single 3D conformer | `The one 3D shape Ligandry starts from. Rings, amides and stereochemistry stay as in it.` |
| **pocket** / **box** | search box, grid box | `The region of the protein where molecules are placed.` |
| **protein** | receptor | |
| **molecule** | ligand | |
| **screen** | run, campaign | `One docking or prediction job, from idea to results.` |
| **engine** | docking or prediction program | |
| **seed** | random seed | `A number that makes a random search repeatable.` |
| **score** | engine score (per-engine definitions) | each engine states unit and direction |

**Forbidden in product copy:** the previous interface's name; "converged" unless the engine reported convergence; "validated", "lead"
and "hit" except for a filter the user defined; "Oops", "Are you sure?", exclamation marks; "rigid" without "(your choice)" when naming the
mode; any other product name; emoji.

### 1.4 Modes

Two layout modes, one density setting, one expert toggle. They are independent.

| Setting | Values | Default | Effect |
|---|---|---|---|
| **Layout mode** | Guided, Workbench | Guided | Guided: margin notes open, one primary action, plain labels, price tags, status chips in the top bar. Workbench: margin notes closed, Inspector dock, full Status Strip, Bridge as Home option, Advanced groups inline, denser tables. Offered once, after the third finished screen ("Switch to the Workbench layout?"); always available in Settings, Appearance. |
| **Density** | Comfortable, Compact | Comfortable in Guided; Compact in Workbench data pages | Row heights and control heights (8.7) |
| **Expert controls** | off, on | off | SMARTS rules, ring opening below 7 atoms, raw command lines inline, raw files. Settings, Advanced. |
| **Theme** | Auto, Dark, Light | Auto (dark when the browser expresses no preference) | 8.2 |
| **Motion** | Auto, Reduce | Auto (follows the system) | 8.8 |

Nothing is gated by mode. The plan overview (4.0) lets an expert jump to Review at any time.

### 1.5 What the interface does not do

No product tour, no coach marks, no dismissible tips. No `alert()`, `confirm()`, `prompt()`. No toast for anything scientific, any failure or any
decision. No setting that silently changes because another changed (it becomes a Decision or a visible derived value). No auto-applied "fix"
to chemistry. No telemetry of any kind. No emoji or icon font. No claim of validation, convergence or "lead" status that the engine output does
not contain. No remote-backend selector until a remote backend exists. No flexible-receptor control until it works end to end.

### 1.6 How "no documentation is necessary" is tested

It is a hypothesis until measured. Protocol (run on the thin slice at milestone M2, again at M4 and before release; section 12):

| Task | Participants | Pass |
|---|---|---|
| **T1 Install** | 5 wet-lab biologists with no docking experience, a fresh Ubuntu 24.04 WSL2 host with an NVIDIA GPU, a Windows browser, only the one-line command | at least 4 of 5 reach a finished Example with no outside lookup and no question she cannot answer from the screen |
| **T2 First own screen** | the same people, their own PDB file and SMILES list | at least 4 of 5 complete a screen and answer correctly: which molecules were docked with free bonds, whether the protein moved, which seed, which hits are stable across engines |
| **T3 Recovery** | rehearsal set: over the limit, a PDBQT with zero free bonds, a macrocycle in GNINA | at least 90 percent correct recovery from the on-screen fix alone |
| **T4 Comprehension probe** | immediately after a finished screen, without looking back | at least 90 percent correct on eight questions: Were the molecules flexible? How many free bonds did the biggest have? Was the protein rigid? Which box size? Which seed? Which engine versions? Did anything fail or get skipped, and why? Which scores are comparable with which? |
| **T5 Expert pace** | 3 computational users | no slower than 1.5 times their own scripted setup; Workbench and the plan overview must not gate |

Also required: SUS at least 80. Every question asked aloud is logged as a defect and becomes a microcopy or flow fix, never a documentation page.

---

## 2. Information architecture, shell and cross-cutting behaviour

### 2.1 Objects

```
 Target (protein + preparation choices + hash) --\                      Engine --- Component (installed, verified, versioned)
                                                  +--> Draft --(server computes)--> PLAN --(you press Start)--> RECORD (sealed) --> Results
 Molecule set (molecules + audit + hash) --------/       |                               |                          |
                                                          +-- Decisions, flags            +-- Receipts               +-- Exports (carry the Record)
```

| UI noun | API resource | Notes |
|---|---|---|
| **Target** | `/api/receptors` | the file you gave, what Ligandry did to it, its hash; reusable across screens |
| **Molecule set** | `/api/libraries` | read, checked, named molecules with an audit; reusable |
| **Screen** | `/api/runs` | one job from idea to results |
| **Draft** | `/api/drafts` | an unfinished screen, stored on the server, autosaved |
| **Plan** | `/api/plan` | the server's complete description of what a screen will do; immutable once computed (`plan_id`, `plan_hash`) |
| **Record** | `/api/runs/{id}/record` | the sealed Plan plus everything observed; a screen's identity |
| **Receipts** | `/api/runs/{id}/receipts` | each claim of the Plan against what the engine reported |
| **Decision** | inside the Plan | a choice only a human can make, stored with the Record |
| **Policy** | `/api/settings/policies` | a named, visible pre-answer to a class of Decision |
| **Component** | `/api/components` | an installable part; **Engine** is a component that docks or predicts |

### 2.2 Shell

Guided layout (default):

```
 +-------------------------------------------------------------------------------------------------------+
 | [L] Ligandry   Screens > Example: TR vs 6 molecules       Ctrl+K [Search or run...]   [GPU 6.9/8.1 GB] |  top bar 48 px
 |                                                           [<> 2 need you] [bell 1] [install 43%] [?]   |
 +--------+------------------------------------------------------------------+---------------------------+
 | Home   |                                                                  |  ABOUT THIS STEP          |
 | Screens|   main content (max 880 px wizard column; data pages full width)  |  LIGANDRY NOTICED         |
 | Targets|                                                                  |  IF YOU ARE UNSURE        |
 | Molecul|                                                                  |  (margin notes, 320 px)   |
 | Engines|                                                                  |                           |
 | Doctor |                                                                  |                           |
 | Settings|  [Run banner: sticky on every page of a screen]                 |                           |
 +--------+------------------------------------------------------------------+---------------------------+
```

Workbench layout adds an **Inspector** (right dock, 360 px, `]` toggles; overlays below 1280 px) and a **Status Strip** (bottom, 28 px)
and replaces the margin notes with the Inspector:

```
 | * API  GPU0 [####-] 71% 5.2/8.0 GB | <> 2 decisions | Disk 412 GB | Install 43% | AD GN VG B2 DB CG |   Status Strip
```

| Region | Rule |
|---|---|
| **Rail** | Home, Screens, Campaigns, Targets, Molecules, Protonation, Engines, Doctor, Settings (bottom). Icon and label always in Guided; icon with accessible name when collapsed (`[`). The current item has `aria-current="page"` and a 2 px leading bar. |
| **Top bar** | Breadcrumb (object name plus its state: Draft, Running, Finished, Example), palette trigger, **GPU chip** (name, free VRAM; dot turns amber when an engine that has a self-test says `Check again`, 7.1: its self-test is missing, older than 7 days or was run on another graphics card; an engine with no self-test at all, Vina-GPU, never turns it, because `GET /api/status` says `has_selftest: false` for it), **Needs you** count (the open Decisions of the drafts, taken from the last Plan computed for each; a link to Screens; until the first status answer arrives the chip keeps its place and is not shown, so it never claims `Nothing needs you` before anything is known), **Notices bell** (7.3; every notice that is not snoozed, the Needs attention strip of Home shows the first three), **Install pill** (visible only while an install runs, is paused or needs input; it asks for the install's progress only while `GET /api/status` says an install is on, so with no install it makes no request at all), `?` (opens the palette scoped to "Why"; it never opens documentation). |
| **Status Strip** (Workbench) | Segments: the connection (`API`, a LED; its popover names the origin it is connected to and says it is updated every 5 s while the tab is visible), each GPU (`GPU0 3.1 GB/8.1 GB`, a button whose popover gives the name, memory and utilisation; what the platform does not expose reads `not available: <reason>`, never `0`; temperature and power are not shown), the Needs you count (a link to Screens), free disk on the data folder (a button; warns below 10 GB or 10 percent) and an engine monogram with its state for each engine the status document lists (six now, CellGemma's drawn in the neutral ink, 8.3; links to the engine's page). The install pill is in the top bar only. No queue, no telemetry history, no calibration store in v1. Data from `GET /api/status` polled every 5 s while the tab is visible, 30 s hidden, 2 s while an install runs. |
| **Margin notes** (Guided) | 320 px right rail. Three fixed blocks: **About this step** (at most two sentences, static, from the catalogue), **Ligandry noticed** (live facts from the Plan; each links to the control it concerns), **If you are unsure** (a recommended value with a **Use this** button; never prose only). Collapsible (`m`); closed by default in Workbench. A margin note never links outside the app. |
| **Inspector** (Workbench) | One dock for the thing selected or under the cursor: molecule audit summary, provenance, term definition, a pinned Decision. |
| **Run banner** | Sticky on every page of a screen (live, results, consensus, receipts, problems, record, export). It states the facts that change how a score must be read; it is never dismissible (copy in 2.8). |
| **Sentence bar** | Sticky at the bottom of every New-screen step (4.0). |

### 2.3 Route map

Routes are real URLs. The server falls back to `index.html` for unknown non-API paths that are routes of the page; a file that is not there is a 404 (anything under `assets/`, or a name with an extension that the browser is not opening as a page), so a tab left open across an update fails on the missing bundle instead of reading the page as script; `tests/test_web_hosting.py` already asserts
that `/screens/new/target` survives a reload [V]. Filter, sort, selection, pose and panel state live in the URL.

| Route | Screen id | Module (10.3) | Milestone | Flag |
|---|---|---|---|---|
| `/setup`, `/setup/check`, `/choose`, `/review`, `/install`, `/test`, `/done` | `SETUP.*` (outside the shell) | `features/setup` | M1 | `install_api` |
| `/` | `HOME` | `features/home` | M1 (state A) to M2 | |
| `/examples` | `EXAMPLES` | `features/examples` | M2 | `samples` |
| `/screens` | `SCREENS` | `features/screens-list` | M2 | |
| `/screens/new` | `NEW.OVERVIEW` | `features/screens-new/overview` | M3 | `plan_api` |
| `/screens/new/target` | `NEW.TARGET` | `features/screens-new/target` | M3 | `receptor_upload` |
| `/screens/new/pocket` | `NEW.POCKET` | `features/screens-new/pocket` | M3 | `box_suggest` |
| `/screens/new/molecules` | `NEW.MOLECULES` | `features/screens-new/molecules` | M3 | |
| `/screens/new/engines` | `NEW.ENGINES` | `features/screens-new/engines` | M3 | |
| `/screens/new/flexibility` | `NEW.FLEX` | `features/flexibility` | M4 | `flex_audit` |
| `/screens/new/review` | `NEW.REVIEW` | `features/screens-new/review` | M3 | `plan_api` |
| `/screens/:id` | `RUN.LIVE` (Live while running, Summary when finished) | `features/run` | M2 | |
| `/screens/:id/problems` | `RUN.PROBLEMS` | `features/run` | M2 | |
| `/screens/:id/results` | `RESULTS` | `features/results` | M2 | |
| `/screens/:id/results/:ligand` | `MOLECULE` | `features/molecule` | M2 (pose tab M5) | `pose_serving` |
| `/screens/:id/consensus` | `CONSENSUS` | `features/consensus` | M5 | `consensus_custom` |
| `/screens/:id/receipts` | `RECEIPTS` | `features/record` | M4 | `receipts` |
| `/screens/:id/record` | `RECORD` | `features/record` | M4 | `receipts` |
| `/screens/:id/export` | `EXPORT` | `features/export` | M5 | `export_jobs` |
| `/compare?a=&b=` | `COMPARE` | `features/compare` | M5 | |
| `/screens/:id/rescore` | `RESCORE` (7.5) | `features/rescore` | not planned in this specification | |
| `/campaigns`, `/campaigns/new`, `/campaigns/:id` | `CAMPAIGNS` (7.5) | `features/campaigns` | not planned in this specification | |
| `/targets`, `/targets/:id` | `TARGETS` | `features/targets` | M3 | |
| `/molecules`, `/molecules/:id` | `MOLECULES` | `features/molecule-sets` | M3 | |
| `/protonation` | `PROTONATION` (4.5) | `features/protonation` | not planned in this specification | |
| `/cabs`, `/cabs/new`, `/cabs/:studyId` | `CABS.*` (7.5) | `features/cabs` | not planned in this specification | `cabs_flex`, `cabs_peptide`, `cabs_dock` |
| `/submissions`, `/operator` | `SUBMISSIONS`, `OPERATOR` (7.5) | `features/hosted` | not planned in this specification | hosted builds only; `/operator` for an operator |
| `/engines`, `/engines/:id` | `ENGINES` | `features/engines-manager` | M1 | `install_api` |
| `/doctor` | `DOCTOR` | `features/doctor` | M1 | |
| `/settings/:section` (`appearance`, `computer`, `storage`, `network`, `privacy`, `policies`, `advanced`, `about`) | `SETTINGS.*` | `features/settings` | M1 | |
| `/__gallery` | component gallery | `apps/web/gallery` | M0 | dev and CI only |

There is no `/help` route and no documentation link anywhere. `about` lists versions, licences (generated from the lock file) and the
citations of the engines used. The pages that belong to one screen (Live, Problems, Results, Molecule, Consensus, Receipts, Record, Export, Rescore) read its id from the address and are keyed by it, so what was typed or chosen on one screen is not carried to another's; a route that names no screen goes to the Screens list and asks the server for nothing, and no page ever falls back to the id of a fixture. A tab left open across an upgrade that asks for a file the new build does not have is `E_STALE_PAGE` and reloads itself once (2.9).

### 2.4 URL conventions

- `?draft=<draft id>` on wizard routes. `?q=&sort=&f.<col>=&cols=&sel=` on results (a filtered view is a link). `?engine=&pose=&panel=&bond=` on a molecule
  deep-links to a bond in the audit. Encoding: `v=1` prefix, filters as a small DSL (`adg.dg<=-7;fb:0..31`), total decoding: unknown or stale state degrades to defaults
  with a visible note ("Ignored 1 filter this version does not know"). A filter value may hold any character: `;`, `%` and a leading `=` are written `%3B`, `%25` and `%3D` (`name~a%3Bb`), and the bounds of a range may carry an exponent (`dg:-1e-7..0`).
- The setup token travels only in the URL **fragment** (`#t=...`), is exchanged once and removed with `history.replaceState` (3.5).
- "Copy link" says "This link works on this computer only."

### 2.5 Screen HOME

Header: `/`, `features/home`, M1 to M2, no flag. **Purpose:** one next best action. Home never shows a dashboard of empty tiles.
**Entry:** after setup, from the rail, from the logo. **Exit:** the primary action.

Layout (Guided):

```
 +----------------------------------------------------------------------------------------------------+
 | NEEDS ATTENTION (2)   ! AutoDock-GPU was built for an RTX 5070 but this computer now has an RTX 4060  [Rebuild] |
 +----------------------------------------------------------------------------------------------------+
 |  Run the Example screen                                                                              |
 |  A real screen on real engines: 6 molecules against trypanothione reductase. About {duration} here.   |
 |                                                                       [ Run the Example screen ]     |
 +----------------------------------------------------------------------------------------------------+
  How a screen works   1 Protein and pocket   2 Molecules and torsions   3 Multi-engine docking   4 Poses and sealed record
  This computer   Ubuntu 24.04 (WSL2) - NVIDIA RTX 5070 Laptop, 8 GB - 444 GB free - 24 threads    [Details]
  Recent screens                          Drafts                             Engines
  ...                                     ...                                AutoDock-GPU Ready . GNINA Ready
```

The primary card is chosen by the first match of these server-computed rules (`GET /api/home`; the page applies no rule, L11):

| Order | Condition | Title and body (final copy) | Primary / secondary |
|---|---|---|---|
| 1 | An install was interrupted (its journal has no end and no process runs it) | `Setup was interrupted` / `Setup stopped while installing {component} ({percent}). Nothing is half-installed.` | **Resume setup** / Clean up |
| 2 | An install is running | `Installing {component}: {percent}` / `You can use what is already installed.` | **Watch** |
| 3 | A screen is running | `{engine} is docking: {done} of {total}` / `About {range} left (estimate).` | **Open screen** |
| 4 | A screen was interrupted (status `interrupted`: the server found it `running` or `queued` with no process at start-up and reconciled it, `RunStore.reconcile_interrupted`) | `This screen stopped when Ligandry stopped` / `Continue skips the {done} molecules that are finished.` (`molecule` for one): the screen has no process to resume, so **Continue** is the restart from its stored plan, the word its own page uses (6.1); only a paused screen is resumed | **Continue** / See what is done |
| 5 | A draft has open Decisions | `"{name}" needs {n} decisions before it can start` / | **Continue the draft** |
| 6 | No engine is installed whose program starts (`Ready`, `Check again` and `Update` count; an engine that needs repair or a rebuild does not) | `Set up Ligandry` / `Ligandry finds out what this computer can do and installs only what you choose.` | **Set up Ligandry** |
| 7 | An engine is installed and starts, and there are no screens | `Run the Example screen` / `A real screen on real engines: {n} molecules against {target}. About {duration} on this computer.` (the duration appears only after it was measured here) | **Run the Example screen** / Start my own screen |
| 8 | Otherwise | `Start a new screen` / the three most recent screens listed under it | **New screen** |

The **Needs attention** strip (above the card, at most three items, then `and N more`) lists the unresolved notices that the primary card is not already, as `GET /api/home` sends them (`attention`, `attention_more`; API_CONTRACT 7.10); the notices bell lists all of them, the card's own included (7.3). Each item has an id `<code>:<subject>`, a plain sentence, a fix button and a `blocking` flag. The items, most pressing first:

| Item | Id | Blocking |
|---|---|---|
| A part was built for another machine (the graphics card or the system changed since it was built, or the install folder was moved), fix **Rebuild for this computer** | `S42:machine` | yes, always |
| An engine cannot start or failed its last self-test; the code is the one its own record holds (`E_LIB_MISSING`, `E_WRONG_ARCH`, `E_EXEC_FORMAT`, `E_SELFTEST_FAILED`, `S35`), the fix is **Repair {engine}** or **Rebuild for this computer** | `<code>:<engine>` | only while no other engine can start |
| The data disk has less than 10 GB or 10 percent free | `DISK-LOW:data` | no |
| An engine's self-test is missing, older than 7 days or was run on another graphics card (an engine that has no self-test is not listed), fix **Run the self-test** | `ENG-STALE:<engine>` | no |
| A draft waits for Decisions, fix **Continue the draft** | `DRAFT-DECISIONS:<draft id>` | no |
| A screen stopped when Ligandry stopped, fix **See the screen** | `RUN-STOPPED:<run id>` | no |

The draft or the screen that is the primary card (rules 5 and 4) is not listed twice, and an install is never an item: an interrupted or a running install is the card (rules 1 and 2). A screen that Quit or `ligandry stop` stopped is `stopped`, as if the Stop button had been pressed, and is not listed: rule 4 and the `RUN-STOPPED` item are for a server that died, or was killed, before its screens had stopped (SEC-7). A blocking item shows `Cannot be snoozed`; any other has **Snooze for 7 days**, and a snoozed item is left out of the strip, of the bell and of the count until its date (`POST /api/home/attention/{id}/snooze`; the snoozes are the only thing stored, in `<data>/notices.json`). An item resolves itself when the check behind it passes. The strip shows the first three of that list, and the Notices bell (7.3) lists the whole of it (`GET /api/home/attention`: every notice that is not snoozed, most pressing first, including the one the card is about), so the number on the bell is the length of its list and the `attention` count of `GET /api/status` is the same number.

Under the card, **How a screen works** names the four stages of a screen (Protein and pocket, Molecules and torsions, Multi-engine docking, Poses and sealed record), each with a link to Targets, Molecules, Engines and New screen; it is fixed text from the catalogue with no number and no state. **This computer** is one line from the server (`computer.line`: `Ubuntu 24.04 (WSL2) – NVIDIA RTX 5070 Laptop, 8 GB – 444 GB free – 24 threads`, with `no graphics card` where the card would be) and a **Details** link to Settings, Computer.

**Workbench Home (Bridge).** Fixed panels (no rearranging): *Needs you* (Decisions), *Running*, *Recent screens*, *Engines* (monogram tile with state, version, **probed
limits with date**, last self-test), *Devices* (GPU name, free VRAM, utilisation or `not available: <reason>`), *Storage*, *Install*. The Bridge is a Settings choice
("Home shows: Next step / Bridge"); it is offered, never forced.

| State | Behaviour |
|---|---|
| Loading | The primary card shows a skeleton after 120 ms. The strip and lists load independently. |
| Empty list | "No screens yet" with the Example action. |
| Error (`/api/home` fails) | `Ligandry could not work out what to do next.` `[Try again]` `[Open Doctor]`; the rail still works. |
| Success | The card, strip and lists. |

Keyboard: `Tab` order is strip, primary card, secondary actions, lists. `Enter` activates the focused card action. `n` (single-key shortcuts on) starts a new screen.

Acceptance:
- **AC-HOME-01** With no engine installed Home shows rule 6 and no other primary card. [E2E]
- **AC-HOME-02** With an interrupted install journal Home shows rule 1 above all later rules. [E2E, host simulator]
- **AC-HOME-03** The page contains no condition logic: the rule that fired is `rule_id` in the response and is rendered, not computed. [C]
- **AC-HOME-04** No dashboard tile is rendered in Guided layout. [C]
- **AC-HOME-05** Axe reports no serious or critical violation in dark, light, forced colours. [A11Y]

### 2.6 Command palette

`Ctrl+K` from anywhere (also `Cmd+K`). An accelerator only: every action exists in the visible interface. Built on `cmdk`. Closing it (`Esc`, or an entry that stays on the page) gives the focus back to the element that had it when the palette opened, so a keyboard user keeps their place (WCAG 2.4.3); it does not when that element is gone, when nothing had the focus, or when the chosen action put the focus somewhere itself (`Why is Start blocked?` lands on the open Decision). Dialogs and sheets do the same.

| Group | Entries (plain words; each row shows its shortcut and one-line consequence) |
|---|---|
| Do | `New screen`, `Open the last screen`, `Add a protein`, `Add molecules`, `Run the Example screen`, `Check everything` (Doctor), `Install {engine}` (one entry per component), `Resume setup` (when applicable), `Export CSV of the selected rows` (on results), `Duplicate this screen with changes`, `Quit Ligandry` |
| Show | `Show the command for {engine}`, `Show provenance everywhere` (toggles the always-visible provenance marks), `Show expert controls`, `Switch to light theme`, `Switch layout to Workbench`, `Copy link to this view` |
| Why | `Why can't I use {engine}?` (opens the Doctor row), `Why is Start blocked?` (focuses the first open Decision), `Explain {term}` (75 terms, Appendix A.5; on data pages the hovercard adds "On your data": for "free bond" the molecule's free bonds are highlighted) |
| Find | molecule names, screens, targets, flag ids, decision ids |

Empty query shows the five most recent and the context-sensitive actions. No results: `Nothing matches "{query}".` and the three nearest verbs.

### 2.7 Global keyboard map

| Keys | Action | Scope |
|---|---|---|
| `Ctrl+K` | command palette | everywhere |
| `?` | shortcut sheet for the keys valid right now | outside text fields |
| `g` then `h` / `s` / `e` / `d` | go to Home / Screens / Engines / Doctor | outside text fields |
| `[` | collapse or expand the rail | outside text fields |
| `]` | toggle the Inspector | Workbench, outside text fields |
| `m` | toggle margin notes | Guided, outside text fields |
| `/` | focus the search or filter box of the page | lists and results |
| `Alt+Left`, `Alt+Right` | previous or next step | New screen, Setup |
| `Ctrl+Enter` | the page's primary action (Continue, Start) | wizard |
| `Ctrl+S` | save the draft now and announce "Draft saved" | New screen |
| `Ctrl+Z`, `Ctrl+Shift+Z` (also `Ctrl+Y`) | undo, redo | box editor, freeze assistant, **the settings of the wizard** (outside text fields; inside a field `Ctrl+Z` keeps undoing the typing; the box editor keeps priority while it has something to undo) |
| `Alt+Backspace` | reset the setting under the cursor to its default | any setting row of the wizard |
| `Esc` | close the topmost overlay; never closes a Decision card | overlays |

Single-letter shortcuts (everything except `Ctrl` chords) MUST be inactive inside text fields, listed in the palette, and can be switched off
in Settings, Appearance, Keyboard (WCAG 2.1.4). Tables and grids follow the ARIA grid pattern (9.1).

### 2.8 Cross-cutting components and behaviours

**Sentence.** A server-built list of clauses; each clause is text and slot parts (11.4). The page styles and links the slots; the copy exists once, on the server. Underline carries
the clause status and the accessible description repeats it in words: dotted = default, solid = chosen by you, wavy with a triangle = a Decision is open. Clicking a slot
scrolls to and focuses its control. The same Sentence, in past tense, heads the run, the results, every export and the Record (HT10). Example (final form):

> `Docking 1,204 molecules (all free to bend: median 7 free bonds, longest 31) into the pocket of chains A and B of tr.pdb (30.0 × 26.3 × 26.3 Å at 58.99, 58.47, 49.19) with AutoDock-GPU (Balanced) and GNINA (re-scoring). The protein is held rigid. Waters and FAD, NDP are removed. Seed 8415. About 3 h 50 min on this computer (estimate, measured on similar).`

**Draft autosave.** First edit creates the draft (`POST /api/drafts`); later edits send a JSON merge patch with the draft `ETag` (`If-Match`), debounced 800 ms, serialised per draft.
Status text beside the title: `Draft saved 12:04` (announced politely once per minute); on failure `Not saved: Ligandry is not responding. Your last change is kept in this tab.`
and a visible retry. A conflict shows: `This draft changed in another tab.` `[See differences]` `[Keep mine]` `[Take theirs]`.
A link that names a draft this page cannot edit (`?draft=`, for example Back from a screen's page) shows a heads-up banner on every step instead of an empty setup that looks new: `The draft of this link already started a screen` (`Its setup is sealed with that screen, so it cannot be changed here. What you set on this page goes into a new draft.`) with **Open the screen**, or `The draft of this link is not here` (`It was deleted, or the link is not right. What you set on this page goes into a new draft.`) with **Open the Screens list**. The banner goes when the first edit makes the draft the work goes into.

**Plan loop.** After every meaningful change the client debounces 250 ms and calls `POST /api/plan` with the draft, aborting the stale request. A response whose `draft_hash` is not the latest
is dropped. Only affected clauses and panel items show a skeleton ("Updating"), never the whole page. Past 1.5 s the Plan panel names what is computing ("Auditing molecule 412 of 1,204").
Controls never freeze. The response is immutable and keyed by `plan_hash`.

**Decision card.** A `fieldset` with a `legend` (the question). 2 to 4 radio options, each with a label that names the consequence and a one-line consequence. The recommended option is marked
`Recommended` and has a **Use this** shortcut; it is never preselected when its choice is risky (rigid, skip, over-limit, hetero group). A single button **Apply my choice** is disabled with
`Choose one of the options first.` until an option is chosen, then reads `Apply: {option}` and so names the consequence (`Apply: Skip them only for AutoDock-GPU`). At most three cards are expanded in the inbox; the rest are a counted list. A resolved Decision stays visible as a chip in the
Review and the Record with the time and can be changed until Start. `Esc` never dismisses a Decision.
A Decision about the target (a hetero group, a non-standard residue) belongs to the target: its answer is saved through the target (`PATCH /api/receptors/{id}` with the choices of the option's patch), not written on the draft first, so the Plan can never say `Decided` for a choice the server did not take. While that request runs the button shows `Saving your answer.` and cannot be pressed twice; if the server refuses, the card stays open with the option still chosen and an error panel under it (what happened, why, what to do), so the answer can be tried again. An option that needs a written acknowledgement (rigid body) is answered on the Flexibility step, where the button reads `Acknowledge: {option}`.
An option that the server lists and will not take now (`available: false`, with its reason in `why_not`) is a disabled radio with the server's reason as text beside it (linked with `aria-describedby`; `This option cannot be chosen now.` when the server gave none), has no **Use this** and is never the chosen option, not even one that was answered before it became unavailable and is being changed. Today these are the Boltz-2 alignment's own-file option (always: the file is the engine's own `msa` setting, so the answer has no room for it), the ColabFold server while Work offline is on, and `Re-prepare` for a molecule that has no structure or SMILES. A Decision that names no molecule (a cofactor, an alignment, a box, a metal model: the server sends `affects.ligands` 0) says `Affects the whole screen`, not `Affects 0 molecules`.
The **`salts`** Decision (4.3) has no radio and no **Apply**: its answer is the molecule set's, given on each entry (`Keep the largest` or `Reject`), and the server takes neither option as the card's answer. The card says `This is answered on each entry of the molecule set, not here: on the Molecules step, choose Keep the largest or Reject for each one.`, names up to five of the entries that wait (`Entries that need a choice: {names} and {count} more.`) and has one button, `Choose on the Molecules step` (the fix the server sends as the Decision's `link`, or that step when it sends none).

**Policy.** A Policy is named, saved in Settings, Policies, and pre-answers one class of Decision. Allowed classes: `over_limit` (skip and list, fail visibly; the one answer serves the Decision of molecules found over the limit and the radio for the unaudited remainder of 4.6), `supplied_pdbqt`
(re-prepare when a structure or SMILES exists, otherwise ask), `engine_cannot_honour` (run with the stated change, skip for that engine). A Policy MUST NOT answer `rigid_ack`, `hetero_group`,
`msa_server`, `box_conflict`, `nonstandard_residue`, `metal_model` or `salts`. A Policy that answered a Decision is printed in the Sentence ("over-limit molecules: skipped and listed (your policy 'Triage')"), in the
run banner, in the results header and in the Record. There is no silent policy and no default policy. A Policy that an earlier version saved with an answer no screen could carry out is not loaded any more, and a draft that lists a Policy that no longer exists gets the heads-up `The policy '{policy}' no longer exists` (`E_POLICY_UNKNOWN`; `Its Decisions are open again.`).

**Why-not.** Every disabled control shows a visible reason as text next to it (never only a tooltip), linked with `aria-describedby`, and a fix link when one exists:
`Vina-GPU needs OpenCL. This computer has none. [See why]` (not shown when the installed Vina-GPU component carries its own runtime, which it does on an NVIDIA card with no OpenCL). No dead buttons.

**Price tag.** `PriceTag` shows time, disk, GPU memory and risk for a choice, computed for this molecule set on this machine, each with an evidence chip. Where nothing was measured:
`No estimate yet. The first batch will tell us.`

**Evidence chips.** Values `measured_here`, `your_history`, `engine_docs`, `estimate`, `unverified`. Labels: `Measured here`, `From your runs`, `From the engine's documentation`, `Estimate`, `Not verified`.
`Estimate` and `Not verified` are always visible; the others appear in the provenance popover or when "Show provenance everywhere" is on. A guideline older than the engine version it was
measured on is marked `Stale`.

**Run banner (final copy).**
`Protein held rigid · Molecules: all free to bend (median 7, longest 31) · Seed 8415 · 3 skipped by your choice · Plan a3f9c2`.
With a rigid-body choice it adds a **RIGID BODY (your choice)** stamp (text and icon, bordered, never colour alone) that appears on every page of the screen and in every export.
With an engine change it adds `2 large rings are fixed in GNINA`. A link opens the molecule ledger.

### 2.9 Global states and behaviours

| Situation | Behaviour (final copy where given) |
|---|---|
| **Loading** | Skeleton after 120 ms (no flash for fast responses). A spinner only where the shape is unknown, with elapsed text after 3 s. Input is never blocked. |
| **Empty** | One short sentence, a line illustration (three exist: no target, no molecules, no results) and exactly one primary action. |
| **Error at smallest scope** | `ErrorPanel` with four parts: **What happened**, **Why**, **What it affects**, **What to do** (button or copyable command), plus the stable code in mono and **Copy details**; when the browser will not copy (plain `http`, a refused permission) the details appear in a read-only box to select and copy by hand: `Your browser did not allow copying. Select the text below and copy it yourself.` Never replaces the whole page for a local failure. |
| **Route error boundary** | `Something broke in this view. Your work is saved.` `[Reload this view]` `[Copy details]` `[Open Doctor]` and `Code E_INTERNAL, id 7f3a`. Stack traces stay in the console and the local log file. A file of the page that cannot be loaded is not a server problem: the build names its files with a hash, so a tab left open across an upgrade asks for files the new install no longer has. That is `E_STALE_PAGE`, in the words `Ligandry could not load a file of this page. It was probably updated while this tab was open, and the file belongs to the version that was installed before.` and `Reload the page. It loads the version that is installed now.` The page reloads itself once for each missing file (never more than three reloads a minute, and not at all where the browser keeps no session storage), and its **Reload this view** button is a real reload of the page at the same address; every other error keeps the soft retry. A request that fails because of such a file never reads `Ligandry is not responding` either. |
| **Server not responding** | Top banner `Ligandry is not responding.` with `Start it again from a terminal:` the command `ligandry open` and `Your draft is kept in this tab.` The open page keeps its draft in memory and `localStorage` (try/catch). The banner follows the latest answer of `GET /api/health`: it appears at the first failed check and stays until a check succeeds (checks run every 15 s, every 4 s while the server is down), and `Reconnected.` then shows once, for 4 s. |
| **The database of screens cannot be read** | A page that lists, opens or starts a screen shows the error panel `Ligandry cannot read its database of screens` (503 `E_DB_UNREADABLE`): the cause names the file and what is wrong with it, the effect is `No screen can be listed, opened or started until this is fixed. The folders of your screens and your molecule sets are not touched.`, and what to do is `Restore ligandry.db from a backup, or move it away so Ligandry makes a new one, then try again.` Ligandry never moves or repairs the file itself; a database that failed to open is tried again on the next request, so the page works as soon as the file is fixed. |
| **Not signed in** | `This window is not signed in.` `Press Enter in the terminal where Ligandry is running to get a fresh link, or run ligandry open.` |
| **Offline** | Features that need the internet carry a globe glyph and are disabled with a reason and an alternative: `Needs the internet. You have been offline since 12:04.` `Upload the file instead.` State from `GET /api/network` (probe cached 60 s; the probe is itself a network call, listed in Settings, Privacy, and it never runs while "Work offline" is on: offline then means offline by declaration, not by measurement) and the "Work offline" switch. A request that reaches the server anyway (a script, another tab) is refused there, 409 `E_OFFLINE`, before anything is sent (7.4). |
| **Stale data** | New results: a pill `Show 37 new results`; rows never move under the cursor. A Plan that changed: `Changed since you looked: box centre` with a diff before Start is enabled. |
| **Confirmations** | Only dialogs whose primary button names the consequence ("Stop and discard the batch"). Reversible actions never ask; cheap irreversible ones offer Undo for 8 s. |
| **Toasts** | Transient confirmations only (`Copied`, `Draft saved`). Never for a failure, a scientific fact or a Decision. Two exceptions, both for chrome that has no region of its own for an error panel. A fix that copies a command: when the browser will not copy, its toast carries the command: `Could not copy it. Select it here and copy it yourself: {text}`. A change of theme or layout made from the top bar or the command palette: it applies in this tab at once, and when the write to the server fails the toast says `Your choice applies here but was not saved: {what happened}`, so the person does not meet the old choice next session without a word (Settings, Appearance shows the same failure as an error panel under the control instead, 7.4). Every button that copies something (details, a command, a link, the JSON of a check, a SMILES) goes through one function that never throws and never leaves a refusal unhandled, tries the older copy route when the Clipboard API is closed to the page (plain `http` on a LAN name, a refused permission), and says so when nothing works, with the text to select. |
| **Time** | No time limits. A stale setup token shows the "not signed in" message, not an error. |

### 2.10 Responsive behaviour

Breakpoints 640, 1024, 1280, 1680. Gutters 16 px (phone), 24 px (tablet), 32 px (desktop). All forms and wizard steps reflow to 320 px and 400 percent zoom (WCAG 1.4.10).
Data-heavy views that cannot reflow offer their twin instead of breaking: the 3D box editor shows the numeric panel and residue list; the ledger and results grid scroll inside their own region and
offer a card list below 640 px; charts show their table view. Below 1280 px the Inspector overlays. Monitoring pages (Home, Live, Results summary) are laid out and tested at 360 px.

---

## 3. Installer and Setup wizard

Scope: Ubuntu 20.04, 22.04, 24.04 and Ubuntu on WSL2, x86_64 first, aarch64 where the manifests allow. Facts come from
`docs/design/notes/install-map.md` `[N]` unless tagged otherwise. The installer is **one engine with two faces**: the terminal and the browser render the
same structured events, so they cannot disagree.

### 3.1 Principles (binding)

| # | Principle | Consequence |
|---|---|---|
| I-1 | **No sudo, ever.** Ligandry never calls it and never asks for a password. | System packages are copy-paste blocks with a "Check again" button (3.9). |
| I-2 | **Plan first, in full.** Nothing is downloaded before the user has seen every step, size, host and build. | The Review step is the dry run (`SETUP.REVIEW`). |
| I-3 | **Every byte is accounted for.** | Two numbers per component (`download_mb`, `disk_mb`) computed for this machine; free space checked on the prefix, cache and temp filesystems with a 15 percent margin. |
| I-4 | **Two faces, one event stream.** | No feature exists in only one face; either can drive; either can be closed. |
| I-5 | **The job outlives the window.** The server and the install job run detached (own session and process group) with a journal. | Closing the tab, the terminal or the lid never corrupts anything; the next start offers Resume (S32). |
| I-6 | **Installed means verified.** Each component ends with a smoke test that runs the real thing (an engine docks a tiny molecule). | A half-installed component is rolled back or resumable, never "installed". `--version` is not a test [N]. |
| I-7 | **Failure is per component and per step.** | One failure never aborts independent ones; retry only that step; rollback only for corrupt or incompatible results, never for a network blink. |
| I-8 | **Honest about the machine.** Detected values show their source ("from nvidia-smi"). | No machine constant anywhere. |
| I-9 | **Reversible.** Caches live inside the prefix; user data lives outside it. | Remove returns the space; repair and uninstall never touch screens, molecule sets or maps (3.14). |
| I-10 | **Only what was selected.** | Nothing silent: the Review lists sites contacted and what will not be touched. |
| I-11 | **Never touch what Ligandry did not create.** | No shell-profile edits, no cleaning of other programs' caches (uv, pip, conda caches outside the prefix are shown for information only), no other Python or conda environments. |

### 3.2 What must exist before any installer UI is built (P0 prerequisites)

The documented install path does not produce a runnable interface today [N]: the launcher environment built by `install.sh` has no `uvicorn`, the wheel contains no
`ligandry/web/`, `$PREFIX/bin` is not on `PATH`, the script needs a source checkout, and a failed download is masked by the pipe. I re-read `install.sh` and
`pyproject.toml`: they still match what the notes describe [V]. The five installer routers (`install`, `plan`, `poses`, `receptors`, `samples`) are stubs of 190 to 205 bytes and
`ligandry/web/index.html` is a 447-byte placeholder [V]. These are P0, owned by backend stream **B1** (10.3), and gate milestone M1:

| Fix | Why the wizard needs it | Test |
|---|---|---|
| `ligandry/web/` is built by `npm run build` and included via `package-data`; the launcher environment is installed **with the `server` extra** | the server must start before anything else is installed | `tests/test_packaging.py` builds the wheel and asserts `ligandry/web/index.html`, its assets, and `import uvicorn` in the launcher. Review 2026-12 (read, not run): `pyproject.toml` declares the `server` extra, the `web/**` package data and the `ligandry._testing` exclusion; `install.sh` installs the wheel with the `server` extra into the launcher environment; `tests/test_packaging.py` builds the wheel from a copy of the checkout, asserts that it carries the interface and the manifests, no test hook and the `server` extra in its metadata, and runs `install.sh` end to end against a local server (existing installs, upgrades, downgrades, checksums, a placeholder interface refused) |
| `ligandry serve` refuses to serve the placeholder page (it carries `<meta name="ligandry-placeholder">`) | an empty page is worse than an error | unit test; message `This install has no web interface. Reinstall Ligandry.` Review 2026-10-14: `apps/web/placeholder/index.html` carries the meta tag and `app.py` gained a `web_state()` check; `tests/test_web_hosting.py` was failing at review time while that change landed |
| `core` is the launcher itself (installed by the bootstrap), not a second environment | removes the dead `envs/core` | manifest test |
| Bootstrap fetches a **pinned** `uv` and its `.sha256` from a release URL (not the astral script), checks every download's exit status, falls back curl, wget, Python `urllib` | the first failure must be named, not `uv: not found` [N] | shell test with a local HTTP server and with the fetcher removed from `PATH` |
| Bootstrap installs a **wheel** (release asset, local file or bundled wheelhouse), never a source tree | one-line install without a git clone; read-only checkouts break `uv pip install $SRC` | shell test |
| `~/.local/bin/ligandry` symlink; no shell-profile edits | `ligandry` works in the next terminal | shell test |
| Manifests gain `title` and `why` per step, `download_mb`, `disk_mb`, `min_glibc`, `cuda_min`, `gpu_min_cc`, `needs_tools`, `needs_libs` (with apt package), pinned versions and sha256, `check`, `selftest`, `est_seconds`, `relocatable`, `rebuild_on`, `hosts` (3.11) | the plan screen is built from them, not from UI constants | manifest schema test over `components/*.toml` |
| `cuda-runtime` is split into **`cuda-core`** (cudart, curand) and **`cuda-dnn`** (cuDNN, cuBLAS, cuFFT, cuSPARSE, cuSOLVER) | AutoDock-GPU's release binary needs only `libcudart.so.12`, `libcurand.so.10`, `libgomp.so.1`, while GNINA needs the full set [N, ELF `NEEDED` lists]. Review 2026-10-14: both manifests exist; `cuda-core.toml` records 72 MB to download (cudart 3.5 MB plus cuRAND 68.3 MB, PyPI wheel sizes read by the manifest author on 2026-10-14) and an **unmeasured** 170 MB on disk [I]; `cuda-dnn.toml` records 2,345 MB to download and 3.5 GB on disk [N]. The old combined `cuda-runtime` manifest is `hidden` and `provides` both, so the owner's existing prefix keeps working | the unpacked size is measured on the first install and recorded in `state.json` before it is printed |
| Atomic, locked `state.json` (`.tmp`, fsync, rename; `.bak`), journal `<prefix>/.install/<id>.jsonl`, lock `<prefix>/.install.lock` (pid, id), own process groups, streamed output | cancel, resume, live logs | fault-injection tests (3.12). Review 2026-10-14: written in `ligandry/installer/state.py` and `ligandry/installer/errors.py`, but that directory is shadowed by the module `ligandry/installer.py` (no `__init__.py`; `import ligandry.installer.errors` fails: "'ligandry.installer' is not a package", run on 2026-10-14), so nothing can use it until B2 renames one of the two |
| User data separated from the prefix: `LIGANDRY_DATA`, default `~/.local/share/ligandry` | repair and uninstall can never touch screens or caches of maps (3.14) | unit test. Review 2026-10-14: `ligandry/paths.py` resolves `LIGANDRY_DATA`; the run store, libraries and targets still open under the prefix (`get_home()`), so the separation is declared, not yet applied |
| Security model of 3.5 implemented **before** any install endpoint exists | the install endpoints download and execute code | DNS-rebinding test (HT19). Review 2026-10-14: `ligandry/api/session.py` (token, cookie, `SessionGuard`) is wired in `app.py`; `tests/` had not been updated for the guard at review time (every cookie-less `TestClient` call answered 403), see "Open questions and known limits" |
| Response models for every endpoint and a `StreamEvent` union in the OpenAPI document | `openapi-typescript` produced almost-untyped output from today's API [N: reported by the proposal's run of the generator; I counted the 23 operations from the routers, not the schemas] | CI diff of the generated client |

### 3.3 Distribution and the bootstrap

**The command** (the URL is owner decision OD1; `<INSTALL_URL>` is a placeholder until it is decided):

```
curl -fsSL <INSTALL_URL> | sh
```

Alternatives that MUST also work: `wget -qO- <INSTALL_URL> | sh`; `./install.sh` from a checkout; and, once published, `pipx install ligandry && ligandry setup` [I: needs a package index entry].
Every one ends in the same place: `ligandry setup`.

**Bootstrap behaviour** (POSIX `sh`, no bashisms, about 150 lines, `set -eu`; `/bin/sh` is dash and has no `pipefail` [N]):

| Step | What it does | On failure |
|---|---|---|
| 1. Look | reads `/etc/os-release`, `uname -m`, `getconf GNU_LIBC_VERSION`, WSL kind, `id -u`, free disk and filesystem type of the prefix, the fetcher (`curl`, `wget`, `python3` with a working CA store) | unsupported system: exit 4; no fetcher: exit 3 |
| 2. Existing install? | if `<prefix>/state.json` exists, print the existing-installation lines (S01); **no installed part is ever touched**. A launcher of the same version is kept and opened; so is a newer one (`Ligandry {version} is newer than this installer ({version}), so it is kept. To go back to {version} anyway: add --allow-downgrade`), because parts written by newer code would be read by older code; an older launcher is replaced once the new one works (`Updating launcher from {old} to {new}; installed parts are untouched.`); a missing launcher is added (`Its launcher is missing, so only the launcher is added now; no installed part is changed.`) | n/a |
| 3. Fetch uv | pinned version URL plus `.sha256`; download to a temporary file, verify with `sha256sum`, then move to `<prefix>/bin/uv` | exit 5 (network) or 1 (checksum), with the failing host named |
| 4. Make the launcher | `uv venv --relocatable --python 3.12 <prefix>/envs/launcher.new` (built **beside** the working launcher, relocatable so that its scripts survive the rename), then install the Ligandry wheel with the `server` extra; verify `import ligandry, uvicorn` and that `ligandry/web/index.html` exists and is not the placeholder. Only then is a running older server stopped and `launcher.new` renamed to `launcher` (a failed rename puts the old one back). Whatever ends the run removes `launcher.new` | exit 1 with the last 20 lines and `Your existing Ligandry ({version}) was left as it was.` |
| 5. Link | `~/.local/bin/ligandry` (a symlink, created with `mkdir -p`); if `~/.local/bin` is not on `PATH` now, print the full path and say the next login will find it [I: Ubuntu's default profile adds it when the directory exists] | warning only |
| 6. Hand over | `exec ligandry setup` (`ligandry open` when this run replaced an older launcher) | n/a |

Refuses to run as root unless `--allow-root` (S37). Options: `--no-browser`, `--no-wait`, `--port N` (these three go to `ligandry setup`), `--prefix DIR`, `--allow-root`, `--allow-unsupported`, `--allow-downgrade` (also `LIGANDRY_ALLOW_DOWNGRADE=1`). Honours `LIGANDRY_HOME`, `HTTPS_PROXY`, `NO_PROXY`, `SSL_CERT_FILE`. The install folder is made absolute first (a `~` or a relative path is resolved), because the link in `~/.local/bin`, the shortcuts and the server name it from other places. A GitHub token (`LIGANDRY_GITHUB_TOKEN`, `GITHUB_TOKEN`, `GH_TOKEN`) is sent only to GitHub hosts: wget never carries it (it would hand a custom header on to the host a redirect leads to) and the Python fetcher drops it on a redirect to another host. Never edits `.bashrc`, `.profile` or `PATH`.

**Exit codes** (identical for the bootstrap, `ligandry setup` and `ligandry install`):

| Code | Meaning |
|---|---|
| 0 | ready |
| 1 | failed (unexpected; the message names the step) |
| 2 | usage error |
| 3 | a system package is needed (the exact command is printed) |
| 4 | unsupported system |
| 5 | network unreachable |
| 6 | not enough disk |
| 7 | finished with failed components (partial) |
| 130 | cancelled |

### 3.4 The terminal face

Output is ASCII-safe (`[ok]`, `[..]`, `[!!]`), honours `NO_COLOR`, falls back to plain lines when stdout is not a TTY or `TERM=dumb`, and never uses emoji. At most eight lines
of summary; a progress line updates in place only when a download takes longer than 3 s.

**3.4.1 One command, zero questions when a browser exists** (final copy):

```
$ curl -fsSL <INSTALL_URL> | sh

Ligandry setup  -  everything goes into ~/.ligandry, no sudo needed

  [ok] This computer   Ubuntu 24.04 (WSL2), x86_64, 24 threads, 20 GB memory
  [ok] Disk space      444 GB free
  [ok] Internet        github.com, pypi.org, conda.anaconda.org reachable
  [ok] Package tool    uv downloaded and checked (39 MB)
  [ok] Ligandry 0.1.0  ready (Python 3.12)
  [ok] Started         Ligandry is running on this computer only

  Finish setup in your browser:   http://127.0.0.1:8000     (opened for you)
  Closed it by mistake? Press Enter here to open it again.
  You can close this window. Ligandry keeps running; stop it with: ligandry stop
```

**3.4.2 When the terminal cannot continue** (each names the fix; exit code in parentheses):

```
  [!!] Downloads       neither curl nor wget is installed, and Python could not reach the internet

       Run this once, then run the same command again:

         sudo apt-get update && sudo apt-get install -y --no-install-recommends ca-certificates curl

       Why: Ligandry needs one program that can download files. Nothing else is needed yet.
  (exit 3)
```

```
  [!!] This computer    Fedora 40, x86_64
       Ligandry supports Ubuntu 20.04, 22.04 and 24.04 for now (also Ubuntu on WSL2).
       Nothing was installed.
  (exit 4)
```

```
  [!!] Internet         could not reach github.com (no answer after 3 tries)
       Check the connection, or set a proxy:  export HTTPS_PROXY=http://host:port
       Nothing was installed.
  (exit 5)
```

```
  [!!] Disk space       3.1 GB are needed in ~/.ligandry and 1.2 GB are free
       Choose a folder with more room:  LIGANDRY_HOME=/data/ligandry  (then run the same command again)
       Nothing was installed.
  (exit 6)
```

**3.4.3 While the browser wizard works, the terminal follows** (a mirror of the same events):

```
  Following setup in your browser (you can close the browser; this continues)
  [2/5] rdkit-meeko    Preparing molecules       371 MB   62%   5.2 MB/s
  [3/5] autogrid4      Waiting
  Keys: [Enter] open the page again   [l] log   [t] continue in this terminal   [q] quit
```

- `Ctrl+C` once during an install asks the same question as the browser (3.10.1): `Stop installing? [k]eep going, [s]top and clean up, [p]ause`. `Ctrl+C` twice within 3 s stops without asking and leaves the journal.
- `q` asks `Stop watching? Setup keeps running. [y/N]`. The installer never stops because the terminal closed.
- `t` switches to **text mode** (3.4.5).

**3.4.4 Headless, SSH, WSL**

| Situation | Behaviour |
|---|---|
| No `DISPLAY` or `WAYLAND_DISPLAY` and not WSL | no browser launch; print the link and `open it on any computer with a browser` |
| SSH session | also print `ssh -L 8000:127.0.0.1:8000 {user}@{host}` with the real port |
| WSL2 | try `wslview`, then `explorer.exe {url}`, then `cmd.exe /c start`; Windows reaches the WSL port through localhost forwarding [I]. If all fail: `Could not open a browser. Open this link yourself:` |
| Port busy | use the next free port and print it |
| Scripts, CI | `ligandry install --profile starter --yes --json` prints one NDJSON event per line, the same schema as the stream |

**3.4.5 The CLI as a plain consumer; text mode**

```
$ ligandry install --profile starter
Plan for this computer (Ubuntu 24.04, WSL2, RTX 5070 Laptop 8 GB)
  core          the Ligandry server and web interface      133 MB   ok
  rdkit-meeko   prepare proteins and molecules             371 MB   ok
  autogrid4     build scoring maps (adds micromamba 18 MB)  28 MB   ok
  autodock-gpu  docking on your GPU                       1.6 GB    ok, built for your RTX 5070 (a build, no percentage)
  sample-data   the Example screen                          40 MB   ok
Download about 2.2 GB. Disk about 2.5 GB. You have 444 GB free.
Proceed? [Y/n]
```

(Sizes are the measured ones [N]; the build time is stated in the manifest and was not timed.) **What exists** (`ligandry/cli.py`, `ligandry/installer/cli.py`): `ligandry install` is the installer's own terminal face. It plans with the same planner and the same host (the simulated one included) as the browser wizard, prints the plan, asks `Proceed? [Y/n]`, runs the same install job and prints its events; the exit codes are those of 3.3. Its options are `--profile`, `--with`, `--without`, `--defer` (parts planned for later: listed, left out of the sizes), `--dry-run` (prints the plan and exits; with `--json` it prints one `install.plan` event in the browser's shape), `-y` and `--yes` (no question), `--json` (one NDJSON event per line), `--text` (plain lines, no progress line), `--prefix DIR`, `--allow-unsupported` (CLI only: it tries on a system Ligandry does not support, with no support, and is not offered in the interface) and `--allow-root`. With neither `--with` nor `--profile` it shows a numbered picker on a terminal and otherwise exits 2 with `Nothing selected. Use --with, --profile, or run interactively.` `Ctrl+C` once asks `Stop installing? [k]eep going, [s]top and clean up, [p]ause`; twice stops.
The other commands: `ligandry detect`; `ligandry list` (`[x]` installed, `[!]` installed but cannot start, then `[ok]`, `[!!]` or `[--]` for how well the part fits this computer; `--json` carries each part's `health`); `ligandry status` (one line per installed part, `[ok]` or `[!!] {part}: installed, but it cannot start ({code})`, and exit 1 when any part cannot start); `ligandry doctor` (checks that each part's files are there and that each engine starts; exit 1 on a problem); `ligandry uninstall`; `ligandry setup` (start the detached server and open the browser); `ligandry open` (start it if stopped, open the browser, print a fresh link); `ligandry stop` (stops only a server that is Ligandry's: a registration whose process is something else is forgotten and that process is left alone; the server ends its screens and their engines first, as the Stop button does); `ligandry update` (checks GitHub Releases; with `--yes` it downloads the release wheel and checks its SHA-256 first, refuses with `E_LOCKED` while an install runs and with `E_RUN_ACTIVE` while a screen runs, then stops the server, replaces the launcher and ends with `Start Ligandry again with:  ligandry open`; if the update fails after the server was stopped it says `Ligandry was stopped for the update and is not running.`); and `ligandry serve`.
**Not built:** `--from components.lock`, `--offline <bundle>`, `ligandry bundle` (the capability `offline_bundle` is false and `POST /api/components/bundle` answers 501), `ligandry doctor --fix`, and **`ligandry run`** (P1, the CLI face of the one door of FX-7: it builds a Plan from a draft file or flags, prints the Sentence and every open Decision, answers them only through explicit `--answer <decision>=<option>` flags, never by default, and starts the run by `plan_id`; `docs/API_CONTRACT.md` 8.1). A setup is saved and restored in the browser: Setup's Review and the Engines page save `components.lock` as JSON, and **Restore a setup** on the Engines page reads that file (7.1).

`--text` changes nothing about what is asked or done: it prints plain lines in place of a progress line that updates in place (a pipe or `TERM=dumb` gets the same). Choose and Review are the numbered picker (a checklist with size and compatibility per part) and the plan with `Proceed? [Y/n]`; the install then runs in the process of that terminal, not in the server's.

### 3.5 Hand-over and the security model

The API began with no authentication and no CORS policy [N]: any web page in the user's browser could send simple cross-origin requests to `127.0.0.1` (stop, pause and restart take no
body and multipart uploads are simple requests), and DNS rebinding could let it read responses [I]. The install endpoints download and execute code, so this model had to exist and be tested first. Review 2026-12 (read, not run): it is built (`ligandry/api/session.py`, `ligandry/cli.py`, `ligandry/settings.py`), with tests in `tests/test_session.py` and `tests/test_fx_b9_guard.py`.

| # | Requirement |
|---|---|
| SEC-1 | The server binds `127.0.0.1` (and `::1`) only. Letting other computers connect is a Settings, Advanced switch, off by default, and then requires a persistent API token shown once. |
| SEC-2 | `ligandry setup` mints a random one-time token (128 bit), held in memory, valid until used or 24 h. It opens `http://127.0.0.1:{port}/#t={token}`. The token is in the **fragment**, so it never reaches a request line, a log or a Referer. |
| SEC-3 | The page posts the token to `POST /api/session`. The server answers with `Set-Cookie: ligandry_sid=...; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000` (30 days, sliding), burns the token, and the page runs `history.replaceState` to remove the fragment. |
| SEC-4 | Every `/api/*` route except `GET /api/health`, `POST /api/session`, `GET /api/session/links` (the launcher's own link mint, protected by a control key only the launcher holds) and the read-only `GET /api/messages` (the catalogue; a signed-out page and the terminal face need its sentences) requires the cookie. `/openapi.json` needs no cookie (the client generator, `apps/web/scripts/gen-api.mjs --live`, reads it on loopback) but answers only to a `Host` in the allow-list, so a rebound page cannot read it; there is no `/docs` or `/redoc` page (it loaded third-party JavaScript). Every `/api/*` request except `GET /api/health` needs `Host` in the allow-list (`127.0.0.1:{port}`, `localhost:{port}`, `[::1]:{port}`, and this computer's own names once Settings, Advanced allows other computers to connect), and every mutating one also needs `Origin` (when present) equal to the server's own origin; a refusal for a wrong `Host` names only the host the request carried, never the names the server answers to. A body that is not an upload and is larger than 32 MiB is refused with 413 `E_TOO_LARGE` before the application reads it; an upload keeps the limit of its route. |
| SEC-5 | No `Access-Control-Allow-*` header is ever sent. JSON routes require `Content-Type: application/json`; multipart upload routes require the non-simple header `X-Ligandry-Upload: 1`. |
| SEC-6 | Opening the bare URL without a cookie shows the "not signed in" message of 2.9. In the terminal, **Enter** mints and opens a new link; `ligandry open` does the same. |
| SEC-7 | "Quit and sign out" (Settings, Advanced; palette) revokes the session and stops the server. However the server is stopped (Quit, `ligandry stop`, Ctrl+C, a service manager), it first stops each running screen the way the Stop button does, so what an engine finished is kept and **Continue** redoes the rest, and ends every engine program it started; only then does it close. Screens get 6 seconds to stop, and a start that arrives meanwhile is refused (`E_SHUTTING_DOWN`, `Ligandry is stopping`). A server that is killed outright (`kill -9`, a crash, a power cut) cannot do this: the next start ends the engines it left running, before it answers anything, and says so in its own log. |
| SEC-8 | No endpoint accepts a server file path from the browser. Files are uploaded, or chosen through a sandboxed chooser rooted in folders listed in Settings, Storage (R-17 of the audit); the chooser lists no hidden entry and neither lists nor reads what Ligandry keeps for itself in its data folder (`settings.json`, `sessions.json`, `server.json`, the screens' database, and the `logs`, `doctor`, `tmp`, `web` and `cache` folders), while the person's own molecule sets, targets, screens and exports stay choosable. |
| SEC-9 | Fault-injection (`--simulate-host`, `--fault`) lives in `ligandry/_testing/`, excluded from the wheel by packaging config and imported only when the flag is given; the packaging test asserts the module is absent from the wheel. |
| SEC-10 | The cookie is shared across ports of the same host by browser design [I]; the name carries no secret and the value is an opaque server-side session id, so another local server learning it gains nothing without the `Origin` allow-list passing. |

### 3.6 The Setup wizard (`/setup`)

Common frame for all SETUP screens: outside the shell (no rail), a five-step header **Check, Choose, Review, Install, Test**, margin notes (Guided), and a footer showing
`Equivalent command: ligandry install --profile starter [Copy]` and `[Save plan as components.lock]`. Back always works until Install starts. Deep links `/setup/check` ... `/setup/done`.
The same page re-opens later as "Add engines" from `/engines`.

#### SETUP.CHECK ("Let's see what this computer can do")

Header: `/setup/check`, `features/setup`, M1, flag `install_api`. Purpose: detect, never assume. Entry: opened by the bootstrap, or from `/engines`. Exit: Continue.
Runs preflight `P01` to `P17` (install-map 6.2) from the server's side. Takes 2 to 8 s (`detect()` is 0.1 to 0.2 s; the network probe dominates [N]).

```
 Setup   [1 Check] 2 Choose  3 Review  4 Install  5 Test
 -------------------------------------------------------------------------------------
  Let's see what this computer can do
  [ Found an existing Ligandry in /home/aleff/.ligandry: 7 parts, 7.9 GB. We will only read it. [Verify it] [Choose another folder] ]   (S01, only when present)

  This computer     Ubuntu 24.04 on WSL2 - 24 threads - 20 GB memory                       ok
  Graphics card     NVIDIA RTX 5070 Laptop - 8 GB - driver 592.02                          ok
                    Newer than ready-made AutoDock-GPU: we will build it for your card (one time).  [why?]
  Disk space        444 GB free here. Your choice will need about 3 GB.                   ok
  Internet          Reached 11 of 11 sites at about 8 MB/s                                ok
  Tools             git, make, g++ found                                                  ok
  Permissions       Installing for your user only. No administrator needed.               ok

  This computer can run Ligandry.                                          [ Continue ]  [Check again]
```

| Control | Default | Validation and rules | Microcopy (final) |
|---|---|---|---|
| Install folder | `~/.ligandry` (read-only text with **Change**) | writable; not on `/mnt/*`, NFS, exFAT, drvfs/9p/ntfs/cifs; no spaces or non-ASCII; enough room; the temp folder is executable (S17, S18, S45, S46) | `Ligandry installs into this folder. Everything it downloads stays inside it.` |
| Row | status shape + word (never colour alone) + measured value + source | statuses `ok`, `note` (works, with something you should know), `fix` (you can fix it; commands shown), `blocked` (cannot work here; alternatives shown) | `Why?` popover: one sentence on what is checked and why |
| Show details | collapsed | reveals raw facts (glibc, kernel, compute capability, driver CUDA version from the cudart probe, filesystem of the prefix, `nvidia-smi` stderr), **Copy as JSON**, and "How we know" (the command or file read) per row | |
| Check again | | re-runs all, or only the rows a fix card owns | |
| Continue | enabled unless a `blocked` row has no alternative | label stays `Continue` | |

The page title follows the worst state: `This computer can run Ligandry` / `Almost: one thing needs you` / `Ligandry cannot run here yet, and here is why`.
A failed row never hides the others. Network speed is **measured**: a ranged download of at most 2 MB from the nearest required host, capped at 3 s; shown as "your measured speed".

States: *running* (rows light up one at a time with their word; a skeleton for pending rows), *done*, *some blocked* (title changes; Continue offers the working subset when one exists), *probe failed*
(`We could not measure your connection. Continue and Ligandry will show times as estimates.`).

Keyboard: `Tab` row by row; `Enter` on `Why?` opens its popover; `Ctrl+Enter` Continue; `Alt+Right` Continue.

Acceptance:
- **AC-SETUP.CHECK-01** Rows for computer, graphics card, disk, internet, tools and permissions appear for every host fixture `HF01` to `HF14`; none is blank. [E2E]
- **AC-SETUP.CHECK-02** With `HF05` (GPU failing) the `nvidia-smi` stderr is shown verbatim in a code box and the graphics row reads `fix`, not `no GPU`. [E2E]
- **AC-SETUP.CHECK-03** With an existing `state.json` the first thing on the page is the S01 card, and no write endpoint is called until the user clicks something that changes. [E2E, network trace]
- **AC-SETUP.CHECK-04** Every status is shape plus word; axe finds no colour-only status. [A11Y]
- **AC-SETUP.CHECK-05** Check completes in under 8 s on `HF01` with a stub network. [E2E]

#### SETUP.CHOOSE ("What do you want to do?")

Header: `/setup/choose`, M1. Goal cards, not component lists. The server preselects the **Starter** (`GET /api/profiles`).

| Card | Contains (resolved by the server for this host) | Size and note |
|---|---|---|
| **Start docking on this computer** (preselected) | Starter: launcher, molecule preparation, scoring maps, the cheapest working docking engine for this GPU, Example data | `{download}, about {time} at your speed` (time carries its evidence chip) |
| **Add AI re-scoring (GNINA)** | GNINA plus `cuda-dnn` GPU libraries, added automatically with a visible "added because" | `2.0 GB + 2.3 GB of GPU libraries to download (3.5 GB on disk)` [N: 1960.9 MB; the GPU libraries download 2,345 MB per the `cuda-dnn` manifest and occupy 3.5 to 3.6 GB] |
| **Predict how molecules bind with AI (Boltz-2)** | Boltz-2 and its model download step | `Not verified` chip; per-GPU rating; an old GPU shows why it cannot |
| **Flexible-protein docking (DynamicBind)** | DynamicBind | **blocked** on a Blackwell GPU with the reason (old PyTorch stack, OD5); `Not verified` chip |
| **Predict how cells respond to a molecule (CellGemma)** | CellGemma (`cellgemma`), its model and decoders, and molecule preparation (`core`, `rdkit-meeko`): no docking engine, no scoring maps, no Example data. It does not dock and does not use a protein | `Not verified` chip; the card's text says about 20 GB, and the size line under it is the plan total of the profile: the component's manifest sizes, 19,870 MB to download (about 4,300 MB of it Python packages) and 23,570 MB on disk, plus `core` and `rdkit-meeko` where they are not installed yet (160 MB more to download, 504 MB more on disk), which the interface divides by 1024³ and writes as `19 GB to download – 22 GB on disk` at either total; needs an NVIDIA GPU (without one the card reads the component's caveat and says to install it for orchestration and run it on a GPU computer) |
| **Just look around with the Example** | sample data only | `40 MB` |
| **Use another computer for the heavy parts** | remote backends | disabled: `Coming later` (backend G15 is P2) |

`Customise components` expands the full checklist grouped Core, Engines, Preparation, Runtime, Backends, Extras. Row anatomy: checkbox, plain name, one-sentence purpose, `Download X, on disk Y` (two numbers),
compatibility words (**Works here**, **Works here, with a note**, **Can't run on this computer** with the reason and "use it on another computer later"), `Needed by:`, `Needs:` (prerequisites and their status), `Time:` (evidence chip).
Ticking GNINA ticks `cuda-dnn` with `added because GNINA cannot start without it`. Unticking GNINA offers `Also remove the GPU libraries? Nothing else needs them.` Components rated unavailable here are listed, greyed, with the reason,
and are **excluded from the executable plan** (today they would still be planned and downloaded [N]). Info text never demotes a working engine to "caveats" (the manifest separates `info` from `caveat`).

Controls: card radio group (default Start docking), `Customise components` disclosure (collapsed), **Continue to review** (primary).

States: *loading* (card skeletons while `GET /api/profiles` resolves); *error* (`Ligandry could not work out what this computer can install.` `[Try again]` `[Open Doctor]`); *done* (a card selected). The list is never empty: the Example card always exists.
Keyboard: the cards are a radio group (arrows move, `Space` selects); `Customise components` is a disclosure button; each component row is a checkbox; `Ctrl+Enter` Continue; `Alt+Left` Back.

Acceptance:
- **AC-SETUP.CHOOSE-01** On `HF08` (Ubuntu 20.04) the GNINA card is greyed with the glibc reason and GNINA is absent from the Review plan. [E2E]
- **AC-SETUP.CHOOSE-02** Ticking GNINA ticks and labels `cuda-dnn`; unticking offers to remove it. [C]
- **AC-SETUP.CHOOSE-03** No component rated unavailable appears in `POST /api/install/plan`'s steps. [E2E]
- **AC-SETUP.CHOOSE-04** Every size shown has two numbers (download, disk). [C]

#### SETUP.REVIEW ("Here is exactly what will happen")

Header: `/setup/review`, M1. The install equivalent of the screen Review: the Sentence for installs plus a table. No surprises later.

```
 Review the plan                  2.2 GB to download - 2.5 GB on disk (3.1 GB while installing) - about 9 min at your speed (estimate)
 ------------------------------------------------------------------------------------------------------------------------------------
  1  Ligandry core            Runs the program you are looking at.            133 MB    1 step
  2  Molecule preparation     Builds 3D molecules and the protein.            371 MB    2 steps   [steps v]
  3  Scoring maps             Pre-computes the protein's grid.                 46 MB    2 steps   adds micromamba (18 MB)
  4  AutoDock-GPU             Docks molecules on your GPU.                    1.6 GB    4 steps   built for your RTX 5070
        1 Download build tools (1.5 GB)  2 Get the source (pinned v1.6)  3 Compile for your GPU (no percentage; the time so far is shown)  4 Test
  5  Example data             The protein and molecules for the Example.       40 MB    1 step
 ------------------------------------------------------------------------------------------------------------------------------------
  Sites contacted:  github.com, release-assets.githubusercontent.com, pypi.org, files.pythonhosted.org, conda.anaconda.org   [Why each]
  Will not touch:   system files, your shell profile or PATH, other Python or conda environments, your GPU driver. Never uses sudo.
  [x] Add a ligandry command in ~/.local/bin (a link; nothing else)      [ ] Add Ligandry to the app menu
  Free after install: 441 GB       [ Install 5 parts ]  [ Change choices ]  [ Copy as command ]  [ Save as components.lock ]
```

Rules: every step has a plain `title` and `why` from the manifest. Sizes and times are ranges with an evidence chip; the download time is `measured here` once the speed probe ran; compile time is `unverified` until the first build on this
machine, then `measured here`, afterwards "about N min (measured on your last build)". For a GPU-bound build the row states the four hard facts: it takes a while and has no percentage; it runs only on this GPU generation; it is bound to this
operating system's libraries and MUST NOT be copied to another computer; the 1.5 GB build environment stays because the program links to it. Prerequisites that need root appear above the **Install** button as the System step card (3.9) and disable it until resolved.
**Sites contacted** lists each host with its purpose on click. `Will not touch` is always shown. The optional boxes default as drawn (command link on, app menu off; the app-menu box is hidden on WSL).

| Control | Default | Microcopy |
|---|---|---|
| Install | enabled when the plan has no blocker | label `Install {n} parts` (names the consequence) |
| Change choices | | returns to Choose with selections kept |
| Copy as command | | the exact `ligandry install --with ...` |
| Save as components.lock | | writes a reproducible plan |

States: *computing* (`Checking the plan...`, Install disabled); *blocked* (the System step card or `S16`, with the reason as text beside Install); *ready*; *stale* (`The plan changed since you looked.` with the diff); *error* (the failing check named).
Keyboard: each step list is a disclosure button; `Enter` on **Install** starts it; `Ctrl+Enter` Install when enabled; `Alt+Left` Back.

Acceptance:
- **AC-SETUP.REVIEW-01** The plan shown equals the plan the server executes: `plan_hash` is sent with `POST /api/install` and a mismatch returns 409. [E2E]
- **AC-SETUP.REVIEW-02** "Sites contacted" and "Will not touch" are always present. [C]
- **AC-SETUP.REVIEW-03** With a missing system package, Install is disabled and the reason is text beside it. [E2E, `HF03`]
- **AC-SETUP.REVIEW-04** On a 60 KB/s measured speed the S23 banner offers the smaller set before Install. [E2E, `HF13` slow]

#### SETUP.INSTALL ("Installing: you can start as soon as the first part is ready")

Header: `/setup/install/:installId`, M1, survives reload and tab close (backed by `GET /api/install/current`).

```
 Installing 3 of 5                                                       [Pause] [Stop] [Cancel after this part]
 [##########---------------------]  38%   about 6 min left (measured speed 8.4 MB/s)   estimate
 --------------------------------------------------------------------------------------------------------
  [ok] Ligandry core            done  12 s
  [ok] Molecule preparation     done  41 s
  [..] Scoring maps             Downloading micromamba 18 MB, then 28 MB of tools
  [  ] AutoDock-GPU             waiting - needs Scoring maps first
  [  ] Example data             waiting
  Show details  (live log, command, copy, save)                                      [Run in the background]
 --------------------------------------------------------------------------------------------------------
  Ready to try? The Example needs parts 1-5. We will tell you the moment they are done.
```

Behaviour:
- **Weighted bar**: transfer steps by bytes, builds by remembered duration; labelled `estimate` when any part is indeterminate. Never a fake percentage; a build with no percentage shows elapsed time, a line counter and the last log line (heartbeat; text only under reduced motion). The elapsed time is the server's, measured on a monotonic clock and summed over the steps, not this browser's clock minus a start time, so a sleep or a stepping clock adds none.
- **Phase words**: `Downloading 812 MB of 3.6 GB - 4.1 MB/s - about 11 min left`, `Unpacking`, `Linking`, `Compiling for your RTX 5070 - this step has no percentage - 3 min 20 s so far`, `Checking`.
- **Stall detection**: no bytes or output for 45 s shows `No data for 45 s. Still trying (attempt 2 of 5, next retry in 8 s).` Retries are visible; downloads resume with HTTP Range from a persistent `.part` cache. A step that waits for the person (a paused download on a full disk) is not reported as stalled while it waits, and its silence is counted again from the end of the wait.
- **Start before the tail**: once the Starter parts are installed and their smoke tests passed, a banner offers **Run the Example now**; optional parts keep installing and show in the Install pill. The Example may run alongside downloads, not alongside a compile (the pill says `waiting for the build`).
- **Needs-input pause**: if a step needs a root-only prerequisite that Check did not catch, only that component pauses and shows the System step card; the others continue. **Pause** (and `p`) is offered while a part waits there: the install then reads `paused` and the page answers with **Resume**, while the open system step stays below (the server reads the status in the order stopping, paused, needs input, and `POST /api/install/{id}/pause` is accepted while it is `needs_input`). Pause is disabled only while the install is stopping (`cancelling`).
- **Run in the background** closes the page's attention, not the job: Home shows the pill. Closing the tab or terminal never cancels.
- **Log drawer**: virtualised, filterable by component and stream, Copy and Save; the full text is `<prefix>/logs/install-<id>.log`. Tokens and proxy credentials are redacted in display and in the file.
- Live region: progress announced at milestones (component finished, failure), at most every 10 s.

States: *connecting*, *running*, *paused*, *needs input* (the System step card inline), *a component failed* (3.10.2), *cancelled* (`Setup was cancelled. Nothing is half-installed.`), *done* (moves to Test).
Keyboard: `p` pause or resume (outside text fields), `l` toggles the log drawer, `Esc` closes it; Pause, Stop and Cancel after this part are buttons that follow the progress region in tab order.

Acceptance:
- **AC-SETUP.INSTALL-01** Reloading the page during an install re-attaches without restarting anything and shows the same state. [E2E]
- **AC-SETUP.INSTALL-02** A step with no percentage never shows `%`; it shows elapsed time and a line counter. [C, E2E]
- **AC-SETUP.INSTALL-03** Killing the terminal during an install does not stop it (process group check). [E2E]
- **AC-SETUP.INSTALL-04** With `LIGANDRY_FAULT=net_down` mid-step the page shows attempt counters and offers Retry now, Retry in 10 min, Skip. [E2E]
- **AC-SETUP.INSTALL-05** Secrets never appear in the log drawer or file. [E2E, scan]

#### SETUP.TEST ("Making sure each part really works")

Smoke tests are real, not `--version` (a binary compiled for another GPU generation starts fine [N: inferred] and the previous doctor printed a green tick for a glibc failure [N]).

| Component | Test | Success text (final) |
|---|---|---|
| core | server answers; web assets present | `The web interface is served.` |
| molecule preparation | import RDKit and Meeko; prepare one molecule; count its free bonds | `Prepared benzene and benznidazole (5 free bonds).` |
| scoring maps | build maps for the 81-atom fragment | `Built maps in {seconds} s.` |
| AutoDock-GPU | one-second real docking of a test molecule; read the DLG; **probe limits** (N and N+1 torsions, N and N+1 atoms, 0.5 s each [N]) | `Docked a test molecule in {s} s on your {gpu}. This build accepts up to {torsions} free bonds and {atoms} atoms (checked just now).` |
| GNINA | dock one molecule against the fragment; confirm GPU use | `Docked in {s} s using your GPU.` |
| Boltz-2, DynamicBind, CellGemma | check that the PyTorch of the engine's own environment contains this GPU's architecture (`torch.cuda.get_arch_list()` against the compute capability the CUDA probe reports); no prediction is run, and the test document says so (`prediction: not_run`); CellGemma's step is named `Check that PyTorch has kernels for this GPU` | `PyTorch includes kernels for your GPU.` or `PyTorch does not include kernels for your GPU. See why.` |

A component whose test fails shows **Installed but not working** with the decoded reason (S35), never "installed".

States: *running* (one row per component, in order), *ok*, *failed* (`Installed but not working` with the decoded reason and **Repair**), *not installed* (not tested). Keyboard: rows are a list; `Enter` on a failed row opens its details. Acceptance: **AC-SETUP.TEST-01** a component whose real test fails never reads `Installed`, and the test that ran is named on its row. [E2E, `HF06`, `HF08`]

#### SETUP.DONE ("Ligandry is ready.")

Summary truthful about partial outcomes (`5 of 5 ready` or `4 of 5 ready. GNINA could not be installed. You can already dock with AutoDock-GPU.`). Buttons: **Run the Example screen** (primary), **Start my own screen**.
Also: where the `ligandry` command is, the install log path, and the `components.lock` that reproduces this installation. Nothing else is created silently. Acceptance: **AC-SETUP.DONE-01** the page lists exactly the files and links the install created. [E2E]

States: *all ready*, *partial* (the failed parts named with their fix buttons). Keyboard: the primary button has focus on load; `Enter` runs the Example.

### 3.7 Compatibility and failure catalogue (states `S00` to `S47`)

Every machine configuration has a stable id, a detector, final copy, buttons and a defined effect on the plan. Ids are used by tests (`HF` fixtures, 3.12) and by the message catalogue (`install.S05.title`).
"Detect" names the preflight check (P01 to P17, install-map 6.2) or error code. Evidence: **[N]** from the notes (ran or simulated there), **[I]** inferred and unverified on that configuration (the wizard words these as suggestions with "usually",
never as facts, until verified on a real machine or VM). Copy shown in `code` is final. `{...}` are values from the server.

Severity words used in the Check step: `ok`, `note`, `fix`, `blocked`.

#### Group A. The system

**S00 Happy path.** Detect: all checks `ok`. Check title `This computer can run Ligandry`; Review, Install, Test, Done as in 3.6. Fixture `HF01`.

**S01 Existing installation.** Detect: `<prefix>/state.json` exists (P04).
Title `Found an existing Ligandry`. Body `Found an existing Ligandry in {prefix}: {n} parts, {size}. We will only read it unless you ask for changes.`
Buttons: **Verify it** (runs each component's check, read-only; reports ok, needs repair, can't start), **Choose another folder**. Effect: no write endpoint is called until the user asks. This protects a working install (the owner's real prefix). Fixture `HF01` variant `a`.

**S03 No way to download.** Detect: P07, no curl, no wget, no Python with a working CA store (terminal phase only). Copy and exit code 3: see 3.4.2. No command is printed for an offline bundle: `ligandry install --offline {file}` and the bundle do not exist (3.4.5), so neither the bootstrap nor the interface says to run them.

**S04 Not Ubuntu.** Detect: P01 `ID` not `ubuntu` and `ID_LIKE` lacks `ubuntu`.
Title `Ligandry does not support this system yet`. Body `Ligandry installs on Ubuntu 20.04, 22.04 and 24.04, and on Ubuntu inside WSL2. We found {distro} {version}.` Buttons: **Copy diagnostics**. Effect: all components blocked; exit 4. macOS and Windows without WSL read
`Ligandry installs on Ubuntu Linux and on Ubuntu inside WSL2 for now.` Ubuntu derivatives (`ID_LIKE` contains `ubuntu`): note `This is based on Ubuntu, so Ligandry will try. It has not been tested on {distro}.` The CLI flag `--allow-unsupported` exists; the interface never offers it. Fixture `HF03` variant `a`.

**S05 Ubuntu 20.04.** Detect: P01 `VERSION_ID` 20.04, P02 glibc 2.31. [N: glibc 2.35 is GNINA's exact floor]
Title `Supported, with limits`. Body `GNINA needs glibc 2.35 and this computer has 2.31, so GNINA is not offered. AutoDock-GPU is. Python 3.12 will be downloaded for Ligandry (about {size}) because this system has an older one.` [I: the size, about 30 MB]
Buttons: **Continue without GNINA**. Effect: GNINA removed from the plan with the reason recorded; the GNINA card on Choose is greyed with the same sentence. Fixture `HF08`.

**S40 Ubuntu newer than 24.04.** Detect: `VERSION_ID` greater than 24.04. [I]
Title `Newer than the versions Ligandry was tested on`. Body `Prebuilt parts usually work. If a build step fails, the log will say why.` Effect: none. Fixture `HF01` variant `b`.

**S06 WSL1.** Detect: P03 kernel string lacks `WSL2` or `WSLInterop` missing.
Title `This is WSL version 1, which cannot use the graphics card`. Body `In Windows PowerShell, run:` `wsl --set-version {name} 2` `[Copy]` `(this usually fixes it)`. Buttons: **Check again**, **Continue without a GPU**. Effect: GPU components blocked. Fixture `HF03` variant `b`. [I: the command]

**S07 WSL2 without GPU passthrough.** Detect: P03 WSL2 and `nvidia-smi` absent.
Title `Ubuntu cannot see your graphics card`. Body `Update the NVIDIA driver in Windows. Then, in Windows PowerShell, run wsl --update and then wsl --shutdown, and open Ubuntu again. Do not install a Linux NVIDIA driver inside WSL.` `(this usually fixes it)`.
Buttons: **Check again**, **Continue without a GPU**. Effect: no Linux driver is ever offered on WSL; CPU plan available. Fixture `HF04` variant `a`. [I]

**S14 aarch64.** Detect: P01 `platform.machine()` is `aarch64`. [N: release assets exist; nothing was run]
Title `This is an ARM computer`. Body `AutoDock-GPU (OpenCL) is available. GNINA is not.` Effect: components marked unavailable are removed from the plan **before anything downloads**; `Use a remote machine later` is shown as `Coming later`. Fixture `HF14`.

**S37 Running as root.** Detect: `id -u` is 0, or `/.dockerenv`.
Title `Ligandry was started as the administrator`. Body `Run it as your normal user so the files belong to you. Installing as root puts files in /root.` Buttons: **Continue anyway** (terminal: `--allow-root`). Effect: warning; the server refuses to start as root without the flag. Fixture `HF03` variant `c`. [I] Review 2026-10-14: `SystemInfo.root_user` and `container` are detected; neither `ligandry serve` nor `ligandry install` refuses root yet and `--allow-root` does not exist.

**S41 Jetson.** Detect: L4T release file, no `nvidia-smi`. Title `Jetson boards are not supported`. Effect: blocked. [I]

#### Group B. Graphics card and driver

**S08 No NVIDIA GPU.** Detect: P14 negative and no NVIDIA PCI device.
Title `No NVIDIA graphics card was found`. Body `We looked: nvidia-smi is not installed and no OpenCL device is visible. Docking on a processor works but is far slower: GNINA was measured at about 93 s instead of 3 to 4 s per molecule with 24 threads (same molecule and box).` [N] Choices (radio, first preselected):
`Prepare molecules and proteins here, dock on another computer (recommended)` (RDKit, Meeko, AutoGrid4, about 0.5 GB; export a script, or install there with `ligandry install --profile hpc-worker`);
`Also install processor docking (AutoDock-GPU OpenCL build)` (needs an OpenCL driver: `sudo apt-get install -y ocl-icd-libopencl1 pocl-opencl-icd`; chip `Not verified`: `Processor OpenCL docking has not been tested yet.`);
`Just look around with the Example data`.
Line: `GNINA is not offered: it needs 3.5 GB of CUDA libraries just to start, and CNN scoring is much slower without a GPU.` Running a screen on another computer from this interface is **not** implemented, so no card promises it; script export exists. Fixture `HF04`.

**S09 `nvidia-smi` present but failing.** Detect: P14 non-zero exit with stderr.
Title `The NVIDIA driver is installed but not working`. Body `NVIDIA's tool reported:` {stderr verbatim in a code box} `This often means the computer needs a restart after a driver update.` Buttons: **Check again**, **Continue without a GPU**, **Copy report**.
Effect: GPU components blocked; **never silently falls back to a processor**. Fixture `HF05`. [N: stderr used to be discarded and the host treated as GPU-less] Review 2026-12 (read, not run): `system._detect_nvidia` keeps the exit status and stderr, and the plan (`POST /api/install/plan`, `ligandry/installer/plan.py`) treats an `nvidia-smi` that is present but failing, with no graphics card found, as "GPU state unknown": every component that `needs gpu:nvidia` is excluded with S09 and shows the tool's stderr, and the OpenCL build is not chosen silently, until **Check again** passes or the user chooses **Continue without a GPU**, which drops the GPU tokens and plans the OpenCL or processor path.

**S10 Driver too old.** Detect: P14 cudart probe: driver CUDA version below the component's `cuda_min`. The test compares CUDA versions measured on this computer, never a table of driver numbers (the minimum-driver table in the notes is from memory [I] and is not printed).
Title `Your graphics driver is too old for this program`. Body `Your driver supports CUDA {have}. {component} needs CUDA {need}. We asked the driver the same way the program does.`
Option A: `Update the driver, then restart.` Native Ubuntu: `sudo ubuntu-drivers install` `[Copy]` (usually); WSL2: `Update the NVIDIA driver in Windows, then in PowerShell run wsl --update.`
Option B (only when the card is compute capability 8.6 or lower and the CUDA 11 asset exists [N: 11.6 MB, sm_50 to sm_86]): `Use the older-CUDA build of AutoDock-GPU now (works with your driver). GNINA stays unavailable until the driver is updated.`
Buttons: **Check again after updating**, **Use the older build**, **Skip GPU engines**. Fixture `HF06`. Review 2026-10-14: the `autodock-gpu` manifest has no step for the CUDA 11 asset (it pins the CUDA 12 x86_64, OpenCL x86_64, OpenCL aarch64 assets and the Blackwell source build), so Option B is a manifest addition (`adgpu-v1.6_linux_x64_cuda11_128wi`, pinned tag and sha256, `when = ["gpu:nvidia", "arch:x86_64"]` plus a `cuda_max` gate) before it can be offered; until the step exists the button is absent and the card offers Option A and **Skip GPU engines** only. The manifest's `cuda_min` is `12.0`, so without that step a CUDA 11 driver blocks AutoDock-GPU entirely.

**S11 Blackwell (compute capability 10.x or 12.x).** Detect: P14 `gpu:blackwell`. [N: worked on this host with CUDA 12.9, `TARGETS=120`]
Title `AutoDock-GPU must be built for your graphics card`. Body `Your {gpu} (compute capability {cc}) is newer than the ready-made AutoDock-GPU, whose code stops at 9.0. Ligandry compiles it for exactly your GPU, once.`
Lines: `Needs: about 1.5 GB of build tools (kept, because the program links to them), and git, make and g++ (found / not found).` `Takes: a while, using {j} of {cpus} threads (limited by memory). This step has no percentage; the time so far is shown.` (the compile time was never timed [N]; the first build stores its duration and later plans say `about {n} min (measured on your last build)`)
`Good to know: the result runs only on this GPU generation and must not be copied to another computer. If you change the GPU, press Rebuild in Engines.`
Buttons: **Install with the build**, **Choose another engine**. GNINA needs no build on Blackwell (its binary carries `sm_120` kernels and ran here [N]). Fixture `HF02`.

**S12 GPU older than any shipped kernel (compute capability below 5.0).** Title `This graphics card is too old for the CUDA programs`. Effect: CUDA components blocked; processor plan offered. [N: lowest shipped SASS is `sm_50`] Fixture `HF11`.

**S13 Mixed GPU generations.** Detect: per-GPU compute capability differs.
Title `This computer has more than one kind of graphics card`. Body: a table (name, memory, compute capability, `Use for docking` checkbox). Chip `Multi-GPU build: not tried before` (Not verified; a multi-target build was never run [N]). Effect: the source build targets the checked set (`TARGETS="86 120"`). Fixture `HF07`. Review 2026-10-14: `SystemInfo.cuda_targets` always joins every detected GPU and the `gpu:blackwell` token is set when any GPU is compute capability 10 or newer, so a mixed host takes the source build for all its cards; the `Use for docking` subset is a plan input (`InstallPlanIn.options.gpu_targets`) that the installer has to honour before this checkbox does anything, and until then the table is read-only with the note `all cards are built for`.

**S43 Older cards (compute capability 5.x to 6.x).** Title `AutoDock-GPU works on this card`. Body `AI engines (Boltz-2) are not offered: current PyTorch builds no longer include this generation.` Chip `Not verified` [I: cuDNN 9 on Pascal unverified]. Fixture `HF11` variant `a`.

**S44 Small GPU memory.** Detect: free VRAM below an engine's minimum. Chip on the engine card: `Boltz-2 may not fit in {vram} GB for proteins over about 500 residues.` [I] Not a blocker. Fixture `HF11` variant `b`.

**S42 The machine changed.** Detect: startup health check compares the host fingerprint stored at install (glibc, arch, GPU compute capabilities, driver, prefix path) with the present one.
Home attention item and Engines tile: `AutoDock-GPU was built for {old gpu} but this computer now has {new gpu}.` or `This install was made somewhere else. Parts may not work.` Buttons: **Rebuild for this computer**. Effect: tile state `Needs rebuild`; no silent rebuild. A sentence is said once wherever it appears (the system document, the Setup check row, the Doctor, Home): `This install was made somewhere else. Parts may not work.` is one sentence however many parts were built elsewhere, and the sentences that name a part stay one per part. Fixture `HF13` variant `g`. [N: the AutoDock-GPU build has an absolute `RUNPATH`]

#### Group C. Tools, permissions, filesystem

**S02 System packages missing (needs administrator).** Detect: P12 or P13 for the selected components only. Shown as the **System step card** (3.9) on Check, Review or, for one paused component, during Install. Fixture `HF03`.

**S26 No git.** Detect: P12 `git` absent and a selected component clones. If the manifest has a pinned source archive with sha256: note `git is missing. Ligandry will download a checked source archive instead.` Otherwise the System step card lists `git`. [I: no component has an archive fallback today; the manifest field `source_archive` is new]

**S27 No compiler or `make`.** Detect: P12 and a selected component builds. System step card lists `build-essential`. (A compiler from conda-forge is [I] and is not offered until verified.)

**S25 No conda.** Note, never a blocker: `Adding a private package manager (micromamba, 18 MB). Your own conda is left alone.` Ligandry always uses its own micromamba with `--override-channels -c conda-forge` (OD2). [N: micromamba worked here]

**S17 Install folder on a Windows or network drive.** Detect: P04 `findmnt -T` reports drvfs, 9p, ntfs, nfs, cifs, exFAT, or the path starts with `/mnt/`.
Title `This folder is on a Windows or network drive`. Body `Programs are slower and some will not run there. Choose a folder inside Linux.` Field pre-filled with `~/.ligandry`. Effect: refused without an explicit override. [I]

**S18 Path with spaces or non-ASCII.** Body `Folder names with spaces break some tools. Choose another folder.` Effect: refused. [I] Review 2026-10-14: `system.mount_info` reports the filesystem, `noexec` and the `/mnt/*` rule (S17, S45, S46); the character rule of S18 is not detected anywhere yet and belongs to P04 in `ligandry/preflight.py`.

**S46 Folder not writable.** Body `Ligandry cannot write to this folder.` [N]

**S45 Temporary folder cannot run programs.** Detect: `/tmp` mounted `noexec` or too small. Note (no action): `/tmp cannot run programs here, so Ligandry will use {prefix}/tmp for temporary files.` Effect: `TMPDIR` set for every step. [I]

**S39 The folder also holds your data.** Detect: `libraries/`, `runs/` present in the prefix. Note: `This folder also holds your screens and molecule sets. We will never delete them during repair or uninstall.` (3.14)

**S33 Another install is running.** Detect: lock held with a live pid. Title `Another installation is running` Body `It started {time} ago from the {terminal or browser}.` (the age is the server's, said once from one clock in the `cause` of the 409 `E_LOCKED` error, `It started 3 min ago from the browser.`; the card takes that sentence as its body and never subtracts this browser's clock from the start time, which a sleep or a stepped clock can make wrong by any amount; with no cause from the server it says only what is known) Buttons: **Watch it**. Stale lock (dead pid): `A previous installation stopped without finishing.` **Clear it**, **Resume**. HTTP 409 with the install id. [N: no lock today]

**S38 The browser cannot reach the server.** Terminal prints the link, the tunnel command (3.4.4) and tries the next free port. Browser side: `Lost connection to Ligandry at 127.0.0.1:{port}. An installation in progress keeps running. Run ligandry open to reopen this page.`

#### Group D. Disk

**S16 Not enough disk (preflight).** Detect: P05, required = sum of `disk_mb` + sum of `download_mb` when the cache is on another filesystem + 15 percent margin, for the prefix, cache and temp filesystems separately.
Title `Not enough free space`. Body `You have {free} free here. This plan needs {need} (including a safety margin).` A stacked bar shows what takes the space. Options with numbers:
`Install a smaller set: without GNINA and the GPU libraries it needs {x}` (**Apply**), `Install somewhere else` (**Choose folder**; checked for room and filesystem), `Clear Ligandry's own download cache ({y})` (only inside the prefix).
Line: `Other programs' caches (uv {a}, pip {b}, conda {c}) are not Ligandry's. They are shown so you can decide; Ligandry will not delete them.` Block below the margin, warn below 20 percent. Exit 6. Fixture `HF12`.

**S47 Disk fills during install.** Detect: ENOSPC. The install **pauses** (no rollback). Title `Your disk is full`. Body `Free some space, then continue. Finished parts are kept.` A live free-space meter. Buttons: **Continue**, **Stop**. [N: today it rolls back and prints a traceback]

#### Group E. Network

**S19 No internet.** Detect: P08 all hosts fail, DNS failure.
Title `This computer cannot reach the internet`. Body `We tried {n} sites; none answered. The interface works offline; installing needs a connection or an offline bundle.`
Buttons: **Set proxy and certificates**, **Choose bundle file...** (disabled with its reason: the bundle is planned and not built), **Try again**. No terminal command is printed: `ligandry install --offline {file}` and, on a connected computer, `ligandry bundle --with starter --for ubuntu-24.04-x86_64 -o ligandry-bundle.tar.xz` do not exist (3.4.5), and a test reads every sentence the interface can print (the catalogue, the installer's fallback copy, the literals of the web sources) and checks each `ligandry <word> --flag` against the real command parser, so a command that does not exist cannot be printed again. The body above still names a bundle as a remedy, which is the planned path and not a command.
The bundle is `.tar.xz` (Python's `tarfile` has no zstd before 3.14 [N]) and holds pinned `uv`, `micromamba`, a Python archive, wheelhouse, conda packages, release assets, source tarballs, weights and a checksum manifest. A GPU-bound build cannot be bundled; the bundle holds source and builder for the stated target. Features that need the internet later (PDB fetch, the Boltz-2 alignment server) carry the globe glyph and are disabled with a reason. The bundle command is `capabilities.offline_bundle` (P1); until then the button reads `Not available yet in this version`. Fixture `HF09`.

**S20 Some hosts blocked, proxy or TLS inspection.** Detect: P08 partial failure; `https_proxy` set; certificate verification failure.
Title `We reach {n} of {m} sites`. Body `If your network uses a proxy, set it here. If it re-signs secure connections, choose its certificate file.` Opens the Network panel from the failing row: proxy URL, no-proxy list, certificate file, mirror base URLs, **Test connection** (each host with its time). Applied identically to uv, micromamba, git, curl and Python (`SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `UV_NATIVE_TLS`, `GIT_SSL_CAINFO`, conda `ssl_verify`) [I: the last three]. Corporate proxy affecting `localhost`: code `E_LOCALHOST_PROXIED`, fix `add 127.0.0.1 to no_proxy`. Fixture `HF10`.

**S21 GitHub rate limit.** Not shown to people normally: pinned direct release URLs avoid the API. If hit: `GitHub is limiting requests from your network. Retry after {time}, or add a free access token (optional).` [N]

**S22 One host down mid-install.** Example (a model host returned 504 during research [N]). Title `{host} is not answering`. Body `Everything before this step is kept.` Buttons: **Retry now**, **Retry in 10 minutes**, **Install the rest and come back to this later**, **Skip {component}**. Effect: finished steps and the download cache stay; rollback only for corrupt results. Fixture `HF13` `host_down`.

**S23 Slow network.** Detect: measured speed below 1 MB/s. [N: 60 KB/s to 0.9 MB/s observed on this host in one hour]
Banner on Review: `At {speed} {component} would take about {time}.` Buttons: **Install the small parts now and {component} later** (preselected), **Choose a smaller set**, **Use an offline bundle**, **Continue anyway**. Downloads resume from `.part` files; **Pause and continue later** is always available. Fixture `HF13` `slow_net`.

**S24 Offline bundle.** `Verified {n} files against checksums.` then installs with `--no-index --find-links` and a local channel. Offline installs never contact a host; the Review's "Sites contacted" reads `none (offline bundle)`.

**S31 Checksum mismatch.** Code `E_CHECKSUM_MISMATCH`. Title `The downloaded file is damaged`. Body `It does not match its published checksum. It was deleted and will be downloaded again once.` After a second failure: **Retry**, **Copy report**. Fixture `HF13` `checksum`.

#### Group F. Process, integrity, repair

**S15 Low memory.** Note: `Compiling will use {j} of {cpus} threads because each build job needs a lot of memory.` The cap is computed from free RAM (about 2 GB per job [I]) and CPU affinity and shown. A selected engine needing more memory than the computer has reads `{engine} needs more memory than this computer has.` Fixture `HF12` variant `a`.

**S28 The user cancels.** Same dialog text in terminal and browser (3.10.1). Afterwards: `Setup was cancelled. Nothing is half-installed.` with **Resume** and **Remove what was installed**. Terminal exit 130.

**S29 A component fails.** Per-component card (3.10.2); the others continue.

**S30 Build failure.** Code `E_BUILD_FAILED`. Title `{engine} could not be built for your GPU`. Body: the last 15 log lines folded, a link to the full log, and, only if the log says so, `This usually means a missing compiler or too little memory.` Buttons: **Retry**, **Copy support report**, **Use another engine**. Fixture `HF13` `build_fail`.

**S32 Interrupted.** Detect: journal without `install.finished` at the next start (killed, power loss, crash). Home attention item and `/setup`: `Setup was interrupted while installing {component}.` **Resume** (skips finished steps) or **Clean up**. Partial component directories are removed or resumed, never left half-registered. Fixture `HF13` `step_killed`.

**S34 The install record is damaged.** Code `E_STATE_CORRUPT`. `Ligandry's install record was damaged. We restored the last good copy.` (from `state.json.bak`; if absent, rebuilt by scanning the prefix: `...and rebuilt it from what is on disk.`) Fixture `HF13` `state_corrupt`.

**S35 Installed but cannot start.** Detect: smoke test fails; the loader message is decoded.
Title `{engine} was installed but cannot start` (state chip **Installed but not working**, never "installed").
Decoded causes: `E_LIB_MISSING` `It needs {library}, which {component} provides.` **Install {component}**; `E_GLIBC_TOO_OLD` `{engine} needs glibc {need}; this system has {have}. It cannot work on this Ubuntu.` **Remove {engine}**, **Use it on another computer later**;
`E_DRIVER_TOO_OLD` (S10); `E_WRONG_ARCH` `The program was built for a different GPU generation.` **Rebuild for this computer**. The probe is broadened to glibc, GLIBCXX and exec-format errors [N: it reported a glibc loader error as healthy]. Fixture `HF06`, `HF08`.

**S36 Restart needed.** After a driver change: `Restart this computer, then open Ligandry again. Setup will resume.` The journal persists.

#### 3.7.1 Error codes used by the installer

`E_NET_UNREACHABLE`, `E_NET_HOST` (one host down), `E_TLS`, `E_LOCALHOST_PROXIED`, `E_CHECKSUM_MISMATCH`, `E_DISK_FULL`, `E_BUILD_FAILED`, `E_ENV_FAILED` (an environment step failed), `E_LIB_MISSING`, `E_GLIBC_TOO_OLD`, `E_GLIBCXX_TOO_OLD` (the C++ runtime is older than the binary needs; decoded separately from glibc), `E_DRIVER_TOO_OLD`,
`E_WRONG_ARCH` (also an exec-format error), `E_STATE_CORRUPT`, `E_LOCKED`, `E_SUDO_NEEDED`, `E_UNSUPPORTED_OS`, `E_NO_FETCHER`, `E_PREFIX_BAD`, `E_CANCELLED`, `E_PLAN_STALE`, `E_INTERNAL` (the list of `ligandry/installer/errors.py` plus `E_GLIBCXX_TOO_OLD` from `ligandry/engines/health.py`). The API's own codes, in the same catalogue: `E_NOT_SIGNED_IN`, `E_TOKEN_INVALID`, `E_CONTROL_KEY`, `E_HOST_NOT_ALLOWED`, `E_ORIGIN_NOT_ALLOWED`, `E_UPLOAD_HEADER`, `E_CONTENT_TYPE`, `E_INVALID` (a request that fails validation; `fields` names the keys), `E_NOT_FOUND`, `E_CONFLICT`, `E_UNAVAILABLE` (a worker environment is missing; the fix names the component). Each has an entry in `ligandry/messages/install.json` or `errors.json` with `title`, `cause`, `effect`, `fixes`; a contract test fails if the server emits a code
without one (HT16). Every failure shows four parts (9.4): what happened, why, what it affects, what to do.

### 3.8 Profiles, components and sizes

Goal cards resolve to server-side profiles (`GET /api/profiles`); the CLI keeps `minimal | docking | full | hpc-worker` and gains `starter`. Sizes below are the measured ones [N] unless marked; the server recomputes `download_mb` and `disk_mb` for this machine.

| Component | Download / disk (measured [N]) | Notes |
|---|---|---|
| core (the launcher itself, server and web interface) | about 133 MB | the manifest's `size_mb` is a static guess (120) |
| rdkit-meeko (RDKit, Meeko 0.8, PDB2PQR) | about 371 MB | |
| autogrid4 (conda-forge, with micromamba 18.3 MB) | about 28 MB + 18 MB | micromamba download took 305 s at 60 KB/s [N] |
| autodock-gpu, prebuilt NVIDIA | 11.9 MB binary + `cuda-core` (72 MB to download: cudart 3.5 MB, cuRAND 68.3 MB, PyPI wheel sizes read on 2026-10-14; about 170 MB on disk, unmeasured [I]) | the manifest's `download_mb = 72`, `disk_mb = 170` |
| autodock-gpu, Blackwell source build | about 1.6 GB (1.5 GB build environment, kept) + compile (not timed [N]) | |
| autodock-gpu, OpenCL | x64 11.0 MB, aarch64 2.0 MB; needs an OpenCL driver | Not verified on processors |
| gnina | 1960.9 MB | needs `cuda-core` and `cuda-dnn` |
| cuda-dnn | 2,345 MB to download (cuDNN 766, cuBLAS 581, cuFFT 201, cuSPARSE 366, cuSOLVER 338, nvrtc 53, nvJitLink 40); 3.5 to 3.6 GB on disk | the manifest's `download_mb = 2345`, `disk_mb = 3500` |
| sample-data | about 40 MB | the Example |
| vina-gpu, boltz2, dynamicbind | built from source, about 6 GB, about 9 GB respectively [I] | Not verified; no time shown |
| cellgemma | 19,870 MB to download (the model, the expression decoders and the example cells, 15,570 MB at the pinned commit; the Python packages, about 4,300 MB), 23,570 MB on disk; the interface prints them as `19 GB` and `22 GB` | the manifest's `download_mb` and `disk_mb` [I]; every file pinned to its size and SHA-256; needs an NVIDIA GPU; Not verified, never run here; no time shown |

| Profile | Contains (resolved for this host) |
|---|---|
| `starter` | core, rdkit-meeko, autogrid4, the cheapest working docking engine for this GPU (prebuilt AutoDock-GPU with `cuda-core`; the source build on Blackwell; the OpenCL build when no NVIDIA GPU and an OpenCL driver exists; none otherwise, in which case Starter is "prepare only"), sample-data |
| `minimal` | core |
| `docking` | core, rdkit-meeko, openbabel, autodock-gpu, autogrid4, vina-gpu, gnina (components unavailable on this host are dropped with the reason) |
| `full` | `docking` plus s4pred, seqkit, boltz2, dynamicbind, cellgemma, backends, sample-data (unavailable ones dropped) |
| `hpc-worker` | `docking` plus boltz2 and dynamicbind, no interface (CellGemma is not part of it) |
| `example_only`, `gnina`, `boltz2`, `dynamicbind`, `cellgemma` | the one-engine goal cards of SETUP.CHOOSE, each resolved with its dependencies (`example_only`: core, sample-data; `gnina`: core, rdkit-meeko, autogrid4, gnina, sample-data, then `cuda-core` and `cuda-dnn` added; `boltz2`: core, rdkit-meeko, boltz2, sample-data; `dynamicbind`: core, rdkit-meeko, dynamicbind, sample-data; `cellgemma`: core, rdkit-meeko, cellgemma, with no docking engine, no scoring maps and no Example data) |

### 3.9 The System step card (root-only prerequisites)

Shown inline wherever a check or a paused component needs a system package. Never a modal, never a password field. Built for exactly the selected plan; lists only what is missing now.

```
 +-- One-time system step ------------------------------------------------------------+
 |  AutoDock-GPU needs three tools that only an administrator can install:            |
 |    git (to download source code)  -  make and g++ (to compile for your GPU)         |
 |                                                                                    |
 |  Copy this into your Ubuntu terminal:                                    [Copy]    |
 |  | sudo apt-get install -y --no-install-recommends git build-essential           | |
 |                                                                                    |
 |  Needed by:  git, build-essential -> AutoDock-GPU                                   |
 |  [ I ran it - check again ]    [ Copy as message for my administrator ]   [ Leave out AutoDock-GPU ] |
 +------------------------------------------------------------------------------------+
```

Blocks (names verified with `apt-cache policy` on 24.04 [N]; slim-image library names are [I]); each line carries a one-sentence reason and the component that needs it:

```bash
# 1. Base (only the lines the plan needs)
sudo apt-get update
sudo apt-get install -y --no-install-recommends ca-certificates curl libgomp1 libx11-6 libxext6 libxrender1
# 2. A selected engine clones source or builds from source
sudo apt-get install -y --no-install-recommends git build-essential
# 3. OpenCL (AMD, Intel, processor only). Pick the vendor line the card matches
sudo apt-get install -y ocl-icd-libopencl1 clinfo
sudo apt-get install -y mesa-opencl-icd        # AMD / Intel via Mesa
# 4. NVIDIA driver on native Ubuntu (not WSL). Restart afterwards
sudo ubuntu-drivers install
```

Rules: **Check again** re-runs only the checks the card owns (`POST /api/preflight/recheck`), so the fix is acknowledged within a second. Root-free alternatives are a secondary link only where one exists and is verified. **Copy as message
for my administrator** copies a short plain-text message naming the packages and why. On WSL the card says `Run this in your Ubuntu terminal (the window you started Ligandry from).` `Leave out {component}` removes the dependent component and says what that loses
(`you will not be able to prepare molecules or dock on this computer`). No block is ever shown for a package the plan does not need.

### 3.10 Stop, pause, cancel, partial failure, repair

#### 3.10.1 Stop, Pause, Cancel after this part

Stop dialog (the same text in the terminal and the browser; buttons name consequences):

> **Stop installing?**
> `The step that is running ({step}, {percent}) will be stopped and its unfinished files removed.`
> `Already finished and checked: {list}. These stay.`
> `Files you downloaded are kept so a later install is faster.`
> `Not started: {list}.`
> **[Keep installing]**  **[Stop and clean up]**  **[Pause instead]**

**Pause** means "finish the current download or step, then wait" and is offered at step boundaries only, and says so. **Cancel after this part** lets the current component finish, then stops cleanly. Stop sends SIGTERM to the step's process group and SIGKILL after 5 s (the pattern the engines already use [N]).

#### 3.10.2 Partial failure ("Mostly done")

```
 4 of 5 ready. AutoDock-GPU could not be installed.
  [ok] Ligandry core   [ok] Molecule preparation   [ok] Scoring maps   [ok] Example data
  [!!] AutoDock-GPU    Step 3 of 4: build                       E_BUILD_FAILED
       Why:      the compiler stopped after 2 min 10 s (see the last 15 lines below).
       Affects:  docking. Preparing molecules and building maps still work.
       Fix:      [Retry this step]  [Use GNINA instead (2.0 GB + 2.3 GB)]  [Show log]  [Copy support report]
```

Failed components show a stable code, one sentence, the cause, what it affects, and buttons. Components not attempted because a dependency failed read `Waiting for AutoDock-GPU`, not "failed". **Retry this step** re-runs only the failed step with the cache intact (a download resumes from the byte it reached).
**Copy support report** opens a **preview of the exact text before copying**: host summary, check results, the failing step and the last 40 log lines, home path replaced with `~`, no tokens, no username unless ticked. Nothing is ever sent anywhere.

#### 3.10.3 Repair

`/engines` and `/doctor` run the same checks as Setup plus each engine's self-test. **Repair** re-runs only the failing steps from the journal; **Rebuild for this computer** for hardware-bound builds (S42); re-download a file whose sha256 differs; restore `state.json` from `.bak`. Anything that needs root becomes a System step card.
If the cause is the environment the card says `Reinstalling will not fix this.` Repair never touches user data.

### 3.11 Manifest fields, events and endpoints the installer needs

Minimum manifest additions (TOML; validated by a schema test over `components/*.toml`):

```toml
# per component
id = "autodock-gpu"
title = "AutoDock-GPU"                 # plain name for the wizard
why = "Docks molecules on your GPU."
download_mb = 12                       # static fallback; computed at plan time when possible
disk_mb = 1570                         # includes the 1.5 GB build env on the Blackwell path
min_glibc = "2.35"
cuda_min = "12.8"                      # compared with the driver's CUDA version (cudart probe), not a driver number
driver_min = { cuda = "12.8", driver = "570", verified = false }   # shown only when verified = true
gpu_min_cc = "5.0"
relocatable = false                    # true for pure-Python envs
rebuild_on = ["gpu", "prefix_moved"]
check = ["{component_dir}/autodock_gpu", "--version"]   # executed, never only parsed
selftest = "autodock-gpu-dock3"        # a named tiny real job (also probes limits)
hosts = ["github.com", "release-assets.githubusercontent.com", "conda.anaconda.org"]
apt = { git = "git", make = "build-essential", gxx = "build-essential", "libgomp.so.1" = "libgomp1" }
source_archive = { url = "...", sha256 = "..." }        # optional fallback when git is missing

# per step
[[install]]
type = "run"
title = "Build AutoDock-GPU for your GPU"
why   = "The downloadable AutoDock-GPU stops at GPU generation 9.0; yours is 12.0."
est_seconds = [180, 600]               # replaced by the remembered duration after the first build here
resumable = false
```

`info` text is separate from `caveat` (a working engine never reads "caveats"). Every `github_release` step is pinned to a tag with an exact asset name and sha256 (GitHub publishes a digest [N: verified for GNINA]); `git` steps pin a commit.

**Events** (one stream per install, `GET /api/install/{id}/events`, envelope `{seq, epoch, ts, install_id, type, ...}`): `install.plan`, `install.started`, `component.started`, `step.started`, `step.skipped`, `step.progress {phase, bytes_done, bytes_total, rate_bps, eta_s, items_done, indeterminate}`,
`step.log {stream, lines[]}`, `step.retrying {attempt, delay, error}`, `step.finished`, `component.verifying`, `component.finished {status, version, smoke_test}`, `rollback.started`, `rollback.finished {removed, kept}`, `needs_input {checks[], commands[]}`, `install.paused`, `install.resumed`,
`error {code, message, raw_tail, fixes[]}`, `install.finished {status: success|partial|failed|cancelled, installed[], failed[], skipped[], not_attempted[], next[]}`. The terminal and the browser consume exactly these. Endpoints are listed in 11.2.

### 3.12 Host simulator and fault injection

`ligandry serve --simulate-host <fixture.json>` makes `GET /api/system`, `/api/preflight`, the install plan and the event stream follow a synthetic `SystemInfo` (the resolver and `rate()` already accept synthetic hosts [N]). The flag sets the environment variable `LIGANDRY_SIMULATE_HOST`, which `system.current_system()` reads, so the detached install job inherits the fixture. `--fault <name>[,<name>]` injects failures into the **simulated** installer. Both live in `ligandry/_testing/` (SEC-9). Playwright drives every state of 3.7 on this one WSL2 machine. Review 2026-10-14: `current_system()` and `SystemInfo.from_dict` exist; `ligandry/_testing/` does not, and `apps/web/e2e/fixtures/hosts/` is empty.

| Fixture | Host | Covers states |
|---|---|---|
| `HF01` | native Ubuntu 22.04 and 24.04, NVIDIA compute capability 7.5 to 9.0, current driver, prebuilt engines; variants: `a` existing `state.json` (S01), `b` Ubuntu 26.04 (S40), `c` a prefix that also holds `libraries/` and `runs/` (S39) | S00, S01, S39, S40 |
| `HF02` | this host: WSL2, Blackwell `sm_120`, 24 CPUs, 20 GB, source-build path | S11, S25 |
| `HF03` | missing system packages; variants `a` Fedora (S04), `b` WSL1 (S06), `c` root (S37), `d` no git (S26), `e` no compiler (S27), `f` no curl, wget or Python downloader (S03), `g` Jetson (S41) | S02, S03, S04, S06, S26, S27, S37, S41 |
| `HF04` | no NVIDIA GPU, processor only; variant `a` WSL2 without passthrough (S07) | S07, S08 |
| `HF05` | `nvidia-smi` fails with "Driver/library version mismatch"; variant `a` a driver change that needs a restart (S36) | S09, S36 |
| `HF06` | Turing, driver CUDA 11.4 | S10, S35 |
| `HF07` | RTX 3090 and RTX 5090 | S13 |
| `HF08` | Ubuntu 20.04, glibc 2.31 | S05, S35 |
| `HF09` | offline | S19, S24 |
| `HF10` | proxy and TLS inspection; variant `a` GitHub rate limit (S21) | S20, S21, `E_LOCALHOST_PROXIED` |
| `HF11` | compute capability below 5.0; variants `a` Pascal (S43), `b` 4 GB (S44) | S12, S43, S44 |
| `HF12` | small disk and `noexec` `/tmp`; variant `a` low memory; variants for S17, S18, S46 | S15, S16, S17, S18, S45, S46 |
| `HF13` | fault injection: `disk_full`, `net_down`, `build_fail`, `checksum`, `glibc_old`, `driver_old`, `no_git`, `slow_net`, `host_down`, `state_corrupt`, `stale_lock`, `step_killed`, `gpu_changed`, `port_busy` (the terminal prints the next free port and the tunnel command) | S22, S23, S28 to S34, S38, S42, S47 |
| `HF14` | aarch64 with an OpenCL device | S14 |

Simulated hosts test decisions, not real behaviour. Every state tagged **[I]** MUST also be checked once on a real configuration (a 22.04 VM, a 20.04 container, an AMD or Intel OpenCL machine) before the wizard states it as fact; until then its copy uses "usually" and carries the `Not verified` chip where a claim is made.

### 3.13 Time budget and the promise policy

Measured on this host [N]: uv download 39 MB in 43 s; launcher venv 0.04 s; wheel install 2.3 s; micromamba 18.3 MB in 305 s (60 KB/s); autogrid environment 23 s; processor OpenCL environment (517 MB) 4 min 29 s; `detect()` 0.11 to 0.17 s; a campaign from raw inputs about 45 s (the owner's earlier run).
Download speed ranged from 60 KB/s to 0.9 MB/s within one hour. **Not measured:** the Blackwell compile time, the receptor preparation of the 15,000-atom Example protein, the unpacked size of the slim `cuda-core` environment (its download, 72 MB, is known from the wheel sizes), GNINA without any NVIDIA driver.

**Promise policy [D]:** no **general** time promise ("in minutes", "about a minute", any duration printed before a measurement on the machine that shows it) is printed anywhere until it has been measured on at least two clean machines. A **per-computer** figure (`About {duration} on this computer`, Home rule 7, 7.6, the remembered build duration of S11) is a different thing: it appears after one measurement on that computer, carries the chip `Measured here`, and promises nothing about any other machine. Until a general promise is earned the Example card says only `A real screen on real engines.` and the Starter card shows the
download size and `time at your speed (estimate)` computed from the measured speed. At 100 Mbit/s (about 12 MB/s, arithmetic not measurement) the 2.2 GB Starter downloads in about 3 minutes; at 60 KB/s it takes about 10 hours, which is why the plan shows the measured speed, offers to defer big parts and resumes downloads.

### 3.14 Existing installation, data separation, uninstall

- **Two folders**: software `~/.ligandry` and data `~/.local/share/ligandry` (`LIGANDRY_DATA`; OD6). Data holds screens, molecule sets, targets, drafts, the map cache and settings. Repair, update and uninstall never touch the data folder.
- **Remove a component** shows what is removed, what stays (`Your screens, molecule sets and maps are kept.`) and dependants (`GNINA needs the GPU libraries; remove them too?`).
- **Remove Ligandry completely** lists the data folder and requires a separate confirmation that names how many screens and molecule sets it holds; the default button is **Keep my data**.
- Existing prefix: `state.json` present means S01; the interface never offers to reinstall over a working install without the user choosing **Repair** or **Change choices**.
- Caches Ligandry created live inside the prefix; **Clear download caches** (Engines, Storage card) lists exactly what goes and frees the stated amount.

---

## 4. The new-screen journey

Six steps, in the order the task names them: **Target, Pocket, Molecules, Engines, Flexibility, Review.** Engines come before Flexibility on purpose: free-bond limits, macrocycle support and "this engine decides by itself" are properties of the chosen engines,
so the Flexibility step shows one status column per engine. The wizard is the default path; the plan overview lets an expert open any step, including Review, at any time (nothing is gated).

### 4.0 The frame every step shares (and `NEW.OVERVIEW`)

Header: `/screens/new` and `/screens/new/{step}`, `features/screens-new/*`, M3, flag `plan_api`.

```
 New screen   Target ok - Pocket ok - Molecules [3] - Engines - Flexibility - Review         Draft saved 12:04
 ---------------------------------------------------------------------------------------------------------------
  Which molecules do you want to test?                                     |  ABOUT THIS STEP
                                                                           |  Docking tries each molecule in the pocket and scores the fit.
   ( step content )                                                        |  LIGANDRY NOTICED
                                                                           |  1,250 lines read; 46 could not be read (list). 12 duplicates.
                                                                           |  IF YOU ARE UNSURE
                                                                           |  Keep duplicates removed.  [Use this]
 ---------------------------------------------------------------------------------------------------------------
  Docking 1,198 molecules into the pocket of chain A ...   (the Sentence, live)      <> 2 need you   [ Back ] [ Continue to Pocket ]
```

| Element | Rule |
|---|---|
| **Stepper** | Navigation, not a gate. Status per step: `Not started`, `Ready`, `Needs you` (an open Decision or blocker), `Done`; glyph plus word in the accessible name. Until the first Plan has answered, no status word is shown (the steps keep their place): `Not started` would be a claim about a draft the server has not read yet. Steps are always clickable; `locked` appears only when a prerequisite is physically missing (for example Flexibility with no molecules) and then states the reason. |
| **Title** | The question the step answers (see each step). One primary action per page. |
| **Primary button** | Names the next thing: `Continue to Pocket`, never "Next". On Review it is the Start button (4.6). |
| **Sentence bar** | Always visible, grows with the Plan, phrases are links (2.8). |
| **Needs you** | A button with a count in the bar opens the Decision inbox (2.8). |
| **Draft** | Created lazily on the first edit; an untouched visit leaves nothing behind. Autosave per 2.8. Draft name field in the header: default `Untitled screen`, suggested `{target} vs {n} molecules` once both exist. |
| **Plan** | Recomputed after every meaningful change (2.8); each step shows the notices and Decisions that concern it. |

**`NEW.OVERVIEW`** (`/screens/new`): six cards (Target, Pocket, Molecules, Engines, Flexibility, Review) in a grid, each with its status chip, a one-line summary of what is chosen, and **Open**; a **Guide me** button walks the first incomplete step; a link `Run the Example instead`.
Acceptance: **AC-NEW.OVERVIEW-01** every card opens its step with its draft intact; **AC-NEW.OVERVIEW-02** Review is openable with nothing chosen and lists what is missing with links. [E2E]

Common keyboard: `Alt+Left` and `Alt+Right` between steps, `Ctrl+Enter` Continue, `Ctrl+S` save now, `?` the "Why" palette for the focused control.

Common acceptance (each step page):
- **AC-NEW-01** The page contains no scientific rule: every limit, threshold and default shown arrives from the Plan or engine description (lint `no-magic-limits`, HT02). [U]
- **AC-NEW-02** Reloading any step restores the draft; browser Back never discards a draft or a Decision. [E2E]
- **AC-NEW-03** The primary button label names the next step. [C]
- **AC-NEW-04** Every disabled control has visible reason text. [C]
- **AC-NEW-05** At 320 px and 400 percent zoom the step reflows without horizontal page scroll (the 3D view shows its numeric twin). [A11Y]

### 4.1 `NEW.TARGET` ("Which protein do you want to find binders for?")

Header: `/screens/new/target`, `features/screens-new/target`, M3, flag `receptor_upload`. Today a receptor is a server path string [N], which a browser cannot supply; the browser **uploads**.

**Sources** (radio cards): *Drop a file* (`.pdb .ent .cif .mmcif .pdbqt`, optionally `.gz`; also a file button), *Fetch from the PDB or AlphaFold DB by ID* (a 4-character PDB code, or an AlphaFold or UniProt accession such as `AF-P28593-F1` or `P28593`; disabled with `Needs the internet. Work offline is on or RCSB is unreachable.` when offline and with `Fetching from the PDB is turned off in Settings, Privacy.` when that switch is off; the server refuses the same request with `E_OFFLINE` and the fix `Upload the file instead`), *Use the Example protein*, *Use a saved target*, and *A file already on this computer* (the sandboxed chooser of SEC-8: `GET /api/storage/browse` lists only the folders named in Settings, Storage, and `POST /api/storage/pick` creates the target exactly as an upload would; the card is shown only when that list is not empty, and the empty list is the default, so a fresh install never offers it. P1; without it the two storage endpoints would be endpoints with no screen).

**Target report** (from `GET /api/receptors/{id}`), one plain row per fact:

```
 Trypanothione reductase (tr.pdb)                                           2 chains - 982 residues - 14,938 atoms
 Chains        A  491 residues protein     B  491 residues protein                 keep both  [change]
 Hydrogens     Found in your file (7,464). Kept as they are.
 Non-protein   Nothing found (no waters, no ligands, no metals).
 Gaps          None.
 Look at it    [3D preview ........................................]   [Original | As prepared]
```

| Control | Default | Validation and rules | Microcopy (final) |
|---|---|---|---|
| Chains to keep | all protein chains, and every chain that holds no polymer (ions, cofactors or waters under a chain id of their own stay, so their groups reach the Decisions below instead of vanishing) | at least one protein chain (`At least one protein chain must stay selected.`); nucleic-acid chains listed separately, off; at most 62 chains (`T-CHAINS-TOO-MANY`) | `Keep all protein chains that form the binding site. In many enzymes the pocket sits between two chains.` |
| Model (NMR files) | model 1 | choose when more than one (`T-NMR`) | `This file holds {n} models of the same protein. Using model 1.` `[Choose another]` |
| Alternate positions | highest occupancy (A when equal) | count shown (`T-ALTLOC`); the choices are `Highest occupancy (A when equal)` and one `Conformer {label}` for each label the file uses (A, B, ...) | `{count} atoms have alternate positions. Choice: {choice}.` (the notice reads `{n} atoms have two possible positions. Using the more likely one (A).`) |
| Water | Remove | count shown, of the waters in kept chains; the switch `Keep crystallographic waters` keeps them all, and a selection keeps only the waters you pick (a water that is not in the file is refused with `T-WATER-UNKNOWN`) | `{n} waters are removed. Keep crystallographic waters only if you know a bridging water matters.`; kept: `{count} waters are kept as part of the receptor.` |
| Common crystallisation additives | Remove, **names listed** | server-held list shown to the user (initial list, owner-reviewed: GOL, EDO, PEG, PGE, PG4, 1PE, P6G, SO4, ACT, FMT, DMS, MPD, BME); per-group Keep switch | `Removed as crystallisation additives: glycerol (GOL) x3, sulfate (SO4) x1.` |
| **Other non-protein groups** (cofactors, metals, ligands) | **no default: a Decision per residue name (`hetero_group`; one card, which lists the chains the name was found in and its total count, because Keep and Remove are for the name)** | blocks Review until each is Keep or Remove; role label comes from a bundled lookup and is tagged `guess` when the group is not in it | `FAD x2 and NDP x2 found. Cofactors shape many pockets. Keep them as part of the protein?` Options `Keep as part of the protein` / `Remove`. Per engine: `AutoDock-GPU, GNINA, Vina-GPU: part of the receptor` · `DynamicBind: always removes them` · `Boltz-2: reads the sequence only, ignores them`. Chip `Not verified: how receptor preparation treats kept cofactors` until `receptor_keep_hetero` is true; then the prepared receptor is shown so you can check. |
| Non-standard residues | Decision (`nonstandard_residue`) when present | | `MSE x4 found. Treat them as methionine?` Options `Treat as methionine` / `Remove` |
| Protonation pH | 7.4 | recommended band 6.0 to 8.0 drawn on the control; the API accepts 0 to 14; used only when the file has under 20 percent hydrogens [N: `prep/receptor.py`] | with hydrogens: `Your file already has hydrogens, so pH is not used.`; without: `Hydrogens will be added at pH 7.4 with PDB2PQR and PROPKA.` |
| Histidine states | from the file, else from PROPKA | table; override per histidine (`HID`, `HIE` or `HIP`); appears fully after step 2; the report says which overrides took effect and which did not, and a form that puts a hydrogen on the nitrogen that binds a metal is kept as chosen and raises the heads-up `T-HIS-METAL-OVERRIDE` | `Choose HID, HIE or HIP per histidine when overriding file or PROPKA states.` |
| Protein flexibility | **held rigid** (read-only line, always visible) | `X-REC-RIGID`; becomes a control only when `receptor_flex` is true end to end | `The protein is held still for AutoDock-GPU, Vina-GPU and GNINA. Flexible side chains are not available yet. [Why?]` |

Readouts: missing residues and chain breaks (`Chain A: residues 211 to 218 are missing in the file.`), disulfides, receptor identity (`tr.pdb, sha256 3f9a..., 14,938 atoms (7,464 hydrogens), 2 chains`), a sequence strip per chain. The viewer shows chains in neutral tints (never an engine colour) and hetero groups as sticks.
The prepared receptor is a new artefact: **Download the prepared protein**; the file is never silently changed. A prepared-target card states `What we changed: removed 312 waters and 4 additives; kept FAD x2, NDP x2; kept your hydrogens. Prepared protein sha256 c41a...`; the sentence also names kept waters, a non-standard residue treated as its parent (`treated SEP x1 as SER (dropped 4 extra atoms)`), chains that were renamed or renumbered, and which histidine overrides took effect. When a choice changes after preparation the prepared result is marked `stale`, and preparing again with `force` is refused (409 `REFERENCED`) while a started screen uses the prepared protein.
**Worth a look in this protein** (between the preparation buttons and the 3D preview) lists the receptor's own heads-ups and blockers that no row above already says in place (the rows for gaps, NMR models, waters, kept additives and unverified cofactors say theirs): `T-HIS-METAL-FLIP`, `T-HIS-METAL-CLASH` and `T-HIS-METAL-OVERRIDE` for a histidine that binds a metal, `T-CHAINS-TOO-MANY`, and the like, each with its sentence, cause and effect. The Plan carries the histidine and metal ones too (one heads-up per histidine, `<code>:<histidine id>`, from a preparation that is done and never from a stale one or a PDBQT used as supplied), so the Review says them in the same words.

Failure notices on upload (blockers unless noted): `T-NOT-PROTEIN` `This file looks like a small molecule, not a protein. Add it in the Molecules step.`; `T-CA-ONLY` `Only backbone atoms were found. Docking needs side chains.`; `T-EMPTY` `No atoms were found in this file.`;
`T-TOO-BIG` `This file is larger than the {limit} limit.` (said before the file is read when the upload announces a size past the limit, and for a gzip that unpacks to more than 512 MB); `T-UNREADABLE` `That file is not a protein structure we can read: line {n}: {reason}.` (also for a coordinate that is not a finite number and for a damaged gzip; a gzip is read whatever it is named); `T-CHAINS-TOO-MANY` `More chains are kept than the PDB format has letters for` (`The structure is not cleaned until you keep at most 62 chains.`); `T-NOH-ADDED` (info) `Hydrogens were added.`; `T-NO-PROTEIN` `No protein found in this file: it contains one DNA chain and 3 other groups. Ligandry docks into proteins.`

States: *empty* (the four source cards and the Example); *uploading* (a determinate bar, resumable); *analysing* (skeleton rows, then the report); *error* (the server's own error above the dropzone: what happened, why, what it affects, and its fix as a button, for example one to the Molecules step for a small molecule; the file is kept, and **Try again** is offered only when the request got no answer or the server failed, because a refusal of this file would repeat); *done*.
Margin notes: "About this step: Docking needs a protein. Ligandry shows what is in your file and what it will do to it." / "Ligandry noticed: 2 FAD and 2 NDP found" / "If you are unsure: remove waters, decide cofactors yourself".
Keyboard: the dropzone is a button; `Enter` opens the file chooser; the chain list is a checkbox group.

Acceptance:
- **AC-NEW.TARGET-01** A file with FAD or NDP produces one open Decision per residue name, the step shows `Needs you`, and Start is blocked server-side with 409 until all are resolved. [E2E]
- **AC-NEW.TARGET-02** Water and the listed additives default to Remove and are named in the report; no other group has a default. [E2E]
- **AC-NEW.TARGET-03** The protein-flexibility line is present for every selected engine that holds the protein rigid. [C]
- **AC-NEW.TARGET-04** Offline, the PDB-code source is disabled with the globe glyph and the reason. [E2E]
- **AC-NEW.TARGET-05** An upload never sends a server path. [E2E, network trace]

### 4.2 `NEW.POCKET` ("Where on the protein should we look?")

Header: `/screens/new/pocket`, `features/screens-new/pocket` (3D in `shared/viewer`), M3, flags `box_suggest`, `box_drag` (P1), `pocket_scan` (P1), `redock_check` (P1).
Ligandry **will not guess a pocket**: there is no default box. The step stays incomplete until a way is chosen. When a co-crystallised molecule exists, the margin note offers `Use this`: "Around {group}".

**Six ways** (radio cards, each produces centre and size):

| Way | How | Needs |
|---|---|---|
| **Around a molecule already in the structure** | pick a hetero group; box = its extent + padding; enables the redock check and GNINA `autobox_ligand` | a hetero group |
| **Around residues I choose** | click residues in 3D, in the sequence strip, or type `A:461, B:466`; each reference names one residue as the structure does, so an insertion code is part of the name (`A:461` is residue 461 with no code, `A:461A` the residue inserted after it, and a range such as `A:460-462` takes every residue numbered in it, codes included) | none |
| **Find pockets for me** | ranked suggestions from a geometric scan of buried cavities; chip `Not verified`: `Suggestions from a geometric scan. They are starting points, not predictions of where your molecules bind.` | flag `pocket_scan`; until true the card is disabled with `Not available yet in this version` |
| **A reference molecule file** | upload SDF, PDB or MOL2 already placed in the protein frame (`POST /api/receptors/{id}/reference`; the same file serves GNINA's `autobox_ligand` and the redock check). Review 2026-10-14: B4's router has no reference-upload route yet, so this card is disabled with `Not available yet in this version` until it lands | none |
| **I know the coordinates** | numeric centre and size in Å; the Example's thesis box is a named pocket | none |
| **The whole protein (blind)** | box covering the protein | warns `ADG-BOX-BIG`, blocks per engine `ADG-BOX-MAX`; persistent text `Searching the whole protein is slower, and scores from different boxes answer different questions. Do not rank them together.` |

```
 Where on the protein should we look?
  ( ) Around a molecule in the structure   (.) Around residues   ( ) Find pockets   ( ) Reference file   ( ) Coordinates   ( ) Whole protein
 +--------------------------------------------------------+   BOX
 |                                                        |   Centre   58.99   58.47   49.19  Å
 |       [ 3D: protein, box as a wireframe,               |   Size     30.00   26.25   26.25  Å    [ ] keep a cube   [Fit to selection]
 |         six face handles and a centre handle ]         |   Padding  4.0 Å       Grid  81 x 71 x 71 points at 0.375 Å   [Fine print v]
 |                                                        |   CHECKS (live)
 |                                                        |   ok   Box contains the picked residues
 +--------------------------------------------------------+   ok   42% of the box is near protein
  [Reset] [Undo] [Redo]   View: [cartoon] [surface]            note Longest molecule + 4 Å is checked at step 3
                                                              COST   Maps ~36 MB, ~9 s the first time, then cached  [Estimate]
                                                              ENGINES AutoDock-GPU ok - GNINA ok - Boltz-2 and DynamicBind do not use the box
```

| Control | Default | Validation | Microcopy |
|---|---|---|---|
| Centre X, Y, Z | from the way | number in Å, step 0.1 | |
| Size X, Y, Z | from the way | 8 to 120 Å; snapped so intervals are an even number of grid spacings | `Snapped from 30.2 to 30.0 Å: sizes are multiples of 2 spacings.` |
| Keep a cube | off | one size field when on | |
| Fit to selection | | recomputes from the picked residues or molecule | |
| Padding | 4.0 Å (GNINA's own `autobox_add` default [N]) | 0 to 20 Å; shown in the Sentence | `Space added around the picked molecule or residues.` |
| Grid spacing (Fine print) | 0.375 Å | recommended 0.25 to 0.5 (marker on the slider); above 0.5 `ADG-SPACING` heads-up; above 1.0 blocker for AutoDock-GPU (refuses [N]); the API accepts up to 2.0 so the server validates | `Finer maps are slower to build and bigger; coarser ones lose accuracy.` |
| Method switch | | editing a number turns the way to "I know the coordinates" with a note, so the interface never claims a box is "around ATP" after it was edited | `This box was edited by hand.` |
| Save pocket | | names the box for reuse | |

Derived readouts (always both units): `80 x 70 x 70 intervals = 81 x 71 x 71 grid points` (**Å and points always shown together**), volume, residues inside (expandable: `Contains 47 residues including HIS461 and GLU466`), fraction of the box near protein, distance of the centre to the reference.

**Checks** (computed by the server; thresholds are engine metadata, never the page, L2):

| Id | Level | Message (final) |
|---|---|---|
| `BOX-REF-IN` | warn | `Part of your reference molecule is outside the box. [Grow box]` |
| `BOX-BURIED` | warn | `Only {n}% of the box is near the protein. Most of it is empty solvent.` (threshold proposed at 15 percent, to be calibrated [I]) |
| `BOX-CENTRE` | warn | `The box is mostly outside the protein.` (centre more than 10 Å outside the protein's bounding box) |
| `ADG-BOX-SMALL` | warn | `{n} of {total} molecules are longer than this box.` (per library, evaluated at step 3 and Review: edge shorter than the longest dimension + 4 Å [I]) |
| `ADG-BOX-BIG` | warn | `Large box: building maps takes minutes and uses hundreds of MB. Scores from a large box are not comparable with scores from a pocket box.` (an edge above 60 Å [N]) |
| `ADG-BOX-MAX` | block for that engine | `This box is {edge} Å wide. AutoDock-GPU supports at most {points} grid points per side, which is {max} Å at {spacing} Å spacing. Make the box smaller or the spacing coarser.` (limit read from the engine description; 255 points per side [N: a 96 Å edge at 0.375 was rejected after the maps were built]) |
| `VG-BOX` | block for that engine | `Vina-GPU stops at {n} Å for this algorithm.` Chip `Not verified` |
| `ADG-SPACING` | warn then block | `Coarse maps lose accuracy.` / `AutoDock-GPU does not support spacing above 1.0 Å.` |
| `BOX-SIZE`, `BOX-SPACING-RANGE`, `BOX-PADDING` | refused (422) | A size outside 8 to 120 Å, a spacing outside the control's range or a padding outside 0 to 20 Å is not a notice but an invalid value: the field shows the message and the box is not updated (`ligandry/pocket.py`); saving a pocket with such a size is refused the same way (`BOX-SIZE`), and a number that is not finite, or a centre beyond 1e5 Å, is refused with `E_VALIDATION` |
| `BOX-MODE`, `BOX-GROUP`, `BOX-NO-POCKET`, `BOX-NO-PROTEIN`, `BOX-PICK-EMPTY`, `BOX-PICK-MISSING`, `BOX-PICK-TEXT`, `BOX-REF-EMPTY`, `BOX-REF-UNREADABLE` | refused (422) | The chosen way cannot produce a box from this structure: an unknown way, a hetero group or residue that is not in the file, a residue selection that is empty or unparseable (`A:461, B:466`), a reference file with no atoms or that cannot be read. Each names what was looked for and what the file holds; the way's card shows it inline and the step stays incomplete |

**Cost price tag** (measured on the TR protein, 9,138 receptor atoms [N]): 30 Å box 9 s and 36 MB; 45 Å 34 s and 141 MB; 60 Å 73 s and 289 MB; 90 Å 203 s and 711 MB, and ligands also found other sites (energies 0.7 kcal/mol better on average). For another protein the price is an `Estimate` (AutoGrid time scales with receptor size: about 15 times more on the real protein than on the 81-atom fragment [N]).
Engines that ignore the box: `Boltz-2 and DynamicBind do not use this box. Ligandry will check where their poses landed and flag any that are outside it.` (`B2-NOT-DOCKING`, `DB-BLIND`)

**3D editor.** The numeric panel, residue mode and molecule mode are complete without the viewer and are the primary, accessible path. Drag is a progressive enhancement behind `box_drag`: six face handles resize, a centre handle moves, with a HUD in Å.
The viewer draws the box and its six face handles itself (the handles are DOM elements positioned by projection, so they keep the page's focus ring, forced colours and hit targets; a drag is one edit, committed at release, so one Undo takes it back). Keyboard on the focused box or handle: arrow keys nudge **0.5 Å**, `Shift` 0.1 Å, `Alt` 2 Å; `Tab` cycles handles; `Ctrl+Z` undoes; after each change the new size is announced
(`Box now 31.0 by 26.3 by 26.3 angstrom, 85 points on the long axis`: the grid AutoGrid builds, the edge in spacings rounded up to an even number of intervals, plus one). Residues inside are drawn as sticks (cap 400, then `showing the nearest 400`). Without WebGL 2 the viewport shows `3D view needs WebGL 2. This browser or graphics setup does not offer it.` and the numeric panel remains.

**Trust check** (flag `redock_check`, optional card, shown only with a reference molecule): `Check my setup by re-docking the molecule already in your file. If the best pose lands within 2 Å of where it sits in the file, the box and effort were enough to reproduce this molecule's pose. That does not show that they suit other molecules.`
**Run cognate redock** runs it now as a one-molecule mini-screen (AutoDock-GPU `--xraylfile` exists [N: upstream help]); until a box exists the button says `Define a docking box before running a cognate redock.` The result shows the RMSD, a chip (`Pass (within standard)`, `Fail (above standard)` or `Inconclusive`), `Standard: < {value} Å ({source})` and the server's sentence, and under them **What the check found** as a list of terms: `Top-ranked pose` and `Best-sampled pose` (each with its RMSD, energy, run, rank by energy and, with a metal, whether it coordinates the metal), `Poses of the pool within the standard` (`{within} of {poses}`, and how many coordinate the metal), for AutoDock4Zn maps `NA atoms near a TZ pseudo-atom`, `First pose that recovers the reference` (`ranked {rank} by energy, {gap} kcal/mol above rank 1`) and `Metal criterion`. A check that did not pass adds `Why it did not pass:` with one cause: an NA-TZ capture (`The top-ranked pose holds a nitrogen typed NA on a TZ pseudo-atom of the maps. This reads as the AutoDock4Zn NA-TZ artefact, not as a verdict on the structure or on the search. Retyping those nitrogens is a diagnostic: it removes the capture and does not by itself make the pose recover the reference.`), a pose close in RMSD that does not reproduce the metal coordination, scoring (`Sampling found a pose that recovers the reference, but the score did not rank it first.`) or sampling (`No pose of the pool recovers the reference: the search did not find it.`). **Options for zinc maps** (a disclosure) takes the maps to dock into and `Retype the reference's tertiary-amine and sulfonamide nitrogens from NA to N` (`For AutoDock4Zn maps only: it removes the NA-TZ capture and does not by itself make a pose right. The choice is written in the result.`); a check run that way says `This check was run with the reference's tertiary-amine and sulfonamide nitrogens retyped from NA to N (your choice).` When the box has changed since the check ran: `This check was run with another box than the one above. Run it again to check the box you have now.` Without a reference: `No molecule to compare with. Add a known binder as a control in the Molecules step instead.` (`X-NO-CONTROL`).

States: *empty* (six way cards); *method chosen* (box appears); *checks running* (skeleton on the checks only); *blocked for an engine* (the engine chip turns `Blocked` with the sentence; other engines unaffected); *no WebGL 2* (numeric panel full width).
Acceptance:
- **AC-NEW.POCKET-01** The step has no default box; Continue is enabled only after a way produced a box, and Review lists `Pocket: not chosen` otherwise. [E2E]
- **AC-NEW.POCKET-02** A 96 Å edge at 0.375 Å blocks AutoDock-GPU **before** map building, with the engine's limit read from the description. [E2E]
- **AC-NEW.POCKET-03** Every number of the box is operable without a pointer (fields and nudge keys) and the new size is announced. [A11Y]
- **AC-NEW.POCKET-04** Å and grid points are shown together. [C]
- **AC-NEW.POCKET-05** With `pocket_scan` false the option is disabled with a reason and shows no fake result. [E2E]

### 4.3 `NEW.MOLECULES` ("What do you want to test?")

Header: `/screens/new/molecules`, `features/screens-new/molecules`, M3, flag `csv_gz_intake` for CSV and gzip (P0 for the Example set path, P1 for CSV).

**Sources** (combinable cards, each adds to one molecule set): *Drop files* (`.smi .smiles .txt` SMILES, `.sdf .sd .mol`, `.mol2`, `.pdb`, `.pdbqt`, FASTA `.fasta .fa .pep`, archives `.zip .tar .tgz`; with `csv_gz_intake`: `.csv` with a column-mapping dialog `Which column holds the structure?` and `.gz` of any of these; both are rejected today [N]),
*Paste* (SMILES, one per line, optional name after a space, live line-by-line validation), *Look up by name, CAS or PubChem CID* (`Look up by name, CAS, or PubChem CID`: the server resolves it through PubChem and appends the SMILES and name to the set, `Added {name} (CID {cid}) · {smiles}`; the box and its button are disabled with `Working offline is turned on in Network settings.` or, with Settings, Privacy, compound lookup off, with `Compound lookup is turned off in Settings, Privacy.` (Work offline first), and `Enter` does nothing then; the server refuses the request with `E_OFFLINE` before anything is sent whoever asks, and when it still refuses one (the switch was turned off in another tab) the box shows its title, cause and effect), *Build peptide pieces from a sequence*, *Example set*, *From a previous screen*, *Saved set*, and *Files already on this computer* (the same sandboxed chooser as 4.1, `GET /api/storage/browse` and `POST /api/storage/pick` with `as: 'library'`; shown only when Settings, Storage lists a folder; P1).

**Intake funnel** (always visible, each count clickable and opening the exact list):

```
 Read 1,250   ->   Valid 1,204   ->   Unique 1,198   ->   Selected 1,198
                   46 problems [see list]     6 duplicates [see list]
```

The problems list shows line number, text and the reason in plain words (`line 87: the brackets do not match, 'C1CC(('`), downloadable. SMILES are validated **at upload** (today invalid SMILES are accepted and fail later [N]). Salts (multi-fragment entries) raise a visible choice `[Keep the largest] [Reject]`, never a silent cut: the entry's row in the Flags column offers **Keep the largest** and **Reject** (the one made is pressed, and either can be changed), and the notice above the table (`{count} entries are salts or mixtures (more than one piece). Choose for each one: keep its largest piece or reject the entry. Nothing is cut silently.`) offers `Keep the largest piece of every undecided entry` and `Reject every undecided entry`, one request per entry (`Updating {done} of {total}...`). **Keep the largest** recomputes the entry's descriptors and flags and replaces its staged file with a one-piece SDF (the file you uploaded stays in the set's uploads); **Reject** keeps the entry out of every selection, however the set is later subset. The choice belongs to the set, not to the draft, and the planner asks for it: a selected entry of several pieces with no choice that the Plan uses raises the Decision `salts` (step Molecules; options `Keep the largest piece of each` and `Reject them`; no Policy can answer it), which is open until every such entry has a choice and so blocks Start; its card (2.8) has no radio and no Apply and sends the person to these buttons. A rename of an entry (`PATCH .../ligands/{name}`) is followed in the drafts that use the set: the molecules they select or leave out, their controls and retype answers, the answer about the molecule's own rigid-body Decision and its flexibility overrides take the new name, so the Plan still finds the molecule.
Names that collide after file-safe renaming (`[^A-Za-z0-9_.-]` becomes `_`, so two names can collapse [N]) block the step until names are unique and offer renaming (`{count} safe file names collide ({example}). Rename colliding entries before starting.`). A name is the whole text after the SMILES (or the whole CSV, SDF or file name), made file-safe and cut at 120 characters (`benzene ring` becomes `benzene_ring`; it is no longer cut at the first space, and the name as given is kept; a FASTA header still gives its first word); two uploaded parts with the same name are stored as `a.smi` and `a__2.smi` and the second says it was renamed. A multi-model PDBQT is an intake problem (`MULTIPLE_MODELS`: the file holds several models), and an upload from which no molecule can be read, or in which RDKit rejects every row, is refused with 422 `E_NO_MOLECULES`.
A large set is checked by a job, so `Valid` and `Unique` stay empty until it ends; a check that was cancelled, failed or stopped with the server leaves the set `validator: pending`, and `POST /api/libraries/{id}/validate` checks the rows it never reached (503 `E_WORKER_UNAVAILABLE` when the chemistry worker is missing; the page has no button for it yet). A Plan that uses a set whose check did not finish says so (heads-up `X-LIB-NOT-CHECKED`, with the state in words and a link to this step): it calls none of the set's molecules valid and blocks nothing. A file whose format cannot be told is a problem that says what was seen (`the first line does not look like SMILES, SDF, MOL2, FASTA, PDB or PDBQT`) and never quotes the file, and a file name that starts like a formula (`=`, `+`, `-`, `@`) is written with a leading quote in the problems list you download, so a spreadsheet does not run it.

**Peptide pieces** (the thesis workflow): FASTA in; **minimum length 3, maximum 9, step 1** (each 1 to 50), **remove duplicates on**; live counts (`22 sequences: about 82,000 windows, about 16,200 unique`) and a length histogram; provenance per piece (protein, start, end).
Cost preview before committing: `Preparing 16,212 peptides: building the 3D shape takes about 1 s at 9 residues and about 56 s at 25 (one CPU core, measured for one sequence) [Estimate].` (22-mer 46.8 s, 25-mer 56 s, 30-mer 130 s [N]).
**Check free bonds on a sample** (about 30 s). Foresight line: `In one test, a 5-residue peptide had 23 free bonds and a 9-residue one 39; it varies with composition. Docking gets less reliable above about 15 to 25 free bonds. The Flexibility step shows each one.` with the chip `Measured on similar` (a catalogue guideline with its date and source, 13 Oct, `flexibility.md` 4.5 [N]; the guideline is marked `Stale` when the engine version changes).

| Control | Default | Rules | Microcopy |
|---|---|---|---|
| Remove duplicates | on, by canonical SMILES (not by name); a supplied PDBQT file is a duplicate only of a file with the same content, because the file is what is docked and its atom types, charges and coordinates are the molecule (six typings of one structure are six molecules) | the removed list is kept and downloadable (first one kept); the Plan names every removed entry, what it repeats and why, in a heads-up (`X-LIG-DUPLICATES`) | `6 duplicates removed (same structure). The first of each was kept. [See which]` |
| Optional filters (size, charge, peptide length) | **all off**; a filter is an expression (`Filter expression (for example mw<=500 or heavy_atoms<=35)`) with quick presets (`Drug-like (MW <= 500, rot <= 10)`, `Fragment (MW <= 300, heavy <= 22)`, `Lead-like (MW 250..350, logP <= 3.5)`); **Check how many it would remove** shows `would remove N` before **Turn filter on (removes {remove})** can be pressed, and **Turn filter off (use all)** undoes it | never silent; the count is of the whole set, not of the rows loaded; it waits until the molecules' properties are calculated (`The molecules' properties are still being calculated, so a filter cannot be checked yet.`, or, for a set without them, `The molecules' properties were not calculated for this set (they need the RDKit chemistry environment), so a filter cannot be checked.`; the server enforces it: a filter on a property the check fills, while the check is not done or rows are pending, is refused with 409 `E_DESCRIPTORS_PENDING` and nothing is counted or selected, whereas a filter on name, role, tags or format works at once) and until the set agrees with your selection (`Matching the set to your selection first.`); a filter no molecule passes says `No molecule passes this filter, so there would be nothing to dock.` | `Turning this on would remove {remove} molecules and keep {keep}.` |
| Use | all | `All unique valid molecules`, `Random sample of N (recorded seed)` or, with a filter on, the molecules that pass it (`A filter is on: {filter}. It keeps {count} of the set's molecules.`); a **seed shown and recorded**; never "the first 50". The selection belongs to **the draft** (`molecules.selection`): the shared set's selected flags are made to agree with it once for each difference, and when the set holds another selection (chosen in another screen) the page says `This set holds another selection ({count} chosen in another screen). Matching it to yours...`; a random sample lives in the draft only, and turning a filter on replaces it (`A filter chooses from the whole set: turning it on replaces the random sample.`) | `Random sample of 50, seed 7.` |
| Control molecules | none | per row a **Control** list (`None`, `Known binder`, `Known non-binder`); `None` clears the role the server holds; controls are prepared and docked exactly like the library with the same flexibility rules; suggest one when none (`X-NO-CONTROL`). Choosing another molecule set makes the draft take that set's molecules that hold a control role as its controls: the earlier controls that are not among them are taken out and a dismissible note names them (`The controls of the earlier set that are not controls in this one were taken out: {names}. Mark them again here if you still want them.`; when the new set cannot be read the note says the earlier ones were taken out unchecked), because a name means another molecule in another set. A control listed with no flag counts as a binder in the hit gate and the ROC AUC, and the Plan says so before Start (heads-up `X-CONTROL-NO-ROLE`, with a link to this step); a control flagged the other way after the Plan was reviewed makes Start answer `PLAN_STALE` (`Changed since you looked: the control flags of {names}`) | `A control shows whether the engines can reproduce what is already known for this protein. It does not show how far they can be trusted for other molecules.` |
| Starting 3D shape | `Keep the 3D shape from my file; build one when there is none` | alternative `Rebuild all shapes` (ETKDGv3, seed 42, MMFF94; seed shown) | `Ring shapes, cis or trans amides and stereochemistry stay as in the starting shape.` (`X-LIG-STARTING-SHAPE`) |
| Charge state | as drawn | list `X-LIG-PROTONATION` | `{n} molecules have an acid or amine drawn neutral. They will be docked neutral.` |

Table (virtualised, server-paged with **Load more molecules**; its search box asks the server): name, source and line, heavy atoms, molecular weight, rotatable bonds (RDKit strict), charge, 3D (`from your file`, `will be built` or `prepared file`), Control, and Flags: the pre-check codes as chips (two shown, then `+n`) in one button that opens the sentence the server wrote for each, so no code is bare and none is dropped, and, for a salt or a mixture, the choice above.
Pre-checks before any preparation: `NO_STRUCTURE`, `SUPPLIED_PDBQT`, `TOO_MANY_ATOMS(engine)`, `ELEMENT(B/Si/metal)`, `ATOMTYPE_NO_MAP` (halogens and P need extra maps; the grid step adds them, `X-LIG-ATOMTYPE`), `IONISABLE_DRAWN_NEUTRAL`. Bulk actions apply to the selection or to **all matching this filter** (a query, not a list of ids).

**Already-prepared files.** If the set is partly PDBQT, a banner appears **at intake**: `These files were already prepared by someone else, so Ligandry will not remake them. It read how many bonds can move: 212 of 220 files can bend; 8 have none.` The 8 receive the `RIGID_BODY` or `SUPPLIED_FILE_UNAUDITED` flag and a Decision in the Flexibility step (5.7).
This is the door through which rigid molecules still enter today [N]; it is closed by the intake audit.

**Big sets.** 100,000 SMILES ingest in about 1 s on the server [N]; the interface streams the upload, fills the funnel as it goes, never renders more than the visible window, and suggests `Test your setup on a random sample of 500 first` once a duration estimate exists (promoted when the set is over 200 or this is the person's first own screen).

States: *empty* (source cards, "No molecules yet"); *ingesting* (progress with counts); *partial* (funnel with problems); *error* (nothing readable: the first three reasons).
Keyboard: source cards are a radio group; the dropzone is a button (`Enter` opens the file chooser); funnel counts are buttons that open their lists; the table follows the ARIA grid pattern (arrows, `Space` select, `Enter` opens the drawer); `/` focuses the search.

Acceptance:
- **AC-NEW.MOLECULES-01** Upload a library with a 99-mer, a halogenated molecule and a 34-bond molecule: all three appear in the funnel with reasons (audit probe). [E2E]
- **AC-NEW.MOLECULES-02** An invalid SMILES is rejected at upload with its line number. [E2E]
- **AC-NEW.MOLECULES-03** A random subset records and displays its seed. [E2E]
- **AC-NEW.MOLECULES-04** Optional filters are off and show `would remove N` before activation. [C]
- **AC-NEW.MOLECULES-05** A PDBQT file raises the intake banner, not a later surprise. [E2E]
- **AC-NEW.MOLECULES-06** With 100,000 rows the table scrolls without a frame over 50 ms. [E2E, perf]

### 4.4 `NEW.ENGINES` ("How should we dock?")

Header: `/screens/new/engines`, `features/screens-new/engines`, M3. Engine facts, limits, presets and forms come from `GET /api/engines` and `GET /api/engines/{id}/schema` (`x-ligandry` annotations, 10.7), not from the page (L2). No per-engine form code exists in the page.

**Engine cards**, one per engine, in the fixed order **AutoDock-GPU (AD), GNINA (GN), Vina-GPU (VG), Boltz-2 (B2), DynamicBind (DB), CellGemma (CG)**, each with its accent mark, monogram chip and glyph (8.3); CellGemma, which predicts a cell's response and does not dock, has no accent colour yet (a sixth hue must pass the colour-blind separation check of every pair), so its chip prints `CG` and its name in the neutral ink, and its card says that it does not dock, does not use the protein and returns no pose (`CG-NOT-DOCKING`), and that it is for research only (`CG-RESEARCH-ONLY`). An engine that is not installed shows **Install this engine** (size, time, requirements) and opens the same install sheet as Setup without leaving the step.

```
 +-- [AD] AutoDock-GPU ------------------------------------------------ Ready - tested 2 min ago - GPU 1 --+
 |  Tries many positions and shapes of each molecule in your pocket and scores them (AutoDock 4 scoring).   |
 |  The protein: held rigid.   The molecules: their free bonds are searched.   Limits: 57 free bonds, 256 atoms [checked 13 Oct] |
 |  Score: estimated free energy of binding, kcal/mol, lower is better. Includes 0.2983 kcal/mol per free bond.  |
 |  Speed here: 0.3 to 2 s per molecule [Measured here]        Reads: the prepared PDBQT file                    |
 |  [x] Use this engine   Effort: ( ) Fast triage  (.) Balanced  ( ) Max accuracy  ( ) Custom     about 6 min [Measured on similar] |
 |  [ Fine-tuning v ]   Ligandry sets these (managed) v   [Show command]                                         |
 +----------------------------------------------------------------------------------------------------------+
```

| Engine | Protein and molecule sentences (final) | Rules and chips |
|---|---|---|
| AutoDock-GPU | `The protein is held rigid. The molecule's free bonds are searched.` | needs a box; limits from the probe with date; Blackwell build note; reads the prepared PDBQT |
| GNINA | `The protein is held rigid (flexible side chains: none). The molecule's rotatable bonds are searched; a neural network re-scores the poses. Given an SDF, GNINA decides which bonds rotate.` | needs a box or a reference molecule; four scores (Vina-style `minimizedAffinity` kcal/mol lower is better; `CNNscore` 0 to 1; `CNNaffinity` higher is better; `CNN_VS`); the pose shown is the best Vina score, not GNINA's top-ranked one (`GN-RANK`); on default settings GNINA reads an SDF and its free-bond count is labelled **estimated** with the choice `[Use the prepared PDBQT for GNINA]` (5.8) |
| Vina-GPU | `The protein is held rigid. The molecule's free bonds are searched.` | `Not verified`; unavailable without OpenCL (`VG-NO-OPENCL`): `This computer has no OpenCL driver. On WSL2 the NVIDIA driver offers CUDA only. Installing Vina-GPU from Ligandry adds an OpenCL runtime that runs on the card through CUDA.` (not raised once the component's own runtime, PoCL, is installed: `Engine.brings_opencl`); box ceilings per algorithm (`VG-BOX`); no time estimate |
| Boltz-2 | `The protein and the molecule are both predicted from sequence and structure. There is no box and no flexibility setting.` | `Not verified`; needs SMILES; one chain only (`B2-CHAINS`); affinity limit in heavy atoms (the atoms that are not hydrogens): over 128 blocks and over 56, where the affinity model was not trained, is a heads-up (`B2-LIG-SIZE`: `Boltz-2's affinity module stops at {limit} heavy atoms`); MSA decision below; no time estimate |
| DynamicBind | `The molecule is placed anywhere on the protein (no box) and the protein is allowed to move.` | `Not verified`; **blocked on a Blackwell GPU** until verified (`DB-BLACKWELL`, OD5); poses are not collected today (`DB-POSES-LOST`), so the pose tab says so; no relaxation in screening mode (`DB-NO-RELAX`) |
| CellGemma | `The protein is not used. The screen's target stays in the plan, but this engine never reads it.` and `The molecule is read as a SMILES string and written into a text prompt. No shape, box or pose is made.` Card: `Predicts how a human cell's gene activity changes when a molecule is added. It does not dock and does not look at binding.` | `Not verified`, never run here; needs no box; it makes no pose; not docking, always (`CG-NOT-DOCKING`: its score cannot be combined with docking scores) and for research only (`CG-RESEARCH-ONLY`: `Check every prediction in the laboratory.`); a card under 18 GB runs the model in 4-bit (`CG-SMALL-GPU`, a heads-up with the card's size); a signature readout with no gene named is blocked by `CG-NO-SIGNATURE` (fix: use the response strength); score = the readout chosen (`CellGemma response strength` or `CellGemma signature match`, log-fold change, higher is more, not a binding score); no time estimate |

**Which engines are selected.** The server's recommendation (ready engines only) is preselected on first visit with the chip `Recommended for this computer`; this is a safe, reversible, recorded default (L5 permits a default only when a safe value exists). At least one engine is required (`Choose at least one engine before continuing.`).
Nothing outside the ready set is ever preselected. Until the first edit there is no draft and nothing is saved (`Your first choice here starts the draft. Nothing is saved before that.`); the recommendation is what is shown. When the engines in use differ from the ready ones, the margin note says `Ligandry recommends {engines} for this computer.` with **Use this**: the engines in use become exactly the ready ones, and a ready engine that the draft does not list yet (a new draft lists none) is **added**, with the preset the other engines use, else the one the engine recommends. A card switched on by hand starts with the preset the engine recommends, **Balanced**, not the first of its list (Fast triage).

**Effort presets** (named lists of values, always expandable: `What does Balanced set?` lists every value; changing any value turns the chip to **Custom** with a diff against the last preset). Names are the plan's: **Fast triage, Balanced, Max accuracy**.

| Preset | AutoDock-GPU (measured on 31 drug-like molecules, TR protein [N]) | GNINA (measured, TR [N]) |
|---|---|---|
| Fast triage | 10 runs, `heurmax` 1,000,000 (a soft cap on the evaluations, with the automatic budget on), 100 local steps; 0.33 s per molecule; mean +0.20 kcal/mol against Max accuracy; 19% of molecules more than 0.5 kcal/mol worse | exhaustiveness 4, 3 poses; about 5.2 s per molecule |
| Balanced | 50 runs; 1.38 s per molecule; seed-to-seed spread 0.11 kcal/mol mean | exhaustiveness 8, 9 poses; about 9.8 s |
| Max accuracy | 200 runs, 50,000,000 budget cap, 0.05 convergence; 2.17 s per molecule | exhaustiveness 64; about 12.2 s; CNN refinement modes are **not** in presets |

**AutoDock-GPU effort scales with free bonds, visibly.** The search budget collapses with flexibility (a 23-bond peptide gets about 12 percent of the evaluations it asks for at 20 runs [N]), so the preset expands to buckets and the server runs molecules in separate batches:

| Preset | up to 8 free bonds | 9 to 15 | 16 to 24 | 25 or more |
|---|---|---|---|---|
| Fast triage | 10 runs, `heurmax` 1M, 100 steps | same | same, and warn | same, and warn |
| Balanced | 20 runs | 50 runs | 100 runs, budget 50M | 100 runs, budget 50M, warn `unreliable` |
| Max accuracy | 100 runs, 0.05, automatic budget off, ceiling 2,500,000 evaluations | 200 runs, budget 50M | 300 runs, budget 50M | 300 runs, budget 50M, warn |

The cap of Fast triage is `heurmax`, not `nev` (`--nev`): while the automatic budget (the heuristics) is on, the installed AutoDock-GPU computes the number of evaluations itself and only limits it softly by `--heurmax` (`host/src/performdocking.cpp`), so a `--nev` would be overwritten and leave the search uncapped. `nev` is a ceiling only where the budget is off, as in Max accuracy up to 8 free bonds. **Each band runs its own values** (merged 2026-12-05): the batches of one band are launched with that band's values and not with the dominant band's for the whole engine, so what the table shows and what runs are one thing (`ligandry/plan/presets.py` `bucket_settings` and `bucket_overlay`, `runner.EngineRun.params_for`). A name that no preset names (the seed, the device, the maps) is the engine's own and is the same in every band; a setting that another band names and this one does not is taken out of this band's batches (the Balanced `heurmax` of 16 or more free bonds does not follow a molecule of 5 into its band). When the bands differ the Plan shows each band's command beside the engine's, the Methods text names the values of every band that holds molecules, the Record says what each band ran with (`observed.buckets`), and its command and runs receipts compare band by band (6.8).
Fast triage was run on drug-like molecules only (up to 15 free bonds), so from 16 free bonds up its bands are `Not verified` like the other presets' (the card and the time estimate say so). The notice of the upper bands (`ADG-TORS-UNRELIABLE`) quotes what was measured (at 20 runs, 20 to 100 s per molecule) and says in its cause that the preset in use runs other numbers and is not timed there. The `nrun` values for 16 or more free bonds are **[I]** and are labelled `Estimate` until a control has been re-docked on the user's own protein; the peptide timing constants for 16 to 24 bonds (5 to 60 s) and 25 or more (20 to 100 s) are inferences too, are labelled `Not verified`, and also size the runner's first batch. The card says `Balanced uses 20 runs for rigid-ish molecules and 50 to 100 for floppy ones. Ligandry groups them automatically.` and the Plan reports the grouping with counts.
The runner groups the batches by free-bond band and gives each band its own values (11.6).

**Fine-tuning** (collapsed, schema-driven). One control anatomy for every parameter: label, one sentence of help (always visible, not a tooltip), unit, the **recommended band** drawn on the control separately from the **hard limit**, the engine default with **Reset**, inline warnings from the rules the server enforces, and a level: **Basic**, **Advanced**, **Managed** (never asked; read-only in Review).

```
  Search repetitions (runs)                          [ - ]  20  [ + ]   runs
  How many independent searches are run for each molecule; each ends in one pose.
  [----------|=====recommended 20-100=====|-----------]     engine default: 20  [Reset]
  Warns: fewer than 50 with molecules of 10+ free bonds (ADG-RUNS-LOW)
```

Rules encoded (all from the engine notes [N]): `ADG-LS-HEUR` blocks a refinement-only local search with the automatic budget on, with the fix button `Switch the automatic budget off and set 2,500,000 evaluations` and the label `Refinement only: finds poses about 2.5 kcal/mol worse on average than docking.` (`ADG-LS-NOT-DOCKING`);
`GN-FLEX-PAIR` blocks `flexdist` without a reference molecule and the reverse; `GN-CNN-SLOW` strong-warns the slow CNN modes with a price tag (`about 64 times slower here: 1,198 molecules would take about {n} days. Better: run it on the top 1% from the results page`; the two menu entries that cannot work today, `metrics_rescore` and `metrics_refinement`, are never shown, GN-CNN-INVALID);
`GN-CPU-OVERSUB` suggests `cores / workers`; `ADG-RUNS-LOW`; `GN-EXH-BOX`.
**The server checks what is typed.** When it computes the Plan it checks every parameter and seed against the engine's schema (type, range, choices), so a script or a saved draft cannot start with a value the engine would refuse or read differently: a value outside the schema is a blocker, `{engine}: {field} is not valid.` (`E_PARAM_INVALID:<engine>:<field>`, with the problem as its cause), and a seed that is not a whole number from 0 up to the engine's maximum is `{engine} cannot read the seed {seed}.` (`E_SEED_RANGE:<engine>`: engines read a seed as an unsigned 32-bit number); both end with `The plan cannot start.` The rules above are enforced there too (`POST /api/plan` fills `plan.engines[].rules`, and a blocking rule reaches `plan.blockers`), not only drawn by the page.

**Repeatability.** `Random seed: 8415 (chosen for you, recorded).` **Re-roll** picks another; **Fix** accepts a typed value. **Replicates** `1`, `3`, `5` run the whole engine with consecutive seeds and let results show spread (the card shows the cost multiplier). Reason: a 14-bond control moves about 1 kcal/mol between seeds at 20 runs; a 26-bond peptide up to 2.3 [N].
The default seed is recorded, because an omitted seed used not to be stored [N]. Review 2026-12 (read, not run): the Plan chooses the seed (the one typed, else one derived from the draft and the engine), the Engines step shows it (`Ligandry is choosing a seed for this screen.` while the Plan is computed) and Review lists it per engine; the run document records `{value, source: plan | given | generated, planned}` for every engine whose schema has a seed, and `generated` (drawn by `runner.Campaign._seed` from `SystemRandom`) is only for a run that started without one.

**Hardware.** GPUs by name with free memory (`RTX 5070 Laptop - 6.9 GB free of 8.1`); the interface stores a device id; the server maps it to each engine's index base (AutoDock-GPU counts from 1, GNINA and DynamicBind from 0 [N]) and shows the conversion in `Show command`. CPU threads for GNINA are suggested as `cores / workers`.
`Run on: This computer.` Other backends are not shown (1.5).

**Engine-specific Decisions** raised in this step: Boltz-2 **protein alignment** (`msa_server`, no default): `Boltz-2 needs an evolutionary alignment of your protein. Use the free ColabFold server (your protein's sequence is sent to api.colabfold.com), choose your own alignment file, or skip it (less accurate).` Offline disables the server option with the reason, and nothing starts for Boltz-2 while Work offline is on and its alignment would come from the server (`B2-MSA-OFFLINE`, blocker: `Boltz-2 would send your protein's sequence to a server while Work offline is on`, with the fixes `Skip the alignment (less accurate; nothing leaves this computer)` and `Use my own alignment file`). The answer is what Boltz-2 runs with, not only a record of it: `Use the ColabFold server` sets the engine's `msa` to `server` (the only value that sends the sequence to api.colabfold.com), `Skip the alignment` sets it to `empty` (Boltz's own "no alignment", nothing leaves this computer), and `Use my own alignment file` cannot be a card answer, because the file is the `msa` setting itself (a path to an `.a3m` or `.csv` file): that option is listed disabled with the reason `Give the path of your .a3m or .csv file as the MSA setting of Boltz-2 on the Engines step; this question then goes away.` The engine's own default is `empty`, so no door of the product (the wizard, a legacy request, a campaign, the restart of an old screen) sends the sequence to the server unless the server was chosen: by this answer, by `msa: server`, or by the older `use_msa_server` setting. A screen stored before this and answered runs with its answer; one that has no `msa` runs the rest with `empty`.
Also `Only chain A is modelled. If your pocket is between chains A and B the prediction will not contain it.` (`B2-CHAINS`). DynamicBind: `No box is used. Poses are not relaxed in screening mode.` `no_relax` and `num_workers` are hidden because they do nothing in screening mode.
**The NA-TZ review.** When supplied AutoDock4Zn maps carry TZ pseudo-atoms and a molecule has nitrogens that Meeko typed NA, the Plan carries `na_tz` and this step shows `Nitrogen atoms the zinc grid pulls onto its TZ atom`: the notice `ADG-NA-TZ` with its own fixes (`Retype {atoms} tertiary-amine and sulfonamide nitrogens in {molecules} molecules to N`, `Retype {atoms} of {ligand} to N`), the list of every atom typed NA (`Atoms typed NA: {atoms} in {molecules}`; each row `{label}, atom {serial}`, its neighbours, a tag that says whether the recommended rule retypes it, `Rarely binds zinc: the recommended rule retypes it`, or only a choice of yours does, `May bind zinc: only a choice of yours retypes it`, and a tag `Retyped to N` or `Typed NA`), the state of the answer (`Nothing is retyped`, `Your answer is saved, not applied yet`) and **Put the NA types back**, which takes the whole answer back. A fix pressed here is a recorded settings edit, so `Ctrl+Z` also takes it back. The list of retyped atoms is sealed with the Plan (`SHA-256 beginning {hash}`) and named in the Methods text. A retype that was chosen has the notice `ADG-NA-TZ-RETYPED` with the fix `Take the retype out`; two blockers have fixes of their own: `E_NA_RETYPE_NO_MAP` (`The supplied maps have no map for atom type N, so atoms cannot be retyped from NA to N.`, fix `Take the retype out`, which opens this step) and `E_NA_RETYPE_STALE` (`A retype names an atom that is not typed NA in the prepared molecule.`, fix `Take the atoms that no longer match out of {ligand}`).

**A zinc the engine would score as a plain ion** (`metal_model:<engine>`, step Engines; `ligandry/plan/decisions.py`). When a kept zinc lies in or within the coordination reach of the box and an engine would score it as a plain ion (AutoDock-GPU without the AutoDock4Zn model: no TZ pseudo-atoms on the zinc and no maps of their own, or supplied maps built without it), the card says so in words (`{n} zinc ions lie in or within {reach} Å of the box, and {engine} would score them as a plain ion.`) and offers **Leave {engine} out of this screen** (recommended; it is the only answer that changes the draft, by switching the engine off, so the Decision goes with it and comes back if the engine is switched on again) or **Dock with {engine} anyway, with the zinc as a plain ion** (recorded, named in the Methods text and in a standing notice: `Poses near the zinc are scored by charge alone... Their scores are not comparable with AutoDock4Zn results.`). No Policy can answer it.
**A screen of cell responses.** When every engine of the Plan predicts a cell's response (today CellGemma alone) nothing is docked and the protein is not used, and the Plan says so everywhere instead of keeping docking words: the Sentence reads `Predicting how cells respond to {n} molecules with CellGemma (Balanced). The protein is not used.` (past tense once it ended) with no pocket, box, flexibility or cofactor clause; the held-rigid notice is not raised; the Review's readiness lines say `{target}: not used by the chosen engines.` and `No box needed by the chosen engines.`; the Methods paragraph says that each molecule was given to the model as its SMILES string and its name, that no structure was built, and, for each such engine, that it predicted how a cell's gene expression responds to each molecule and that the protein and the box were not used; and the screen's banner reads `Protein not used`. A Plan that mixes docking engines with CellGemma keeps each engine's own words (the protein is `not used` only when every engine ignores it), and a docking consensus recipe stays docking-only: a CellGemma score is a log-fold change of expression, not a binding score, and is never a term of one. An engine setting that cannot run (CellGemma: a signature readout with no gene) is a blocker with a button that opens the engine's page (`E_ENGINE_PARAMS`), unless a rule of the engine says it with its own fix (`CG-NO-SIGNATURE`: `A signature readout needs at least one gene`, fix: use the response strength).
**Combine engines.** With two or more engines: `How should results from several engines be combined?` **Show each engine separately** (default) or a recipe from `GET /api/consensus/presets` (`dbsa`, `vina_cnn`; ids are URL-safe; the legacy `dbsa-legacy` is shown only under "Compatibility" with `reproduces the old pipeline, which ranks the weakest predicted binders first`, `DB-SCORE-DIR`).
`Ranks are relative to this screen. They cannot be compared across screens.` Always changeable later in Results.

Controls summary:

| Control | Default | Validation | Microcopy |
|---|---|---|---|
| Use this engine (per card) | the recommended ready set | at least one; each must be ready or the Decision/blocker is shown | `Recommended for this computer` |
| Effort | Balanced | any edit becomes Custom with a diff | `{preset} sets {n} values. [Show them]` |
| Seed | concrete random number, recorded | integer; AutoDock-GPU accepts up to three comma-separated | `Docking is random. The seed makes it repeatable.` |
| Replicates | 1 | 1, 3 or 5 | `3 or 5 show how much the answer moves. Costs {n} times as long.` |
| Device | the first allowed GPU | must exist and be allowed (Settings) | |
| Combine | separate | weights at least 0 and not all 0 | |

States: *engine not installed* (Install card); *engine unhealthy* (`Installed but not working: {reason}` with Repair); *loading schema* (skeleton on the form); *plan recomputing*.
Keyboard: each card is a group whose first stop is the `Use this engine` checkbox; effort is a radio group; `Fine-tuning` is a disclosure; sliders respond to arrow keys (one step) and have a number field; `Reset` is a button; `Show command` opens a popover with a copy button.

Acceptance:
- **AC-NEW.ENGINES-01** A preset shows its values; editing one turns the chip to Custom with a diff. [C]
- **AC-NEW.ENGINES-02** No page code contains an engine limit or parameter label: all come from the description. [U, lint]
- **AC-NEW.ENGINES-03** Vina-GPU, Boltz-2, DynamicBind and CellGemma cards show `Not verified` and no time estimate. [C]
- **AC-NEW.ENGINES-04** Selecting `lsmet` `sd` with the automatic budget on is blocked with the one-click fix. [E2E]
- **AC-NEW.ENGINES-05** The seed is concrete before Review. [E2E]
- **AC-NEW.ENGINES-06** Boltz-2 selected with no alignment choice leaves `msa_server` open and blocks Start with 409. [E2E]

**One anatomy for every setting (added 2026-11-21, completed the same day; the binding detail is `docs/design/controls/CONTROLS_NOTES.md`).** A setting is a
control plus a line under it. The **unit is part of the control** (dimmed, tabular: `80 runs`, `8 Å`); the **band and the hard limits** come from the server
(the engine schema's `recommended`, `minimum`, `maximum`, `multipleOf`, or the `SettingDefault` of `GET /api/defaults`, API_CONTRACT 4.25; L2); and the line
carries the **default with its source and reason** (`DEFAULT 50 runs · Balanced preset`, `DEFAULT 7.4 · Physiological pH.`), a **Changed** marker when the value
differs (washed once, a static underline under reduced motion), **Reset** (`Alt+Backspace` anywhere in the row) and, for a changed value, **Compare**.
Reset removes what the person set (the preset, the engine default or the server's default applies again). A row whose default is not known (the document is
still loading, could not be read, or lists none for this setting) prints **no default** and says in words why Reset waits; the page never prints a remembered
value. The same anatomy is on every step that has settings: the **Protein** (pH, waters, additives, with the server's default for the hydrogens), the
**Pocket** (padding, grid spacing), the **Molecules** (starting 3D shape), the **Engines** (every parameter, effort, seed, replicates, device), the
**Flexibility rules** (5.4: the default of a rule is the Plan's own: an option the Plan does not list as changed is at its default, and a changed two-valued
one has the other value; the ring opening and the patterns are named by the server) and the **Review** (trust checks); and on the Settings pages (7.4).
**Compare** sets the two values side by side. Where a setting changes the cost, what each would cost is asked of the server with an inline draft (contract 7.2:
nothing is stored but the Plan) and the rows both Plans carry are compared; a Flexibility rule adds what it would do to this set (the rule preview of 5.4); where
the server states no consequence (a choice of the protein) the popover prints the server's sentence about the default and `No estimate for this setting.`
**Undo** is for every change: a settings edit of the draft is a labelled merge patch with its inverse (edits to one setting within 1.2 s are one step; a Reset is
a step of its own; a fix applied from a notice is such an edit too, labelled with the fix's own words, so `Ctrl+Z` takes it back and the same fix pressed twice in a moment is one step); a choice of the protein is a request of its own (`PATCH /api/receptors/{id}`), so the Protein step keeps a small history of them, each
offering **`Restore {previous}`** by the very same request (also listed in the tray under `Recent changes to the protein`); a Settings page offers the same
`Restore`. **The rigid-body choice is none of this**: it is never reset from the tray and never recorded for Undo; only its acknowledgement makes it, and one
click (`Switch back`) takes it back (5.4).
**Fine-tuning** (the advanced settings) is a fold at the end of each engine card and of each step with settings: it is always one visible control away,
its title carries the count (`Fine-tuning · 1 changed`), a **changed value is never hidden** (shut, the fold lists what differs, each with its Reset), a search
box appears above six rows, and its open state is remembered for the session. The **settings tray** (a button in the Sentence bar of every step,
`3 changed`) lists what differs from the recommended defaults across the steps with *from → to* values and units (the Flexibility rules included), **Reset one /
this step / all** and **Undo / Redo** of the last settings change. The **live cost line** under the Sentence (`TIME about 3 h 35 min to 4 h 11 min · GPU MEMORY
2.0 GB · DISK 1.2 GB · MOLECULES 1,198 [Estimate]`) is `Plan.estimates`, refreshed after every save, with its evidence chip; it is never computed by the page
(L2, L3). **Validation is instant and in words**: a typed number is checked against the server's bounds as it is typed and an invalid value never reaches the
draft; the message sits beside the field with its **fixes as buttons** (`Use 1000 runs`, `Restore 80 runs`), the step lists every invalid field in an **error
summary** that links to each, and Continue stays disabled with its visible reason (`Fix 1 setting first.`, 2.8 Why-not). A number field never rewrites what the
person is typing, and shows at once a value that changes from outside (a Reset, an Undo, a fix). A label that uses a term of the glossary (pH, padding, grid
spacing, hydrogens, search repetitions, exhaustiveness, free bond, the rules, seed, replicates) carries a small help button that opens the glossary's one plain
sentence (A.5), on focus too.

### 4.5 `NEW.FLEX` ("How may the molecules move?")

Specified in full in **section 5** (5.5 for the screen, 5.6 for the drawer, 5.7 for Decisions). In the journey it contains the flexibility headline, the mode cards, the rules, the distribution, the ledger, the open Decision cards, the "Not sampled" panel and a short **Chemistry** panel:

| Control | Default | Microcopy |
|---|---|---|
| Starting 3D shape | as chosen in step 3 | `Ring shapes, cis or trans amides and stereochemistry stay as they are in the starting shape. Ligandry makes one starting shape per molecule.` |
| Partial charges | Gasteiger (Advanced, managed) | `Changes electrostatic terms, not speed.` Other Meeko models are listed only when Expert controls are on. |
| Charge state | as drawn | The charge precheck lists molecules drawn neutral. Open Protonation to calculate solution states at assay pH, inspect site and macroscopic pKa values, and save selected states to a new molecule set. |
| Atom types without maps | automatic | `Extra maps are built for F, Cl, Br, B ... found in your molecules.` (`X-LIG-ATOMTYPE`) |

The step cannot be skipped: its stepper state is `Not started` until the Plan carries an audit and `Needs you` until every blocking flag has a decision.

### 4.6 `NEW.REVIEW` ("Here is exactly what Ligandry will do")

Header: `/screens/new/review`, `features/screens-new/review`, M3, flag `plan_api`. **Reviewed is executed:** this page renders one immutable Plan; Start posts its `plan_id`.

```
 Review                                                  plan a3f9c2 (sealed when you press Start)
 +-----------------------------------------------------------------------------------------------------+
 |  Docking 1,198 molecules [all free to bend: median 7 free bonds, longest 31] into the pocket of     |
 |  chains A and B of tr.pdb [30 x 26 x 26 Å at 58.99, 58.47, 49.19] with AutoDock-GPU [Balanced] and  |
 |  GNINA [re-scoring]. The protein is held rigid. Waters and FAD, NDP are removed. Seed 8415.         |
 +-----------------------------------------------------------------------------------------------------+
  NEEDS YOU (2)                                                       HEADS-UP (3, grouped by cause)
  [Decision] 3 molecules exceed AutoDock-GPU's 57 free bonds          ! 41 molecules have 16+ free bonds: scores may move 1 kcal/mol between seeds
     ( ) Skip them only for AutoDock-GPU (GNINA still docks them)     ! GNINA will treat 2 large rings as rigid
     ( ) Skip them everywhere                                         ! GNINA is the slow part: about 10 s per molecule on this protein
     ( ) Freeze bonds to fit  [Open assistant]
     ( ) Let them fail visibly                    [Change engines]
  WHAT WILL HAPPEN                                                    WHAT STAYS FIXED
  1 Prepare the protein (hydrogens kept)   2 Build maps ~9 s [cached]   Protein   rigid, one structure
  3 Prepare 1,198 molecules ~4 min          4 Dock: AutoDock-GPU ~28 min  Waters    removed
  5 Dock: GNINA ~3 h 15 min   6 Rank and save                            Cofactors removed: FAD, NDP
  Total about 3 h 50 min [Estimate, measured on similar]   Disk ~1.2 GB   Shapes    starting shape ETKDGv3 seed 42
  Uses GPU 1 (RTX 5070, 6.9 GB free).                                    Box       30 x 26 x 26 Å
  Trust checks (optional):  ( ) Re-dock the reference molecule first (about 20 s)  ( ) Dock the 3 controls first  ( ) Random pilot of 50 (seed 7)
  [Show exact commands v]  [Show every effective parameter v]  [Methods paragraph v]        [Save draft] [Export as script] [Try 5 molecules first]
                                      [ Start screening 1,198 molecules (3 will be skipped for AutoDock-GPU) ]
```

(All numbers are illustrative; the real ones come from the Plan. The example arithmetic: 1,198 molecules x 1.38 s = 28 min and x 9.8 s = 3 h 15 min, both measured per molecule on the TR protein [N]; preparation time is an assumption.)

Layout order, top to bottom: **Sentence** (full); **Before you start** (readiness list, one line each with its shape and word: Target, Pocket, Molecules, Engines, Flexibility, Disk, GPU, Network); **Needs you** (open Decision cards resolvable in place, at most three expanded) and **Heads-up** (grouped by cause with counts, top five shown, never burying a blocker);
**What will happen** (steps with time ranges and evidence chips, grid reuse `maps for this protein and box exist: reused`); **What stays fixed**; **Cost** (per engine: molecules, batches, time, disk, GPU memory, preparation time); **Reproducibility** (software versions with probed limits and dates, protein and molecule-set hashes, seeds; each engine's version is printed under the engine's name, not under the server's key `engine:<id>`); **Trust checks**; the **launch bar**. An answer to a Decision about molecules is applied to every molecule it is about, not only to those the card names (a card names at most 50): with 60 molecules over an engine's limit and `Skip them only for {engine}` answered, all 60 are skipped.

**The launch bar and the Start label** (final copy; the label always names the consequence):

| State | Label | Behaviour |
|---|---|---|
| Ready | `Start screening 1,198 molecules · 2 engines · about 3 h 50 min` (the duration only when an evidence chip exists; when the estimate is `unverified` the label ends `(not verified)`) | `POST /api/runs {plan_id}` |
| Ready with skips | `Start screening 1,198 molecules (3 will be skipped for AutoDock-GPU)` | |
| Blocked | `Start blocked: 2 decisions to make, 1 engine missing` with links to each | pressing it moves focus to the first open Decision (L5) |
| Computing | `Checking the plan...` | disabled |
| Stale | `The plan changed. Review the changes.` with a diff (`Changed since you looked: box centre`) | Start enabled only after the diff is acknowledged |

**The server is the gate.** `POST /api/runs {plan_id}` re-verifies that the Plan is still valid (input hashes unchanged, engines healthy) and returns **409** with a Plan diff or the list of open Decisions when it is not (`PLAN_STALE`, `DECISIONS_OPEN`); nothing starts. The flags of the controls are part of what is compared: the Plan keeps the ones it saw, and a control flagged the other way, or un-flagged, in the molecule set since the Plan was reviewed is `PLAN_STALE` with the change `control flags` (`Changed since you looked: the control flags of {names}`), because the hit gate and the ROC AUC rest on them. A plan has one screen in progress at a time: a second start of it (a double click, a second tab, a retry after a timeout) is refused with 409 `PLAN_STARTED` (`This plan is already running as a screen`, fix **Open the running screen**) and makes no second screen, while a plan whose screen ended starts again; and while Ligandry is stopping a start is refused with 503 `E_SHUTTING_DOWN` (`Ligandry is stopping`). The page shows these two, and any other refusal of the gate, as the error panel under the launch bar with the server's fix buttons. The legacy body is removed from the public API after M3; until then it passes through the same audit and Decision gate (U7).
The CLI, exported scripts and resume go through the same gate (MD18).

**Heads-ups** may be acknowledged (a visible `I understand` per item), but a flag that attaches to a molecule is never dismissed for good (I13): acknowledging hides the card for this session; the flag stays in the ledger, the row badge and every export. The line that says how many are hidden has **Show them again**, so a heads-up pressed by mistake, or one that carries buttons (the NA-TZ one carries the retype fixes), comes back with its fixes.
**Try 5 molecules first** creates a normal screen from the same plan with a random subset of 5 (seed recorded) taking about 20 s; it is promoted (`Recommended before 1,198 molecules`) when the set is over 200 or this is the person's first own screen. **Export as script** is generated from the same plan (every edited value appears, I15).
**Methods paragraph** is server-generated, copyable, and appears in exports and the Record (`Molecules were prepared with Meeko 0.8.0 and RDKit 2026.09.1 ... docked with AutoDock-GPU v1.6 (50 runs, seed 8415) ...`). It names each engine with the version of its build, prints beside the settings that were set the search settings an engine uses when neither the preset nor the person set them (the schema's defaults of the search-effort group), and names the waters that were kept when a selection was made.

**Large libraries.** When a full audit before Start is not feasible (building a 25-mer takes about 56 s and a 30-mer about 130 s [N]; the thesis library is about 16,000 peptides), the Plan carries `completeness: {audited: 500, of: 16212, method: "stratified sample by length and class", seed: 7}` and Review shows:
`We checked a stratified sample of 500 of 16,212 molecules (seed 7). The rest are checked as they are prepared.` followed by a **radio group with no preselection** that blocks Start until one is chosen (unless a visible Policy answers it, and then the radio is replaced by `Molecules that turn out to exceed an engine's limit are handled by your policy {policy}.`):
`Molecules that turn out to exceed AutoDock-GPU's limit of 57 free bonds:` ( ) `skip them and list them` ( ) `fail them visibly`. There are two answers, and a running screen never stops to ask. Until one is chosen the line under the question reads `Choose one of the two before you can start.`, and the launch bar's blocked list names `1 question about the molecules not checked yet` with a link to the question. When a molecule of the unchecked remainder is found over an engine's free-bond limit while it is prepared, `skip them and list them` skips it for that engine and lists it in the Problems (`They are not docked by that engine and they are listed in the problems.`; the row's reason reads `{free} free bonds; {engine} accepts at most {limit}. Skipped, as you chose for molecules found over a limit.`), and `fail them visibly` sends it to the engine, whose own refusal is the row (`Their rows show the engine's own refusal.`). The skip applies to an engine that reads the prepared PDBQT, against a limit the program already knows; where no limit is known nothing is skipped and the engine refuses what it refuses, in its own words. The molecules the audit did check keep the answers of their own Decisions. The answer is the user's recorded choice, never an automatic one, and it is printed in the Sentence. A Plan made earlier whose answer to this question is one that is not offered any more is stale: Start shows `Changed since you looked: the answer about the molecules not checked yet ({answer}) is not offered any more`, and computing the Plan again from the draft asks the question again; a draft saved with such an answer loads with the question open, and Start stays closed until one of the two is chosen.
Whether a cheaper embedding gives the same torsion tree is unverified [I]; the first release audits with the production embedding and shows its cost per molecule.

States: *loading plan*, *blocked*, *ready*, *stale*, *starting* (button spinner with `Starting...`, then navigation to the Live page), *409* (the diff or the decision list inline; any other refusal as the error panel).
Keyboard: `Ctrl+Enter` Start when ready; `Tab` order is Sentence links, Needs you, Heads-up, What will happen, Trust checks, launch bar.

Acceptance:
- **AC-NEW.REVIEW-01** With an open Decision, Start is disabled and a direct `POST /api/runs {plan_id}` returns 409 `DECISIONS_OPEN`. [E2E, API test] (HT08)
- **AC-NEW.REVIEW-02** If the receptor file changes after Plan, Start returns 409 `PLAN_STALE` and the page shows the diff. [E2E] (HT09)
- **AC-NEW.REVIEW-03** The Start label names the skip count when molecules will be skipped. [C]
- **AC-NEW.REVIEW-04** The Sentence on Review equals the Sentence on the Record page for the same plan. [E2E] (HT10)
- **AC-NEW.REVIEW-05** An exported script contains every edited value (HT12). [E2E]
- **AC-NEW.REVIEW-06** With a sampled audit, Start is blocked until the over-limit policy radio is answered or a named Policy applies, and the answer appears in the Sentence. [E2E]
- **AC-NEW.REVIEW-07** Heads-ups are grouped by cause; the page shows at most five and a count of the rest, and a blocker is never hidden by them. [C]
- **AC-NEW.REVIEW-08** **What this screen would take.** Before Start the page shows the estimate card from `POST /api/runs/estimate` (API_CONTRACT 8.18) beside the launch bar: the time as a range with the word for how sure it is (`Measured`, `Calibrated`, `Estimated`), the GPU and the memory it will hold or `Not used`, the processor threads and core-hours, memory, disk, energy, and money only when the owner priced something (`Not priced` otherwise, never a guess). A refusal of the estimate (a stale plan, an open Decision) is shown exactly as the same refusal of Start. Nothing is started by asking. [E2E, API test]
- **AC-NEW.REVIEW-09** **Held starts (hosted workstation only).** When the operator approves jobs first, the launch button reads `Submit for approval` and the answer `202 AWAITING_APPROVAL` opens the sent-for-approval page (what was sent, its estimate, its place in the queue, a link to `My submissions`) instead of a run. The local program has no such button and no such page. [E2E]

### 4.7 Defaults at a glance

Principle: **a default may choose a safe, reversible, recorded value; it may never make a scientific decision that has no safe value** (a pocket, a cofactor, a rigid mode). Where no safe value exists the step stays incomplete and says what is missing. Every default is visible, carries its provenance when it differs or is derived (MD20), and resets with one click.

**Where the defaults come from (2026-11-21).** The table below specifies the values; the interface holds none of them (L2). It reads each default from the server:
the Draft's own fields, the protein's choices (pH, waters, additives, hydrogens), the trust checks and every leaf of the settings record from
**`GET /api/defaults`** (API_CONTRACT 4.25: `{version, draft: {id: SettingDefault}, settings: {id: SettingDefault}}`; a `SettingDefault` is the value, its unit, its
range and step, the recommended band, the options, a one-sentence `reason` and its `basis`); an engine's from its schema and presets (4.4); a Flexibility option's
from the Plan (`flexibility.changed_from_defaults` and `flexibility.options`; a default the Plan cannot name is the Plan of the same draft with the option cleared).
While the document is loading or could not be read, a row prints **no default** and says why Reset waits (`Reset waits: Ligandry has not sent its defaults yet.`); it never prints a remembered value.
A Reset is the removal of what the person set: a merge patch with `null` for the key (RFC 7396), for the draft and for the settings record alike. Two defaults are not
compared or reset from the tray, on purpose: the pilot sample (the server states no default for it) and the flexibility **mode**, which is never reset except by its own card
and its acknowledgement (5.4).

| Step | Control | Default | Why | Validation (server) |
|---|---|---|---|---|
| Target | Chains kept | all protein chains | removing a chain is a decision | at least one; Boltz-2 needs exactly one |
| Target | Water | Remove | standard practice; shown, reversible | |
| Target | Common additives (listed) | Remove | known noise; listed, reversible | |
| Target | Other hetero groups | **none (Decision)** | a cofactor can define the pocket | blocks until each is Keep or Remove |
| Target | Alternate positions | highest occupancy | visible, reversible; Meeko exposes `--default_altloc` [N] | listed when near the pocket |
| Target | Hydrogens | keep the file's when at least 20 percent of atoms, else add at pH 7.4 | `prep/receptor.py` rule [N] | pH 0 to 14 accepted, 6.0 to 8.0 recommended |
| Pocket | Box | **none** | the main scientific choice | BOX-* checks |
| Pocket | Padding | 4.0 Å | GNINA default | grid limits per engine |
| Pocket | Spacing | 0.375 Å | AutoDock default | at most 1.0 Å for AutoDock-GPU; warn above 0.5 |
| Molecules | Duplicates | remove by canonical SMILES, listed | silent drops are forbidden; listed ones are fine | |
| Molecules | Peptide windows | 3 to 9, step 1, remove duplicates | the thesis workflow | 1 to 50; min at most max |
| Molecules | 3D shape | the file's own if 3D, else ETKDGv3 seed 42 + MMFF94 | `flexibility.md` 6.5 [N] | provenance per molecule |
| Molecules | Controls, filters, sample | none, all off, off | | a sample is random with a visible seed |
| Engines | Engines | the recommended ready set (chip) | reversible, recorded | at least one |
| Engines | Effort | Balanced | lowered seed spread from 0.17 to 0.11 kcal/mol at about 1.5 times the time [N] | edit becomes Custom |
| Engines | Seed, replicates | concrete random seed; 1 replicate | reproducible, recorded | integer |
| Engines | Batch size | chosen from the estimate so a batch lasts about 2 to 5 min (managed) | progress and pause granularity [I] | 10 to 1,000 |
| Engines | Consensus | off for one engine; equal weights, min-max for two or more | | weights at least 0, not all 0 |
| Flexibility | Mode | **Let every free bond move** | the only default that cannot silently change science | rigid body needs acknowledgement |
| Flexibility | Amides, large rings, polar-H, symmetric tops, esters | frozen, open, free, free, free | Meeko 0.8.0 defaults, made visible | what-if counts shown |
| Flexibility | Over-limit policy | **none: you choose** (skip and list, or fail visibly) | no automatic choice | Start refused while open |
| Review | Trust checks, pilot sample | offered, none forced; off | | random with seed if on |

### 4.8 Where validation lives, severities and notices

| Kind | Where | Examples |
|---|---|---|
| Syntax and bounds (instant) | client, from the JSON schema subset and the server's `SettingDefault` ranges (`GET /api/defaults`) | integer, min and max (a minimum may be exclusive: the grid spacing is more than 0.05 Å), a multiple of the step, required, file type, SMILES not empty |
| Semantics (debounced 250 ms) | server `POST /api/plan` | `requires` rules, box limits per engine, free-bond limits, atom types, engine health, disk, VRAM |
| Facts about molecules | server worker (RDKit and Meeko live in the `rdkit-meeko` environment, not the API's [N]) | rotatable bonds, audits, depiction coordinates |
| Authority | server only | the browser never decides whether a configuration is valid (L11) |

The instant check answers **in words, beside the field, with the fix as a button** (`Padding must be at most 20.0 Å.` / `Use 20.0 Å` / `Restore 4.0 Å`): it says what is wrong, names the unit, offers
only a value that would itself pass, and never sends the invalid value to the draft or to the settings record (the field keeps what was typed, the last good value stays in force). The step lists every
invalid field in one summary and blocks Continue with its reason; the Settings pages use the same check for their numbers (7.4). The range is the server's own, so a limit that moves with a release moves here without a change of the page (L2, L11).

Severity ladder (every notice carries a stable id and one of): `info`, `heads_up`, `decision` (blocks Start until answered), `blocker` (cannot be answered here; fix elsewhere), `failure` (something failed), `invalid` (a value exists but must not be trusted: `ENGINE_DISAGREES`, `FROZEN_MOVED`).
Only `decision` and `blocker` can stop Start. Notice ids: `ADG-*`, `GN-*`, `VG-*`, `B2-*`, `DB-*`, `X-*` (engine and cross-engine notes), `T-*` (target), `BOX-*`, flexibility flags (5.7), `E_*` (errors).
The ids the working tree already emits and this document had not registered (review 2026-10-14; each needs its catalogue entry): `ADG-REFUSED` (the engine's own `Error:` lines when it refuses a molecule; the id this document earlier called `ADG-TORS-HARD` in 9.4), `ADG-DLG-TRUNCATED` (a DLG without its closing `Run time` line: not a result), `ADG-TORS-QUALITY` (the 16-to-24 free-bond band of the Balanced and Max accuracy presets, a heads-up; `ADG-TORS-UNRELIABLE` is the band above it), and the `BOX-*` refusals of 4.2.
Decision kinds, the complete list shared with the contract (11.4): `over_limit`, `over_limit_remainder` (the sampled-audit radio of 4.6), `rigid_ack`, `rigid_body_found`, `supplied_pdbqt`, `engine_cannot_honour`, `prep_failed` (`Re-prepare` / `Leave out` of 5.5), `hetero_group`, `nonstandard_residue`, `msa_server`, `box_conflict`, `metal_model` (4.4) and `salts` (`Keep the largest` / `Reject`, 4.3). The model of the target and molecule-set documents also lists `name_collision`, which nothing emits: a name collision is the set's `name_collisions` list and a blocker (4.3). A Policy may answer `over_limit` and `over_limit_remainder` (one class), `supplied_pdbqt` and `engine_cannot_honour`, nothing else (2.8).

---

## 5. Flexibility model (binding requirements)

This section is the interface half of `docs/design/notes/flexibility.md` and answers owner directive 2. Everything here is a **view over the server's audit**; the page decides nothing about chemistry (L2, L11).
The rule it implements: **a molecule is never docked with fewer free bonds than it has, unless a person chose that, knowingly, and every result says so.**

### 5.1 The promise, the facts behind it, and the binding requirements

> **No molecule is ever docked as a rigid body unless you chose that, knowingly. For every molecule you can see which bonds are free, which are frozen and why, what each engine will do with it, and what the engine reported afterwards.**

Facts the interface must make visible (all **[N]**, measured on this host with Meeko 0.8.0, RDKit 2026.09.1, AutoDock-GPU v1.6, GNINA v1.3.3):

1. The default path is flexible (Meeko torsion tree), but the count Meeko computes was dropped before it reached the API. The interface needs it per molecule, from the audit.
2. Three numbers disagree: RDKit strict rotatable bonds, Meeko `TORSDOF`, and the number of `BRANCH` lines written. The engine moves and charges for the `BRANCH` count. Muscone has `TORSDOF 0` and 14 `BRANCH` lines; AutoDock-GPU docks it with 14 and adds 4.18 kcal/mol.
3. Bonds freeze silently in five ways: amides, rings under 7 atoms, macrocycles Meeko cannot open (a 16-ring with no eligible C-C bond, any ring above 33 atoms: 0 torsions and no warning), bonds that rotate nothing, and whatever a supplied PDBQT already lacks. Each becomes a reason code.
4. A rigid-body molecule can still arrive through a **supplied PDBQT** (for example one made by a converter's rigid option) and through resuming a run that re-adopts a file already in the run folder. The interface audits every supplied file and the server closes the resume path.
5. **AutoDock-GPU v1.6 as built here accepts exactly 57 torsions and 256 atoms** (57 and 256 ran; 58 and 257 were rejected) and at most 32 atom types (read from the source headers, not probed). The "32 torsions" in the brief is not reproduced on this build (OD8). The interface never contains a limit; it reads it from the installed engine.
6. An over-limit molecule does not fail the engine process: AutoDock-GPU prints the reason, skips the job and exits 0; the old adapter then said "no DLG produced". Ligandry quotes the engine's own message.
7. Flexibility changes the score: AutoDock-GPU adds 0.2983 kcal/mol per written torsion (a 9-mer +11.63; benznidazole +1.49; rigid +0.00). Rankings across different torsion counts are biased unless the term is shown.
8. Macrocycle flexibility exists only in AutoDock-GPU. GNINA rejects the pseudo-atom types Meeko writes ("CG0 is not a valid AutoDock type") and, given an SDF, keeps every macrocycle ring rigid.
9. Receptors are rigid in AutoDock-GPU, Vina-GPU and GNINA; flexible receptor residues do not work end to end today.
10. Docking is stochastic: a 14-torsion control moves about 1 kcal/mol between seeds at 20 runs; a 26-torsion peptide up to 2.3.

**Binding requirements** (`FX-n`). Each is testable; each maps to invariants (5.12) and tests (13.2).

| # | Requirement |
|---|---|
| FX-1 | The default mode is **flexible**: every bond rotates except those chemistry freezes. No code path lowers the number of free bonds without a recorded cause chosen by the user, including error fallbacks and timeouts. |
| FX-2 | **Rigid body** is reachable only through the acknowledgement of 5.4, recorded `{ack:user, at, molecules:n, text_version, reason?}`, per screen. It is implemented through Meeko's `rigidify_bonds_smarts` (`["[*]~[*]"]`, indices `[[0,1]]`), **never** a converter flag. The strings `-xr` and `--rigid` appear nowhere in the interface or in preparation code. The mode is gated by capability `fixed_shape_mode`, **off until the audit worker (FX-4) ships**; while off the third mode card is disabled with `Not available yet in this version`. |
| FX-3 | The free-bond count shown everywhere is the number of `BRANCH` lines **parsed back from the written file** (I2, I9). `TORSDOF` appears only as a secondary fact for opened macrocycles. |
| FX-4 | The **audit worker** is built first among backend items. It builds the audit from the same Meeko setup that writes the file, accounts for every bond (I1), explains every reduction (I3) and reads the file back (I14). No rigid path is offered until it exists. |
| FX-5 | Limits (free bonds, atoms, atom types) are **probed on the installed build**, stored with the engine version and date, and checked **before** the run and **again** on the engine's own output (I6). A literal limit in interface code fails lint (`no-magic-limits`). Probe fixtures N and N+1 exist for every build the installer can produce (release and source build). |
| FX-6 | No automatic choice among over-limit options exists, including "if too many free bonds, make it rigid". The options are 5.7's, none preselected, answerable by a visible named Policy. |
| FX-7 | **One front door.** The UI, the CLI, exported scripts, resume and any legacy request body pass the same server-side audit; no prepared file reaches an engine without an audit record (the gate sits in the engine-adapter layer). Supplied files are read back (`BRANCH`, `TORSDOF`, `REMARK SMILES`) and flagged at intake (I7, I8). |
| FX-8 | An engine never adapts a request quietly. For each (molecule, engine) the planner returns `honoured`, `honoured with change` or `not applicable`; the user chooses to run with the stated change or exclude; the choice is stored per pair (I10). |
| FX-9 | Flexibility **travels with the score**: a badge on every row, columns in every table, fields in every export, grouping in consensus and compare (I12). |
| FX-10 | A flag attached to a molecule cannot be dismissed for good (I13). |
| FX-11 | Flexibility settings are **read-only** once a screen exists. Changing them means **Duplicate with changes**, or an explicit resume that re-prepares and shows the diff (I8). |
| FX-12 | A failed preparation is a **visible failure** for that molecule, never a rigid fallback. |
| FX-13 | The page computes no count, limit or flag; it renders the Plan and the audit (U1). |
| FX-14 | The protein is stated rigid wherever it is rigid; no flexible-receptor control exists until it works end to end (5.11). |
| FX-15 | What no engine samples is stated plainly and never hidden (5.11). |
| FX-16 | For GNINA on default settings (an SDF input) the count is labelled **estimated**; the user can switch GNINA to the audited PDBQT, and GNINA automatically receives the PDBQT whenever the effective settings differ from plain defaults (5.8). |

### 5.2 The degrees-of-freedom matrix (the acceptance checklist for directive 2)

Every scientific degree of freedom: where the user **sees** it, where the user **changes** it, how it is **recorded**. **A row with a gap is a defect**; the matrix is a test (13.2, HT21) that walks every row.

| # | Degree of freedom | Seen at | Changed at | Recorded in the Record as |
|---|---|---|---|---|
| 1 | Flexibility mode (flexible, custom, rigid body) | Sentence, run banner, every result row, flexibility headline | `NEW.FLEX` mode cards | `flexibility.mode`, `ack` |
| 2 | Amide, large-ring, polar-H, symmetric-top, ester rules | per-molecule audit, rules panel | `NEW.FLEX` rule rows | `flexibility.rules` |
| 3 | Frozen bonds chosen by the user | ledger, drawing, result flexibility cell | the drawer (click a bond) or a rule | `flexibility.freeze[]` with `applied` and `ignored` |
| 4 | Over-limit molecules and their policy | Decision inbox, ledger | Decision card or named Policy | `decisions[]`, `policy` |
| 5 | Supplied PDBQT files | molecules table, intake banner, Decision card | `Dock as is` / `Re-prepare` / `Leave out` | `decisions[]`, `source: supplied` |
| 6 | Starting 3D shape (conformer) | molecule drawer, step 3 | step 3 and `NEW.FLEX` | `conformer.method`, `seed` |
| 7 | Molecule protonation and tautomer | `X-LIG-PROTONATION` list | not editable (stated) | `protonation: as written` |
| 8 | Receptor chains, waters, additives, hetero groups, altlocs | target report | `NEW.TARGET` | `target.actions[]`, prepared hash |
| 9 | Receptor protonation (pH, histidines) | target report | `NEW.TARGET` | `target.ph`, `target.his[]` |
| 10 | Receptor flexibility | Sentence, engine card, banner: "The protein is held rigid" | not offered until it works | `receptor.flexibility` |
| 11 | Box centre, size, spacing (Å and points) | `NEW.POCKET`, Sentence, Plan | `NEW.POCKET` | `box` |
| 12 | Per-engine parameters, managed values | engine card, Review "effective parameters" | `NEW.ENGINES` | `engines[].params` with provenance |
| 13 | Effort preset and its expanded values | engine card | `NEW.ENGINES` | preset id plus values |
| 14 | Seed, replicates | engine card, Sentence | `NEW.ENGINES` | `seeds[]` (concrete) |
| 15 | Device (GPU) | engine card, Settings | `NEW.ENGINES`, Settings | device id and name |
| 16 | Which file each engine reads (PDBQT or SDF) | `Engines` tab of the drawer, engine card | drawer toggle `Use the prepared PDBQT for GNINA` | `engines[].reads_file` |
| 17 | Consensus terms, weights, normalisation | Results, Consensus | step 4 default; Results live | `consensus` |
| 18 | Control molecules and hit margin | results header | step 3 role; Results | `controls[]`, `margin` |
| 19 | Subset, filters, pilot sample | step 3, Review | step 3 | `selection` including random seed |
| 20 | Tool versions, probed limits | Review "Reproducibility", Engines | Engines (update) | `environment` with `components.lock` |
| 21 | Policies that answered Decisions | Sentence, banner, results header | Settings, Policies | `policies[]` |
| 22 | Engine-specific privacy choices (Boltz-2 alignment) | `NEW.ENGINES` | Decision card | `decisions[]` |

### 5.3 Counting, vocabulary and reason codes

**What a number means.** `free bonds` is the number of `BRANCH` lines in the prepared file. The drawer states the others as secondary facts: `RDKit counts 34; Ligandry wrote 39 = 34 skeleton + 5 OH or NH hydrogens`. Every RDKit-strict rotor that is not written carries a reason; `UNEXPLAINED_FREEZE` fails that molecule's preparation instead of showing a warning (I3).
The RDKit baseline is always computed on the heavy-atom graph and says so (with explicit hydrogens it is a larger, different number [N]).

**Bond states** (every bond is exactly one): `free`, `frozen` (with a reason), `cut` (the bond Meeko removed to open a ring, replaced by two glue atoms), `merged hydrogen` (counted once, not listed). They add up to the molecule's bond count (I1).
**Rigid by chemistry** (no candidate bond: adamantane, coronene) is information and never a warning, so real rigid-body accidents stand out.

**Reason codes** (stable ids) with final copy:

| Code | State | Title | Explanation shown | Can be changed by |
|---|---|---|---|---|
| `rotatable` / `skeleton` | free | Free bond | `This bond turns. The engine searches its angle.` | freeze this bond; freeze every bond like it |
| `polar_h` | free | OH, NH or SH hydrogen | `Turns a hydrogen on an O-H, N-H or S-H group. No heavy atom moves; it costs search time and {per_bond} kcal/mol.` | freeze all polar-H rotors |
| `symmetric_top` | free | Symmetric group | `Spins a CF3-like top. Turning it changes nothing physical, but it counts as a free bond.` | freeze all symmetric tops |
| `ester` | free | Ester | `An ester bond. Meeko lets it turn; some people prefer it fixed.` | freeze all esters |
| `released_amide` | free | Proline-like amide | `Both cis and trans are allowed for this amide, like proline in a peptide.` | none (shown for transparency) |
| `ring_opened` | free | Opened ring bond | `This ring bond became free because another bond in the ring was cut.` | Large rings: keep fixed |
| `cut` | cut | Cut bond | `The bond Ligandry cut to open this ring. Two glue atoms keep the ring closed.` | Large rings: keep fixed |
| `order` | frozen | Double, triple or aromatic bond | `These bonds cannot twist.` | never |
| `ring` | frozen | Small ring | `Rings of fewer than 7 atoms keep their shape. Chair and boat shapes are not sampled.` | Expert: open ordinary rings |
| `macro_rigid` / `no_cc_bond` | frozen | Large ring kept fixed | `No single carbon-carbon bond in this ring could be cut open. It stays fixed in every engine.` | Allow cutting aromatic bonds |
| `macro_rigid` / `rigid_macrocycles` | frozen | Large ring kept fixed (by you) | `You asked to keep large rings fixed.` | Large rings: open |
| `macro_rigid` / `too_large` | frozen | Ring too large | `Rings bigger than 33 atoms are not opened.` | Expert |
| `amide` | frozen | Amide | `The C-N bond is planar and partly double (amide, thioamide, urea, amidine, guanidine). It is held still unless you let amides rotate.` | Amide bonds: rotate |
| `linear` | frozen | Next to a triple bond | `Rotating this changes nothing.` | never |
| `terminal` | frozen | Rotates nothing | `Only one atom hangs off this bond.` (collapsed by default, counted) | never |
| `user` | frozen | Fixed by you | `You froze this bond ({n} molecules, {time}).` | un-freeze |

### 5.4 Modes, rules, precedence and the acknowledgement

**Mode cards** (three, radio):

| Card | Value | What the card says (final) |
|---|---|---|
| **Let every free bond move** (default, `Recommended`) | `flexible` | `Every bond that can twist may twist, except those chemistry keeps still (double, aromatic, ring and amide bonds).` |
| **Keep some bonds fixed** | `custom` | `Start flexible, then freeze the bonds you choose. Shown as "Flexible, 3 frozen by you".` Becomes active automatically when a rule or bond is frozen. |
| **Rigid body (your choice)** | `rigid` | bordered, with a warning shape and the label `Not recommended for screening`. Selecting it opens the acknowledgement. Disabled with `Not available yet in this version` while `fixed_shape_mode` is false. |

**Acknowledgement dialog** (the only way to enter `rigid`; recorded as `{ack:user, at, molecules:n, text_version, reason?}`):

> **Dock {n} molecules as rigid bodies?**
> `Each molecule will be docked as one fixed piece, in the shape it has in the starting 3D. Nothing bends during the search, AutoDock's torsional term will be 0, and the scores cannot be compared with screens where molecules can bend. Every result from this screen will carry the tag "Rigid body (your choice)".`
> `This suits fragments and molecules you have already placed. For flexible molecules it answers a different, easier question.`
> `Reason (saved with the screen, optional): [______________]`
> `[ ] I understand that scores from this screen are not comparable with flexible screens.`
> **[Keep bonds free (recommended)]**   **[Dock {n} molecules as rigid bodies]**

The default button is the safe one. A per-molecule rigid override needs the same acknowledgement once per screen. After it, the **run banner shows a bordered "RIGID BODY (your choice)" stamp** (text and icon) on every page of the screen, in every export and in the Record; `Switch back to flexible` stays one click away until Start; no result row can appear without the stamp (U10).
A mode an engine cannot honour (Boltz-2, DynamicBind) is not adapted silently: the planner returns `not applicable` and the user chooses `Run it anyway (the engine decides)` or `Exclude`. Only the `RigidAcknowledgement` component may set `flexibility.mode = 'rigid'` (U3).

**Rules for the whole set** (collapsed by default; the header shows how many rules are on; every row shows what it does, what it costs, and what changing it would do to **this** set, computed by `POST /api/plan/rules/preview`):

| Setting | Values (default first) | Microcopy and consequence line (final) | Engines that honour it |
|---|---|---|---|
| Amide bonds | frozen, rotate | `Amide bonds are planar in reality. Letting them rotate adds free bonds (8 for a 9-residue peptide) and makes the search harder. Use only to explore ring-closing or rotamer questions.` Warns `AMIDES_FLEXIBLE`. Preview: `Releasing: +{n} free bonds; {m} molecules move over a limit.` | PDBQT engines |
| Large rings | open, keep fixed | `Open: Ligandry cuts one bond per large ring and keeps it closed with two glue atoms (AutoDock-GPU only). Keep fixed: the ring stays in its starting shape.` | open: AutoDock-GPU only; GNINA keeps them rigid |
| Allow cutting aromatic bonds | off | shown only as the remedy for `MACRO_KEPT_RIGID` (no eligible C-C bond): `Lets the ring open at an aromatic bond.` | AutoDock-GPU |
| OH, NH and SH hydrogens (polar-H) | free, frozen | `These move only a hydrogen but each costs search effort and {per_bond} kcal/mol in AutoDock scoring. Freezing them takes a 9-mer from 39 to 34 free bonds.` | PDBQT engines |
| Symmetric groups (CF3, CCl3, CBr3, t-butyl) | free, frozen | `Turning a symmetric group changes nothing, but it counts as a free bond.` | PDBQT engines |
| Esters | free, frozen | `The ester O-C(=O) bond rotates in Ligandry's preparation; some people prefer it fixed.` | PDBQT engines |
| Freeze a pattern (Expert) | SMARTS | live `matches {n} bonds in {m} molecules`; **`matches nothing` shows `FREEZE_NOOP` before it is applied** (silent in Meeko today [N]) | PDBQT engines |
| Open ordinary rings (Expert) | off | `Experimental. The chemistry of opened small rings is not validated.` | AutoDock-GPU |

Never offered: the Meeko options that leave rings open without closure atoms (`untyped_macrocycles`), do nothing (`double_bond_penalty`), `max_breaks`, `merge_these_atom_types`. If a future Meeko makes one meaningful it re-enters through this table with an explanation.

**Precedence**, lowest to highest: **screen default < rule for the set < this molecule < this bond.** The drawer shows an `effective because` chip row per molecule: `Screen: flexible` > `Rule: polar-H` > `You froze N11-C12`.
**Per-bond freezing** has two clearly different actions: `Freeze this bond` (by atom pair; needs the verified hook on Meeko's private bond typer `_bond_typer`, tested on 0.8.0 only, so Meeko is pinned with golden tests; capability `bond_freeze`; **if the hook is missing the control is hidden** and only SMARTS rules remain. Review 2026-10-14: the worker as written, `ligandry/prep/meeko_worker.py`, wraps `_bond_typer` and `calc_flex` to build **every** audit, not only per-bond freezes, and raises `the audit cannot be built` when the hook is absent; so a Meeko without the hook does not merely hide one control, it fails every preparation visibly (FX-12). That is the intended failure mode, since a count without an audit is worse than no count, but it means `flex_audit`, not only `bond_freeze`, is bound to the pinned Meeko; see R4)
and `Freeze every bond like this one` (a SMARTS built from the bond's environment, with `This will freeze 214 bonds in 190 molecules` shown first). Where Meeko can only do all-or-nothing the popover says so (`Meeko can only release all amides in this molecule together`).
A freeze request must be stored with the exact input string or file hash it refers to (atom indices refer to the prepared molecule: heavy atoms in input order, hydrogens appended [N]).

### 5.5 Screen `NEW.FLEX`

Header: `/screens/new/flexibility`, `features/flexibility`, M4, flags `flex_audit`, `fixed_shape_mode`, `bond_freeze`, `streaming_audit`.
Purpose: answer directive 2 before Start. Entry: Continue from Engines, or any ledger row anywhere. Exit: Continue to Review when no Decision is open.

```
 Step 5   How may the molecules move?
 +-------------------------------------------------------------------------------------------------------+
 | 1,204 molecules: all free to bend (median 7 free bonds, longest 31). 0 rigid bodies. 3 need your decision.  |
 | Protein: held rigid.  Starting shape: your 3D file, or ETKDGv3 seed 42 + MMFF94; rings and amides keep it.   |
 +-------------------------------------------------------------------------------------------------------+
  MODE   (.) Let every free bond move  (Recommended)   ( ) Keep some bonds fixed   ( ) Rigid body (your choice) [!]
  RULES FOR THE WHOLE SET (3 changed)  v
  FREE BONDS PER MOLECULE                                         ENGINES (one status cell each)
   count |      ###                    | limit {57} AutoDock-GPU    AutoDock-GPU   1,198 ok     3 need you
         |   #######     ..          :|  ...  {15} caution          GNINA          1,196 ok     2 large rings fixed here
         |_#############.....____________|_____                      Boltz-2        the engine decides
         0   5   10  15 ... 57                                      Which file each engine reads: AutoDock-GPU PDBQT . GNINA SDF (estimated)  [Use the prepared PDBQT for GNINA]
  NEEDS YOU (3)  [decision cards, at most three expanded]
  LEDGER (1,204)  search ____  filter [All] [Needs you] [Rigid body] [Frozen by you] [Flags]               [Export audit]
  Molecule      Source   Atoms  Free  RDKit  Frozen (top reasons)         Flags              AutoDock-GPU    GNINA
  benznidazole  SMILES   19/20  5     5      16 (13 order, 1 amide, 2 terminal)  -           ok              ok (estimated)
  KLVFFAEDVRGSP sequence 130    62    54     ...                          OVER_LIMIT         needs you       ok (estimated)
  muscone       SDF      17/19  14    0      ... (macro opened)           TORSDOF_MISMATCH   ok              ring fixed in GNINA
  NOT SAMPLED (fixed, always shown): one starting shape per molecule; ring puckers, cis or trans amides, E or Z, stereocentres, tautomers, protonation; the protein does not move. [read the full text]
```

Values `{57}` and `{15}` in the wireframe are drawn from `engine.limits` and `quality_bands` (never typed); the `0.2983` figure comes from the audit.

| Control | Default | Validation and rules | Microcopy |
|---|---|---|---|
| Headline | server text (`FlexHeadline`) | the first thing read; the same text as on Review | zero rigid bodies and zero open decisions are said in words, not as a green tick |
| Mode cards | flexible | rigid needs the acknowledgement (5.4) | 5.4 |
| Rules panel | collapsed | 5.4 table; each change re-audits and shows the plan diff | `Rules: 3 changed` |
| Distribution chart (token-styled SVG, table twin) | free bonds per molecule | a vertical rule at each **selected** engine's limit and at the caution value, from the description; brushing filters the ledger: the range is sent to the server as a filter (`free:3..4`, `GET /api/plan/{id}/ligands?filter=`) and the ledger lists the molecules of the whole set in that range, not only the rows loaded; when the server does not report the range as applied the page says `The server did not apply the range you chose, so this list is not narrowed to it. Clear the filters to continue.` | `Limits come from this computer's installed engines (checked {date}).` |
| Engine status cells | per molecule per engine: `ok`, `ok (caution)`, `needs you`, `ring fixed in {engine}`, `the engine decides`, `skipped (your choice)`, `blocked` | the planner's `honoured`, `honoured with change`, `not applicable` in words | |
| File switch (GNINA) | audited PDBQT automatically when settings differ from defaults; else SDF | see 5.8 | `GNINA reads the SDF and decides its own rotatable bonds, so its count here is an estimate. [Use the prepared PDBQT for GNINA] makes its free bonds equal this audit.` |
| Needs you | pinned above the ledger | Start (step 6) stays disabled until empty | 5.7 |
| Ledger | virtualised (100,000 rows), server-paged, sortable, filterable, searchable | a status cell per selected engine; clicking a row or cell opens the drawer | |
| Audit mode | **full** for small sets (up to about 2,000 molecules or an estimated preparation under 2 min); **sampled** otherwise | sampled: stratified by length and class with the seed shown; the rest are audited as they are prepared (event `plan.audit.ligand`) | `We checked a stratified sample of 500 of 16,212 molecules (seed 7). The rest are checked as they are prepared.` and the over-limit policy radio of 4.6, which this step shows too under `Only a sample was checked`: two answers, each with its consequence (`They are not docked by that engine and they are listed in the problems.`, `Their rows show the engine's own refusal.`), `Start stays blocked until you choose.` until one is chosen and `Your choice is saved with the screen.` after |
| Preparation time per row | shown | a long peptide shows its own time and the line `long peptides take minutes: this is normal` (a 25-mer about 56 s [N]) | |
| Export audit | | the audit JSON of the set | |

The panel **Not sampled** is fixed, never dismissable and never collapsed to nothing:

> `What these engines do not explore. One starting shape per molecule. Ring shapes (chair or boat, sugar and proline puckers), cis or trans amides, E or Z double bonds, stereocentres, tautomers and protonation stay exactly as built. The protein does not move (unless stated above). Docking is random: the same molecule can move about 1 kcal/mol between seeds at 20 runs, and up to 2.3 was measured for a 26-bond peptide.`

States: *no molecules yet* (locked step with the reason); *auditing* (`Auditing molecule 412 of 1,204` plus the ledger filling); *done*; *needs you*; *worker failed for a molecule* (that molecule shows `Could not be prepared` with the worker's reason and its Decision `Re-prepare` / `Leave out`; **never** a rigid fallback, FX-12); *audit worker unavailable* (`fixed_shape_mode` and `flex_audit` false: the step shows the written count the plan already returns and no rigid path).
Keyboard: the ledger follows the ARIA grid pattern (arrows, `Home`, `End`, `PageUp/PageDown`, `Space` select, `Enter` opens the drawer); mode cards are a radio group; `Alt+Left` and `Alt+Right` change step.

Acceptance:
- **AC-NEW.FLEX-01** The default mode is flexible and the third card is disabled with a reason while `fixed_shape_mode` is false. [E2E]
- **AC-NEW.FLEX-02** The headline sentence appears on this page and on Review with identical text. [E2E] (HT10)
- **AC-NEW.FLEX-03** A supplied PDBQT made with a rigid converter option yields `RIGID_BODY`, one Decision, a disabled Start with `1 decision to make first`, and a server 409. [E2E] (HT03)
- **AC-NEW.FLEX-04** The distribution rules sit at the engines' limits from the description, and no literal limit exists in the bundle. [U, lint] (HT02)
- **AC-NEW.FLEX-05** A molecule whose preparation fails is shown as failed with the worker's reason; no rigid file exists for it. [E2E] (FX-12)
- **AC-NEW.FLEX-06** After "I understand" on a heads-up card, the flag remains in the ledger, the row badge and the export. [E2E] (HT07)

### 5.6 The per-molecule audit (the drawer)

Opened from a ledger row, a result row, a 3D pose or a link in the Sentence; in a draft it is a sheet (`?ligand=`), on a finished screen it is the route `/screens/:id/results/:ligand?panel=flex` (the `MOLECULE` screen's Flexibility tab shows the same content in place).
Owner: `features/flexibility` (content), `shared/chem` (drawing and bond list).

```
 benznidazole                                  [ 5 free bonds ]  SMILES  Meeko 0.8.0 / RDKit 2026.09.1
 RDKit counts 5 - Ligandry wrote 5 - the engine confirmed 5 (after the run)
 AutoDock adds +1.49 kcal/mol for these 5 free bonds (5 x 0.2983)           limit {57}: ok . caution {15}: ok
 +-----------------------------------+  BONDS (21)         [Free 5] [Frozen 15] [Cut 0]
 |  (2D drawing; thick line + bent    |  C12-C13  free     skeleton
 |   arrow = free, thin line + lock   |  N1-C3    free     skeleton
 |   = frozen, dashed + break = cut;  |  C9-N11   frozen   Amide: planar partial double bond.   [Let amides rotate...]
 |   hover or focus a row to read why)|  N11-H23  frozen   Rotating this moves no atom.   (collapsed: 11 bonds that rotate nothing)
 +-----------------------------------+  ...
 Tabs:  Bonds | Counts | Starting shape | Engines | File
```

| Tab | Content (final behaviour) |
|---|---|
| **Bonds** | The drawing and its **accessible twin, the bond list, always rendered** for everyone (not on request). Each bond: state, reason in words, remedy. `terminal` bonds are collapsed (`11 bonds that rotate nothing`). Actions **Keep fixed** / **Let it move** appear only where the reason is overridable; otherwise the reason says "never". Live counters against each selected engine's limit (`55 / 57`). A **what-if** row shows the effect of each available change before applying (`Let amides rotate: 39 to 47 free bonds, search harder, +2.4 kcal/mol term`). A live **freeze preview** is computed from the cached starting shape: outlined bonds are those that would be frozen. |
| **Counts** | `RDKit says 5, Meeko wrote 5, because ...` a table splitting the written count by class (skeleton, polar-H, symmetric top, ester and other extras, released amide, ring torsions) and the macrocycle line `Meeko's own TORSDOF line says 0; the engine uses the 14 BRANCH lines, so 14 is what is docked and charged for.` For peptides a budget bar splits free bonds into backbone phi and psi, side chain, polar-H and ring, because that is what the freeze assistant works on [N: the 9-mer is 5 polar-H, 18 backbone, 16 side chain]. |
| **Starting shape** | Provenance in one sentence (`Your 3D file, used as is` or `ETKDGv3 seed 42, then MMFF94`), the facts that follow (`This ring keeps its chair or boat form from the starting shape; this amide is trans; this double bond is E`) and `Other shapes are not sampled.` |
| **Engines** | One row per selected engine: `ok`, `honoured with change`, `not applicable`, in the engine's own words (`GNINA keeps this 14-atom ring fixed and cannot read the glue atoms`); the file it will read (`AutoDock-GPU reads the prepared PDBQT. GNINA reads the SDF and decides its own rotatable bonds, so its count here is an estimate. [Use the prepared PDBQT for GNINA]`); limits against **this** molecule (`5 of {57} free bonds, 20 of {256} atoms, 6 of {32} atom types`, values from the description). |
| **File** | The head of the torsion tree (`ROOT`, `BRANCH` lines highlighted, `TORSDOF`), the audit JSON (`<name>.flex.json`), its hash, Meeko and RDKit versions. "Show me the actual file." |

**Bond drawing contract** [D]. The molecule is drawn by Ligandry from server-supplied 2D coordinates, not by RDKit.js (a multi-megabyte WASM bundle) and not as an image, because per-bond state styling, accessible names and the audit's atom indices (which refer to the prepared molecule) need real elements and the
chemistry toolkit lives in a separate environment from the API [N]. Input: `{atoms:[{i, el, x, y, charge, h}], bonds:[{a, b, order, aromatic, state, reason, sub?, overridable?, trivial?}], viewBox}`, a few kilobytes per molecule, from a long-lived RDKit worker (a subprocess per request is too slow; backend item).
One React component `MoleculeDrawing` with modes `thumbnail` (skeleton only, memoised), `audit` (bond roles, hit targets of at least 14 px, popovers) and `static` (reports).
**State encoding is never colour alone**, and uses no hue: **free** = thick line plus a small bent-arrow glyph at the midpoint, in `--bond-free: var(--ink-1)`; **frozen** = thin line plus a lock bar, `--bond-frozen: var(--ink-3)`; **cut** = dashed line plus a break glyph; **fixed by you** = frozen style plus a person dot; **rigid by chemistry** = plain drawing.
Polar hydrogens are drawn as small `H` labels so an OH rotor can be seen and chosen. The SVG is `role="img"` with a text summary (`benznidazole: 5 free bonds, 15 frozen`); **the list is the keyboard and screen-reader interface**: focusing a row highlights the bond; the drawing's bonds are not tab stops. A legend is always present. In forced-colours the encoding falls back to line style and glyphs.

### 5.7 Flags and Decisions (final copy)

Severities: **block** (needs a Decision), **warn** (shown wherever the molecule appears), **info**, **invalid** (a result is marked untrustworthy), **fail** (preparation failed). A flag never disappears after a refresh (server state) and cannot be dismissed for good (FX-10).

| Flag | Severity | Text (final) |
|---|---|---|
| `RIGID_BODY` | block | `This molecule has {n} bonds that could twist, but its prepared file lets none of them move. It would be docked as one rigid piece. This usually means the file was made with a converter set to rigid.` |
| `SUPPLIED_FILE_UNAUDITED` | warn | `This file was prepared elsewhere, so Ligandry can only read what is in it: {n} free bonds.` With a `REMARK SMILES`: `Your structure suggests {m} can twist.` Without: `A rigid molecule and a naturally rigid one look the same here.` |
| `OVER_LIMIT({engine})` | block | `{n} free bonds is more than {engine} accepts on this computer ({limit}, checked {date}).` |
| `ENGINE_CANNOT_HONOUR({engine})` | block until chosen | `{engine} cannot open large rings: this ring will be fixed in {engine}.` / for Boltz-2 and DynamicBind: `{engine} decides how the molecule moves; a rigid body or frozen bonds cannot be requested.` |
| `MACRO_KEPT_RIGID` | warn | `This {n}-atom ring has no carbon-carbon single bond to cut, so it stays fixed. [Allow cutting an aromatic bond]` / `A ring of {n} atoms is over the limit of {max}.` |
| `TORSDOF_MISMATCH` | info | `Ligandry counts {n} free bonds, the number the engine will read. Meeko's older figure, {m}, ignores ring bonds.` |
| `AMIDES_FLEXIBLE` | warn | `Amide rotation is on for this molecule. Real amides are planar.` |
| `FREEZE_NOOP` | warn | `Your freeze rule matched no bond in this molecule.` / `These bonds were already frozen.` |
| `HIGH_TORSIONS` | warn (strong at the upper band) | `More than {15} free bonds: scores can move more than 1 kcal/mol between seeds.` Upper band (`ADG-TORS-UNRELIABLE`): `Expect 20 to 100 s per molecule; the search gets under 7% of the evaluations it asks for.` Numbers from `quality_bands`. |
| `PENALTY` | info | `AutoDock adds +{4.18} kcal/mol for these {14} free bonds.` (coefficient read from the audit; raised as a flag when it exceeds a stated amount) |
| `UNEXPLAINED_FREEZE` | fail | `A rotatable bond was left fixed and no rule explains it. This molecule was not prepared, rather than prepared with a hidden constraint.` |
| `PREP_FAILED` | fail | `This molecule could not be prepared: {reason}.` The worker's own words follow; the molecule has no file for the engines that need one and raises the `prep_failed` Decision (`Re-prepare` / `Leave out`), never a rigid fallback (FX-12). |
| `ENGINE_DISAGREES` | invalid | `The engine used {12} free bonds; Ligandry wrote {14}. This score is not valid.` The score is shown struck through with the reason and excluded from ranking. |
| `FROZEN_MOVED` | invalid | `A bond declared frozen changed by {38} degrees across poses. This score is not valid.` Same treatment. |

**Decision cards** (never auto-applied; no risky option preselected; the recommended option carries `Use this`):

| Decision | When | Question and options (final) |
|---|---|---|
| `rigid_body_found` | `RIGID_BODY` | `This molecule would be docked as one rigid piece. What should happen?` **Re-prepare it from the structure** (recommended; needs a structure or SMILES) / **Dock it as a rigid body (your choice)** (opens the acknowledgement) / **Leave it out** |
| `supplied_pdbqt` | `SUPPLIED_FILE_UNAUDITED` | `This file was prepared elsewhere.` **Dock as is (marked "prepared elsewhere")** / **Re-prepare from the structure** / **Leave it out** |
| `over_limit` | `OVER_LIMIT` | `{n} molecules have more free bonds than {engine} can take.` **Skip them only for {engine}** (the other engines still dock them) / **Skip them everywhere** / **Freeze bonds so they fit** (assistant) / **Let them fail visibly** (rows read `62 free bonds > 57`) ; link `Change engines`. No option preselected. |
| `engine_cannot_honour` | `ENGINE_CANNOT_HONOUR` | `{engine} cannot bend large rings. {n} molecules have one.` **Run {engine} with these rings fixed (marked in results)** / **Skip these for {engine}** |
| `hetero_group`, `nonstandard_residue`, `msa_server`, `box_conflict`, `metal_model` | target, engines, pocket | 4.1, 4.4, 4.2 |
| `salts` | Molecules step | 4.3: answered on the entries of the set, not on the draft |
| `over_limit_remainder` | Review, after a sampled audit | 4.6: `skip them and list them` / `fail them visibly` |
| `prep_failed` | `PREP_FAILED` | `{name} could not be prepared ({code}): {reason}. What should happen?` **Re-prepare** (the worker tries again with the same settings; a second failure is shown the same way) / **Leave it out** |

**Freeze-to-fit assistant** (a right-hand sheet; opened from the over-limit card, the drawer or the ledger; capability `bond_freeze` for per-bond, rules always):

```
 Freeze bonds so KLVFFAEDVRGSPWY fits AutoDock-GPU
 62 free bonds  ->  55 / 57       [########--]  fits
 Suggestions (least impact first; backbone bonds are never suggested):
  1  OH and NH hydrogens (polar-H)           -7   [Preview] [Apply]   -> 55 fits
  2  Symmetric groups                          0
  3  Esters                                    0
  4  Side-chain bonds that move up to 3 atoms  -4   [Preview] [Apply]
 Or click bonds in the drawing / tick rows in the list.
 Scope: (.) this molecule only   ( ) every molecule matching this rule (412 bonds in 188 molecules)
 [Apply to this molecule]  [Cancel]
```

Rules: the assistant **proposes, never applies**; proposals are a diff with a live counter (`62 -> 55 / 57`) and need one click; the order is polar-H rotors, symmetric tops, esters, bonds that move at most 3 heavy atoms, side-chain bonds by increasing moved-atom count; **never backbone**.
If a class is not enough it says so and offers the next class instead of reaching further (`Polar-H bonds alone are not enough. 3 more are needed.`). Measured basis [N]: the 15-mer (62) fits with the polar-H rule alone (55); the 16-mer (67) becomes 60 and is still 3 over. Freezing a backbone bond by hand shows `This changes the molecule's overall shape.` first. Applied bonds become `user` in the audit and the molecule's badge reads `{n} frozen by you`.

### 5.8 What each engine does with each request

The planner returns one of `honoured`, `honoured with change`, `not applicable` for every (molecule, engine) pair; the Engines tab and the ledger cells render it; the user's choice is stored per pair (FX-8).

| Request | AutoDock-GPU | GNINA | Vina-GPU (Not verified) | Boltz-2 | DynamicBind |
|---|---|---|---|---|---|
| Free bonds from the prepared file | honoured exactly (DLG header equals `BRANCH`) | honoured when given the PDBQT; given the SDF, GNINA chooses its own (amides and rings rigid) and prints no count | honoured via PDBQT [I] | not applicable: the model generates the molecule | not applicable |
| Opened large ring | honoured (closure held, verified) | **changed**: the PDBQT is rejected (`CG0 is not a valid AutoDock type`) and the SDF keeps rings rigid | unknown, probably not [I] | internal | internal |
| Bonds you froze | honoured | honoured via the PDBQT (0.1 degree movement measured [N]) | via PDBQT [I] | not applicable | not applicable |
| Rigid body | honoured | honoured via the PDBQT | via PDBQT [I] | not applicable | not applicable |
| Protein | rigid | rigid unless flexible side chains are set | rigid | predicted together with the molecule | moves (unless `rigid_protein`) |

**GNINA file rule** [D, from `flexibility.md` 6.4]: GNINA is handed the **prepared PDBQT** whenever the effective settings differ from plain defaults (rigid body, frozen bonds, released amides), because only then do its moved bonds equal the audited ones. On plain defaults it reads the SDF and the count is labelled **estimated** (`GNINA does not report this`);
the user can switch it to the PDBQT. Making the PDBQT the unconditional GNINA input needs a docking-quality comparison nobody has run (search quality and speed were not compared [N]); until it is run the interface says which file GNINA read, always. Each engine's `reads_file` (`pdbqt`, `sdf`, `smiles`) is part of the Plan and the Record.
Review 2026-12 (read, not run): the rule is applied. The GNINA adapter's `ligand_formats` is `("sdf", "mol2", "pdbqt", "pdb")`, and `prep.stage.engine_file_formats` puts the PDBQT first when the effective settings differ from plain defaults, a molecule has settings of its own or the engine's own choice `reads_file` is `pdbqt` (`Use the prepared PDBQT for GNINA`); the planner calls the same function, so the Plan (each engine's `reads_file`, `flex.gnina_input`) and the Engines tab say which file GNINA reads, and `GNINA reads the SDF and decides its own rotatable bonds, so the count here is an estimate.` appears only where it reads the SDF. The `gnina_input` option (`auto | pdbqt | sdf`, contract 2.6) is stored with the Plan's options and does not itself change the file.

### 5.9 Supplied PDBQT and other front doors

- **Intake audit.** A PDBQT the user brings is never silently regenerated and never silently used. Intake reads back `BRANCH`, `TORSDOF`, atom count and types and the Meeko `REMARK SMILES` when present (Open Babel files carry none) and flags it (I7). With a SMILES: `0 free bonds; the structure has 7 candidate rotatable bonds`. Without: `0 free bonds` and `A rigid molecule and a naturally rigid one look the same here`, plus the offer to re-prepare from a structure.
- **Grouped banner** for many files: `12 molecules came as PDBQT files from you. 3 of them have 0 free bonds. Their structures have 4 to 9 rotatable bonds (from the SMILES in the file for 2 of them). They would be docked as rigid pieces. [Re-prepare from structure (recommended)] [Dock them as supplied] [Leave them out]`. `Dock as supplied` is allowed, recorded and stamped `Prepared elsewhere` on every row (and `Rigid body` when written is 0 with candidate bonds).
- **Resume and re-adoption.** Resuming a screen never re-adopts a prepared file whose `options_hash` (options + Meeko and RDKit versions + seed + source hash) differs (I8); with changed flexibility settings the server re-prepares or refuses, and the interface shows `Options changed since this screen started: amides now rotate. Re-prepare {n} molecules? [Re-prepare] [Cancel]`. Review 2026-12 (read, not run): `prep.ligands.adopt_prepared` implements the hash check, `prep.stage` calls it, and the older adoption by file name alone (`_adopt_existing`) is gone.
- **CLI, exported scripts and the legacy request body** run the same audit (FX-7); the exported script re-checks limits (I15).
- **What the legacy door does today** (review 2026-10-14, read, not run). `POST /api/runs` with the legacy body builds a `Campaign` without a Plan. The preparation layer audits every supplied PDBQT (`RIGID_BODY`, `SUPPLIED_FILE_UNAUDITED`) and the runner attaches the flags to every result and marks `ENGINE_DISAGREES` rows invalid, so nothing is silent; but the runner has no gate: a `RIGID_BODY` file is **docked and flagged**, not **blocked until a Decision is answered**, and no molecule is refused for lacking an audit record. Until `runner._run_engine` refuses a ligand without an audit (`AUDIT_MISSING`, contract 8.1) and `POST /api/runs` answers 409 `DECISIONS_OPEN` for a legacy body with a block-level flag, HT03 and HT08 can only pass through the Plan door, and the legacy door must say so in its response (`legacy: true`, `decisions_open: [...]`) rather than start. The planner that answers this is landing in `ligandry/plan/`; the gate in the runner is B5's.

### 5.10 During the run, in results, exports and receipts

| Surface | What carries flexibility |
|---|---|
| **Run page** | one `prep.ligand` event per molecule with its audit summary (`Preparing 412 of 1,204 · 3 flagged`); per (molecule, engine) `docking with 14 free bonds` and, when the engine reports it, `engine confirmed 14`; for GNINA `estimated 14; GNINA does not report this`; the engine's own rejection quoted (`Error: Ligand includes too many rotatable bonds (more than 57).`) |
| **Run banner** | on every page of the screen: rigid-body stamp, fixed rings, skips, policy names (2.8) |
| **Results rows** (`FlexBadge`) | `14 free bonds`, `Rigid body (your choice)`, `No bond can rotate`, `3 frozen by you`, `Large ring fixed in GNINA`, `The engine decides`, `Prepared elsewhere` |
| **Hard states** | `ENGINE_DISAGREES` and `FROZEN_MOVED` strike the score through with the reason and exclude it from ranking |
| **Columns** (on by default in Guided) | free bonds (engine-confirmed where available), RDKit count, frozen by you, torsional term (kcal/mol), score **with and without** that term (the DLG breakdown has both; the interface recommends neither) |
| **Pose viewer** | `Free and frozen bonds` (built 2026-11-21): the audit's roles drawn on the pose, each as a shape of its own (free = a thick sleeve with a collar, frozen = a thin cross-bar, fixed by you = the cross-bar with a dot, cut = a dashed sleeve) in the ledger's neutral inks, with a key whose words describe each shape, and the sentence `The audit's plan for the molecule, drawn on the pose. It is not measured on this pose.` The server places each bond on the pose's own atoms (API_CONTRACT 9.2 `bond_roles`; no index of the audit is read as an index of the pose); it is off until asked for, and disabled with the server's reason in words for a GNINA pose that chose its own bonds, for Boltz-2 and DynamicBind, and for a molecule that came as a PDBQT. The **measured** verification chip (I11, built 2026-11-21) sits under the viewer, apart from the overlay on purpose (the overlay draws the plan, the chip says what the engine did with it): shape and words together, `Frozen bonds stayed frozen (largest change 0.1 degrees)` with the free bonds' turn and how it was measured beneath; a frozen bond that moved reads `A frozen bond changed by 38.0 degrees on this pose` as an **invalid** result with `Do not rely on its score.`; and a pose that was not measured reads `Frozen bonds were not measured for this pose` with the server's reason in words (no audit, GNINA chose its own bonds, the prepared file is gone or is not the one the audit describes, the two files' atoms could not be tied), never `stayed frozen`. The server measures (API_CONTRACT 9.2 `frozen_check`): the dihedral around each bond the audit declared free or frozen, on the molecule the engine was handed and on the pose; the two files' atoms are tied by the engine's own record, not guessed. Demonstrated on real output: five AutoDock-GPU poses, nine GNINA poses (handed the PDBQT) and nine AutoDock Vina 1.2.7 poses and nine Vina-GPU 2.1 poses hold every frozen bond to 0.11 degrees or less while every free bond turns by up to 179 degrees. |
| **Consensus and Compare** | grouped by **flexibility fingerprint** (options hash + the engine's model): `These scores come from different flexibility settings and are not comparable. Showing 2 groups.` A plot "score against free bonds" with the per-bond reference slope makes torsion bias visible before anyone ranks |
| **Exports** | CSV columns `flex_mode, flex_free_bonds, flex_rdkit, flex_frozen_by_user, flex_flags, flex_options_hash, flex_engine_confirmed, flex_basis, torsional_term_kcal`; SDF properties; PDBQT `REMARK`; `<name>.flex.json`; the script reproduces the options (I15) |
| **Receipts** (6.8) | the first P0 receipt: planned `BRANCH` count against the engine's own `Number of rotatable bonds` in the DLG (minus flexible residues, I2); verdict `confirmed`, `differs`, `not verifiable` (GNINA), `not applicable` |
| **Record** | Meeko and RDKit versions, effective options, seed, audit hash, engine command, engine-confirmed count, every acknowledgement and Decision with its time |

### 5.11 The protein, and what no engine samples

- **AutoDock-GPU, Vina-GPU, GNINA:** `The protein is held rigid` in the Sentence, the engine card, the run header, the results header and exports. Flexible side chains are a **disabled control with a visible reason** until the backend can do them correctly: maps must be built from the rigid part only (a user-supplied flexible-residue file would be counted twice in the maps today [N: code]), and GNINA's moved side chains are discarded unless `--out_flex` is passed.
  Reason text: `Not available yet: flexible side chains do not work end to end in this version.` The server enforces the same: while `receptor_flex` is false, `POST /api/plan` and the legacy `POST /api/runs` refuse `flexres` (AutoDock-GPU), `flexdist` and `flexdist_ligand` (GNINA) with 422 `RECEPTOR_FLEX_UNAVAILABLE`, because a flexible-residue file passed through the API today would be counted twice in the maps [N: code]. Review 2026-10-14: the three parameters are still in the engine schemas (annotated `visible_if: {capability: receptor_flex}`) and the API does not refuse them yet.
- **When it becomes available** (capability `receptor_flex`): a residue picker (3D click, list within X Å of the pocket); `3 residues add 9 free bonds to every molecule (budget {57}, so molecules with more than {48} would no longer fit)` (the flexible residues share the engine's torsion budget [N]); a time line (`3 flexible residues: 14.2 s per molecule against 9.8 s rigid; 9 residues: 64.4 s` [N, GNINA]); the chosen residues in the Sentence; the moved side chains saved and viewable.
- **DynamicBind:** `The protein is allowed to move` (default) or `held rigid` with `rigid_protein`. **Boltz-2:** `the protein is predicted together with the molecule; there is no rigid or flexible switch.`
- The panel **Not sampled** (5.5) is shown on `NEW.FLEX`, in the Record and in every report.

### 5.12 Invariants and interface rules (each has a test)

Ligand-model invariants (from `flexibility.md` 6.9; enforcement is server-side, the interface test proves what the person sees):

| # | Invariant | Enforced by | Interface or API test |
|---|---|---|---|
| I1 | **Complete accounting.** Every bond is exactly one of free, frozen+reason, cut, merged hydrogen; the four counts sum to the bond count | worker; failure = preparation error | drawer shows free + frozen + cut = bond count for golden molecules |
| I2 | **Declared = written = engine-run.** audit count = `BRANCH` lines parsed from the staged file = engine-reported count | worker parse-back, runner before launch, adapter after | run page `engine confirmed N` equals the badge |
| I3 | **Explained reduction.** Every RDKit-strict rotor not written has a reason; `UNEXPLAINED_FREEZE` fails the molecule | worker | the "why the counts differ" line sums correctly |
| I4 | **Rigid only on request.** The run config carries an explicit `flexibility` object; the rigid path needs the acknowledgement record; nothing substitutes rigid for a failure | schema validation, lint, test | acknowledgement required; no other path changes the badge |
| I5 | **No silent zero.** written = 0 with candidate bonds > 0 and mode not rigid raises `RIGID_BODY` (block) | planner, worker | a PDBQT from a rigid converter yields `RIGID_BODY` and a Decision |
| I6 | **Limits before launch and again after** | planner, runner, adapters | a 58-bond fixture shows the engine's own message |
| I7 | **Supplied files are audited** | prep, library import | the PDBQT intake banner appears |
| I8 | **No stale reuse.** reuse only when `options_hash` matches | `_adopt_existing`, store | changing a rule re-prepares; the plan diff says so |
| I9 | **Count from `BRANCH`, never `TORSDOF`**; both shown for macrocycles | worker, UI | muscone shows 14, not 0, with `TORSDOF_MISMATCH` |
| I10 | **Engines never adapt quietly** | planner | GNINA with a macrocycle yields a Decision card |
| I11 | **Frozen is measured.** Each declared-frozen bond keeps its dihedral within 1 degree on every pose, else `FROZEN_MOVED` | post-processing | the chip appears; a forced mismatch (an amide turned by hand on a real pose) is caught with the bond and the angle (built 2026-11-21 for AutoDock-GPU, GNINA and Vina poses; measured when a pose or a molecule's audit is asked for, so `FROZEN_MOVED` is not yet raised in the results table) |
| I12 | **Flexibility travels with the score** in store, API, CSV, SDF, reports, consensus | schema | badge in table, CSV column, SDF property |
| I13 | **Flags cannot be dismissed for good** | UI and store | after "I understand" the badge and export keep the flag |
| I14 | **One code path.** The audit is built from the same setup that writes the file, then verified by reading the file back | worker | n/a |
| I15 | **Reproducible export** | exporter | the exported script's `BRANCH` counts equal the screen's |

Interface rules (`U1` to `U14`):

| # | Rule | Test |
|---|---|---|
| U1 | No interface code computes a free-bond count, a limit or a flag. | lint `no-magic-limits`, HT02 |
| U2 | No default, fallback, retry or error handler changes a count. | HT18 |
| U3 | Only `RigidAcknowledgement` can set `flexibility.mode = 'rigid'`. | static check, HT02 |
| U4 | The strings `-xr` and `--rigid` appear nowhere in interface or preparation code. | static scan, HT02 |
| U5 | A flag on a molecule is never dismissed for good. | HT07 |
| U6 | Flexibility controls are never inside Advanced (only Expert rule rows are). | C |
| U7 | There is one door: every path that starts docking runs the audit gate; the legacy request body, CLI, scripts and resume pass it. | HT08, HT17 |
| U8 | The Start label and the server's 409 agree on open Decisions. | HT08 |
| U9 | Flexibility fields appear in every table, export, report and the Record. | HT21 |
| U10 | The rigid-body stamp appears on every route that shows that screen's results, and in every export. | HT06 |
| U11 | A count estimated for an engine that does not report it (GNINA on SDF) is labelled `estimated`, never shown as confirmed. | C |
| U12 | A printed limit carries its source and date; a literal limit fails lint. | HT02 |
| U13 | Flexibility settings are read-only once the screen exists. | E2E |
| U14 | Receptor flexibility is never implied; a control exists only when it works end to end. | C |

**Golden fixtures** (keyed to Meeko 0.8.0 and RDKit 2026.09.1; an upgrade that moves a count fails loudly and is reviewed) [N, Table A]: benznidazole 5 written (RDKit 5, `TORSDOF` 5, +1.49 kcal/mol); muscone 14 written with `TORSDOF` 0 (+4.18, GNINA ring fixed); erythromycin A 25 written with `TORSDOF` 12;
9-mer KLVFFAEDV 39 (34 strict + 5 polar-H, +11.63); adamantane 0 (no bond can rotate, no flag); tetrasalicylide 0 with `MACRO_KEPT_RIGID` (no C-C bond to cut); a 40-ring 0 with `too_large`; the 15-mer 62 (over; 55 after the polar-H rule), the 16-mer 67 (60 after; still over), the 14-mer 57 (at the limit).
Required tests: (a) panel counts as above; (b) fault injection: make Meeko raise, assert no PDBQT, no `-xr`, no rigid fallback; (c) static check for `-xr` and `--rigid`; (d) the rigid-converter PDBQT scenario gives `RIGID_BODY` and a Decision; (e) over-limit with the real binary (58 `BRANCH`, 257 atoms) shows the engine's message, not "no DLG"; (f) macrocycle: `TORSDOF` 0 with `BRANCH` 14 reports 14 and +4.18;
(g) `FREEZE_NOOP`; (h) resume with changed options re-prepares; (i) I11 on a real GNINA run.

### 5.13 What is not known (stated in the product and kept open)

1. **The AutoDock-GPU torsion limit.** The brief says 32; this build accepts 57; 32 is the atom-type limit and probably an older release's torsion limit [I]. Print only probed, dated limits. The owner confirms (OD8).
2. **GNINA with PDBQT input:** scoring agrees on identical coordinates (4 poses, one molecule [N]); search quality, speed and larger molecules were not compared with the SDF route.
3. **Boltz-2 and DynamicBind** were never run on this host, and **Vina-GPU ran once** (2026-11-21, below): limits, macrocycle support and flexibility behaviour are inferred; every claim carries `Not verified`. AutoDock Vina 1.2.7 on the CPU and Vina-GPU 2.1 each wrote output that keeps the Meeko `REMARK` lines and the atom order of the file they are given, so the measured frozen-bond check of 5.10 and the bond roles work on their poses. **The one Vina-GPU run:** on this WSL2 host's RTX 5070 Laptop GPU through PoCL's CUDA backend (NVIDIA's WSL2 driver has no OpenCL, so a host OpenCL runtime does not exist; the component installs PoCL and NVIDIA's libdevice into its own environment and applies two small source patches), one small molecule, nine modes in 2.9 s after a first run of 13 s that compiles the kernels. It also found five defects in the component and its adapter, fixed (no rpath to Boost, so it could not start; `--output_directory` is for virtual screening only; the working directory and the kernel binaries; a platform filter by vendor name; `__constant` arguments larger than CUDA's 64 KiB). Nothing is verified about its limits, its timing on a real screen, or the variants QuickVina2-GPU and QuickVina-W-GPU.
4. **The audit itself, not only per-bond freezing, relies on a private Meeko attribute** (`_bond_typer`, tested on 0.8.0 only); Meeko is pinned (`meeko==0.8.0` in the `rdkit-meeko` manifest) with golden tests; if the hook breaks, preparation fails visibly for every molecule (FX-12) and `flex_audit` goes false, and the per-bond control hides first.
5. **Pose-level frozen-bond verification (I11)** is built for the engines whose poses carry the audit's torsion tree (AutoDock-GPU, GNINA handed the PDBQT, AutoDock Vina 1.2.7 on the CPU and Vina-GPU 2.1, all on real output): it is measured when a pose's metadata or a molecule's audit is asked for (API_CONTRACT 9.2 `frozen_check`, 7.13 `frozen_verified`), not for every molecule of a screen, so the Record's `frozen_bonds_held` receipt stays `not verifiable` and `FROZEN_MOVED` is not raised in the results table; a pose is only ever measured against the prepared file whose checksum is the audit's.
6. **Audit cost at scale:** a 25-mer takes about 56 s and a 30-mer about 130 s to build; whether a cheaper embedding preserves the torsion tree is unverified (the three embedding seeds gave the same count [N]). Hence the stratified sample and a declared policy for the remainder.
7. **Docking quality as a function of free bonds** was not calibrated; the caution at 15 comes from the engine README and the owner's 1 kcal/mol observation.
8. **Ring puckers, amide cis/trans, E/Z, tautomers, protonation, opening rings below 7 atoms** are not sampled or not validated; the interface says so and offers no control where nothing is known.
9. **Flexible receptor residues** share the engine's torsion budget and are not run end to end.

---

## 6. Running, results, comparison, record, export

### 6.1 `RUN.LIVE` (`/screens/:id`)

Header: `/screens/:id`, `features/run`, M2 (on today's API, then with the plan), no flag. One URL that morphs: **Live** while running, **Summary** when finished. After a reload the page is rebuilt from a **snapshot** (`GET /api/runs/{id}` plus events after the snapshot's sequence number); the event buffer alone is never trusted because a few hundred
AutoDock-GPU molecules evict the early events [N: 20,000-event ring].

```
 Example: TR vs 6 molecules     [Running]  [Example]                                   [Pause] [Stop]
 Docking 6 molecules, all free to bend (median 5 free bonds, longest 14), into the pocket of chains A and B ...   [expand]
 [Run banner: Protein held rigid · Molecules: all free to bend (median 5, longest 14) · Seed 8415 · Plan a3f9c2]
 +-- Stages ----------------------------------------------------------------------------------------------------+
 | Protein ok --> Maps ok (cached) --> Molecules 6/6 ok --> [AD AutoDock-GPU 4/6 running] --> [GN GNINA waiting] --> Rank |
 +----------------------------------------------------------------------------------------------------------------+
  AD AutoDock-GPU   batch 1 of 1 - 4 of 6 molecules - 2.1 molecules/s (last 60 s, measured) - about 1 s left
  GN GNINA          waiting for AutoDock-GPU                                      GPU: 3.1 / 8.1 GB   util 64%  [sparkline]
  NOTICES (1)   ! pep6: search budget capped at 4% of what this molecule needs (28 free bonds)
  LEADING MOLECULES SO FAR   (five for each engine, updating)                                  [Results]
  [Log v]   [Problems 0]
```

**The title row** shows the name, the state, `Example` for the example screen, `Stream: {state}` while it runs and **`Elapsed {duration}`**: the work time the server measured on a monotonic clock (a pause and the days between two sessions are left out, so a continued screen keeps adding to its first time), served as `elapsed_s`; while the screen runs the page adds the seconds since the snapshot arrived, on the browser's clock alone, and a screen that never ran shows no tag. The **Problems** button counts what did not produce a score: failed, skipped and invalid molecules plus the molecule-engine pairs the run never reached (it stopped, or an engine ended before them); it is the same number as `counts.problems` of the run's ledger (6.2).
**Leading molecules so far** shows the best five of each engine as the scores arrive, with an engine filter (`All engines` or one) and the line `Live preview from incoming scores; final ranks settle when all batches finish.` After a reload the stream replays only what comes next, so the panel is seeded from the server's own best rows (`GET /api/runs/{id}/results?sort=<engine>.score:best&limit=5`) and then kept as scores arrive.

**Pipeline graph.** Nodes: protein, maps, molecules, one lane per engine (accent mark + monogram), rank. Node state is a glyph plus a word (`waiting`, `running`, `done`, `skipped`, `failed`, `paused`, `stopping`), never colour alone. Only the running edge animates (a moving dash); under reduced motion the running node shows an elapsed timer in text.
A list rendering of the same stages is always in the DOM and is the compact view.
**The funnel** (`Molecule funnel`) shows where the molecules are as one proportional bar and five counted tiles, `Input`, `Prepared`, `Docked`, `Failed` and `Skipped`: the bar is layers scaled from the left (docked, then failed, then skipped; what is left is still waiting), each segment is also a word and a number in the legend and the tiles so that colour is never the only carrier, and failed molecules are drawn in the failure colour, not as an empty track.

**Honest progress** (needs backend G7):

| Case | Display |
|---|---|
| Per-molecule engines (GNINA, Vina-GPU, Boltz-2) | `37 of 1,198 molecules`, measured rate over the last 60 s, ETA as a range after 20 samples or 30 s; before that `estimating` with the plan's estimate and its chip |
| Batch engines (AutoDock-GPU, DynamicBind, CellGemma) | per-molecule counts parsed from the engine's own log lines (`Job #N took X sec`, `Ligand file: ...` [N]; CellGemma's worker prints one JSON line for each molecule it finishes, loads the model once for the batch, and a stop keeps the molecules it had finished); otherwise `batch 1 of 3, running 4 min 12 s. This engine reports progress when a batch ends.` Never a fake percentage |
| Prepare stage | per-molecule events with flags (`Preparing 412 of 1,204, 3 flagged`); long peptides show their own preparation time (`preparing pep_204: 25 residues, building the shape takes about a minute`) |
| Build-like steps with no percentage | elapsed time and a line counter |
| Any rate or ETA | derived from timestamps in this run; **no constant** (a hard-coded "0.35 s per run on RTX A4000" existed in the previous interface [N]) appears anywhere |

**Controls, in the button's own words** (pause used not to suspend work and stop discarded the in-flight batch [N]; review 2026-10-14, read, not run: `runner.Campaign` now blocks at a gate between molecules or batches when paused, stores `paused` in the run row, and on stop keeps the molecules of the batch whose DLG is complete, `AutoDockGPU.parse_partial`, with `stop_keeps_partial = True` on the adapter; the capability flag `stop_keeps_partial` stays false until `GET /api/system` reports it from the adapter rather than by hand):

| Button | Popover text (final) | After the click |
|---|---|---|
| **Pause** (while running) | the line under the buttons: `Pause finishes the current molecule or batch, then holds the queue.` | while it waits the button is disabled with `Pausing: waiting for {waiting_for} to finish, about {eta} left.` (without a figure, `Pausing: waiting for {waiting_for} to finish.`; while stopping, `The screen is stopping, so it cannot be paused.`), then `Paused`; the answer of the server names what it waits for, and the paused state is read from the run document, not inferred from events. The button becomes **Resume**, which continues a **paused** screen, a gate in the running process (while stopping, `The screen is stopping, so it cannot be resumed.`) |
| **Stop** | the same line, by capability: `Stop keeps the molecules already docked as partial results.` with `stop_keeps_partial` true, otherwise `Stop ends the screen now; partial results are not saved on this version.` | the server's own sentence about what it discards (`the molecule in progress is discarded and will be redone if you continue`) is shown in an information banner; while the run document says `stopping` the page says `The screen is stopping. What is finished is kept.` and Stop reads `The screen is stopping.`; then `Stopped` |
| **Continue** (a screen that is interrupted, stopped or failed and has no process: `resumable` in the run document) | `Continue where it stopped: {done} finished results are kept and not redone.` (`Continue where it stopped: nothing is finished yet, so the screen starts from the first molecule.`) | `POST /api/runs/{id}/restart` resumes from the stored plan (the plan, not the receptor path, so moving the file cannot break it); a refusal (`E_RUN_CONFIG_INVALID` when the stored configuration cannot be read, `RUN_ACTIVE` while the old thread is still finishing) is shown as an error panel and the page reads the screen again |

**Notices lane** is separate from the raw log: engine warnings are parsed into structured notices (`ADG-BUDGET-CAP`: `search budget capped at 4% of what this molecule needs`) and become badges on that molecule's result. The page lists them under `Notices from this screen`, one row for each cause with its count (the Problems count does not include them, so this is where they are said), the latest ones when there are many (`Showing the latest {shown} of {total}.`). **Log drawer:** virtualised, persisted on the server (logs vanish with the buffer today [N]), filter by engine and molecule, stderr tinted **and** labelled, Copy and Save.
The engine's stop reason is shown as the engine wrote it (`evaluation limit reached, not converged`); the interface never rewrites it (HT11).
A running screen never waits for a Decision: every Decision, the radio for a sampled audit included (4.6), is answered before Start, and neither answer of that radio stops the run. So the page has no `Paused for your decision` banner: `decisions_open` of the run document is always empty, and a banner that could never be seen would promise a question that is never asked. The page keeps one event stream open for as long as the screen runs: reading the run document again (a lane's progress is enough to change it) neither closes nor opens a stream, so no event is missed or replayed, and only a new epoch (a restart) opens a new one.

**When it finishes:** the title and favicon change, an opt-in desktop notification fires, and the page becomes the **Summary** with one next action: **Look at the results**. The summary never says "completed successfully" when there were problems: `Finished: 1,193 of 1,198 molecules docked by AutoDock-GPU, 1,196 by GNINA. 7 have problems.` with a link to the Problems page.

States: *loading* (skeleton from the snapshot); *connecting*; *live*; *stream quiet* (30 s of silence: `stream quiet`, snapshot polling every 5 s); *reconnecting* (after 10 s: `Reconnecting...` in the top bar); *paused*; *stopped*; *interrupted* (the run document's status after the server found the run without a process at start-up: the Summary with `This screen stopped when Ligandry stopped` and **Continue**, Home rule 4); *finished*; *failed* (`Nothing succeeded`: the reason per engine); *not found* (404 page, never another screen).
Keyboard: `p` pause or continue (outside text fields), `Enter` on a stage node opens its lane details, `l` toggles the log drawer.
Acceptance:
- **AC-RUN.LIVE-01** Reloading mid-run restores counts from the snapshot; no event buffer is needed. [E2E]
- **AC-RUN.LIVE-02** No percentage appears for a batch engine that reports none. [C, E2E]
- **AC-RUN.LIVE-03** A run that hit the evaluation cap never shows "converged" (HT11). [E2E]
- **AC-RUN.LIVE-04** The summary states problems when any exist and links to them. [E2E]
- **AC-RUN.LIVE-05** The stream closes on the terminal event and never reconnects after it. [E2E, network trace]
- **AC-RUN.LIVE-06** Pause and Stop popovers state their real behaviour as read from capability flags. [C]

### 6.2 `RUN.PROBLEMS` (`/screens/:id/problems`)

The page is called `Problems and molecule ledger`: the ledger of every molecule in every engine, with the failures kept in it, in plain words and with the engine's own message. **No failure disappears into a count.** A row is one molecule in one engine (a molecule that two engines failed is two rows).

```
 Problems and molecule ledger     [Search] [All ledger rows | Problems only] [Download ledger CSV] [Retry failed molecules] [Results]
 Showing 200 of 1,198
 Molecule  Engine  Status              Free bonds  Engine confirmed  Flags       Reason
 pep3      -       Preparation failed  -           -                 PREP_FAILED  invalid SMILES
 KLVFF     AD      Failed              62          -                 OVER_LIMIT   62 > 57 (limit checked 13 Oct)
 muscone   GN      Failed              14          -                 -            'CG0' is not a valid AutoDock type
 pep9      GN      Not attempted       -           -                 -            -
                                                                   [Show more]
```

Columns: Molecule (a link to its page), Engine, Status (`Done`, `Failed`, `Not valid`, `Skipped`, `Queued` for a pair still waiting, and two words for a pair that has no score: `Not attempted`, because `Stopped` would say nothing about a molecule the screen never reached, and `Preparation failed`, because `Failed` would say nothing about a preparation), Free bonds (a Figure), `Engine confirmed` (the count the engine wrote), Flags (the codes) and Reason (the engine's own message verbatim, the raw line under it). The ledger is read by cursor, 200 rows a page, and **Show more** loads the next page; the search and `Problems only` work on the rows loaded, and the line says so (`{shown} of the {loaded} rows loaded match ({total} in the ledger).`). **Download ledger CSV** takes the whole ledger, 1,000 rows at a time, builds the file in the browser (a header and one line per pair, with the error text) and saves `ligandry_{id}_ledger.csv`. **Retry failed molecules** forgets the retryable failures and continues the screen (`POST /api/runs/{id}/retry`); the banner says what the server will redo (or `Retry started.`) with `Open the progress page`, and the button is disabled with `This screen is running. Retry after it ends.` or `No failed molecules can be retried.` Not built: the failures grouped by reason with a button for each group (**Fix and retry**, **Skip**, **Decide**): a row's molecule link opens its page, where the audit drawer holds the fixes (5.6).
States: *loading*; *empty* (`No problems recorded for this screen.` with a link to Results; `Nothing matches these filters.` with **Clear filters** after a search); *error* (the error panel with **Try again**, and a failed retry or CSV in its own panel). Keyboard: `/` focuses the search; the table is a table, and `Enter` on a molecule link opens its page. Acceptance: **AC-RUN.PROBLEMS-01** every row of a fixture with 7 problems shows its engine message verbatim and its status word; **AC-RUN.PROBLEMS-02** no problem count is displayed without its list. [E2E]

### 6.3 `RESULTS` (`/screens/:id/results`)

Header: `/screens/:id/results`, `features/results`, M2 (client-paged on today's API; server-driven from M3), no flag. Tabs on the screen: **Results | Consensus | Receipts | Problems | Record**. The URL is the view (2.4).

```
 Results - Example: TR vs 6 molecules                                              [Export] [Follow up v] [Compare]
 [Run banner]
 +-----------------------------------------------------------------------------------------------------------+
 | WHAT WE FOUND   2 of 6 molecules scored better than your control (ts2: −8.4 kcal/mol) by more than its      |
 | spread between seeds (±1.0).   Hit rule: [better than the control by more than its spread v]  [Change]     |
 | HOW SURE?  Docked once with seed 8415. Docking is random.   [ Re-run the top 20 with 3 seeds ]              |
 | COMPARABLE?  same protein . same box . same flexibility settings . 2 engines on different torsion models (info)  |
 +-----------------------------------------------------------------------------------------------------------+
  Charts: [Scores] [Agreement] [Size and flexibility]    Table: [Columns v] [Density v] [Saved views v]   Showing 412 of 1,204 (792 hidden by 2 filters) [Clear]
  filters: [Status: all] [Docked] [Has pose] [Flags] [Free bonds 0..62] ...
 +-------------------------------------------+---------------------------------------------------------------+
 | # Molecule   [AD] AutoDock-GPU  [GN] GNINA | (detail panel: pose in 3D, scores, flexibility; opens when     |
 | 1 [d] drugA  free 5   −7.8  ...      ...   |  a row is selected)                                           |
 +-------------------------------------------+---------------------------------------------------------------+
```

**"What we found"** is written by the server from the data (R-10). The hit definition is explicit and **editable** (the `Hit rule` chip): default with a control = `better than the control by more than the control's own seed-to-seed spread`; with a single run of the control the card says `no margin available: the control was docked once`; default without a control = `top 5% by the main ranking`;
alternatives: top N, score below a number (`AutoDock scores are good to about ±2 kcal/mol, about 30 times in Ki`). **Never** a hard-coded threshold. The word "hit" appears only for a filter the user defined; "validated" and "lead" never appear.
**Comparable?** chips: same protein hash, same box, same flexibility settings, same engine versions, same seeds. A chip that is not "same" opens one plain sentence (`Run B used a box 3 times larger: scores answer different questions`). Ranking across different boxes or rigid-versus-flexible policies requires an explicit acknowledgement and is stamped on the chart.

**While the screen is not over** (queued, running, paused, stopped, interrupted or failed) a banner at the top says so and what it means for this page: `This screen is still running: {done} of {total} molecules docked.` (the other titles are `This screen is queued`, `This screen is paused`, `This screen was stopped before it finished`, `This screen stopped when Ligandry stopped` and `This screen ended with an error before it finished`), then `The ranks, hit list and charts below can still change. This page refreshes by itself.` while it runs, `The ranks, hit list and charts below describe only what is finished. Resume the screen to finish the rest.` when it is paused, and `The ranks, hit list and charts below describe only the molecules that were docked, not the whole set. Continue the screen to finish the rest.` when it ended early, with the link `Open the progress page`. The Export page carries the same notice about what an export would hold (6.10). While the screen runs the page reads the run, the table, the summary and the aggregates again every 5 s (a paused screen's run document alone, because nothing in its results moves), and once more when they stop moving, so that the last numbers on the page are the final ones.
**Flags are drawn in words**, the code stays as the tooltip and in the Record: `Supplied torsions` (`SUPPLIED_FILE_UNAUDITED`), `Docked as one rigid piece` (`RIGID_BODY`), `Score not valid` (`ENGINE_DISAGREES`), `A frozen bond moved` (`FROZEN_MOVED`), `More free bonds than the engine accepts` (`OVER_LIMIT`), `Not prepared` (`PREP_FAILED`) and `NA-TZ capture` (`ADG-NA-TZ-CAPTURE`); a code the page has no words for is shown as the code. A row whose top pose holds a nitrogen typed NA on a TZ pseudo-atom of AutoDock4Zn maps carries `NA-TZ capture`, a button that opens a popover with the pose's own numbers and `Read this pose and its score as a possible artefact of the grid, not as binding to the zinc. Retyping those atoms from NA to N removes the capture but does not by itself make a pose right.`; above the table the server's summary line says how many top poses are captured (a heads-up when any is) and, for a screen run with retyped atoms, `{n} molecules were docked with their NA atoms retyped to N, your choice, written in the plan.`
**A saved ranking** (6.6) is the screen's ranking when a request names no preset or weights: the table's rank, its combined score, whether a molecule is complete and the default order follow it, and so do the unpaged ranking, `results.csv` and `results.xlsx` (columns `ligand`, `combined_score`, `complete`, the terms, the added columns), the top N of an export and the rank on a molecule's page; a request that names a preset or weights wins. The hit rule, the enrichment and the controls gate stay on the main engine, so a `Hit` badge can disagree with the rank column of a saved ranking. The badge follows `is_hit` of each row (the whole hit list, false while hit calls are withheld), not the summary's preview of at most 200 names, so a screen with more hits than that badges all of them; the summary's names stand in only for a row that says nothing (an older server). Every sentence of these pages names an engine by its name (`Boltz-2, DynamicBind ran in cofactor-free mode`), never by its id; an engine that never reads the protein (`receptor_mode: not_used`, CellGemma) raises no cofactor warning.

**The table** (`DataGrid` over TanStack Table 8.21.3 + TanStack Virtual; server-driven):

| Aspect | Specification |
|---|---|
| Columns | rank; molecule (thumbnail, name, badges: control, flags); then one **group per engine** (a 3 px accent bar in the group header, monogram chip, glyph, the primary score and key extras); flexibility cell; problems. Extras: AutoDock-GPU `Ki` range, clusters, top-cluster size, run energies, free bonds (engine-confirmed); GNINA `CNNscore`, `CNNaffinity`, `CNN_VS`, variance, which pose; Boltz-2 binder probability, affinity value, confidence, pose in box; DynamicBind affinity, lDDT, pose in box; CellGemma the readout that was chosen as the score (`CellGemma response strength` or `CellGemma signature match`, in log-fold change, higher is more, never a binding score) with the other readout, the number of genes predicted up and down, the sampled answers and the seconds, and no pose. A consensus group appears when two or more engines ran. |
| Score cell (`Figure`) | tabular figures; **unit and direction live in the column header** (`kcal/mol, lower is better`); a small range bar of the spread of run energies when available; **Ki shown as a range** (`about 6.2 µM (0.21 µM to 180 µM)`, never to false precision, never "> 1 mM" for ΔG ≥ 0); `direction` per column from the server drives sort and arrows |
| Missing values | the eight `Figure` states (8.12): `not available: engine did not report`, `n/a: Boltz-2 has no box`, `not finite (NaN)`, `waiting for GNINA`, `failed: over the limit (62 > 57)`; a bare dash never appears |
| Sorting and filtering | target [D]: server-side, keyset-paged, multi-column sort (Shift-click), numeric range filters with a histogram brush. **In this version** the page holds the best rows of the screen, at most 5,000 (read 1,000 at a time by cursor), and sorts (`Main rank`, `Ligand efficiency (LE)`, `Molecule name`) and filters (`All`, `Done`, `Problems`, a score range from a chart brush) them in the browser; only the text search (name, SMILES, tags) is the server's, asked after 150 ms of silence while the table stays on screen. A screen with more molecules says `Showing the first {shown} of {total}. Sorting, filters and counts on this page cover only these.` Filter state is in the URL (a parameter this version does not know is dropped with `Ignored {count} URL filter parameter not supported by this version.`); **a visible chip names every active filter and the exact hidden count**; failed and skipped rows are included by default |
| Selection | checkbox column; `Select all 1,198 matching this filter` is a **query**, not a list of ids; actions apply to the query |
| Keyboard | ARIA grid: arrows move cell focus, `Enter` opens the detail, `Space` toggles selection, `/` focuses search, `Home` and `End` jump, `PageUp` and `PageDown` page |
| Density | Comfortable 44 px rows (Guided) / Compact 32 px rows (Workbench); never below a 24 px target |
| Large data | 100,000 rows: window of about 30 rows, page size 200, prefetch 2 pages ahead, `aria-rowcount` and `aria-rowindex` from the server total, a `Jump to rank` input, fixed row heights so the scrollbar stays honest, at most 20 pages cached |
| Live updates | new results arriving while the table is open raise a pill `Show 37 new results`; rows never move under the cursor |
| Saved views | named column, filter and sort sets; stored in the browser per screen and exportable to the Record |
| Control row | pinned at the top with its own seed spread; **Beats control** is a filter with an explicit margin (the control's measured spread; with one run `assumed; run replicates to measure`) |

**Charts** (token-styled SVG at the real pixel width, laid out by small pure modules; no charting library; every chart sits in `ChartFrame` with a title, legend, a **table view** and a one-sentence text summary):

| Chart | Answers | Notes for 100,000 rows |
|---|---|---|
| Score distribution per engine, control as a labelled line with its seed band | Where do my molecules sit? | server-computed bins; a brush selects a range and filters the table (keyboard alternative: range inputs) |
| Scores against size and against free bonds, with the per-bond reference slope | Do big or floppy molecules win just by being big or floppy? | above 20,000 points the server returns a 2D histogram (heat); exact points only for the selection and the top N |
| Agreement scatter: engine X against engine Y (rank-rank by default), identity line | Do engines agree? | neutral points by default; optional colour by free bonds (sequential) or status |
| Rank-correlation matrix (Spearman) | How much do engines agree overall? | value labels in cells; table twin; click opens the scatter for that pair |
| Overlap of the top N (UpSet-style, custom) | Which molecules do all engines like? | N is a slider; text twin `in all 3: 12; AutoDock-GPU only: 40; ...` |
| Per-molecule engine profile | Is this molecule strong everywhere or in one engine? | default a rank dot-strip; a radar is available because the plan lists it, with `radars are hard to read` |
| Seed stability (only with replicates) | Do my hits survive a different seed? | rank range per top-N molecule |

All charts obey 8.10. A brush on any chart becomes a visible chip in the filter bar and a URL parameter; the table, the other charts and the count update.

States: *loading* (skeleton rows), *empty* (`No results yet. The screen is still running.` with a link to Live), *partial* (the banner above, and the live pill), *error* (the failed engine named), *no matches* (`Nothing matches these filters.` with `Clear filters`).
Acceptance:
- **AC-RESULTS-01** Every cell renders one of the eight `Figure` states; no blank cell exists for any fixture (HT01). [C]
- **AC-RESULTS-02** With 100,000 rows no frame exceeds 50 ms while scrolling and the DOM holds at most 80 rows. [E2E, perf]
- **AC-RESULTS-03** The hit rule contains no literal threshold in the bundle. [U]
- **AC-RESULTS-04** A filtered view is a URL; opening it reproduces the filters, sort, columns and selection query. [E2E]
- **AC-RESULTS-05** A row with `ENGINE_DISAGREES` shows its score struck through and is absent from the ranking. [E2E]
- **AC-RESULTS-06** Every chart has a table view and a text summary. [C, A11Y]
- **AC-RESULTS-07** Axe: no serious or critical violation with 100,000 rows in dark, light and forced colours. [A11Y]

### 6.4 `MOLECULE` (`/screens/:id/results/:ligand`)

Header: `features/molecule`, M2 (Pose tab M5, flag `pose_serving`). Header block: drawing, name, copy-SMILES, rank (`14 of 1,198, top 1.2%`), badges (control, flexibility, and the flags in the words of the Results table, 6.3: the same words and the same tooltip with the code for every flag, `Score not valid`, `Frozen bond moved`, `More free bonds than the engine accepts`, `Not prepared`, `Supplied torsions`, and the code where the page has no words; the NA-TZ capture is the same `NA-TZ capture` button that opens the popover with this molecule's own numbers). **An unknown molecule name returns a 404 page and never another molecule's pose** (audit probe). Deep links: `?engine=&pose=&panel=&bond=`.
The **Scores** are a section above the tabs, not a tab: one group per engine (the engine chip and name in its header), so the numbers of two engines are never mixed in one row. Each group has a card for each quantity the engine reported, with its provenance popover (AutoDock-GPU: the estimated free energy and `Ki` with `Range for the usual docking error: {range}` when the server sent one; GNINA: `minimizedAffinity`, `CNNscore`, `CNNaffinity`, `CNN_VS`; and so on), then **How the search ended** (`Stop reason, as the engine wrote it:` and a `Not converged` tag when the engine says so; `{size} of {total} runs agree on the best pose`; the number of clusters; `Run energies from {low} to {high} kcal/mol`; `{done} evaluations, limit {limit}`), for AutoDock4Zn maps `AutoDock4Zn NA–TZ check on the top pose` (`An atom typed NA (atom {atom}) is {distance} Å from a TZ pseudo-atom, inside the {capture} Å limit.`, or `The nearest atom typed NA (atom {atom}) is {distance} Å from a TZ pseudo-atom, outside the {capture} Å limit.`, or `No atom of the top pose is typed NA.`, and `{near} of the {pool} poses of this search have an NA atom within {reach} Å of a TZ pseudo-atom.`) and the notices raised for this molecule and engine. Ligand efficiency, lipophilic efficiency and the estimated QED follow. A score the server marked `ENGINE_DISAGREES` is struck through and read as `Score not valid` here as in the table. Every figure's popover loads its five parts when it opens (`GET .../explain?field=`).

| Tab | Content |
|---|---|
| **Pose and 3D** | 3D viewer (6.5); pose list (clusters, runs, per-pose score, RMSD to best, to control, to reference); engine switcher; overlay of two poses. A pose is named `pose {n}`, the engine's own number; where an engine's favourite is not the pose shown, the server's sentence says why (`GN-RANK`: `The pose shown is the one with the best Vina score, not GNINA's own favourite.`) and the tags `Best Vina score` and `GNINA's favourite` tell the two apart. An induced-fit prediction (Boltz-2, DynamicBind) draws the docked molecule as well as the dashed protein trace. The card `How decisive is rank 1?` (`Rank 1 stands apart` or `Rank 1 is one of several`) counts the poses within a window of rank 1 and names the distance it used: `Distances are heavy-atom RMSD to rank 1 with symmetric atoms matched.` or, when the server has no symmetry-corrected figure, `Distances are heavy-atom RMSD to rank 1 in file order, with no symmetry correction: a flipped symmetric group can read as a different binding mode.` |
| **Physical checks** (flag `pose_validity`, after Pose) | the published physical-plausibility checks (PoseBusters, Chem Sci 2024) on the engine's top pose and the best pose of every engine, `Check every pose` for the rest: 18 checks in three groups (is it still the molecule you docked, is the molecule itself sensible, does it sit in the pocket without overlapping the protein), each with its state (`Pass`, `Fail`, `Not applicable`, `Not measured`), the limit the tool applied and what was measured; the checks added after the paper listed apart; the published numbers beside the verdict (`How to read this`, from `GET /api/validity/reference`). **A diagnostic, never a filter**: no rank, score or export changes, the words are `Passes the published checks` and `Fails n of 18 published checks`, never `valid pose` or `wrong pose`; a pose that never touches the receptor gets `No verdict`; Boltz-2 and DynamicBind say why they are not checked. When the optional `pose-validity` component is absent the tab shows the install command, not a disabled control. Evidence and limits: `docs/design/UPGRADE_RECOMMENDATION_2026-11-20.md`; routes: API_CONTRACT 9.6 |
| **Energy** | the DLG breakdown when it exists (intermolecular: van der Waals + hydrogen bond + desolvation, electrostatic; internal; torsional; unbound), else `not available: {reason}`; **the interface never synthesises a breakdown** (the previous interface did [N]). The torsional line reads `+4.18 = 14 free bonds × 0.2983 kcal/mol`; toggle `with / without the torsional term` |
| **Contacts** | residues within a distance, labelled `distance only: not a hydrogen-bond claim`, identified by chain and number, until a verified interaction analysis exists; then typed contacts (hydrogen bond with donor, acceptor, distance, angle; salt bridge; hydrophobic; pi). Table linked to 3D, in both directions: the pointer on a residue in the 3D view, on its row of the table or on its node of the map puts that residue in front in all three; a pick in the table or the map turns the camera to the residue's nearest contact and one in the view leaves the camera where the person put it, and a picked residue lists every pair of its atoms with the pose's, nearest first. The server's kinds are hydrogen bond, salt bridge, pi stacking, halogen bond, hydrophobic, steric clash and `metal_coordination` (a ligand donor within reach of a receptor metal ion: the transition metals, and magnesium and calcium for a donor; a ligand atom that cannot donate and sits too close is a `steric_clash`, by the pair rule of API_CONTRACT 9.5); a salt bridge needs a charged ligand group, and the pair reported for a residue is its closest one whatever the order of the atoms; a pi stack needs a flat ring. The table and the 2D map name `metal_coordination` as such (a zinc the ligand holds is worded as a metal coordination, not as a distance); the page draws a kind it has no label for as `Proximity` |
| **MedChem & SAR** | `Physicochemical profile`: `Estimated from the input SMILES graph, not by RDKit; the logP is a rough fragment estimate. Informational only: it never filters or alters engine scores.` The values (weight, heavy atoms, donors, acceptors, polar surface, logP labelled as an estimate, the QED estimate) are estimates and are worded so; then `Structural analogs & local SAR cliffs` (the nearest neighbours in this screen by fingerprint, their score difference, SALI, and a `Score cliff` badge) |
| **Flexibility audit** | the drawer content (5.6) in place. The molecule's document never carries the audit: it names the route (`urls.flex`, `GET /api/runs/{id}/results/{ligand}/flex`), which the tab asks for when it opens (the route measures the frozen bonds over the poses), with the server's error and **Try again** if it fails; for a molecule that came as a PDBQT the route answers empty counts and no preparation fields, and the tab says what is known, the free-bond count each engine reported |
| **Provenance** | not a tab in this version (it is the Record page, 6.8, and each figure's popover): engine and tool versions, exact command lines, seeds, protein and molecule-set hashes, box, flexibility options hash, host and GPU, preparation time |
| **Log** | not a tab in this version (the screen's log is the drawer of the progress page, 6.1): the molecule's excerpt of the persisted log |

**The 2D pocket map** (`2D pocket pharmacophore map`, beside the contacts) draws one node for each pocket residue around the molecule and encodes the interaction by line geometry and glyph shape, never by hue alone. A node sits as near the molecule as the residue's closest contact of any kind; the interaction it draws is the strongest kind the residue has (metal coordination, salt bridge, hydrogen bond, pi stacking, halogen bond, steric clash, hydrophobic, proximity, in that order: a metal coordination has a solid spoke ending in a ring around a dot, the other kinds dashed spokes, and it is named in the legend; no spoke is drawn in an engine's colour, because an engine colour means that engine wherever it is drawn (8.1), so the salt bridge, the hydrogen bond and the pi stack are neutral ink and are told apart by their dash and glyph, and the halogen bond, the clash and the metal keep their status and ink tokens); the distance on its spoke and under the residue name is the closest contact **of that kind**; a steric clash is marked on the node even when a stronger interaction is the one drawn, so a clash is never hidden behind a hydrogen bond. At most 14 residues are drawn, strongest interactions first and then the closest, and the page says so (`Showing {count} of {total} pocket residues: strongest interactions first, then closest.`). Where the files allow it (the pose is an SDF with its bonds, and the server's pairs agree with the receptor's and the pose's coordinates), the map is laid out from them: the pose is drawn as a structural formula in the view in which its atoms lie least on top of each other, seen from the side away from the residues; each node stands in the direction, in that plane, of its residue from the middle of the pose, moved no more than the other nodes force it to (nodes keep their order round the pose and at least about 29° apart), and its spoke ends on the atom of the pose it touches, which is ringed while the residue is in front. Without them it keeps the radial layout round a capsule that holds the molecule's name. Selecting a residue filters the contacts table; the map downloads as SVG or PNG.

**Provenance popover** (every figure; the same five parts every time, loaded on demand from `GET .../explain?field=`):

```
  ΔG = −7.1 kcal/mol                                                      AutoDock-GPU 1.6 . pose 3 of 20 runs
  What it is      Estimated free energy of binding of the lowest-energy cluster. Lower is better.
  How             Estimated by the engine's scoring function; includes +1.49 for 5 free bonds (5 × 0.2983).
  How sure        about ±2 kcal/mol for this kind of score. As Ki: 6.2 µM (0.21 µM to 180 µM). Seeds: this molecule moved 0.4 kcal/mol across 3 seeds.
  Compare it with Only AutoDock-GPU scores from this screen (same protein, box and torsion model). Not with GNINA's.
  Source          DLG line 214, seed 8415, plan a3f9c2, engine confirmed 5 free bonds                 [Open in the Record]
```

For derived values (Ki, efficiency) the formula and constants are shown (Ki = exp(ΔG/RT), T = 298.15 K [N]). Ligand efficiency never uses the name length (a previous bug [N]) and states its denominator.

States: *loading* (skeleton header); *404* (`That molecule is not in this screen.`); *partial* (an engine has no score for this molecule: its group in the Scores section shows no card, and the Problems ledger, 6.2, has the row with the engine's own message); *no pose* (`This engine's poses are not saved yet.`; for CellGemma, which makes no pose at all, the server's own reason, `CellGemma predicts gene expression, not a position in the protein: there is no pose.`: the Pose and 3D tab says so, the Energy tab reads `not available`, the Physical checks tab says why they do not apply and the Contacts request is refused with a plain 409, never a server error). Keyboard: tabs follow the ARIA tabs pattern (arrows move, `Enter` selects); `Esc` closes popovers. Acceptance: **AC-MOLECULE-01** an unknown name yields 404 with no pose; **AC-MOLECULE-02** the Energy tab shows `not available` with a reason when the DLG has no breakdown; **AC-MOLECULE-03** every figure opens its five-part popover by keyboard; **AC-MOLECULE-04** the Contacts tab never says "hydrogen bond" for a distance-only row. [E2E, C]

### 6.5 The 3D viewer (first-party WebGL 2)

**The viewer (2026-11-21).** A first-party WebGL 2 renderer in `shared/viewer` replaced the SVG projection that stood in for it; Mol* was never used. It reads PDB, PDBQT (the element from the AutoDock type, not the atom name) and V2000 SDF itself and builds the scene in the browser from text the page already holds. `docs/design/viewer/VIEWER_NOTES.md` is the engineering record.

**Format decision [V]:** Mol* 5.13.1 has a PDBQT reader, but it takes the element from the **atom name** (columns 13 to 16) and the charge from columns 71 to 76, ignores the AutoDock types, and PDBQT carries no bond orders (read in `mol-model-formats/structure/pdb/atom-site.js`). Ligandry therefore serves:
**ligand poses as SDF** (bond orders from the template molecule, hydrogens included) and the receptor as **PDB** (the prepared protein in the docking frame), through `GET /api/runs/{id}/poses/{pose_id}`; PDBQT only behind `Show raw file`. **Boltz-2** complexes arrive in their own frame, superposed on the receptor on the server, tagged `prediction frame`. **DynamicBind** poses are not collected today [N], so the tab says
`This engine's poses are not saved yet` and never shows another molecule.

| Feature | Specification |
|---|---|
| Layers | receptor backbone as one seamless ribbon through every C-alpha (a round tube on a coil, a slender band on a helix and on a strand with an arrowhead at its end; the classes from the backbone's hydrogen bonds, from distances where a file has only C-alphas, and a drawing aid that is never reported as a finding), the contacts of the pose on show as fine dashed lines between the two atoms of each pair, drawn only where the coordinates of the files give the distance the server printed (the nearest pair of every residue, and every pair of the residue in front, which is also drawn with thicker sticks and a label with its atoms and its distance), the contact surface as dots on demand (computed in slices with a progress readout; "a drawing aid, not a measured area"), pocket residues as thin sticks (every residue within 4.5 Å of a docked atom and every residue inside the box, at most 400, the nearest first, and the page says how many were left out), cofactors, metals and ions as sticks and balls, the box as twelve edges with faint faces and six face handles, the docked ligand as ball-and-stick with carbon tinted by the engine's accent (hydrogens on carbon are not drawn, polar ones are) **and its bond orders as the pose file states them**: double and triple bonds as two and three parallel sticks, aromatic bonds (SDF type 4) as a thick stick beside a thin one, and the caption under the legend says so (`Double and triple bonds are drawn as two and three parallel sticks, aromatic bonds as a thick stick beside a thin one.`); a file that states none (PDBQT, a pose perceived from distances) is drawn with single sticks and the caption says that (`This pose file states no bond orders, so every bond is drawn as a single stick.`), and a protein's residues are always single sticks because its file states none. Receptor in front of the focus plane fades out (a dithered slab) so a buried pocket is never hidden |
| Overlays | `Free and frozen bonds` (5.10), off until asked for: the audit's plan for the molecule drawn on the pose, **never a measurement of it**. The audit's atom numbers are the prepared molecule's and a pose file numbers its atoms its own way (the repository's GNINA fixture is in another order than its prepared PDBQT: two of its five free bonds would land on the wrong pair if the numbers were copied), so the server matches the two molecular graphs (heavy atoms and polar hydrogens) and sends each bond as a pair of the pose's own atoms with the number of atoms of the file it counts (API_CONTRACT 9.2 `bond_roles`); a bond whose identical twin has another role is left out and counted, a file of another size than the roles were made for gets nothing drawn, and bonds that cannot twist (double, aromatic, ring, one atom hanging off) are not marked. Each role is a shape (free: thick sleeve with a collar; frozen: thin cross-bar; fixed by you: the cross-bar with a dot; cut: dashed sleeve), in the neutral inks of the ledger, so the key reads in forced colours and in greyscale; the key, a sentence in the text twin and a live-region sentence say what is drawn; switching it keeps the camera and the person's picks. Disabled, with the server's reason in words: GNINA when it read the SDF and chose its own bonds, Boltz-2 and DynamicBind, a molecule that came as a PDBQT, a pose that does not match its audit. Contact lines and labels: not built (evidence: `docs/design/viewer/VIEWER_NOTES.md`). The measured verification chip (I11) is built and sits under the viewer (5.10), because it states what the engine did and the overlay only the plan |
| Residue identity | always chain + number + name; clicking a residue lists it in the Contacts table |
| Tools | **built:** orbit (drag), pan (Shift, right button or two fingers), zoom (wheel once the view has focus, or Ctrl), keys (arrows orbit, `+` `-` zoom, `Home` resets, `?` lists the keys), double-click to focus, `Reset`, `Focus pocket`, `Whole protein`; **one `Measure` control** with `Distance` (two atoms, Å to two decimals) and `Angle` (three atoms, measured at the second, degrees to one decimal: `Angle 109.5°`), by click or by keyboard, the result in the readout and in the live region (`Angle 122.5 degrees at C C2 rank 1, between …`; a pose is named by its label, `rank 1`, and poses that share a label take their engine after it, `rank 1 (GNINA)`, and are numbered if they still share a name, `ref (2)`, so a name never stands for two poses), `Escape` clears; **keyboard selection of atoms**: `[` and `]` step through the shown poses' atoms and then the pocket's atoms nearest first and wrap, the atom is ringed and its tooltip sits beside it, the live region says `Atom 3 of 118: …`, `Enter` or `M` adds it to the measurement, all of it in the `?` list; a tooltip under the pointer (`C CD · GLU 18 B · 55.26, 63.45, 45.46 Å`); **`Save image`** with a menu of four PNGs made in the browser: the theme's background (the canvas as it is); transparent (cut out, in the colours on screen); white (the light theme's colours on white); publication (white, twice the pixels up to 4,096 along the longer edge and what the GPU allows, a scale bar drawn into the picture, no controls, no selection rings); **`Copy link`** (the page's address, which on the molecule page carries `?pose=` so the link opens the same pose; the tooltip says the camera is not included; the live region says `Link copied`); **`Full screen`** on the viewer frame (`aria-pressed`, the browser's `Escape` leaves, the view follows the size, and the button is not rendered where the browser has no Fullscreen API); a scale bar and an axis triad in Å; a live box readout while a handle is dragged, **and the numeric fields follow the handle while it is held** (the edit itself is one step, committed at release). **Not built:** the frozen-bond overlay in 3D (see Overlays), the camera in the copied link, the contact lines in the copied link's camera; a click on a pocket atom picks it for the measurement as it always did, and also puts its residue in front for the Contacts table and the map |
| Motion | camera tweens off under reduced motion; the shared-element transition from a table thumbnail to the viewer header becomes a cross-fade |
| Performance | one WebGL context per viewer; atoms are ray-cast impostors and bonds and the backbone instanced cylinders; **drawn on demand**: an idle viewer draws no frame (a test counts them), a hidden or off-screen one draws nothing; resources are disposed on route leave and the WebGL context is given back to the browser when the viewer unmounts, so a long session does not use up the browser's limit of contexts; a lost context shows the fallback sentence and the view returns when the browser restores it. The WebGL layer (the `webgl-viewer` and `renderer` chunks) is 30.95 KB gzip (measured 2026-12-18, budget 31.5 KB; 29.91 KB and a 30 KB budget before the frame governor), loaded only when a viewer opens. **A view in motion is paced:** each backend times its own frames, and when frames run late the view is drawn with fewer pixels while it moves (never under 0.6 device pixels per CSS pixel) and in full again at rest; the stage says the share of each edge in `data-scale` ([WEBGPU.md](WEBGPU.md), Frame pacing). In software rendering on this host a frame takes about 148 ms at the pocket view (230 to 242 ms at twice the pixels); on real hardware the same scene takes 3.0 ms per frame on an integrated Intel GPU and 1.0 to 1.1 ms on an NVIDIA RTX 5070 Laptop GPU (Windows Chrome 157, measured 2026-11-21, 13.10). **Software drawing is said, not hidden:** when the renderer's name says software (SwiftShader, llvmpipe, `Software`, `Microsoft Basic Render`) one calm line under the legend reads `This browser draws 3D in software, so moving the view can be slow. Turn on hardware acceleration in the browser settings.`, with the browser's own renderer string on request; a name the browser hides makes no claim. The Doctor measures it (7.2): the group `In this browser` and the row `3D view in this browser`, from 30 frames of a 3,615-atom test scene drawn into a canvas that is never shown, the median in ms and the renderer's name, `measured here` and never sent anywhere |
| No WebGL 2 | `3D view needs WebGL 2. This browser or graphics setup does not offer it.` with the pose table, a download button and a text summary (`{count} chains, {atoms} atoms.`, or `{atoms} atoms in the file.` when the structure has no chain table; the box; and `{count} structures are shown together.` for the poses); never required to complete a task. A browser that offers WebGL 2 but whose view failed to start has its own sentence, `The 3D view could not be started. Try again, and if it fails again, reload the page.`, with **Try again** |
| Accessibility | everything in the canvas has a text twin: the pose list, the contacts table and `The molecule sits in a pocket formed by residues ...`; picking, stepping, clearing, saving an image and copying the link each say what they did in the live region; the panels (`Measure`, `Save image`, `Keys`) are inside the viewer frame, so they work in full screen, and `Escape` closes the open one before it clears a selection or leaves the view |

Headless Chromium 151 gives WebGL 2 (SwiftShader) on this host [V], so viewer tests are possible, slowly; they assert state and DOM and, for "the canvas is not blank", the number of distinct colours and edges in a screenshot of the canvas; the four saved images are decoded in the page and compared with one another (`e2e/specs/viewer`, 22 specs).

### 6.6 `CONSENSUS` (`/screens/:id/consensus`)

Header: `features/consensus`, M5, flag `consensus_custom`. Purpose: combine engines honestly.

- **Recipes** from `GET /api/consensus/presets` (ids are URL-safe: `vina_cnn`, not `vina+cnn`): `AutoDock-GPU + GNINA`, `Vina + CNN affinity`, `Boltz-2 affinity + docking`, and the DBSA recipe as a **named recipe with its formula visible**: `0.5 × (1 − normalised affinity) + 0.5 × normalised lDDT`. The legacy preset `dbsa-legacy` is shown only under **Compatibility** with `reproduces the old pipeline, which ranks the weakest predicted binders first` (`DB-SCORE-DIR`).
- **Custom weights.** One row per score term: its plain name and direction (`GNINA neural-network affinity, higher is better`), a weight slider 0 to 100 percent (normalised to 100), and the normalisation: `Min-max (0 to 1)` (`One outlier compresses everyone else.`), `Rank` (`Robust to outliers, ignores gaps between scores.`) or `Reciprocal rank (RRF)`; a term's direction may be left out and the server infers it (weights it cannot use are refused with `E_WEIGHTS`), and the terms on offer include ligand efficiency and the lipophilic efficiency (`<engine>.ligand_efficiency`, `<engine>.lle`).
- **Preview.** The browser re-ranks from server-supplied **normalised columns** (a weighted sum over a few columns) for instant feedback, tagged `Live consensus preview`. Those columns exist only for the terms and the method of the **saved** ranking, so the preview is live only while the recipe's terms and the method are the saved ones; otherwise the page shows the saved ranking, tagged `Saved ranking`, with `This is the ranking you saved. It is not recalculated while the recipe, method or weights above differ from it: press Apply ranking to see theirs.`, and never presents it as a preview of what is selected; with nothing saved it says `No ranking is saved for this screen yet. Choose a recipe and press Apply ranking to see it here.` This is the **one place the browser computes a derived number** (an explicit, tested exception to L11). **Apply ranking** posts the weights, the server recomputes and saves them (`Consensus ranking updated.`), so exports match exactly: from then on the saved ranking is the screen's ranking for the Results table, `results.csv` and `results.xlsx`, the export's top N, a molecule's rank and the report, unless a request names a preset or weights (6.3). There is no way yet to take a saved ranking away and return to the engine's own order (the contract has no route for it: API_CONTRACT 14, open item 11). A recipe takes the method its definition declares when a request names a preset alone: `cofold_induced_fit` and `tri_paradigm`, whose terms share no scale, rank by reciprocal rank (`rrf`), and the table, the CSV, the workbook and the exports agree with the `ranking.method` the page shows.
- **Honesty lines** (fixed text): `Ranks are relative to this screen and cannot be compared across screens with different search boxes or molecule sets.` and `A molecule missing any term is left out and listed (incomplete), never given a number.` Scores from different flexibility fingerprints are grouped (5.10).
- **Rank stability** with replicates: the range of rank per molecule across seeds. The popover for the combined score names every term and weight.

States: *loading*; *one engine only* (the run document lists exactly one engine: `Consensus needs two or more engines`, `This screen was docked with one engine ({engine}), so there is nothing to combine: a ranking made from one engine's own scores would only reorder them. To compare engines, duplicate the screen as a draft from its Record, add a second engine and run it.`, with **Open the Record**; no recipe, no weight, no **Apply ranking** and no `Ctrl+Enter`; a ranking saved earlier on such a screen says `A ranking saved earlier still orders the results table of this screen. It cannot be taken back from this page.`; the recipes made of the terms of one engine, `vina_cnn` and `dbsa`, are therefore not reachable on a one-engine screen either); *preview* (labelled); *saved*. Keyboard: weight sliders by arrow keys, each with a number field; `Ctrl+Enter` saves the ranking. Acceptance: **AC-CONSENSUS-01** the preview equals the saved server ranking for the same weights (tolerance 0); **AC-CONSENSUS-02** an incomplete molecule is listed last with its reason and no number; **AC-CONSENSUS-03** `dbsa-legacy` appears only under Compatibility with its warning. [U, E2E]

### 6.7 `COMPARE` (`/compare?a=&b=`)

Header: `features/compare`, M5. Modes:

| Mode | What it shows |
|---|---|
| **Two screens** | first the **Plan diff**: structured, in words, grouped (`Box: 30 × 26.25 × 26.25 Å versus 22.5 cubed`; `+GNINA`; `seed 8415 to 9120`; `amides now rotate`), which also drives the comparability chips. Then the **comparability gate**: if the protein, box size or flexibility fingerprint differ, a banner reads `Different search regions or settings` (`Different search regions or molecule flexibility settings mean raw ranks answer different questions.`). Then the per-molecule table (score A, score B, difference `Delta score (B - A)`, rank A, rank B, rank change `Δ Rank (B − A)`: rank B minus rank A, so a positive number is a molecule that fell in B), a rank slope chart, an A-against-B scatter with the identity line, a summary (Spearman, top-20 overlap, molecules in only one, the control's two values) and a "biggest movers" table. |
| **Two engines in one screen** | the agreement scatter, matrix and overlap chart of 6.3, pre-filled |
| **Poses** | overlay of two poses (engines or seeds) in 3D with an RMSD matrix and the engines' accent tints |
| **Replicates** | `Compare seeds` turns the seeds of one plan into a stability view; screens that are replicates of each other (same plan, different seeds) are grouped automatically |
| **Molecules** | 2 to 4 molecules side by side (figures, flags, ledger summaries) and a 3D overlay in one receptor frame |

**Defaults and guidance.** Without a link that names two screens the page opens on the first two screens of the list, never on example ids, and writes `?a=&b=` (and `mode`, `x`, `y`) into the address once they are chosen. With fewer than two screens there is nothing to choose and the page says so instead of asking the server for screens that do not exist: `Compare needs two screens, and there are {count} so far. Run another screen, then compare them here.` with **New screen**. The same screen twice reads `Choose two different screens to compare their rankings.`; the engine view needs a screen that ran two engines (`This screen ran with a single engine; select a multi-engine screen or switch to Two screens.`) and two different ones (`Choose two different engines from this screen to compare their rankings.`). A screen that is still running changes what the comparison says, so the page follows it every 5 s while it runs, names it in the partial banner (6.3) and reads again when it stops.
States: *choose two* (a chooser of recent screens, filled with the defaults above), *loading*, *not comparable* (the gate banner), *error*. Keyboard: tables follow the grid pattern; every chart has its table view. Acceptance: **AC-COMPARE-01** the Plan diff lists every differing field of two fixture Records, and the gate appears for different boxes; **AC-COMPARE-02** with equal plans and different seeds the screens are grouped as replicates. [E2E]

### 6.8 `RECEIPTS` and `RECORD`

**Receipts** answer "can I trust this run?". Each line is a claim the Plan made, the observation and a verdict: **confirmed**, **differs** (with the difference), **not verifiable** (said plainly, with the reason), **not applicable**.

| Receipt | Planned | Observed from | Notes |
|---|---|---|---|
| Free bonds per molecule (**P0**) | `BRANCH` count in the prepared file | AutoDock-GPU DLG `Number of rotatable bonds` minus flexible residues (I2) | GNINA prints none: `not verifiable (GNINA does not report this)` |
| Box | requested centre and size | DLG header grid centre and size | GNINA: not verifiable unless its log echoes it [I] |
| Seed | planned seeds | DLG `Random seed` and XML `<seed>` | |
| Engine version | component version | DLG and `--version` | the old interface hard-coded a version against a different DLG [N] |
| Runs executed and stop reason | `nrun`, autostop | DLG: converged versus evaluation cap versus generation cap, **as printed** | when the Plan showed different values per band of free bonds, the planned `nrun` is said band by band |
| Search budget | automatic budget | engine warning `set number of evals is X% of the uncapped heuristics estimate` | per-molecule `ADG-BUDGET-CAP` badge |
| Protein used | prepared protein hash | maps cache key, receptor hash in the run folder | |
| Command | planned argument list | executed argument list | equal modulo temporary paths; for an engine with different values per band of free bonds, compared band by band: the command the Plan showed for each band against the one that band's batches ran (`observed.buckets`), and `differs` names the bands |
| Frozen bonds held | declared frozen set | dihedral spread over poses within 1 degree (I11) | Measured per pose and per molecule (API_CONTRACT 9.2, 7.13) for AutoDock-GPU, GNINA and Vina-style output; the receipt itself stays `not verifiable` (the Record holds no measurement of the poses) |
| Pose inside the box | box | pose centroid and extent | Boltz-2 and DynamicBind: `pose landed outside your pocket` (`B2-NOT-DOCKING`, `DB-BLIND`) |
| Files | expected outputs | parsable and complete (`dlg.is_dlg_complete`: the closing `Run time` line is present, whatever its number: the engine times a job with the wall clock and writes a negative time, `Run time -0.034 sec`, when the clock steps back during the job) | a truncated DLG is not "finished": the adapter reports `ADG-DLG-TRUNCATED` |
| Device | planned GPU | engine log | |

Build order: the free-bond receipt first, then box, seed, version, stop reason, command. The tab shows a count per verdict (`4,812 confirmed, 0 differ, 1,204 not verifiable (GNINA does not report torsions)`) and a list; every line opens. A **differs** receipt is also a flag on the affected rows (`ENGINE_DISAGREES`, `FROZEN_MOVED`) that **invalidates** the result visibly (HT15).
On the page the count line reads `{matched} of {claims} claims confirmed · {differs} differs · {not_verifiable} not verifiable` (the server counts every receipt), the verdict filter is `All`, `Confirmed`, `Differs`, `Not verifiable`, and the table has the columns `Verdict`, `Plan claim`, `Observed in engine output`, `Engine` and `Basis`; it holds at most 2,000 rows (read 1,000 at a time by cursor) and says so when the screen has more. The `Files` receipt says `differs` when fewer outputs are complete than the plan expected.

**Record** (`/screens/:id/record`) is the screen's identity and the best single place to learn what happened. Start seals the Plan into the Record with sha256 hashes (canonical JSON); `record.json` is in every export.
Sections: the Sentence in past tense; the Plan sheet exactly as approved with its hash; **Environment** (host, GPU, driver, every component with version and sha256, the `components.lock`); **Inputs** (hashes of protein and molecule set, retained copies, sizes, `Verify: the protein file on disk still matches`); **Commands** (argument lists per engine and batch, redacted); **Seeds**; **Timeline** (stage durations);
**Receipts**; **Decisions** (with times and the user's reason where given); **Policies**; **Failures and skips**; **Notes** (editable text and tags); hashes `plan a3f9c2` and `result 91be07`; the **Methods** paragraph and **Citations** of the tools used.
Actions: **Duplicate as new screen**; **Re-run with changes** (opens a draft and shows the Plan diff); **Reproduce with the same seeds** (promises the same inputs, versions, seeds and command lines; it does **not** promise bit-identical scores across GPUs [I]); **Export record.json**; **Export script**; **Print** (print stylesheet).
**What the page shows in this version** (`Sealed Record`), in this order: **Verify input hashes**, a button whose answer is a table with a row for the protein and one for the molecule set, the columns `In the Record`, `On disk now` and a status (`Matches`, `Differs from the Record`, `File not found`, `Not recorded`), under a banner that says `All recorded input hashes match the files on disk.`, `At least one input no longer matches the Record. The list below says which.` or `The Record holds no input hashes, so there is nothing to compare.` (molecules typed in have no file to compare and read `Not recorded`, which is not a failure); the Sentence in past tense, when it was sealed, the Record hash and the Plan hash, each with a copy button; **Inputs**; **Executed commands**; the **Methods text** (`Written from the plan when this screen started. Read it against what you did before it goes into a paper.`, with a heads-up when it still names two ways the molecules may have been built) and the **Citations** with `Copy BibTeX`; **Decisions and acknowledgements** (`No human decisions were required in this screen.`); **Standing policies applied**; **Recorded seeds**, for each engine `Planned: {seeds}` and `Reported by the engine: {seeds}`, or `No seed recorded`, never seed 0; **Tool and engine versions**, with the build provenance of Ligandry itself; the **Computer fingerprint** as one line (`x86_64 · 24.04 · NVIDIA GeForce RTX 5070 Laptop GPU · driver 592.02`: the architecture, the system version, the GPU names and the driver; what is not recorded is left out, and a Record sealed before the host block listed names is read in both shapes); and **Notes** (`Add context for this record (does not alter the sealed hash)`, `Notes saved.`). The buttons are **Duplicate as draft** (`Draft created from this screen.`), **Download record.json**, **Print record** and a link to the Receipts. Not on this page yet: the Plan sheet, the Timeline, Failures and skips, and the actions **Re-run with changes**, **Reproduce with the same seeds** and **Export script** (the last is on the Export page, 6.10).
**What the sealed document holds** (field names: `docs/API_CONTRACT.md`): what a screen observed is stored with the server's folders replaced (`<ligandry>`, `<home>`), where the screen ends, and the page and every download show the Record through the same replacement (never in the notes, which are the person's words), so the hash covers the document as it is shown and shipped; a Record sealed before this still holds the folders in the database, keeps its hash, and verifies as before while no folder is shown. The screen keeps its own copy of the protein (`<run>/receptor/`, made at the first Start), and the Record's verification, the receptor route, the results, a restart, a rescore and every export read that copy, so preparing the target again or deleting it changes neither the screen nor the verdict of `Verify input hashes`; only a change to the copy does. The Record also holds the seed the molecules were prepared with (`conformer_seed`: the screen's own, else the Plan's shape seed, else 42, the `CONFORMER_SEED` of an exported script), what each band of free bonds ran with (`observed.buckets`, for an engine whose Plan showed different values per band), and the versions of PDB2PQR and PROPKA the Plan saw. The hash of a new Record also covers a `controls` block (the control names, their roles, whether a control with no role was counted as a binder, and where the roles were read from); it holds the work time (`observed.active_s`), how the protein was prepared (`inputs.receptor.preparation`), the PDB2PQR and PROPKA versions in `environment.components`, the citations of the tools, and an audit hash computed over the options and the stable audit. A read never replaces the sealed hash: the server reports whether the stored hash still matches the content (`integrity {stored, recomputed, matches}`), and the page does not show that yet. An exported `record.json` adds `export.hashes` (the recipe, the record hash, the content hash and which fields were redacted).

States: *running* (receipts fill as batches finish), *complete*, *none verifiable*. Keyboard: the receipts list is a grid (`Enter` opens a receipt); the Record's sections are landmarks with a skip list. Acceptance: **AC-RECEIPTS-01** every claim of a fixture Plan has a receipt row or an explicit `not verifiable` (HT15); **AC-RECEIPTS-02** a forced mismatch (engine reports 12, plan says 14) yields `differs` and `ENGINE_DISAGREES`; **AC-RECORD-01** the Sentence in the Record equals the Review Sentence (HT10); **AC-RECORD-02** the Record shows every acknowledgement, Decision and Policy with its time. [E2E]

### 6.9 Follow-up actions

From a selection or the hit set, **Follow up** creates a **draft** prefilled from the finished plan, so the guided path continues: **Re-dock these with Max accuracy**; **Repeat these with 3 seeds**; **Re-score these with GNINA refinement** (slow modes, only for the selection, with the price tag); **Check these in Boltz-2** (with the chain and alignment decisions); **Save as a molecule set**.

### 6.10 `EXPORT` (`/screens/:id/export`, or the Export button anywhere)

Header: `features/export`, M5, flag `export_jobs`. Everything is a browser download; the interface never shows a server path (the previous interface showed absolute server paths [N]). The dialog **shows exactly what will be produced before anything downloads**; there is no silent truncation.

```
 Take your results with you
 1  What     (.) Everything (1,198, + 3 skipped, 6 failed)   ( ) Matching the current filter (214)   ( ) Selected (12)   ( ) Top [ 50 ]
 2  Include  [x] Table (CSV)  [ ] Table (Parquet)   [x] Best pose per molecule (SDF)  [ ] All poses (up to [ 9 ])  [ ] PDBQT poses
             [x] Receptor + molecule complexes (PDB)  [ ] PyMOL / ChimeraX script   [x] Figures (PNG, SVG)
             [x] Report (HTML, print to PDF)   [x] Run record (JSON)   [ ] bash / SLURM script   [x] Flexibility audit (JSON)   [ ] Citations (BibTeX)
             [ ] Engine outputs (DLG, XML, GNINA SDF.gz)   [ ] Maps and grid file
 3  Preview  ligandry_TR_vs_6/  table.csv (212 KB) - record.json - poses/ (12 SDF) - complexes/ (12) - report.html - ...      Total about 12 MB
             Every file starts with the plan's sentence and records versions, command lines, seeds, hashes, flexibility, host and GPU.
                                                                                          [ Download .zip (4.2 MB) ]
```

| Item | Rule |
|---|---|
| CSV | one row per molecule; wide columns per engine; units in headers; adds `status`, `error` and a **state column** that distinguishes missing from not applicable from not finite; booleans lower-case; NaN written `NaN`, missing empty; a text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return is written with a leading quote so a spreadsheet does not run it (a molecule or file name comes from a user's file; numbers are never touched; the same holds for the problems list of a molecule set, the populations of a protonation analysis and the `results.csv` of an exported script); the flexibility columns of 5.10; a trailing `record_hash`; provenance goes to `record.json` by default; `# header comment lines` is an option for people who want them in the file (`some tools cannot read it`) |
| Poses | SDF with properties (scores, flexibility, seed); caps are shown before export (`The PyMOL script loads 12 of 30 complexes: raise the cap`) and never silent (the previous interface silently limited to 30 and 10 [N]) |
| Report | an HTML page with print CSS (`/screens/:id/report`); `Save as PDF` uses the browser's print dialog, so no PDF engine is installed. Contains the Sentence, funnel, charts, top molecules with poses, flexibility summary, the Methods paragraph, provenance |
| Scripts | generated from the stored plan for **every** engine (not from default form values); every edited value appears (I15, HT12); the limits are re-checked there; notes `needs the tools Ligandry installed` |
| Size | streamed zip; large sets show the estimated size first; Parquet only when its component is installed (`Why?` otherwise) |
| Always | `record.json` is on by default so a file never travels without its provenance; every non-CSV file embeds the plan hash |

**In this version** the page has `Molecules to include` (`Everything in this screen`, `Search molecules` with `Name, SMILES, or tag`, `Top N ranked molecules`; with a saved ranking the top N follows it, 6.6), the files to include (the results table, a spreadsheet workbook, the saved poses, the aligned complexes, the figures, the report, the record, the flexibility audit, the citations, the raw engine outputs and the grid maps, a desktop session for PyMOL or ChimeraX, and the pipeline script for local Bash or an HPC SLURM job), **Preview archive manifest** (each archive path with its items and estimated size; every bundle also seals `ro-crate-metadata.json` and `MANIFEST.json` with SHA-256 checksums and carries `inputs/`), **Build export bundle**, `Export bundle ready` with **Download bundle**, and direct downloads of the table (`Download CSV`, `Download CSV (Excel)`, `Download XLSX`). A screen that is not over shows the partial notice of 6.3 about what an export would hold, and one run with Rigid body (your choice) says `This screen used Rigid body (your choice); every exported table and pose file carries that stamp.` The bundle holds `inputs/<receptor file>` (or `RECEPTOR_NOT_BUNDLED.txt` when the file is gone), poses with a hash suffix in their names where two names would collide, the raw outputs under `engine_outputs/<engine>/<molecule>/`, a true ROC curve in `figures/enrichment_roc.svg`, a `citations.bib` that names the engines the screen used, then PDB2PQR and PROPKA when the Record says PDB2PQR added the protein's hydrogens (the same tools as the Record's own citations), then Meeko and RDKit (CellGemma is cited by its model card, which cites no paper), pose files only for results that have a pose (a screen of CellGemma alone has none, and its report says the protein was not used), and a `record.json` whose `export.hashes` give the recipe, the record hash, the content hash and the fields that were redacted. The script is generated for the engines the screen ran: `RECEPTOR=` is a file name, the AutoGrid and AutoDock stages are written only for AutoDock-GPU screens and with the adapters' own flags (each ligand writes its `.xml`, as the runner does), the molecules are prepared with the seed the screen prepared them with (`CONFORMER_SEED`; `SEED` is AutoDock-GPU's alone), a receptor that is already a PDBQT, as the bundle's `inputs/` holds it, is used as it is by both flavours (the thesis flavour prepares only a PDB with MGLTools), the `results.csv` it writes is quoted like the screen's own, and a screen with flexible residues, with a GNINA box taken from a reference ligand, or with no engine is refused with 422 instead of getting a script that cannot work. A bundle that was cancelled reports `failed` with an error text and its download answers 409 `NOT_READY`. The page reads an export document in one place and sorts it into five states: *ready* (`ready`, `finished`, `done` or `ready: true`), *failed* (`failed`, `error`, or a job that failed), *cancelled* (`cancelled`, or a cancelled job: `Export bundle cancelled`, with the server's words, else `The export was cancelled before the file was finished; no file was kept.`), *building* (`building`, `queued`, `running`, `pending`, or nothing yet) and *unknown*. Only *building* is asked about again, every 1.5 s; a failure or a cancellation shows the server's own words (`error`, else the job's error) under its title, a state the page does not know is named (`The server reports this export as “{status}”. Refresh to read it again.`) with a **Refresh** button and is not polled, and a failed read stops the polling.

States: *idle*, *building* (progress with counts), *ready*, *failed* (the file named and the reason). Keyboard: the choices are radio and checkbox groups; `Ctrl+Enter` builds; `Esc` closes the preview. Acceptance: **AC-EXPORT-01** the exported script contains every edited value of a fixture draft (HT12); **AC-EXPORT-02** failed and skipped rows are in the CSV with their reasons; **AC-EXPORT-03** no server path appears in any export UI; **AC-EXPORT-04** the `record_hash` in `export.hashes` of the exported `record.json` equals the Record page hash (the shipped file is not the sealed document byte for byte: where the export redacted fields, `export.hashes.redacted_fields` lists them). [E2E]

---

## 7. Engines and tools, Doctor, Notices, Settings, lists, Examples

### 7.1 `ENGINES` (`/engines`, `/engines/:id`)

Header: `features/engines-manager`, M1, flag `install_api`. The Component Manager the plan promises, in the person's words ("Engines and tools"). Cards grouped **Core, Docking and prediction engines, Preparation tools, Compute locations** (SSH, SLURM, containers: listed as `Coming later`), **Extras** (Example data, report, pocket scan).

```
 +-- [GN] GNINA ------------------------------------------------- Installed - 1.3.3 - 2.0 GB + 3.5 GB GPU libraries --+
 |  Docks and re-scores with a neural network.                         Self-test passed 2 min ago (4.1 s on your GPU)   |
 |  Needed by: nothing else.   Needs: GPU libraries (cuda-dnn).        Limits: not reached; GPU memory use under 1 GB    |
 |  [ Run self-test ]  [ Update ]  [ Repair ]  [ Remove ]                                                                |
 +-----------------------------------------------------------------------------------------------------------------------+
```

| State | Chip | Primary action | Secondary |
|---|---|---|---|
| Installed and verified | `Ready` + time since the last self-test | Run self-test | Update, Remove |
| Installed, check stale (no self-test on record yet, older than 7 days, or run on another graphics card) | `Check again` | Run self-test | |
| Installed, starts, and has no self-test at all (today Vina-GPU) | `No self-test` (a neutral chip, not the amber of a check that waits) | none | |
| Installed but broken | `Needs repair` + decoded cause (`E_LIB_MISSING`, `E_DRIVER_TOO_OLD`, ...) | Repair (or the System step card) | Remove, Copy report |
| Built for another machine (S42) | `Needs rebuild` | Rebuild for this computer | |
| Not installed | `Not installed` + size and time at this speed (an engine that has never run here shows `Not verified` and no time: CellGemma reads `Not installed` with `19 GB` to download and `22 GB` on disk, from its manifest, until it is installed) | Install | See the plan |
| Not available here | `Not available here` + the reason in words | Why? | `Use another computer` (later) |
| Update available | `Update` + what changes | Update | Skip |
| Installing | progress + the Install pill | Watch | Pause, Stop |

**Detail page.** What it is in one paragraph and its plain-language "how it treats protein and molecule" sentences (the same as the engine card); size on disk; version and pinned source with checksum; last install log; **probed limits with date and `Check limits again`** (57 free bonds and 256 atoms for the AutoDock-GPU build here, as measured values, never literals); self-test history; devices it can use; licence and citation text (shown in exports so people cite the tools); "Who needs it". An engine whose limits are of one kind only says so and never prints a zero for the other: Boltz-2 has a limit in atoms and none in free bonds (`Limits: {atoms}; no free-bond limit is known, checked {date}`), and the other way round it reads `Limits: {torsions}; no atom limit is known, checked {date}`; a limit with no recorded date reads `(date not recorded)`.
An engine that has no self-test (today Vina-GPU) can only say that it starts, and its state stays `check_again` (the server's one rule, 2.2): the card on the list and on its page reads `No self-test` in a neutral chip, its facts line says `This engine has no self-test.`, and it offers neither **Run self-test** nor **Check again**, which could do nothing for it (the page knows from `engines[].has_selftest` of `GET /api/status`; an engine that has a self-test, or a status that says nothing about it, reads as before: `Check again` and `Not tested on this computer yet`). Its Doctor row reads `{engine} starts` with the detail `{engine} has no self-test yet.`, and the API answers `not_run` to a request for one and records nothing. The top bar's amber dot and the Needs attention items (2.5) leave such an engine out for the same reason.
A self-test, a Doctor check or a limits check that fails on the server ends as a job with the status `failed` and the error the server wrote on it; the list and the page show it in an error panel with its four parts and its fixes (`The self-test of {engine} did not finish`), and so does the **See the plan** dialog for a preview that failed, so a failure is never a card that says nothing. A removal or a repair whose job fails, is stopped or cannot be followed any more keeps its dialog open with the same error panel; it closes only when the job finished.
**Remove** shows what is removed, what stays (`Your screens, molecule sets and maps are kept.`) and dependants (`GNINA needs the GPU libraries; remove them too?`). A part that a running screen uses (its engines, what they need, and the preparation tools every screen starts with) cannot be removed, repaired or rebuilt: the preview lists those screens (`running_screens`) and the action is refused with 409 `E_RUN_ACTIVE` (`{part} is in use`, `{screen} is running with it.`); an installation that is running refuses them with `E_LOCKED`.
**Storage card:** a stacked bar of Software, Caches (downloads, uv, conda **inside the prefix**), Maps cache, Molecule sets, Proteins, Screens, Logs and Exports, each with a size and, for Caches, Maps cache and Logs, the safe actions the server offers: `Clear Ligandry's own download cache`, `Clear the package tool caches inside the install folder`, `Remove scoring maps unused for 30 days`, `Remove old install logs`. Every action previews exactly what goes (`Free this space`, then `Free {size}`). A map counts as used on the day a screen found it in the cache, so `unused` means not looked up for 30 days. What something running is using is not offered: no cache while an installation runs or is paused, no maps while a screen runs (a request for one is refused with 422). Nothing is deleted automatically, and caches Ligandry did not create are never offered (I-11). Screens, molecule sets and proteins are deleted from their own lists (7.5).
**Updates and setups:** `Check for updates` is manual (no background phoning home); pinned versions with changelog lines; **Save my setup** writes `components.lock` as a JSON file (the file that Setup's Review saves under the same name); **Restore a setup** reads that file, shows the plan it makes (`This is what restoring the setup would install. Nothing starts until you press the button.`) and installs only after the confirm, and a refusal (another installation is running, the plan changed) is shown in the dialog, which stays open; **Prepare for another computer** builds an offline bundle (capability `offline_bundle`, false in this version: the button is disabled with `Not available yet in this version`).

States: *loading* (card skeletons), *error* (`Ligandry could not read the installed parts.` with Doctor), the card states of the table above. Keyboard: cards are in tab order with their actions as buttons; `Enter` on a state chip opens its details. Acceptance: **AC-ENGINES-01** a component whose self-test fails shows `Needs repair` with the decoded cause, never `Installed`; **AC-ENGINES-02** the displayed limits equal the probe result and carry a date; **AC-ENGINES-03** Remove never touches the data folder (S39); **AC-ENGINES-04** no cache outside the prefix is offered for deletion. [E2E, `HF06`, `HF08`, `HF13`]

### 7.2 `DOCTOR` (`/doctor`)

Header: `features/doctor`, M1. One page, one button: **Check everything**. It runs preflight, each engine's self-test (real, 1 to 4 s each), the install-record check and, once it exists, an end-to-end **test screen** (the Example in miniature; not in this version), and returns a report grouped like the Setup Check.

```
 Doctor                                                            Last full check: today 12:04   [ Check everything ]
  ok  This computer       Ubuntu 24.04, WSL2, 20 GB memory, 444 GB free
  ok  Graphics card       RTX 5070 Laptop, driver 592.02 (CUDA 13.1), 6.9 GB free
  ok  AutoDock-GPU        docked a test molecule in 0.8 s; limits 57 free bonds / 256 atoms (checked just now)
  !!  GNINA               cannot start: missing library libcudnn.so.9 -> provided by "GPU libraries (cuda-dnn)"   [ Repair ]
  ok  Preparation tools   prepared 2 test molecules
  ok  Install record      consistent
  [ Run a test screen ]   [ Copy support report ]   [ Show raw results ]
```

The **support report** is plain text with the home path replaced by `~`, no tokens, versions, detected hardware, preflight results and the last 40 lines of each failing step; **a preview of the exact text is shown before it can be copied**; nothing is ever sent anywhere. `Why can't I use X?` from the palette opens the Doctor row for X. **Run a test screen** is disabled with its reason, `Not available yet in this version: the Example runs from the Examples page.`, and an **Open Examples** link; the server's report ends with a `note` row (`The Example in miniature`) that never changes the verdict. A last group, **In this browser**, is measured by the page, not the server: **Check 3D in this browser** draws a test structure on a canvas that is not shown, times each frame and reports `Works, {ms} ms per frame on {renderer}.`, a software-rendering or slow-frame heads-up, or `WebGL 2 is not available. The 3D view shows its numeric twin instead.` (`Measured here, in this browser, from a test drawing. Nothing is sent anywhere.`). States: *idle*, *running* (rows appear as checks finish), *done*, *a check failed* (the row with its fix). Keyboard: `Ctrl+Enter` runs **Check everything**; rows are a list. Acceptance: **AC-DOCTOR-01** a `HF06` host shows GNINA failing with the library named and a Repair button; **AC-DOCTOR-02** the report preview equals the copied text. [E2E]

### 7.3 Notices centre

The bell collects the things that need attention and outlive a page, and they are the items of the Needs attention strip of Home (2.5), all of them: the bell reads `GET /api/home/attention` (every notice that is not snoozed, most pressing first, the one Home's card is about included), while Home's strip shows at most three and says `and N more`. The number on the bell is the length of the list under it, and it is the `attention` count of `GET /api/status`, so the badge and the list cannot disagree. They are a build for another machine (a changed GPU or system), an engine that cannot start or failed its self-test, a low data disk, an engine whose self-test is stale, a draft that waits for Decisions and a screen that stopped when Ligandry stopped; an interrupted or a running install is not an item (it is Home's card and the Install pill). Each notice has a code, plain text, a fix button, `Resolves itself when the check passes`, and either **Snooze for 7 days** or, when it is blocking, `Cannot be snoozed`; a snoozed notice is left out until its date. The popover lists every item and scrolls inside the room the window has (at most 32 rem tall); the bell asks for the list again whenever the count in the status poll changes and after a snooze or **Reset snoozed notices** (7.4), and it never reads Home's document.
This is the only persistent surface for errors and warnings; toasts are for transient success only.
States: *empty* (`Nothing needs your attention.`), *list*, *snoozed*. Keyboard: the bell opens a popover list; items are buttons with their fix actions; `Esc` closes it. Acceptance: **AC-NOTICES-01** a notice resolves itself when its check passes, and a blocking notice has no dismiss control. [E2E]

### 7.4 `SETTINGS` (`/settings/:section`)

Header: `features/settings`, M1. Every setting is read from and written to `GET/PUT /api/settings` (secrets write-only). Nothing in Settings is a scientific default.

| Section | Control (default) | Microcopy and rules |
|---|---|---|
| **Appearance** | Theme: Auto / Dark / Light (Auto) | `Auto follows your browser. Dark when it gives no preference.` |
| | Layout: Guided / Workbench (Guided) | `Guided shows one question at a time with notes. Workbench shows more at once.` |
| | Home shows: Next step / Bridge (Next step) | Bridge only with Workbench |
| | Density: Comfortable / Compact | |
| | Motion: Auto / Reduce (Auto) | overrides the system in either direction |
| | Text size 85 to 150 percent (100) | scales rem |
| | Patterns as well as colours (off) | adds texture to chart fills |
| | More contrast (off) | raises borders to `--line-input` and tertiary text to secondary |
| | Single-key shortcuts (on) | `Turn off if they get in the way of your screen reader or voice control.` |
| **Computer** | GPUs to use (all detected, with names and free memory) | `Detect again`; shows the detected value and its source (`from nvidia-smi`, `from /proc/meminfo`), never an assumed machine. The choice sets the `allowed` flag of each card in `GET /api/devices` (not `GET /api/system`); no engine reads it yet |
| | CPU thread limit (cores minus one) | a whole number from 1 up, at most the detected threads on the page; it is stored and shown but nothing reads it (`not_applied`): the control is disabled with the server's sentence, `This version does not use it yet: Ligandry chooses how many threads to use.`, and shows no default, `Changed` or `Reset` |
| **Storage** | Install folder (read-only path, Copy); data folder (change applies to new screens; existing ones move only on request); cache location; folders Ligandry may read for uploads | the storage bar of 7.1 |
| **Network** | Proxy URL and no-proxy list; certificate file; mirrors (GitHub downloads, Python packages, conda channel); optional GitHub token; **Test connection** (each host with its time); **Work offline** switch | `Work offline` disables internet features proactively with a reason on each, and the server refuses with 409 `E_OFFLINE`, before anything is sent, a request of its own that would contact a host while it is on. The proxy URL must be an `http://` or `https://` address (anything else is refused with 422 and the text is not echoed); a password in it is write-only, and the document returns the address without it and says whether one is set. The proxy, the no-proxy list, the certificate file and Work offline apply to the update check, to the fetches from the PDB, AlphaFold DB and PubChem and to the installer: its downloads and probes go through the proxy and the certificate file, the programs it starts (uv, micromamba, git, curl) read them as the standard environment variables, and with Work offline on a step that needs a download fails with `E_OFFLINE` before any request is made (a file already in the cache and verified needs none). The mirrors are stored and shown as disabled fields, each with `This version does not use it yet: downloads come from the original hosts.`: the installer does not read them |
| **Privacy** | the only features that send anything off this computer, each with a switch and the exact thing sent: PDB fetch (the 4-character PDB id or the AlphaFold DB accession you typed; on), compound lookup (the compound name, CAS number or CID you typed, to PubChem; on), the Boltz-2 alignment server (your protein's sequence; **off** until chosen per screen), update checks (installed version numbers; manual), model downloads (nothing identifying; needed to install), the **connectivity check** (one `HEAD` request to each download host named in the component manifests, at most once a minute while the interface is open and once per Setup check, plus a ranged download of at most 2 MB from one host during Setup to measure speed; nothing but the request itself is sent; off while "Work offline" is on) | `Ligandry sends nothing unless you use one of these.` No analytics, no crash reporting. The server holds the list (`privacy.sends` of the settings document, one line per feature) and enforces the two switches that stop a request itself: with PDB fetch or compound lookup off, or with Work offline on, the server refuses the request with 409 `E_OFFLINE` before anything is sent, whoever asked (the page, a script, the CLI); the PDB fetch refusal offers `Upload the file instead`. The switches of the alignment server and of model downloads are stored and shown but read by nothing (`not_applied`): each is disabled with the server's sentence (`This version does not use it yet: each screen asks before it sends a protein sequence.`; `This version does not use it yet: a download does not wait for this switch.`), because the per-screen Decision decides whether a sequence is sent and a component download does not wait for its switch |
| **Policies** | named Policies (none by default): class, answer, name | only the classes allowed in 2.8; each lists where it was used; deleting one never changes a finished screen's Record |
| **Advanced** | Expert controls (off); Allow other computers to connect (off); Port (8000); Run Ligandry in the background at login (off; a user-level service; WSL needs systemd [I]; it is stored and nothing reads it (`not_applied`): the switch is disabled with `This version does not use it yet: it installs no background service.`); Log detail (Normal or Verbose; Normal); **Reset snoozed notices** (there are no hints or tips to reset, 1.5: what it resets are the notices snoozed for 7 days; it calls `DELETE /api/home/attention/snoozes`, says in a toast how many came back (`{count} snoozed notice is back.` / `{count} snoozed notices are back.`) or `No notice was snoozed.`, and asks again for Home's strip, the bell's list and the status count; a refusal is an error panel under the button); **Quit and sign out** | enabling LAN access shows the token once and warns `Anyone on your network who has this token can run programs on this computer through Ligandry.` LAN access and Port are read when the server starts, and both say `Takes effect the next time Ligandry starts.` Log detail is read then too: Normal keeps in `server.log` only the requests that failed (status 400 and above), Verbose keeps every request; the file is readable by its owner only, and at a start after it passed 5 MB a new one begins and three older ones are kept. **Quit and sign out** asks `Quit Ligandry?` (`This window signs out and the server stops. Screens that are running are stopped and can be resumed later.`); the server ends their engine processes first, as the Stop button does |
| **About** | versions, licences (generated from the lock file), engine citations | no documentation link |

**One pattern on every page (2026-11-21).** Each setting has the anatomy of 4.4: its **default as the server states it** (`GET /api/defaults`, API_CONTRACT 4.25: the value with its unit and the server's reason; `every graphics card`, `none set`, `Normal` rather than a bare value), a **Changed** marker when the value differs, and **Reset**, which is
`PUT /api/settings` with `null` for that leaf (RFC 7396: the server removes the stored value and the default applies again; the page never sends the default's value). A reset can be put back with **`Restore {previous}`**. The top of each page says `N settings differ from the defaults` with **`Reset these settings to the defaults`** (one request that nulls every leaf that differs), or `Every setting on this page is at its default.`; while the defaults are not here it says why and offers no Reset. Numbers (CPU thread limit, port) are checked as they are typed against the server's range (4.8) and are written only when they pass. The LAN token is still shown once, and a Reset of the setting takes it off the screen. Labels that use a glossary term carry its help button (Install folder, the alignment server). Appearance applies at once and sends `null` for a reset leaf only once the interface has read the server's record, so a first paint never overwrites it. A control whose backend is not in this version stays disabled with its reason (0.6): the server says which settings these are (`not_applied` in the settings document, API_CONTRACT 4.23: the CPU thread limit, the four mirrors (the page has a field for three of them, GitHub downloads, Python packages and the conda channel; the fourth, `python`, is in the document and has no field), the alignment-server switch, the model-download switch and the background-at-login switch today), and the page prints the server's sentence beside the control, shows no default, `Changed` or `Reset` for it, counts it nowhere in `N settings differ from the defaults`, and never writes it, not even through the page's one Reset. A server that sends no list leaves every control live.

States: *loading*, *saving* (`Saved` in a polite live region), *error* (a write the server refuses or cannot carry out snaps the control back to the stored value and shows an error panel with the four parts of 2.9 at the top of the page, so a switch never silently does nothing; the next write that works clears it). Keyboard: the sections are links in a list; controls are standard form controls; `Ctrl+Enter` is not bound. Acceptance: **AC-SETTINGS-01** a theme or layout change applies without a reload and persists on the server; **AC-SETTINGS-02** enabling LAN access shows the token once and the warning; **AC-SETTINGS-03** the Privacy section lists every feature that contacts a host and the exact thing sent. [E2E]

### 7.5 List pages

**`SCREENS`** (`/screens`): a table, drafts first, then the screens newest first. A draft is marked `Draft` once, in the status column, with the `Decisions` pill beside it when some wait: there is no tag beside the name, and a draft never wears the `Queued` pill, which is for a screen that waits for an engine (a draft waits for the person). Columns: name, status, target, molecules, engines, started, duration, flags count, Record hash (`not sealed yet` for a draft). Search (`/`) by name and a status filter (All, Drafts, Running, Finished); `Showing {shown} of {total}` above the table. Each row has **Delete** (a screen) or **Discard** (a draft that has not started). **Delete** is disabled with `Stop it first.` while the screen is queued, running or paused; otherwise a dialog `Delete {name}?` reads what it frees from `DELETE /api/runs/{id}?preview=1` (`Delete 1 screen and {size}? Molecule sets and targets they used are kept.`, `Its results, files and Record are removed. This cannot be undone.`) and its button names the consequence, **Delete this screen permanently** (toast `Screen deleted.`). **Discard** asks `Discard {name}?` (`The draft and the choices made in it are removed. The target and the molecule set it uses are kept.`, **Discard this draft**, toast `Draft discarded.`). A delete or a discard refreshes the target and molecule-set lists, whose `Used by` no longer counts the screen. Tags, star, rename, bulk selection, export and **Duplicate with changes** are not in this list yet (a screen's own page has the follow-ups, 6.9). Empty: `No screens yet.` with **Run the Example** and **New screen**, shown only after both the screens and the drafts have loaded; a failed load shows the error panel, whose **Try again** asks again for whatever failed, and never the empty sentence.
**`TARGETS`** (`/targets`, `/targets/:id`): prepared proteins with the report, what was changed (the waters sentence follows the saved choice: removed, kept, or only the waters you selected are kept; each hetero group says `kept`, `removed` or `your choice is open`), hash, pockets saved, `Used by` screens, and `Download the prepared protein`; **Start screen with this protein**. **Delete target** is disabled while a screen uses the target (`Used by {count} screens; delete those screens first.` with an **Open Screens** link; the server refuses too, 409 `REFERENCED`, and names the screens). Otherwise a dialog `Delete {name}?` says `This permanently removes the protein file ({size}), its cleaned and prepared copies and everything saved with it. It cannot be undone.`, how many saved pockets go with it and which drafts use it and will need another target (a draft does not block the delete: its Plan then blocks with `The protein no longer exists.` until another target is chosen, `docs/API_CONTRACT.md` 5.10), and its button is **Delete this target permanently** (toast `Target deleted.`).
**`MOLECULES`** (`/molecules`, `/molecules/:id`): molecule sets with the intake funnel, descriptors, the flexibility audit summary, controls, `Used by`. **Delete set** follows the same rule and dialog (`This permanently removes the set, the files you uploaded and their pictures. It cannot be undone.`, `{count} molecules go with it.`, the drafts that use it, whose Plan then blocks with `The molecule set no longer exists.`, **Delete this set permanently**, toast `Molecule set deleted.`). The search box on a set's page is asked of the server when the typing pauses and covers the whole set, not only the first hundred molecules the page loads; no match reads `No molecule in this set matches “{text}”.`
**`CAMPAIGNS`** (`/campaigns`, `/campaigns/new`, `/campaigns/:id`; the rail's `Campaigns`): `Campaign matrices`, `Multi-treatment × multi-engine × multi-seed screens with engine applicability disclosure and replicate aggregation.` A campaign has a status of its own, drawn in these words: `Queued`, `Running`, `Done`, `Failed`, `Partly finished` (some of its screens finished and none is running, so one stopped, was interrupted or failed), `Stopped` and `Interrupted`; a status the page does not know is shown as the server wrote it, never as `Running`, and while a campaign is queued or running the list and the page read again every 5 s. `New campaign matrix` on a screen's Results page starts one. Creating a campaign runs the start gate of a screen first: a molecule set with an open Decision (a supplied PDBQT with no free bond, say) is refused with 409 `DECISIONS_OPEN` unless the request carries `decisions` that answer it, which this page cannot send yet.
**`RESCORE`** (`/screens/:id/rescore`): `Rescore saved pose`, `Score a docked pose with GNINA --score_only across water treatments.` **`PROTONATION`** (`/protonation`): the solution-state calculation of 4.5, which saves selected states to a new molecule set.
**`CABS`** (`/cabs`, `/cabs/new`, `/cabs/:studyId`; the rail's `CABS-flex`; flags `cabs_flex`, `cabs_peptide`, `cabs_dock`; API_CONTRACT 10A): CABS-flex 3 (Nithin et al., *Bioinformatics* 2026) simulates how a protein moves, models a free peptide and docks a flexible peptide, as a **study** that is not a screen and has no molecule set. *The studio* (`See how a protein moves`) offers the three workflows (`Protein flexibility`, `Peptide model`, `Peptide docking`, each with what it gives and what it needs) and lists the studies with a filter by kind and by how they ended and, for each, the time that was expected beside the time it took. *Not installed* (`CABS-flex is not installed`) shows what the component is (CPU only, installs into Ligandry's own folder, runs offline) and its install fix; on the hosted workstation it says the operator installs optional components; *installed but broken* names the reason. *New study*: the kind, then `Input` (a target and its protein chains; a peptide sequence with optional secondary structure), `Sampling` (a preset, `Quick`, `Standard` or `Thorough`, and every number behind it as an optional override, the restraint mode, restraints, a binding-site hint for docking), and beside it the card `Before you start` with the estimate of API_CONTRACT 8.18 updating as the form changes. **Nothing limits what may be asked for**; a very long study is allowed and says so in the card's heads-up. Cyclic peptides and disulfide bonds are disabled with the reason (they need MODELLER, which is licensed separately). *Running*: the stages in order (`Reading the structure`, `Preparing the engine`, `Sampling conformations`, `Selecting models`, `Rebuilding all atoms`, `Analysing the ensemble`), each with its expected time, the overall progress with the time left, `Stop the study`, and the simulation log. *Study* (tabs `Overview`, `Flexibility`, `Ensemble`, `Contacts`, `Files`, `Provenance`, and for a docking `Interface` and `Landscape`): the numbers of the study as tiles; the structure in the 3D viewer coloured by the fluctuation (RMSF, from the quiet end to the loud end) or by chain, with the models drawn together; the fluctuation of each residue as a profile with the secondary structure of the input beneath it and the most mobile stretches named; the contact map (which residue pairs touch in how many models, and which of them touch in the input); for a docking the receptor residues the peptide keeps touching and the **binding landscape** (the interaction energy of every snapshot against the distance of its peptide to the top model, the numbered models on it, and the headline `of the 100 lowest-energy snapshots, n are within 3 Å of the top model`); the files (every model, the ensemble, the input coloured by RMSF, the table, the saved trajectory); and the provenance (versions, the settings that ran, the command, the timings, what to cite). `Use model n as a target` makes a model a target of its own, with the boxes saved on the original. Rules: distances are in ångström; the B-factor of a model is its RMSF; the landscape's energy is CABS-flex's own unit and the page says it is not kcal/mol and not another engine's score; a docking study never claims an affinity; a failed study shows CABS-flex's own last words. A target's page carries the **`Motion` card**: the studies of that protein with their headline numbers and `Study its motion`; a target made from a model says `From CABS-flex study {name}, model {n}` with a link back. Acceptance: **AC-CABS-01** the card of a new study shows the estimate before anything runs and changes with the sampling [E2E]; **AC-CABS-02** a study of a protein the target does not have is refused naming the field [API test]; **AC-CABS-03** the landscape never labels its energy as kcal/mol [C]; **AC-CABS-04** with the component absent the studio shows the install fix and no control is hidden or faked [E2E].
**`SUBMISSIONS` and `OPERATOR`** (`/submissions`, `/operator`; hosted builds only: a local build has neither route, no rail entry and makes no gateway request; API in `apps/pilot/README.md`): on the shared workstation a job that starts a computation (a screen, a CABS-flex study, the short example) waits for an operator before it starts. *My submissions* lists what the person sent, `Open` or `All`: for each the state as a word and a shape (`Waiting for approval`, `Approved`, `Starting`, `Started`, `Rejected`, `Cancelled`, `Failed`; a started job that the operator stopped reads `Stopped`, never as a failure), where it stands in the queue and how long the jobs ahead would hold the workstation, its estimate (`Show what it would take`), the operator's note when it was rejected, the error when it failed to start, `Cancel the submission` while it waits and a link to the run or the study once it started. The person never sees the operator's prices. *Operator's page* (an account with the staff flag): above the queue, the state of the workstation (the card and its memory and load, the processor, free memory and disk, the queue and the time it holds, accounts in use); then `The queue`, each job as one card whose first line is its cost: **time** as a range with how sure it is, **GPU** and its memory or `Not used`, **CPU** threads and core-hours, **memory**, **disk**, **energy** and **cost** (the money, with what was added up, or `Not priced`), with the owner, how long it has waited, what is ahead of it, heads-ups, and the stages and hardware on request. `Approve` opens a confirmation that repeats the numbers, an optional **time limit in minutes** (the job is stopped at it; empty means none) and a note for the owner; `Reject` takes an optional note; `Stop` ends a job that has started; `J` and `K` move, `A` approves and `R` rejects. Below the queue, `Running` and the history with who decided what and when. Acceptance: **AC-HOSTED-01** a person who is not an operator never sees or reaches the operator's page (403 from the gateway, not-found in the interface) [E2E, API test]; **AC-HOSTED-02** an approved job runs exactly the request that was sent [API test]; **AC-HOSTED-03** the estimate the operator reads is the one the person's own process made when the job was sent, priced at the prices of today [API test].
A list that is longer than the page loads (5,000 rows; 2,000 for the Problems, Receipts and Compare tables) says so: `Showing the first {shown} of {total}. The rest is not loaded here, and a search looks only at these.`
States: *loading*, *empty* (one sentence and one action, only after a successful load), *no matches*, *error*. Keyboard: the lists follow the ARIA grid pattern; `/` focuses the search. Acceptance: **AC-LISTS-01** deleting a target referenced by a screen is refused with the screen names; **AC-LISTS-02** drafts appear first and are marked; **AC-LISTS-03** keyboard grid navigation works on each list. [E2E]

### 7.6 `EXAMPLES` (`/examples`)

A real run on real engines, labelled **Example** in its header, its Sentence and its Record, never a simulation (the previous interface's "demo" was a scripted animation inside the real monitor [N]). **Content needs owner decisions (OD7)**:

| Item | Requirement | Open point |
|---|---|---|
| Protein | trypanothione reductase `tr.pdb` (chains A and B, 14,938 atoms, no HETATM [N]) with the thesis box centre (58.99, 58.47, 49.19) and size 30 × 26.25 × 26.25 Å, as a named pocket | provenance and sharing; receptor preparation time for a 15,000-atom protein was never measured [N]. Review 2026-10-14: `tr.pdb` is not in the repository (`tests/data/` holds the 81-atom `receptor_fragment`, a cofactor fixture and a prepared benznidazole), the `sample-data` manifest has no install steps and `download_mb = 0`, so today the Example has no protein to ship; OD7 decides whether the file travels in the wheel (`copy_bundled`) or is downloaded with a pinned sha256 |
| Molecules | five drug-like molecules with correct SMILES plus one control | the previous interface's "drug" SMILES are mislabelled [N]; a corrected, RDKit-checked set is needed |
| Engine | whatever is installed: AutoDock-GPU (about 0.25 to 0.6 s per small molecule at 5 runs [N]) and GNINA if present (5 to 12 s per molecule [N]) | target total under 90 s; the number is printed only after it is measured on two machines |
| **Rehearsal set "When something is off"** | molecules that trigger each Decision card: a 15-mer peptide (62 free bonds, over the limit); muscone (a large ring opened by Meeko: `TORSDOF` 0 but 14 `BRANCH`; GNINA keeps the ring fixed); adamantane (no bond can rotate); a PDBQT with 0 free bonds made by a rigid converter option; a malformed SMILES; a 99-mer; a halogenated molecule | fixtures are those of 5.12; the owner supplies structures |
| Cofactor fixture | a protein with FAD and NDP to trigger the `hetero_group` Decision (TR has none) | the owner supplies it |

States: *no engine installed* (`Set up Ligandry first.` with the Setup action), *ready* (the two cards), *running* (links to Live). Keyboard: the two cards are buttons in tab order. The Example's duration is shown only once measured here: `About {duration} on this computer.` Acceptance: **AC-EXAMPLES-01** the Example Record says `Example` and was produced by the same code path as any screen; **AC-EXAMPLES-02** each rehearsal molecule raises exactly its Decision card. [E2E, real engines tier]

---

## 8. Design system

### 8.1 Character

Name: **Spectral bench** (v2 of the tokens; v1 was "Graphite and signal"). A "lab instrument with a point of view": ink-indigo surfaces in the dark theme and warm vellum paper in the light one, 1 px hairlines, a graticule across the head of each page, mono capitals for legends, tabular numerals with dimmed units, and a serif display face for titles and the big numerals. Colour still *means* something. It is reserved for five jobs: **engine identity** (marks only), **status** (shape plus word), **selection and focus**, **data encodings** in charts (always labelled), and **the brand signature**, the five-line *spectrum band* (the five engine hues in a fixed order as a 1 to 2 px rule: the top-bar hairline, the mark's ring, the Home rule, the active rail item, the primary button's hover line). The band is never data, never an isolated engine colour, never wider than a rule, and in forced colours and print it is plain ink.
The primary action is a high-contrast neutral fill (`--ink-1` on `--bg-canvas`, 16.9:1 dark, 14.8:1 light [V]); there is no single brand hue, so no brand colour can be mistaken for an engine or a state. Dark-first with an equal, designed light theme (not an inversion). **One lamp lights the bench**, up and to the left, the same that is the key light of the 3D stage (`KEY` in `shared/viewer/gpu/light.ts`; a test keeps the stylesheet's `--lamp-x` and `--lamp-y` equal to it): a surface that stands over the bench (a panel, a key, a menu) throws a shadow down and to the right in proportion to its height `--h`, a surface cut into it (a well, a groove, a control, a skeleton) is shaded along its upper left edge in proportion to its depth `--d`, and an edge that faces the lamp catches it (`--lit`). The numbers are in `apps/web/src/styles/optics.css` and in the tokens `lit, side, turned, cast, contact, near, far, pool, groove, sheet` of each theme, which are calibrated for the ink indigo and the vellum separately. A grain a few 255ths deep (`materials.css`, generated by `scripts/gen-materials.mjs`) goes over the soft light so that it shows no steps. Gradients and glass are allowed on overlays (command palette, drawers, popovers), as the lit edge and the pool of light of a plate, as the spectrum band and as the contour art of the Home card (stacked sheets, each lit along its upper left edge); never behind data text and never in a data colour: a bar, a dot or a line is its colour, solid, with at most a lit top edge. All of it is off under forced colours, More contrast and print, which draw flat surfaces with a hairline.
A distinct identity: the wordmark in the display face beside the mark (a ring held in an open bracket, the ligand in the pocket, ringed by the spectrum band), procedural contour lines (an invented "energy landscape", decoration only, `aria-hidden`) on the Home card, reticle corner brackets on stages, three line illustrations for empty states (no target, no molecules, no results), and no marketing page. Every identity device has a static twin under reduced motion and drops out in forced colours.

### 8.2 Tokens (the contract)

Tokens are authored once in `apps/web/tokens/tokens.json` (owner W2) and generated into `src/styles/tokens.css` and `src/shared/theme/tokens.ts` (8.14). Dark is the default when the browser expresses no preference; light follows the browser unless the user chose dark; `[data-theme]` wins over the browser in both directions.

```css
:root {                                         /* dark: default ("ink indigo") */
  color-scheme: dark;
  /* surfaces */
  --bg-canvas:#0a0c14;  --bg-1:#10131d;  --bg-2:#171b28;  --bg-3:#1f2434;  --bg-inset:#080a11;
  /* lines: --line-1 and --line-2 are decorative; --line-input is the 3:1 control border */
  --line-1:#252a3b;     --line-2:#394057;  --line-input:#6e7792;
  /* ink */
  --ink-1:#eceef7;      --ink-2:#b8bed2;   --ink-3:#939bb4;    --ink-disabled:#5f6680;
  --focus:#eceef7;
  /* interaction overlays */
  --hover:rgba(236,238,247,.06);  --press:rgba(236,238,247,.10);  --scrim:rgba(5,6,12,.66);  --glass:rgba(23,27,40,.90);
  /* identity: the top sheen of a panel, the graticule lines, the soft glow of the mark (decoration only) */
  --sheen:rgba(236,238,247,.055);  --grid-minor:rgba(147,155,180,.07);  --grid-major:rgba(147,155,180,.13);  --glow:rgba(150,165,255,.20);
  /* state marks (shapes, borders) and their text variants */
  --ok:#0ca30c;  --warn:#fab219;  --serious:#ec835a;  --crit:#d03b3b;
  --ok-text:#3fc23f;  --warn-text:#fab219;  --serious-text:#ec835a;  --crit-text:#ef6b6b;
  /* engine accents: marks only, on --bg-1 and --bg-2 */
  --eng-ad:#236cb9;  --eng-gn:#1ca198;  --eng-vg:#a075e0;  --eng-b2:#a24d80;  --eng-db:#b76417;
  /* the spectrum band: the five engine hues in hue order, interpolated in OKLab (a signature, never data) */
  --spectrum:linear-gradient(to right in oklab, var(--eng-gn), var(--eng-ad), var(--eng-vg), var(--eng-b2), var(--eng-db));
  /* data ramps */
  --seq-1:#cde2fb; --seq-2:#9ec5f4; --seq-3:#6da7ec; --seq-4:#3987e5; --seq-5:#256abf; --seq-6:#184f95; --seq-7:#0d366b;
  --div-neg:#3987e5;  --div-mid:#343849;  --div-pos:#e66767;
  /* bonds (no hue) */
  --bond-free:var(--ink-1);  --bond-frozen:var(--ink-3);  --bond-cut:var(--ink-2);  --bond-user:var(--ink-3);
  /* shadows: dark uses lighter surfaces plus hairlines; panels get the sheen and a soft drop, overlays the ring */
  --shadow-panel:inset 0 1px 0 var(--sheen), 0 14px 30px -20px rgba(2,3,8,.75);
  --shadow-pop:0 8px 24px rgba(2,3,8,.55), 0 0 0 1px var(--line-2);
  --shadow-modal:0 20px 56px rgba(2,3,8,.62), 0 0 0 1px var(--line-2);
}
@media (prefers-color-scheme: light) {
  :root:not([data-theme="dark"]) { /* the light block below */ }
}
:root[data-theme="light"] {                     /* "vellum" */
  color-scheme: light;
  --bg-canvas:#eeebe3;  --bg-1:#faf8f3;  --bg-2:#f4f1ea;  --bg-3:#e8e4da;  --bg-inset:#ebe7de;
  --line-1:#ddd8cb;     --line-2:#c4beaf;  --line-input:#7a7466;
  --ink-1:#15172a;      --ink-2:#434762;   --ink-3:#585c76;    --ink-disabled:#9a9aa8;
  --focus:#15172a;
  --hover:rgba(21,23,42,.05);  --press:rgba(21,23,42,.09);  --scrim:rgba(21,23,42,.42);  --glass:rgba(250,248,243,.90);
  --sheen:rgba(255,255,255,.75);  --grid-minor:rgba(21,23,42,.045);  --grid-major:rgba(21,23,42,.085);  --glow:rgba(60,70,160,.12);
  --ok:#0ca30c;  --warn:#fab219;  --serious:#ec835a;  --crit:#d03b3b;
  --ok-text:#006300;  --warn-text:#7a5200;  --serious-text:#9d3f17;  --crit-text:#b02a2a;
  --eng-ad:#265c98;  --eng-gn:#008c84;  --eng-vg:#8b6cbc;  --eng-b2:#853d68;  --eng-db:#b65c00;
  --seq-1:#cde2fb; --seq-2:#9ec5f4; --seq-3:#6da7ec; --seq-4:#3987e5; --seq-5:#256abf; --seq-6:#184f95; --seq-7:#0d366b;
  --div-neg:#256abf;  --div-mid:#efebe2;  --div-pos:#e34948;
  --shadow-panel:inset 0 1px 0 var(--sheen), 0 12px 26px -20px rgba(21,23,42,.30);
  --shadow-pop:0 8px 24px rgba(21,23,42,.14), 0 1px 3px rgba(21,23,42,.10);
  --shadow-modal:0 20px 56px rgba(21,23,42,.22), 0 2px 6px rgba(21,23,42,.12);
}
/* The build emits the light block once and references it from both the media query and [data-theme="light"].
   The explicit dark scope [data-theme="dark"] repeats the :root values so a user choice wins over an OS-light setting. */
```

`--ink-disabled` is exempt from contrast (disabled controls MUST also state their reason in text). Diverging arms are interpolated in OKLab to seven steps at build time; the interpolation is not validated and every heat cell carries a numeric label.

**Measured contrast (WCAG relative luminance, computed for this specification [V]).**

| Pair | Dark: canvas / bg-1 / bg-2 / bg-3 | Light: canvas / bg-1 / bg-2 / bg-3 |
|---|---|---|
| `--ink-1` text | 16.86 / 16.01 / 14.82 / 13.34 | 14.84 / 16.66 / 15.67 / 13.92 |
| `--ink-2` text | 10.54 / 10.00 / 9.26 / 8.33 | 7.61 / 8.54 / 8.04 / 7.14 |
| `--ink-3` text (captions, units, placeholders) | 7.05 / 6.70 / 6.20 / 5.58 | 5.50 / 6.17 / 5.80 / 5.16 |
| `--ok-text` | 8.37 / 7.94 / 7.35 / 6.62 | 6.33 / 7.11 / 6.69 / 5.94 |
| `--warn-text` | 10.64 / 10.10 / 9.35 / 8.42 | 5.81 / 6.52 / 6.14 / 5.45 |
| `--serious-text` | 7.40 / 7.03 / 6.50 / 5.85 | 5.58 / 6.27 / 5.90 / 5.24 |
| `--crit-text` | 6.49 / 6.17 / 5.71 / 5.14 | 5.49 / 6.16 / 5.80 / 5.15 |
| `--line-input` (control border, needs 3:1) | n/a / 4.16 / 3.85 / 3.47 | n/a / 4.38 / 4.12 / 3.66 |
| state marks ok / warn / serious / crit on `--bg-1` | 5.53 / 10.1 / 7.03 / 3.86 | 3.16 / **1.73** / **2.49** / 4.53 |

**Rules that follow:**
1. **Text** wears `--ink-*` only, never an engine or state colour as text (state text uses the `-text` variants). Body text is `ink-1` or `ink-2`; `ink-3` is for captions, units and placeholders and passes AA on every surface.
2. **State marks.** In dark mode all four clear 3:1 on `bg-1` and `bg-2` (crit is 3.5 on `bg-2`). In **light mode warn (1.73) and serious (2.49) are below 3:1 by design**, and ok is below 3:1 on `bg-3`: therefore every state shape always carries its word, and in light mode a **1.5 px `--ink-1` outline** carries the 3:1.
3. **Focus**: `outline: 2px solid var(--focus); outline-offset: 2px;` on `:focus-visible`, at least 12.8:1 against every surface in both themes. A visible focus ring is never removed. Sticky bars set `scroll-padding` so a focused control is never underneath.
4. **Selected row**: `--bg-3` plus a **2 px `--ink-1` bar on the leading edge**, a filled checkbox and `aria-selected`; never background alone. **Links** are `--ink-1` with an underline (blue belongs to AutoDock-GPU).
5. **Forced colours** (`@media (forced-colors: active)`): surfaces map to `Canvas`, text to `CanvasText`, focus and selection to `Highlight`; engine marks, state shapes and the bond encoding rely on shape and text, which are already present.
6. **More contrast** (Settings) raises borders to `--line-input` and `--ink-3` text to `--ink-2`.

### 8.3 Engine accents (identity)

| Engine | Monogram | Dark | Light | Marker (charts) | Domain glyph (cards, legends) |
|---|---|---|---|---|---|
| AutoDock-GPU | **AD** | `#236cb9` | `#265c98` | circle | cube of grid points |
| GNINA | **GN** | `#1ca198` | `#008c84` | triangle | three connected nodes |
| Vina-GPU | **VG** | `#a075e0` | `#8b6cbc` | diamond | arrow entering a box |
| Boltz-2 | **B2** | `#a24d80` | `#853d68` | square | folded ribbon |
| DynamicBind | **DB** | `#b76417` | `#b65c00` | pin | wave with a hinge |
| CellGemma | **CG** | none: the neutral ink | none: the neutral ink | none yet | none yet |

CellGemma has no accent colour, marker or glyph yet: a sixth hue must pass the all-pairs colour-blind separation below together with the other five, which is a design decision of its own, so its chip prints `CG` and its name in the neutral ink the chip already uses for an engine it does not know, and charts and sentences name it the same way. The spectrum band of 8.1 stays at five hues.

**Validation [V].** I ran the data-visualisation palette validator on these five hues with `--pairs all` (the strictest setting, because any two engines can sit side by side in a scatter, a matrix or an UpSet plot) against every shipped surface:

| Mode | Surface | Lightness band | Chroma floor | Worst colour-blind pair (target 8) | Worst normal-vision pair (floor 15) | Contrast vs surface (3:1) |
|---|---|---|---|---|---|---|
| Dark | `#10131d` (bg-1), `#171b28` (bg-2) | pass | pass | **8.5** (`#a075e0` against `#236cb9`, protan; tritan 6.3 reported) | **15.6** (`#a24d80` against `#a075e0`) | pass |
| Dark | `#1f2434` (bg-3) | pass | pass | 8.5 | 15.6 | **warn**: AD and B2 at 2.88 and 2.87 |
| Light | `#faf8f3`, `#f4f1ea`, `#e8e4da`, `#ffffff` | pass | pass | **8.4** (`#8b6cbc` against `#008c84`, deutan; tritan 11.5) | **15.6** (`#853d68` against `#8b6cbc`) | pass |

The palettes of the other two proposals fail all-pairs and are **not** used (re-run for this specification [V]: guided-first dark worst colour-blind 1.6 and worst normal-vision 10.6, light worst normal-vision 12.9; trust-and-transparency dark 1.6 and 9.8). Consequences: engines **may be overlaid** in one chart in both themes; the fixed-order and "first three only" constraints are lifted.
Because the colour-blind separation (8.4 to 8.5) sits close to the target, **identity is never colour alone**: every engine appears as its two-letter monogram in a rectangular chip, charts have a legend and distinct marker shapes, and "patterns as well as colours" is a setting.
Rules: engine colours are fixed per engine, not per rank, and never repaint when a filter changes the series count; engine marks never sit on `--bg-3` (hover and selected rows): on `bg-3` the accent appears only inside the chip, which sits on `--bg-2`; accents are never used as text or as status.

**`EngineChip`** (the only way to name an engine): a rectangle on `--bg-2`, `--line-2` border, a 3 px leading bar in the accent, the monogram in `--ink-1` (13 px, weight 600, +0.02em), and the full name when space allows. The bar adjoins `--bg-2` and so passes 3:1 in dark (validated above). A state shape (circle, triangle, diamond, square, octagon) is never placed inside a chip, so a chip is never mistaken for a state light.

### 8.4 Status

Shapes are filled with the mark colour, carry a word, and in light mode a 1.5 px `--ink-1` outline. Message text stays in `--ink-1` or `--ink-2`.

| Severity | Shape and word | Mark | Text variant |
|---|---|---|---|
| ok | check circle, `Ready` or `Done` | `--ok` | `--ok-text` |
| info | outline circle with `i`, no word needed | none (ink) | `--ink-2` |
| heads-up | triangle, `Heads-up` | `--warn` | `--warn-text` |
| decision | diamond with a branching arrow, `Needs you` | ink outline (a request, not a defect) | `--ink-1` |
| blocker | octagon, `Blocked` | `--crit` | `--crit-text` |
| failure | circle with a cross, `Failed` | `--crit` | `--crit-text` |
| invalid result | struck-through value plus a cross circle, `Not valid` | `--crit` | `--crit-text` |
| running | rotating arc (static under reduced motion), `Running` | ink | `--ink-1` |
| queued, paused, skipped, not available | dashed circle, two bars, slashed circle, dash, each with its word | ink | `--ink-2` |

### 8.5 Typography (offline, one subset)

**Verified problem [V]:** the usual `@fontsource-variable` subsets of Inter and JetBrains Mono do not contain `≥ ≤ → ≈ ₀ ⁻ ✓ ⌘` (checked in the proposals; I re-checked the **full** upstream fonts). Full **Inter 4.1.1** (`InterVariable.woff2`: 2,937 glyphs, axes `opsz` 14 to 32 and `wght` 100 to 900, features `tnum pnum zero case cv11 ss01 sups subs frac calt ccmp locl`) contains every required glyph except `∼` (U+223C; use `≈`).
Full **JetBrains Mono 1.0.6** Regular lacks `⁻ ↵ ○ ⏸ ⌘ ⇧ ⌥` (so none of these is printed in mono and status glyphs are SVG icons, never font characters).

**Decision:** one self-hosted subset built in the repo's own build (`apps/web/scripts/build-fonts.py`, `pyftsubset`; run by hand, outputs committed). Results of the build as run for this specification [V]:

| File | Source (OFL 1.1) | Built size | Unicode set |
|---|---|---|---|
| `inter-ligandry.woff2` | `inter-ui` 4.1.1 `InterVariable.woff2` | **95,668 bytes, 578 glyphs** | `U+0020-007E, U+00A0-00FF, U+0391-03A9, U+03B1-03C9, U+2010-2027, U+2030, U+2032-2033, U+2070-2079, U+207A-207C, U+2080-2089, U+20AC, U+2190-2194, U+21B5, U+21C4, U+21E7, U+2211, U+2212, U+221A, U+221E, U+2248, U+2260, U+2264-2265, U+2318, U+2325, U+25A0, U+25B2, U+25C6, U+25CB, U+25CF`; layout features `tnum, pnum, zero, case, cv11, ss01, sups, subs, frac, kern, calt, ccmp, locl, mark, mkmk` |
| `mono-ligandry-regular.woff2`, `mono-ligandry-bold.woff2` | `jetbrains-mono` 1.0.6 | **32,644** and **33,912 bytes** | `U+0020-007E, U+00A0-00FF, U+0391-03A9, U+03B1-03C9, U+2010-2027, U+2070-2079, U+2080-2089, U+2190-2194, U+2212, U+2248, U+2260, U+221E, U+2264-2265`; features `zero, calt, ccmp, locl, kern, case, frac, sups, subs` |
| `display-ligandry.woff2` | `@fontsource-variable/newsreader` 5.3.0 (Newsreader, Production Type, a dev dependency) `newsreader-latin-standard-normal.woff2` (axes `wght` 200 to 800, `opsz` 6 to 72) | **36,384 bytes, 205 glyphs**; budget 40 KB | the Latin set `U+0020-007E, U+00A0-00FF, U+2010-2027, U+2030, U+2032-2033, U+2070-2079, U+2080-2089, U+20AC, U+2190-2194, U+2212, U+221E, U+2248, U+2260, U+2264-2265`; built by `build-fonts.py` with fontTools' instancer (`opsz` pinned to 60, the display cut; `wght` narrowed to 400 to 560), features `tnum, lnum, pnum, kern, liga, calt, ccmp, locl, case, frac, sups, subs` |

`font-display: swap`; fallback `system-ui, "Segoe UI", sans-serif`, `ui-monospace, "SF Mono", Menlo, monospace` and, for the display face, `"Ligandry Sans", Georgia, serif`; the display file is preloaded in `index.html` so a title does not reflow. **A build test scans every string in `src/**` and `messages/*.json` and fails if any character is outside the cmap of the shipped font** (HT16). No web-font host is ever contacted (CSP, 9.3). Licences: OFL files ship with the fonts.

| Token | Size / line | Use |
|---|---|---|
| `--text-xs` | 12 / 16 | captions, units, evidence chips, axis labels (never smaller anywhere) |
| `--text-sm` | 13 / 18 | dense tables, margin notes |
| `--text-base` | **15 / 24** Guided, **14 / 20** Workbench (`clamp(14px, 0.9rem + 0.1vw, 15px)`) | body, controls |
| `--text-md` | 16 / 24 | panel titles, inputs |
| `--text-lg` | 18 / 28 | step questions, card titles |
| `--text-xl` | `clamp(20px, 1.2rem + .4vw, 24px)` / 32 | page titles |
| `--text-2xl` | `clamp(24px, 1.5rem + .8vw, 32px)` / 40 | Home card, the Sentence on Review |
| `--text-num` | 28 / 34 | hero readouts (counts, ETA), Inter, proportional figures |
| `--text-gauge` | 40 / 44 | Bridge gauge numerals, mono |
| `--text-display` | `clamp(30px, 1.5rem + 1.2vw, 44px)` / 1.08 | **page titles (every H1)**, display face (`.page-title`) |
| `--text-display-lg` | `clamp(38px, 1.7rem + 2.6vw, 68px)` / 1.02 | the Home card's title, display face (`.display-lg`) |
| `--text-kpi` | `clamp(32px, 1.2rem + 1.6vw, 48px)` / 1 | instrument numerals (`Kpi`, `.kpi`): display face, tabular lining figures, the unit beside them in mono |

Weights 400 body, 500 labels and table headers, 600 titles (UI text), **440 for the display face** (`--weight-display`; its variable range is 400 to 560). Letter-spacing 0 (+0.02em on monograms; `-0.012em` on page titles and `-0.022em` on the Home title). **Legends** (`.legend`, `Legend`) are mono capitals at `--text-xs` with `+0.075em` tracking in `--ink-3`; inside a table head they stay in the sans (mono capitals are too wide for column headings) and **a unit inside a legend is never capitalised** (`nM` is not `NM`, `mM` is not `MM`). Three families, three jobs: Newsreader for titles and the big numerals, Inter for everything you read, JetBrains Mono for legends, identifiers and readouts. Prose width capped at 72 characters. Numbers in tables, charts and the Sentence use `font-variant-numeric: tabular-nums slashed-zero`. Units are non-breaking and in a lighter weight. The minus sign is U+2212. Identifiers (seeds, hashes, SMILES, commands, logs) use mono and are never grouped.

### 8.6 Spacing, layout, radii, shadows, z-order

| Token set | Values |
|---|---|
| Spacing (4 px base) | `--s-1` 2, `--s-2` 4, `--s-3` 8, `--s-4` 12, `--s-5` 16, `--s-6` 24, `--s-7` 32, `--s-8` 48, `--s-9` 64 (px) |
| Radii | `--r-1` 3 (chips, tags, badges), `--r-2` 6 (buttons, inputs, selects, cards), `--r-3` 10 (dialogs, sheets, popovers, palette), `--r-pill` 999 (pills, switches) |
| Borders | 1 px hairlines; 2 px emphasis; a 3 px engine bar in group headers and chips |
| Shadows | by the one rule of 8.1: a surface throws a shadow by its height `--h` (plates 5 to 9 px, keys 1.6 px, floats and dialogs the most) and is shaded by its depth `--d` where it is cut into the bench; `--shadow-pop` for popovers and menus and `--shadow-modal` for dialogs, sheets and the palette are the tokens of that rule's floats. Where the rule is off (forced colours, More contrast, print) there is none: depth is a lighter surface step plus a hairline. On a browser whose WebGL renderer names a software rasteriser (`<html data-effects="light">`, set by `shared/shell/effects.ts`) `--h` and `--d` are 0 and the grain is off: the CPU would draw every layer, and a page took 1.9 times as long to paint with the lamp as before it, 0.6 times without its shadows (measured with no GPU). The hairlines of light and shade and every colour stay; `?effects=full` or `?effects=light` in the address chooses for one visit |
| Glass | `background: var(--glass); backdrop-filter: blur(12px) saturate(1.1);` on the palette, popovers and drawers only, with a solid fallback in `@supports not (backdrop-filter: blur(1px))`, and **none** under `forced-colors`, `prefers-reduced-transparency: reduce`, and More contrast |
| z-order | content 0, sticky headers 10, Inspector overlay 20, dialogs 30, palette 40, toasts 50, tooltips 60 |
| Layout | 12 columns; wizard content column 880 px plus a 320 px margin rail; data pages full width (max 1920 content); gutters 16 / 24 / 32 px; breakpoints 640, 1024, 1280, 1680; the app shell scrolls inside panels, never the whole window, so the top bar and Status Strip never leave the screen |
| Target size | at least 32 px (WCAG 2.2 asks 24); 44 px on touch; primary actions at least 40 px |

### 8.7 Density

| Setting | Control height | Table row | Notes |
|---|---|---|---|
| Comfortable (Guided default) | 40 px | 44 px | thumbnails 32 px |
| Compact (Workbench data pages default) | 32 px | 32 px | never below a 24 px target; thumbnails 24 px |

A global attribute `data-density` on `<html>` scopes both; the Setup wizard and the stepped screens always use Comfortable.

### 8.8 Motion

Motion explains cause and effect (where a panel came from, which row became this 3D view); it never decorates.

| Token | Value | Use |
|---|---|---|
| `--dur-1` | 90 ms | hover, press |
| `--dur-2` | 150 ms | popovers, chips, toggles |
| `--dur-3` | 240 ms | drawers, step changes, card expand |
| `--dur-4` | 400 ms | shared-element transition, graph state change (nothing longer) |
| `--ease-out` | `cubic-bezier(.2,.8,.2,1)` | entering |
| `--ease-in-out` | `cubic-bezier(.4,0,.2,1)` | moving |
| `--ease-in` | `cubic-bezier(.4,0,1,1)` | leaving |
| spring | stiffness 380, damping 34 | shared-element only |

| Motion | Reduced-motion twin (`prefers-reduced-motion: reduce`, or Settings, Motion, Reduce) |
|---|---|
| Step slide between wizard steps | instant swap with a 90 ms cross-fade |
| Row-to-3D shared-element transition | cross-fade, no travel |
| Pipeline edge dash flow | a static `running` marker plus elapsed-time text |
| Indeterminate progress sweep | a static bar plus `working, 3 min 20 s so far` |
| Number tick-up on the results summary | the final value immediately |
| Camera tween in 3D | cut |
| Skeleton shimmer | static skeleton |
| Sentence: changed words flash once (600 ms wash) | static underline plus a `changed` chip for 3 s |
| Gauge and sparkline glide (at most 4 updates per second) | values step without interpolation |

Added with the Spectral bench look (every one of them has its twin, and only the last loops): **a number glides** to its new value in at most 400 ms (`useTween`, `AnimatedNumber`; the final value at once under reduced motion); **a value that changed is washed once** for 600 ms and keeps a 2 px underline for 3 s (`useChangeFlash`, class `.changed`; the underline is also its reduced-motion twin); **a text container rises 6 px** on first paint (`.rise`, `transform` only: a half-transparent label would fail contrast mid-animation, so text never fades); **decorative art fades in level by level** once (`.fade-in` on the Home contour lines, `aria-hidden`); the **primary button grows a 2 px spectrum line** from its centre on hover and focus (static under reduced motion, hidden in forced colours); the live-state marker (`.live-dot`) is the one new looping element and is defined, like the others, in `base.css` only (a stylelint rule enforces it), with a still ring as its twin.

Added with the instrument look: **a mark that says "here" travels** (`useGlide` in `shared/lib/glide.ts`): the plate under the current item of the rail, the line under the current tab, the key of a segmented control and the plate of the settings list set out from where the last mark of their group stood, with the speed that one had, on the spring of the table above (stiffness 380, damping 34) for at most 0.4 s, and a new change takes the mark over at any moment; under reduced motion it is in its new place. **A float rises from the bench** (`motion.css`: a popover, a menu, a tooltip or a glass panel comes nearer by a little, from a scale of 0.97, while its shadow moves away from it, in `--dur-2`, and leaves in `--dur-1`), **a drawer is drawn out of its edge** (`--dur-3`), **a key sinks** (its height and depth are registered properties, so a press and a hover are transitions), and text is never faded. **The 3D camera flies** where the person has asked to be somewhere and does not follow a hand: into the pocket when a pose and its protein are first on show (the whole protein for 260 ms first), to the pocket and the protein on their buttons, and to a contact picked in the table or the map; a flight is all but over in six tenths of a second (stiffness `FLIGHT_OMEGA`, 9, against 15 for a hand), the hand takes it over at once, and under reduced motion it is a cut. Of the motions of the first table, the row-to-3D shared-element transition is not built: the continuity from a ranked row to its molecule is the one 3D view that the molecule page keeps between its tabs and between molecules, and the camera's flight into the pocket.

Rules: only `transform` and `opacity` animate, with one exception that is measured and kept small: the height `--h` and the depth `--d` of a float or a key (registered lengths that its shadow is drawn from) move with them for the 90 to 240 ms of a popover, a menu, a tooltip or a press, which repaints that one element and never a page, a row or the canvas; **nothing animates inside virtualised rows**; nothing loops forever except an indeterminate indicator, a live-state indicator and their twins; nothing flashes more than 3 times a second; animations pause when the tab is hidden; `MotionConfig reducedMotion="user"` wraps the app and the user setting overrides the system in either direction; `LazyMotion` with `domAnimation` keeps the bundle small. HT14 asserts that no transform animation runs under reduced motion on any route.

### 8.9 Iconography

One family: **Lucide** (ISC), tree-shaken into an inline SVG sprite, 1.5 px stroke, 16, 20 and 24 px, plus a custom domain set drawn on the same grid: the five **engine glyphs**, `free bond` (bent arrow), `frozen bond` (lock bar), `cut bond` (break), `rigid body`, `pocket and box`, `molecule`, `control`, `seed`, `evidence` (measured, estimate, not verified), the state glyphs of 8.4, `decision` (diamond), `self-test`, `build`.
No emoji and no icon fonts (the previous interface's icons rendered as missing-glyph boxes on this host [N]). Decorative icons are `aria-hidden`; meaningful ones carry a label. In Guided every icon that is not universal has a visible text label.

### 8.10 Chart rules

All charts are `ChartFrame` children. **One axis, never dual.** Colour follows the entity: an engine is always its own colour, even when others are hidden, and an engine colour is used for that engine and nothing else (the dots of the rank comparison between two screens are neutral ink, the funnel of a screen is not drawn in engine hues, and the contacts of the pocket map are not drawn in the colours of AutoDock-GPU, GNINA and Vina-GPU: they are told apart by dash and glyph). A legend is always present for two or more series; direct labels on at most four series. Hover crosshair and tooltip; recessive gridlines (`--line-1`); baseline `--line-2` at 1.5 px; lines 2 px; markers at least 8 px;
a 2 px surface gap between adjacent fills. Engines may be overlaid (8.3) but always with their marker shape and name in the legend. Engine marks sit on `--bg-1` or `--bg-2` only. Every chart has a **table view**, a one-sentence text summary and, for brushes, range inputs. Sequential ramps (`--seq-*`) encode continuous magnitude only and never in a cell that also encodes an engine; diverging (`--div-*`) for correlation, with numeric labels in cells.
In `forced-colors` and print, texture and marker shapes replace hue. The charts read the CSS custom properties (and `tokens.ts` where a script needs a value), so charts and CSS cannot disagree. Above 20,000 points the server returns bins, not points.

### 8.11 Number formats (one module)

All formatting lives in `shared/lib/format.ts`; lint forbids `toFixed(` and `Intl.NumberFormat` elsewhere (HT02). Units and quantities:

| Quantity | Table | Popover | Rule |
|---|---|---|---|
| ΔG, Vina-style score (kcal/mol) | 1 decimal, U+2212 minus, non-breaking space before the unit; a number that rounds to zero has no sign (`0.0`, never `−0.0`) | 2 decimals | no more precision than the stated ±2 kcal/mol |
| Ki | a range, 2 significant digits, unit nM, µM, mM or M chosen on the number as it will be printed so that each number stays between 1 and 999 (`6.2 µM (0.21 µM to 180 µM)`; 999.6 nM reads `1 µM`, never `1000 nM`, and a Ki above a molar reads in M, never `1500000 mM`) | same plus the formula | never `> 1 mM` for ΔG ≥ 0; never a bare point value |
| CNNscore, probabilities | 2 decimals | 3 | |
| CNNaffinity, pKd, log10 IC50 | 2 decimals | 3 | |
| RMSD, distances | 1 decimal Å | 2 | |
| Box | 2 decimals Å, always with intervals and points | | |
| Counts | grouped (`1,204`) | | |
| Sizes in bytes | `371 MB`, `3.1 GB`, `444 GB`: whole numbers from 10 up (always for KB), one decimal below; the unit is chosen on the rounded number (1023.9 KB reads `1.0 MB`, never `1024 KB`) | | |
| A number that cannot be printed | `—` (not finite, a percentage of nothing), never `NaN`, `NaN%` or `∞` | | |
| Time | `41 min`, `2 h 5 min`; ranges `28 to 41 min`; a duration that is missing, not a number or negative is `—`, never `0 s` | | |
| Seeds, hashes | mono, never grouped | | short hashes are 6 hex, full in the popover |
| Torsional term | 2 decimals kcal/mol with its factors (`+4.18 = 14 × 0.2983`) | | |

### 8.12 Core data components

**`Figure`** is the unit of every number. Props: `value, unit, state, uncertainty, provenance, evidence, explain`. Eight states, each with distinct text (a blank is a bug, HT01):

| State | Renders as | Example |
|---|---|---|
| value | the number and unit | `−7.1 kcal/mol` |
| zero | a real zero, shown as a number | `0.00` (the torsional term of a rigid body) |
| estimated | tilde and evidence chip | `≈ 41 min` |
| missing | `not available` plus the reason | `not available: engine did not report` |
| not applicable | `n/a` plus why | `n/a: Boltz-2 has no box` |
| not finite | `not finite` plus what the engine said | `not finite (NaN)` |
| pending | waiting text | `waiting for GNINA` |
| failed | the code and reason | `failed: over the limit (62 > 57)` |

The API sends the **state** (`{state:'nonfinite', raw:'nan'}`), so `null` and `NaN` can no longer be confused. Direction (`lower is better`) and unit are in the column header. A `Figure` MUST name a provenance basis (lint `figure-requires-provenance`).

**`ProvenanceChip`**, seven data kinds: `default`, `chosen by you`, `preset`, `derived`, `detected`, `managed`, `policy`. **Visibility rule (MD20):** in Guided a chip is shown only when the value differs from its default (`changed by you` with a **Reset** link) or is derived, detected or managed (shown as the word, e.g. `detected`, never as a glyph alone); a default shows nothing, but its figure still opens. Workbench and the palette command `Show provenance everywhere` show all seven with glyph and word (the word may be visually hidden in dense tables but is always in the accessible name).
**`EvidenceChip`**: `Measured here`, `From your runs`, `From the engine's documentation`, `Estimate`, `Not verified`; `Estimate` and `Not verified` are always visible. **`ProvenancePopover`** has the five parts of 6.4 (What it is, How, How sure, Compare it with, Source), is reachable by keyboard: hovering the figure shows it and leaving it closes it after about 160 ms (long enough to cross the gap), and a click or `Enter` **pins** it until it is dismissed (a second click or `Enter`, `Esc`, a click outside); focus alone opens nothing, so `Tab` never traps (WCAG 2.1.2); it never hides the control that opened it. A `Figure` in the state value or estimated that has no number is said to be missing, never printed as `0.0`.

### 8.13 Component inventory

Every component ships in `/__gallery` with **all** its states, in both themes and both densities; those screenshots are the visual-regression baseline (13.5). Every component ships: default, hover, `:focus-visible`, pressed, disabled **with a visible reason**, loading, error, a reduced-motion twin where it moves. Primitives come from Radix; Ligandry owns the styling and the domain parts. Owner streams are defined in 10.3.

| Group | Components | Owner | Notable states and rules |
|---|---|---|---|
| Actions | `Button` (primary, secondary, ghost, danger), `IconButton`, `SplitButton`, `Link`, `CopyField` | W2 | primary at most once per screen; danger names the consequence; a disabled primary prints its reason beside it; an `IconButton` always has an accessible name and a tooltip repeating it; the `SplitButton` chevron declares `aria-haspopup="menu"` and keeps that promise: `Enter` or `ArrowDown` opens the list on its first item, `ArrowUp` on its last, the arrows move between items, `Esc` closes it and gives the focus back to the chevron, and a click outside dismisses it |
| Inputs | `TextField`, `NumberField` (unit suffix, steppers, min and max messages), `Slider` (recommended band and engine-default tick), `Select`, `Combobox`, `SegmentedControl`, `Checkbox`, `Switch`, `ChoiceCard`, `FileDrop` (with a button twin), `ResidueInput`, `SmilesInput`, `SeedInput` | W2 | validation message below, linked by id; units never in placeholders; `NumberField` formats with `Intl`, never `parseFloat` on text. **`NumberField` reads what the person's keyboard gives and guesses nothing** (`shared/ui/numberText.ts`): the U+2212 minus is a minus; a comma that cannot be a thousands separator is the decimal mark (`0,375`, `1,5`); a separator (a comma, a point or a space) is a thousands separator only in exact groups of three after one to three digits that do not start with zero (`1,234,567`, `1.234,5`, `1 234,5`); a comma that could be either is refused naming both readings (`“1,234” could be 1.234 or 1234. Write 1.234 with a point, or 1234 with no separator.`); anything else with a comma or a space inside is not a number; a point stays the decimal mark, so `1.234` is 1.234; an exponent is read after a plain mantissa (`1e-3`, `2.5E4`). A value read by a rule is shown as read (`Read as 0.375`). Text that is not a number writes nothing, says `Enter a number`, and reaches the step's error summary, so Continue waits for it. The steppers (`Increase`, `Decrease`) add in the decimals the value and the step are written with (0.7 + 0.1 is 0.8, not 0.7999999999999999) and start an empty field from its `origin` (the data's own end, a score near −8 does not start at 0), else its minimum, else 0. **`ResidueInput`** takes the grammar the server reads (`_RES_REF` in `ligandry/pocket.py`; the page is never stricter): a list separated by commas of an optional chain (one or two characters) and a colon, an optional three-letter residue name, a number or a range and an optional insertion code (`A:461, B:466`, `HIS461`, `A:10-20`); a token it cannot read is named (`“{token}” is not a residue: write chain:number, like A:461 or A:10-20`). The server accepts an insertion code and then ignores it: `A:461A` selects every residue 461 |
| Guidance | `MarginNote`, `Sentence`, `DecisionCard`, `DecisionInbox`, `NoticeRow`, `EvidenceChip`, `ProvenanceChip`, `PriceTag`, `WhyNot`, `Term` (hovercard), `FlexHeadline` | W6 (`Sentence`, `DecisionCard`, `DecisionInbox`, `PriceTag`, `WhyNot`); W2 (`EvidenceChip`, `ProvenanceChip`, `Term`); W1 (`MarginNote`, `NoticeRow`); W7 (`FlexHeadline`) | `Sentence` tokens are real links with focus styles; `DecisionCard` is a `fieldset` with `legend`; a risky option is never preselected |
| Feedback | `Banner`, `Toast` (transient success only, with the one exception of 2.9: a command fix that could not be copied), `Progress` (determinate, indeterminate with elapsed text, stacked), `Skeleton`, `EmptyState` (always has an action), `StatusPill`, `InstallPill`, `ErrorPanel` (four parts; **Copy details** falls back to a read-only box when the browser will not copy, 2.9), `RunBanner` | W2 (primitives), W1 (`InstallPill`, `RunBanner`), W6 (`ErrorPanel` composition) | live-region announcements throttled; `role="alert"` once for blocking errors |
| Overlays | `Dialog` (confirmations only), `Sheet`, `Popover`, `HoverCard`, `Tooltip` (never the only carrier of information), `CommandPalette` | W2 (`CommandPalette` shell W1) | Radix focus management; `Esc` closes; the backdrop blur has a solid fallback |
| Navigation | `Rail`, `TopBar`, `Stepper`, `Tabs`, `Breadcrumb`, `Kbd`, `StatusStrip` | W1 | stepper steps are links; `aria-current="step"`; the stepper and the breadcrumb navigate inside the router (a click is not a page load); the `Stepper` component says each step's status in words to assistive technology (`done`, `needs you`, `not done yet`), and the wizard's own stepper (4.0) prints its words |
| Data | `DataGrid` (virtualised, grid role), `ColumnMenu`, `FilterBar`, `FilterChip`, `RangeFilter`, `ScoreCell`, `RangeBar`, `FlexBadge`, `EngineChip`, `PoseList`, `Figure` | W8 (`DataGrid`, `FilterBar`, `ScoreCell`, `RangeBar`, `PoseList`), W7 (`FlexBadge`), W2 (`EngineChip`, `Figure`) | roving tabindex; `aria-rowcount` and `aria-rowindex` for virtual rows |
| Chemistry | `MoleculeDrawing`, `BondList`, `FreezeAssistant`, `BoxFields`, `BoxEditor`, `PocketList`, `ViewerShell`, `PoseOverlayControls`, `RigidAcknowledgement` | W7 (`MoleculeDrawing`, `BondList`, `FreezeAssistant`, `RigidAcknowledgement`), W5 (`BoxFields`, `BoxEditor`, `PocketList`, `ViewerShell`, `PoseOverlayControls`) | the drawing is `role="img"` plus its list twin |
| Charts | `ChartFrame`, `Histogram`, `Scatter`, `Heatmap`, `UpSet`, `Dumbbell`, `SlopeChart` | W8 | palette-validated; texture on forced colours; always a table view |
| Setup and system | `PreflightRow`, `SystemStepCard`, `InstallStepRow`, `CommandPreview`, `CodeBlock`, `LogViewer`, `ComponentCard`, `DeviceCard`, `StorageBar`, `SupportReportPreview` | W3 | `CodeBlock` copy button, the `$` prompt not selectable; `LogViewer` virtualised |
| Dev | `/__gallery` entries | W2 | not in the production bundle |

### 8.14 Token pipeline and Tailwind mapping

`tokens.json` is the single source. `scripts/gen-tokens.mjs` writes `src/styles/tokens.css` (the three theme scopes above) and `src/shared/theme/tokens.ts` (constants for the charts and the 3D viewer). A CI job (`check-contrast`) parses `tokens.json` and asserts every ratio in 8.2; `check-palette` re-implements the validator's thresholds (lightness band, chroma floor, colour-blind 8, normal 15, 3:1) against the five engine hues on `bg-1`, `bg-2`, in both themes, and fails on a regression;
`check-glyphs` enforces 8.5. The identity layer (display type, `.legend`, `.panel`, `.graticule`, `.reticle`, the spectrum band, gauges, entrance and change motion) lives in `src/styles/identity.css`, imported by `base.css`; its React primitives (`BrandMark`, `Legend`, `Panel`, `Quantity`, `Kpi`, `SpectrumRule`, `MiniBar`, `AnimatedNumber`, `ContourField`) are exported from `shared/ui`, and the motion hooks (`useTween`, `useChangeFlash`, `useMotionReduced`) from `shared/lib`. Components use semantic Tailwind classes only (no raw hex outside the generated files; ESLint and stylelint rule `no-raw-hex`).

```css
@import "tailwindcss";
@theme inline {
  --color-canvas: var(--bg-canvas);  --color-surface-1: var(--bg-1);  --color-surface-2: var(--bg-2);  --color-surface-3: var(--bg-3);
  --color-ink: var(--ink-1);  --color-ink-2: var(--ink-2);  --color-ink-3: var(--ink-3);
  --color-line: var(--line-1);  --color-line-2: var(--line-2);  --color-line-input: var(--line-input);
  --color-ad: var(--eng-ad);  --color-gn: var(--eng-gn);  --color-vg: var(--eng-vg);  --color-b2: var(--eng-b2);  --color-db: var(--eng-db);
  --color-ok: var(--ok);  --color-warn: var(--warn);  --color-crit: var(--crit);
  --font-sans: "Ligandry Sans", system-ui, "Segoe UI", sans-serif;
  --font-mono: "Ligandry Mono", ui-monospace, "SF Mono", Menlo, monospace;
}
```

---

## 9. Accessibility, performance, offline operation, error philosophy

### 9.1 Accessibility (WCAG 2.2 AA, by construction)

Targets: AA on every route, in dark, light, `forced-colors`, `prefers-reduced-motion` and at 200 and 400 percent zoom; Lighthouse accessibility at least 95 (the plan's target) on Home, Setup, a Results page with the 100,000-row fixture and a Molecule page. Accessibility is a property of the components, not a late audit.

| Criterion | Decision |
|---|---|
| 1.1.1 Non-text content | Molecule drawing: `role="img"` summary plus the bond list. Charts: a text summary and a **table view**. 3D: pose list, contacts table and a one-sentence description of where the molecule sits; no task requires the viewer. |
| 1.3.1 Info and relationships | Landmarks (`header`, `nav`, `main`, `aside`); real tables and `grid` roles with `aria-rowcount` and `aria-rowindex` for virtual rows; `fieldset` and `legend` for radio cards and Decision cards; headings in order. |
| 1.4.1 Use of colour | Every colour-coded thing has a shape and a word: engines (monogram chip), severities, bond states, selected rows, chart series. A test greps rendered output for status chips without a text node. |
| 1.4.3, 1.4.11 Contrast | The tokens of 8.2 (text at least 5.0:1 on every surface; control borders at least 3.17:1; focus at least 12.8:1). Engine marks 3:1 on `bg-1` and `bg-2`; light-theme state marks that fall under 3:1 carry their outline and word. |
| 1.4.4, 1.4.10, 1.4.12 | rem-based type; wizard, Home and forms reflow to 320 px and 400 percent; grids scroll inside their own region; the box editor and ledger fall back to their numeric and table twins; no fixed-height text containers. |
| 1.4.13 Hover or focus content | Popovers open on hover, and a click or `Enter` pins them (the `Figure` popover opens nothing on focus alone, so `Tab` never traps, 2.1.2); they stay open while hovered, dismiss with `Esc`, never hide the control that opened them. |
| 2.1.1, 2.1.2, 2.1.4 Keyboard | Everything works by keyboard. The viewer is a focusable region; `Esc` returns focus to the page (no trap). Tables follow the ARIA grid pattern. Single-key shortcuts exist only outside text fields and can be switched off (7.4). |
| 2.4.3, 2.4.7, 2.4.11 | Logical focus order; 2 px focus ring that never relies on colour; sticky bars set `scroll-padding` so a focused control is never obscured. |
| 2.5.1, 2.5.7 Pointer and dragging | Dragging the box has numeric fields and nudge keys; chart brushes have range inputs; reordering uses move buttons; the file drop has a button. No path-based gestures. |
| 2.5.8 Target size | at least 32 px (24 is the criterion), 44 px on touch. |
| 2.2.1, 2.2.2, 2.3.1 | No time limits; reduced-motion twins (8.8); nothing flashes; running indicators stop under the system setting. |
| 3.1.1 Language | `lang="en"`; units and symbols speakable (`aria-label="angstrom"` where the glyph is ambiguous). |
| 3.2.6 Consistent help | The `Why?` affordance and margin notes sit in the same place on every step; help is content in the page, never a link away. |
| 3.3.1, 3.3.3, 3.3.4 Errors | Errors name the field and the fix (four parts); Review is the confirmation for the one costly, hard-to-undo action (starting a long run); destructive actions preview what goes. |
| 3.3.7 Redundant entry | Drafts store everything; targets, molecule sets and settings are reused, never asked twice. |
| 3.3.8 Accessible authentication | The setup token is handled automatically; no puzzles or transcription. |
| 4.1.2 Name, role, value | Native elements first; Radix for the rest; stepper `aria-current="step"`; `DecisionCard` is a `fieldset`. |
| 4.1.3 Status messages | Progress and results announced in a polite live region at most every 10 s or at milestones; toasts `role="status"`; blocking errors `role="alert"` once; `Draft saved` once per minute. |

**Hard cases, specified.** *The 3D box editor* is the only drag-capable feature: numeric panel, residue and molecule modes, arrow-key nudging (0.5 Å, `Shift` 0.1, `Alt` 2) and an announcement of the new size. *Virtualised tables* keep a stable `aria-rowcount`; new live results are never inserted under the cursor (`Show 37 new results`).
*Charts* announce their summary once; the data table is the accessible interface. *Progress* is `role="progressbar"` with `aria-valuenow` when determinate and `aria-busy` plus elapsed-time text when not. *A per-cell accessible name* in a 38-column table MUST stay terse: the unit is in the column header, never repeated per cell (`−7.1`, not "minus 7.1 kilocalories per mole, AutoDock-GPU estimated free energy ..."); the full explanation is the popover.

**Testing:** axe-core on every route × theme × density in Playwright (zero serious or critical); a keyboard-only run of the first-run path and the six-step journey; `forced-colors`, reduced-motion, 200 and 400 percent zoom runs; **a manual screen-reader pass before each release with NVDA and Narrator on a Windows browser (the owner's browser for WSL is a Windows browser), and Orca with Firefox on Ubuntu**; Lighthouse CI against the built pages.
No assistive-technology user has touched this design; the 3D editor, the 100,000-row grid and the charts are the hard cases, each answered by a twin, not by parity.

### 9.2 Performance

| Budget | Value | Evidence |
|---|---|---|
| Shell JS (React, Router, Query, Table, Virtual, Radix, motion, cmdk, zustand, zod, icons) | at most 260 KB gzip | a probe build with these libraries gave 185 KB gzip (585 KB minified) [N: proposal probe, not reproduced here] |
| Charts chunk (token-styled SVG: score landscape, scatter, agreement matrix, funnel, sparkline) | 14.9 KB gzip measured on 2026-11-21 (budget 25 KB), lazy, loaded on Results, Consensus and the live screen | [V] |
| 3D chunk (first-party WebGL 2 renderer) | 34.51 KB gzip measured on 2026-12-23 with the ribbon, the light, the contacts, the software tier and the fixes of the review (budget 34.7 KB; 31.49 KB against a 31.5 KB budget on 2026-12-18 with the frame governor, 29.91 KB against 30 KB before it), lazy, loaded only when a viewer opens, never in the shell. The WebGPU layer (17.18 KB, budget 17.4 KB; 11.62 KB against 12 KB before) and the probe surface layer and worker (7.65 KB, budget 7.8 KB; 5.53 KB against 7 KB) are lazy in the same way | [V] |
| A page's weight: its route chunk and everything it can load beyond the shell (static and dynamic imports, message domains) | the heaviest page at most 173 KB gzip; 172.0 KB measured on 2026-12-23 (the molecule page of a screen's results, with the 2036 instrument work: the light, the ribbon, the clear section, the contacts, the shared stage, the pocket map's geometry; 19.0 KB more than before), 1.0 KB under the limit. It was 152.99 KB on 2026-12-19, 9 bytes under a limit of 153 KB. The limit was 150 KB until 2026-12-18, when the frame governor and same-frame WebGPU presentation added 2.8 KB to every page with a 3D viewer (149.8 KB before, 152.6 KB after). The governor's reading of the GPU's own clock added 0.37 KB the day after. The sum of all route chunks is printed but is not a budget: nobody downloads them all | `scripts/check-route-weight.mjs` on the production build, limit in `apps/web/.route-weight.json` [V] |
| Fonts | 95.7 KB Inter + 32.6 KB and 33.9 KB mono | [V] |
| Interaction | INP under 200 ms; wizard step change under 100 ms; plan response under 300 ms for set-level summaries | Playwright traces |
| Scrolling | 60 fps through 100,000 rows; no long task over 50 ms while scrolling | `PerformanceObserver` in the perf suite |
| First load on localhost | FCP under 1 s | Lighthouse CI |

**Large data, concretely** (the target [D]; in this version the Results table holds the best 5,000 rows and the Problems, Receipts and Compare tables 2,000, read 1,000 at a time by cursor and sorted in the browser, with only the search on the server, and each says `Showing the first {shown} of {total}` when a screen has more, 6.3). Server drives, client windows: results, ledger and molecule tables are keyset-paged (200 rows), sorted and filtered on the server and rendered through `@tanstack/react-virtual` with fixed row heights and 8 rows of overscan; at most 20 pages cached (LRU); no array of 100,000 objects ever exists in the browser; `Jump to rank` handles random access.
Selection is a query. Aggregates come from the server. Depictions are fetched in batches of 50 for visible rows only and cached (2,000 molecules). Uploads stream and are resumable (a million-line SMILES file never needs the whole file in the browser; the server note: the library store re-reads a 9.4 MB `library.json` per page today [N], so a paged store is required).
Live streams are rate-limited: progress at 4 Hz, log lines batched per animation frame into a 5,000-line ring buffer, hidden tabs drop log lines after 60 s and resync from a snapshot. A Web Worker exists only for the consensus preview and the CSV preview. 3D: one WebGL context, the receptor persists across molecules, level-of-detail for surfaces, lost-context recovery.

### 9.3 Offline operation

| Case | Behaviour |
|---|---|
| **The interface with no internet** (normal: the page comes from `127.0.0.1`) | complete: no CDN, no remote fonts, images or analytics. CSP: `default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self'; style-src-attr 'unsafe-inline'; worker-src 'self' blob:; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'` (`style-src-attr` because `motion` sets inline styles [I]; `frame-src 'self'` because the pH and microspecies page draws molecules in a copy of the Ketcher editor that the build stages under the page's own address, from a pinned and checksummed release, and shows in a frame: the frame can load nothing from another origin, and the editor page carries a policy of its own that allows no outside destination; the 3D viewer's and the charts' requirements are verified in the gallery and any loosening needs a recorded reason). The policy has no `unsafe-eval`, and the console stays clean under it: zod 4 compiles its parsers with `new Function` when it can and finds out by trying, which a strict policy reports as an error on every load, so every `z` of the interface comes from `apps/web/src/shared/lib/zod.ts`, which sets zod's `jitless` before any schema is built and is the only module that imports zod at run time (ESLint `no-restricted-imports` keeps it so; a call in the entry file runs too late, because the production build evaluates the shared chunk first). A Playwright test aborts every non-localhost request and asserts none was attempted (HT13). |
| **Features that need the internet** | enumerated and carry a globe glyph: PDB and AlphaFold DB fetch, compound lookup (PubChem), installs and updates, the Boltz-2 alignment server, model downloads. Offline each is disabled with a reason and an alternative (`Upload the file instead`), and the server refuses a request of its own to any of them while Work offline is on, with 409 `E_OFFLINE` and before anything is sent (the switches PDB fetch and compound lookup of Settings, Privacy refuse the same way). |
| **Installing with no internet** | the offline bundle (S19, S24): planned and not built (`offline_bundle` is false and its button is disabled with its reason); with Work offline on, a step that needs a download fails with `E_OFFLINE` before any request, and a verified file already in the cache needs none. |
| **The server is not reachable** | the banner of 2.9; the open page keeps its draft; reads fail gracefully. |

### 9.4 Error philosophy and the message catalogue

**Principles.** (1) Four parts, always: **what happened** (one sentence), **why** (with the evidence), **what it affects** (field, molecule, engine, step, everything), **what to do** (a button, or a command to copy). No jargon, no blame, no exclamation marks, no "Oops". (2) Never show an exception name; the server maps to a code and a sentence. (3) Show the engine's own words in a quote block next to the translation, never instead of it.
(4) Failure is local and smallest-scope. (5) Every error has a next step; if none exists, that is a product bug. (6) Never lose work: drafts autosave, uploads resume, installs resume, runs restart from the stored plan. (7) No modal alerts. (8) An honest value, always: `not available` with a reason, `not valid` with a reason, `Estimate` with a chip; never a made-up default.
(9) Retries are visible (`Attempt 2 of 5, next retry in 8 s`). (10) Validation timing: parse as you type, explain on blur, block only at decision gates (Start, Install).

**The error object** (also the shape of every plan notice): `{code, severity, title, cause, effect, fixes:[{kind: apply|navigate|command|link|recheck|install|retry, label, ...}], subject, raw, evidence}`; on the wire these fields sit at the top level of the response body, with the former FastAPI `detail` beside them until M3 (contract 1.2). The server sends the code and structured data; **one shared catalogue** holds the sentences for the browser, the CLI and exports, so the three never disagree. **Where it lives [D, review 2026-10-14]:** there is exactly one copy, `ligandry/messages/{install,engines,plan,flex,results,errors,ui}.json`, because the server, the CLI, the exporter and the Python contract test all read it without Node (`ligandry/messages/__init__.py` already loads from that directory), and `GET /api/messages` serves it; the web build copies those files into the bundle at build time (`apps/web/scripts/gen-messages.mjs`, W9) and `apps/web/messages/` is **not** a second source. Ownership of each domain file stays with the stream named in 10.3 through `CODEOWNERS` paths under `ligandry/messages/`. Review 2026-12 (read, not run): the seven JSON files exist and `ligandry.messages.load()` reads them; `npm run gen:messages` copies them into `apps/web/messages/`, and `npm run check` fails when that copy is stale, when a domain file is missing or when an id is not `<domain>.<id>.<field>`.
The browser has a small override layer only for layout-specific button text.

| Code | Title | Cause (final form) | Fix |
|---|---|---|---|
| `E_DISK_FULL` | Your disk is full | `Installing {component} needs {need} and {free} is free.` | `Free some space, then continue` / clear Ligandry's own caches (frees {x}) |
| `E_DRIVER_TOO_OLD` | Your graphics driver is too old for {engine} | `Your driver supports CUDA {have}; {engine} needs {need}.` | the update command for this system, or `Skip {engine}` |
| `ADG-REFUSED` | AutoDock-GPU refused this molecule | the engine's own `Error:` lines, verbatim (`Error: Ligand includes too many rotatable bonds (more than {limit}).`), with Ligandry's one sentence beside them: `{n} free bonds; this build accepts up to {limit} (checked {date}).` | Skip, Freeze to fit, Use GNINA for it |
| `T-NOT-PROTEIN` | This file looks like a small molecule | `It has {n} atoms and no protein residues.` | `Add it in the Molecules step instead` |
| `plan.box.too_big` | The box is too big for AutoDock-GPU | `A {edge} Å edge needs {points} grid points; the limit is {max}.` | `Shrink to {fit} Å` or `Use a coarser grid` |
| `run.engine_unhealthy` | {engine} cannot start | `Missing library {lib}, provided by {component}.` | Repair |
| `net.unreachable` | Cannot reach {host} | `No answer after {n} tries.` | Retry, Network settings, Use a bundle |
| `ENGINE_DISAGREES` | This score is not valid | `The engine used {a} free bonds; Ligandry wrote {b}.` | `Re-prepare and re-dock this molecule` |

**Catalogue rules.** Ids are `domain.id.field` (`install.S05.title`, `flex.OVER_LIMIT.body`, `engine.adg.card.protein`); placeholders are `{name}`; plurals are explicit objects (`{ "one": ..., "other": ... }`, chosen by the count `n`, 1 reading `one`); a notice's `title`, `cause` and `effect` may be plural entries too, picked by the count the notice is given as `n`, so one molecule, one atom or one water is never `1 molecules`, `1 atoms` or `1 waters` (`ADG-RUNS-LOW` and `B2-LIG-SIZE` are plural entries; the target step's `T-ALTLOC` and `T-WATER` say `1 atom has` and `1 water is` in the singular as well); no component concatenates sentence fragments. English only (the structure allows more later). A **contract test** fails when the server emits a flag, notice, error or reason code that has no catalogue entry, and when a catalogue entry is unused (HT16).
**Golden-text tests** pin the Sentence, the flexibility headline and every Decision text for fixed plans. A length lint caps `About this step` at two sentences and 220 characters. The catalogue is split by domain (`messages/install.json`, `plan.json`, `flex.json`, `results.json`, `engines.json`, `errors.json`, `ui.json`), each owned by the stream that owns the domain (10.3), merged at build.
Copy is a deliverable that needs an editor; this is risk R5.

**Structure for unexpected failures.** Each route has an error boundary (2.9). `Something unexpected happened in Ligandry (code E_INTERNAL, id 7f3a). Your screens and files are safe: nothing was changed.` `[Copy details]` `[Reload]`; the id correlates with the server log.

---

## 10. Frontend architecture and file ownership

### 10.1 Stack, with pins

Existence of every version below was checked against the npm registry on 2026-10-13, and the peer-dependency and `engines` fields were read [V]. **A build of the exact combination was not run for this specification** (the proposals report a probe build of most of it [N]); the first task of M0 is a probe build of exactly this set, and any pin that breaks is changed and recorded in `apps/web/PINS.md`.
Versions are exact in `package.json`; `package-lock.json` is committed; a weekly CI job reports outdated majors. The shipped interface needs no Node on the target machine; Node 22.12 or later is a **build-time** requirement (Vite 8: `^20.19 || >=22.12`; Vitest 5: `^22.12 || ^24`; Mol*: `>=22`; this host has Node 22.23.2 [V]).

| Concern | Choice | Pin | Note |
|---|---|---|---|
| UI | React, ReactDOM | **18.3.1**; `@types/react` 18.3.31; `@types/react-dom` 18.3.7 | the owner specified 18; the registry's latest is 19.3.0 and is a separate, tested upgrade |
| Build | Vite; `@vitejs/plugin-react` | 8.3.4; 6.1.2 (peer `vite ^8`) | output `ligandry/web/` |
| Language | TypeScript, `strict`, `noUncheckedIndexedAccess` | **5.9.3** | the registry's latest, 7.0.2, is **not** used: `openapi-typescript` peers `typescript ^5.x` and `typescript-eslint` supports `<6.1` [V]; 7 is a separate upgrade |
| Styling | Tailwind CSS with the Vite plugin, tokens in `@theme` | 4.3.3 | no raw colours in components (8.14) |
| Primitives | Radix UI, per primitive (dialog 1.3.1, popover 1.3.1, tooltip 1.4.1, tabs 1.2.1, slider 1.6.1; the others pinned at install) | 1.x | unstyled and accessible; only the primitives used |
| Motion | `motion` (`motion/react`) with `LazyMotion` | 14.2.0 | `MotionConfig reducedMotion="user"` plus the app setting |
| Server state | TanStack Query | 5.104.2 | |
| Routing | TanStack Router (file-based) with `@tanstack/router-plugin` | 1.170.44; plugin 1.168.45 (peer `@tanstack/react-router ^1.170.44`, `vite >=8` ok) | typed search params carry the URL-is-the-view state; `routeTree.gen.ts` is generated and **not committed** [I: confirmed in the M0 probe; fallback is a code-based tree with a glob registry] |
| Tables | `@tanstack/react-table` behind our own `DataGrid` | **8.21.3** | **not** the registry's latest 9.3.1: v9.3.1 exports `useTable`, `createTableHook`, `FlexRender` and `Subscribe` and no `useReactTable` from its main entry (read from the published package [V]; a `/legacy` entry exists); v9 is a separate, tested migration behind the wrapper |
| Virtualisation | `@tanstack/react-virtual` | 3.14.18 | |
| Charts | own SVG charts in `shared/charts` (no charting library; Apache ECharts was removed from `package.json` on 2026-11-21 because nothing imported it) | n/a | |
| 3D | own WebGL 2 renderer in `shared/viewer` (no library; Mol* was removed from `package.json` on 2026-11-21 because nothing imported it) | n/a | see 10.8 |
| API types and client | `openapi-typescript`; `openapi-fetch` | 7.13.0; 0.17.0 | generated from the live OpenAPI; today's output is almost untyped [N], hence the backend response-model work |
| Small state | zustand | 5.0.15 | theme, density, panels, query-based selection |
| Runtime validation | zod | 4.6.7 | stream events, URL search params, form schema subset; imported only through `shared/lib/zod.ts`, which sets `jitless` first (9.3) |
| Command palette | cmdk | 1.1.1 | |
| Icons | lucide-react | 1.56.0 | tree-shaken |
| Tests | Vitest 5.0.4, `@testing-library/react` 16.3.3, `@testing-library/user-event` 14.6.8, jsdom 30.1.2, msw 3.0.3, `@playwright/test` 1.64.0, `playwright-core` 1.64.0, `@axe-core/playwright` 4.13.0, `@lhci/cli` 0.15.1 | exact | `@axe-core/playwright` is MPL-2.0 and test-only |
| Lint | eslint 9.39.5, typescript-eslint 8.71.2, eslint-plugin-boundaries 7.2.0, eslint-plugin-jsx-a11y 6.10.2, stylelint | exact | custom rules in 10.4 |
| Fonts (dev-time) | `inter-ui` 4.1.1, `jetbrains-mono` 1.0.6 as sources; Python `fonttools` and `brotli` | | 8.5 |

### 10.2 Repository layout

Follows `docs/PLAN.md` section 4 (`apps/web`, `packages`) and builds into the Python package so no Node is needed on the target.

```
apps/web/
  index.html  vite.config.ts  tsconfig.json  package.json  package-lock.json  eslint.config.js  stylelint.config.js
  playwright.config.ts  vitest.config.ts  .nvmrc (22)  PINS.md
  tokens/tokens.json                       single source of every design token                              [W2]
  public/                                  logo.svg, favicon.svg (scheme-aware), illustrations/ (3)          [W2]
  placeholder/index.html                   the committed placeholder (carries <meta name="ligandry-placeholder">) [W9]
  scripts/  build-fonts.py gen-tokens.mjs gen-api.mjs check-contrast.mjs check-palette.mjs check-glyphs.mjs ensure-web.mjs licenses.mjs
  src/
    main.tsx
    routes/                                file-based routes; each file is at most 15 lines and imports one feature's `Page`   [W1]
    app/                                   providers (Query, Router, Motion, Theme, Settings), shell/ (Rail, TopBar, StatusStrip,
                                           Inspector, MarginRail), error boundaries, palette/, notices/                            [W1]
    features/
      home/  examples/  screens-list/  settings/                                                                   [W1]
      setup/  engines-manager/  doctor/                                                                            [W3]
      screens-new/target/  screens-new/molecules/  targets/  molecule-sets/                                       [W4]
      screens-new/pocket/                                                                                          [W5]
      screens-new/overview/  screens-new/engines/  screens-new/review/                                             [W6]
      flexibility/                                                                                                  [W7]
      run/  results/  molecule/  consensus/  compare/  record/  export/                                           [W8]
    entities/                              pure, framework-free domain code with unit tests (no React)
      plan/ flexibility/ figure/ units/ scores/ consensus/ engines/   types by W9; helpers by the stream named in the folder README
    shared/
      ui/            design-system components (8.13) and `index.ts`                                                [W2]
      theme/         tokens.ts (generated), motion config, theme provider                                          [W2]
      lib/           format.ts a11y.ts keyboard.ts                                                                 [W2]
                     url-state.ts storage.ts (try/catch wrappers)                                                  [W9]
      api/           client, query-key factory, error mapping to AppError, sse.ts, event reducers                  [W9]
      plan/          usePlan, useDraft, Sentence, DecisionCard, DecisionInbox, Policy, PriceTag, WhyNot             [W6]
      form/          SchemaForm (reads x-ligandry)                                                                  [W6]
      system/        PreflightRow, SystemStepCard, InstallStepRow, CommandPreview, LogViewer, StorageBar             [W3]
      chem/          MoleculeDrawing, BondList, FlexBadge                                                           [W7]
      viewer/        WebGL 2 renderer, camera, box handles, picking, structure readers                                              [W5]
      data/          DataGrid, FilterBar, ScoreCell, RangeBar, PoseList                                            [W8]
      charts/        ChartFrame, SVG chart types (landscape, scatter, agreement, funnel, sparkline)                                            [W8]
    styles/          tokens.css (generated, committed), fonts.css, base.css, forced-colors.css                     [W2]
  (no messages/ here: the one catalogue is ligandry/messages/*.json, 9.4; gen-messages.mjs copies it into the bundle at build)   [W9]
  gallery/           /__gallery entries, one file per component                                                    [W2]
  fake-api/          a small Node server that serves canned plans, install timelines and event streams            [W9]
  e2e/               specs/ fixtures/hosts/HF01..HF14.json fixtures/molecules/ helpers/                            [W10]
  test/              MSW handlers from OpenAPI examples, factories, axe helpers, vitest setup                      [W9, W10]
packages/api-client/ openapi.json (committed), schema.d.ts (generated), events.d.ts, fixtures/                      [W9]
ligandry/web/        build output (not committed except through the release build)                               [W9]
```

### 10.3 Ownership: streams and boundaries

Sixteen streams: ten for the web interface (**W1 to W10**) and six for the Python backend (**B1 to B6**). Each directory has exactly one owner; `CODEOWNERS` encodes this table.

| Stream | Owns | Public surface other streams may use |
|---|---|---|
| **W1** Platform and shell | `app/`, `routes/`, `features/home\|examples\|screens-list\|settings`, `ligandry/messages/ui.json` | `app` providers; `MarginNote`, `NoticeRow`, `InstallPill`, `RunBanner`, `StatusStrip` |
| **W2** Design system | `shared/ui`, `shared/theme`, `shared/lib/{format,a11y,keyboard}`, `styles/`, `tokens/`, `public/`, `gallery/`, font and token scripts | everything exported by `shared/ui/index.ts` |
| **W3** Setup, engines, doctor | `features/setup\|engines-manager\|doctor`, `shared/system`, `ligandry/messages/install.json`, `ligandry/messages/engines.json` (install side) | `SystemStepCard`, `CommandPreview`, `LogViewer` |
| **W4** Target and molecule intake | `features/screens-new/target\|molecules`, `features/targets\|molecule-sets` | `TargetReport`, `IntakeFunnel` as feature exports used by `routes/` only |
| **W5** Pocket and 3D | `features/screens-new/pocket`, `shared/viewer` | `ViewerShell`, `BoxEditor`, `PoseOverlayControls` |
| **W6** Plan, engines, review | `features/screens-new/overview\|engines\|review`, `shared/plan`, `shared/form`, `ligandry/messages/plan.json` | `usePlan`, `useDraft`, `Sentence`, `DecisionCard`, `DecisionInbox`, `SchemaForm`, `PriceTag`, `WhyNot` |
| **W7** Flexibility | `features/flexibility`, `shared/chem`, `ligandry/messages/flex.json` | `MoleculeDrawing`, `BondList`, `FlexBadge`, `FreezeAssistant`, `RigidAcknowledgement`, `FlexHeadline` |
| **W8** Run and results | `features/run\|results\|molecule\|consensus\|compare\|record\|export`, `shared/data`, `shared/charts`, `ligandry/messages/results.json` | `DataGrid`, `ChartFrame`, `ScoreCell`, `PoseList` |
| **W9** API contract and mocks | `packages/api-client`, `shared/api`, `shared/lib/{url-state,storage}`, `entities/*` types, `fake-api/`, `test/` handlers, `ligandry/messages/errors.json`, `scripts/gen-messages.mjs`, `placeholder/`, the OpenAPI codegen | the generated client and the event reducers |
| **W10** QA and infrastructure | `e2e/`, host fixtures, CI configuration, lint rules, visual, a11y and perf pipelines, release checklist | the test commands of 13 |
| **B1** Packaging, security, serve | `pyproject.toml`, `install.sh`, `ligandry/cli.py` (`setup`, `open`, `stop`), `ligandry/api/app.py`, `ligandry/api/session.py`, `tests/test_packaging.py` | `/api/session`, `/api/health`, the served SPA |
| **B2** Installer | `ligandry/installer.py`, `components.py`, `components/*.toml`, `system.py`, `runtime.py`, `ligandry/api/install.py`, `ligandry/api/preflight.py`, `ligandry/_testing/` | `/api/preflight`, `/api/profiles`, `/api/components`, `/api/install/*`, the install event stream |
| **B3** Plan and flexibility | `ligandry/api/plan.py`, `drafts.py`, `ligandry/prep/*` (audit worker), `ligandry/plan/` (Plan, Decisions, Policies), `ligandry/record.py` | `/api/drafts`, `/api/plan`, audit endpoints, `/api/runs/{id}/record\|receipts` |
| **B4** Targets, molecules, samples | `ligandry/api/receptors.py`, `libraries.py`, `samples.py`, `library.py`, `peptides.py`, the depiction worker, the pocket tools | `/api/receptors`, `/api/libraries`, `/api/samples`, depictions |
| **B5** Runs, results, export | `ligandry/api/runs.py`, `events.py`, `poses.py`, `exports.py`, `runstore.py`, `runner.py`, `dlg.py`, `consensus.py`, `export.py` | `/api/runs/*`, results, poses, export jobs, run events |
| **B6** Engines and messages | `ligandry/engines/*` (describe, limits, probe, adapter fixes), `ligandry/api/engines.py`, the message catalogue server | `/api/engines/*`, `/api/messages`, `/api/consensus/presets` |

**Rules that keep eight or more people from colliding:**

1. A directory has one owner. Others change it by pull request approved by the owner (`CODEOWNERS`). Cross-stream edits to a stub are allowed only to add an export.
2. **Contracts are the only coupling.** Server contracts are the generated types in `packages/api-client` (W9). UI contracts are the `index.ts` of each `shared/*` folder. **No deep imports** (`eslint-plugin-boundaries`). A change to a contract is a pull request to its owner with a line in `docs/CONTRACTS_CHANGELOG.md`.
3. **No merge hotspots.** `routes/` is one tiny file per route (file-based routing; no central route list). `messages/` is split by domain and CI fails when a domain uses an id owned by another. `tokens.json` has one owner; others open an issue. There are no barrel files except the public `index.ts`. Generated files are never hand-edited and CI diffs them.
4. **Features do not import features.** A feature imports `entities`, `shared/*` public APIs and itself. Composition happens in `routes/` (and in `app/` for the shell).
5. **Everyone codes against the fake API** (`fake-api/`, W9) and the capability flags (11.5) until the backend exists; a flag that is false shows `Not available yet in this version`.
6. **Contract freeze:** at the start of each milestone W9 publishes the contract version; changes mid-milestone need both owners.
7. **Definition of done** for any screen: its acceptance criteria pass (`AC-*` ids named in the test titles), it appears in `/__gallery` or has a gallery entry for each new component, axe is clean in both themes, its messages are in the catalogue with a contract test, and it works with the keyboard only.

### 10.4 Layering and custom lint rules

`shared` imports nothing from `features`; `entities` imports only `shared/lib`; `features` import `entities` and `shared`; `routes` import `features`. **`entities` contain no React** and carry the unit-tested rules the page is allowed to have (how to render a clause, which glyph a reason code maps to, how to format a number). They contain **no scientific thresholds** (L2).
Custom rules (each has a fixture that fails it): `no-magic-limits` (a literal such as `57`, `256`, `32` used as an engine limit), `no-alert` (`alert`, `confirm`, `prompt`), `no-raw-tofixed` (number formatting outside `shared/lib/format.ts`), `no-direct-eventsource` (only `shared/api/sse.ts` constructs `EventSource`), `no-raw-hex` (colours outside generated token files),
`figure-requires-provenance`, `copy-id-exists` (every `copy('...')` id exists in the catalogue), `no-rigid-assignment` (only `RigidAcknowledgement` may set `mode: 'rigid'`), `no-forbidden-strings` (`-xr`, `--rigid`), `no-cross-feature-import`, `no-inner-html`, plus `jsx-a11y`.

### 10.5 Data layer and state

| Kind | Where |
|---|---|
| Server state | TanStack Query with one key factory (`keys.run(id)`, `keys.results(id, filter, sort)`); stale time 0 for runs, installs and plans, 30 s for catalogues, 60 s for system and engines; the run document is patched by the stream |
| Draft | `useDraft(id)`: Query cache plus an optimistic local patch plus debounced `PUT /api/drafts/{id}` (800 ms) with `If-Match` |
| Plan | `usePlan(draft)`: debounced 250 ms `POST /api/plan`; stale responses dropped by `draft_hash`; immutable keyed by `plan_hash` |
| Live state | stream reducers patch the Query cache and external stores (log ring buffer, device gauge) read through `useSyncExternalStore` |
| UI state | zustand slices (`ui`, `selection`, `viewer`); `persist` in `localStorage` for per-viewer conveniences only, every access in try/catch, and the page renders correctly without it |
| URL state | router search params validated with zod (filters, sort, columns, selected molecule, pose, panel, bond); the filter DSL is `shared/lib/url-state.ts` and writes `;`, `%` and a leading `=` inside a value as `%3B`, `%25`, `%3D` (2.4) |
| Forms | `SchemaForm` over a small JSON-schema subset (type, enum, default, min, max, required, items) plus `x-ligandry`; no general validator library |
| Server-only | drafts, Decisions, acknowledgements, Policies, settings: **nothing scientific lives only in the browser** |

Results use `useInfiniteQuery` with a server keyset cursor and `placeholderData: keepPreviousData`. One wrapper turns both server error shapes (`{detail: string}` and the validation array [N]) and the new error object into `AppError`, then into catalogue text. Mutations are **never optimistic for scientific state** (start a run, apply a freeze). Ids are opaque; libraries are lowercase hex on the server [N] and the client never changes case.

### 10.6 Streams and run state

- **One `EventSource` per page scope** (run, install, doctor, plan audit), constructed only in `shared/api/sse.ts`. Browsers allow about six HTTP/1.1 connections per origin [I]; one stream per tab leaves room. The Status Strip and Home **poll** `GET /api/status` (5 s visible, 30 s hidden, 2 s while an install runs) instead of holding a stream.
- **Snapshot is truth, events are hints.** On entry fetch the snapshot (`GET /api/runs/{id}`, including `last_event_seq` and `epoch`), then open the stream `?after=<last_event_seq>`. The event buffer holds 20,000 events and drops early ones [N]; the client never rebuilds counts from events.
- **Protocol**: envelope `{seq, epoch, ts, scope, type, ...}`; `Last-Event-ID` on reconnect; a changed `epoch` means numbering restarted: discard the cursor and refetch; a named `reset` event means the position was evicted: refetch; a named `end` event means nothing is left to replay.
- **Close on the terminal event** (`run.finished`, `install.finished`, `doctor.finished`) and never reconnect after it (the server hangs on `Last-Event-ID` equal to the last event today [N]; the server must also end the stream when asked for an id at or past the last event).
- **Heartbeat**: the server sends a `: keepalive` comment every 15 s; 30 s of silence switches to snapshot polling every 5 s and shows `stream quiet`. Reconnect with exponential backoff and jitter.
- **Throttling**: events queue and apply once per animation frame; progress coalesced to 4 Hz; log lines go to a 5,000-line ring; `result` events update counters and the top 10 and never trigger a per-row render; hidden tabs close the stream after 30 s and reopen with a snapshot.
- **Validation**: every event is parsed by a zod discriminated union on `type`; unknown types are ignored with a development warning (forward compatible).

### 10.7 Schema-driven forms (`x-ligandry`)

The form generator reads each engine's JSON schema plus annotations the backend adds to `schema()` (B6):

| Annotation | Meaning |
|---|---|
| `label`, `help` (one sentence), `unit` | what the person reads |
| `level`: `basic`, `advanced`, `managed` | where it appears (managed fields are read-only in Review) |
| `group` | Search effort, Search region, Scoring, Protein, Hardware, Reproducibility, Results |
| `recommended: {min, max}` | the band drawn on the control, separate from the hard limit |
| `engine_default` | what `Reset` restores (differs from Ligandry's default for `gbest`, `thread`, `savings_per_complex`, `num_workers` [N]) |
| `requires`, `visible_if` | cross-field rules (`flexdist` needs `flexdist_ligand`; `sd` needs heuristics off); only these two are evaluated locally, with a tiny expression evaluator; semantic validation is the server's |
| `presets` | named value sets with per-count time estimates and evidence chips |
| `warnings` | rule ids the parameter takes part in |
| `cost_hint` | what the parameter costs, for `PriceTag` |

Applying a preset patches the values; the preset chip becomes `Custom` as soon as the values stop deep-equalling it; `Reset` returns the engine default. A property without annotations is shown only with Expert controls on.

### 10.8 The viewer (first-party WebGL 2)

`shared/viewer` is first-party code with no 3D library. `ViewerShell` (frame, controls, legend, text twin) and `ViewerStage` (the focusable region, canvas, overlays, toolbar) are always loaded (about 7 KB gzip); the controller `webgl-viewer.ts` and everything it needs load lazily in their own chunk. The controller owns the GL context, builds the scene from props (`scene.ts`: spheres, cylinders, picks), keeps the camera rig (turntable, damped), fades poses, picks on the CPU (a ray against the sphere list), runs the box drag (`boxDrag.ts`) and writes the overlays' DOM directly: React holds no per-frame state. Colours are palette slots read from the CSS custom properties (re-read on a theme change; forced colours draw in the system ink). The box handles are DOM elements positioned by projection, which is why they keep the page's focus ring and hit targets; a drag calls `onBoxChange` once, at release.
Poses load as SDF (or HETATM text) and the receptor as PDB; the receptor is cached across molecules; dispose on route exit; a lost-context handler. The viewer never owns state: the camera is local; everything else lives in zustand and the URL. The 3D handles are a pointer enhancement (`aria-hidden`); the numeric panel and the handle buttons are the accessible path.

### 10.9 Build, packaging, serving

- `npm run build` writes hashed assets to `ligandry/web/` (`emptyOutDir`); `index.html` is served `Cache-Control: no-cache`; hashed assets `immutable`. `pyproject.toml` `package-data` gains `web/**`. `apps/web/scripts/ensure-web.mjs` copies the committed placeholder when no build exists so Python tests run without Node; `ligandry serve` detects the placeholder and refuses to serve it (3.2).
- The existing hosting test expects `<title>Ligandry</title>` and the SPA fallback for `/screens/new/target` [V]; the built `index.html` keeps that title.
- CI asserts the built wheel contains `ligandry/web/index.html` and that `packages/api-client` is in sync with `GET /openapi.json` (a diff fails the build).
- Dev: `vite` proxies `/api` to `127.0.0.1:8000`; `LIGANDRY_DEV=1` makes the server accept a fixed dev token on loopback only.
- Source maps are not shipped; a `licenses.json` is generated from the lock file and shown in About.

---

## 11. Backend contract

Starting point [V]: 23 operations in the live OpenAPI document (counted from the routers: health, system, components, engines with schema and health, libraries with paths, kmers, list, get and delete, runs with start, restart, list, get, stop, pause, resume, events, results and CSV, and export script); five routers (`install`, `plan`, `poses`, `receptors`, `samples`) are 190 to 205-byte stubs; every handler except `events` is a blocking `def`; no auth, no CORS; two error shapes; no response models.
Status column: **exists** (usable as is), **change** (exists, needs the change named), **new**. Priority: **P0** blocks the first-run path or directive 2, **P1** a credible product, **P2** later. **M** is the milestone (12). **Stream** is the owner (10.3).

### 11.1 Rules for the whole API

1. **Response models for everything** (Pydantic), including the event unions and the error object, so `openapi-typescript` generates real types. A backend test fails if a new endpoint lacks a response model; every emitted event validates against its schema.
2. **One error object** `{code, severity, title, cause, effect, fixes[], raw, subject}`; the two current shapes (`{detail: string}` and the validation array [N]) are wrapped into it.
3. **No server file paths in the public contract** (SEC-8): upload, or browse inside a sandboxed root. `RunIn.receptor` and `LigandIn.path` become ids; `POST /api/libraries/paths` is removed from the public API after M3.
4. Opaque **lowercase** ids; ISO-8601 timestamps beside the current epoch floats during the transition; durations in seconds; sizes in bytes; units named in field names (`_kcal_mol`, `_angstrom`).
5. **Values:** `null` means missing; non-finite numbers are `{"nonfinite": "nan"|"inf"|"-inf"}`; every score carries `direction` and `unit`; every estimate carries `evidence`.
6. **Cursor pagination** (`cursor`, `limit`, `sort`, `filter`, `q`) on anything that can exceed 1,000 rows; `total` and `total_is_estimate`.
7. Handlers that wait are `async` or run as **jobs**; anything over 300 ms returns a job id and streams progress (plan for large sets, ingest, doctor, export, bundle).
8. **Stable ids** for notices and codes (`ADG-*`, `GN-*`, `VG-*`, `B2-*`, `DB-*`, `X-*`, `T-*`, flexibility flags, `E_*`) listed in the catalogue.
9. **One door** (FX-7): `POST /api/runs` takes `{plan_id}`; the legacy body passes the same audit and Decision gate until it is removed; no prepared file reaches an engine without an audit record.
10. **Drafts** use JSON merge patch with an `ETag` and `If-Match`. **Plans** are immutable and carry `plan_id` and `plan_hash`.
11. **Capability flags** in `GET /api/system` (11.5).

### 11.2 Endpoint catalogue

**Session, system, status, settings, messages**

| Method and path | Status | Pri | M | Stream | Purpose |
|---|---|---|---|---|---|
| `POST /api/session` | new | P0 | M1 | B1 | exchange the one-time token for the cookie; Origin and Host allow-list on mutating routes |
| `DELETE /api/session` | new | P0 | M1 | B1 | quit and sign out (revokes the session, stops the screens and their engines, then the server; SEC-7) |
| `GET /api/health` | exists | | | B1 | liveness and version; `web` (`built`, `placeholder` or `missing`) is the page the server mounted when it started and does not follow later changes on disk; `uptime_s` is measured on the monotonic clock |
| `GET /api/system` | change | P0 | M1 | B2 | add Ubuntu `VERSION_ID`, glibc, kernel, WSL kind, RAM, free disk per mount and filesystem types, driver CUDA version and `nvidia-smi` stderr, per-GPU index and free VRAM, OpenCL platforms, fetchers, CPU affinity and cgroup limits, proxy settings, each with its `source`; plus `capabilities` |
| `GET /api/status` | new | P0 | M1 | B2 | the polled strip: connection, per-GPU free VRAM and utilisation (null with a reason), open Decision count (of the drafts' last Plans), the `attention` count (the length of the list of `GET /api/home/attention`, snoozed items left out), install state, free disk, engine states with `has_selftest` |
| `GET /api/home` | new | P1 | M2 | B3 | next best action (rule id plus card) and the first three items of the attention list that the card is not already about, with `attention_more` (2.5) |
| `GET /api/home/attention` | new | P1 | M2 | B3 | the whole attention list: every notice that is not snoozed, most pressing first, the item of Home's card included; the notices bell reads it (7.3) and its length is the `attention` count of `GET /api/status` |
| `POST /api/home/attention/{id}/snooze` | new | P1 | M2 | B3 | snooze one non-blocking item for 7 days (`days` is 7 and nothing else; 404 for an item that does not exist now, 409 `BLOCKING` for one that cannot be snoozed); the snoozes are the only thing stored (`<data>/notices.json`) |
| `DELETE /api/home/attention/snoozes` | new | P1 | M2 | B3 | forget every snooze (Settings, Advanced, `Reset snoozed notices`); answers `{ ok, cleared }`, the number of notices that were snoozed and are listed again |
| `GET /api/devices` | new | P1 | M3 | B2 | GPUs with stable ids, names, free memory, utilisation and **the index base each engine uses** |
| `GET /api/network`, `POST /api/network/test` | new | P1 | M1 | B2 | online state; per-host probe with timings |
| `GET /api/settings`, `PUT /api/settings` | new | P1 | M1 | B1 | settings of 7.4 (secrets write-only), with `not_applied`: the settings that are stored and shown but read by nothing in this version, each with its sentence |
| `GET/POST/PUT/DELETE /api/settings/policies` | new | P1 | M4 | B3 | named Policies (2.8) |
| `GET /api/messages` | new | P1 | M1 | B6 | the catalogue (codes to sentences), by domain |
| `GET /api/storage`, `POST /api/storage/clean` | new | P1 | M5 | B2 | usage by category; previewed cleanups of caches Ligandry created |
| `GET /api/jobs/{id}`, `GET /api/jobs/{id}/events`, `POST /api/jobs/{id}/cancel` | new | P0 | M1 | B1 | generic jobs used by ingest, plan audit, doctor, export, bundle, redock |

**Preflight, installation, components, doctor**

| Method and path | Status | Pri | M | Stream | Purpose |
|---|---|---|---|---|---|
| `GET /api/preflight`, `POST /api/preflight/recheck` | new | P0 | M1 | B2 | checks `P01` to `P17` with id, status, measured values, fixes; recheck listed ids only |
| `GET /api/profiles` | new | P0 | M1 | B2 | `starter` plus `minimal`, `docking`, `full`, `hpc-worker` resolved for this host: display name, size, time, evidence |
| `GET /api/components` | change | P0 | M1 | B2 | add `title`, `why`, `download_mb`, `disk_mb`, conditional dependencies, `min_glibc`, `cuda_min`, `needs_tools`, `needs_libs`, health (not just state), versions, checksums; split `reasons` into `notes` and `caveats` (a working autodock-gpu is rated "caveats" by an info note today [N]) |
| `POST /api/install/plan` | new | P0 | M1 | B2 | dry run: steps, sizes, time, hosts, prerequisites, `needs_input` blocks; returns `plan_hash` |
| `POST /api/install` | new | P0 | M1 | B2 | start (`plan_hash` required); 409 with the running install's id when locked |
| `GET /api/install/current`, `GET /api/install/{id}`, `GET /api/install/{id}/events` | new | P0 | M1 | B2 | state, journal summary, event stream |
| `POST /api/install/{id}/pause`, `/resume`, `/cancel`, `/retry-step` | new | P0 | M1 | B2 | control (3.10) |
| `POST /api/components/{id}/repair` | new | P1 | M1 | B2 | re-run failing steps or rebuild for this computer |
| `DELETE /api/components/{id}` | new | P1 | M1 | B2 | uninstall with dependants check and a preview |
| `GET /api/components/lock`, `POST /api/components/lock` | new | P1 | M1 | B2 | export and apply `components.lock` |
| `POST /api/components/bundle` | new | P2 | | B2 | offline bundle |
| `POST /api/doctor`, `GET /api/doctor/report` | new | P1 | M1 | B2 | job: preflight + self-tests + optional test screen; the redacted support report preview |

**Engines and consensus**

| Method and path | Status | Pri | M | Stream | Purpose |
|---|---|---|---|---|---|
| `GET /api/engines` | change | P0 | M3 | B6 | add `describe()`: card sentences (protein and molecule lines), `limits` with `source` and `checked_at`, `quality_bands`, `reads_file`, capability tokens, devices, version, health |
| `GET /api/engines/{id}/schema` | change | P0 | M3 | B6 | `x-ligandry` annotations (10.7); fix `maps_fld` marked required, the GNINA `cnn_scoring` enum (`metrorescore`, `metrorefine`), mark `variant` as ignored until honoured |
| `GET /api/engines/{id}/health` | change | P1 | M1 | B6 | decode glibc, GLIBCXX and exec-format errors (reported healthy today [N]); initialise CUDA through the cudart probe |
| `POST /api/engines/{id}/selftest` | new | P0 | M1 | B6 | a real one-second docking; returns timing and the probed limits |
| `POST /api/engines/{id}/probe-limits` | new | P0 | M4 | B6 | N and N+1 torsions, N and N+1 atoms (0.5 s each [N]) |
| `GET /api/consensus/presets` | new | P1 | M5 | B6 | named recipes with formulas, direction, URL-safe ids |

**Targets (receptors) and pockets**

| Method and path | Status | Pri | M | Stream | Purpose |
|---|---|---|---|---|---|
| `POST /api/receptors` | new | P0 | M3 | B4 | multipart upload (`.pdb .cif .pdbqt`, gz) or `{pdb_id}` fetch (online only) |
| `GET /api/receptors`, `GET /api/receptors/{id}` | new | P0 | M3 | B4 | list; the analysis document: chains with sequence and kind, hetero groups, waters, ions, altlocs, models, gaps, hydrogens, non-standard residues, disulfides, atoms, bounding box |
| `PATCH /api/receptors/{id}` | new | P0 | M3 | B4 | choices: chains, model, altloc, waters, hetero keep or remove, pH, histidine states |
| `GET /api/receptors/{id}/structure` | new | P0 | M3 | B4 | cleaned structure for the viewer (`format=pdb\|cif`) |
| `POST /api/receptors/{id}/prepare` | new | P0 | M3 | B4 | prepare now; returns what was done |
| `POST /api/receptors/{id}/box/suggest` | new | P0 | M3 | B4 | `mode = ligand\|residues\|pocket\|blind` returns centre, size, rationale |
| `POST /api/receptors/{id}/box/check` | new | P0 | M3 | B4 | contains picked items, buried fraction, grid points per axis, per-engine ceilings, cost (maps MB, seconds with evidence) |
| `POST /api/receptors/{id}/pockets` | new | P1 | M4 | B4 | ranked pockets from the geometric scan (labelled Not verified) |
| `POST /api/receptors/{id}/redock` | new | P1 | M5 | B4 | the trust check: re-dock the reference molecule, return the RMSD |
| `DELETE /api/receptors/{id}` | new | P1 | M3 | B4 | delete (refuses while a screen references it) |

**Molecule sets**

| Method and path | Status | Pri | M | Stream | Purpose |
|---|---|---|---|---|---|
| `POST /api/libraries` | change | P0 | M3 | B4 | add `.csv` (column mapping) and `.gz`; validate SMILES with line numbers; per-file result; stream and resume; progress as a job |
| `GET /api/libraries/{id}` | change | P0 | M3 | B4 | cursor, sort, filter, search; descriptors (MW, heavy atoms, RDKit rotatable bonds, HBD, HBA, logP, charge); `smiles` for SDF inputs; `is_3d` for all formats; a **paged store** instead of re-reading `library.json` [N] |
| `GET /api/libraries/{id}/funnel`, `/problems` | new | P0 | M3 | B4 | read, valid, unique, selected with reasons; downloadable problem list |
| `POST /api/libraries/{id}/depictions` | new | P0 | M3 | B4 | 2D coordinates and bond lists for up to 50 names (a long-lived RDKit worker) |
| `POST /api/libraries/{id}/subset` | new | P1 | M3 | B4 | random N with seed, or a selection or query, as a new set |
| `PATCH /api/libraries/{id}/ligands/{name}` | new | P1 | M3 | B4 | role (control binder or non-binder; `clear_role` takes it away), tags, `salt_choice` (`largest` recomputes the entry as one piece, `reject` keeps it out of every selection) |
| `POST /api/libraries/{id}/validate` | new | P1 | M3 | B4 | check again the rows a cancelled or failed check never reached (200 with the summary; 503 `E_WORKER_UNAVAILABLE` without the chemistry worker) |
| `POST /api/libraries/kmers` | change | P1 | M3 | B4 | preview mode with live counts; provenance per piece; duplicates list |
| `DELETE /api/libraries/{id}` | change | P1 | M3 | B4 | refuse while a screen references it |
| `POST /api/libraries/paths` | change | P0 | M3 | B4 | **removed** from the public contract after M3 (SEC-8) |

**Drafts and plans**

| Method and path | Status | Pri | M | Stream | Purpose |
|---|---|---|---|---|---|
| `POST /api/drafts`, `GET /api/drafts`, `GET/PUT/PATCH/DELETE /api/drafts/{id}` | new | P0 | M3 | B3 | server-side wizard state, `ETag` and merge patch |
| `POST /api/plan` | new | P0 | M3 | B3 | validate and plan a draft: notices, decisions, Sentence tokens, estimates, per-engine effective parameters and command lines, `reads_file`, flexibility headline and histogram, reuse (maps, prepared files); immutable `plan_id` and `plan_hash` |
| `GET /api/plan/{id}` | new | P0 | M3 | B3 | read a plan |
| `GET /api/plan/{id}/ligands` | new | P0 | M4 | B3 | the ledger (cursor, sort, filter): per-molecule audit summary and one status per engine; `filter` is clauses joined by `;` (`free:3..4`, `free>=3;free<=4`, `free in 3,4`; fields `free`, `rdkit_strict`, `atoms`, `heavy_atoms`, `torsdof`), a molecule with no count never matches, a bad clause is 422, and the answer's `applied.filter` says what was served |
| `GET /api/plan/{id}/ligands/{name}/audit` | new | P0 | M4 | B3 | the full audit record (5.6) plus drawing data |
| `POST /api/plan/{id}/ligands/{name}/whatif` | new | P1 | M4 | B3 | the effect of a rule or freeze before applying |
| `POST /api/plan/rules/preview` | new | P1 | M4 | B3 | match counts for a named rule or SMARTS across the set; the no-match warning |
| `GET /api/plan/{id}/events` | new | P1 | M4 | B3 | streamed audit for large sets (`plan.audit.ligand`) |

**Runs (screens)**

| Method and path | Status | Pri | M | Stream | Purpose |
|---|---|---|---|---|---|
| `POST /api/runs` | change | P0 | M3 | B5 | `{plan_id}`; 409 `PLAN_STALE` or `DECISIONS_OPEN`, 409 `PLAN_STARTED` (that plan already has a screen in progress), 503 `E_SHUTTING_DOWN`; the legacy body passes the same gate |
| `GET /api/runs` | change | P1 | M2 | B5 | paged, filter by status, tag, text |
| `GET /api/runs/{id}` | change | P0 | M2 | B5 | add expected totals per engine, per-engine state, stage, `paused`, funnel, effective seeds, versions, host and GPU, `last_event_seq`, `epoch`; reconcile `running` with no process after a restart [N] |
| `PATCH /api/runs/{id}`, `DELETE /api/runs/{id}` | new | P1 | M5 | B5 | rename, notes, tags; delete with a disk-usage preview |
| `POST /api/runs/{id}/duplicate` | new | P1 | M5 | B5 | a draft from the stored plan (`Duplicate with changes`) |
| `POST /api/runs/{id}/stop`, `/pause`, `/resume`, `/restart` | change | P0 | M2 | B5 | honest semantics (6.1), `paused` visible, restart from the stored plan, atomic check-then-launch |
| `GET /api/runs/{id}/ledger` | new | P0 | M2 | B5 | stage counts and failures grouped by reason, with retry actions |
| `POST /api/runs/{id}/retry` | new | P1 | M5 | B5 | retry listed items |
| `GET /api/runs/{id}/log` | new | P1 | M2 | B5 | the persisted log, range and filter |
| `POST /api/runs/{id}/followup` | new | P1 | M5 | B5 | a prefilled draft from a selection |
| `GET /api/runs/{id}/events` | exists | P0 | M2 | B5 | keep; fix the hang; add `epoch`, `reset`, `end`, keep-alive |
| `GET /api/runs/{id}/record`, `GET /api/runs/{id}/receipts` | new | P0 | M4 | B3 | the sealed Record; receipts with verdicts |

**Results, poses, ranking, comparison, export**

| Method and path | Status | Pri | M | Stream | Purpose |
|---|---|---|---|---|---|
| `GET /api/runs/{id}/results` | change | P0 | M2 | B5 | cursor, direction-aware sort, filter, `q`, fields; failed rows with `error` and code; flexibility fields on every row; the eight `Figure` states |
| `GET /api/runs/{id}/results/summary` | new | P1 | M3 | B5 | the hit-rule result, control values and spread, counts |
| `GET /api/runs/{id}/results/aggregates` | new | P1 | M5 | B5 | histogram bins, 2D bins, Spearman matrix, top-N overlap |
| `GET /api/runs/{id}/results/{ligand}` | new | P0 | M2 | B5 | all engines, scores with units and spread, extras, notices, convergence, GNINA pose-choice |
| `GET /api/runs/{id}/results/{ligand}/poses` | new | P0 | M5 | B5 | clusters, runs, per-pose scores, RMSD |
| `GET /api/runs/{id}/poses/{pose_id}` | new | P0 | M5 | B5 | the pose as SDF (default), PDB, PDBQT or mmCIF with frame metadata; **404** for unknown, never another molecule |
| `GET /api/runs/{id}/receptor` | new | P0 | M5 | B5 | the prepared receptor in the docking frame |
| `GET /api/runs/{id}/results/{ligand}/energy` | new | P1 | M5 | B5 | the parsed breakdown or `not_available` with a reason (fix the positive-energy cluster parse [N]) |
| `GET /api/runs/{id}/results/{ligand}/contacts` | new | P1 | M5 | B5 | distance-based residues now; typed contacts when an analysis worker exists |
| `GET /api/runs/{id}/results/{ligand}/flex` | new | P0 | M4 | B3 | the audit plus engine-confirmed count plus the I11 verification |
| `GET /api/runs/{id}/results/{ligand}/explain?field=` | new | P1 | M5 | B5 | the five-part provenance text of one figure |
| `GET/POST /api/runs/{id}/ranking` | new | P1 | M5 | B5 | saved weights and normalised columns; save custom weights |
| `GET /api/compare?a=&b=` | new | P1 | M5 | B5 | Plan diff, comparability gate, per-molecule table, summary statistics |
| `POST /api/runs/{id}/exports`, `GET /api/exports/{id}` | new | P1 | M5 | B5 | an export job from "what" and "include"; the streamed zip |
| `GET /api/runs/{id}/report` | new | P1 | M5 | B5 | the HTML report with print CSS |
| `POST /api/export/script` | change | P1 | M5 | B5 | accept a run or plan id; cover every engine; carry all options |

**Samples**

| Method and path | Status | Pri | M | Stream | Purpose |
|---|---|---|---|---|---|
| `GET /api/samples`, `POST /api/samples/{id}/open` | new | P0 | M2 | B4 | the Example and the rehearsal set: creates target, molecule set and a plan from real files |

**Totals, counted by script over the tables above [V]:** 118 operations: 97 new, 19 changed, 2 existing (`GET /api/health` and `GET /api/runs/{id}/events`); by priority 66 P0 (51 of them new), 50 P1, 1 P2, and `GET /api/health` unprioritised. P0 is the minimum for the first-run path and directive 2.

### 11.3 Event scopes and types

One stream per page scope. Envelope `{seq, epoch, ts, scope, v:1, type, ...}`; `seq` increases per stream; `epoch` changes when numbering restarts; terminal events end the stream; `: keepalive` every 15 s. Log lines are not in the event ring: they are in the persisted log and arrive as `log.batch` with an `offset`.

| Scope (URL) | Event types and payload |
|---|---|
| **install** `/api/install/{id}/events` | the types of 3.11 |
| **run** `/api/runs/{id}/events` | `run.started {plan_id, engines, total, expected{engine: n}}`, `run.stage {stage, state, counts}`, `prep.ligand {name, free_bonds, flags[], seconds, ok, error?}`, `prep.finished {by_reason}`, `engine.started`, `engine.progress {engine, done, total, rate, eta_s?, source: engine_log\|batch}`, `result {engine, ligand, status, score?, error?, flex{free_bonds, engine_confirmed?}}`, `notice {id, severity, subject, text}` (engine warnings parsed, e.g. `ADG-BUDGET-CAP`), `log.batch {engine, ligand?, offset, lines[]}`, `decision.opened`, `run.pausing`, `run.paused`, `run.resumed`, `run.stopping`, `engine.finished {engine, status, message?}`, `run.finished {status, counts, error?}` |
| **job** `/api/jobs/{id}/events` (plan audit, ingest, doctor, export, bundle, redock) | `job.progress {phase, done, total}`, `plan.audit.ligand {name, free_bonds, flags[], prep_seconds}`, `library.ingest.progress {read, valid, problems, duplicates}`, `doctor.step {id, status, detail}`, `job.finished {status, result_ref}` |
| (any) | `reset {as_of}`, `end` |

Polled, not streamed: `GET /api/status` (GPU samples, health changes, interrupted install, driver or GPU changed).

### 11.4 Key payloads (shape, not final code)

```ts
type Evidence = 'measured_here' | 'your_history' | 'engine_docs' | 'estimate' | 'unverified'
type Severity = 'info' | 'heads_up' | 'decision' | 'blocker' | 'failure' | 'invalid'
type FigureState = 'value'|'zero'|'estimated'|'missing'|'not_applicable'|'nonfinite'|'pending'|'failed'

interface Figure { state: FigureState; value?: number; unit?: string; direction?: 'lower_better'|'higher_better'
                   reason?: string; raw?: string; uncertainty?: {low:number; high:number}; evidence?: Evidence; basis: string }

interface Fix { id: string; label: string; kind: 'apply'|'navigate'|'command'|'link'|'recheck'
                patch?: JsonPatch[]; to?: string; command?: { text: string; needs_root: boolean }; check_ids?: string[] }

interface Notice { id: string; severity: Severity; title: string; cause?: string; effect?: string; raw?: string
                   subject?: { kind: 'engine'|'ligand'|'target'|'box'|'plan'|'component'; id: string }
                   fixes: Fix[]; evidence?: Evidence; persistent: boolean }

interface Decision { id: string; kind: 'over_limit'|'rigid_ack'|'rigid_body_found'|'supplied_pdbqt'|'engine_cannot_honour'
                     |'hetero_group'|'nonstandard_residue'|'msa_server'|'box_conflict'|'over_limit_remainder'|'prep_failed'|'metal_model'|'salts'
                     question: string; required: boolean
                     options: { id: string; label: string; consequence: string; recommended?: boolean; patch: JsonPatch[]; needs_ack?: boolean
                                available?: boolean; why_not?: string | null }[]            // available false: listed, with its reason, and not the person's to choose now (2.8)
                     affects: { ligands: number /* 0: the protein, an engine or the screen as a whole */; engines: string[]; ligand_names?: string[] | null }
                     step?: 'target'|'pocket'|'molecules'|'engines'|'flexibility'|'review'; ligands?: string[]; link?: Fix | null
                     answered_by?: { option: string; at: string; policy?: string; reason?: string } }

interface SentenceToken { text: string; status?: 'default'|'chosen'|'decision'; ref?: { step: 'target'|'pocket'|'molecules'|'engines'|'flexibility'; field: string } }

interface Plan { plan_id: string; plan_hash: string; draft_id: string; draft_hash: string; valid: boolean; can_start: boolean
                 sentence: SentenceToken[]; sentence_plain: string
                 notices: Notice[]; decisions: Decision[]
                 steps: { id: string; title: string; seconds: Range; evidence: Evidence; reuse?: string }[]
                 estimates: { seconds: Range; disk_mb: number; vram_mb?: number; evidence: Evidence }
                 engines: { id: string; effective_params: Record<string, unknown>; command: string[]; honours: Record<string, 'honoured'|'changed'|'n/a'>
                            limits: Limits; reads_file: 'pdbqt'|'sdf'|'smiles' }[]
                 flexibility: { headline: SentenceToken[]; mode: 'flexible'|'custom'|'rigid'; ack?: Ack
                                histogram: number[]; median: number; max: number
                                completeness: { audited: number; of: number; method: string; seed?: number; remaining_policy?: string } }
                 policies_applied: { decision: string; policy: string }[]
                 reuse: { maps?: string; prepared?: number } }

interface Limits { max_torsions: number; max_atoms: number; max_atom_types: number; source: 'probe'|'headers'|'table'
                   engine_version: string; checked_at: string }

interface FlexAudit { schema: 1; ligand: string; source: { kind: string; conformer: string; input_sha: string }
  options: Record<string, unknown>; options_hash: string
  counts: { free: number; rdkit_strict: number; rdkit_nonstrict: number; torsdof: number; polar_h: number; ring_torsions: number
            frozen: number; cut: number; merged_h: number; atoms: number; pseudo_atoms: number }
  bonds: { a: number; b: number; atoms: string; state: 'free'|'frozen'|'cut'; reason?: string; sub?: string; overridable?: string; trivial?: boolean }[]
  drawing: { atoms: { i: number; el: string; x: number; y: number }[]; viewBox: string }
  limits: Record<string, { free: number; max: number; atoms: number; max_atoms: number; ok: boolean }>
  flags: string[]; penalty_kcal: { per_free_bond: number; total: number }
  requested: { freeze_applied: unknown[]; freeze_ignored: unknown[] }
  engine_confirmed?: Record<string, { value: number; basis: 'engine'|'estimated' }>; frozen_verified?: { ok: boolean; max_change_deg: number } | { state: 'not_verifiable'; reason: string } }

interface PreflightCheck { id: string /* 'P05' */; group: 'computer'|'gpu'|'disk'|'network'|'tools'|'permissions'
                           status: 'ok'|'note'|'fix'|'blocked'; title: string; measured: Record<string, string|number>; how_we_know: string; fixes: Fix[]; evidence?: Evidence }
```

### 11.5 Capability flags

`GET /api/system` returns `capabilities` as booleans; each interface feature is behind one and shows a `Why?` when false: `session_token`, `plan_api`, `install_api`, `samples`, `receptor_upload`, `receptor_keep_hetero`, `receptor_flex`, `box_suggest`, `box_drag`, `pocket_scan`, `redock_check`, `depictions`, `csv_gz_intake`, `flex_audit`, `streaming_audit`, `bond_freeze`, `fixed_shape_mode`, `limits_probe`,
`engine_progress_per_ligand`, `stop_keeps_partial`, `replicate_runs`, `typed_contacts`, `pose_serving`, `pose_validity`, `receipts`, `consensus_custom`, `export_jobs`, `offline_bundle`, `remote_backends`, `cabs_flex`, `cabs_peptide`, `cabs_dock` (the last three follow the optional `cabs-flex` component: false shows the install fix, never a hidden control). **`fixed_shape_mode` MUST be false until the audit worker ships** (FX-2).

### 11.6 Engine and preparation changes the interface's promises depend on

From the notes' defect lists; each is a promise that fails visibly without it.

| Change | Why the interface needs it | Pri | Stream |
|---|---|---|---|
| Worker returns the audit of 5.6 built from the same Meeko setup that writes the PDBQT; `BRANCH` count not `TORSDOF`; parse-back (I1 to I3, I9, I14) | directive 2 | P0 | B3 |
| Meeko options plumbed (amides, macrocycles, rigidify rules, single-bond freeze via the bond-typer hook, Meeko pinned with golden tests) | 5.4 | P0 | B3 |
| PDBQT intake audit and `RIGID_BODY`, `SUPPLIED_FILE_UNAUDITED` flags; no stale reuse by `options_hash`; `_adopt_existing` checks it (I5, I7, I8) | 4.3, 5.9 | P0 | B3 |
| AutoDock-GPU adapter captures `Error:` lines from the log into the per-molecule error (`more than 57`) | 5.7, 6.1 | P0 | B6 |
| Probed limits at install and on demand; `describe()` returns them with date | 5.1 | P0 | B6 |
| The grid builder stops passing macrocycle glue types (`CG0`, `G0`) to AutoGrid4, which fails every AutoDock-GPU molecule in the library today [N] | 5.4 | P0 | B5 |
| GNINA `cnn_scoring` menu uses `metrorescore` and `metrorefine`; the PDBQT is handed to GNINA when settings differ from defaults; `--out_flex` when flexible side chains are on | 4.4, 5.8 | P0 | B6 |
| Box and spacing validated before map building (limits per engine) | 4.2 | P0 | B4 |
| Run state reconciled after a restart; logs persisted; the seed always recorded; engine versions recorded | 6.1 | P0 | B5 |
| Run addressable by plan: `POST /api/runs {plan_id}`; the stored plan used for restart (not a receptor path) | 4.6, 6.1 | P0 | B5 |
| DLG parser accepts positive energies and the flexible-residue lines | 6.4 | P1 | B5 |
| Per-molecule progress for AutoDock-GPU parsed from its log; batches sized by estimated duration and bucketed by free bonds | 4.4, 6.1 | P1 | B5 |
| Frozen-bond verification on poses (I11), including the PDBQT atom map for AutoDock-GPU (built 2026-11-21: `ligandry/frozen_check.py`) | 5.10 | P1 | B3 |
| DynamicBind poses collected; the Boltz-2 alignment fetched once per protein; `no_relax` and `num_workers` hidden in screening mode | 6.5, 4.4 | P1 | B6 |

### 11.7 Security (the model of 3.5, as server tests)

Required tests (B1): a request with a wrong `Host` (DNS rebinding) is refused; a mutating request with a foreign `Origin` is refused; no cookie yields 401 on every route except `/api/health` and `/api/session`; a multipart upload without `X-Ligandry-Upload` is refused; no `Access-Control-Allow-*` header on any response; the token cannot be reused;
the fault-injection module is absent from the built wheel; the server refuses to start as root without the flag. These are `HT19`.

---

## 12. Build order

Rules that fix the order [D]:
1. **Packaging and security first.** The wheel must contain the interface and the launcher must have `uvicorn` (3.2); the session and Origin model (3.5) exists before any install endpoint.
2. **The flexibility audit backend (B3) is scheduled before M2 ends, ahead of every other backend item** (FX-4). Until it ships, `fixed_shape_mode` and `flex_audit` are false, the UI offers **no** rigid path, and it shows the written count that today's API already returns (`extras.rotatable_bonds`).
3. **The interface starts on today's API** (M2) and on the fake API (everything else); every feature sits behind a capability flag.
4. **A usability gate precedes the full build**: the thin slice (M2) is put in front of novices before M3 starts (risk R1).
5. No calendar estimates are given: none are measured. The actuals of M0 and M1 set the planning numbers for the rest.

| M | Name | Web deliverables | Backend needs | Exit criteria (all must hold) |
|---|---|---|---|---|
| **M0** | Skeleton | W2: tokens, fonts, `shared/ui` primitives, gallery. W1: shell, router, providers, error boundaries, palette skeleton, Status Strip static. W9: codegen pipeline, fake API scaffold, fixtures, message catalogue loader. W10: CI, lint rules with failing fixtures, Playwright infrastructure, visual baseline pipeline. **Spikes** (S1 to S4 below) | B1: packaging fix, session, security tests, detached server, placeholder refusal. B-all: response models for today's 23 operations | `/__gallery` renders every M0 component in two themes and two densities; the wheel contains `ligandry/web/index.html` and `import uvicorn` works in the launcher; HT19 passes; every lint rule has a failing fixture; `PINS.md` records the probe build; spike results recorded |
| **M1** | Setup | W3: all `SETUP.*`, `ENGINES`, `DOCTOR`. W1: Home state A and B, Notices, Settings, Status Strip live. W10: host simulator, `HF01` to `HF14`, fault injection | B2: preflight, profiles, install API, journal, lock, events, atomic state, manifests; B6: selftest, health decode; B1: `ligandry setup\|open\|stop` | **T1 passes on the real WSL2 host** with the real command (a local file for `<INSTALL_URL>`); every state of 3.7 has a passing spec named by its id; the owner's real `~/.ligandry` is only ever verified read-only by hand (CI uses temporary prefixes) |
| **M2** | Live and Results on today's API (**the thin slice**) | W8: `RUN.LIVE`, `RUN.PROBLEMS`, `RESULTS` (client-paged), `MOLECULE` without the Pose tab. W1: `SCREENS`, `EXAMPLES`. W9: the SSE client with snapshot protocol | B5: event-hang fix, run snapshot, persisted logs, run reconcile; B4: samples (the Example); **B3: the audit worker underway** | **Usability gate A**: 5 novices complete install and the Example with no outside lookup and answer the results questions of T4; every question asked aloud is logged and fixed before M3 |
| **M3** | New screen, steps 1 to 4 and 6 | W4: target, molecules, lists. W5: pocket (numeric, residue and molecule modes complete; drag behind `box_drag`). W6: overview, engines, review, `usePlan`, `useDraft`, Sentence, Decision inbox, SchemaForm | B4: receptors, libraries, box; B3: drafts, plan API, Decisions; B5: runs by `plan_id`; B6: engine `describe()`, schemas | the Example is run through the wizard; HT08, HT09, HT10, HT12, HT20 pass; the legacy body is gated |
| **M4** | Flexibility (directive 2 in full) | W7: all of section 5. W8: receipts and record. W6: Policies UI | B3: audit endpoints, whatif, rules preview, freeze, record, receipts; B6: probe-limits; B5: engine-confirmed counts | `I1` to `I15`, `U1` to `U14` and `HT03` to `HT07`, `HT15`, `HT17`, `HT18`, `HT21` pass; **usability gate B**: T1 to T4 on the full journey with the rehearsal set |
| **M5** | Poses, consensus, compare, export | W5: pose viewer. W8: `CONSENSUS`, `COMPARE`, `EXPORT`, charts | B5: poses, aggregates, ranking, compare, export jobs, report | AC of 6.4 to 6.10 pass; export round-trips `record.json` |
| **M6** | Polish and release | all: performance on 100,000 rows, the manual screen-reader pass, Lighthouse, visual baselines | server windowing and indexes | the release gates of 13.9 |

**Spikes (M0, each a time-boxed experiment with a recorded result):** S1 Mol* box handle picking and dragging on the tested Mol* (decides whether `box_drag` ships in v1); S2 `@tanstack/router-plugin` with Vite 8, or the code-based fallback; S3 `DataGrid` over TanStack Table 8.21.3 with 100,000 server-paged rows against the 50 ms budget; S4 the font build and glyph test (reproduced here, 8.5).
**Descoping path if the backend lags** (R2): drafts in `localStorage` first (5 fewer operations), then defer the pocket scan, the offline bundle, typed contacts, replicate seeds, Parquet and the follow-up actions. Nothing on the first-run path or in directive 2 is descoped.

**Who can start when.** W1, W2, W9, W10 and B1 start at M0 with no dependency. W3 and B2 start at M0 against the fake API. W4, W5, W6, W7 and W8 start their component work at M0 in the gallery and wire to the real API when their milestone's backend lands. B3 starts the audit worker at M0 (it blocks M4 and the end of M2).
The backend list of section 11 has **118 operations** (97 new, 19 changed, 2 existing; 66 are P0, 51 of them new); the critical path is B3 (audit, plan) and B2 (install). A fake API with canned plans and event timelines is the first deliverable of W9, so no screen waits for the backend.

---

## 13. Test and QA plan

### 13.1 Layers

| Layer | Tooling | What it proves |
|---|---|---|
| Unit | Vitest | formatters and units (the minus sign, tabular figures, `Intl`), the Sentence renderer, stream reducers and ordering, `SchemaForm` validators, URL encode and decode, the consensus weighted sum, **glyph coverage** (every character in `src/**` and `messages/*.json` is in the font cmap), **token contrast** (parse `tokens.json`, assert the ratios of 8.2), **engine palette** (re-implement the validator thresholds, assert all-pairs), **forbidden patterns** (`mode: 'rigid'` assigned outside the acknowledgement component; `-xr`; `--rigid`) |
| Component | Vitest + Testing Library | every component of 8.13 in every listed state; `Figure` eight states; accessible names; keyboard behaviour; `DecisionCard` never preselects a risky option; `DataGrid` keyboard model |
| Contract | generated types compile against fixtures; MSW handlers from the OpenAPI examples; **every flag, notice, error and reason code the server can emit has catalogue copy** (HT16) | the browser and backend agree |
| E2E `mock` | Playwright against `apps/web/fake-api` (canned plans, install timelines, event streams) | fast journeys, every Decision card, every installer state via simulated hosts |
| E2E `real-temp` | Playwright against real `ligandry serve` with a temporary `LIGANDRY_HOME` and the repo's stand-in engines (the pattern the Python tests already use) | the API contract end to end |
| E2E `real-engines` (tag `@real`) | this host only; real AutoDock-GPU, GNINA and Meeko; skipped when absent (the `tests/test_e2e_real.py` pattern) | the Example really runs and ranks; the flexibility probes against real DLGs |
| Install matrix | `ligandry serve --simulate-host <fixture>` and `--fault` (3.12) | every row of 3.7 on one machine |
| Directive-2 suite | Playwright, `real-temp`, plus API tests | invariants `I1` to `I15`, interface rules `U1` to `U14`, honesty tests `HT01` to `HT22` |
| Accessibility | axe-core, keyboard-only runs, forced-colors, reduced-motion, 200 and 400 percent zoom, manual screen-reader pass | 9.1 |
| Visual | Playwright screenshots (13.5) | token and layout regressions |
| Performance | 100,000-row fixture; long-task budget; `size-limit`; Lighthouse CI | 9.2 |
| Offline | abort every non-localhost request | 9.3 |

**Browser and environment [V].** Playwright's cached Chromium needs `LD_LIBRARY_PATH=/home/aleff/.tools/browser-libs/lib/usr/lib/x86_64-linux-gnu` on this host. Reproduced for this specification: `playwright-core` 1.64.0 launched the cached `~/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome` (Chromium 151.0.7922.34) with `executablePath` and the arguments
`--no-sandbox --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`, and `canvas.getContext('webgl2')` returned `WebGL 2.0 (OpenGL ES 3.0 Chromium)` on `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device ...))`. So viewer tests are possible, in software and slowly; they assert state and DOM, not pixels.
The owner's real browser (a Windows browser reaching WSL by localhost forwarding [I]) and its GPU WebGL: **measured on 2026-11-21** through the Windows Chrome 157 (headless, a throw-away profile, driven over the DevTools protocol by `apps/web/scripts/gpu-check-windows.ps1`; WSL2's localhost is reachable from Windows [V]): the 3D view reaches `ready` and the Doctor's `3D view in this browser` row reads **3.0 ms per frame on the Intel integrated graphics** (what Chrome picks by default on this laptop) and **1.0 to 1.1 ms per frame on the NVIDIA GeForce RTX 5070 Laptop GPU** (`--force-high-performance-gpu`), against about 254 ms in software; neither shows the software line. The same day in Windows **Edge 158** (headless: 3.3 ms on the integrated card, 1.2 ms on the RTX 5070) and in **headed** Edge and Chrome sessions (3.1 and 4.1 ms): a headed browser did not honour `powerPreference: 'high-performance'` on this hybrid laptop and took the integrated card (Windows' per-app graphics setting decides), and the Doctor row names the card it got. Not measured: Firefox (not installed here; the check speaks the Chrome DevTools protocol), Safari (macOS only), other graphics cards.

### 13.2 The honesty suite (`HT01` to `HT22`)

These tests exist to make the laws fail loudly. Each is named by its id in the test title.

| Id | Test | Law or rule |
|---|---|---|
| HT01 | Seed every fixture with all eight `Figure` states; no cell, tile or popover renders empty text | L6 |
| HT02 | Static scan of `src`: `-xr`, `--rigid`, `toFixed(`, `alert(`, `new EventSource`, raw hex colours and magic engine limits (`57`, `256`, `32` as limits) appear nowhere outside their single permitted module | L2, L7, U1, U3, U4, U12 |
| HT03 | A PDBQT with 0 `BRANCH` and candidate bonds: a Decision, a disabled Start with `1 decision to make first`, a server 409, and after `Dock as supplied` a stamp on the result row | L5, FX-7 |
| HT04 | Over-limit scenario with the real engine message: the page shows the engine's own text, never "no DLG produced" | L7, I6 |
| HT05 | Macrocycle with `TORSDOF 0` and 14 `BRANCH`: the page shows 14, the +4.18 term and the mismatch note | I9 |
| HT06 | Rigid acknowledgement: the stamp is present on every route that shows that screen's results, in exports and in the Record | U10 |
| HT07 | Every flag of a molecule's audit appears in the row, the drawer and the export and cannot be dismissed for good | I13, U5 |
| HT08 | With a block-level Decision open, Start is disabled **and** a direct `POST /api/runs {plan_id}` is refused (409) | L5, U7, U8 |
| HT09 | A stale plan (an input file changed) does not start; the diff is shown | L1 |
| HT10 | The Sentence on the Review step equals the Sentence on the Record for the same plan | L9 |
| HT11 | A run that hit the evaluation cap never shows "converged" | L7 |
| HT12 | A script export contains every value edited in the form | L9, I15 |
| HT13 | No third-party request on any route | L10 |
| HT14 | Reduced motion: no transform animation runs on any route | 8.8 |
| HT15 | Receipts: every claim of the plan has a receipt row or an explicit `not verifiable`; a forced mismatch yields `differs` and invalidates the row | 6.8 |
| HT16 | Contract: every code has catalogue copy and every catalogue entry is used; every non-ASCII character in the catalogue and in `src` is in the font cmap | 9.4, 8.5 |
| HT17 | Resume with changed flexibility options re-prepares (never re-adopts a stale file) | I8, U7 |
| HT18 | Fault injection: Meeko raises, then no PDBQT exists, `-xr` does not appear, and the molecule shows a visible failure with no rigid fallback | FX-12, U2 |
| HT19 | Security: wrong `Host`, foreign `Origin`, missing cookie, missing upload header, CORS headers, token reuse, simulator absent from the wheel, root start | 3.5, 11.7 |
| HT20 | A target with FAD and NDP blocks Start until each group is Keep or Remove; water and the listed additives default to Remove and nothing else has a default | MD7, 4.1 |
| HT21 | The degrees-of-freedom matrix: for each of the 22 rows of 5.2 the "seen" and "changed" controls exist and the Record carries the field | 5.2, U9 |
| HT22 | The six audit probes: the five sample drugs show 4, 2, 5, 3, 5 free bonds (or the recorded override) and "flexible"; a lookalike receptor name with a broken grid fails at the grid stage; an unknown pose is a 404 page; a library with a 99-mer, a halogenated molecule and a 34-bond molecule all appear in the funnel with reasons; AutoStop off never claims convergence; exported scripts contain every edited value | `vsui-audit.md` section 7 [N] |

### 13.3 Static checks and lint (CI, failing)

The rules of 10.4, each with a fixture that fails it; `stylelint` for raw colours in CSS; a check that `ligandry/web/` in the built wheel is not the placeholder; the API client diff; the size budgets of 9.2; the token tests of 8.14; the manifest schema test (3.11); `tests/test_packaging.py`.

### 13.4 Installer matrix and fault injection

Each state of 3.7 has a Playwright spec `e2e/install/S##-name.spec.ts` that: starts `ligandry serve --simulate-host fixtures/hosts/HF##.json [--fault ...]` against a temporary prefix, drives the wizard, and asserts **the exact title and body copy** of the state, the buttons present, the plan effect (what is in or out of `POST /api/install/plan`) and the exit code of the terminal face.
Fixture files are JSON `SystemInfo` plus preflight overrides. A state tagged [I] additionally has a manual checklist item for a real machine or VM (22.04, 20.04, an AMD or Intel OpenCL machine) before its copy is stated as a fact. Terminal behaviour (3.4) is tested with a pseudo-terminal harness: output with `NO_COLOR`, `TERM=dumb`, no TTY, `--json`; Ctrl-C once and twice; closing the terminal does not stop the install.

### 13.5 Visual checks

**Baselines.** Screenshots are taken by Playwright in the pinned headless Chromium (13.1) on this Linux environment only, with animations disabled, fonts loaded, `prefers-reduced-motion`, fixed viewport and device scale, and `maxDiffPixelRatio` 0.002. A baseline changes only by pull request with a before-and-after review by W2 and the designer.

| Set | Contents | Count |
|---|---|---|
| **Gallery matrix** | every component × every state × theme (dark, light) × density (comfortable, compact), from `/__gallery` | one image per cell |
| **Page matrix** | the routes and states of the list below × theme × viewport (360, 768, 1024, 1440, 1920 px), dynamic regions masked | key routes only |
| **Special modes** | forced colours (Playwright `forcedColors: 'active'`), reduced motion, 200 percent zoom, 400 percent at 320 px, print (the report) | per route group |

Page matrix routes and states: Home (rules 1 to 8, attention strip); Setup (Check with all-ok and with a fix row, Choose, Review with the System step card, Install running, Install failed `S29`, Test, Done); the installer states `S02`, `S08`, `S10`, `S11`, `S16`, `S23`, `S35`; New screen (overview; each step empty, filled and with a blocker); Review (ready, blocked, stale diff, 409);
`NEW.FLEX` (headline, ledger, an over-limit Decision, the freeze assistant, the rigid acknowledgement); the drawer (every tab); Live (running, paused, finished with problems); Problems; Results (table, charts, empty, 100,000-row fixture, `ENGINE_DISAGREES` row); Molecule (each tab); Consensus; Compare (diff and gate); Receipts; Record; Export; Engines (each card state); Doctor; Settings (each section).

**Visual QA checklist** (the designer signs it per milestone; each item has a screenshot in the pull request):

1. Dark and light parity: the same information hierarchy; light-mode state shapes show their 1.5 px outline and word; no state is carried by colour alone.
2. Engine chips legible on `bg-1`, `bg-2` and, via the chip's own `bg-2`, on `bg-3` (hover and selected rows).
3. The selected row shows all three cues (surface step, leading bar, filled checkbox).
4. Focus ring visible on every surface and never clipped by `overflow`; a focused control is never under a sticky bar.
5. Tabular numerals align in columns; the minus sign is U+2212; units are non-breaking.
6. Long strings: a 64-character molecule name, a 30-character engine message, a 150 percent longer label (no truncation of meaning; ellipsis only with the full text in the accessible name and a title).
7. Extreme data: 0, 1 and 100,000 rows; a molecule with 0 and with 62 free bonds; a ledger with 40 flags.
8. The molecule drawing is legible at 24, 32 and 200 px; free and frozen bonds differ at 24 px without colour.
9. No missing-glyph box anywhere (glyph test) and no emoji.
10. Motion: each animation has its reduced-motion twin and none runs inside a virtualised row.
11. 3D: a state and DOM assertion plus one smoke screenshot with a wide tolerance (SwiftShader is not the owner's GPU).
12. Print: the report prints on A4 and Letter without clipped tables.

### 13.6 Accessibility testing

axe-core on every route × theme × density (zero serious or critical); a keyboard-only run of the first-run path and the six-step journey; `forced-colors`, reduced-motion, 200 and 400 percent; Lighthouse accessibility at least 95 on four pages. **Manual before each release:** NVDA and Narrator with a Windows browser, Orca with Firefox on Ubuntu (VoiceOver optional), covering Setup, the Review step, a Decision card, the ledger, the results grid and a chart's table view.
Findings are defects against the component, not against documentation.

### 13.7 Performance testing

The 100,000-row fixture is generated deterministically on the server; the Playwright trace asserts the scroll frame times (no frame over 50 ms), time to interactive, and the bundle sizes of 9.2 (`size-limit`); the DOM never holds more than about 80 result rows; a live-stream test pushes 4 Hz progress and 1,000 log lines per second and asserts no long task over 50 ms.

### 13.8 Usability protocol

As 1.6, run on the thin slice (M2, gate A), on the full journey (M4, gate B) and before release. Participants and machines: 5 wet-lab biologists with no docking experience and 3 computational users; this WSL2 host with a Windows browser, and a native Ubuntu 22.04 VM without a GPU (the "no GPU" path).
Written consent; no telemetry exists, so observation is by an assistant taking notes (screen recorded locally with consent). Metrics: time to the first finished screen; the number and kind of questions asked aloud (each is a defect); wrong answers in T4; SUS at least 80. Pass: at least 4 of 5 complete T1 and T2 with no outside lookup; at least 90 percent correct recovery in T3; 5 of 5 correct on the flexibility question in T4.

### 13.9 Release gates (all must pass)

1. All `AC-*` tests pass; every `AC` id appears in at least one test title.
2. `HT01` to `HT22` pass; `I1` to `I15` and `U1` to `U14` tests pass with the golden fixtures of 5.12.
3. The installer matrix passes for every state of 3.7 on its fixture; every [I] state has a recorded real-machine check or its copy still says "usually".
4. axe: zero serious or critical issues across the route matrix; the manual screen-reader pass is recorded.
5. Lighthouse at least 95 on four pages; bundle and font budgets met; 100,000 rows at 60 fps (no frame over 50 ms).
6. The offline test passes (no non-localhost request).
7. The wheel contains `ligandry/web/index.html` (not the placeholder), `import uvicorn` works in the launcher, the simulator module is absent, and `packages/api-client` is in sync.
8. Usability gates A and B were run and every logged defect is fixed or has an owner decision.
9. No `[I]` claim about Vina-GPU, Boltz-2 or DynamicBind is stated without the `Not verified` chip; no time promise is printed that was not measured on two machines (3.13).

### 13.10 What this plan does not prove

No usability claim, screen-reader result, real-browser GPU WebGL behaviour, native 20.04 or 22.04 install, aarch64, AMD or Intel GPU, old-driver or proxy behaviour has been verified; the host simulator tests the wizard's decisions, not the machines. Boltz-2 and DynamicBind have never run on this host, and Vina-GPU ran once (2026-11-21, one small molecule; 3.1).

---

## 14. Risks and owner decisions

### 14.1 Risks

| # | Risk | Impact | Mitigation | Early signal |
|---|---|---|---|---|
| R1 | **"No documentation necessary" is a hypothesis.** No interface exists; the margin-notes rail can become documentation in disguise; novices skip text. | the owner's headline goal | the thin slice is tested with novices at M2 (gate A) before the full build; margin notes are length-linted, link nowhere and end in an action; every question asked aloud is a defect | any question asked in the first two sessions |
| R2 | **The backend is the critical path** (118 operations, 97 of them new; five routers are stubs). Every "exactly what will happen" screen is only as truthful as `POST /api/plan` and the audit worker. | schedule, correctness | packaging and audit worker first; fake API and capability flags; the descoping path of 12 | P0 endpoints not started when M1's UI is done |
| R3 | **Directive 2 is not fully closed for GNINA on default settings:** GNINA decides its own rotatable bonds from an SDF and keeps macrocycle rings rigid; there is no GNINA torsion count to confirm against; the docking-quality effect of handing it the PDBQT was never compared. A supplied PDBQT without a `REMARK SMILES` cannot be told from a naturally rigid molecule. | directive 2 | the count is labelled `estimated`; the PDBQT is used automatically when settings differ; which file each engine read is always shown; receipts say `not verifiable` | a GNINA result whose moved bonds differ from the audit |
| R4 | **Per-bond freezing depends on a private Meeko attribute** (`_bond_typer`, tested on 0.8.0). | a confident wrong count is the worst failure | pin Meeko; golden fixtures; parse-back of the written file; hide per-bond freeze if the hook breaks (SMARTS rules remain) | a golden test fails after an upgrade |
| R5 | **The AutoDock-GPU limit is contested** (brief 32; probed 57). | a wrong limit shown | print only probed, dated limits; N and N+1 fixtures for every build the installer can produce; lint any literal; owner confirms (OD8) | a release asset whose limit differs from the source build |
| R6 | **Auditing before launch does not scale** (a 25-mer takes 56 s, a 30-mer 130 s; the thesis library is about 16,000 peptides). | a run that stalls or hides risk | stratified sample, a no-preselected policy for the remainder, per-molecule preparation time visible; verify that a cheaper embedding keeps the torsion tree | the sample misses a class that later fails |
| R7 | **First-run promises are unmeasured:** the Blackwell compile time, the slim `cuda-core` size, the 15,000-atom receptor preparation; download speed ranged 60 KB/s to 0.9 MB/s. | a false "in minutes" | no time promise before two clean-machine measurements (3.13); remembered build durations | the first clean install on a second machine |
| R8 | **Compatibility rows resting on inference** (20.04, 22.04, aarch64, AMD and Intel OpenCL, WSL1, driver minimums). | wrong advice on real machines | copy says "usually" until verified; a real-machine checklist per [I] state; simulated hosts for the logic only | a command that does not work on a real machine |
| R9 | **The local server runs code and downloads software** with no auth today. | security | session, Origin and Host allow-list and DNS-rebinding tests before any install endpoint (3.5); the simulator absent from the wheel | an external review of the API surface |
| R10 | **Toolchain churn:** registry latest majors are TypeScript 7.0.2, React 19.3.0, TanStack Table 9.3.1; Vitest 5 needs Node 22.12. | breakage | exact pins, lockfile, wrappers; `PINS.md`; separate tested upgrades | the M0 probe build |
| R11 | **The 3D box editor is the hardest front-end piece** (resolved on 2026-11-21 by a first-party renderer of 23 KB gzip with its own box handles and readers; WebGL on a real Windows Chrome was measured on 2026-11-21: see 13.10). Originally: Mol* is large (about 985 KB gzip), has no box gizmo, and its PDBQT reader guesses elements. | the Pocket step | numeric, residue and molecule modes are complete without dragging; SDF and PDB served; a spike (S1) decides `box_drag`; no WebGL 2 fallback; WebGL on the owner's real browser is unverified | the spike cannot pick and drag a handle smoothly |
| R12 | **Copy volume and cognitive load.** The server writes the Sentence, notices, Decisions and the catalogue; dozens of heads-ups can bury the blocker. | trust, safety | one catalogue shared by browser, CLI and exports; golden-text tests; only decisions and blockers stop Start; heads-ups grouped by cause and capped | participants dismiss notices without reading |
| R13 | **Accessibility has no user evidence.** The 3D editor, the 100,000-row grid and the charts are the hard cases. | exclusion | a twin for each; NVDA and Narrator on a Windows browser, Orca on Ubuntu, before each release | a manual pass finds a blocking issue |
| R14 | **Rigid-body mode is a deliberate hole** in "this should never happen". | directive 2 | acknowledgement, per-screen record, stamp everywhere, capability flag off until the audit worker exists, the owner's own word; the owner decides OD4 | the owner prefers it hidden |
| R15 | **Engine claims about engines never run here** (Boltz-2, DynamicBind, and Vina-GPU beyond one small molecule). | credibility | every claim carries `Not verified`; no time estimate; calibration is the first task after installing each | the first real run differs from its card |
| R16 | **The colour margin is thin** (colour-blind separation 8.4 to 8.5 against a target of 8). | misreading a chart | monogram chip, marker shapes and legend always; re-run the validator in CI | a token change that lowers it |
| R17 | **Novice cliff at the pocket step:** a bare PDB with no co-crystal molecule or residue list leaves only coordinates or blind docking. | the zero-docs promise fails at step 2 | the geometric pocket scan (`Not verified`) and a prominent `Use the Example pocket` route; blind docking is explained | a participant stuck at the Pocket step |
| R18 | **Scope creep:** follow-ups, compare, consensus, pocket scan, trust checks and dozens of flags are all attractive and none is on the first-run path. | focus | the milestone order; P1 and P2 labels | milestone slip |

### 14.2 Decisions needed from the owner

Each has a default that this specification assumes; the owner may overrule it.

| # | Decision | Default assumed |
|---|---|---|
| OD1 | Distribution channel and URL for the one-line install; where wheels and manifests are hosted | a release asset URL with pinned versions and checksums |
| OD2 | Always use Ligandry's own micromamba, even when the user has conda | yes (reproducible channels; no `.condarc` or terms-of-service surprises) |
| OD3 | Ubuntu 20.04: supported with limits (no GNINA) or refused | supported with limits |
| OD4 | Ship the **rigid body (your choice)** mode in v1? The engine note says do not offer a plain rigid switch; the flexibility note specifies an acknowledged mode. | ship it as the third mode card, with the acknowledgement and stamps, behind `fixed_shape_mode` (off until the audit worker ships); or hide it until requested |
| OD5 | DynamicBind on Blackwell: block, or offer only through a container or remote backend | block with the reason until verified |
| OD6 | Data folder separate from the install prefix (`~/.local/share/ligandry`) | yes |
| OD7 | The Example's protein, molecules, control and their provenance; corrected drug SMILES; a cofactor fixture (FAD and NDP) | the owner supplies |
| OD8 | The AutoDock-GPU torsion limit: confirm that 32 in the brief belongs to an older build | print only probed, dated limits |
| OD9 | Telemetry | none; observation is manual |
| OD10 | Stack pins: React 18.3.1, TanStack Table 8.21.3 behind our wrapper, TypeScript 5.9.3, Vite 8.3.4, Tailwind 4.3.3 | as 10.1 |
| OD11 | A pocket finder in v1 | the geometric scan, labelled `Not verified`, behind `pocket_scan` |
| OD12 | The server and the install job detach by default; the app-menu entry is optional and off; a user-level service is optional | as written (3.3, 3.6) |
| OD13 | The owner's Windows browser and screen reader for the manual accessibility pass | NVDA and Narrator on Chrome or Edge |
| OD14 | The initial list of "common crystallisation additives" removed by default (GOL, EDO, PEG, PGE, PG4, 1PE, P6G, SO4, ACT, FMT, DMS, MPD, BME) | the owner reviews the list; each entry is shown to the user |

---

## Appendix A. Registries and indexes

### A.1 Message catalogue domains

`ligandry/messages/install.json` (W3), `engines.json` (W3 for install-side text, W6 for card sentences), `plan.json` (W6), `flex.json` (W7), `results.json` (W8), `errors.json` (W9), `ui.json` (W1); one copy, in the Python package (9.4). Every id is `domain.id.field`; the server serves the same files through `GET /api/messages` so the CLI and exports use the same sentences, and the web build copies them into the bundle.

### A.2 Id registries

| Family | Range | Defined in |
|---|---|---|
| Laws | `L1` to `L12` | 1.2 |
| Merge decisions | `MD1` to `MD20` | 0.2 |
| Flexibility requirements | `FX-1` to `FX-16` | 5.1 |
| Ligand-model invariants | `I1` to `I15` | 5.12 |
| Interface rules | `U1` to `U14` | 5.12 |
| Honesty tests | `HT01` to `HT22` | 13.2 |
| Installer states | `S00` to `S47` | 3.7 |
| Preflight checks | `P01` to `P17` | 3.4, install-map 6.2 |
| Host fixtures | `HF01` to `HF14` | 3.12 |
| Security requirements | `SEC-1` to `SEC-10` | 3.5 |
| Installer principles | `I-1` to `I-11` | 3.1 |
| Milestones | `M0` to `M6` | 12 |
| Streams | `W1` to `W10`, `B1` to `B6` | 10.3 |
| Owner decisions | `OD1` to `OD14` | 14.2 |
| Risks | `R1` to `R18` | 14.1 |
| Acceptance criteria | `AC-<screen>-<n>` | each screen section |

### A.3 Capability flags

Listed in 11.5. A flag is added only with the backend operation it gates; a flag that is false renders the disabled-with-reason state, never a hidden control and never a fake.

### A.4 Screen ids

`SETUP.CHECK`, `SETUP.CHOOSE`, `SETUP.REVIEW`, `SETUP.INSTALL`, `SETUP.TEST`, `SETUP.DONE`, `HOME`, `EXAMPLES`, `SCREENS`, `NEW.OVERVIEW`, `NEW.TARGET`, `NEW.POCKET`, `NEW.MOLECULES`, `NEW.ENGINES`, `NEW.FLEX`, `NEW.REVIEW`, `RUN.LIVE`, `RUN.PROBLEMS`, `RESULTS`, `MOLECULE`, `CONSENSUS`, `RECEIPTS`, `RECORD`, `EXPORT`, `COMPARE`, `RESCORE`, `CAMPAIGNS`, `TARGETS`, `MOLECULES`, `PROTONATION`, `ENGINES`, `DOCTOR`, `SETTINGS.*`.

### A.5 Glossary terms that get hovercards (the content list)

One catalogue (`glossary` in `ui.json`); each entry: a one-sentence definition, the unit and direction where it applies, and, on pages with data, an "On your data" line. Terms (75): free bond, frozen bond, rigid body, no bond can rotate, starting shape, torsion, `BRANCH`, `TORSDOF`, torsional term, large ring (macrocycle), amide, OH, NH and SH hydrogen (polar-H), symmetric group, ester, SMARTS, SMILES, canonical SMILES, PDBQT, SDF, DLG,
box, pocket, grid spacing, grid points, scoring maps (AutoGrid), seed, replicate, search repetitions (runs), automatic search budget, budget ceiling, convergence, stop reason, cluster, pose, RMSD, estimated free energy of binding (ΔG), Ki, kcal/mol, CNNscore, CNNaffinity, CNN_VS, CNN variance, exhaustiveness, local search (ADADELTA), `minimizedAffinity`,
alignment (MSA), lDDT, pLDDT, binder probability, affinity value (log10 IC50), consensus, normalisation (min-max, rank), Spearman correlation, control, hit rule, plan, decision, policy, receipt, record, evidence (measured here, estimate, not verified), compute capability, CUDA, OpenCL, micromamba, install folder; and, added with the settings pattern (4.4: a label explains its own term in one plain sentence), grid padding, pH, hydrogens, number of runs (`nrun`), heuristics, local search method (`lsmet`), number of evaluations (`nev`), CNN scoring, autobox add.

---

## Appendix B. What was verified by running, and what was not

All scratch work lived under the session scratchpad, outside the repository. Nothing under `~/.ligandry` was touched. The repository was not changed apart from this file. No engine was run; no interface exists to run.

### B.1 Verified by running for this specification **[V]**

| # | Check | Result |
|---|---|---|
| B1 | Palette validator (`validate_palette.js`) on the five engine hues, `--pairs all`, dark on `#10131d`, `#171b28`, `#1f2434`; light on `#faf8f3`, `#f4f1ea`, `#e8e4da`, `#ffffff` | all hard checks pass on every surface; dark on `#1f2434` warns (AD, B2 at 2.88 and 2.87); worst colour-blind 8.5 dark and 8.4 light; worst normal-vision 15.6 in both |
| B2 | The same validator on the other proposals' engine palettes, all pairs | guided-first dark: colour-blind 1.6, normal 10.6 (fails); guided-first light: normal 12.9 (fails), colour-blind 6.1 (warn); trust-and-transparency dark: 1.6 and 9.8 (fails) |
| B3 | WCAG contrast of every text, control-border and state token pair (script) | the tables of 8.2 |
| B4 | npm registry: existence of every pinned version; `peerDependencies` and `engines` of Vite, `@vitejs/plugin-react`, `@tailwindcss/vite`, Vitest, TanStack Router and its plugin, `openapi-typescript`, `motion`, Mol*, `typescript-eslint` | all exist; the constraints of 10.1 |
| B5 | `@tanstack/react-table@9.3.1` package contents | exports `useTable`, `createTableHook`, `FlexRender`, `Subscribe`; no `useReactTable` in the main entry; `/legacy` entry exists |
| B6 | Mol* 5.13.1 `mol-model-formats/structure/pdb/atom-site.js` | for PDBQT, the element is guessed from atom-name columns 13 to 16; the charge is read from columns 71 to 76; the type columns 77 to 78 are ignored |
| B7 | Full `inter-ui` 4.1.1 `InterVariable.woff2` and `jetbrains-mono` 1.0.6 Regular, glyph coverage with `fontTools` | Inter has every required glyph except `∼`; JetBrains Mono lacks `⁻ ↵ ○ ⏸ ⌘ ⇧ ⌥` |
| B8 | `pyftsubset` of both fonts with the Unicode sets of 8.5 | Inter subset 95,668 bytes, 578 glyphs; mono Regular 32,644 and Bold 33,912 bytes |
| B9 | `playwright-core` 1.64.0 with the cached Chromium 151.0.7922.34 and `LD_LIBRARY_PATH` | launches; WebGL 2 available (SwiftShader) |
| B10 | Repository state | `ligandry/web/index.html` is 447 bytes; five routers are 190 to 205 bytes; `install.sh` and `pyproject.toml` still match what the notes describe; `tests/test_web_hosting.py` asserts the SPA fallback; 23 API operations counted from the routers; Node v22.23.2 on this host |
| B11 | The endpoint catalogue of 11.2 counted by script | 118 operations: 97 new, 19 changed, 2 existing; 66 P0 (51 new), 50 P1, 1 P2 |
| B12 | Consistency checks over this file (script) | every registry complete and without gaps (`S00` to `S47`, `HF01` to `HF14`, `HT01` to `HT22`, `U1` to `U14`, `I1` to `I15`, `FX-1` to `FX-16`, `SEC-1` to `SEC-10`, `L1` to `L12`, `MD1` to `MD20`, `OD1` to `OD14`, `R1` to `R18`); no id used but undefined; 114 unique acceptance ids; balanced code fences and backticks; every table row has the header's column count; the table of contents links resolve; the only non-ASCII characters outside the font subset are the three named in 8.5 as missing (`∼`, `✓`, `⏸`) |

### B.2 Taken from the research notes **[N]** (their own evidence tags apply)

Engine limits (57 torsions, 256 atoms, 32 atom types), the 0.2983 kcal/mol per torsion, Table A counts, the 25-mer and 30-mer preparation times, time and speed measurements on this host, the cuda split's ELF `NEEDED` lists, compatibility facts, the VS_UI audit requirements and acceptance probes. Read for this specification: `guided-first.md` in full; `trust-and-transparency.md` sections 0 to 5, 6.3 to 6.11, 8, 9.1, 9.4 and 10; `instrument-panel.md` sections 0.1, 1, 2, 3.4, 3.5, 4, 5.6 to 5.14, 8 and 10 (its sections 3.1 to 3.3, 6, 7, 9, 11 and 12 were not read);
`flexibility.md` sections 0, 4.1 to 4.5, 6, 7 and 8; `install-map.md` sections 6 to 9; `engine-params.md` sections 2.2, 3.1 and 3.2; `vsui-audit.md` section 7; `docs/PLAN.md` and `README.md` in full; `ligandry/api/app.py`, `ligandry/cli.py` (subcommands), `components.py` (profiles), the manifests of `autodock-gpu`, `cuda-runtime`, `core`, `gnina`, `sample-data` and `rdkit-meeko`.

### B.2a Verified on this host after the specification was written (2026-10-14) **[V]**

| # | Claim in the body | Result on this host (Ubuntu 24.04 on WSL2, kernel 6.6.114.1-microsoft-standard-WSL2) |
|---|---|---|
| B13 | 3.3 step 5: Ubuntu's default profile adds `~/.local/bin` to `PATH` when the directory exists | `~/.profile` lines 25 to 26 do exactly that; `~/.local/bin` is on `PATH` in this shell. The bootstrap's symlink is found by the next login without editing any profile. |
| B14 | 3.4.4: WSL2 browser launch via `wslview`, then `explorer.exe`, then `cmd.exe /c start` | `wslview` is absent; `/mnt/c/windows/explorer.exe` and `/mnt/c/windows/system32/cmd.exe` exist; `xdg-open` exists but has no display. The fallback order stands; `wslview` must not be assumed. |
| B15 | S10: the driver's CUDA version comes from the `nvidia-smi` banner | the banner reads `Driver Version: 592.02  CUDA Version: 13.1` (NVIDIA-SMI 590.63). The cudart probe remains the authoritative comparison, the banner is the first fact shown. |
| B16 | P03: WSL kind detection | `uname -r` contains `microsoft-standard-WSL2`, `/proc/sys/fs/binfmt_misc/WSLInterop` reads `enabled`, `WSL_DISTRO_NAME=Ubuntu`. |
| B17 | S45: `/tmp` may be `noexec` | here `/tmp` is on the root ext4 filesystem with `rw,relatime,discard`, so programs run from it; the check is still needed for other hosts. |
| B18 | 7.4 Advanced: "Run Ligandry in the background at login (WSL needs systemd)" | PID 1 is `systemd` on this WSL2 install, so a user-level service is possible here; older WSL installs without `systemd=true` in `/etc/wsl.conf` are not. |
| B19 | 3.9: `sudo -n` is unavailable | `sudo -n true` answers `sudo: a password is required`; the installer can never run a privileged command itself. |
| B20 | 10.1: the pinned front-end stack builds together | installed and built in a scratch directory: `tsc --noEmit` clean, `vite build` 0.6 s, one 541,829-byte chunk, **169,545 bytes gzip** for React, Router, Query, Table, Virtual, zustand, zod, motion, cmdk, lucide, openapi-fetch and a Radix dialog (budget 260 KB, 9.2). |

### B.3 Not verified

Any behaviour of the interface (none exists); any usability claim; any screen-reader result; WebGL in Firefox or Safari (Windows Chrome and Edge, headless and headed, were measured, 13.10); Mol* box dragging (Mol* is no longer used); a build of the exact pinned combination; Lighthouse scores; real installs on Ubuntu 20.04 or 22.04, aarch64, AMD or Intel GPUs, old drivers, proxies, TLS interception, WSL1 (every state tagged [I] in 3.7); the minimum-driver table; every Windows-side WSL command; the size of slim `cuda-core` wheels; the Blackwell compile time; the preparation time of the 15,000-atom protein;
GNINA without any NVIDIA driver; AutoDock-GPU on a processor OpenCL runtime; whether a cheaper embedding yields the same torsion tree; the docking-quality effect of handing GNINA the PDBQT; everything about Boltz-2, DynamicBind and CellGemma (CellGemma's worker was written against stand-ins for torch and transformers and has never loaded the weights; `docs/design/notes/cellgemma.md` lists what to check on the first real run), and about Vina-GPU beyond one small molecule on one machine; whether one `EventSource` plus polling suffices for several tabs; the proposal probe build sizes (9.2).

> **Review note 2026-11-20 (trust wording).** The trust-check and control sentences used to say the box and effort "are adequate" and that a control shows "how far the engines can be
> trusted for this protein". A one-molecule re-dock shows that this molecule's pose was reproduced, not that the setup suits a screen: an independent full-text study found no exploitable
> relationship between pose accuracy and screening performance (Chaput & Mouawad, J Cheminform 2017;9:37), and retrospective enrichment depends strongly on how decoys were built (Chaput et al.,
> J Cheminform 2016;8:56). The sentences now say what the evidence supports. See `docs/design/UPGRADE_RECOMMENDATION_2026-11-20.md`, section 8.
