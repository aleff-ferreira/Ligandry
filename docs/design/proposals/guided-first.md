# Ligandry interface proposal: GUIDED-FIRST

Status: design proposal for owner review. Apart from this file, nothing in the repository was changed to write it.
Date: 2026-10-13. Lens: a wet-lab biologist who has never used docking software, will not read a manual, and wants to
trust what the screen says. Scope: Ubuntu 20.04 / 22.04 / 24.04 and WSL2 on Ubuntu (x86_64 first; aarch64 degrades
gracefully). The product is called **Ligandry**.

The owner's two directives, verbatim, are the acceptance criteria for everything below:

1. "The interface should be state of the art and user friendly to the point no documentation is necessary. Including the
   installation process (it should also be as modular and compatible as possible considering multiple machine
   configurations, and for now only linux ubuntu)."
2. "VS_UI docked small molecules as rigid bodies - this should never happen; the user must have full control and know what
   is happening."

## Evidence tags (the honesty rule)

| Tag | Meaning |
|---|---|
| **[ran]** | I ran or computed it for this proposal. Appendix B lists every check. |
| **[repo]** | I read it in the working tree while writing this. |
| **[note]** | Taken from `docs/design/notes/*`. When it matters I carry the note's own tag (`[note: ran]`, `[note: inferred]`). |
| **[infer]** | My inference. Not verified. Treat as a hypothesis to test before building on it. |
| **[design]** | A decision this proposal makes. Not a fact about the world. |

In this document `A` means angstrom (the interface prints Å) and kcal/mol is written without the middle dot.

Nothing in this document was verified in a running Ligandry interface, because none exists (`ligandry/web/index.html` is a
447-byte placeholder **[repo]**). No usability test has been run, so "no documentation is necessary" is a design target
with a test protocol (section 12.3), not a result.

## Summary in twelve lines

1. **The Sentence.** Every experiment is one generated plain-language sentence ("Docking 1,204 molecules, all free to bend
   (median 7 free bonds, longest 31), into the pocket of chain A with AutoDock-GPU and GNINA. The protein is held rigid.").
   It is the same text in the wizard, the run header, the results, the exports and the audit. Each phrase is a link to the
   control that sets it. The server writes it, so the interface cannot say something the engine will not do.
2. **Reviewed is executed.** The Review step creates an immutable `plan_id`. `POST /api/runs {plan_id}` runs exactly that
   plan. Nothing can change between "I read it" and "it ran".
3. **Decisions, not warnings.** Anything that needs a human choice is a Decision card with options, consequences and a
   recommendation that is never applied automatically. Start stays disabled until none is open, and its label says what
   will happen ("Start (3 molecules will be skipped for AutoDock-GPU)").
4. **Flexibility is a step, not a setting** (directive 2). Molecules default to free bonds. Fixed-shape ("rigid") is
   reachable only through an explicit, recorded acknowledgement. Every bond of every molecule is explained, clickable and
   keyboard-reachable, and the same facts follow each score into tables, 3D, exports and consensus.
5. **Price tags and evidence chips.** Every choice shows what it costs (time, disk, GPU memory, risk) and how sure we are
   (`measured here`, `measured on similar`, `estimate`, `unverified`). No constant is dressed up as a measurement.
6. **A first result in minutes.** Install ends in a real sample screen on real engines, labelled Example. The installer
   picks the cheapest working engine for the machine and lets the person start while big optional parts keep downloading.
7. **One installer, two faces.** The terminal prints a calm eight-line summary and hands over to a browser wizard through a
   one-time token on `127.0.0.1`. The CLI and the browser consume the same event stream.
8. **Failure is local, named and fixable.** Every failure has a stable code, one plain sentence, a cause, and a fix button
   or a copy-paste command. Root-only steps are shown as commands plus a "Check again" button, never as a password prompt.
9. **A bond-level molecule viewer** drawn by Ligandry from server-supplied 2D coordinates, so each bond can be hovered,
   focused and explained ("frozen: amide, planar partial double bond").
10. **Verified technology choices**: Mol* reads PDBQT but guesses elements from atom names, so poses are served as SDF/PDB
    **[ran]**; the usual open-font subsets lack `≥ ≤ → ≈ ₅₀ ✓`, so Ligandry builds its own 93 KB Inter subset **[ran]**; the
    engine accent palette passes the colour-vision validator in dark and light only in one fixed order **[ran]**.
11. **Dark-first "lab instrument" look** with a refined light theme, WCAG 2.2 AA tokens (computed), a motion budget with a
    reduced-motion twin for every animation, and an offline-only asset policy.
12. **The honest cost**: this design needs about 100 backend operations (83 new, 18 changed; 56 are P0) and most do not exist yet
    (five routers are empty stubs **[repo]**), and its central claim is untested with real users. Section 11 lists the backend
    work in priority order and section 12 lists the risks.

## Contents

- [1. Concept and the mechanisms that make documentation unnecessary](#1-concept-and-the-mechanisms-that-make-documentation-unnecessary)
  - [1.1 The person and the promise](#11-the-person-and-the-promise)
  - [1.2 The mechanisms](#12-the-mechanisms)
  - [1.3 Rules the interface obeys everywhere](#13-rules-the-interface-obeys-everywhere)
  - [1.4 What "no documentation is necessary" will be tested against](#14-what-no-documentation-is-necessary-will-be-tested-against)
- [2. Information architecture and route map](#2-information-architecture-and-route-map)
  - [2.1 Navigation model](#21-navigation-model)
  - [2.2 Route map](#22-route-map)
  - [2.3 Home: four states, one next action](#23-home-four-states-one-next-action)
  - [2.4 URL conventions](#24-url-conventions)
- [3. First run and installation](#3-first-run-and-installation)
  - [3.1 Principles](#31-principles)
  - [3.2 What has to exist first (the launcher is currently broken)](#32-what-has-to-exist-first-the-launcher-is-currently-broken)
  - [3.3 The terminal face](#33-the-terminal-face)
  - [3.4 The browser face: the Setup wizard (`/setup`)](#34-the-browser-face-the-setup-wizard-setup)
  - [3.5 Compatibility matrix: every state, what is shown, what the person can do](#35-compatibility-matrix-every-state-what-is-shown-what-the-person-can-do)
  - [3.6 Root-only prerequisites: the "One-time system step" card](#36-root-only-prerequisites-the-one-time-system-step-card)
  - [3.7 Stop, partial failure, repair](#37-stop-partial-failure-repair)
  - [3.8 Time budget for the first success](#38-time-budget-for-the-first-success)
- [4. The new-screen journey](#4-the-new-screen-journey)
  - [4.0 The frame every step shares](#40-the-frame-every-step-shares)
  - [4.1 Step 1: Target ("Which protein do you want to find binders for?")](#41-step-1-target-which-protein-do-you-want-to-find-binders-for)
  - [4.2 Step 2: Pocket ("Where on the protein should we look?")](#42-step-2-pocket-where-on-the-protein-should-we-look)
  - [4.3 Step 3: Molecules ("What do you want to test?")](#43-step-3-molecules-what-do-you-want-to-test)
  - [4.4 Step 4: Engines ("How should we dock?")](#44-step-4-engines-how-should-we-dock)
  - [4.5 Step 5: Flexibility and chemistry ("How may the molecules move?")](#45-step-5-flexibility-and-chemistry-how-may-the-molecules-move)
  - [4.6 Step 6: Review ("Here is exactly what Ligandry will do")](#46-step-6-review-here-is-exactly-what-ligandry-will-do)
  - [4.7 Where validation lives](#47-where-validation-lives)
- [5. Flexibility: transparency and control (owner directive 2)](#5-flexibility-transparency-and-control-owner-directive-2)
  - [5.1 The model the interface exposes](#51-the-model-the-interface-exposes)
  - [5.2 The Flexibility step](#52-the-flexibility-step)
  - [5.3 Modes, rules and scope](#53-modes-rules-and-scope)
  - [5.4 The per-molecule audit (the drawer)](#54-the-per-molecule-audit-the-drawer)
  - [5.5 Decision cards for the situations that must never be silent](#55-decision-cards-for-the-situations-that-must-never-be-silent)
  - [5.6 The bond drawing: a Ligandry-drawn SVG, not a picture](#56-the-bond-drawing-a-ligandry-drawn-svg-not-a-picture)
  - [5.7 During the run and in the results](#57-during-the-run-and-in-the-results)
  - [5.8 The receptor's flexibility (stated, never implied)](#58-the-receptors-flexibility-stated-never-implied)
  - [5.9 What the interface itself must never do](#59-what-the-interface-itself-must-never-do)
- [6. Run monitoring, results, comparison and exports](#6-run-monitoring-results-comparison-and-exports)
  - [6.1 The screen page while it runs (`/screens/:id`)](#61-the-screen-page-while-it-runs-screensid)
  - [6.2 Results explorer (`/screens/:id/results`)](#62-results-explorer-screensidresults)
  - [6.3 The molecule view (`/screens/:id/results/:ligand`)](#63-the-molecule-view-screensidresultsligand)
  - [6.4 The 3D viewer (Mol*)](#64-the-3d-viewer-mol)
  - [6.5 Consensus (`/screens/:id/consensus`)](#65-consensus-screensidconsensus)
  - [6.6 Compare (`/compare?a=&b=`)](#66-compare-compareab)
  - [6.7 Follow-up actions: results lead somewhere](#67-follow-up-actions-results-lead-somewhere)
  - [6.8 Exports (`/screens/:id/export`, or the Export button anywhere)](#68-exports-screensidexport-or-the-export-button-anywhere)
- [7. Engines and tools, settings, doctor](#7-engines-and-tools-settings-doctor)
  - [7.1 Engines and tools (`/engines`)](#71-engines-and-tools-engines)
  - [7.2 Doctor (`/doctor`)](#72-doctor-doctor)
  - [7.3 Notices centre](#73-notices-centre)
  - [7.4 Settings (`/settings/:section`)](#74-settings-settingssection)
- [8. Design system](#8-design-system)
  - [8.1 Character](#81-character)
  - [8.2 Colour](#82-colour)
  - [8.3 Typography (offline)](#83-typography-offline)
  - [8.4 Spacing, layout, shape](#84-spacing-layout-shape)
  - [8.5 Motion](#85-motion)
  - [8.6 Iconography](#86-iconography)
  - [8.7 Component inventory and states](#87-component-inventory-and-states)
- [9. Accessibility, performance, offline operation, error philosophy](#9-accessibility-performance-offline-operation-error-philosophy)
  - [9.1 Accessibility (WCAG 2.2 AA)](#91-accessibility-wcag-22-aa)
  - [9.2 Performance](#92-performance)
  - [9.3 Offline operation](#93-offline-operation)
  - [9.4 Error philosophy](#94-error-philosophy)
- [10. Frontend technical architecture](#10-frontend-technical-architecture)
  - [10.1 Stack, with the versions seen on the registry today](#101-stack-with-the-versions-seen-on-the-registry-today)
  - [10.2 Repository layout and build](#102-repository-layout-and-build)
  - [10.3 Data layer](#103-data-layer)
  - [10.4 State](#104-state)
  - [10.5 Streams and run state](#105-streams-and-run-state)
  - [10.6 Schema-driven forms (the `x-ligandry` annotations)](#106-schema-driven-forms-the-x-ligandry-annotations)
  - [10.7 Mol* integration](#107-mol-integration)
  - [10.8 Routing](#108-routing)
  - [10.9 Testing](#109-testing)
- [11. Backend endpoints and event types the interface needs](#11-backend-endpoints-and-event-types-the-interface-needs)
  - [11.1 Rules for the whole API](#111-rules-for-the-whole-api)
  - [11.2 Endpoint catalogue](#112-endpoint-catalogue)
  - [11.3 Stream: topics and event types](#113-stream-topics-and-event-types)
  - [11.4 Key payloads (shape, not final code)](#114-key-payloads-shape-not-final-code)
  - [11.5 Capability flags (so the interface can ship before the backend)](#115-capability-flags-so-the-interface-can-ship-before-the-backend)
  - [11.6 Engine and preparation changes the interface's promises depend on](#116-engine-and-preparation-changes-the-interfaces-promises-depend-on)
  - [11.7 What the first interface milestone needs](#117-what-the-first-interface-milestone-needs)
- [12. Risks, weaknesses, validation and open decisions](#12-risks-weaknesses-validation-and-open-decisions)
  - [12.1 Risk register](#121-risk-register)
  - [12.2 Honest weaknesses of this proposal](#122-honest-weaknesses-of-this-proposal)
  - [12.3 How "no documentation is necessary" will be tested](#123-how-no-documentation-is-necessary-will-be-tested)
  - [12.4 Decisions needed from the owner](#124-decisions-needed-from-the-owner)
- [Appendix A. Not verified, and where the proposal leans on inference](#appendix-a-not-verified-and-where-the-proposal-leans-on-inference)
- [Appendix B. What I ran or read for this proposal](#appendix-b-what-i-ran-or-read-for-this-proposal)

---

## 1. Concept and the mechanisms that make documentation unnecessary

### 1.1 The person and the promise

**The person:** a bench biologist with a target protein and a list of molecules. She knows what a binding site is. She has
never seen a `.pdbqt`, does not know what a torsion tree is, and will close any page that says "see the manual".

**The promise, in one line on the Home screen:** "Tell Ligandry which protein and which molecules. It shows you exactly what
it will do, does it, and shows you what it found and how sure it is."

**Design stance:** Ligandry guides, it never decides silently. Guidance means a recommended default, a reason, and a visible
way to change it. Control means every assumption is one click from being changed and is recorded with the result.

### 1.2 The mechanisms

Each row replaces a page of documentation that a conventional tool would ship. The last column is the test: if the
mechanism is missing, that page becomes necessary.

| # | Mechanism | What it is, concretely | Replaces |
|---|---|---|---|
| M1 | **One question per step** | Each wizard step is titled with the question it answers ("Where on the protein should we look?"). One primary action per screen. | A "Getting started" chapter |
| M2 | **Margin notes** | A right-hand rail with three fixed blocks: *What this is* (two sentences, static), *What Ligandry noticed* (live facts from analysis), *If you are unsure* (a recommended setting with a one-click "Use this"). Collapsible; auto-collapses in Compact mode. | Per-screen help pages, a glossary |
| M3 | **The Sentence** | A server-generated plain-language statement of the whole plan, tokenised so each phrase is a link to its control. Same text in wizard, run header, results, exports. | A "Methods" or "Concepts" chapter |
| M4 | **Server-computed plan** | `POST /api/plan` returns validation, notices, decisions, estimates, effective command lines and the Sentence. The browser has **no scientific rules of its own**. | A "Known limitations" appendix (VS_UI invented numbers in the browser; see `vsui-audit` F-NUM-2) |
| M5 | **Reviewed is executed** | Review produces an immutable `plan_id` and `plan_hash`; runs start from the id. Edits create a new plan. | "Check your settings before you start" |
| M6 | **Decision cards** | A blocking choice with 2-4 options, each with a one-line consequence. The recommended option is highlighted, never preselected for risky choices. | Troubleshooting guide |
| M7 | **Price tags** | Time, disk, GPU memory and risk next to every choice, computed for this molecule set on this machine. | A performance and tuning guide |
| M8 | **Evidence chips** | `measured here` / `measured on similar` / `estimate` / `unverified` on every estimate and every engine claim. | Caveats scattered through a manual |
| M9 | **Explain this number** | A popover on every metric: definition, unit, direction ("lower is better"), typical uncertainty, what it does *not* mean. Text lives in engine metadata, shown in context. | An "Interpreting results" chapter |
| M10 | **Why-not on every disabled control** | A disabled control always shows a visible reason and, if possible, a fix ("Vina-GPU needs OpenCL; this computer has none. See why"). No dead buttons. | A compatibility matrix |
| M11 | **Examples that run for real** | An Example screen on real engines, plus a "When something is off" rehearsal set with molecules that trigger each Decision card. | A tutorial |
| M12 | **Ledger** | Every stage reports counts in, done, skipped, failed, with reasons and a link to each failed item. | A "What went wrong" FAQ |
| M13 | **Error objects, not strings** | `{code, title, cause, fixes[], raw}` everywhere; one shared message catalogue serves the web UI, the CLI and exports. | An error-code reference |
| M14 | **Guide and Compact modes** | Guide (default): margin notes open, plain labels, price tags. Compact: margin notes closed, Advanced groups inline, denser tables. Offered after the third finished screen. | Separate "beginner" and "expert" guides |
| M15 | **Plan overview, wizard on top** | `/screens/new` shows all six sections as cards with status. The wizard walks them, but nothing is gated: an expert can jump to Review. | Fear that the wizard slows experts |
| M16 | **Command palette (Ctrl+K)** | Plain-language intents ("install GNINA", "open last screen", "why can't I use Vina-GPU"). | A feature index |

### 1.3 Rules the interface obeys everywhere

1. **Never invent a number.** A missing value is shown as `not available` with its reason. Zero from the engine is a value.
   NaN and infinity are distinguished from "missing" (section 11.1). Example and literature values live only in labelled
   example projects built by the same parsers as live data (`vsui-audit` R-5, R-6).
2. **Never adapt silently.** If an engine cannot honour a request (a macrocycle in GNINA, a box in Boltz-2), the plan says
   so and the person chooses. If a fallback would change the target, grid, library or pose, it is refused or requires a
   recorded confirmation (R-4).
3. **Say what is fixed.** Every Sentence says what does not move: "The protein is held rigid", "Waters removed", "Ring
   shapes keep their starting conformation".
4. **Words:** the interface says *free bond* for a torsion, *frozen bond* for a bond that could rotate but does not,
   *fixed shape* for a molecule the user chose to dock without free bonds, *starting shape* for the single 3D conformer
   (section 5.1). The technical term appears in the popover and in Expert views.
5. **No modal alerts.** Errors and warnings are inline, in banners or in the Notices centre. The only dialogs are
   confirmations whose button names the consequence.
6. **Nothing is lost.** Wizard state autosaves as a server-side draft; uploads are resumable; closing the tab changes nothing.

### 1.4 What "no documentation is necessary" will be tested against

Operational definition used in this proposal **[design]**:

- **T1 Install:** a person who has only a terminal and the one-line command reaches a finished Example screen without
  opening any other web page or document, and without being asked a question she cannot answer from the screen.
- **T2 First own screen:** with her own PDB file and a SMILES list, she completes a screen and correctly answers: which
  molecules were docked flexibly, whether the protein moved, what the seed was, and which hits are stable across engines.
- **T3 Failure recovery:** from each failure in the rehearsal set she reaches a correct state using only the on-screen fix.
- **T4 Honesty probes** (automated, section 10.9): the six acceptance probes from `vsui-audit` section 7 plus the flexibility
  invariants pass in Playwright.

---

## 2. Information architecture and route map

### 2.1 Navigation model

Left rail (collapsible to icons; icons always paired with labels in Guide mode), top bar for state, and a global palette.

```
 +--------------------------------------------------------------------------------------+
 | [L] Ligandry     Screens > Example: TR vs 6 molecules          [GPU 6.9/8.1 GB] [i 2] [?] |  top bar
 +--------+-----------------------------------------------------------------------------+
 | Home   |                                                                             |
 | Screens|                       main content                       | margin notes     |
 | Targets|                                                          | (Guide mode)     |
 | Molecul|                                                          |                  |
 | Engines|                                                          |                  |
 |        |                                                                             |
 | Doctor |  [install pill: "GNINA 43%"]                                                |
 | Settings|                                                                            |
 +--------+-----------------------------------------------------------------------------+
```

Top-bar status cluster: **GPU chip** (name, free VRAM, a dot that turns amber if the self-test is stale), **Notices bell**
(count of unresolved items, opens the Notices centre), **Install pill** (visible only while an install job runs or needs
input), **Help** (`?` opens the palette scoped to "Why" questions; it does not open documentation).

### 2.2 Route map

Routes are real URLs; the server already serves the SPA for unknown non-API paths and `tests/test_web_hosting.py` asserts
that `/screens/new/target` survives a reload **[repo]**. Filter, sort, selection and pose state live in the URL.

| Route | Name | Purpose | Key queries / streams |
|---|---|---|---|
| `/` | Home | One "next best action" card plus recent screens and health. Four states (2.3). | `GET /api/home` (aggregates), stream `health` |
| `/setup` | Setup wizard | Installation: Check, Choose, Review, Install, Test. Same page re-opens as "Add engines". | `GET /api/preflight`, `POST /api/install/plan`, stream `install` |
| `/setup/check`, `/choose`, `/review`, `/install`, `/test` | Setup steps | Deep-linkable steps. | |
| `/examples` | Examples | "Example: TR vs 6 molecules" (real run) and "When something is off" (rehearsal). | `GET /api/samples` |
| `/screens` | Screens | List of screens, drafts first. Search, tags, status filter. | `GET /api/runs` (paged), `GET /api/drafts` |
| `/screens/new` | Plan overview | Six cards (Target, Pocket, Molecules, Engines, Flexibility, Review) with status chips and a "Guide me" button. | draft |
| `/screens/new/target` | Step 1 | Which protein? | `receptors`, analysis |
| `/screens/new/pocket` | Step 2 | Where to look? 3D box. | `receptors/{id}/box/*` |
| `/screens/new/molecules` | Step 3 | What to test? | `libraries` |
| `/screens/new/engines` | Step 4 | How to dock? | `engines`, schemas |
| `/screens/new/flexibility` | Step 5 | How may molecules move? Chemistry. | `plan/{id}/ligands` |
| `/screens/new/review` | Step 6 | The Sentence, decisions, estimates, Start. | `POST /api/plan` |
| `/screens/:id` | Screen | One URL that morphs: Live while running, Summary when finished. | run doc, stream `run:{id}` |
| `/screens/:id/problems` | Problems | Ledger of skipped and failed items, with reasons and retry. | `GET /runs/{id}/ledger` |
| `/screens/:id/results` | Results | Table, charts, consensus. | paged results |
| `/screens/:id/results/:ligand` | Molecule | Poses, scores, flexibility audit, contacts, provenance. `?engine=&pose=&panel=` | detail endpoints |
| `/screens/:id/consensus` | Consensus | Weights, recipes, rank stability. | ranking |
| `/screens/:id/plan` | Record | The reviewed plan and provenance of this run (read-only). | `GET /runs/{id}/plan` |
| `/screens/:id/export` | Export | Choose content and format, preview the file tree. | export jobs |
| `/compare?a=&b=` | Compare | Two screens, or two engines of one screen. | compare endpoint |
| `/targets`, `/targets/:id` | Targets | Prepared proteins, reusable across screens (backend G14). | |
| `/molecules`, `/molecules/:id` | Molecule sets | Libraries with funnel and descriptors. | |
| `/engines`, `/engines/:id` | Engines and tools | Components, health, self-test, limits. | `GET /api/components` |
| `/doctor` | Doctor | One-button check of everything with fix buttons. | `POST /api/doctor` |
| `/settings/:section` | Settings | Appearance, Computer, Storage, Network, Privacy, Advanced. | `GET/PUT /api/settings` |
| `/__gallery` | Component gallery | Dev builds only; every component state; used by visual tests. | |

Vocabulary: the API calls a screen a *run*; the interface says *screen*. The UI never shows the word "run" as a noun except
in Expert command lines.

### 2.3 Home: four states, one next action

Home never shows a dashboard of empty tiles. It computes one next best action:

| State | Detected by | Home shows | Primary action |
|---|---|---|---|
| A. Not set up | no engine installed (components state) | Welcome, one sentence on what Ligandry does, the detected computer in one line | **Set up Ligandry** (opens `/setup`) |
| B. Set up, no screens | engine installed, zero runs | The Example card with a measured duration ("about 1 minute on this computer", once measured) | **Run the example screen** |
| C. Has screens | at least one run | Recent screens with status, drafts, "Continue" for unfinished drafts | **New screen** |
| D. Attention needed | any unresolved notice (stale self-test, driver changed, interrupted install, run in `running` with no process) | An amber card above everything else with the fix | the fix button |

### 2.4 URL conventions

- `?d=<draft>` on wizard routes. `?q=&sort=&f.<col>=` on results, so a filtered view is a shareable link.
- `?engine=gnina&pose=3&panel=flex&bond=12-14` on a molecule: deep-links straight to a bond in the flexibility audit.
- The setup one-time token travels only in the URL **fragment** (`#t=...`), is exchanged once and removed with
  `history.replaceState` (section 3.3).


---

## 3. First run and installation

### 3.1 Principles

1. **Nothing to decide that the machine can decide.** The wizard detects, recommends and explains. The only question a
   first-time person must answer is "what do you want to do?", and the default answer is already selected.
2. **One installer core, two faces.** A single job runner emits structured events (`install.*`, section 11.3). The browser
   wizard and the terminal both render them. There is no feature that exists in only one face.
3. **Never ask for a password in the interface.** Root-only steps are shown as copy-paste commands with a "Check again"
   button. The installer never calls `sudo` **[note: install-map section 4]**.
4. **Failure is per component, not per plan.** One failed component never aborts independent ones. Rollback removes only the
   partial component, and only when its result is corrupt or incompatible, never because the network blinked.
5. **A first success before the long tail.** The first-result path installs first and is usable while optional parts keep
   downloading in the background.
6. **Honest numbers.** Sizes, speeds and durations come from the plan (computed from real asset sizes and a speed probe)
   and carry an evidence chip. Where a duration was never measured (compilation), the interface says so and shows elapsed
   time instead of a percentage.

### 3.2 What has to exist first (the launcher is currently broken)

The notes found that the documented install path does not produce a runnable interface **[note: ran]**: the launcher
environment built by `install.sh` has no `uvicorn`, and the wheel contains no `ligandry/web/`; `$PREFIX/bin` is not on PATH;
the script needs a source checkout; a failed download is masked by the pipe. I re-read `install.sh` and found it unchanged
**[repo]**. This proposal assumes these P0 fixes, because the wizard cannot exist without them:

| Fix | Why the wizard needs it |
|---|---|
| Launcher environment contains the `server` extra and the prebuilt web assets (`apps/web` builds into `ligandry/web/`, included via `package-data`; CI asserts the wheel contains `ligandry/web/index.html`) | the server must start before anything else is installed |
| `core` becomes "the launcher itself" (installed by the bootstrap), not a second environment without the `ligandry` package | removes the dead `envs/core` |
| Bootstrap fetches a **pinned** `uv` and its `.sha256` from a release URL instead of piping the astral script; checks every download's exit status; falls back curl, wget, Python | the first failure must be named, not "uv: not found" **[note: ran]** |
| Bootstrap installs a wheel from a release asset, a local file or a bundled wheelhouse, never a source tree (read-only checkouts break `uv pip install $SRC`) | one-line install without a git clone |
| `~/.local/bin/ligandry` symlink created (on PATH for most Ubuntu sessions **[note: inferred]**); no shell-profile edits | `ligandry` works in the next terminal |
| Manifests gain `title` and `why` per step, `download_mb`, `disk_mb`, `min_glibc`, `min_driver`, `gpu_min_cc`, `needs_tools`, `needs_libs` (with apt package), pinned versions with sha256, and a real `check` | the plan screen is built from them, not from UI constants |
| `cuda-runtime` is split into `cuda-core` (cudart, curand) and `cuda-dnn` (cuDNN, cuBLAS, cuFFT, cuSPARSE, cuSOLVER) | AutoDock-GPU's release binary needs only `libcudart.so.12`, `libcurand.so.10`, `libgomp.so.1` while GNINA needs the full set **[note: ran, ELF NEEDED lists]**. Today both pull 3.5 GB. The size of the slim wheels was not measured **[infer]**: "tens of MB" is a guess to verify |
| Atomic, locked `state.json` (+ `.bak`), journal `<prefix>/.install/<id>.jsonl`, own process groups, streamed output | cancel, resume and live logs |
| User data separated from the prefix (`LIGANDRY_DATA`, default `~/.local/share/ligandry`) | repair and uninstall can never touch screens, libraries or grid caches (note: install-map 1.10) |

### 3.3 The terminal face

#### 3.3.1 One command, zero questions when a browser exists

The distribution URL is an owner decision (placeholder `<INSTALL_URL>`).

```
$ curl -fsSL <INSTALL_URL> | sh

Ligandry setup  -  everything goes into ~/.ligandry, no sudo needed

  [ok] This computer   Ubuntu 24.04 (WSL2), x86_64, 24 threads, 20 GB RAM
  [ok] Disk space      444 GB free
  [ok] Internet        github.com, pypi.org, conda.anaconda.org reachable
  [ok] Package tool    uv downloaded and checked (39 MB)
  [ok] Ligandry 0.1.0  ready (Python 3.12)
  [ok] Started         Ligandry is running on this computer only

  Finish setup in your browser:   http://127.0.0.1:8000     (opened for you)
  Closed it by mistake? Press Enter here to open it again.
  Keep this window open while Ligandry runs. Ctrl+C stops it.
```

Design notes **[design]**:

- Output is ASCII-safe (`[ok]`, `[..]`, `[!!]`), honours `NO_COLOR`, falls back to plain lines when stdout is not a TTY or
  `TERM=dumb`, and never uses emoji (VS_UI icons rendered as missing-glyph boxes on this host **[note: ran]**).
- Eight lines, no progress bars unless a download takes longer than 3 seconds (then one line updates in place).
- Stable exit codes: `0` ready, `1` failed, `2` usage error, `3` a system package is needed, `4` unsupported system,
  `5` network unreachable, `6` not enough disk, `130` cancelled.
- If the port is busy the bootstrap picks the next free port and prints it.

#### 3.3.2 When the terminal cannot continue (names the fix, exits with code 3)

```
  [ok] This computer   Ubuntu 22.04, x86_64
  [!!] Downloads       neither curl nor wget is installed, and Python could not reach the internet

       Run this once, then run the same command again:

         sudo apt-get update && sudo apt-get install -y --no-install-recommends ca-certificates curl

       Why: Ligandry needs one program that can download files. Nothing else is needed yet.
  (exit code 3)
```

Later prerequisites (git, a compiler) are **not** a terminal matter: the bootstrap continues to the browser, where the
Check step handles them with a "Check again" button (3.4.1).

#### 3.3.3 Headless, SSH, WSL

| Situation | Behaviour |
|---|---|
| No `DISPLAY` / no browser opener works | Print the URL and "open it on any computer with a browser". |
| SSH session | Also print `ssh -L 8000:localhost:8000 <user>@<host>` with the right port. |
| WSL2 | Try `wslview`, then `cmd.exe /c start`, then `explorer.exe`; Windows reaches the WSL port through localhost forwarding **[infer]**. |
| Fully terminal-only wish | `ligandry install --text`: the same plan and events as a TUI checklist (the interactive checklist the plan promises). |
| Scripts / CI | `ligandry install --profile starter --yes --json` prints one NDJSON event per line (same schema as the stream). |

#### 3.3.4 Handover from terminal to browser: the one-time token

The browser must be able to use the installer without the server being open to every page in the browser.
Today the API has no authentication and no CORS policy **[note: ran]**. Any web page open in the same browser can send simple cross-origin requests to `localhost:8000` (stop, pause and restart take no body, and multipart uploads are simple requests), and DNS rebinding can let it read responses **[infer]**. **[design]**

1. The bootstrap starts `ligandry serve --setup` bound to `127.0.0.1`, with a random one-time token held in memory.
2. It opens `http://127.0.0.1:<port>/#t=<token>`. The token is in the fragment, so it never reaches server logs or Referer.
3. The SPA calls `POST /api/session {token}`; the server answers with an `HttpOnly; SameSite=Strict` cookie, the token is
   burned, and the SPA runs `history.replaceState` to remove the fragment.
4. Every mutating API route requires the cookie **and** an `Origin`/`Host` on an allow-list (`127.0.0.1`, `localhost`, `[::1]`).
5. Opening the bare URL without a cookie shows: "This window is not signed in. Press Enter in the terminal where Ligandry
   is running to get a fresh link." (Enter prints and opens a new token link.)
6. Letting other computers connect is a Settings switch, off by default, and then requires a persistent API token.

#### 3.3.5 While the browser wizard works, the terminal follows

```
  Following setup in your browser (you can close the browser; this continues)
  [2/5] rdkit-meeko    Preparing molecules       371 MB   62%   5.2 MB/s
  [3/5] autogrid4      Waiting
```

If the person presses Ctrl+C once, the terminal asks the same question the browser asks (3.7.1): "Stop installing? [k]eep
going, [s]top and clean up, [p]ause". Ctrl+C twice stops Ligandry and leaves the journal for resume.

#### 3.3.6 The CLI as a plain consumer

```
$ ligandry install --profile starter
Plan for this computer (Ubuntu 24.04, WSL2, RTX 5070 Laptop 8 GB)
  core          the Ligandry server and web interface      133 MB   ok
  rdkit-meeko   prepare proteins and molecules             371 MB   ok
  autogrid4     build scoring maps (adds micromamba 18 MB)  28 MB   ok
  autodock-gpu  docking on your GPU                       1.6 GB    ok, built for your RTX 5070 (a few minutes)
  sample-data   the Example screen                          40 MB   ok
Download about 2.2 GB. Disk about 2.5 GB. You have 444 GB free.
Proceed? [Y/n]
```

(Sizes are the measured ones from the notes, **[note: ran]**; the build time is stated in the manifest but was not timed.)
`--dry-run` prints the plan only. `--from components.lock` reproduces a setup. `ligandry doctor --fix` runs the repair path.

### 3.4 The browser face: the Setup wizard (`/setup`)

Five steps in a left stepper: **Check, Choose, Review, Install, Test**. Margin notes explain each. Back always works until
Install starts.

#### 3.4.1 Step 1: Check ("Let's see what this computer can do")

Runs preflight P01-P17 **[note: install-map 6.2]** and groups results into six plain rows. Takes 2-8 seconds
(`detect()` alone is 0.1-0.2 s, the network probe dominates **[note: ran]**).

```
 Setup   [1 Check] 2 Choose  3 Review  4 Install  5 Test
 --------------------------------------------------------------------------
  Let's see what this computer can do

  This computer     Ubuntu 24.04 on WSL2 - 24 threads - 20 GB memory          ok
  Graphics card     NVIDIA RTX 5070 Laptop - 8 GB - driver 592.02              ok
                    Newer than ready-made AutoDock-GPU: we will build it for
                    your card (one time).                                    [why?]
  Disk space        444 GB free here. Your choice will need about 9 GB.        ok
  Internet          Reached 11 of 11 sites at about 8 MB/s                     ok
  Tools             git, make, g++ found                                       ok
  Permissions       Installing for your user only. No administrator needed.    ok

  This computer can run Ligandry.                                  [ Continue ]
```

Row anatomy: status icon (shape + text, never colour alone), one-line result with the measured values, a `Why?` popover
("What we check and why": one sentence), and when not `ok`, the fix block (3.5, 3.6). A failed row never hides the others.
The page title changes with the worst state: "This computer can run Ligandry" / "Almost: one thing needs you" /
"Ligandry cannot run here yet, and here is why".

A `Show details` toggle reveals raw facts (glibc, kernel, compute capability, driver CUDA version from the cudart probe,
filesystem of the prefix, `nvidia-smi` stderr) with a "Copy" button, for people who file support requests.

#### 3.4.2 Step 2: Choose ("What do you want to do?")

Goal cards, not component lists. The server preselects the **Starter** (the cheapest set that can run the Example on this
machine, `GET /api/profiles`).

| Card | Contains (resolved by the server) | Shown size / note |
|---|---|---|
| **Start docking on this computer** (preselected) | Starter: launcher, molecule preparation, scoring maps, the cheapest working docking engine for this GPU, Example data | e.g. "2.2 GB, about N min at your speed" |
| **Add AI re-scoring (GNINA)** | GNINA + `cuda-dnn` GPU libraries (auto-added) | "2.0 GB + 3.5 GB of GPU libraries" |
| **Predict how molecules bind with AI (Boltz-2)** | Boltz-2 (+ model download step, 6 GB) | rated `ok`/`note` per GPU; an old GPU shows why it cannot |
| **Flexible-protein docking (DynamicBind)** | DynamicBind (9 GB) | **blocked** on a Blackwell GPU with the reason (old PyTorch stack) **[note: ran, sim]** |
| **Use another computer for the heavy parts** | remote backends | disabled: "Coming later" (backend G15 is P2) |

Under the cards, `Customise components` expands the full checklist grouped Core / Engines / Preparation / Backends / Extras.
Each row: checkbox, plain name, one-sentence purpose, size, compatibility chip (`Ready` / `Works, with a note` / `Not
available here` + reason), and "Needed by: ...". Ticking GNINA auto-ticks its dependencies with a visible "added because".
Profile names in the CLI stay `minimal|docking|full|hpc-worker`; the wizard adds `starter` and shows friendlier names.
Components rated `unavailable` here (GNINA on aarch64, Vina-GPU without OpenCL) are listed, greyed, with the reason,
and are **excluded from the executable plan** (today they would still be planned and downloaded **[note: ran, sim]**).

#### 3.4.3 Step 3: Review ("Here is exactly what will happen")

The install equivalent of the Review step in a screen: the Sentence for installs plus a table. No surprises later.

```
 Review the plan                     2.2 GB to download - 2.5 GB on disk - about 9 min at your speed (estimate)
 --------------------------------------------------------------------------------------------------------------
  1  Ligandry core            Runs the program you are looking at.             133 MB    1 step
  2  Molecule preparation     Builds 3D molecules and the protein.             371 MB    2 steps   [steps v]
  3  Scoring maps             Pre-computes the protein's grid.                   46 MB    2 steps   adds micromamba (18 MB)
  4  AutoDock-GPU             Docks molecules on your GPU.                      1.6 GB    4 steps   built for your RTX 5070
        1 Download build tools (1.5 GB)  2 Get the source (pinned v1.6)  3 Compile for your GPU (a few minutes, no %)  4 Test
  5  Example data             The protein and molecules for the Example.         40 MB    1 step
 --------------------------------------------------------------------------------------------------------------
  Free after install: 441 GB    [ Install ]   [ Change choices ]   [ Copy as command ]   [ Save as components.lock ]
```

Every step has a plain `title` and `why` (manifest fields). `Copy as command` shows the exact `ligandry install --with ...`
for people who want to repeat it. Estimates carry an evidence chip: the download time is `measured here` once the speed
probe has run, compile time is `unverified` until the first build on this machine, then `measured here`.

#### 3.4.4 Step 4: Install ("Installing - you can start as soon as the first part is ready")

```
 Installing 3 of 5                                                       [Pause] [Stop]
 [##########---------------------]  38%   about 6 min left (measured speed 8.4 MB/s)
 --------------------------------------------------------------------------------------------
  [ok] Ligandry core            done  12 s
  [ok] Molecule preparation     done  41 s
  [..] Scoring maps             Downloading micromamba 18 MB, then 28 MB of tools
  [  ] AutoDock-GPU             waiting - needs Scoring maps first
  [  ] Example data             waiting

  Show details  (live log, copy, save)
  --------------------------------------------------------------------------------------------
  Ready to try? The Example screen needs steps 1-5. We will tell you the moment they are done.
```

Behaviour **[design]**:

- **Weighted bar.** Overall progress weights transfer steps by bytes and builds by remembered duration. If any part is
  indeterminate the label says "estimate".
- **Phase labels, not jargon:** `Downloading 812 MB of 3.6 GB - 4.1 MB/s - about 11 min left`; `Unpacking`; `Linking`;
  `Compiling for your RTX 5070 - this step has no percentage - 3 min 20 s so far`; `Checking`.
- **Heartbeat for builds.** Elapsed time, a line counter and the last log line, so a silent compile is not mistaken for a hang
  (the installer today buffers all output **[note: code]**). With reduced motion the heartbeat is text only.
- **Continue in the background.** Once the Starter set is installed and its smoke tests passed, a banner offers "Run the
  Example now"; optional parts (GNINA, Boltz-2) keep installing and show in the Install pill. The GPU and disk are shared:
  the Example is allowed to run alongside downloads, but not alongside a compile (the pill says "waiting for the build").
- **Needs-input pause.** If a step needs a root-only prerequisite that was not caught by Check (for instance the person
  added DynamicBind later), only that component pauses and shows the System step card (3.6); the others continue.
- **Log drawer.** Virtualised, filterable by component and stream, with Copy and Save. Full text is also in
  `<prefix>/logs/install-<id>.log`. Secrets (tokens, proxy credentials) are redacted in display and file.
- **Stop** and **Pause** are explained before they act (3.7.1).

#### 3.4.5 Step 5: Test ("Making sure each part really works")

Smoke tests are real, not `--version`. `--version` starts fine on a binary compiled for another GPU generation **[note:
inferred]**, and the current doctor prints a green check for a glibc failure **[note: ran]**.

| Component | Test | Success text (example) |
|---|---|---|
| core | server answers; web assets present | "The web interface is served." |
| molecule preparation | import RDKit and Meeko; prepare one molecule; count its free bonds | "Prepared benzene and benznidazole (5 free bonds)." |
| scoring maps | build maps for the 81-atom fragment | "Built maps in 0.3 s." |
| AutoDock-GPU | one-second real docking of a test molecule; read the DLG; **probe limits** (57/58 torsions and 256/257 atoms in 0.5 s each **[note: ran]**) | "Docked a test molecule in 0.8 s on your RTX 5070. This build accepts up to 57 free bonds and 256 atoms (checked just now)." |
| GNINA | dock one molecule against the fragment; confirm GPU use | "Docked in 4.1 s using your GPU." |
| Boltz-2 / DynamicBind | tiny prediction; check the PyTorch build has this GPU's architecture | "PyTorch includes kernels for your GPU." / "does not: see why" |

The final screen: "Ligandry is ready." with two buttons: **Run the Example screen** (about a minute) and **Start my own screen**.
Optional, explicit, default **on** for desktop Ubuntu and hidden on WSL: "Add Ligandry to the app menu (no administrator
needed)". Nothing else is created silently (VS_UI wrote a Desktop shortcut and a menu entry on its own **[note]**).

#### 3.4.6 The first success: the Example screen

A real run on real engines, labelled **Example** in its header and Sentence, never a simulation (VS_UI's "Thesis Demo" was
a scripted animation inside the real monitor, `vsui-audit` F-RUN-3). **[design]** Content, which needs owner decisions:

| Item | Requirement | Open point |
|---|---|---|
| Protein | trypanothione reductase `tr.pdb` (chains A and B, 14,938 atoms, no HETATM) with the thesis box centre (58.99, 58.47, 49.19), size 30 x 26.25 x 26.25 A | owner confirms provenance and sharing; receptor preparation time for a 15,000-atom protein was never measured **[note]** |
| Molecules | five drug-like molecules, correct SMILES, plus one control | the VS_UI "drug" SMILES are mislabelled (`vsui-audit` F-ENV-5), so a corrected, RDKit-checked set is needed |
| Engine | whatever is installed: AutoDock-GPU (about 0.25-0.6 s per small molecule at 5 runs **[note: ran]**) and GNINA if present (5-12 s per molecule **[note: ran]**) | target total under 90 s; to be measured before the number is printed anywhere |
| Rehearsal set | "When something is off": a 15-mer peptide (62 free bonds, over the 57 limit), a macrocycle opened by Meeko (`TORSDOF 0` but 14 `BRANCH`), a molecule with no rotatable bond (adamantane) and a PDBQT file with 0 free bonds (the VS_UI failure) | fixtures are specified by the flexibility note's Table A; owner supplies structures |

### 3.5 Compatibility matrix: every state, what is shown, what the person can do

Format: **detect** (how), **sees** (microcopy, abbreviated), **can** (actions). Evidence: `N` = from notes (ran or sim), `I` =
unverified inference that must be checked on that configuration before shipping.

#### 3.5.1 Operating system and platform

| ID | Situation | Detect | She sees | She can | Ev. |
|---|---|---|---|---|---|
| OS1 | **Ubuntu 24.04** (reference) | `/etc/os-release` ID, VERSION_ID; glibc 2.39 | all green | continue | N |
| OS2 | **Ubuntu 22.04** | VERSION_ID; glibc 2.35 | "Supported. Python 3.12 will be downloaded for Ligandry (about 30 MB) because this system has 3.10." | continue | N (glibc 2.35 is GNINA's exact floor), I (Python size) |
| OS3 | **Ubuntu 20.04** | glibc 2.31 | "Supported with limits. GNINA needs glibc 2.35 and this computer has 2.31, so GNINA is not offered. AutoDock-GPU is." GNINA row shows `Not available here`. | continue without GNINA; "Use another computer" (later) | N |
| OS4 | **Ubuntu newer than 24.04** (26.04: Python 3.14, gcc 15) | VERSION_ID > 24.04 | "Newer than we have tested. Ligandry brings its own Python and compilers, so this usually works." | continue | I |
| OS5 | **Not Ubuntu** (Debian, Fedora, macOS) | ID != ubuntu | "Ligandry supports Ubuntu for now. This is X." Check blocks; Expert override "Try anyway (no support)" | stop, or override | N |
| OS6 | **aarch64** | `arch:aarch64` | "ARM computer: AutoDock-GPU (OpenCL) is available; GNINA is not." Unavailable components removed from the plan | continue | N (assets exist; nothing run) |
| OS7 | **WSL1** | `uname -r` lacks `WSL2`; no `WSLInterop` | "This is WSL version 1, which cannot use the GPU." Fix: in Windows PowerShell `wsl --set-version <Ubuntu name> 2` | CPU-only plan, or fix and re-check | I (command) |
| OS8 | **WSL2 with NVIDIA** (this host) | `wsl` token; `/usr/lib/wsl/lib/libcuda.so.1` | "GPU found through Windows. Do not install a Linux NVIDIA driver here." | continue | N |
| OS9 | **WSL2, no GPU passthrough** | `nvidia-smi` absent | "Ubuntu cannot see your GPU. Update the NVIDIA driver in Windows, then in Windows PowerShell run `wsl --update` and `wsl --shutdown`, then reopen Ubuntu." [Check again] | CPU plan or fix | I |
| OS10 | **Running as root / in a container** | uid 0; `/.dockerenv` | "Run Ligandry as a normal user. Installing as root puts files in /root." | continue (warn) | I |
| OS11 | **Jetson / L4T** | no `nvidia-smi`, L4T release file | "Jetson boards are not supported." | stop | I |

#### 3.5.2 GPU and driver

| ID | Situation | Detect | She sees | She can | Ev. |
|---|---|---|---|---|---|
| G1 | **NVIDIA, cc 7.5-9.0, driver fine** | `nvidia-smi` + cudart probe (driver CUDA, device count, cc, free VRAM) | "RTX 3090, 24 GB. Ready-made AutoDock-GPU will be used." | continue | N (binary SASS sm_50-sm_90; not run natively) |
| G2 | **Blackwell** (cc >= 10: RTX 50, B200) | `gpu:blackwell` | "Your RTX 5070 is newer than the ready-made AutoDock-GPU downloads, which stop at an older generation. Ligandry will build it for your card once: about 1.6 GB of build tools stay on disk, then a few minutes of compiling. It only runs on this GPU model; if you change GPU, Ligandry will offer to rebuild." Needs git, make, g++ (found / not found + block 2) | continue; see time as elapsed | N (worked here); time `unverified` |
| G3 | **Mixed GPU generations** | per-GPU cc differs | per-GPU table with "Use for docking" tick boxes; "multi-GPU build is experimental" chip | choose GPUs | I (multi-target build never run) |
| G4 | **Driver too old** | cudart driver CUDA < component's `min_driver` | "Your graphics driver supports CUDA 12.2; GNINA needs 12.8 and your card needs driver 570 or newer. Update the driver." Native: `sudo ubuntu-drivers install` or `sudo apt-get install -y nvidia-driver-580` then reboot. WSL: update the Windows driver. Offered alternative: "Use the older-GPU build of AutoDock-GPU (CUDA 11)" when the card is cc <= 8.6 | update, alternative, or CPU plan | I (minimum-driver table is from memory; must be verified; asset exists **[note: ran]**) |
| G5 | **`nvidia-smi` present but failing** (driver/library mismatch before reboot) | non-zero exit, stderr | "NVIDIA's tool is installed but reported a problem:" raw stderr in a code block. "This often means a reboot is needed after a driver update." | reboot, [Check again] | N (today stderr is discarded and the host is treated as no GPU) |
| G6 | **No NVIDIA GPU** | no `gpu:nvidia` | "No NVIDIA graphics card found. Docking on the CPU works but is slow: GNINA on CPU took about 25 times longer in a test. This plan skips the 3.5 GB of GPU libraries, so GNINA is not offered: its binary needs them to start even without a GPU." Offers `pocl` CPU OpenCL (517 MB) as **Experimental** | CPU plan, remote (later) | N (loader-level only; no docking was run on pocl) |
| G7 | **AMD / Intel GPU with OpenCL** | real probe: loader, each ICD resolves, platforms/devices listed | device names listed; or "OpenCL is not set up" + block 3 | install runtime, or skip | N (not testable here) |
| G8 | **Kepler or older** (cc < 5.0) | cc | "This card is too old for CUDA 12." | CPU plan | N (lowest SASS sm_50) |
| G9 | **Pascal / Maxwell** (cc 5.x-6.x) | cc | "AutoDock-GPU works. AI engines (Boltz-2) need a newer card and are not offered." | continue | I (cuDNN 9 on Pascal unverified; PyPI torch is CUDA 13) |
| G10 | **Small GPU memory** | free VRAM < engine minimum | "Boltz-2 may not fit in 8 GB for proteins over about 500 residues." chip on the engine card | continue | I |
| G11 | **GPU changed after install** | startup health check compares built `TARGETS` vs current cc | Home amber card: "AutoDock-GPU was built for RTX 5070 but this computer now has an RTX 4060." [Rebuild] | rebuild | I |

#### 3.5.3 Tools, permissions and filesystem

| ID | Situation | Detect | She sees | She can | Ev. |
|---|---|---|---|---|---|
| T1 | **No curl and no wget** | P07 | terminal exit 3 (3.3.2) or the same in the Check row | block 1 | N |
| T2 | **No git** (Blackwell build, s4pred, DynamicBind, Vina-GPU) | P12 vs selected components | System step card, block 2 "Needed to download source code for AutoDock-GPU" | run it + Check again, or choose a component that does not need it | N; tarball fallback is I |
| T3 | **No compiler / make** (Blackwell build) | P12 | same card: `sudo apt-get install -y --no-install-recommends git build-essential` | same | N |
| T4 | **Missing runtime libraries** (`libgomp1`, `libx11-6`, `libxext6`, `libxrender1`; OpenCL loader) | `ldconfig -p` | block 1 lines, each with the component that needs it | run + Check again | N (names verified by ELF, rest I on slim images) |
| T5 | **No conda / mamba** | P11 | nothing to ask: "Adds micromamba (18 MB) for scoring-map tools." shown in the plan | none | N (micromamba worked here) |
| T6 | **User's conda has other channels or Terms-of-Service prompts** | `.condarc` | nothing: Ligandry always uses its own micromamba with `--override-channels -c conda-forge` | Settings: "Use my conda" (Expert) | I (owner decision pending) |
| T7 | **No sudo rights** | `sudo -n true` (informational) | on the System step card: "No administrator rights? Copy this message to the person who manages this computer." (Copy as message) | copy | N |
| P1 | **Prefix on `/mnt/c` (WSL drives), NFS, exFAT** | `findmnt -T` | "This folder is on a Windows or network drive. Engines run slowly and may not start there. Choose a folder inside Linux." with folder field pre-filled | pick folder | I |
| P2 | **Path has spaces or non-ASCII** | regex | "Tools break on paths with spaces. Choose another folder." | pick folder | I |
| P3 | **Prefix not writable** | `access()` | "Ligandry cannot write to this folder." | pick folder | N |
| P4 | **`/tmp` is `noexec` or tiny** | mount options | Ligandry sets `TMPDIR=<prefix>/tmp` and says so in details | none | I |
| P5 | **A second install is running** (CLI plus browser, or two tabs) | lock file with PID | "An installation is already running (started 3 min ago from the terminal)." [Watch it] | watch | N (no lock today) |
| P6 | **Prefix was copied or moved** | `state.json` records absolute prefix + host fingerprint | "This install was made somewhere else. Parts may not work." [Rebuild for this computer] | rebuild | N (AutoDock-GPU RUNPATH is absolute) |

#### 3.5.4 Disk

| ID | Situation | Detect | She sees | She can | Ev. |
|---|---|---|---|---|---|
| D1 | **Not enough space (preflight)** | `disk_usage` for prefix, cache, tmp; plan numbers + 15% margin | "You have 12 GB free here. This plan needs 19 GB (including a safety margin)." Three fixes with numbers: **Free up 6.1 GB** (clear download caches), **Choose another folder**, **Remove GNINA from the plan (saves 5.5 GB)** | any | N (nothing checked today) |
| D2 | **Disk fills during install** | ENOSPC | the install **pauses** (no rollback): "Your disk is full. Free some space, then Continue." live free-space meter | free, Continue, or Stop | N (today: rollback then traceback) |
| D3 | **Cache and prefix on different filesystems** | `st_dev` | "Downloads are cached on another drive; both need space." two meters | move cache | I |

#### 3.5.5 Network

| ID | Situation | Detect | She sees | She can | Ev. |
|---|---|---|---|---|---|
| N1 | **No internet** | P08 all hosts fail, DNS | "Ligandry cannot reach the internet. The interface works offline; installing needs a connection or an offline bundle." | Connect + [Check again]; Network settings (proxy); **Install from a bundle** (path field with a sandboxed file picker) | N; bundle is not implemented yet (`capabilities.offline_bundle`) |
| N2 | **Proxy** | `https_proxy` env, failing direct probe | "A proxy is configured but not answering" or a form: proxy URL, no-proxy list; applied to every tool Ligandry starts | [Test connection] lists each host with time | N (uv/urllib honour it; conda/git need explicit config **[I]**) |
| N3 | **TLS-intercepting proxy** | certificate verify failure | "Your network re-signs secure connections. Choose its certificate file." | file picker, then sets `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `UV_NATIVE_TLS`, `GIT_SSL_CAINFO`, conda `ssl_verify` together | I |
| N4 | **Slow network** | speed probe < 1 MB/s | ETA shown honestly ("about 3 h 20 min for GNINA"); "Install the small parts now and GNINA later" preselected; **Pause and continue later** (downloads resume from `.part` files) | reorder, pause | N (60 KB/s observed) |
| N5 | **GitHub rate limit** | HTTP 403 with limit headers | not shown to people: direct pinned release URLs avoid the API; if still hit: "GitHub is limiting requests from your network. Retry in 40 min or add a free access token (optional)." | token field | N |
| N6 | **One host is down mid-install** (Zenodo for DynamicBind returned 504 **[note: ran]**) | HTTP 5xx / timeout after retries | "zenodo.org is not answering. Everything before this step is kept." | **Retry now**, **Retry in 10 min**, **Skip DynamicBind for now** | N (today rollback discards 8 GB) |
| N7 | **Model files at first use** (Boltz-2 downloads several GB at first run **[note: inferred]**) | component `post_install: download weights` | an explicit install step "Download model files (about N GB)" so the first screen does not fail on an offline machine | skip, or include in bundle | I |

#### 3.5.6 Process, integrity and repair

| ID | Situation | Detect | She sees | She can | Ev. |
|---|---|---|---|---|---|
| X1 | **She presses Stop** | cancel request | confirmation that names consequences (3.7.1) | see 3.7.1 | N |
| X2 | **She closes the browser tab** | none | nothing changes; the pill and Home show the running install | reopen | design |
| X3 | **She closes the terminal** | SIGHUP | server stops; next start shows "Setup was interrupted" (X4) | Resume or Clean up | N |
| X4 | **Killed / power loss / crash** | journal without `finished` | Home amber card: "Setup was interrupted while installing GNINA." | **Resume** (skip finished steps) or **Clean up** | N (journal does not exist today) |
| X5 | **Partial failure** | `install.finished status=partial` | result screen (3.7.2) | per-item retry | N |
| X6 | **Build fails** | non-zero compiler exit | `E_BUILD_FAILED`: "AutoDock-GPU could not be built for your GPU." last 15 log lines folded, full log link, **Copy support report** (redacted) | Retry, Report, or use another engine | N |
| X7 | **Checksum mismatch** | sha256 vs manifest | `E_CHECKSUM_MISMATCH`: "The downloaded file is damaged. It was deleted." auto-retry once | Retry | N (no checksum today) |
| X8 | **Installed but cannot start** | smoke test | decoded by cause: `E_LIB_MISSING` (names apt package), `E_GLIBC_TOO_OLD`, `E_DRIVER_TOO_OLD`, `E_WRONG_ARCH` | the matching fix; [Repair] | N (glibc failure is currently reported healthy) |
| X9 | **`state.json` damaged** | JSON error | "Ligandry's install record was damaged and was rebuilt from what is on disk." (from `.bak`, else by scanning) | none | N (today every command crashes) |
| X10 | **Server restarts mid-install** | stale lock + journal | the wizard reconnects, shows where it was, offers Resume | Resume | N |
| X11 | **Interrupted by a newer driver / reboot** | health on start | amber card on Home | Doctor | I |

### 3.6 Root-only prerequisites: the "One-time system step" card

Shown inline wherever a check or a paused component needs a system package. Never a modal, never a password field.

```
 +-- One-time system step ----------------------------------------------------------+
 |  AutoDock-GPU needs three tools that only an administrator can install:          |
 |    git (to download source code)  -  make and g++ (to compile for your GPU)       |
 |                                                                                  |
 |  Copy this into your Ubuntu terminal:                                    [Copy]  |
 |  | sudo apt-get install -y --no-install-recommends git build-essential         | |
 |                                                                                  |
 |  [ I ran it - check again ]    [ Copy as message for my administrator ]          |
 +----------------------------------------------------------------------------------+
```

- Blocks are generated for exactly the selected plan. The base set is **[note: install-map section 4, apt candidates verified on 24.04]**:

```bash
# 1. Base (only the lines the plan needs)
sudo apt-get update
sudo apt-get install -y --no-install-recommends ca-certificates curl libgomp1 libx11-6 libxext6 libxrender1
# 2. Selected engine clones source or builds from source
sudo apt-get install -y --no-install-recommends git build-essential
# 3. OpenCL (AMD, Intel, CPU only). Pick the vendor line the card matches
sudo apt-get install -y ocl-icd-libopencl1 clinfo
sudo apt-get install -y mesa-opencl-icd        # AMD / Intel via Mesa
# 4. NVIDIA driver on native Ubuntu (not WSL). Reboot afterwards
sudo apt-get install -y nvidia-driver-580
```

- Each line carries a one-sentence reason and the component that needs it; the card lists only what is missing now.
- "Check again" re-runs **only the checks that card owns** (P12, P13, ...), not the whole preflight.
- Root-free alternatives are shown as a secondary link where one exists and is verified (micromamba already covers
  conda-forge tools; "git via conda-forge" is **[infer]** and ships only after being tested).
- On WSL the card says "Run this in your Ubuntu terminal (the same window you started Ligandry from)".

### 3.7 Stop, partial failure, repair

#### 3.7.1 Stop and Pause (explain, then act)

Stop dialog (the only dialog in the installer; buttons name consequences):

> **Stop installing?**
> The step that is running (Compiling AutoDock-GPU) will be stopped and its unfinished files removed.
> Already finished: Ligandry core, Molecule preparation, Scoring maps. These stay.
> Files you downloaded are kept so a later install is faster.
> **[Keep installing]  [Stop and clean up]  [Pause instead]**

Pause means "finish the current download or step, then wait". It is available at step boundaries only, and says so.
Stop sends SIGTERM to the step's process group and SIGKILL after 5 s (the pattern engines already use **[note: code]**).

#### 3.7.2 Partial failure ("Mostly done")

```
 Mostly done: 4 of 5 parts installed
  [ok] Ligandry core   [ok] Molecule preparation   [ok] Scoring maps   [ok] Example data
  [!!] AutoDock-GPU    could not be built (E_BUILD_FAILED)                   [Retry] [See why] [Copy support report]
 You can already use: preparing molecules and building maps.
 Docking needs AutoDock-GPU. [Retry the build]   [Use GNINA instead (2.0 GB + 3.5 GB)]
```

Failed components show a stable code, one sentence, a cause, and buttons. Components not attempted because a dependency
failed are listed as "Waiting for AutoDock-GPU", not as failures. The summary names what still works.

#### 3.7.3 Repair and Doctor

`/engines` and `/doctor` run the same checks as setup plus engine self-tests. Each broken item has a **Repair** that
re-runs only the failing step(s) from the journal, or **Rebuild for this computer** for hardware-bound builds. A "Copy
support report" produces a redacted text (home path replaced with `~`, tokens removed) for bug reports.

### 3.8 Time budget for the first success

| Piece | Measured on this host **[note: ran]** | Note |
|---|---|---|
| uv (39 MB) | 43 s | pinned release URL; resume if slow |
| launcher venv + wheel | 0.04 s + 2.3 s | the wheel must include the web assets |
| core 133 MB, preparation 371 MB | download-bound | |
| scoring-map tools | micromamba 18.3 MB, env in 23 s | download took 305 s at 60 KB/s |
| AutoDock-GPU (Blackwell) | 1.5 GB env + compile | **compile time not timed in the notes** |
| AutoDock-GPU (other NVIDIA) | 11.9 MB binary + libraries | needs the `cuda-core` split to stay small |
| Example screen | a campaign from raw inputs ran in about 45 s (owner's earlier run; the notes do not record its inputs or engines) | the real TR protein is unmeasured |

At 100 Mbit/s (about 12 MB/s, **arithmetic** not measurement) the 2.2 GB Starter downloads in about 3 minutes; at 60 KB/s it
takes about 10 hours, which is why the plan shows the measured speed, offers to defer big parts, and resumes downloads.


---

## 4. The new-screen journey

Six steps, in the order the task names them: **Target, Pocket, Molecules, Engines, Flexibility and chemistry, Review.**
Engines come before Flexibility on purpose: free-bond limits, macrocycle support and "this engine decides by itself" are
properties of the chosen engines, so the Flexibility step can show one status column per engine.

### 4.0 The frame every step shares

```
 New screen   Target ok - Pocket ok - Molecules [3] - Engines - Flexibility - Review          Draft saved 12:04
 -------------------------------------------------------------------------------------------------------------
  Which molecules do you want to test?                                      |  ABOUT THIS STEP
                                                                            |  Docking tries each molecule in the
   ( step content )                                                         |  pocket and scores the fit...
                                                                            |  LIGANDRY NOTICED
                                                                            |  1,250 lines read; 46 could not be
                                                                            |  read (list). 12 duplicates.
                                                                            |  IF YOU ARE UNSURE
                                                                            |  Keep duplicates removed.  [Use this]
 -------------------------------------------------------------------------------------------------------------
  Docking 1,198 molecules into the pocket of chain A ... (the Sentence, live)        [ Back ]  [ Continue ]
```

- **Stepper** is navigation, not a gate. Status per step: `Not started`, `Ready`, `Needs you` (open decision or blocker),
  `Done`. Steps are always clickable; Review lists what is missing with links.
- **The Sentence bar** is always visible at the bottom; it grows as the plan does, and its phrases are links.
- **Draft autosave** every change (debounced 800 ms) to `PUT /api/drafts/{id}`; created lazily on the first edit so an
  untouched visit leaves nothing behind. "Draft saved 12:04" is announced politely to screen readers once per minute.
- **Primary button label states the next thing**: "Continue to Pocket", never "Next". On Review it is "Start screening ...".
- **Keyboard:** `Alt+Left/Right` between steps, `Ctrl+Enter` continue, `?` opens the "why" palette for the focused control.
- **Server-side planning:** after every meaningful change the client debounces 250 ms and calls `POST /api/plan` with the
  draft. The response carries notices and decisions for the whole plan; each step shows the ones that concern it.

### 4.1 Step 1: Target ("Which protein do you want to find binders for?")

**Sources** (radio cards): *Drop a file* (`.pdb .ent .cif .mmcif .pdbqt`, optionally `.gz`), *Fetch from the PDB by ID*
(4 characters; disabled offline with "Needs the internet. Why?"), *Use the Example protein*, *Recent targets*. The browser
**uploads** the file (`POST /api/receptors` multipart). Today a receptor is a server path string **[note: ran]**, which a
browser cannot supply.

**Target report** (from `GET /api/receptors/{id}`, backend G1) as a card with plain rows:

```
 Trypanothione reductase (tr.pdb)                                  2 chains - 982 residues - 14,938 atoms
 Chains        A  491 residues protein     B  491 residues protein                 keep both  [change]
 Hydrogens     Found in your file (7,464). Kept as they are.
 Non-protein   Nothing found (no waters, no ligands, no metals).
 Gaps          None.
 Look at it    [3D preview ........................................]
```

| Control | Default | Validation and notices | Microcopy |
|---|---|---|---|
| Chains to keep | all protein chains | at least one; for a dimer: `T-DIMER` info | "Keep both chains. In many enzymes the pocket sits between two chains." |
| Model (NMR files) | model 1 | `T-NMR` info when more than one | "This file holds 20 models of the same protein. Using model 1." |
| Alternate positions | highest occupancy | `T-ALTLOC` info with count | "17 atoms have two possible positions. Using the more likely one (A)." |
| Waters | remove | none | "Waters are removed. They are usually not part of a docking model." |
| Non-protein groups | **remove**, listed | `X-REC-NONPROTEIN` heads-up listing each with what each engine does | "FAD and NADPH are removed. They shape the pocket in many enzymes. DynamicBind removes them anyway; Boltz-2 ignores them." |
| Keep a group (cofactor, metal) | gated | enabled only when `capabilities.receptor_keep_hetero` is true; today how PDB2PQR and Meeko treat HETATM is **unverified** **[note]** | disabled with Why: "Keeping cofactors is not verified yet in this version." |
| Protonation pH | 7.4 | recommended band 6.0-8.0 drawn on the control; 0-14 accepted by the API; field only used when the file has fewer than 20% hydrogens | "Your file already has hydrogens, so pH is not used." / "Hydrogens will be added at pH 7.4 (PDB2PQR/PROPKA)." |
| Histidine states | automatic | table under Advanced | "3 histidines near the pocket: choose their form" (only after Pocket) |
| Protein flexibility | **Rigid** (read-only) | line `X-REC-RIGID` always visible | "The protein is held still for AutoDock-GPU, Vina-GPU and GNINA. Flexible side chains are not available yet. Why?" (becomes active when the backend verifies receptor flexibility, `capabilities.receptor_flex`) |

Failure notices on upload (`T-*`, blocker unless noted): `T-NOT-PROTEIN` ("This file looks like a small molecule, not a
protein. Add it in step 3."), `T-CA-ONLY` ("Only backbone atoms found; docking needs side chains"), `T-EMPTY`, `T-TOO-BIG`
(limit stated), `T-UNREADABLE` (with the parser's line number), `T-NOH-ADDED` (info). The file is never silently changed;
cleaned structure is a new artefact, downloadable ("Download the prepared protein").

### 4.2 Step 2: Pocket ("Where on the protein should we look?")

The biggest scientific decision, and the one VS_UI answered with a hard-coded coordinate (`vsui-audit` F-RCP-2).

**Five ways** (radio cards, each producing centre and size):

| Way | How | Needs |
|---|---|---|
| **Around a molecule already in the structure** | pick the co-crystallised ligand (hetero list from the report); box = its bounding box + padding | a hetero group |
| **Around residues I choose** | click residues in 3D or type `A:461, A:466`; box = their bounding box + padding | none |
| **Find pockets for me** | list ranked pockets; click one | a pocket-finder component; none exists today (backend G2) - card shows "Install the pocket finder (size from manifest)" |
| **I know the coordinates** | numeric centre and size in Angstrom | none |
| **The whole protein (blind)** | box covering the protein | warns `ADG-BOX-BIG`, blocks `ADG-BOX-MAX` |

```
 Where on the protein should we look?
  ( ) Around a molecule in the structure   (.) Around residues   ( ) Find pockets   ( ) Coordinates   ( ) Whole protein
 +--------------------------------------------------------+   BOX
 |                                                        |   Centre   58.99   58.47   49.19  A
 |            [ 3D: protein, box as a wireframe,          |   Size     30.0    26.3    26.3  A    [ ] keep a cube
 |              drag a face to resize, drag the middle     |   Grid     81 x 71 x 71 points at 0.375 A      [Fine print v]
 |              handle to move ]                          |
 |                                                        |   CHECKS (live)
 |                                                        |   ok   Box contains the picked residues
 +--------------------------------------------------------+   ok   42% of the box is inside the protein
  [ Reset ]  [ Undo ] [ Redo ]   View: [cartoon] [surface]    !    Smaller than your longest molecule + 4 A?  (re-checked in step 3)
                                                              COST   Maps ~36 MB, ~9 s the first time, then cached   [measured on this protein]
                                                              ENGINES  AutoDock-GPU ok (limit about 95 A) - GNINA ok - Boltz-2/DynamicBind: do not use the box
```

**Controls and rules:**

| Control | Default | Rule |
|---|---|---|
| Padding around picked ligand/residues | 4 A (the GNINA autobox default) | 0-20 A; shown in the Sentence |
| Size per axis | server `box/suggest`: ligand/residue extent + padding; 20-30 A for drug-like, 30-40 A for peptides of 5+ residues **[note]** | never smaller than the longest molecule + 4 A (`ADG-BOX-SMALL`, re-checked when molecules are known) |
| Keep a cube | off | when on, one size field |
| Grid spacing (Fine print) | 0.375 A | recommended 0.25-0.5; above 0.5 `heads-up`; above 1.0 `blocker` (AutoDock-GPU refuses **[note: ran]**); API accepts up to 2.0 so the server validates |
| Grid points | derived `size/spacing + 1` shown, even-ness handled by the server | per-axis maximum below 256 for AutoDock-GPU (`ADG-BOX-MAX`: a 96 A edge at 0.375 was rejected after the maps were built **[note: ran]**) so it blocks **before** map building |

**Price tag (measured, TR protein, 9,138 receptor atoms)** **[note: ran]**:

| Box edge | Map build | Maps on disk | Effect |
|---|---|---|---|
| 30 A (thesis pocket) | 9 s | 36 MB | reference |
| 45 A | 34 s | 141 MB | |
| 60 A | 73 s | 289 MB | `ADG-BOX-BIG` heads-up above 60 A |
| 90 A | 203 s | 711 MB | molecules also found other sites: energies 0.7 kcal/mol better on average |

The interface prints: "Bigger boxes find other binding sites, so scores from different box sizes answer different
questions. Ligandry will not rank them together without telling you." For other proteins the price tag is an `estimate`
(AutoGrid time scales with receptor size: about 15x more on the real protein than the 81-atom fragment).

**3D box editor** (Mol* with a custom box shape; accessibility in 9.1): drag a face handle, drag the centre handle, or use
numeric fields. Keyboard: arrow keys nudge 1 A (`Shift` 0.25 A, `Alt` 5 A) on the focused handle; `Tab` cycles handles;
`Ctrl+Z` undoes. The box is a 2 px wireframe with translucent faces; residues inside are drawn as sticks (cap: 400 residues, then
"showing the nearest 400"). **This is the highest implementation risk of the interface** (section 12); the numeric,
residue-based and ligand-based modes must work completely without dragging.

**Trust check** (optional card, shown only when the structure has a reference ligand): "Check my setup by re-docking the molecule
already in your file. If the best pose lands within 2 A of where it sits in the file, the box and effort are adequate."
Runs a one-ligand mini-screen with the AutoDock-GPU reference-pose RMSD option (`--xraylfile` exists **[note: S]**) and shows
RMSD, a pass/fail chip and the 3D overlay. Without a reference ligand the card says "No molecule to compare with. Add a known
binder as a control in step 3 instead." (X-NO-CONTROL).

**Engines that ignore the box:** an info row "Boltz-2 and DynamicBind do not use this box. Ligandry will check where their
poses landed and flag any that are outside it" (`B2-NOT-DOCKING`, `DB-BLIND`).

### 4.3 Step 3: Molecules ("What do you want to test?")

**Sources** (cards, combinable, each adds to one *molecule set*):

| Source | Detail |
|---|---|
| **Drop files** | `.smi .smiles .txt` (SMILES), `.sdf .sd .mol`, `.mol2`, `.pdb`, `.pdbqt`, FASTA `.fasta .fa .pep`, `.zip .tar .tgz` archives. Add (backend G4): `.csv` with a column-mapping dialog ("Which column holds the structure?") and `.gz` of any of these. Both are rejected today **[note: ran]**. Per-file result list: "kept 1,198, skipped 46". |
| **Paste** | text box for SMILES (one per line, optional name after a space), with live line-by-line validation. |
| **Build peptide pieces from a sequence** | the thesis k-mer builder: paste or drop FASTA; min length 3, max 9, step 1 (1-50 each), "remove duplicates" on (keeps the first and lists the rest). Live counts: generated, duplicates removed, per-length distribution (mini bar chart). Provenance kept per piece: protein, start, end. |
| **Example set** | the Example molecules, or the rehearsal set. |
| **From a previous screen** | reuse a set, or only its hits. |

**Intake funnel** (the ledger for libraries; `vsui-audit` R-7). One line, always visible, each count clickable:

```
 Read 1,250   ->   Valid 1,204   ->   Unique 1,198   ->   Selected 1,198
                   46 problems [see list]     6 duplicates [see list]
```

Problems list: line number, text, reason in plain words ("line 87: the brackets do not match, 'C1CC(('"), downloadable. SMILES are
validated **at upload** (today invalid SMILES are accepted and fail later **[note: ran]**).

**Table** (virtualised; section 9.2): thumbnail (drawn from server 2D coordinates, 5.6), name, source, heavy atoms, molecular
weight, rotatable bonds (RDKit strict), charge, 3D (`from your file, kept` / `will be built`), problems. Sort, search, filter,
select. Bulk actions on the selection or on "all matching this filter" (a query, not a list of ids).

**Controls:**

| Control | Default | Notes |
|---|---|---|
| Remove duplicates | on, by canonical SMILES (not by name) | list of removed ones is kept and downloadable ("first one kept") |
| Optional filters (size, charge, peptide length) | **all off**; each shows "would remove N" before it is turned on | never silent (VS_UI pre-screen dropped peptides over 15 residues by default **[note]**) |
| Use | all / selected / random sample of N with a seed | a sample is random with a recorded seed, never "the first 50" |
| Control molecules | none | per row "Mark as control" (known binder / known non-binder). Controls are prepared exactly like the library (VS_UI docked a flexible control against rigid peptides, `vsui-audit` F-FLX-3). Suggest one when none (`X-NO-CONTROL`). |
| 3D shapes | "Keep the 3D shape from my file; build one when there is none" | alternative "Rebuild all shapes" (ETKDGv3 + MMFF94, seed shown). The starting shape is fixed for rings, amides and stereochemistry (`X-LIG-STARTING-SHAPE`) |
| Charge state | as drawn | list `X-LIG-PROTONATION`: "14 molecules have an acid or amine drawn neutral. They will be docked neutral." |

**Already-prepared files.** If the set is (partly) PDBQT, a banner appears *at intake*, not later: "These files are already
prepared, so Ligandry will not remake them. It read how many bonds can move: 212 of 220 files can bend; 8 have none."
The 8 get the `RIGID_BODY` or `SUPPLIED_FILE_UNAUDITED` flag and a Decision in step 5 (5.5). This is the door through which
VS_UI's rigid molecules still enter today **[note: ran]**.

**Big sets.** 100,000 SMILES ingest in about 1 s on the server **[note: ran]**; the interface streams the upload, shows the
funnel as it fills, never renders more than the visible window, and suggests "Test your setup on a random sample of 500 first
(about N minutes)" once a duration estimate exists. For peptide pieces the page adds a foresight line:
"A 9-residue peptide typically has about 39 free bonds, a 5-residue one about 23 [measured for one sequence; it varies with
composition]. Docking gets less reliable above about 15-25 free bonds. Step 5 shows each one." **[note: ran]**

### 4.4 Step 4: Engines ("How should we dock?")

**Engine cards** (one per engine; only the five that exist; accent colour and a distinct glyph per engine, 8.2):

```
 +-- [glyph] AutoDock-GPU ------------------------------------------ Ready - tested 2 min ago - GPU 1 --+
 |  Tries many positions and shapes of each molecule in your pocket and scores them (AutoDock 4 scoring). |
 |  Best for: first pass over many molecules.   Needs: your pocket (box).   Speed here: 0.3-2 s per molecule  [measured here] |
 |  The protein: held rigid.   The molecules: their free bonds are searched.   Limits: 57 free bonds, 256 atoms [checked on 13 Oct] |
 |  [ x ] Use this engine        Effort: ( ) Quick look  (.) Balanced  ( ) Thorough      about 6 min  [measured on similar]  |
 |  [ Fine-tuning v ]                                                                                    |
 +--------------------------------------------------------------------------------------------------------+
```

| Engine | Card sentence (receptor / molecule line) | Status rules |
|---|---|---|
| AutoDock-GPU | "The protein is held rigid. The molecule's free bonds are searched." | needs box; limits from the probe; Blackwell note if built from source |
| GNINA | "The protein is held rigid (flexible side chains: none). The molecule's rotatable bonds are searched; a neural network re-scores the poses." | needs box or reference ligand; **CNN mode** choice with price tag |
| Vina-GPU | "The protein is held rigid. The molecule's free bonds are searched." | unavailable without OpenCL (`VG-NO-OPENCL`): "This computer has no OpenCL driver. On WSL2 the NVIDIA driver offers CUDA only." Evidence `unverified` for all claims |
| DynamicBind | "The molecule is placed anywhere on the protein (no box) and the protein is allowed to move." | blocked on Blackwell until verified (`DB-BLACKWELL`); evidence `unverified` |
| Boltz-2 | "The protein and the molecule are both predicted from sequence and structure. There is no box and no flexibility setting." | needs SMILES; one chain; affinity limit 128 atoms; MSA privacy choice; evidence `unverified` |

A missing engine shows **Install this engine** on its card (size, time, requirements) and opens the install sheet, the same
components as the Setup wizard, without leaving the step.

**Effort presets** with the numbers behind them, per engine, always expandable ("What does Balanced set?" lists every value):

| Preset (display) | AutoDock-GPU (measured, TR, 31 drug-like molecules) | GNINA (measured, TR) |
|---|---|---|
| Quick look (Fast triage) | 10 runs, 1,000,000 evaluations cap, 100 local steps; 0.33 s/molecule; mean +0.20 kcal/mol vs Thorough; 19% of molecules more than 0.5 kcal/mol worse | exhaustiveness 4, 3 poses; about 5.2 s/molecule |
| Balanced | 50 runs; 1.38 s/molecule; seed-to-seed spread 0.11 kcal/mol mean | exhaustiveness 8, 9 poses; about 9.8 s/molecule |
| Thorough (Max accuracy) | 200 runs, 50M budget cap, 0.05 convergence; 2.17 s/molecule | exhaustiveness 64; about 12.2 s/molecule (CNN refinement modes are **not** in presets) |

**Effort scales with free bonds** (AutoDock-GPU): the preset table in the engine note buckets molecules by free bonds
(up to 8, 9-15, 16-24, 25+), because the search budget collapses with flexibility (a 23-bond peptide gets about 12% of the
evaluations it asks for at 20 runs). The card says: "Balanced uses 20 runs for rigid-ish molecules and 50-100 for floppy ones.
Ligandry groups them automatically." The server splits batches by bucket **[design; needs the adapter change]**.

**Fine-tuning** (Advanced, collapsed): schema-driven form built from `x-ligandry` annotations on each engine's JSON schema
(section 10.6). One control anatomy for every parameter:

```
  Search repetitions (runs)                          [ - ]  20  [ + ]   runs
  How many independent searches are run for each molecule; each ends in one pose.
  [----------|=====recommended 20-100=====|-----------]     engine default: 20  [Reset]
  Warns: fewer than 50 with molecules of 10+ free bonds (ADG-RUNS-LOW)
```

Label, one-sentence help (always visible, not a tooltip), unit, recommended band drawn on the slider, engine default with
Reset, `requires` rules enforced with an explanation (for instance choosing a refinement-only local search turns the automatic
budget off and says why, `ADG-LS-HEUR`), and a level (`Basic`, `Advanced`, `Managed`). **Managed** fields (maps file, output
formats, interpreter paths, OpenCL kernel folder) are never asked; they appear read-only in Review's "what will happen".

**Repeatability** (all docking engines): "Random seed: 8415 (chosen for you, recorded)". Docking is random (about 1 kcal/mol
between seeds for a 14-bond control at 20 runs **[note: ran]**; up to 2.3 kcal/mol for a 26-bond peptide), so an option
"Repeat 3 times with different seeds" records each. The default seed is **recorded**, because today an omitted seed is not stored **[note]**.

**Hardware.** A device list by GPU name with free memory ("RTX 5070 Laptop - 6.9 GB free of 8.1"). The UI stores a device
id; the server maps to each engine's index base (AutoDock-GPU is 1-based, GNINA and DynamicBind 0-based **[note: S]**), so the
person never sees an index. CPU threads for GNINA are suggested as `cores / workers` (`GN-CPU-OVERSUB`).

**Engine-specific decisions in this step:**

| Engine | Decision card (appears when relevant) |
|---|---|
| Boltz-2 | **Protein alignment.** "Boltz-2 needs an evolutionary alignment of your protein. Option 1: use the free ColabFold server (your protein's sequence is sent to api.colabfold.com). Option 2: choose your own alignment file. Option 3: skip it (less accurate)." Never defaulted to server silently (`B2-MSA-SERVER`). Also: "Only chain A is modelled. If your pocket is between chains A and B the prediction will not contain it." (`B2-CHAINS`) |
| GNINA | **CNN mode** with price tag: "Re-score the final poses (about +2-3 s per molecule)" default; slow modes carry "about 64 times slower here: 1,198 molecules would take about N days" and a suggestion to run them only on the top hits (`GN-CNN-SLOW`). The two menu entries that cannot work today (`metrics_rescore`, `metrics_refinement`) are never shown **[note: ran]** |
| Vina-GPU | **Algorithm** (three variants, plain differences), box ceilings 100 A / 70 A (`VG-BOX`) |
| DynamicBind | "No box is used. Poses are not relaxed in screening mode." (`DB-NO-RELAX`) |

**Combining engines** ("How should results from several engines be combined?"): *Show each engine separately* (default), or
a recipe from `GET /api/consensus/presets` (`dbsa`, `dbsa-legacy`, `vina_cnn`; URL-safe ids). Always changeable later in Results;
the card states that ranks are relative to this screen (min-max or rank), "not comparable across screens".

### 4.5 Step 5: Flexibility and chemistry ("How may the molecules move?")

Specified in full in section 5. In the journey it contains: the flexibility headline; mode cards; the audit ledger; open
Decision cards; and a short **Chemistry** panel:

| Control | Default | Microcopy |
|---|---|---|
| Starting 3D shape | as chosen in step 3 | "Ring shapes, cis/trans amides and stereochemistry stay as they are in the starting shape. Ligandry makes one starting shape per molecule." |
| Partial charges | Gasteiger | Advanced: other Meeko models; "Changes electrostatic terms, not speed." |
| Charge state | as drawn | the `X-LIG-PROTONATION` list again, with count |
| Atom types without maps | automatic | "Extra maps are built for F, Cl, Br, B ... found in your molecules." (`X-LIG-ATOMTYPE`) |

### 4.6 Step 6: Review ("Here is exactly what Ligandry will do")

```
 Review
 +-----------------------------------------------------------------------------------------------------+
 |  Docking 1,198 molecules [all free to bend: median 7 free bonds, longest 31] into the pocket of     |
 |  chain A+B of tr.pdb [30 x 26 x 26 A at 58.99, 58.47, 49.19] with AutoDock-GPU [Balanced] and GNINA |
 |  [re-scoring]. The protein is held rigid. Waters and FAD/NADPH are removed. Seed 8415.               |
 +-----------------------------------------------------------------------------------------------------+
  NEEDS YOU (2)                                                       HEADS-UP (3)
  [Decision] 3 molecules exceed AutoDock-GPU's 57 free bonds          ! 41 molecules have 16+ free bonds: scores may move 1 kcal/mol between seeds
     ( ) Skip them for AutoDock-GPU (still docked by GNINA)           ! GNINA will treat 2 macrocycles as rigid
     ( ) Freeze bonds to fit  [Open assistant]                        ! GNINA is the slow part: about 10 s per molecule on this protein
     ( ) Stop and change engines
  WHAT WILL HAPPEN                                                    WHAT STAYS FIXED
  1 Prepare the protein (hydrogens kept)   2 Build maps ~9 s [cached] Protein   rigid, one structure
  3 Prepare 1,198 molecules ~4 min          4 Dock: AutoDock-GPU ~28 min  Waters    removed
  5 Dock: GNINA ~3 h 15 min   6 Rank and save                          Cofactors removed: FAD, NADPH
  Total about 3 h 50 min [estimate, measured on similar]  Disk ~1.2 GB  Shapes    start shape ETKDGv3 seed 42
  Uses GPU 1 (RTX 5070, 6.9 GB free).                                  Box       30 x 26 x 26 A
  [Expert] Effective command lines v        [Save as draft] [Export as script] [Try 5 molecules first]
                                      [ Start screening 1,198 molecules (3 will be skipped for AutoDock-GPU) ]
```

All numbers in the wireframes are illustrative; the real ones come from the plan. The arithmetic behind the example: 1,198 molecules x 1.38 s (AutoDock-GPU Balanced) = 28 min and x 9.8 s (GNINA default) = 3 h 15 min, both measured per molecule on the TR protein **[note: ran]**; preparation time is an assumption.

Rules:

- **Start is disabled** while any blocker or decision is open; the reason is visible text next to it, linked to the item.
  When enabled its label names consequences.
- **Heads-ups** may be acknowledged (a visible "I understand" per item), but flags that attach to molecules are never
  dismissed for good (they persist into results and exports; invariant I13).
- **"Try 5 molecules first"** creates a normal screen from the same plan with a random subset of 5 (seed recorded), about
  20 s. It is promoted ("Recommended before 1,198 molecules") when the set is above 200 or this is the person's first own screen.
- **Export as script** is generated from the *same plan* (fixes the generator that ignored settings, `vsui-audit` F-EXP-2) and
  carries every option (invariant I15).
- **Reviewed is executed:** Start posts `plan_id`. If anything in the draft changed since the plan was computed, Review
  recomputes and highlights the diff ("Changed since you looked: box centre") before enabling Start.
- **Estimates** show a range, an evidence chip and the formula in a popover. They are replaced by measured throughput once the
  run is going.

### 4.7 Where validation lives

| Kind | Where | Examples |
|---|---|---|
| Syntax and bounds (instant) | client, from the JSON schema | integer, min/max, required, file type, SMILES not empty |
| Semantics (debounced 250 ms) | server `POST /api/plan` | `requires` rules, box limits per engine, torsion limits, atom types, engine health, disk, VRAM |
| Facts about molecules | server worker (RDKit and Meeko live in the `rdkit-meeko` env, not in the API env **[note: ran]**) | rotatable bonds, audits, depiction coordinates |
| Authority | server only | the browser never decides whether a configuration is valid |

Notices carry stable ids (`ADG-*`, `GN-*`, `VG-*`, `B2-*`, `DB-*`, `X-*` from the engine note; `T-*` target; flexibility flags
from the flexibility note). Each has a severity: `info`, `heads_up`, `decision` (blocks Start until answered), `blocker`
(cannot be answered by a choice here; fix elsewhere).


---

## 5. Flexibility: transparency and control (owner directive 2)

This section is the interface half of `docs/design/notes/flexibility.md`. The rule it implements: **a molecule is never
docked with fewer free bonds than it has, unless a person chose that, knowingly, and every result says so.**

### 5.1 The model the interface exposes

| Note principle | What the person experiences |
|---|---|
| P1 Flexible by default; rigid only by explicit act | Mode defaults to "Let every free bond move". The fixed-shape path needs an acknowledgement that is recorded. No code path in the interface lowers a count. |
| P2 Every bond has a visible status and a reason | A picture and a list of every bond: free, frozen (with a reason in words), cut, or hidden hydrogen. They add up to the molecule's bond count (invariant I1). |
| P3 Say what the engine will do, not what preparation hoped | The count shown everywhere is the number of `BRANCH` lines the engine reads. `TORSDOF` appears only as a secondary fact for macrocycles. |
| P4 Check limits before the run and again on the engine's output | Pre-run status per molecule per engine, and a post-run "engine confirmed N" with a hard mismatch state. |
| P5 The user decides, the tool proposes | Every suggestion (freeze to fit, switch engine) is a diff the person accepts with one click. Nothing is auto-applied. |
| P6 Flexibility is part of the result's identity | A badge on every score; columns in every table; fields in every export; grouping in consensus. |

**Words we use** (the glossary is the UI's own labels; no page explains them):

| Technical | Interface | One-line popover |
|---|---|---|
| torsion, `BRANCH`, rotatable bond written to the file | **free bond** | "A bond the docking engine is allowed to twist." |
| bond that could rotate but is held | **frozen bond** | "A bond that could twist in principle but is held still, with a reason." |
| rigid body (0 torsions by choice) | **fixed shape (your choice)** | "The molecule is docked as one fixed piece." |
| 0 torsions because no bond can rotate | **no bond can rotate** | "This molecule has nothing that twists, so one shape is all there is." |
| conformer | **starting shape** | "The one 3D shape Ligandry starts from. Rings, amides and stereochemistry stay as in it." |
| `TORSDOF` vs `BRANCH` | "free bonds" (and "counted by the engine") | shown only for opened macrocycles |

**What no engine samples** (stated in the interface, never implied otherwise, `X-LIG-STARTING-SHAPE`): ring puckers (chair, boat,
sugar and proline pucker), cis/trans amide arrangement (except X-Pro-like), E/Z double bonds, stereocentres, tautomers and
protonation. Multi-conformer docking is not built; the interface says "not sampled".

### 5.2 The Flexibility step

```
 Step 5   How may the molecules move?
 +-------------------------------------------------------------------------------------------------------+
 | 1,204 molecules: all free to bend (median 7 free bonds, longest 31). 0 fixed. 3 need your decision.      |
 | Protein: held rigid.  Starting shape: your 3D file, or ETKDGv3 seed 42 + MMFF94; rings and amides keep it.|
 +-------------------------------------------------------------------------------------------------------+
  MODE   (.) Let every free bond move  (recommended)   ( ) Keep some bonds fixed   ( ) Keep each shape fixed [!]
  RULES FOR THE WHOLE SET                         v   [ ] let amide bonds rotate   large rings: (.) open  ( ) keep fixed
    [ ] polar-H rotors: OH, NH, SH     -5 free bonds in a 9-mer, matches 412 bonds in 188 molecules   (off by default)
  FREE BONDS PER MOLECULE                                    ENGINES
   count |      ###                    | limit 57 (AutoDock-GPU)   AutoDock-GPU   1,198 ok    3 need you
         |   #######     ..          :|  ...  15 (caution)         GNINA          1,196 ok    2 macrocycles rigid here
         |_#############.....____________|_____                    Boltz-2        engine decides
         0   5   10  15 ... 57                                       (one cell per selected engine)
  LEDGER (1,204)   search ______   filter [All v] [Needs you] [Fixed] [Frozen by you] [Flags]              [Export audit]
  Molecule      Source   Atoms  Free  RDKit  Frozen (top reasons)        Flags                AutoDock-GPU    GNINA
  benznidazole  SMILES   19/20  5     5      16 (13 order, 1 amide, 2 terminal)  -            ok              ok
  KLVFFAEDVRGSP sequence 130    62    54     ...                         OVER_LIMIT           needs you       ok
  muscone       SDF      17/19  14    0      ... (macro opened)          TORSDOF_MISMATCH     ok              rigid ring in GNINA
  ...
```

Layout and behaviour **[design]**:

- **Headline** is the same text as in Review (server-written, `FlexHeadline`). It is the first thing read and the only text
  a person must understand to know what will happen.
- **Mode cards** (3), with consequence lines, below.
- **Rules for the whole set** collapsed by default; the header shows how many rules are on.
- **Distribution** (ECharts bar, table twin available): free bonds per molecule, with a vertical rule at each *selected*
  engine's limit (from `engine.limits`, never a constant) and at the caution value (15, from `quality_bands`). Brushing a range
  filters the ledger.
- **Ledger** is virtualised (100,000 rows, 9.2). Sort, filter, search. A status cell per selected engine: `ok`,
  `needs you`, `rigid ring in <engine>`, `engine decides`, `skipped (your choice)`, `blocked`. Clicking a cell or row opens the drawer.
- **Needs you** is a pinned section above the ledger listing open Decision cards. Start (step 6) stays disabled until it is empty.
- **Audit modes.** Small sets (up to about 2,000 molecules, or when the server estimates preparation under 2 minutes) are
  audited **fully before Review**. Large sets are audited as a stream: prepared molecules appear in the ledger as they finish
  (event `plan.audit.ligand`), and the person picks one policy for those that turn out to need a decision: **wait for me** (the
  molecule is parked in a "Needs you" lane while the others run; the run does not finish until the lane is empty) or **skip
  and list them**. Embedding is slow for long peptides (a 25-mer took 56 s, a 30-mer 130 s **[note: ran]**), so each
  row shows its own preparation time and a "long peptides take minutes: this is normal" line.

### 5.3 Modes, rules and scope

**Mode cards:**

| Card | Value | What the card says |
|---|---|---|
| **Let every free bond move** (default, recommended) | `flexible` | "Every bond that can twist may twist, except those chemistry keeps still (double, aromatic, ring and amide bonds)." |
| **Keep some bonds fixed** | `custom` | "Start flexible, then freeze the bonds you choose. Shown as 'Flexible, 3 frozen by you'." Becomes active automatically when a rule or bond is frozen. |
| **Keep each shape fixed** | `rigid` | red-bordered, with a "!" icon and the label "Not recommended for screening". Selecting it opens the acknowledgement. |

**Acknowledgement dialog** (the only way to enter `rigid`; recorded as `{ack:user, at, ligands:n, text_version}`):

> **Dock 1,204 molecules with no free bonds?**
> Each molecule will be docked as one fixed piece, in the shape it has in the starting 3D. Scores will not be comparable
> with screens where molecules can bend, and AutoDock's flexibility term will be zero. Every result from this screen will
> carry the tag **Fixed shape (your choice)**.
> This suits fragments and molecules you have already placed. For screening drug-like molecules, free bonds are almost
> always what you want.
> [ ] I understand that scores from this screen are not comparable with flexible screens.
> **[Keep bonds free (recommended)]   [Use fixed shapes]**

The default button is the safe one. A per-molecule fixed-shape override needs the same acknowledgement once per screen.

**Precedence** (lowest to highest): *screen default < rule for the set < this molecule < this bond*. The drawer shows an
"effective because" chip row for each molecule: `Screen: flexible` > `Rule: polar-H` > `You froze N11-C12`.

**Rule rows** (server returns match counts before a rule is applied; `POST /api/plan/rules/preview`):

| Setting | Values | Microcopy and consequence line | Engines honouring it |
|---|---|---|---|
| Amide bonds | frozen (default) / rotate | "Amide bonds are planar in reality. Letting them rotate adds 8 free bonds to a 9-residue peptide and the search gets harder. Use only to explore ring-closing or rotamer questions." warns `AMIDES_FLEXIBLE` | PDBQT engines |
| Large rings | open (default) / keep fixed | "Open: Ligandry cuts one bond per large ring and keeps it closed with two glue atoms (AutoDock-GPU only). Keep fixed: the ring stays in its starting shape." | open: AutoDock-GPU only; GNINA keeps them rigid (it rejects the glue atoms) **[note: ran]** |
| Allow cutting aromatic bonds | off | shown only as the remedy for `MACRO_KEPT_RIGID` (no eligible C-C single bond) | AutoDock-GPU |
| Polar-H rotors (OH, NH, SH) | free (default) / frozen | "These move only a hydrogen but each one costs search effort and 0.3 kcal/mol in AutoDock scoring." | PDBQT engines |
| Symmetric tops (CF3, CCl3, CBr3, t-butyl) | free / frozen | "Turning a symmetric group changes nothing, but it counts as a free bond." | PDBQT engines |
| Esters | free (default) / frozen | "The ester O-C(=O) bond rotates in Ligandry's preparation; some people prefer it fixed." | PDBQT engines |
| Freeze a pattern (Expert) | SMARTS | live "matches N bonds in M molecules"; "matches nothing" shows `FREEZE_NOOP` **before** applying (today a pattern that matches nothing is accepted silently **[note: ran]**) | PDBQT engines |
| Open ordinary rings (Expert) | off | "Experimental. The chemistry of opened small rings is not validated." (AutoDock-GPU only) | AutoDock-GPU |

Never offered: the Meeko options that give no closure atoms (`untyped_macrocycles`) or do nothing (`double_bond_penalty`).

**Honest engine mapping.** For each (molecule, engine) the server returns one of `honoured`, `honoured with change`
(GNINA keeps a macrocycle rigid), `not applicable` (Boltz-2 and DynamicBind decide internally; they have no flexibility
setting). A change is never applied silently: it becomes a Decision card (5.5). GNINA is handed the prepared PDBQT whenever
the effective settings differ from plain defaults, because only then do its moved bonds equal the audited ones **[note: ran]**;
the interface shows which file each engine reads.

### 5.4 The per-molecule audit (the drawer)

Opened from a ledger row, a result row, a 3D pose or a link in the Sentence. Four tabs; the header always shows the molecule's
badge, source and the numbers below.

```
 benznidazole                                  [ 5 free bonds ]  SMILES  Meeko 0.8.0 / RDKit 2026.09.1
 RDKit counts 5 - Ligandry wrote 5 - the engine confirmed 5 (after the run)
 +-----------------------------------+  BONDS (21)         [Free 5] [Frozen 15] [Cut 0]
 |  (2D drawing; thick violet = free, |  C12-C13  free     skeleton
 |   grey with a lock mark = frozen,  |  N1-C3    free     skeleton
 |   dashed = cut; hover or focus a   |  C9-N11   frozen   Amide: planar partial double bond.   [Let amides rotate...]
 |   bond to read why)               |  N11-H23  frozen   Rotating this moves no atom.   (collapsed: terminal)
 |                                    |  ...
 +-----------------------------------+
 Tabs:  Bonds | Engines | How it was made | What it costs
```

**Bonds.** The drawing (5.6) and an accessible bond list that is its twin. Each bond: state, reason in words, remedy.
`terminal` bonds are collapsed ("11 bonds that rotate nothing") so the list focuses on what matters. A bond's actions:
**Keep fixed** / **Let it move** appear only where the reason is overridable; otherwise the reason says "never" ("aromatic bonds
cannot rotate").

**Reason codes in plain words** (stable ids from the flexibility note, section 6.7):

| Code | Title | Explanation shown | Can be changed by |
|---|---|---|---|
| `order` | Double, triple or aromatic bond | "These bonds cannot twist." | never |
| `ring` | Small ring | "Rings of fewer than 7 atoms keep their shape. Chair and boat shapes are not sampled." | Expert: open ordinary rings |
| `macro_rigid` / `no_cc_bond` | Large ring kept fixed | "No single carbon-carbon bond in this ring could be cut open." | allow cutting aromatic bonds |
| `macro_rigid` / `rigid_macrocycles` | Large ring kept fixed (by you) | "You asked to keep large rings fixed." | Large rings: open |
| `macro_rigid` / `too_large` | Ring too large | "Rings bigger than 33 atoms are not opened." | Expert |
| `amide` | Amide | "The C-N bond is planar and partly double. It is held still unless you let amides rotate." | Amide bonds: rotate |
| `linear` | Next to a triple bond | "Rotating this changes nothing." | never |
| `terminal` | Rotates nothing | "Only one atom hangs off this bond." (collapsed by default) | never |
| `user` | Fixed by you | "You froze this bond." | un-freeze |
| `polar_h`, `symmetric_top`, `ester` | (written as free bonds) | shown as a tag on free bonds: "OH or NH hydrogen", "symmetric group", "ester" so people see why a free-bond count is higher than a textbook count | the matching rule |
| `released_amide` | X-Pro-like amide | "Both cis and trans are allowed for this amide, like proline in a peptide." | none (shown for transparency) |
| `ring_opened` | Opened ring bond | "This ring bond became free because another bond in the ring was cut." | Large rings: keep fixed |
| `cut` | Cut bond | "The bond Ligandry cut to open this ring. Two glue atoms keep the ring closed." | Large rings: keep fixed |

**Engines tab.** One row per selected engine: `ok`, `honoured with change`, `not applicable`, with the engine's own words
("GNINA keeps this 14-atom ring fixed and cannot read the glue atoms"). The row states which file the engine will read
(PDBQT or SDF) and the limits compared with this molecule ("5 of 57 free bonds, 20 of 256 atoms").

**How it was made.** Starting shape provenance ("your 3D file, used as is" or "ETKDGv3 seed 42, MMFF94"), options hash,
versions, preparation time, charge model, warnings returned by Meeko, and "why the counts differ": **RDKit counts 34; Ligandry
wrote 39 = 34 skeleton + 5 OH or NH hydrogens**. Every RDKit-strict rotor that is not written must carry a reason;
`UNEXPLAINED_FREEZE` fails the molecule's preparation instead of showing a warning (I3).

**What it costs.** "AutoDock-GPU adds 0.3 kcal/mol for each free bond: these 14 bonds add +4.2 kcal/mol to the reported
energy." and the convergence hint for AutoDock-GPU: `HIGH_TORSIONS` above 15 ("scores may move about 1 kcal/mol between seeds"),
the stronger `ADG-TORS-UNRELIABLE` at 25 and above ("expect 20-100 s per molecule; the search gets under 7% of the evaluations it
asks for"). Both numbers come from engine `quality_bands`, not from the interface. A "What if?" row shows the effect of each
available change before applying it ("Let amides rotate: 39 to 47 free bonds, search harder, +2.4 kcal/mol term").

### 5.5 Decision cards for the situations that must never be silent

| Flag | When | Card (question and options) |
|---|---|---|
| `RIGID_BODY` (block) | written = 0, candidate bonds > 0, mode is not fixed | "This molecule has 7 bonds that could twist, but its prepared file lets none of them move. It would be docked as one rigid piece. This usually means the file was made with a converter set to 'rigid'." Options: **Re-prepare from the structure** (recommended), **Dock it as a fixed shape (your choice)** (acknowledgement), **Remove it**. |
| `SUPPLIED_FILE_UNAUDITED` (warn) | a PDBQT made outside Ligandry | "This file was prepared elsewhere, so Ligandry can only read what is in it: 14 free bonds." If the file has a `REMARK SMILES`: "Your structure suggests 14 can twist." If not: "A rigid molecule and a naturally rigid one look the same here." Options: **Dock as is (marked 'prepared elsewhere')**, **Re-prepare from the structure**. |
| `OVER_LIMIT(engine)` (block) | free bonds, atoms or atom types above the engine's limit | "3 molecules have more free bonds than AutoDock-GPU can take (the limit is 57, checked on this computer on 13 Oct)." Options: **Skip them everywhere**, **Skip them only for AutoDock-GPU** (other engines still dock them), **Freeze bonds so they fit** (assistant), **Let them fail visibly** (rows say "62 free bonds > 57"), **Stop and change engines**. No option preselected. |
| `ENGINE_CANNOT_HONOUR(engine)` | opened macrocycle for GNINA; any fixed-shape or freeze request for Boltz-2 / DynamicBind | "GNINA cannot bend large rings. 2 molecules have one." Options: **Run GNINA with these rings fixed (marked in results)**, **Skip these for GNINA**. |
| `MACRO_KEPT_RIGID` (warn) | ring of 7-33 not opened, or > 33 | names the cause and the remedy ("no carbon-carbon single bond to cut: allow cutting aromatic bonds?") |
| `TORSDOF_MISMATCH` (info) | opened macrocycle: `TORSDOF` 0 but 14 `BRANCH` | "Ligandry counts 14 free bonds, the number the engine will read. The older figure, 0, ignores ring bonds." |
| `FREEZE_NOOP` (warn) | a requested freeze matched nothing or was already frozen | shown at the point of request and in the audit |
| `HIGH_TORSIONS`, `PENALTY` (info/warn) | counts above caution | in the drawer and as a ledger flag icon |

**The freeze-to-fit assistant** (a right-hand sheet; `assist`):

```
 Freeze bonds so KLVFFAEDVRGSPWY fits AutoDock-GPU
 62 free bonds  ->  55 / 57       [########--]  fits
 Suggestions (least impact first; backbone bonds are never suggested):
  1  OH and NH hydrogens (polar-H)           -7   [Preview] [Apply]   -> 55 fits
  2  Symmetric groups                          0
  3  Esters                                    0
  4  Side-chain bonds that move <= 3 atoms   -4   [Preview] [Apply]
 Or click bonds in the drawing / tick rows in the list.
 Scope: (.) this molecule only   ( ) every molecule matching this rule (412 bonds in 188 molecules)
 [Apply to this molecule]  [Cancel]
```

For a molecule where the first suggestion is not enough (the 16-mer: 67 to 60 is still 3 over **[note: ran]**), the sheet says
"Polar-H bonds alone are not enough. 3 more are needed." and offers the next class; it never reaches further on its own.
Manual freezing of a backbone bond shows "This changes the molecule's overall shape" before it is applied.

### 5.6 The bond drawing: a Ligandry-drawn SVG, not a picture

**Decision** **[design]**: the molecule is drawn by Ligandry from server-supplied 2D coordinates, not by RDKit.js and not as an
image. Reason: per-bond interaction, accessible names and state styling need real elements; and the audit's atom indices refer
to the prepared molecule (heavy atoms in input order, hydrogens appended **[note]**), which the server knows and the browser
cannot recompute without the chemistry toolkit (which lives in a separate environment from the API **[note: ran]**).

- Input: `{atoms:[{i, el, x, y}], bonds:[{a, b, order, aromatic, state, reason, overridable}], viewBox}`; a few kilobytes per molecule.
- Drawing: bonds as `<line>` pairs for orders; a halo path under each bond for the state; atom labels for heteroatoms; polar
  hydrogens drawn as small `H` labels so an OH rotor can be seen and chosen.
- State encoding (never colour alone): **free** = thick halo in the brand accent plus a small curved-arrow glyph at the midpoint;
  **frozen** = thin grey halo plus a small lock glyph; **cut** = dashed halo plus a scissors-like break glyph; **fixed by you** =
  frozen style plus a person dot. A legend is always present.
- Interaction: pointer hover or tap shows a popover (reason, remedy, action). The bond list beside it is the keyboard and
  screen-reader interface: focusing a row highlights the bond; the SVG is `role="img"` with a text summary
  ("benznidazole: 5 free bonds, 15 frozen") and its bonds are not separate tab stops.
- Library thumbnails reuse the same renderer from a batch coordinate endpoint, lazily for the visible rows only.
- Cost: no WASM chemistry in the browser. A coordinate endpoint backed by a long-lived RDKit worker is required (a subprocess per
  request is too slow); this is a backend item (section 11).

### 5.7 During the run and in the results

**During the run** (`/screens/:id`):

- The **prepare** stage emits one `prep.ligand` event per molecule with its audit summary (`free_bonds`, `flags`, prep time).
  The run page shows "Preparing 412 of 1,204 - 3 flagged" and the flagged list updates live.
- Per (molecule, engine) rows say "docking with 14 free bonds" and, when the engine reports it, "engine confirmed 14".
- The engine's own rejection message is shown, not "no DLG produced": "Ligand includes too many rotatable bonds (more than 57)"
  (today that text is lost because AutoDock-GPU exits 0 **[note: ran]**; this needs the adapter change in section 11).
- A **persistent run banner** appears when any molecule is fixed by choice or any engine changed a request: "12 molecules are docked
  as fixed shapes (your choice). 2 large rings are fixed in GNINA." with a link to the ledger.
- Flexibility settings are read-only while the screen exists. The button is **Duplicate with changes**, which opens a plan
  diff.

**In results** (`/screens/:id/results`):

| Surface | What carries flexibility |
|---|---|
| **Badge** on every row (`FlexBadge`) | `14 free bonds` / `Fixed shape (your choice)` / `Fixed shape (no bond can rotate)` / `3 frozen by you` / `Large ring fixed in GNINA` / `Engine decides` / `Prepared elsewhere` |
| **Hard mismatch state** | `ENGINE_DISAGREES`: "The engine used 12 free bonds; Ligandry wrote 14." The score is shown struck through with the reason and excluded from ranking. `FROZEN_MOVED`: "A bond declared frozen changed by 38 degrees across poses." Same treatment |
| **Columns** (optional, on by default in Guide mode) | free bonds (docked), engine confirmed, RDKit count, frozen by you, torsional term (kcal/mol), energy **with and without** that term (the DLG breakdown has it) |
| **Pose viewer** | toggle "Show which bonds moved": free bonds highlighted on the pose using the atom map from the prepared file's remarks; popover per bond with reason; verification chip "Frozen bonds stayed frozen (largest change 0.1 degrees)" (I11) |
| **Consensus and Compare** | group by *flexibility fingerprint* (options hash + engine's model); banner "These scores come from different flexibility settings and are not comparable. Showing 2 groups." |
| **Exports** | CSV columns `flex_mode, flex_free_bonds, flex_rdkit, flex_frozen_by_user, flex_flags, flex_options_hash, flex_engine_confirmed, torsional_term_kcal`; SDF properties; PDBQT `REMARK`; audit JSON per molecule; generated script reproduces the options |
| **Provenance** | Meeko and RDKit versions, effective options, seed, audit hash, engine command line, engine-confirmed count |

### 5.8 The receptor's flexibility (stated, never implied)

- **AutoDock-GPU, Vina-GPU, GNINA:** "The protein is held rigid" in the Sentence, in the engine card, in the run header and
  in exports. Flexible side chains are shown as a disabled control with `Why?` until the backend can do them correctly:
  maps must be built from the rigid part only (today a user-supplied flexible-residue file would be counted twice in the maps
  **[note: code]**), and GNINA's moved side chains are discarded unless `--out_flex` is passed **[note: S]**.
- **When it becomes available** the control is already specified: residue picker (3D click, list of residues within X A of the
  pocket); a cost line "3 residues add 9 free bonds to every molecule (budget: 57, so molecules with more than 48 would no longer
  fit)" and a time line "3 flexible residues: 14.2 s per molecule against 9.8 s rigid; 9 residues: 64.4 s" **[note: ran]**; the
  chosen residues listed in the Sentence; the moved side chains saved and viewable.
- **DynamicBind:** "The protein is allowed to move" (default) or "held rigid" with the `rigid_protein` switch. **Boltz-2:** "the protein is
  predicted together with the molecule; there is no rigid or flexible switch."

### 5.9 What the interface itself must never do

1. No UI code computes a free-bond count, a limit or a flag. It renders the plan.
2. No default, fallback, retry or error handler changes a count. A failed preparation is a visible failure for that molecule, never
   a rigid fallback.
3. Only the acknowledgement component can set `mode: 'rigid'`. A static check fails the build if any other module assigns it, and the
   string `-xr` is forbidden everywhere in interface and preparation code (invariant I4, tested in 10.9).
4. A flag attached to a molecule cannot be dismissed for good (I13): "I understand" hides the card for this session; the flag
   stays in the ledger, the row badge and the export.
5. Flexibility controls are never inside Advanced. Only the Expert rule rows are (SMARTS, ring opening).

**Invariant coverage in the interface** (I1-I15 from the flexibility note):

| Invariant | Enforced by | Interface test (Playwright, section 10.9) |
|---|---|---|
| I1 complete accounting | server | drawer shows free + frozen + cut = bond count for the golden molecules |
| I2 declared = written = engine-run | server, adapter | run page shows "engine confirmed N" equal to the badge |
| I3 explained reduction | server | the "why the counts differ" line is present and sums correctly |
| I4 rigid only on request | schema + lint | the acknowledgement is required; no other path changes the badge |
| I5 no silent zero | server planner | a PDBQT made with `obabel -xr` yields `RIGID_BODY` and a Decision card |
| I6 limits before and after | planner + adapter | 58-bond fixture shows the engine's own message |
| I7 supplied files audited | server | PDBQT intake banner appears |
| I8 no stale reuse | server | changing a rule re-prepares; the plan diff says so |
| I9 count from `BRANCH` | worker | muscone shows 14, not 0, with `TORSDOF_MISMATCH` |
| I10 engines never adapt quietly | planner | GNINA + macrocycle yields a Decision card |
| I11 frozen is measured | post-processing | the verification chip appears; a forced mismatch shows `FROZEN_MOVED` |
| I12 flexibility travels with the score | schema | badge in table, CSV column, SDF property |
| I13 flags cannot be dismissed | UI + store | after "I understand", the badge and export still carry the flag |
| I14 one code path | worker | n/a |
| I15 reproducible export | exporter | the exported script's `BRANCH` counts equal the screen's |


---

## 6. Run monitoring, results, comparison and exports

### 6.1 The screen page while it runs (`/screens/:id`)

One URL that morphs: **Live** while running, **Summary** when finished. After a reload, the page is rebuilt from a snapshot
(`GET /api/runs/{id}` plus events after the snapshot's sequence number); the event buffer alone is never trusted because a few hundred
AutoDock-GPU molecules evict the early events **[note: ran]**.

```
 Example: TR vs 6 molecules     [Running]  [Example]                         [Pause] [Stop]
 Docking 6 molecules, all free to bend (median 5 free bonds, longest 14), into the pocket of chains A+B ...   [expand]
 ! 1 molecule is docked as a fixed shape (your choice)  [see]
 +-- Stages ---------------------------------------------------------------------------------------------+
 | Protein ok --> Maps ok (cached) --> Molecules 6/6 ok --> [AutoDock-GPU 4/6  running] --> [GNINA waiting] --> Rank |
 +--------------------------------------------------------------------------------------------------------+
  AutoDock-GPU   batch 1 of 1 - 4 of 6 molecules - 2.1 molecules/s (last 60 s, measured) - about 1 s left
  GNINA          waiting for AutoDock-GPU                                  GPU: 3.1 / 8.1 GB   util 64%  [sparkline]
  NOTICES (1)   ! pep6: search budget capped at 4% of what this molecule needs (28 free bonds)
  RESULTS SO FAR   ( top rows, updating )                                              [Open results]
  [Log v]   [Problems 0]
```

**Pipeline graph.** Nodes: protein, maps, molecules, one lane per engine, rank. Node state is a glyph plus a word (waiting,
running, done, skipped, failed, paused, stopping), never colour alone. Edges animate (a moving dash) only on the running
edge; with reduced motion the running node shows an elapsed timer in text. A list rendering of the same stages is always in the
DOM (and is the compact view).

**Honest progress** **[design; needs backend G7]:**

| Case | Display |
|---|---|
| Per-molecule engines (GNINA, Vina-GPU, Boltz-2) | "37 of 1,198 molecules", measured rate over the last 60 s, ETA as a range after 20 samples or 30 s. Before that: "estimating", with the plan's estimate and its evidence chip. |
| Batch engines (AutoDock-GPU, DynamicBind) | per-molecule counts parsed from the engine's own log lines (`Job #N took X sec`, `Ligand file: ...` **[note: ran]**); if unavailable: "batch 1 of 3, running 4 min 12 s. This engine reports progress when a batch ends." Never a fake percentage. |
| Prepare stage | per-molecule events (`prep.ligand`) with flags, so "Preparing 412 of 1,204, 3 flagged". Long peptides show their own preparation time. |
| Build steps with no percentage | elapsed time and a line counter |
| Any rate or ETA | derived from timestamps in this run; no constant ("0.35 s per run on RTX A4000" in VS_UI) appears anywhere **[note]** |

**Control semantics, in the button's own words** (today pause does not suspend work and stop discards the in-flight batch **[note: ran, code]**):

| Button | Popover text | After the click |
|---|---|---|
| **Pause** | "Pause: finish the molecule or batch in progress, then wait. For this screen that can take up to about 3 minutes." | chip `Pausing, waiting for batch 2 (about 3 min)`, then `Paused`. The paused state is read from the run document, not inferred from events. |
| **Stop** | "Stop: ends now. The batch in progress (AutoDock-GPU, 412 molecules) is discarded and will be redone if you continue. Finished batches are kept." (when `capabilities.stop_keeps_partial` is true, the sentence says finished molecules in the batch are kept) | `Stopping` then `Stopped`; counts of what was kept |
| **Continue** | "Continue where it stopped: 812 molecules are done and will not be redone." | resumes from stored plan (the plan, not the receptor path, so moving the file cannot break it) |

**Run ledger** (`/screens/:id/problems`). Counts for every stage (input, done, skipped by choice, parked, failed), failures
grouped by reason in plain words with the engine's own message kept:

```
 Problems (7)
  4  Could not build the molecule   "invalid SMILES"          pep3, pep9, ...        [Download list]
  2  Too many free bonds for AutoDock-GPU   "62 > 57 (limit checked 13 Oct)"   KLVFF..., ...   [Open assistant]
  1  GNINA could not read the glue atoms of a ring   "'CG0' is not a valid AutoDock type"   muscone   [Run with ring fixed...]
```

Each group has the right button: **Retry** for transient causes, **Fix and retry** for ones with a fix (opens the audit
drawer), **Skip**. The summary at the end never says "completed successfully" when there were problems: "Finished: 1,193 of 1,198 molecules docked
by AutoDock-GPU, 1,196 by GNINA. 7 have problems."

**Notices lane** is separate from the raw log: engine warnings are parsed into structured notices ("search budget capped at 4% of
what this molecule needs", `ADG-BUDGET-CAP`) and become badges on that molecule's result. **Log drawer:** virtualised, persisted
on the server (logs vanish with the buffer today **[note: code]**), filter by engine and molecule, stderr tinted *and* labelled,
Copy and Save. The engine's stop reason is shown as the engine wrote it ("evaluation limit reached, not converged"); the
interface never rewrites it (VS_UI turned every stop into "Docking converged", `vsui-audit` F-RUN-1).

**When it finishes**: the title and favicon change, an optional (opt-in) desktop notification fires, and the page becomes the
Summary with a single next action: **Look at the results**.

### 6.2 Results explorer (`/screens/:id/results`)

```
 Results - Example: TR vs 6 molecules                                         [Export] [Follow up v] [Compare]
 +----------------------------------------------------------------------------------------------------+
 | WHAT WE FOUND   2 of 6 molecules scored better than your control (T[S]2: -8.4 kcal/mol) by more than |
 | its spread between seeds (+-1.0).        [ Change what counts as a hit ]                              |
 | HOW SURE?  Docked once with seed 8415. Docking is random. [ Re-run the top 20 with 3 seeds ]          |
 +----------------------------------------------------------------------------------------------------+
  Charts:  [Scores] [Agreement] [Size and flexibility]          Table: [Columns v] [Density v] [Saved views v]
  ( chart area, linked )                                         filters: [Docked] [Has pose] [Flags] [Free bonds 0..62] ...
 +----------------------------------------+-----------------------------------------------------------+
 | # Molecule      AutoDock-GPU   GNINA    | (detail panel: pose in 3D, scores, flexibility; opens when  |
 | 1 [d] drugA  free 5   -7.8  ...  ...    |  a row is selected)                                        |
 | 2 ...                                    |                                                            |
 +----------------------------------------+-----------------------------------------------------------+
```

**"What we found"** is written by the server from the data (R-10): the hit definition is explicit and editable. Default when a
control exists: "better than the control by more than the control's own seed-to-seed spread"; with one run of the control the
card says "no margin available: the control was docked once". Default without a control: "top 5% by the main ranking".
Alternatives: top N, score below a number (with "AutoDock scores are good to about +-2 kcal/mol, about 30 times in Ki").
Never a hard-coded threshold like VS_UI's -10.0 or -8.39 **[note]**.

**The table** (TanStack Table + Virtual, server-driven; 9.2):

| Aspect | Spec |
|---|---|
| Columns | rank, molecule (2D thumbnail, name, badges), then one **group per engine** (a 3 px accent bar in the group header, engine glyph, score, key extras), flexibility (free bonds, flags), problems. Engine extras: AutoDock-GPU `Ki` range, clusters, top-cluster size, run energies; GNINA CNNscore, CNNaffinity, CNN_VS, variance; Boltz-2 binder probability, affinity value, confidence; DynamicBind affinity, lDDT. |
| Score cell | tabular figures; unit and direction live in the column header ("kcal/mol, lower is better"); a small range bar shows the spread of run energies when available; Ki shown as a range ("about 0.24 nM, plausible 8 pM to 7 nM"), never two-decimal false precision (F-NUM-4); `direction` per row from the API drives sort and arrows |
| Missing values | `not available` with a reason on hover/focus; failed rows show a status chip with the engine's reason; NaN vs null distinguished (11.1) |
| Sorting / filtering | server-side, keyset-paged, 150 ms debounce; numeric range filters with a histogram brush; text search over name, SMILES, tags; filter state in the URL |
| Selection | checkbox column; "Select all 1,198 matching this filter" is a **query**, not a list; actions apply to the query |
| Keyboard | roving-tabindex grid: arrows move cell focus, `Enter` opens the detail, `Space` toggles selection, `/` focuses search, `Home/End` jump |
| Density | Comfortable 44 px / Compact 32 px rows; default by mode |
| Large data | 100,000 rows: window of about 30 rows, page size 200, prefetch 2 pages ahead, total from the server, "Jump to rank" input; row heights fixed so the scroll bar stays honest |
| Saved views | named column/filter/sort sets; stored in the browser per screen and exportable to the run record |

**Charts** (ECharts; fixed engine colours; every chart has a table view and a short text summary; section 8.2 for colour rules):

| Chart | Answers | Notes for 100k rows |
|---|---|---|
| **Score distribution** per engine, with the control as a labelled line and the hit cut-off | "Where do my molecules sit?" | server-computed bins; brush selects a range and filters the table |
| **Scores vs size** and **scores vs free bonds** | "Do big or floppy molecules win just by being big or floppy?" (AutoDock adds 0.3 kcal/mol per free bond) | above 20,000 points the server returns a 2D histogram (heat), exact points only for the selection and the top N |
| **Agreement** scatter: engine X vs engine Y (rank-rank by default) | "Do engines agree?" | identity line; selection links to the table |
| **Rank correlation matrix** (Spearman) | "How much do engines agree overall?" | value labels in cells; table twin |
| **Overlap of the top N** (UpSet-style) | "Which molecules do all engines like?" | N is a slider; text twin "in all 3: 12; AutoDock-GPU only: 40; ..." |
| **Per-molecule engine profile** | "Is this molecule strong everywhere or in one engine?" | default is a rank dot-strip (dumbbell); a radar of normalised scores is available because the plan lists it, with a note that radars are hard to read |
| **Seed stability** (only with replicates) | "Do my hits survive a different seed?" | rank range per top-N molecule |

All charts obey: one axis (never dual-axis), colour follows the entity (an engine is always its own colour, even when others
are hidden), a legend is always present for two or more series, direct labels on at most four series, hover crosshair and tooltip,
recessive gridlines, a validated palette (8.2). In `forced-colors` and print, texture and glyph markers replace hue.

### 6.3 The molecule view (`/screens/:id/results/:ligand`)

Header: 2D drawing, name, copy-SMILES, rank ("14 of 1,198, top 1.2%"), badges (control, flexibility, flags). Tabs:

| Tab | Content |
|---|---|
| **Pose** | 3D viewer (6.4), pose list (clusters, runs, per-pose score, RMSD to best / to control / to reference), engine switcher, overlay of two poses |
| **Scores** | per engine: value, unit, direction, spread, the extras above, **Explain this number** popovers, convergence and budget badges, the engine's stop reason as written. GNINA: "These numbers are for pose 3 of 9, the pose with the best Vina score. GNINA's own favourite is pose 1." with a switch (`GN-RANK`) |
| **Energy** | the energy breakdown parsed from the engine file (intermolecular: van der Waals + hydrogen bond + desolvation, electrostatic; internal; torsional; unbound) when it exists, else `not available` with the reason. **The interface never synthesises a breakdown** (VS_UI did, `vsui-audit` F-NUM-2). The torsional line reads "+4.18 = 14 free bonds x 0.2983 kcal/mol". Toggle: with / without the torsional term |
| **Contacts** | table linked to 3D: until a verified interaction analysis exists (backend), residues within a distance, labelled "distance only: not a hydrogen-bond claim" and identified by chain and number (no chain-A bias, F-RCP-4). When typed contacts exist: H-bond (donor, acceptor, distance, angle), salt bridge, hydrophobic, pi. |
| **Flexibility** | the audit drawer content (5.4) in place |
| **Provenance** | engine and tool versions, exact command lines, seeds, receptor and library hashes, box, flexibility options hash, host and GPU, preparation time |
| **Log** | the molecule's excerpt of the persisted log |

An unknown molecule name returns a "not found" page (404) and never another molecule's pose (`vsui-audit` F-FBK-3).

### 6.4 The 3D viewer (Mol*)

**Format decision (verified, [ran]):** Mol* 5.13.1 has a PDBQT reader, but it takes the element from the **atom name** (columns
13-16) and the partial charge from columns 71-76, and PDBQT carries no bond orders, so bonds can only be inferred **[infer]**; the AutoDock
atom types are not used **[ran: read in `mol-model-formats/structure/pdb/atom-site.js`]**. Ligandry therefore serves:

- **ligand poses as SDF** (bond orders from the template molecule, hydrogens included), receptor as **PDB** (the prepared protein
  in the docking frame), both through `GET /api/runs/{id}/poses/...`; PDBQT only behind "Show raw file";
- **Boltz-2** complexes in their own frame, superposed on the receptor on the server and tagged "prediction frame";
- **DynamicBind**: no pose file is collected today **[note: code]**, so the pose tab says "This engine's poses are not saved yet" and
  never shows another molecule.

| Feature | Spec |
|---|---|
| Layers | receptor cartoon (default) or surface (computed on demand with a progress ring: slow for 15,000 atoms), pocket residues as sticks within a cut-off (default 4.5 A, adjustable), box wireframe, ligand ball-and-stick with carbon tinted by the engine's accent so overlays of two engines are distinguishable |
| Overlays | "Show which bonds moved" (free bonds highlighted using the atom map), verification chip (I11), contact lines, labels |
| Residue identity | always chain + number + name; clicking a residue lists it in the Contacts table |
| Tools | distance, angle, snapshot PNG (transparent / white / theme background; publication preset), copy link to the molecule view, fullscreen |
| Motion | camera tweens off under reduced motion; shared-element transition from a table thumbnail to the viewer header uses a cross-fade then |
| Performance | one WebGL context per tab; the receptor stays loaded and only the ligand swaps; dispose on route leave; Mol* is a lazy chunk (about 3.5 MB minified, 985 KB gzip for the default UI **[ran]**; a headless build with custom controls should be smaller, not measured) |
| No WebGL 2 | a visible state: "3D view needs WebGL 2. This browser or graphics setup does not offer it." with the pose table, a download button and a text summary |
| Accessibility | the 3D canvas is decorative-plus-interactive; everything in it has a text twin (pose list, contacts table, "ligand sits in a pocket formed by residues ..." summary) |

### 6.5 Consensus (`/screens/:id/consensus`)

- **Recipes** (from `GET /api/consensus/presets`; ids URL-safe): "AutoDock-GPU + GNINA", "Vina + CNN affinity", "Boltz-2 affinity + docking", and the
  DBSA recipe `0.5 x (1 - normalised affinity) + 0.5 x normalised lDDT` as a **named recipe with its formula visible**. The
  legacy DBSA preset is shown only under "Compatibility" with the sentence "reproduces the old pipeline, which ranks the weakest
  predicted binders first" (`DB-SCORE-DIR`).
- **Custom weights:** one row per score term with its plain name and direction ("GNINA neural-network affinity, higher is better"),
  a weight slider (0-100%, normalised to 100%), method (`min-max` or `rank`). The preview re-ranks in the browser from
  server-supplied normalised columns for instant feedback; **Save ranking** posts the weights and the server recomputes, so exports
  match exactly. This is the one place the browser computes a derived number, and it is labelled "preview" until saved.
- **Honesty lines**: "Ranks are relative to this screen. They cannot be compared across screens." Incomplete molecules (missing a term)
  are listed last with the reason, `complete: false`, never given a number. Scores from different flexibility fingerprints are
  grouped (5.7).
- **Rank stability** with replicates: range of rank per molecule across seeds.
- Why the Sentence says what it says: the explanation popover for "combined score" names every term and weight.

### 6.6 Compare (`/compare?a=&b=`)

| Mode | What it shows |
|---|---|
| **Two screens** | first the **Sentence diff**: the phrases that differ are highlighted (box centre moved 4.2 A, +GNINA, seed 8415 to 9120, amides now rotate). Then comparability gate: if the target, box size or flexibility fingerprint differ, a banner says "Different search regions or flexibility settings: scores are not comparable. Showing ranks only." Then the per-molecule table (score A, score B, difference, rank A, rank B, rank change), a rank slope chart, A-vs-B scatter with identity line, summary (Spearman, top-20 overlap, molecules in only one) and the control's two values. |
| **Two engines in one screen** | the agreement scatter, matrix and overlap chart of 6.2, pre-filled |
| **Poses** | overlay of two poses (engines or seeds) in 3D with an RMSD matrix and the engine accent tints |
| **Replicates** | "Compare seeds" turns the three seeds of one plan into a stability view |

### 6.7 Follow-up actions: results lead somewhere

From a selection or the hit set, **Follow up** creates a *draft* prefilled from the finished plan, so the guided path continues:

- **Re-dock these with Thorough effort** (same target, pocket, molecules = selection).
- **Repeat these with 3 seeds** (for stability).
- **Re-score these with GNINA refinement** (slow modes, only for the selection, with the price tag).
- **Check these in Boltz-2** (co-folding), with the chain and alignment decisions.
- **Save as a molecule set**.

### 6.8 Exports (`/screens/:id/export`, or the Export button anywhere)

Everything is a browser download; the interface never shows a server path (VS_UI showed absolute server paths, `vsui-audit` F-EXP-3).

```
 Take your results with you
 1  What     (.) Everything (1,198)   ( ) Matching the current filter (214)   ( ) Selected (12)   ( ) Hits (12)   ( ) Top [ 50 ]
 2  Include  [x] Table (CSV)  [ ] Table (Parquet)   [x] Best pose per molecule (SDF)  [ ] All poses (up to [ 9 ])  [ ] PDBQT poses
             [x] Receptor + ligand complexes (PDB)  [ ] PyMOL / ChimeraX script   [x] Figures (PNG, SVG)
             [x] Report (HTML, print to PDF)   [x] Run record (JSON)   [ ] bash / SLURM script   [x] Flexibility audit (JSON)
 3  Preview  ligandry_TR_vs_6/  table.csv (212 KB) - manifest.json - poses/ (12 SDF) - complexes/ (12) - report.html - ...
             Every file starts with the plan's sentence and records versions, command lines, seeds, hashes, flexibility, host and GPU.
                                                                                          [ Download .zip (4.2 MB) ]
```

| Item | Rule |
|---|---|
| CSV | one row per molecule; wide columns per engine; adds `status` and `error` (errors are absent from today's CSV **[note: ran]**); booleans lower-case; NaN written as `NaN`, missing as empty; flexibility columns (5.7). Provenance goes to `manifest.json` by default; a "header comment lines" option exists for people who want them in the file |
| Poses | SDF with properties (scores, flexibility, seed); caps are shown before export ("PyMOL script loads 12 of 30 complexes: raise the cap") and never silent (VS_UI silently limited to 30/10 **[note]**) |
| Report | an HTML page with print CSS (`/screens/:id/report`); "Save as PDF" uses the browser's print dialog, so no PDF engine is installed. Contains the Sentence, funnel, charts, top hits with poses, flexibility summary, provenance |
| Scripts | generated from the stored plan for **every** engine, not from default form values; carries every option (I15); notes "needs the tools Ligandry installed" |
| Size | streamed zip; large sets show estimated size first; Parquet only when its component is installed (`Why?` otherwise) |


---

## 7. Engines and tools, settings, doctor

### 7.1 Engines and tools (`/engines`)

The Component Manager the plan promises, written in the person's words ("Engines and tools"). Cards grouped Core, Docking and
prediction engines, Preparation tools, Compute locations (SSH, SLURM, containers: listed, `Coming later`), Extras (Example data,
report, pocket finder).

```
 +-- [glyph] GNINA ---------------------------------------------- Installed - 1.3.3 - 2.0 GB + 3.5 GB GPU libraries --+
 |  Docks and re-scores with a neural network.                         Self-test passed 2 min ago (4.1 s on your GPU)   |
 |  Needed by: nothing else.   Needs: GPU libraries (cuda-dnn).        Limits: not reached; GPU memory use under 1 GB    |
 |  [ Run self-test ]  [ Update ]  [ Repair ]  [ Remove ]                                                               |
 +----------------------------------------------------------------------------------------------------------------------+
```

| State | Chip | Primary action | Secondary |
|---|---|---|---|
| Installed and verified | `Ready` + time since last self-test | Run self-test | Update, Remove |
| Installed, check stale (> 7 days or environment changed) | `Check again` | Run self-test | |
| Installed but broken | `Needs repair` + decoded cause (`E_LIB_MISSING`, `E_DRIVER_TOO_OLD`, ...) | Repair (or the system-step card) | Remove, Copy report |
| Not installed | `Not installed` + size and time at this speed | Install | See the plan |
| Not available here | `Not available here` + reason in words | Why? | "Use another computer" (later) |
| Update available | `Update` + what changes | Update | Skip |
| Installing | progress + pill | Watch | Pause / Stop |

**Detail page** (`/engines/:id`): what it is in one paragraph and its plain-language "how it treats protein and molecule" sentences
(the same ones as the engine card), size on disk, version and pinned source with checksum, last install log, **probed limits with date
and a "Check limits again" button** (57 free bonds and 256 atoms for the AutoDock-GPU build here), self-test history, devices it can
use, licence and citation text (shown in exports so people cite the tools), and "Who needs it".

**Remove** shows what is removed, what stays ("Your screens, molecule sets and maps are kept") and dependants ("GNINA needs the
GPU libraries; remove them too?"). Because user data is separated from the install (3.2), repair and removal cannot touch it.

**Storage** card: a stacked bar of Software, Caches (downloads, uv, conda), Maps cache, Molecule sets, Screens, Logs, each with
a size and a safe action: *Clear download caches (frees 4.1 GB)*, *Remove maps not used for 30 days (frees N GB)*, *Delete screens
(choose which)*. Every action shows a preview of exactly what goes. Nothing is deleted automatically.

**Updates and setups.** `Check for updates` is manual (no background phoning home); pinned versions with changelog lines; **Save my
setup** writes `components.lock`; **Restore a setup** takes one; **Prepare for another computer** builds an offline bundle from the
selection (shown only when `capabilities.offline_bundle`).

### 7.2 Doctor (`/doctor`)

One page, one button: **Check everything**. Runs preflight, the engine self-tests (real, 1-4 s each), the state-file check and an
optional end-to-end **test screen** (the Example in miniature), and returns a report grouped like the Setup Check.

```
 Doctor                                                            Last full check: today 12:04   [ Check everything ]
  ok  This computer       Ubuntu 24.04, WSL2, 20 GB memory, 444 GB free
  ok  Graphics card       RTX 5070, driver 592.02 (CUDA 13.1), 6.9 GB free
  ok  AutoDock-GPU        docked a test molecule in 0.8 s; limits 57 free bonds / 256 atoms (checked just now)
  !!  GNINA               cannot start: missing library libcudnn.so.9  -> installed by "GPU libraries (cuda-dnn)"   [ Repair ]
  ok  Preparation tools   prepared 2 test molecules
  ok  Install record      consistent
  [ Run a test screen ]   [ Copy support report ]   [ Show raw results ]
```

The support report is plain text with home paths replaced by `~`, no tokens, versions, detected hardware, preflight results and the
last 40 lines of each failing step. "Why can't I use X?" from the palette opens the Doctor row for X.

### 7.3 Notices centre

The bell collects things that need attention and that outlive a page: interrupted install, stale self-test, driver changed, a
screen that stopped with problems, an unresolved Decision on a draft. Each notice has a code, plain text, a fix button, and resolves
itself when the underlying check passes. Blocking notices cannot be dismissed; others can be snoozed for 7 days. This is the only
persistent surface for errors and warnings: toasts are for transient success ("Copied") only.

### 7.4 Settings (`/settings/:section`)

| Section | Controls (default) |
|---|---|
| **Appearance** | Theme: Auto / Dark / Light (Auto; dark when the browser gives no preference). Density: Comfortable / Compact. Guidance: Guide (default) / Compact. Motion: Auto (follows the system) / Reduce. |
| **Computer** | GPUs to use (all detected, checkboxes with names and free memory); CPU thread limit (cores minus one); "Detect again". Shows the detected value and its source ("from nvidia-smi", "from /proc/meminfo"), never an assumed machine. |
| **Storage** | Install folder (read-only path with Copy); data folder (change applies to new screens; existing ones are moved only on request); cache location; the storage bar of 7.1. |
| **Network** | Proxy URL and no-proxy list; certificate file; mirrors (GitHub downloads, Python packages, conda channel); optional GitHub token; **Test connection** lists each host with its time; **Work offline** switch (disables internet features proactively, with a reason on each). |
| **Privacy** | A list of the only features that send anything off this computer, each with a switch and the exact thing sent: PDB fetch (the 4-character id), ColabFold alignments for Boltz-2 (your protein's sequence), update checks (the installed version numbers), model downloads (nothing identifying). No analytics, no crash reporting. "Ligandry sends nothing unless you use one of these." |
| **Advanced** | Expert mode (command lines, SMARTS rules, raw files). Allow other computers to connect (off; enabling shows the token and warns). Port. "Run Ligandry in the background at login" (a user-level service; WSL needs systemd **[infer]**). Log detail. Reset hints and tours. |

---

## 8. Design system

### 8.1 Character

A "lab instrument": quiet graphite surfaces, precise 1 px hairlines, tabular numerals, generous space around data, and almost no
colour, so that the colour that does appear always *means* something. Colour is reserved for four jobs: **engine identity**
(marks only), **status** (icon plus word), **selection and focus**, and the **brand accent** on the single primary action of a
screen. Gradients and glass are allowed on overlays (command palette, drawers, popovers, the Home hero) and never behind data;
`backdrop-filter` is dropped under `prefers-reduced-transparency` and in `forced-colors`.

### 8.2 Colour

**Neutral and brand tokens.** Contrast ratios were computed for this document **[ran: WCAG relative luminance script]**. Required: text 4.5:1,
large text and non-text controls 3:1.

| Token | Dark (default) | Light | Notes |
|---|---|---|---|
| `--bg-0` app canvas | `#0c0e12` | `#f4f6f8` | |
| `--bg-1` surface (cards, tables) | `#13161b` | `#ffffff` | the chart surface the palette was validated against |
| `--bg-2` raised, inputs | `#1a1e25` | `#eef1f4` | |
| `--bg-3` hover, popover | `#232831` | `#e3e8ed` | |
| `--fg-1` primary text | `#eef1f5` (13.1-17.1) | `#0f1318` (15.1-18.6) | ratios over bg-0..bg-3 |
| `--fg-2` secondary text | `#b6bfcc` (8.0-10.4) | `#424b59` (7.2-8.8) | |
| `--fg-3` muted text | `#8f9aab` (5.2-6.8) | `#586273` (5.0-6.2) | passes AA on every surface |
| `--line-1` hairline | `#262b34` | `#dfe3e8` | decorative only |
| `--ctl` control border | `#6c7787` (3.3-4.3) | `#78818f` (3.2-3.9) | 3:1 on every surface, WCAG 1.4.11 |
| `--brand` fill | `#9085e9` | `#4a3aa7` | text on it: dark ink `#0c0e12` 6.2:1 / white 8.6:1 |
| `--link` | `#a9a0f2` (6.3-8.3) | `#4a3aa7` (6.9-8.6) | links are also underlined |
| `--focus` ring | `--fg-1`, 2 px, offset 2 px, with a 2 px `--bg-1` gap | same | 16.0:1 / 18.6:1 |
| `--sel` selected row | `#2a2f5f` | `#dcd8f7` | 1.4:1 against the surface, so selection is **also** a 3 px left bar, a filled checkbox and a `aria-selected`; never background only |

**Engine accents** (one per engine; the validated categorical palette in a fixed canonical order). Colour is a **mark** (3 px
group bar, dot, chart series, glyph fill), never text, and is always paired with a **glyph** and the engine's name.

| Slot | Engine | Dark | Light | Glyph (distinct silhouette) |
|---|---|---|---|---|
| 1 | AutoDock-GPU | `#3987e5` blue | `#2a78d6` | cube of grid points |
| 2 | GNINA | `#d95926` orange | `#eb6834` | three connected nodes |
| 3 | Vina-GPU | `#199e70` aqua | `#1baf7a` | arrow entering a box |
| 4 | DynamicBind | `#c98500` yellow | `#eda100` | wave with a hinge |
| 5 | Boltz-2 | `#d55181` magenta | `#e87ba4` | folded ribbon |

Validation **[ran: dataviz `validate_palette.js`, surfaces `#13161b` and `#ffffff`]**:

| Check | Dark | Light |
|---|---|---|
| Lightness band, chroma floor | pass | pass |
| Adjacent colour-vision separation (protan/deutan, target 8) | pass, worst 8.4 | pass, worst 9.1 |
| Adjacent normal-vision floor (15) | pass, worst 19.3 | pass, worst 19.6 |
| Contrast against surface (3:1) | pass, all five | **warn**: aqua 2.82, yellow 2.17, magenta 2.69 |
| First three slots, all pairs | pass (worst CVD 9.4, normal 20.9) | pass (9.2, 24.0) |
| **All five, all pairs** | **fail** (CVD 1.6, normal 10.6) | **fail** (normal 12.9; CVD 6.1 warn) |

What follows from these results **[design]**:

1. The **order is fixed** (AutoDock-GPU, GNINA, Vina-GPU, DynamicBind, Boltz-2) in every legend, stack and column group.
   The first attempt (Boltz-2 aqua next to Vina-GPU magenta) failed the colour-vision check at 1.6 **[ran]**, so assignment order matters.
2. **Colour never carries engine identity alone.** Glyph and name are always present. Five engines in one scatter fail the
   all-pairs floor, so scatter and overlap charts always use glyph markers per engine.
3. **Light theme relief rule:** aqua, yellow and magenta are below 3:1 on white, so light-theme engine marks always have a
   visible label or the table view.
4. Engine colours never appear as text colour, never as status.

**Status** (the fixed palette from the validated reference: good `#0ca30c`, warning `#fab219`, serious `#ec835a`, critical `#d03b3b`;
icon contrast on the dark surfaces 3.5-9.9:1 **[ran]**) maps to Ligandry severities. **Status is a filled shape with a word; message text stays
in ink.** In the light theme the shapes get a 1.5 px `--fg-1` outline, because amber and orange are below 3:1 on white (1.8 and
2.6 **[ran]**) and the outline carries the 3:1.

| Severity | Shape and word | Colour |
|---|---|---|
| ok | check circle, "Ready" / "Done" | good |
| info | "i" circle, no word needed | none (ink) |
| heads-up | triangle, "Heads-up" | warning |
| decision | branching-arrow badge, "Needs you" | brand (it is a request, not a defect) |
| blocker | octagon, "Blocked" | critical |
| failure | x circle, "Failed" | critical |
| invalid result | struck-through value + x circle, "Not valid" | critical |

**Flexibility tokens** use no hue at all: `--bond-free: var(--fg-1)` (thick halo plus a bent-arrow glyph), `--bond-frozen:
var(--fg-3)` (thin plus a lock glyph), `--bond-cut` (dashed plus a break glyph), `--bond-user` (frozen style plus a person dot).
What moves is bright, what is held is dim, and the glyphs make it independent of colour vision.

**Data-viz chrome:** gridline hairlines (dark `#262b34`, light `#dfe3e8`), baseline `--line-1` at 1.5 px, marks
2 px lines, markers at least 8 px, 2 px surface gap between adjacent fills, direct labels on at most four series.

**Implementation:** tokens live in `tokens.css` as CSS variables; dark is the default for `prefers-color-scheme: dark` and when the
browser reports no preference; light under `@media (prefers-color-scheme: light)` and under `[data-theme="light"]`;
`[data-theme="dark"]` wins over an OS-light setting. Tailwind v4 `@theme` maps utilities to variables. A lint rule forbids raw
colours in components.

### 8.3 Typography (offline)

**Verified problem [ran]:** the common `@fontsource-variable/inter` and `@fontsource-variable/jetbrains-mono` subsets (5.3.0)
**do not contain** `≥ ≤ → ↔ ≈ ₅ ₀ ⁻ ✓ ✗ ⌘ ⇧` in any of their subset files (checked across all of them). Those characters are exactly the ones a
docking interface prints ("≥ 15 free bonds", "IC₅₀", "Å⁻¹"). In a browser on a minimal Ubuntu they would fall back to whatever system font is present
or to empty boxes. The full `inter-ui` 4.1.1 variable font contains all of them **[ran: only `∼` U+223C is missing; use `≈`]**.

**Decision [design]:** build one self-hosted subset in the repo's own build (`scripts/build-fonts.py`, `pyftsubset`):

| File | Source (OFL) | Size | Axes and features |
|---|---|---|---|
| `inter-ligandry.woff2` | `inter-ui` 4.1.1 `InterVariable.woff2` | **93 KB** (built here **[ran]**, 337 glyphs) | weight and optical size axes; `tnum`, `pnum`, `zero`, `case`, `cv11`, `ss01`, `sups`, `subs`, `frac`, `kern`, `calt` kept |
| `mono-ligandry.woff2` | JetBrains Mono 1.0.6 Regular + Bold | Regular is 67 KB unsubset **[ran]**; Bold not measured; subsetting shrinks both | code, logs, commands, SMILES; lacks `⁻` and `↵`, which the UI does not print in mono |

Unicode set: Basic Latin and Latin-1, `Δ Ω α β γ κ µ σ`, general punctuation, super/subscripts, arrows, math operators, `⌘ ⇧ ⌥ ↵`,
geometric shapes, `✓ ✗`. A build test scans every string in `src/**` and `messages/*.json` and fails if any character is outside
the subset's cmap. No web-font host is ever contacted (CSP, 9.3).

| Token | Size / line | Use |
|---|---|---|
| `--text-xs` | 12 / 16 | captions, evidence chips, axis labels (never smaller) |
| `--text-sm` | 13 / 20 | dense tables, margin notes |
| `--text-base` | `clamp(14px, 0.9rem + 0.1vw, 15px)` / 24 | body (Guide mode default 15) |
| `--text-lg` | 18 / 28 | step questions, card titles |
| `--text-xl` | `clamp(20px, 1.2rem + 0.4vw, 24px)` / 32 | page titles |
| `--text-2xl` | `clamp(24px, 1.5rem + 0.8vw, 32px)` / 40 | Home hero, the Sentence in Review |

Numbers in tables, charts and the Sentence use `font-variant-numeric: tabular-nums slashed-zero`; headline figures
(one big number) use proportional figures. Units are non-breaking and in a lighter weight (`1.38 s`, `-8.4 kcal/mol`). The minus sign is
U+2212, never a hyphen, in numbers.

### 8.4 Spacing, layout, shape

- 4 px base; scale `2 4 8 12 16 24 32 48 64`. Radii 6 (controls), 10 (cards), 16 (sheets). Hairline 1 px, emphasis 2 px.
- Elevation in dark mode is **lighter surface plus hairline**, not shadow; light mode uses one soft shadow for overlays only.
- Layout: 12 columns; wizard content column 880 px with a 320 px margin rail; data pages full width; side gutters 16 px on phones,
  24 px tablets, 32 px desktop. Breakpoints 640, 1024, 1280, 1680. Tablet is the minimum for the 3D box editor and the ledger;
  below it these views show their table twin and a "best on a larger screen" note, they do not break.
- Minimum target size 32 px (WCAG 2.2 asks 24 px), 40 px on touch.

### 8.5 Motion

Purpose first: motion explains cause and effect (where a panel came from, which row became this 3D view), never decorates.

| Token | Value | Use |
|---|---|---|
| `--dur-1` | 90 ms | hover, press |
| `--dur-2` | 150 ms | popovers, chips, toggles |
| `--dur-3` | 240 ms | drawers, step changes, card expand |
| `--dur-4` | 400 ms | shared-element transition, graph state change |
| `--ease-out` | `cubic-bezier(.2,.8,.2,1)` | entering |
| `--ease-in-out` | `cubic-bezier(.4,0,.2,1)` | moving |
| spring | stiffness 380, damping 34 | shared-element only |

| Motion | Reduced-motion twin (`prefers-reduced-motion: reduce`, or the Settings override) |
|---|---|
| Step slide between wizard steps | instant swap with a 90 ms cross-fade |
| Row-to-3D shared-element transition | cross-fade, no travel |
| Pipeline edge dash flow | a static "running" marker plus elapsed-time text |
| Indeterminate progress sweep | static bar plus "working, 3 min 20 s so far" |
| Number tick-up on results summary | final value immediately |
| Camera tween in 3D | cut |
| Skeleton shimmer | static skeleton |

Rules: only `transform` and `opacity` animate; no layout animation inside virtualised lists; nothing loops forever except an
indeterminate progress indicator and its reduced twin; nothing moves faster than 3 flashes per second; animations pause when the tab
is hidden.

### 8.6 Iconography

One family: Lucide (ISC licence, tree-shaken, 1.5 px stroke, 16/20/24 px) plus a custom domain set drawn on the same grid:
five **engine glyphs**, `free bond` (bent arrow), `frozen bond` (lock), `cut bond`, `fixed shape`, `pocket/box`, `ligand`, `control`,
`seed`, `evidence` (measured / estimate / unverified). No emoji and no icon fonts (VS_UI icons rendered as missing-glyph boxes here
**[note: ran]**). In Guide mode every icon that is not universal has a visible text label.

### 8.7 Component inventory and states

Every component ships all of: default, hover, `:focus-visible`, active/pressed, disabled **with a visible reason** (`aria-describedby`),
loading, error, and a reduced-motion twin where it moves. Primitives come from Radix; Ligandry owns the styling and the domain parts.

| Group | Components | Notable states and rules |
|---|---|---|
| Actions | Button (primary, secondary, ghost, danger), IconButton (always with an accessible name and a tooltip that repeats it), SplitButton, Link | primary appears at most once per screen; danger buttons name the consequence; disabled primary shows its reason as adjacent text |
| Inputs | TextField, NumberField (unit suffix, steppers, scroll-lock, min/max messages), Slider (with a **recommended band** and an engine-default tick), Select, Combobox, SegmentedControl, Checkbox, Switch, ChoiceCard (radio card), FileDrop (with a button twin), ResidueInput, SmilesInput, SeedInput | validation message below the control, linked by id; units never in placeholders |
| Guidance | MarginNote (three blocks), Sentence (tokenised links), DecisionCard, NoticeRow (id, severity, fix buttons), EvidenceChip, PriceTag, WhyNot (disabled-control reason popover), ExplainNumber popover, FlexHeadline | Sentence tokens are real links with focus styles; DecisionCard has radio options, consequences and a never-preselected risky option |
| Feedback | Banner, Toast (transient success only), Progress (determinate, indeterminate+elapsed, stacked), Skeleton, EmptyState (always has an action), StatusPill, Pill (install) | live-region announcements throttled |
| Overlays | Dialog (confirmations only), Sheet/Drawer, Popover, HoverCard, Tooltip (never the only carrier of information), CommandPalette | Radix focus management; Esc closes; backdrop blur has a solid fallback |
| Navigation | Rail, TopBar, Stepper, Tabs, Breadcrumb, KeyboardHint | stepper steps are links |
| Data | DataGrid (virtualised, grid role), ColumnMenu, FilterChip, RangeFilter with histogram, ScoreCell, RangeBar, FlexBadge, EngineBadge, PoseList | roving tabindex; `aria-rowcount` and `aria-rowindex` for virtual rows |
| Chemistry | MoleculeDrawing (SVG, 5.6), BondList, FreezeAssistant, BoxEditor controls, PocketList, ViewerShell (Mol*), PoseOverlayControls | drawing is `role="img"` plus its list twin |
| Charts | ChartFrame (title, legend, table view toggle, summary text), Histogram, Scatter (glyph markers), Heatmap, UpSet, Dumbbell, SlopeChart | palette-validated; texture on forced-colors |
| System | CodeBlock (copy button, `$` prompt not selectable), LogViewer (virtualised), CopyField, DeviceCard, ComponentCard, PreflightRow, SystemStepCard, StorageBar | |
| Dev | `__gallery` route renders every component × state × theme, used by visual tests | not in the production bundle |


---

## 9. Accessibility, performance, offline operation, error philosophy

### 9.1 Accessibility (WCAG 2.2 AA)

Targets: WCAG 2.2 level AA on every route, in dark, light, `forced-colors` and 200% / 400% zoom; Lighthouse accessibility at least 95
(the plan's target) on Home, Setup, a Results page with the 100k fixture, and a Molecule page.

| Area | Design response |
|---|---|
| **Contrast** (1.4.3, 1.4.11) | tokens computed in 8.2 (text at least 5.0:1, control borders at least 3.2:1, focus 16:1); engine marks 3:1 only in dark, with the light-theme relief rule; status shapes carry their own outline |
| **Colour independence** (1.4.1) | every colour-coded thing has a glyph and a word: engines, severities, bond states, selected rows, chart series |
| **Text alternatives** (1.1.1) | molecule drawing: `role="img"` summary plus a bond list; charts: a text summary and a table view; 3D: pose list, contacts table, one-sentence description of where the ligand sits |
| **Reflow and zoom** (1.4.10, 1.4.4, 1.4.12) | rem-based type; wizard and Home reflow to 320 px; data grids scroll inside their own region (the data-table exception); the box editor and ledger fall back to their table and numeric twins on small screens |
| **Keyboard** (2.1.1, 2.1.2) | every action reachable; logical order; Radix focus management; no traps except dialogs; shortcuts are discoverable in the palette and can be turned off (2.1.4) |
| **Focus visible and not hidden** (2.4.7, 2.4.11) | 2 px ring with a gap; sticky bars (the Sentence bar, the action bar) set `scroll-padding-bottom` so a focused control is never underneath |
| **Pointer alternatives** (2.5.1, 2.5.7) | dragging the box has numeric fields and arrow-key nudging; the file drop zone has a button; no path-based gestures |
| **Target size** (2.5.8) | 32 px minimum (40 on touch) |
| **Consistent help** (3.2.6) | the `Why?` affordance and margin notes sit in the same place on every step |
| **Redundant entry** (3.3.7) | drafts autosave; targets, molecule sets and settings are reused, never asked twice |
| **Error identification and prevention** (3.3.1, 3.3.3, 3.3.4) | errors name the field and the fix; the Review step is the confirmation for the only costly, hard-to-undo action (starting a long run); destructive actions preview what goes |
| **Status messages** (4.1.3) | progress and results announced in a polite live region at most every 10 s or at milestones; toasts `role="status"`; blocking errors `role="alert"` once |
| **Names, roles, values** (4.1.2) | native elements first; Radix for the rest; `grid` role with `aria-rowcount` / `aria-rowindex` for virtual rows; stepper `aria-current="step"`; DecisionCard is a `fieldset` with `legend` |
| **Language** (3.1.1) | `lang="en"`; units and symbols in markup that screen readers can speak ("angstrom" via `aria-label` where the glyph `Å` is ambiguous) |
| **Motion and flashing** (2.2.2, 2.3.1) | reduced-motion twins (8.5); nothing flashes; running indicators can be paused by the system setting |
| **Time** (2.2.1) | no time limits; the setup token has none visible: a stale token shows a "get a fresh link" message instead of an error |

**Hard cases, specified:**

- **The 3D box editor** is the only drag-only feature: it ships with a numeric panel, residue and ligand pick modes, arrow-key
  nudging on the focused handle (1 / 0.25 / 5 A with `Shift` / `Alt`), and an announcement of the new size ("Box now 31.0 by 26.3
  by 26.3 angstrom, 84 points on the long axis").
- **Virtualised tables** keep a stable `aria-rowcount`; new live results are *not* inserted under the cursor (a "Show 37 new
  results" button instead), so a screen-reader or keyboard user's position is never shifted.
- **Charts** announce their summary once; the data table is the accessible interface; brushing has a keyboard alternative (range
  inputs in the table view).
- **Progress** is a `role="progressbar"` with `aria-valuenow` when determinate and `aria-busy` plus elapsed-time text when not.

**Testing:** axe-core on every route x theme x density in Playwright (zero serious or critical); a keyboard-only run of the whole
first-run path and the six-step journey; `forced-colors` and `prefers-reduced-motion` runs; 200% and 400% zoom screenshots; a manual
screen-reader pass (Orca with Firefox and Chromium on Ubuntu) before each release; Lighthouse CI against the built static pages.

### 9.2 Performance

| Budget | Value | Evidence / how |
|---|---|---|
| Shell JS (React, Router, Query, Table, Virtual, Radix, motion, cmdk, zustand, zod, icons) | at most 260 KB gzip | a probe build with these libraries (React 18.3.1, Vite 8.3.4) gave **185 KB gzip, 585 KB minified** **[ran]**; the remainder is for more Radix primitives and app code; split routes if exceeded |
| Charts chunk (ECharts modular: bar, scatter, line, heatmap, custom, 9 components, canvas) | about 230 KB gzip, lazy | **[ran]** 692 KB minified; loaded on Results only |
| 3D chunk (Mol*, default plugin UI) | about 985 KB gzip, lazy | **[ran]** 3.5 MB minified plus 16 KB gzip CSS; prefetched on idle after a Results page opens, never in the shell |
| Fonts | 93 KB Inter + one mono file | 8.3 |
| Interaction | INP under 200 ms; wizard step change under 100 ms; plan response shown under 300 ms for set-level summaries | measured in Playwright traces |
| Scrolling | 60 fps through 100,000 rows; no long task over 50 ms while scrolling | `PerformanceObserver` in the perf suite |
| First load on localhost | FCP under 1 s | Lighthouse CI on the built pages |

**Large data, concretely**

- **Server drives, client windows.** Results, ledger and molecule tables are keyset-paged (200 rows), sorted and filtered on the
  server, rendered through `@tanstack/react-virtual` with fixed row heights and 8 rows of overscan; at most 20 pages are kept (LRU). No
  array of 100,000 objects ever exists in the browser. A single "jump to rank" input handles random access.
- **Selection is a query** ("all 1,198 matching this filter"), not a list of ids.
- **Aggregates come from the server** (histogram bins, 2D bins, correlation matrix, overlap counts): above 20,000 points, scatter
  charts draw bins, not points.
- **Depictions** are fetched in batches of 50 for visible rows only, cached in memory (2,000 molecules), and drawn as small SVG.
- **Uploads and ingestion** stream and are resumable; ingestion reports counts as it goes; a million-line SMILES file never needs the
  whole file in memory in the browser. (Server note: the library store re-reads a 9.4 MB `library.json` per page today **[note: ran]**, which
  needs a paged store; section 11.)
- **Live streams** are rate-limited: progress at 4 Hz, log lines batched per animation frame, a 5,000-line ring buffer per run, hidden
  tabs drop log lines and resync from a snapshot when they return.
- **Web Worker** for client-side computation only where it exists: the consensus preview (a weighted sum over a few typed-array
  columns) and CSV preview. Everything else is the server's job.
- **3D:** one WebGL context, receptor persisted across molecules, ligand swapped; level-of-detail for surfaces; lost-context recovery.

### 9.3 Offline operation

"Offline" means three different things; each is designed:

| Case | Behaviour |
|---|---|
| **The interface with no internet** (the normal case: the page comes from `127.0.0.1`) | complete: no CDN, no remote fonts, no remote images, no analytics, no source maps to remote hosts; CSP `default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self'; style-src-attr 'unsafe-inline'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'` (`style-src-attr` because motion sets inline styles **[infer]**). No service worker is needed. A Playwright test aborts every non-localhost request and asserts none was attempted. |
| **Features that need the internet** | enumerated and labelled with a small globe glyph: PDB fetch, installs and updates, ColabFold alignments, model downloads. Offline, each is disabled with a reason ("Needs the internet. You are offline since 12:04") and an alternative ("Upload the file instead"). State from `GET /api/network` (probe cached 60 s) and the "Work offline" switch. |
| **Installing with no internet** | offline bundle (3.5.5 N1), once implemented |
| **The server is not reachable** (stopped, crashed) | a top banner "Ligandry is not responding. Start it with `ligandry serve`" with a copy button; the open page keeps its unsaved draft (localStorage, wrapped in try/catch) and reconnects with backoff; no data is lost; reads fail gracefully |

### 9.4 Error philosophy

**Principles**

1. **Say what happened, why, and what to do** in one plain sentence each. No jargon, no blame, no exclamation marks, no "Oops".
2. **Never show an exception name.** VS_UI leaked `ValueError: invalid SMILES` **[note]**; the server maps to a code and a sentence.
3. **Show the engine's own words, in a quote block, next to the translation** (never replace them, never hide them).
4. **Failure is local.** One molecule, one engine, one component fails; the rest continues and is visible.
5. **Every error has a next step:** a button that fixes it, a command to copy, or a link to the place that fixes it. If none exists, that is a bug in the product.
6. **Never lose work:** drafts autosave, uploads resume, installs resume, runs restart from the stored plan.
7. **No modal alerts.** Errors live where they happened (inline), in step-level notices, in the Notices centre, or in the run's Problems ledger. Toasts are only for transient success.
8. **An honest value, always:** `not available` with a reason, `not valid` with a reason, `estimate` with a chip. Never a made-up default.

**The error object** (also the shape of every plan notice): `{code, severity, title, cause, fixes:[{kind: apply|navigate|command|link|recheck, label, ...}], subject, raw, evidence}`. The server
sends the code and structured data; one shared message catalogue (`GET /api/messages`, one JSON file in the repo) holds the sentences
for the browser, the CLI and exports, so the three never disagree. The browser has a small override layer only for layout-specific
button text.

**Severity ladder:** info, heads-up, decision (needs an answer), blocker (cannot start until fixed elsewhere), failure (something
failed), invalid result (a value exists but must not be trusted: `ENGINE_DISAGREES`, `FROZEN_MOVED`).

**Examples (what the person reads):**

| Code | Title | Cause | Fix |
|---|---|---|---|
| `E_DISK_FULL` | Your disk is full | "Installing GNINA needs 5.5 GB and 1.2 GB is free." | "Free some space, then Continue" / clear caches (frees 4.1 GB) |
| `E_DRIVER_TOO_OLD` | Your graphics driver is too old for GNINA | "Driver 525 supports CUDA 12.0; GNINA needs 12.8." | the update command for this system, or "Skip GNINA" |
| `ADG-TORS-HARD` | Too large for AutoDock-GPU | "62 free bonds; this build accepts up to 57 (checked 13 Oct)." engine quote: "Ligand includes too many rotatable bonds (more than 57)." | Skip, Freeze to fit, Use GNINA for it |
| `T-NOT-PROTEIN` | This file looks like a small molecule | "It has 41 atoms and no protein residues." | "Add it in step 3 instead" |
| `plan.box.too_big` | The box is too big for AutoDock-GPU | "A 96 A edge needs 257 grid points; the limit is 255." | "Shrink to 90 A" or "Use a coarser grid" |
| `run.engine_unhealthy` | GNINA cannot start | "Missing library libcudnn.so.9, provided by GPU libraries." | Repair |
| `net.unreachable` | Cannot reach github.com | "No answer after 3 tries." | Retry, Network settings, Use a bundle |
| `ENGINE_DISAGREES` | This score is not valid | "The engine used 12 free bonds; Ligandry wrote 14." | "Re-prepare and re-dock this molecule" |

**Structure for unexpected failures:** each route has an error boundary: "Something broke in this view. Your work is saved." with
**Reload this view**, **Copy details** (redacted) and a link to Doctor. Stack traces stay in the console and the local log file only.

---

## 10. Frontend technical architecture

### 10.1 Stack, with the versions seen on the registry today

All of this resolved and a probe build ran **[ran]** (React pinned to 18.3.1 as the owner specified; the registry's current React is 19.3.0 and
all the libraries below also work with it **[infer]**, so a later upgrade should be small). Pin exact versions and commit the lockfile.

| Concern | Choice | Registry version **[ran]** | Notes |
|---|---|---|---|
| UI | React 18 | 18.3.1 (current major is 19.3.0) | |
| Build | Vite | 8.3.4 | bundler is Rolldown in this major; build ran in about 1 s for the probe |
| Language | TypeScript, `strict` | 7.0.2 is the registry's latest | major 7 on the registry; confirm every tool in the chain supports it, else stay on the last 5.x **[infer]** |
| Styling | Tailwind CSS with the Vite plugin, tokens in `@theme` | 4.3.3 | no raw colours in components |
| Primitives | Radix UI (per primitive: dialog, popover, tabs, tooltip, select, checkbox, switch, slider, hover-card, accordion, scroll-area; Ligandry's own toast) | `@radix-ui/react-dialog` 1.3.1 | unstyled and accessible |
| Motion | Framer Motion, package `motion` (`motion/react`) | 14.2.0 | `useReducedMotion` everywhere |
| Server state | TanStack Query | 5.104.2 | |
| Tables | TanStack Table | 9.3.1 | **API changed in v9**: `useTable` with composable features, no `useReactTable`; the probe built with `useTable` and `tableFeatures(...)` **[ran]**. Server-driven (manual sorting, filtering, paging), so the table library is mostly columns, visibility, pinning, sizing and selection. v8.21.3 is the fallback. Wrap it behind our own `DataGrid` so either works |
| Virtualisation | TanStack Virtual | 3.14.18 | |
| Routing | TanStack Router | 1.170.44 | **added** to the owner's list: type-safe search params carry filters, sorting and selection in the URL |
| Charts | Apache ECharts, modular imports | 6.1.0 | |
| 3D | Mol* | 5.13.1 | headless plugin with Ligandry's own controls; PDBQT reader exists but poses are served as SDF/PDB (6.4) |
| API types | `openapi-typescript` + `openapi-fetch` | 7.13.0 / 0.17.0 | see the finding below |
| Small state | zustand | 5.0.15 | **added**: theme, density, panel state, query-based selection |
| Runtime validation | zod | 4.6.7 | **added**: stream events and form schema |
| Command palette | cmdk | 1.1.1 | **added** |
| Icons | lucide-react | 1.56.0 | tree-shaken |
| Tests | Vitest 5.0.4, Playwright 1.64.0, `@axe-core/playwright` 4.13.0, MSW 3.0.3 | | |

**Finding that changes the plan [ran]:** I generated TypeScript types from the **real** current OpenAPI document. It has 23
operations and 10 schemas, and the generator works (1,234 lines in 44 ms), but **almost every response is untyped**
(`additionalProperties: true`, `items: {}`) and the SSE route is typed as an empty `application/json` object. "OpenAPI-generated types" therefore
gives the interface nearly nothing until the backend adds response models for every endpoint and a `StreamEvent` union to the
schema (a custom `openapi()` hook can add the event models). This is the first backend item in section 11.

### 10.2 Repository layout and build

```
apps/web/
  index.html, vite.config.ts, tsconfig.json, tailwind (in CSS), package.json
  src/
    app/             providers (Query, Router, Theme, Stream), shell (rail, top bar, palette), error boundaries
    routes/          one lazy module per route in section 2.2
    features/        setup/  screens-new/{target,pocket,molecules,engines,flexibility,review}/  run/  results/  molecule/
                     consensus/  compare/  export/  engines/  doctor/  settings/  home/  notices/
    components/      primitives/ (Radix wrappers)  guidance/ (Sentence, DecisionCard, NoticeRow, EvidenceChip, ...)
                     data/ (DataGrid, ScoreCell, FlexBadge)  chemistry/ (MoleculeDrawing, BondList, FreezeAssistant)
                     charts/ (ChartFrame + chart types)  viewer/ (ViewerShell)
    lib/
      api/           generated client wrapper, error mapping to AppError, query key factory
      stream/        StreamManager, leader election, event zod schemas, reducers
      plan/          Plan types, Sentence renderer (tokens to links)   (no scientific rules)
      mol/           Mol* wrapper, box shape and picking, pose loading
      form/          SchemaForm (reads x-ligandry), validators for the schema subset
      format/        numbers, units (A, kcal/mol, MB/s), durations, minus sign, tabular helpers
      theme/ motion/ a11y/ messages/
    styles/          tokens.css, fonts.css, base.css
    test/            MSW handlers, fixtures, axe helpers
  e2e/               Playwright specs and fixtures
  scripts/           build-fonts.py, check-glyphs.ts, check-palette.mjs, gen-api.ts, size-limit config
packages/api-client/ committed generated types (schema.d.ts) + thin typed fetch wrapper
```

- `npm run build` writes to `ligandry/web/`. CI asserts the built wheel contains `ligandry/web/index.html` (the packaging bug in 3.2) and
  that `packages/api-client` is up to date with `GET /openapi.json` (a diff fails the build).
- Dev: `vite` proxies `/api` to `127.0.0.1:8000`; `LIGANDRY_DEV=1` makes the server accept a fixed dev token on loopback only.
- Fonts are built by `scripts/build-fonts.py` (needs `fonttools` and `brotli`, dev-time only); the built woff2 files are committed.

### 10.3 Data layer

- **Query keys** from one factory (`keys.run(id)`, `keys.results(id, filter, sort)`), with stale times by kind: system and
  engines 60 s, libraries 30 s, plan 0 (recomputed), run document patched by the stream.
- **Results** use `useInfiniteQuery` with a server cursor and `placeholderData: keepPreviousData`.
- **Error mapping:** one wrapper turns both server error shapes (`{detail: string}` and the validation array **[note: ran]**) and
  the new error object into `AppError`, then into catalogue text.
- **Mutations** are never optimistic for scientific state (start a run, apply a freeze). They are for local-feeling edits only (draft
  fields, view settings).
- **IDs** are opaque; libraries are strictly lowercase hex on the server **[note: ran]**; the client never uppercases.

### 10.4 State

| Kind | Where |
|---|---|
| Server state | TanStack Query |
| Draft | `useDraft(id)`: Query cache plus optimistic local patch plus debounced `PUT /api/drafts/{id}` (800 ms) |
| Plan | `usePlan(draft)`: debounced 250 ms `POST /api/plan`; the response is immutable and keyed by `plan_hash`; stale responses are ignored by hash |
| Run live state | the stream reducers patch the Query cache (run document, counts) and external stores (log ring buffer, device gauge) |
| UI state | zustand (`ui`, `selection`, `viewer`) with `persist` in `localStorage` for per-viewer conveniences only, each access in try/catch (private windows throw) |
| URL state | Router search params (filters, sort, selected molecule, pose, panel, bond) validated with zod |
| Forms | `SchemaForm`: a small engine over the project's own JSON-schema subset (type, enum, default, min, max, required, items) plus `x-ligandry`; no general validator library (an Ajv-class dependency is not needed for this subset) |

### 10.5 Streams and run state

**One connection per browser, not per component.** Browsers allow about six HTTP/1.1 connections per origin and the server speaks plain
HTTP, so a tab that opened an install stream, a run stream, a health stream and a devices stream would starve its own API calls
**[infer]**. Design **[design]**:

- `GET /api/stream?topics=run:abc123,install,health,devices` multiplexes topics over one EventSource. Event ids are global,
  monotonic and **persisted** (an `events` table), so `Last-Event-ID` resumes every topic and survives a server restart. Log lines are not in
  this table: they go to a per-run append-only log and arrive as `log.batch` events with offsets.
- **Leader tab.** `navigator.locks.request('ligandry-stream', ...)` elects one tab to own the EventSource; it relays events through a
  `BroadcastChannel`. If Web Locks is missing, each tab opens its own connection.
- **Snapshot plus events.** Subscribing returns `as_of` ids; the client fetches `GET /api/runs/{id}` and applies events with id greater
  than the snapshot's. On a `reset` event (the buffer no longer covers the gap) it refetches snapshots and starts again.
- **Terminal events close the topic.** `run.finished`, `install.finished`, `doctor.finished` make the client unsubscribe and the server
  drop the topic, which fixes the hang where `Last-Event-ID` equal to the last event never closes **[note: ran]**. The server also
  sends a comment line every 15 s as keep-alive (none today).
- **Validation.** Each event is parsed by a zod discriminated union on `type` with an envelope `{id, ts, topic, v, type, ...}`; unknown
  types are ignored with a dev warning (forward compatible).
- **Throttling.** Events enter a queue flushed once per animation frame; progress is coalesced to 4 Hz; `log.batch` goes to the ring
  buffer (5,000 lines) read through `useSyncExternalStore`; hidden tabs after 60 s drop log lines and resync on focus.
- **New results do not move rows.** Results arriving while the Results table is open increment a "Show 37 new results" pill.
- **Status in the top bar:** "Reconnecting..." after 10 s without events or a successful ping.

### 10.6 Schema-driven forms (the `x-ligandry` annotations)

The form generator reads each engine's schema plus annotations that the backend adds to `schema()` (Appendix B of the engine-parameter note):

| Annotation | Meaning |
|---|---|
| `label`, `help` (one sentence), `unit` | what the person reads |
| `level`: `basic` / `advanced` / `managed` | where it appears (managed fields are read-only in Review) |
| `group` | Search effort, Search region, Scoring, Protein, Hardware, Reproducibility |
| `recommended: {min, max}` | the band drawn on the control, separate from the hard limit |
| `engine_default` | what "Reset" restores (differs from Ligandry's default for `gbest`, `thread`, `savings_per_complex`, `num_workers`) |
| `requires`, `visible_if` | cross-field rules (`flexdist` needs `flexdist_ligand`; `sd` needs heuristics off) |
| `presets` | named value sets with per-molecule-count time estimates and evidence chips |
| `warnings` | rule ids this parameter participates in |
| `cost_hint` | what the parameter costs (time, memory) so the PriceTag can be drawn |

Applying a preset patches the values; the preset badge becomes "Custom" as soon as the values stop deep-equalling it. "Reset" returns to
the engine default. A schema property without annotations is shown only in Expert mode.

### 10.7 Mol* integration

- `lib/mol` creates one `PluginContext` with Ligandry's own React controls (not the default panel) and no Mol* chrome.
- The **box** is a custom shape representation (wireframe edges plus six face handles and a centre handle) updated from the draft; picking
  uses the canvas identify API; drag changes the draft through the same numeric setters as the keyboard path. Because this depends on Mol*'s interaction
  internals, it is the first thing to prototype (section 12).
- Poses load as SDF, receptor as PDB; the receptor is cached across molecules; disposal on route exit; lost-context handler.
- The 3D layer never owns state: camera is local; everything else lives in zustand and the URL.

### 10.8 Routing

TanStack Router, code-based route tree with `lazy` modules. Loaders prefetch the Query data a route needs. Search schemas are zod. A
pending skeleton appears only after 120 ms to avoid flash. Each route has an error boundary (9.4). Guards: `/` redirects to `/setup` in
state A (2.3); wizard routes require a draft id, creating one on first edit.

### 10.9 Testing

| Layer | Tooling | What it proves |
|---|---|---|
| Unit | Vitest | formatters and units (minus sign, tabular figures); Sentence renderer; stream reducers and ordering; SchemaForm validators; **glyph coverage** (every character in `src/**` and `messages/*.json` is in the font cmap); **token contrast** (parse `tokens.css`, assert the ratios of 8.2); **engine palette** (re-implement the validator thresholds and assert the fixed order); **forbidden patterns** (`mode: 'rigid'` assigned outside the acknowledgement component; the string `-xr` anywhere) |
| Component | Vitest + Testing Library, MSW | DecisionCard, DataGrid keyboard model, FreezeAssistant counters, ScoreCell states (`not available`, `not valid`), Stepper |
| Contract | generated types compile against fixtures; MSW handlers built from OpenAPI examples | the browser and backend agree |
| E2E `mock` | Playwright against a small fake API server serving canned plans and event timelines | fast journeys, every Decision card, every install matrix row via **simulated hosts** |
| E2E `real-temp` | Playwright against real `ligandry serve` with a temporary `LIGANDRY_HOME` and the repo's stand-in engines | the API contract end to end |
| E2E `real-engines` (tag `@real`) | this host only; real AutoDock-GPU, GNINA, Meeko; Chromium needs `LD_LIBRARY_PATH=/home/aleff/.tools/browser-libs/lib/usr/lib/x86_64-linux-gnu` | the Example screen really runs and ranks; the flexibility probes against real DLGs |
| Install matrix | the server accepts `LIGANDRY_FAKE_HOST=<fixture.json>` (a synthetic `SystemInfo`) and `LIGANDRY_FAULT=disk_full\|net_down\|build_fail\|checksum\|glibc_old\|driver_old\|no_git\|slow_net\|host_down` | the rows of 3.5 without needing 20.04, aarch64 or an AMD GPU (the notes simulated hosts the same way **[note: sim]**) |
| Directive-2 suite | Playwright, real-temp | the 15 invariants of 5.9 and the six VS_UI acceptance probes: the five sample drugs show 4, 2, 5, 3, 5 free bonds and "flexible"; a lookalike receptor name with a broken grid fails at the grid stage; an unknown pose is a 404 page; a library with a 99-mer, a halogenated molecule and a 34-bond molecule all appear in the funnel with reasons; AutoStop off never claims convergence; exported scripts contain every edited value |
| Accessibility | axe-core, keyboard-only, forced-colors, reduced-motion, zoom | 9.1 |
| Visual | Playwright screenshots of every `__gallery` component x state x theme | regressions |
| Performance | 100k-row fixture; long-task budget; `size-limit` | 9.2 |
| Offline | abort all non-localhost requests | 9.3 |
| Gates | CI | wheel contains `ligandry/web`; API client in sync; no raw colours; Lighthouse at least 95 on four pages; zero serious axe violations |


---

## 11. Backend endpoints and event types the interface needs

Starting point **[repo, ran]**: 23 operations and 10 schemas in the live OpenAPI document; five routers (`install`, `plan`, `poses`,
`receptors`, `samples`) are still empty stubs (about 200 bytes each); every handler except `events` is a blocking `def`; no auth, no CORS;
two error shapes; no response models. Status column: **exists** (usable as is), **change** (exists, needs the change named), **new**.
Priority: **P0** blocks the first-run path or directive 2, **P1** needed for a credible product, **P2** later. "UI" names the section that
needs it.

### 11.1 Rules for the whole API

1. **Response models for everything** (Pydantic), including the stream event union and the error object, so `openapi-typescript` has something to generate (10.1).
2. **One error object** `{code, severity, title, cause, fixes[], raw, subject}`; the two current shapes (`{detail: string}`, validation array) are wrapped into it.
3. **No server file paths in the public contract.** Upload or browse inside a sandboxed root; poses and exports are downloads. (`RunIn.receptor` and `LigandIn.path` become ids.)
4. **Opaque lowercase ids**; ISO-8601 timestamps next to the current epoch floats during transition; durations in seconds; sizes in bytes; units named in field names or docs (`_kcal_mol`, `_angstrom`).
5. **Values:** `null` means missing; non-finite numbers are `{"nonfinite": "nan"|"inf"|"-inf"}`; every score carries `direction` and `unit`.
6. **Cursor pagination** (`cursor`, `limit`, `sort`, `filter`, `q`) on anything that can exceed 1,000 rows; `total` and `total_is_estimate`.
7. **Handlers that wait are async or run in jobs**; anything over 300 ms returns a job id and streams progress (plan for large sets, ingest, doctor, installs).
8. **Stable ids for notices and codes** (`ADG-*`, `GN-*`, `VG-*`, `B2-*`, `DB-*`, `X-*`, `T-*`, flexibility flags, `E_*`) listed in the message catalogue.
9. **`evidence`** (`measured_here|measured_similar|estimate|unverified`) on every estimate and engine claim.
10. **Capability flags** in `GET /api/system` so the interface can ship ahead of the backend (11.5).

### 11.2 Endpoint catalogue

**Session, system, settings**

| Method and path | Status | Pri | Purpose | UI |
|---|---|---|---|---|
| `POST /api/session` | new | P0 | exchange the one-time token for an HttpOnly cookie; enforce Origin/Host allow-list on mutating routes | 3.3.4 |
| `GET /api/health` | exists | | liveness and version | |
| `GET /api/system` | change | P0 | add: Ubuntu `VERSION_ID`, glibc, kernel, WSL kind, RAM, free disk per mount and filesystem types, driver CUDA version and `nvidia-smi` stderr, per-GPU index, free VRAM, OpenCL platforms, fetchers present, CPU affinity and cgroup limits, proxy settings; each value with its `source`; plus `capabilities` flags (11.5) | 3.4, 7 |
| `GET /api/home` | new | P1 | next best action and state A-D (2.3) computed on the server | 2.3 |
| `GET /api/devices` | new | P1 | GPUs with stable ids, names, free memory, utilisation, and the **index base each engine uses** (AutoDock-GPU 1, GNINA 0) | 4.4 |
| `GET /api/network`, `POST /api/network/test` | new | P1 | online state; per-host probe with timings | 3.5.5, 9.3 |
| `GET /api/settings`, `PUT /api/settings` | new | P1 | settings of 7.4, secrets (tokens) write-only | 7.4 |
| `GET /api/messages` | new | P1 | the message catalogue (codes to sentences) | 9.4 |
| `GET /api/stream` | new | P0 | multiplexed SSE with persisted global ids and `Last-Event-ID` (11.3) | 10.5 |
| `GET /api/storage`, `POST /api/storage/clean` | new | P1 | usage by category; previewed cleanups | 7.1 |

**Preflight, installation, components, doctor**

| Method and path | Status | Pri | Purpose | UI |
|---|---|---|---|---|
| `GET /api/preflight` | new | P0 | checks P01-P17 with id, status, measured values, fixes | 3.4.1 |
| `POST /api/preflight/recheck` | new | P0 | recheck listed ids only | 3.6 |
| `GET /api/profiles` | new | P0 | `starter` (new) plus the existing `minimal`, `docking`, `full`, `hpc-worker`, resolved for this host, each with a display name, size, time and `time_to_first_result` | 3.4.2 |
| `GET /api/components` | change | P0 | add `title`, `why`, `download_mb`, `disk_mb`, conditional dependencies, `min_glibc`, `min_driver`, `needs_tools`, `needs_libs`, health (not just state), versions, checksums; split `reasons` into `notes` (informational) and `caveats` (a working autodock-gpu is currently rated "caveats" by an info note **[note: ran]**) | 3.4, 7.1 |
| `POST /api/install/plan` | new | P0 | dry run: resolved steps, sizes, time, prerequisites, `needs_input` blocks | 3.4.3 |
| `POST /api/install` | new | P0 | start; 409 with the running install's id when locked | 3.4.4 |
| `GET /api/install/current`, `GET /api/install/{id}` | new | P0 | state, journal summary | 3.5.6 |
| `POST /api/install/{id}/pause`, `/resume`, `/cancel` | new | P0 | pause at a step boundary; resume; cancel (kill the step's process group, roll back that component only) | 3.7.1 |
| `POST /api/install/{id}/retry-step` | new | P0 | retry one failed step | 3.7.2 |
| `POST /api/components/{id}/repair` | new | P1 | re-run failing steps from the journal or rebuild for this computer | 3.7.3 |
| `DELETE /api/components/{id}` | new | P1 | uninstall with dependents check and a preview of what is removed | 7.1 |
| `GET /api/components/lock`, `POST /api/components/lock` | new | P1 | export and apply `components.lock` | 7.1 |
| `POST /api/components/bundle` | new | P2 | create an offline bundle | 3.5.5 |
| `POST /api/doctor`, `GET /api/doctor/report` | new | P1 | job running preflight + self-tests + optional test screen; redacted support report | 7.2 |

**Engines and consensus**

| Method and path | Status | Pri | Purpose | UI |
|---|---|---|---|---|
| `GET /api/engines` | change | P0 | add `describe()`: card sentences (protein and molecule lines), `limits` with `source` and `checked_at`, `quality_bands`, capability tokens defined, devices, version, state of health | 4.4, 5 |
| `GET /api/engines/{id}/schema` | change | P0 | `x-ligandry` annotations (10.6); fix `maps_fld` marked required; fix GNINA `cnn_scoring` enum; mark `variant` as ignored until honoured | 4.4 |
| `GET /api/engines/{id}/health` | change | P1 | decode glibc, GLIBCXX and exec-format errors (today reported healthy **[note: ran]**), init CUDA through the cudart probe | 3.4.5 |
| `POST /api/engines/{id}/selftest` | new | P0 | a real one-second docking; returns timing and probed limits | 3.4.5 |
| `POST /api/engines/{id}/probe-limits` | new | P0 | 57/58 torsions and 256/257 atoms probe (0.5 s each **[note: ran]**) | 5.3 |
| `GET /api/consensus/presets` | new | P1 | named recipes with formulas, direction, URL-safe ids (`vina_cnn`, not `vina+cnn`) | 6.5 |

**Targets (receptors), pockets**

| Method and path | Status | Pri | Purpose | UI |
|---|---|---|---|---|
| `POST /api/receptors` | new | P0 | multipart upload (`.pdb .cif .pdbqt`, gz) or `{pdb_id}` fetch (online only) | 4.1 |
| `GET /api/receptors`, `GET /api/receptors/{id}` | new | P0 | list; analysis document: chains with sequence and kind, hetero groups, waters, ions, altlocs, models, gaps, hydrogens, non-standard residues, disulfides, atoms, bounding box | 4.1 |
| `PATCH /api/receptors/{id}` | new | P0 | choices: chains, model, altloc, waters, hetero keep/remove, pH, histidine states | 4.1 |
| `GET /api/receptors/{id}/structure` | new | P0 | cleaned structure for the viewer (`format=pdb\|cif`) | 4.1, 4.2 |
| `POST /api/receptors/{id}/prepare` | new | P0 | prepare now; returns what was done (hydrogens added, waters removed) | 4.1 |
| `POST /api/receptors/{id}/box/suggest` | new | P0 | `mode = ligand\|residues\|pocket\|blind` returns centre, size, rationale | 4.2 |
| `POST /api/receptors/{id}/box/check` | new | P0 | contains picked items, buried fraction, grid points per axis, per-engine ceilings, cost (maps MB, seconds with evidence) | 4.2 |
| `POST /api/receptors/{id}/pockets` | new | P2 | ranked pockets from a pocket-finder component | 4.2 |
| `POST /api/receptors/{id}/redock` | new | P1 | the trust check: re-dock the reference ligand, return RMSD | 4.2 |
| `DELETE /api/receptors/{id}` | new | P1 | delete (refuses when a screen references it) | 7 |

**Molecule sets (libraries)**

| Method and path | Status | Pri | Purpose | UI |
|---|---|---|---|---|
| `POST /api/libraries` | change | P0 | add `.csv` (column mapping) and `.gz`; validate SMILES with line numbers; per-file result; stream and resume; progress events | 4.3 |
| `GET /api/libraries/{id}` | change | P0 | cursor, sort, filter, search; descriptors (MW, heavy atoms, RDKit rotatable bonds, HBD/HBA, logP, charge); `smiles` for SDF inputs; `is_3d` for all formats; a paged store instead of re-reading `library.json` | 4.3 |
| `GET /api/libraries/{id}/funnel`, `/problems` | new | P0 | read / valid / unique / selected with reasons; downloadable problem list | 4.3 |
| `POST /api/libraries/{id}/depictions` | new | P0 | 2D coordinates and bond lists for up to 50 names (long-lived RDKit worker) | 5.6 |
| `POST /api/libraries/{id}/subset` | new | P1 | random N with seed, or a selection or query, as a new set | 4.3 |
| `PATCH /api/libraries/{id}/ligands/{name}` | new | P1 | role (control binder / non-binder), tags | 4.3 |
| `POST /api/libraries/kmers` | change | P1 | preview mode with live counts; provenance per piece; duplicates list | 4.3 |
| `DELETE /api/libraries/{id}` | change | P1 | refuse while a screen references it | |

**Drafts and plans**

| Method and path | Status | Pri | Purpose | UI |
|---|---|---|---|---|
| `POST /api/drafts`, `GET /api/drafts`, `GET/PUT/DELETE /api/drafts/{id}` | new | P0 | server-side wizard state | 4.0 |
| `POST /api/plan` | new | P0 | validate and plan a draft: notices, decisions, Sentence tokens, estimates, per-engine effective parameters and command lines, flexibility headline and histogram, reuse (maps, prepared files); returns an immutable `plan_id` and `plan_hash` | 4.6 |
| `GET /api/plan/{id}` | new | P0 | read a plan | 4.6 |
| `GET /api/plan/{id}/ligands` | new | P0 | the ledger (cursor, sort, filter): per molecule audit summary and one status per engine; streams for large sets | 5.2 |
| `GET /api/plan/{id}/ligands/{name}/audit` | new | P0 | full audit record (flexibility note 6.7) plus drawing data | 5.4 |
| `POST /api/plan/{id}/ligands/{name}/whatif` | new | P1 | effect of a rule or freeze before applying | 5.4 |
| `POST /api/plan/rules/preview` | new | P1 | match counts for a named rule or SMARTS across the set; no-match warning | 5.3 |

**Runs ("screens")**

| Method and path | Status | Pri | Purpose | UI |
|---|---|---|---|---|
| `POST /api/runs` | change | P0 | accept `{plan_id}` (and keep a validated legacy body); validate params against schemas, boxes, engine presence | 4.6 |
| `GET /api/runs` | change | P1 | paged, filter by status/tag/text | 2.2 |
| `GET /api/runs/{id}` | change | P0 | add expected totals per engine, per-engine state, stage, `paused`, funnel, effective seed(s), versions, host/GPU; reconcile `running` with no process after a restart **[note: ran]** | 6.1 |
| `PATCH /api/runs/{id}`, `DELETE /api/runs/{id}` | new | P1 | rename, notes, tags; delete with disk-usage preview | 2.2 |
| `POST /api/runs/{id}/duplicate` | new | P1 | draft from the stored plan, for "Duplicate with changes" | 5.7 |
| `POST /api/runs/{id}/stop`, `/pause`, `/resume`, `/restart` | change | P0 | honest semantics (6.1), `paused` visible, restart from the stored plan, atomic check-then-launch | 6.1 |
| `GET /api/runs/{id}/plan` | new | P1 | the reviewed plan of this run | 6.3 |
| `GET /api/runs/{id}/ledger` | new | P0 | stage counts and failures grouped by reason, with retry actions | 6.1 |
| `POST /api/runs/{id}/retry` | new | P1 | retry listed items | 6.1 |
| `GET /api/runs/{id}/log` | new | P1 | persisted log, range and filter | 6.1 |
| `POST /api/runs/{id}/followup` | new | P1 | create a prefilled draft from a selection (re-dock thorough, replicate seeds, GNINA refinement, Boltz-2 check) | 6.7 |
| `GET /api/runs/{id}/events` | exists | | keep for compatibility; fix the hang; superseded by `/api/stream` | |

**Results, poses, ranking, comparison, export**

| Method and path | Status | Pri | Purpose | UI |
|---|---|---|---|---|
| `GET /api/runs/{id}/results` | change | P0 | cursor, sort (direction-aware), filter, `q`, fields; failed rows with `error` and code; flexibility fields on every row; non-finite handling | 6.2 |
| `GET /api/runs/{id}/results/summary` | new | P1 | hit definition result, control values and spread, counts | 6.2 |
| `GET /api/runs/{id}/results/aggregates` | new | P1 | histogram bins, 2D bins, Spearman matrix, top-N overlap | 6.2 |
| `GET /api/runs/{id}/results/{ligand}` | new | P0 | all engines, scores with units and spread, extras, notices, convergence, GNINA pose-choice info | 6.3 |
| `GET /api/runs/{id}/results/{ligand}/poses` | new | P0 | clusters, runs, per-pose scores, RMSD to best/control/reference | 6.3 |
| `GET /api/runs/{id}/poses/{pose_id}` | new | P0 | pose file as SDF (default), PDB, PDBQT, or mmCIF; frame metadata; 404 for unknown (never another molecule) | 6.4 |
| `GET /api/runs/{id}/receptor` | new | P0 | the prepared receptor in the docking frame | 6.4 |
| `GET /api/runs/{id}/results/{ligand}/energy` | new | P1 | parsed energy breakdown or `not_available` with reason (fix positive-energy cluster parsing) | 6.3 |
| `GET /api/runs/{id}/results/{ligand}/contacts` | new | P1 | distance-based residues now; typed contacts when an analysis worker exists | 6.3 |
| `GET /api/runs/{id}/results/{ligand}/flex` | new | P0 | audit plus engine-confirmed count plus the I11 verification | 5.7 |
| `GET /api/runs/{id}/ranking`, `POST /api/runs/{id}/ranking` | new | P1 | saved weights and normalised columns; save custom weights | 6.5 |
| `GET /api/compare?a=&b=` | new | P1 | Sentence diff, comparability gate, per-molecule table, summary statistics | 6.6 |
| `POST /api/runs/{id}/exports`, `GET /api/exports/{id}` | new | P1 | build an export job from "what" and "include"; stream the zip | 6.8 |
| `POST /api/export/script` | change | P1 | accept a run or plan id; cover every engine; carry all options | 6.8 |

**Samples**

| Method and path | Status | Pri | Purpose | UI |
|---|---|---|---|---|
| `GET /api/samples`, `POST /api/samples/{id}/open` | new | P0 | the Example and the rehearsal set: creates target, molecule set and a plan from real files | 3.4.6 |

### 11.3 Stream: topics and event types

`GET /api/stream?topics=install,run:{id},plan:{id},library:{id},health,devices,doctor,settings`. Envelope:
`{id, ts, topic, v:1, type, ...}`. `id` is global, increasing and persisted; log lines are not persisted here (they are in the run log, served
as `log.batch` with an `offset`).

| Topic | Event types and payload |
|---|---|
| **install** | `install.plan` (steps, totals), `install.started`, `component.started {id, index, count}`, `step.started {title, why, command (redacted)}`, `step.skipped {reason}`, `step.progress {phase, bytes_done, bytes_total, rate_bps, eta_s, items_done, indeterminate}`, `step.log {stream, lines[]}` (batched), `step.retrying {attempt, delay, error}`, `step.finished {status, duration, bytes}`, `component.verifying`, `component.finished {status, version, smoke_test}`, `rollback.started`, `rollback.finished {removed, kept}`, `needs_input {checks[], commands[]}`, `install.paused`, `install.resumed`, `error {code, message, raw_tail, fixes[]}`, `install.finished {status: success\|partial\|failed\|cancelled, installed[], failed[], skipped[], not_attempted[], next[]}` |
| **plan** | `plan.progress {phase, done, total}`, `plan.audit.ligand {name, free_bonds, flags[], prep_seconds}` (streamed audits for large sets), `plan.ready {plan_id}` |
| **library** | `library.ingest.progress {read, valid, problems, duplicates}`, `library.ingest.done {summary}` |
| **run** | `run.started {plan_id, engines, total, expected{engine: n}}`, `run.stage {stage, state, counts}`, `prep.ligand {name, free_bonds, flags[], seconds, ok, error?}`, `prep.finished {by_reason}`, `engine.started`, `engine.progress {engine, done, total, rate, eta_s?, source: engine_log\|batch}`, `result {engine, ligand, status, score?, error?, flex{free_bonds, engine_confirmed?}}`, `notice {id, severity, subject, text}` (engine warnings parsed, for example `ADG-BUDGET-CAP`), `log.batch {engine, ligand?, offset, lines[]}`, `run.pausing`, `run.paused`, `run.resumed`, `run.stopping`, `engine.finished {engine, status, message?}`, `run.finished {status, counts, error?}` |
| **devices** | `device.sample {gpu, mem_used_mb, mem_total_mb, util_pct, temp_c?}` (about every 2 s, only while someone subscribes) |
| **health** | `health.changed {issue?}` (driver changed, GPU changed, self-test stale, interrupted install) |
| **doctor** | `doctor.step {id, status, detail}`, `doctor.finished {summary}` |
| **settings** | `settings.changed` (cross-tab refresh) |
| (any) | `stream.reset {topic, as_of}` (buffer no longer covers the gap), `ping` comment every 15 s |

### 11.4 Key payloads (shape, not final code)

```ts
type Evidence = 'measured_here' | 'measured_similar' | 'estimate' | 'unverified'
type Severity = 'info' | 'heads_up' | 'decision' | 'blocker' | 'failure' | 'invalid'

interface Fix { id: string; label: string
  kind: 'apply' | 'navigate' | 'command' | 'link' | 'recheck'
  patch?: JsonPatch[]; to?: string; command?: { text: string; needs_root: boolean }; check_ids?: string[] }

interface Notice { id: string            // 'ADG-TORS-QUALITY', 'T-NOT-PROTEIN', 'RIGID_BODY', 'E_DISK_FULL'
  severity: Severity; title: string; cause?: string; raw?: string
  subject?: { kind: 'engine'|'ligand'|'target'|'box'|'plan'|'component'; id: string }
  fixes: Fix[]; evidence?: Evidence; persistent: boolean }

interface Decision { id: string; question: string; required: boolean
  options: { id: string; label: string; consequence: string; recommended?: boolean; patch: JsonPatch[]; needs_ack?: boolean }[]
  affects: { ligands: number; engines: string[] } }

interface SentenceToken { text: string; ref?: { step: 'target'|'pocket'|'molecules'|'engines'|'flexibility'; field: string } }

interface Plan { plan_id: string; plan_hash: string; draft_id: string; valid: boolean
  sentence: SentenceToken[]; sentence_plain: string
  notices: Notice[]; decisions: Decision[]
  steps: { id: string; title: string; seconds: Range; evidence: Evidence; reuse?: string }[]
  estimates: { seconds: Range; disk_mb: number; vram_mb?: number; evidence: Evidence }
  engines: { id: string; effective_params: Record<string, unknown>; command: string[]; honours: Record<string, 'honoured'|'changed'|'n/a'>; limits: Limits; reads_file: 'pdbqt'|'sdf'|'smiles' }[]
  flexibility: { headline: SentenceToken[]; mode: 'flexible'|'custom'|'rigid'; ack?: Ack
                 histogram: number[]; median: number; max: number; ligands: { total: number; audited: number } }
  reuse: { maps?: string; prepared?: number } }

interface FlexAudit { schema: 1; ligand: string; source: { kind: string; conformer: string; input_sha: string }
  options: Record<string, unknown>; options_hash: string
  counts: { free: number; rdkit_strict: number; rdkit_nonstrict: number; torsdof: number; polar_h: number; ring_torsions: number
            frozen: number; cut: number; merged_h: number; atoms: number; pseudo_atoms: number }
  bonds: { a: number; b: number; atoms: string; state: 'free'|'frozen'|'cut'; reason?: string; sub?: string; overridable?: string; trivial?: boolean }[]
  drawing: { atoms: { i: number; el: string; x: number; y: number }[]; viewBox: string }
  limits: Record<string, { free: number; max: number; atoms: number; max_atoms: number; ok: boolean }>
  flags: string[]; penalty_kcal: { per_free_bond: number; total: number }
  engine_confirmed?: Record<string, number>; frozen_verified?: { ok: boolean; max_change_deg: number } }

interface PreflightCheck { id: string /* 'P05' */; group: 'computer'|'gpu'|'disk'|'network'|'tools'|'permissions'
  status: 'ok'|'info'|'warn'|'block'; title: string; measured: Record<string, string|number>; fixes: Fix[]; evidence?: Evidence }
```

### 11.5 Capability flags (so the interface can ship before the backend)

`GET /api/system` returns `capabilities` as booleans; each interface feature is behind one and shows a `Why?` when false:
`session_token`, `plan_api`, `receptor_upload`, `receptor_keep_hetero`, `receptor_flex`, `box_suggest`, `pocket_finder`, `redock_check`,
`depictions`, `csv_gz_intake`, `streaming_audit`, `limits_probe`, `engine_progress_per_ligand`, `stop_keeps_partial`, `replicate_runs`,
`typed_contacts`, `pose_serving`, `consensus_custom`, `offline_bundle`, `install_api`, `remote_backends`, `fixed_shape_mode`.

### 11.6 Engine and preparation changes the interface's promises depend on

From the notes' defect lists; each is a promise that fails visibly without it:

| Change | Why the interface needs it | Pri |
|---|---|---|
| Worker returns the audit of 5.4 built from the same Meeko setup that writes the PDBQT; `BRANCH` count not `TORSDOF`; parse-back check (I1-I3, I9, I14) | directive 2 | P0 |
| Meeko options plumbed (amides, macrocycles, rigidify rules, single-bond freeze via the bond-typer hook, pinned Meeko version + golden tests) | 5.3 | P0 |
| PDBQT intake audit and `RIGID_BODY` / `SUPPLIED_FILE_UNAUDITED` flags; no stale reuse by `options_hash` (I5, I7, I8) | 4.3, 5.5 | P0 |
| AutoDock-GPU adapter captures `Error:` lines from the log into the per-molecule error ("more than 57") | 5.5, 6.1 | P0 |
| Probed limits at install and on demand | 5.3 | P0 |
| Grid builder stops passing macrocycle glue types (`CG0`, `G0`) to AutoGrid4, which today fails every AutoDock-GPU molecule in the library **[note: ran]** | 5.3 | P0 |
| GNINA `cnn_scoring` menu uses `metrorescore` / `metrorefine`; PDBQT handed to GNINA when settings differ from defaults; `--out_flex` when flexible side chains are on | 4.4, 5.3 | P0 |
| Box and spacing validated before map building (limits per engine) | 4.2 | P0 |
| DLG parser accepts positive energies and the flexible-residue lines | 6.3 | P1 |
| Per-molecule progress for AutoDock-GPU parsed from its log; batches sized by estimated duration and bucketed by free bonds | 4.4, 6.1 | P1 |
| Run state reconciled after a restart; logs persisted; seed always recorded; engine versions recorded | 6.1 | P0 |
| Frozen-bond verification on poses (I11) | 5.7 | P1 |
| DynamicBind poses collected; Boltz-2 MSA fetched once per protein; `no_relax`/`num_workers` hidden in screening mode | 6.4, 4.4 | P1 |
| Run is addressable by plan: `POST /api/runs {plan_id}`; stored plan used for restart (not a receptor path) | 4.6, 6.1 | P0 |

### 11.7 What the first interface milestone needs

| Interface milestone | Backend it needs | Order |
|---|---|---|
| **M0 skeleton** (shell, tokens, theme, gallery, router, generated client) | response models and the OpenAPI event union; packaging fix (web in wheel, uvicorn in launcher) | 1 |
| **M1 setup** (Check, Choose, Review, Install, Test) | session, system, preflight, profiles, components, install API, stream, journal and lock, atomic state | 2 |
| **M2 first screen** (Example) | samples, receptors, box check, libraries funnel, plan API, runs with `plan_id`, results and poses | 3 |
| **M3 flexibility** (directive 2 in full) | worker audit, limits, drawing coordinates, decisions, ledger, engine confirmation | 3 (in parallel) |
| **M4 results and compare** | aggregates, ranking, compare, contacts, energy | 4 |
| **M5 export, doctor, settings, polish** | exports, doctor, storage, network, accessibility and performance gates | 5 |

Totals for 11.2, counted by script **[ran]** (each method and path once): **103 operations: 83 new, 18 changed, 2 existing; by priority 56 P0 (43 of them new), 43 P1, 2 P2.** The P0 set is the minimum for the first-run path and directive 2; section 12.1 (R1) gives the descoping path.


---

## 12. Risks, weaknesses, validation and open decisions

### 12.1 Risk register

| # | Risk | Impact | Mitigation | Early signal |
|---|---|---|---|---|
| R1 | **The backend is the critical path.** About 100 operations are needed, 56 of them P0, and five routers are empty stubs. The interface cannot be finished before them. | schedule | build the interface against a fake API server with canned plans and event timelines (M0), key every feature to a capability flag (11.5), and use the descoping path: drafts in `localStorage` first (-5 operations), defer pocket finder, offline bundle, typed contacts, replicate seeds | P0 endpoints not started by the time M1 UI is done |
| R2 | **"No documentation necessary" may simply be false for real biologists.** This design is a hypothesis; no user has touched it. | the owner's headline goal | the usability protocol in 12.3 run on the Example build before the full build; treat "a participant asks a question the interface should have answered" as a defect | any question asked in the first two sessions |
| R3 | **Experts find the wizard slow and patronising.** | adoption by the owner's own group | Plan overview (nothing gated), Compact mode, keyboard shortcuts, "Duplicate with changes", follow-up drafts, Expert command lines | expert task time against VS_UI's single-page setup |
| R4 | **Alarm fatigue.** Dozens of heads-ups (every 16-bond peptide) bury the one blocker. | trust, safety | severity discipline: only decisions and blockers stop Start; heads-ups grouped by cause with counts ("41 molecules: scores may move 1 kcal/mol"), top five shown; flags per molecule live in the ledger, not in the page chrome | participants dismiss notices without reading |
| R5 | **Copy maintenance.** The Sentence, notices and catalogue are a lot of English that must stay true as engines change. | correctness over time | one catalogue (`GET /api/messages`) used by browser, CLI and exports; golden-text tests on the Sentence for fixed plans; a length lint; evidence chips on every engine claim | catalogue entries that drift from engine behaviour |
| R6 | **The 3D box editor is the hardest front-end piece** (custom Mol* shape, picking, dragging), and Mol* is large. WebGL on WSL2 is unverified here. | the Pocket step | prototype first (a week-sized spike); numeric, residue and ligand modes complete without dragging; WebGL 2 check with a visible fallback; headless plugin to cut size (not measured) | spike cannot pick and drag a handle smoothly |
| R7 | **Flexibility semantics are subtle** (macrocycles, `TORSDOF` vs `BRANCH`, single-bond freeze via a private Meeko attribute `_bond_typer`). A wrong count shown confidently is the worst failure. | directive 2 | server-only audit with parse-back (I2); pinned Meeko with golden fixtures (Table A of the note); if the single-bond hook is unavailable, hide per-bond freeze and offer SMARTS rules only | golden test fails after a Meeko upgrade |
| R8 | **Claims about the engines that were never run** (Vina-GPU, Boltz-2, DynamicBind) may be wrong. | credibility | every such claim carries `unverified`; no time estimates for them until measured; calibration is the first task after installing each | first real run differs from the card |
| R9 | **Time to first success depends on things not measured**: bandwidth, the 3.5 GB GPU libraries, the Blackwell compile time. "Within minutes" may fail. | first-run promise | cheapest-engine starter; split `cuda-core` from `cuda-dnn` (3.2); background install; honest ETA from a speed probe; measure on three machines before printing any promise | first measured clean install on a Blackwell laptop |
| R10 | **The Example needs data not in the repo** and the existing sample SMILES are mislabelled. | the first success | owner supplies and verifies receptor, molecules and control; fixtures checked with RDKit formulas; measured duration printed only after measurement | missing fixtures at M2 |
| R11 | **Compatibility rows resting on inference** (20.04, aarch64, AMD/Intel, WSL1, minimum-driver table, `wsl --update`, `nvidia-driver-580`, conda-forge git, TLS-proxy variables). | wrong advice on real machines | simulated hosts in CI for the logic; each `I` row verified on a real configuration (or a VM) before the wizard asserts it; until then the wizard words it as a suggestion ("This usually fixes it") not a fact | a command that does not work on a real machine |
| R12 | **The local server is reachable from any web page** (no auth, no CORS today). | security | session cookie, Origin and Host allow-list, no path-taking endpoints, loopback bind, LAN access only with a token | external review of the API surface |
| R13 | **100,000-row behaviour** is untested end to end; today the library store re-reads 9.4 MB per page and results are unpaged. | scale | paged store, keyset pagination, server aggregates (11.2); a 100k fixture in CI | page time above budget in the perf suite |
| R14 | **Very new toolchain** (TypeScript 7, Vite 8, TanStack Table 9, motion 14, Vitest 5) against an owner request for React 18. | churn | pin exact versions; wrap Table and motion behind our components; fallbacks (TypeScript 5.x, Table 8.21.3) | a plugin that does not support the pinned compiler |
| R15 | **Fonts and glyphs** need a custom build step in a Node project (Python `fonttools`). | build complexity | commit the built woff2, keep `build-fonts.py` as a dev-time script, a glyph-coverage unit test, OFL licence files shipped | a new symbol in a message that is not in the subset (the test fails) |
| R16 | **Fixed-shape mode** is a deliberate hole in directive 2's "never happens". It is reachable only by acknowledgement, but it exists. | safety | see owner decision D4; capability flag `fixed_shape_mode`; red banner and badge everywhere; per-screen acknowledgement; lint that confines the assignment | owner prefers it hidden |
| R17 | **Scope creep.** Trust check, replicate seeds, follow-up drafts, pocket finder, compare are all attractive and none is on the first-success path. | focus | milestones in 11.7; P1/P2 labels | milestone slip |
| R18 | **Conflicting numbers in the brief:** AutoDock-GPU "32 torsions" vs 57 measured on this build **[note: ran]**. | wrong limit shown | the interface only prints limits from `engine.limits` (probed, dated); owner confirms the brief figure belongs to an older build | n/a |

### 12.2 Honest weaknesses of this proposal

1. **It is the longest path to a first screen of the possible lenses.** Six steps and a Review, even with defaults. Experts will pay
   for that unless Compact mode and the Plan overview really work.
2. **It is server-heavy by principle.** The interface owns no scientific rule, so it is only as good as `POST /api/plan`,
   and it is slow to build: the backend list is long and mostly unwritten.
3. **It is copy-heavy.** A great deal of the "no documentation" effect is well-chosen English. English only, and it needs an editor.
4. **Untested.** No participant has used it; no screen exists; measured numbers come from the notes and from the checks in Appendix B.
5. **The first-success promise has holes**: unmeasured compile time, unmeasured TR protein preparation, a 3.5 GB GPU-library
   dependency that must be split to make the promise cheap.
6. **It leans on engines it could not test.** Three of five engines were never run, so their cards are mostly `unverified`.
7. **Remote and HPC backends are placeholders**, as in the plan's own ordering.
8. **Hand-holding costs people who want none of it**; the design offers escape hatches but it does not reduce what Review asks them to read.
9. **Mixed evidence quality in the install matrix**: 22 of the 56 rows rest wholly or partly on inference (13 wholly).

### 12.3 How "no documentation is necessary" will be tested

Protocol **[design]**, run on the Example build and again at M3:

- **Participants:** 5 wet-lab biologists with no docking experience; 3 computational users for Compact mode. Written consent; no telemetry
  exists, so observation is by an assistant taking notes (screen recorded locally with consent).
- **Machines:** this WSL2 host, and a native Ubuntu 22.04 VM without a GPU (to exercise the "no GPU" path).
- **Tasks:** T1 install and finish the Example with only the terminal command; T2 run their own screen (their PDB, their SMILES);
  T3 recover from three rehearsal-set failures (over the limit, a rigid PDBQT, a macrocycle in GNINA); T4 answer a five-question
  comprehension check on a results page ("Which molecules were docked with free bonds? Did the protein move? What seed was used?
  Which engines agree on the top 10? What does 'fixed shape' mean?").
- **Metrics:** time to first finished screen; number and kind of questions asked aloud (each is a defect: the interface should have
  answered it); wrong answers in T4; SUS at least 80.
- **Pass:** at least 4 of 5 complete T1 and T2 with zero external lookups; at least 90% correct recovery in T3; 5 of 5 correct on the
  flexibility question in T4.
- **Fail handling:** every miss becomes a microcopy or flow fix, not a documentation page.

### 12.4 Decisions needed from the owner

| # | Decision | Recommendation here |
|---|---|---|
| D1 | Distribution channel and URL for the one-line install; where wheels and manifests are hosted | a release asset URL with pinned versions and checksums |
| D2 | Always use Ligandry's own micromamba, even when the user has conda (the notes' open question) | yes: reproducible channels, no `.condarc` or ToS surprises |
| D3 | Ubuntu 20.04: supported with limits (no GNINA) or refused | supported with limits |
| D4 | **Ship the fixed-shape ("rigid") mode in v1?** The engine note says "do not offer a plain rigid switch"; the flexibility note specifies an acknowledged mode. | ship it, third card, acknowledgement and badge everywhere, behind `fixed_shape_mode`; or hide until requested |
| D5 | DynamicBind on Blackwell: block, or offer only through a container or remote backend | block with the reason until verified |
| D6 | Data folder separate from the install prefix (`~/.local/share/ligandry`) | yes (assumed in 3.2) |
| D7 | The Example's protein, molecules and control, and their provenance; corrected drug SMILES | owner supplies |
| D8 | The AutoDock-GPU torsion limit: confirm that 32 in the brief is an older build | print only probed limits |
| D9 | Telemetry: none (assumed) | none; observation is manual |
| D10 | React 18 as requested vs 19; TanStack Table 9 vs 8; TypeScript 7 vs 5 | React 18.3.1; Table behind a wrapper; confirm toolchain |
| D11 | Which pocket-finder component, if any, in v1 | defer; numeric, residue and ligand boxes cover the first release |

---

## Appendix A. Not verified, and where the proposal leans on inference

- Any behaviour of the interface itself (none exists), any usability claim, any screen-reader result, WebGL behaviour in this host's
  browser, Mol* box dragging, Lighthouse scores.
- Real installs on Ubuntu 20.04 or 22.04, aarch64, AMD or Intel GPUs, old NVIDIA drivers, proxies, TLS interception, WSL1 (rows marked
  `I` in 3.5); the minimum-driver table (taken from memory in the notes); every Windows-side WSL command; the apt package names on
  22.04 and 20.04.
- Vina-GPU, Boltz-2, DynamicBind: every sentence about what they do, how fast they are and what they need.
- The size of slim `cuda-core` wheels; the compile time of the Blackwell build; preparation time for the 15,000-atom protein; GNINA
  without any NVIDIA driver; AutoDock-GPU on a CPU OpenCL runtime.
- Whether HTTP/1.1 connection limits would actually starve a four-stream page (the multiplexing design is a precaution).
- Whether headless Mol* is materially smaller than the default UI chunk measured here.

## Appendix B. What I ran or read for this proposal

All scratch work lived under the session scratchpad, outside the repo; nothing under `~/.ligandry` was modified; the repo's git state is
unchanged apart from this file.

| # | Check | Result |
|---|---|---|
| B1 | Read `docs/PLAN.md`, `README.md`, and all five notes in `docs/design/notes/` in full | basis of every `[note]` tag |
| B2 | Read `install.sh`, `ligandry/cli.py` subcommands, `ligandry/web/index.html`, `ligandry/api/plan.py`, `tests/test_web_hosting.py`; listed `ligandry/api/*.py` sizes | placeholder page is 447 bytes; five routers still about 200 bytes each; `install.sh` unchanged; the test expects `/screens/new/target` to serve the SPA |
| B3 | `npm view` for 29 packages | versions in 10.1 (React 19.3.0, Vite 8.3.4, TypeScript 7.0.2, Tailwind 4.3.3, motion 14.2.0, TanStack Table 9.3.1, ECharts 6.1.0, Mol* 5.13.1, Vitest 5.0.4, Playwright 1.64.0, ...) |
| B4 | Downloaded Mol* 5.13.1 and read its PDBQT support | a PDBQT reader exists (`format: 'pdbqt'`); element guessed from atom-name columns 13-16; partial charge from columns 71-76; the package also ships a "docking viewer" example app and a prebuilt 5.27 MB `molstar.js` |
| B5 | Fonts: `fonttools` over every subset file of `@fontsource-variable/inter` 5.3.0 and `jetbrains-mono` 5.3.0; over full `inter-ui` 4.1.1 and `jetbrains-mono` 1.0.6 | the fontsource subsets contain none of `≥ ≤ → ↔ ≈ ₅ ₀ ⁻ ✓ ✗ ⌘ ⇧`; full Inter has all except `∼`; JetBrains Mono lacks `⁻` and `↵` |
| B6 | `pyftsubset` of `InterVariable.woff2` with the Ligandry Unicode set | 93,420 bytes, 337 glyphs, axes `opsz` + `wght`, features `tnum zero case cv11 ss01 sups subs frac kern calt` kept; all required glyphs present |
| B7 | Probe Vite build: React 18.3.1, Query, Table 9, Virtual, Router, Radix dialog, motion, cmdk, zustand, zod, a few icons; lazy ECharts (5 chart types, 9 components, canvas); lazy Mol* default UI | shell 585 KB minified / 185 KB gzip; ECharts chunk 692 KB / 230 KB; Mol* chunk 3.5 MB / 985 KB plus 69 KB CSS (16 KB gzip). `useReactTable` no longer exists in Table 9 (build error), `useTable` + `tableFeatures` builds |
| B8 | dataviz `validate_palette.js` on the engine palette, both modes, adjacent and all-pairs, on surfaces `#13161b` and `#ffffff`; one wrong ordering tried first | results in 8.2 |
| B9 | WCAG contrast script over all text, control, link, brand, focus and status pairs | numbers in 8.2 |
| B10 | `app.openapi()` of the current Ligandry app (temporary `LIGANDRY_HOME`, no bytecode written), then `openapi-typescript` | 23 operations, 10 schemas, 1,234-line output in 44 ms; responses untyped; SSE route typed as an empty JSON object |
| B11 | Counted the endpoint catalogue of 11.2 by script | 103 operations: 83 new, 18 changed, 2 existing; by priority 56 P0, 43 P1, 2 P2 |

Not run: any browser against any Ligandry page, any engine, any install, any user session.
