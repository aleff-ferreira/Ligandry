# Ligandry interface proposal: Trust and Transparency

Lens: **trust and transparency**. Scientific correctness first. Every computation is previewed ("exactly what will happen"),
explained and auditable afterwards ("exactly what happened"). Flexibility, protonation, grid, cutoffs, seeds and versions are
visible and controllable. Runs are reproducible records. The design makes silent behaviour impossible, and is still meant to
be a pleasure to use.

Author role: senior product designer and front-end architect. Written 2026-10-13 against the uncommitted working tree of
`/home/aleff/vs/Ligandry`. Nothing in the repository was changed to produce this file. The product is **Ligandry**; no other
name appears in this document.

Owner directives this proposal answers (verbatim):

1. "The interface should be state of the art and user friendly to the point no documentation is necessary. Including the
   installation process (it should also be as modular and compatible as possible considering multiple machine
   configurations, and for now only linux ubuntu)."
2. "VS_UI docked small molecules as rigid bodies - this should never happen; the user must have full control and know what is
   happening."

## 0. How to read this document

### 0.1 Evidence tags

The sibling notes in `docs/design/notes/` carry their own evidence tags. This proposal uses three:

| Tag | Meaning |
|---|---|
| **[ran]** | I executed it in this session: the palette validator, npm registry queries, a throw-away Vite bundle probe, inspection of the installed `molstar` and `@fontsource-variable/*` packages, `openapi-typescript` against the live OpenAPI document, the list of routes in the working tree. Numbers are copied from real output. Appendix B lists every one. |
| **[notes]** | A fact taken from the five research notes. I keep the note's own caveat: when the note says a fact is `[I]` (inferred) or `[U]` (upstream documentation, not run), this document says so too. |
| **[inf]** | My inference or a design hypothesis that nobody has verified. Each one is repeated in section 12 or Appendix B. |

Requirement ids written `R-n` (for example R-4, R-17) are the numbered requirements in `vsui-audit.md` section 7; risk ids written `R1` to `R22` are in section 12.

Words in a design decision ("Decision", "Rule", a wireframe, microcopy) are choices, not claims about the world, and carry no
tag. **Numbers inside wireframes and sample microcopy (for example "FAD x2", "312 waters", "plan a3f9c2", "1,204 ligands") are
illustrative** unless a tag or a source reference is attached; real values come from the server at run time. Microcopy is shown in **bold quotes** or in code blocks and is meant to be shipped as written, after owner review.

### 0.2 Vocabulary used by the interface

The interface avoids jargon on first use and glosses it where it appears. These nouns are fixed:

| Noun | Meaning |
|---|---|
| **Target** | A prepared protein: the file you gave, what Ligandry did to it, and its hash. Reusable. |
| **Library** | A set of ligands that has been read, checked and given stable names. Reusable. |
| **Screen** | One docking or prediction job from idea to results. The API calls it a "run"; the interface says "screen" (the working tree already serves `/screens/new/target`, `tests/test_web_hosting.py`). |
| **Plan** | The server's full, plain-language description of what a screen *will* do. Computed, never typed. |
| **Record** | The sealed Plan plus everything observed while it ran. A screen's identity. |
| **Receipts** | Every claim the Plan made, checked against what the engine reported. |
| **Decision** | A choice only a human can make, stored with the Record (for example "3 ligands are over the AutoDock-GPU limit: skip, shorten, or send elsewhere"). |
| **Free bond** / **frozen bond** | A rotatable bond the engine may turn ("torsion" in the literature) / a bond that could rotate in principle but is held fixed, always with a stated reason. |

### 0.3 Document map

1. Concept and the mechanisms that make documentation unnecessary
2. Information architecture and route map
3. First run and installation
4. The new-screen journey
5. Flexibility transparency and control
6. Run monitoring, results, comparison, exports
7. Components, settings, doctor
8. Design system
9. Accessibility, performance, offline operation, error philosophy
10. Frontend technical architecture
11. Backend endpoints and event types
12. Risks and honest weaknesses

Appendix A: copy deck. Appendix B: what was verified here and what was inferred. Appendix C: delivery order.

---

## 1. Concept and mechanisms

### 1.1 The idea: a glass box

Most docking front ends are black boxes with a progress bar. VS_UI was worse: it was a box that told stories (invented energy
decompositions, "Docking converged" printed whatever the stop reason, ligands silently written rigid with `obabel -xr`;
`vsui-audit.md` F-FLX-1, F-NUM-2, F-RUN-1) [notes, 51 findings]. Ligandry's interface is the opposite: a **glass box**.

> **Nothing happens that you have not seen first. Nothing happened that you cannot open afterwards.**

Three promises, each backed by a mechanism rather than by good intentions:

| When | Promise | Mechanism |
|---|---|---|
| Before | "Here is exactly what will happen." | The **Plan**: computed by the server, rendered as a plain-language **Statement** plus an itemised sheet, with every setting carrying its provenance and every required human choice listed as a **Decision**. Start is disabled until the Plan has no open Decision. |
| During | "Here is what is happening, in the engine's own words." | A live view built from counts the server measured (never constants), structured warnings parsed from engine output, raw logs that are persisted and never rewritten. |
| After | "Here is what happened, and you can check my work." | **Receipts** compare each claim in the Plan with what the engine reported. Every number opens a **provenance popover**. The sealed **Record** reproduces the screen and travels with every export. |

The visual language follows from this: **colour is data** (a hue only ever means an engine or a state, always with a word and
a glyph beside it), monochrome is the brand, and every surface looks like an instrument panel whose readings you can inspect.

### 1.2 Ten laws

These are binding rules for design and code. Each has a test (section 10.9) so that violating one fails CI.

| # | Law | What it prevents (source) |
|---|---|---|
| L1 | **Plan before action.** No control starts work (a screen, an install, a cleanup) without showing a Plan the user can read. Review is a step, not a modal. | Surprise installs, launch buttons that start demos (F-RUN-3, `install-map.md` 1.4) |
| L2 | **No rules in the page.** The browser renders facts that the server computed (limits, audits, defaults, thresholds, estimates). The page contains no engine limit, no scientific threshold, no default value of its own. A lint rule forbids literals like `57`, `256`, `2.0` in UI code for these purposes. | A UI that disagrees with the CLI or the engine; the "32 torsions" brief versus the 57 the installed build accepts (`flexibility.md` 0.5) |
| L3 | **Every value has provenance, and every number opens.** A value is one of `default`, `you`, `preset`, `derived`, `detected`, `managed`, `policy`, and says so. Clicking or focusing a number explains where it came from. | Hidden defaults, invented numbers (F-NUM-1..8, R-5) |
| L4 | **Advanced hides controls, never facts.** Managed and advanced values appear read-only in the Plan. Nothing that affects a result is invisible. | "Smart" hidden behaviour, hard-wired Meeko defaults (`api-map.md` 7.1) |
| L5 | **Decisions, not warnings.** Anything that changes the science and needs a human becomes a Decision with explicit options. It blocks Start. It is stored. A flag cannot be dismissed for good (I13). | The ligand that quietly docked rigid; the 67-torsion peptide that vanished as "no DLG produced" (`api-map.md` 7.2 rows 2 and 4) |
| L6 | **Missing is not zero is not "not applicable".** Every figure renders as one of eight states (section 8.6). A blank cell is a bug. Zero from an engine is a value. | `null` for NaN, blank cells, a real zero overwritten by invented numbers (F-NUM-2, `api-map.md` section 2) |
| L7 | **Say what the engine did, not what we hoped.** Engine output is parsed and quoted, never rewritten. Where the engine does not report a fact, the interface says "not verifiable". | "Docking converged" rewrites (F-RUN-1); GNINA prints no torsion count |
| L8 | **Be honest about how much we know.** Advice and estimates carry an evidence tag (Measured here, Your history, Engine documentation, Estimate). An engine nobody has measured shows "no estimate yet", not a plausible number. | Fabricated time estimates, "0.35 s/run on RTX A4000" constants (F-NUM-8, F-ENV-1) |
| L9 | **Reproducible by default.** Seeds are always concrete and recorded. The Plan is sealed at Start. The same Record can regenerate the screen or a script. | `--seed` defaulting to time and PID, `"AutoDock-GPU v1.5.3"` hard-coded (F-RUN-4) |
| L10 | **The interface only touches what you chose.** No fallbacks that change the target, library or pose silently (R-4); no telemetry; no network call that is not listed in Settings, Privacy; no sudo, ever. | LbTR maps substituted when AutoGrid failed (F-FBK-1), `sudo -n` in the old installer (F-ENV-2) |

### 1.3 The mechanisms that make documentation unnecessary

Documentation exists to answer four questions: *what do I do next, what does this control mean, what will happen if I press
it, and what does this result mean.* Each mechanism below answers one of them inside the interface, at the place the question
arises. None is a tooltip that hides the answer.

| # | Mechanism | What the user sees | It replaces | Specified in |
|---|---|---|---|---|
| M1 | **The Statement** | One always-visible sentence per screen draft, generated from the Plan: "Dock **1,204 ligands** (all flexible: median 7 free bonds, at most 31) into **chain A of 4XYZ**, in a **22.5 × 22.5 × 22.5 Å box** around the ATP site, using **AutoDock-GPU** and **GNINA**. The **protein stays rigid**. Seed **3174426911**. About **41 min** (estimate)." Each underlined phrase is a link to its control. | "Getting started" guides | 4.2 |
| M2 | **Plan sheet** (Review step) | The Plan in future tense, itemised: target, pocket, library funnel, flexibility, engines with exact command lines, versions, seeds, cost. The same component renders the Record in past tense. | Method documentation | 4.8, 6.9 |
| M3 | **Controls explain themselves** | Every Basic control shows label, unit, one-sentence help and a safe default in the row (not in a tooltip). Sliders show the recommended band separately from the hard limit. Generated from engine metadata. | Parameter reference pages | 4.6, 10.5 |
| M4 | **Provenance chips** | A small mark beside every value: hollow dot = default, filled dot = chosen by you, stack = preset, `ƒ` = derived, probe glyph = detected, lock = managed by Ligandry, bookmark = from a saved policy. One click resets to the default. | "What does this default do?" | 8.6 |
| M5 | **Every number opens** | Focus or click on any figure opens a popover: value, unit, source (engine, file, line), formula, uncertainty, what it can and cannot be compared with, which flexibility model produced it. | Equations guide, glossary | 6.6 |
| M6 | **Decision cards with consequence buttons** | Buttons say what they do: "Skip these 3 ligands for AutoDock-GPU", "Dock 1,204 ligands as rigid bodies". Never "OK" or "Continue". | Warnings docs, FAQs | 4.9, 5.8 |
| M7 | **Evidence tags on advice** | Each recommendation or estimate carries one of four tags with text and glyph, and a popover naming what it rests on ("measured 2026-10-13, 31 ligands, RTX 5070 Laptop"). | "How reliable is this tip?" | 8.6 |
| M8 | **Receipts** | After a run: "4,812 claims confirmed, 0 differ, 1,204 not verifiable (GNINA does not report torsions)". Each line is openable. | Trust-me validation sections | 6.7 |
| M9 | **Preview-by-default installs** | The install plan is the dry run: every step with title, reason, size, hosts contacted, what will not be touched. The equivalent `ligandry install --with ...` command is shown and copyable. | Install guides | 3.5 |
| M10 | **Next-step engine instead of a tour** | Home shows the single best next action, derived from system state ("Add a protein", "Install GNINA to use CNN scoring", "Resume the interrupted screen"). No dismissible tooltips, no product tour. | Onboarding docs | 2.5 |
| M11 | **Four-part errors** | What happened, why, what it affects, what to do (with a copy-paste fix and a stable code). Always at the smallest scope: a ligand, an engine, a step. | Troubleshooting pages | 9.4 |
| M12 | **Show the command** | Every engine launch, every install step has "Show command": the exact argument list that will run or ran. | "What flags does it pass?" | 3.5, 4.6, 6.9 |
| M13 | **Honest empty states and a labelled example** | An empty project is empty and says what to do first. "Open the example screen" opens real files through the real parsers, labelled **EXAMPLE** everywhere. | Tutorials | 2.5 |
| M14 | **The URL is the view** | Every filter, sort, column set and selection is in the URL. A visible chip says "3 filters active, 792 of 1,204 hidden" with a clear button. | "How did you get that table?" | 6.4 |
| M15 | **Glossary on first use, inline** | A term (free bond, cluster, CNNscore, exhaustiveness) is expanded once in context with a one-line gloss, then becomes a quiet dotted-underline term whose popover repeats it. Definitions come from engine metadata. | Glossary page | 8.9 |

### 1.4 Control and knowledge, degree of freedom by degree of freedom

Directive 2 says "full control" and "know what is happening". The matrix below lists every scientific degree of freedom the
research notes found, where the user sees it, where the user changes it, and where it is recorded. A row with a gap is a defect.

| Degree of freedom | Seen at | Changed at | Recorded in the Record as | Notes |
|---|---|---|---|---|
| Ligand flexibility mode (flexible / custom / rigid) | Plan Statement, run banner, every result row | Step 5 mode cards | `flexibility.mode`, `ack` | Rigid needs acknowledgement (5.4) |
| Amide, macrocycle, polar-H, symmetric-top, ester rules | Torsion ledger per ligand | Step 5 rule toggles, ledger | `flexibility.rules` | Meeko options mapped 1:1 [notes] |
| Frozen bonds chosen by the user | Ledger, result Flexibility cell | Ledger (click a bond) | `flexibility.freeze[]`, applied vs ignored | A freeze that matched nothing is flagged `FREEZE_NOOP` |
| Over-limit ligands | Decision inbox | Decision card | `decisions[]` | Limits read from the engine build, never typed |
| Supplied PDBQT files | Library table, Decision card | "Dock as is / re-prepare / exclude" | `decisions[]`, `source: supplied` | Closes the `-xr` back door (I7) |
| Starting conformer | Ledger "Conformer" tab | Step 5 | `conformer.method`, `seed` | "Your 3D file, used as is" or "ETKDGv3 seed 42, MMFF94" |
| Ligand protonation / tautomer | Library table, Step 5 note | Not editable (stated) | `protonation: as written` | Ligandry does not predict ligand protonation; the UI says so |
| Receptor chains, waters, hetero groups, altlocs | Receptor report | Step 1 | `target.actions[]`, prepared hash | Each hetero group is a Decision unless it is a known additive |
| Receptor protonation (pH, histidine states) | Receptor report | Step 1 | `target.ph`, `target.his[]` | Added only if the file has no hydrogens |
| Receptor flexibility | Statement, engine card, banner: "The protein is rigid" | Not offered until it works end to end (4.6) | `receptor.flexibility` | Honest "not available yet" card |
| Box centre, size, spacing | Pocket step, Statement, Plan | Step 2 | `box` (Å and points) | Both units always shown |
| Per-engine parameters | Engine card, Plan "effective parameters" | Step 4 | `engines[].params` with provenance | Managed values shown read-only |
| Effort preset, runs, budget | Engine card | Step 4 | preset id plus expanded values | A preset is only a list of values, always displayed |
| Seed, replicates | Engine card, Statement | Step 4 | `seeds[]` (concrete) | Never "random": a number is chosen and recorded |
| Device (GPU) | Engine card, Settings, Devices | Step 4, Settings | device id and name | Index base differences hidden but shown in the command |
| Consensus terms, weights, normalisation | Results, Consensus | Step 4 (default), Results (live) | `consensus` | Normalisation is relative to the run, stated |
| Control ligand and margin | Results header | Step 3 (role), Results | `controls[]`, `margin` | Prepared exactly like the library |
| Ligand subset / filters / pilot sample | Library step, Plan | Step 3 | `selection` incl. random seed | A pilot sample is random with a visible seed, never "the first 50" |
| Tool versions | Plan, Record, Components | Components | `environment` | Pinned in a lock file |

### 1.5 What "no documentation is necessary" means, and how we will know

Not "the interface has no help". It means a first-time user can finish the journey and answer questions about what happened
without leaving the product. Two tests make the claim falsifiable (they are part of the release gate, section 10.9):

1. **Unaided tasks.** Five people who have docked before but never used Ligandry, on a fresh Ubuntu 24.04 machine, with no
   documentation and no moderator hints: install, open the example screen, change the box, run, find the best ligand and
   say why it ranked there. Pass: at least four of five complete every task.
2. **Comprehension probe.** Immediately after a finished screen, without looking back, they answer eight questions: Were the
   ligands flexible? How many free bonds did the biggest one have? Was the protein rigid? Which box size? Which seed? Which
   engine versions? Did anything fail or get skipped, and why? Which scores are comparable with which? Pass: at least 90% of
   answers correct. This measures the thing the owner cares about, "know what is happening", which usability metrics miss.

### 1.6 What we deliberately do not do

No product tours and no dismissible tips. No `alert()`. No toast for anything scientific. No setting that silently changes
because another one changed (it becomes a Decision or a visible derived value). No auto-applied "fix" to chemistry. No
telemetry. No emoji used as icons (they rendered as missing-glyph boxes in VS_UI on Ubuntu, F-UX-1). No claim of validation,
convergence, or "lead" status that the engine output does not contain.

---

## 2. Information architecture and route map

### 2.1 Objects and how they relate

```
 Target (receptor + preparation decisions + hash)
    \                                         Engine ---- Component (installed, verified, versioned)
     +--> Screen DRAFT --(server computes)--> PLAN --(you approve)--> RECORD (sealed) --> RESULTS
    /           ^                              |                           |                |
 Library        |                              +-- Decisions, flags        +-- Receipts     +-- Exports (carry the Record)
 (ligands +     +-- spec: box, engines, flexibility, seeds, consensus, selection
  audit)
```

A **draft** is stored on the server (autosaved on every change), so leaving a step never loses work and the Plan can be
recomputed at any time. Targets and libraries are first-class objects so that two screens can share one prepared target and
one audited library; their hashes appear in the Record.

### 2.2 Shell layout

```
+------+-----------------------------------------------------------------------------------------------------+
| Logo | Breadcrumb: Screens / TR dimer / Results            [Search or run a command  Ctrl K]  [Theme]      |
|      | Status: Server connected . This screen's engines: 2 of 2 ready (tested 3 min ago)  . Seed 3174426911|
+------+-----------------------------------------------------------------------------------------------------+
| Home |                                                                                                     |
| Scr. |   Page content (max width 1280 px; tables and the 3D viewer use the full width)                     |
| Targ.|                                                                                                     |
| Libr.|   [Run banner, persistent while a screen exists: protein rigid . ligands flexible .                 |
| Comp.|    seed . 3 skipped by your choice . plan a3f9c2]                                                   |
| Sett.|                                                                                                     |
+------+-----------------------------------------------------------------------------------------------------+
```

- The left rail is six items with icon **and** label (collapses to icons with accessible names on narrow widths).
- The status line is **per workflow**, not global: it reports only the engines and tools the current screen uses. VS_UI's
  "Partial Setup" pill fired because S4PRED was missing for a user who never touched peptides (F-UX-2); that cannot happen here.
- The **run banner** appears on every page of a screen (live, results, record, export). It states the facts that change how
  a score must be read: flexibility policy, receptor rigidity, seed, skipped or failed counts, plan hash.
- While a screen runs, a compact "Running: 41%, about 12 min left" chip stays in the top bar on every route.

### 2.3 Route map

All routes are client-side with history fallback (the working tree's `SPAFiles` already serves `index.html` for unknown
non-API paths, `ligandry/api/app.py`). Search parameters hold view state (section 6.4).

| Route | Purpose | Main data | Notes |
|---|---|---|---|
| `/setup` | First-run wizard entry (outside the shell) | `/api/preflight`, `/api/install/*` | Reads `#t=` token once (3.4) |
| `/setup/check` | Machine check | preflight checks | Auto-runs |
| `/setup/choose` | Choose goals and components | components, profiles, plan preview | |
| `/setup/review` | Install plan: exactly what will happen | install plan | Copyable CLI equivalent |
| `/setup/install/:installId` | Live install | install events (SSE) | Survives reload and tab close |
| `/setup/done` | Result and next steps | install result | |
| `/` | Home: next step, health, recent screens, queue | system, screens, components | M10 |
| `/targets` | Target list | targets | |
| `/targets/new` | Upload and analyse a protein | receptor analysis | Same component as Step 1 |
| `/targets/:targetId` | Receptor report, preparation diff, pockets, used by | target | |
| `/libraries`, `/libraries/new`, `/libraries/:libraryId` | Ligand libraries, intake funnel, audit | libraries | Same intake component as Step 3 |
| `/screens` | All screens: status, flags, search, tags | screens | Drafts included, marked DRAFT |
| `/screens/new` | Redirects to the last draft's current step, or to `target` | draft | |
| `/screens/new/:step` | `target`, `pocket`, `library`, `engines`, `chemistry`, `review`; `?draft=<id>` | draft + plan | Plan panel on the right |
| `/screens/:id` | Redirects: `live` if active, else `results` | | |
| `/screens/:id/live` | Live run | snapshot + SSE | |
| `/screens/:id/results` | Results explorer; view state in `?q=` | results query, aggregates | |
| `/screens/:id/results/:ligand` | Ligand detail (drawer route) `?engine=&pose=` | ligand detail, poses | Deep-linkable |
| `/screens/:id/compare?with=<id>` | Plan diff, then result comparison | two Records | |
| `/screens/:id/record` | The Record: plan, receipts, environment, commands, observations | record | Printable |
| `/screens/:id/log` | Persisted log | log pages | |
| `/screens/:id/export` | Export dialog as a page | export manifest | |
| `/compare?a=&b=` | Cross-screen comparison | two Records | |
| `/components` | Component manager | components | |
| `/components/:id` | One component: files, version, check, dependents, log | component | |
| `/components/add` | Add or remove components (same wizard engine as `/setup`) | install plan | |
| `/components/doctor` | Diagnose and repair | doctor events | |
| `/settings/appearance`, `/settings/storage`, `/settings/network`, `/settings/devices`, `/settings/policies`, `/settings/privacy`, `/settings/about` | Settings | | 7.4 |
| `/examples` | Example screens, labelled EXAMPLE | samples | |
| `/shortcuts` (also `?`) | Keyboard shortcut sheet | static | |

There is no `/help` route and no documentation link anywhere in the product. The Settings, About page lists versions, licences,
and the citations for the engines that were used (7.4).

### 2.4 Navigation rules

- **Everything is deep-linkable**, including a flag, a ligand, a pose, a receipt, a filter state. Sharing the URL with a
  colleague on the same machine shows them the same view.
- **Leaving a draft never discards it.** Browser back and forward move between steps; the draft is the single source of truth.
- **Unfinished work is surfaced, not nagged**: Home lists "Draft: Pocket step unfinished", "Install interrupted at GNINA 62%",
  "Screen interrupted at 412 of 1,201: Resume".
- **Command palette** (`Ctrl K`, `Cmd K` on Mac) indexes every verb in plain words: "Add a protein", "Start a new screen",
  "Show the command for AutoDock-GPU", "Verify engines", "Open the last screen", "Switch to light theme", "Export CSV of the
  selected rows". It also searches ligand names, flags and Decision ids. It is an accelerator only: every action exists in
  the visible interface.

### 2.5 Home: the next-step engine

Home has four regions. The first is always exactly one primary card, chosen by this ordered rule list (first match wins). The
rules run on the server (`GET /api/home`), not in the page (L2).

| Order | Condition | Primary card |
|---|---|---|
| 1 | Install was interrupted or last install failed | "Finish setting up: GNINA stopped at 62%" with Resume, Details |
| 2 | A screen is running | "AutoDock-GPU is docking: 412 of 1,201, about 28 to 41 min left" with Open |
| 3 | A screen was interrupted (status `running`, not active) | "This screen stopped when the server stopped. Resume skips the 412 finished ligands." |
| 4 | A screen has open Decisions | "Screen 'TR dimer' needs 3 decisions before it can start" |
| 5 | No engine is installed and healthy | "Install an engine" with the recommended set for this machine |
| 6 | No target exists | "Add a protein" plus "Open the example screen" |
| 7 | Otherwise | "Start a new screen" plus the three most recent screens |

The other regions are: **Health** (engines and tools that this machine can run, each with last verified time and a one-click
verify), **Recent screens** (status, flags, record hash), and **Queue** (empty today because runs start immediately; it is
there so the interface needs no redesign when the scheduler arrives, `api-map.md` section 2).

---

## 3. First run and installation

Scope: Ubuntu 20.04, 22.04, 24.04 and WSL2 on Ubuntu, x86_64 first, aarch64 where the manifests allow. Facts below come from
`install-map.md` unless tagged otherwise. The installer today cannot produce a runnable interface: the launcher environment has
no `uvicorn` and the wheel has no `ligandry/web/` (`install-map.md` 1.1) **[notes, ran there]**. The design below assumes those
two packaging defects are fixed first (section 11, item B1) and states what else the backend must grow.

### 3.1 Principles

| # | Principle | Consequence |
|---|---|---|
| I-1 | **No sudo, ever.** Ligandry never calls it and never asks for a password. | System packages are shown as copy-paste blocks with a "Check again" button (3.7.1). |
| I-2 | **Plan first, in full.** Nothing is downloaded before the user has seen every step, size, host and build. | The plan is the dry run (M9). |
| I-3 | **Every byte is accounted for.** | Two sizes per component (download, disk), computed for this machine; free space checked on the prefix, the cache and `tmp` filesystems. |
| I-4 | **Two renderers, one event stream.** The terminal and the browser both render the same structured events. | No state exists in only one of them; either can drive; either can be closed. |
| I-5 | **The job outlives the window.** Installs run detached with a journal. | Closing the tab, the terminal or the laptop lid does not corrupt anything; the next start offers Resume. |
| I-6 | **A component is installed, verified, or not there.** | Each component ends with a smoke test that runs the real thing (for an engine: a tiny real job). A half-installed component is rolled back or resumable, never "installed". |
| I-7 | **Failure is per component, per step.** | One failure never aborts the rest; the user can retry just that step, skip it, or use what already works. |
| I-8 | **Honest about the machine.** Detected values and their sources are shown; nothing is assumed. | "NVIDIA GeForce RTX 5070 Laptop GPU, 8 GB, compute 12.0, from `nvidia-smi`". |
| I-9 | **Everything reversible, and uninstall frees everything.** | Caches live inside the prefix by default (`install-map.md` 7.2), so removing a component or the whole prefix returns the space. User data is separate from software (3.8). |

### 3.2 The journey in one picture

```
 terminal                                   browser
 ------------------------------------       ------------------------------------------------------
 curl ... | sh   (or ./install.sh)
   A. bootstrap  (shell, plain lines)
      fetcher, uv (pinned, sha256),
      Python 3.12, Ligandry wheel
      + web assets
   B. ligandry setup  --------------------> opens http://127.0.0.1:PORT/setup#t=TOKEN
      starts the server on 127.0.0.1         1 Check this computer      (preflight, automatic)
      prints the link, then MIRRORS          2 Choose what to install   (goals, components)
      everything the browser does   <------  3 Review the plan          (exact steps, sizes, hosts)
      [t] take over in the terminal          4 Installing               (live, cancellable, resumable)
      [q] quit (asks)                        5 Verifying                (real smoke tests)
                                             6 Done                     (what works, what does not, next step)
```

### 3.3 The terminal installer

Two phases, because Python does not exist yet in phase A.

**Phase A: bootstrap (POSIX `sh`, about 100 lines, no dependencies beyond the shell and a fetcher).** It does only what must happen
before Python is available, shows plain lines, and respects `NO_COLOR`. It never edits shell profiles or `PATH`.

```
Ligandry setup 0.1.0                                   (nothing is installed until you approve a plan)

Checking this computer
  ok   Ubuntu 24.04.1 on WSL2, x86_64, glibc 2.39
  ok   Can download files (curl). 11 of 12 sites reachable; zenodo.org is down (only DynamicBind needs it)
  ok   444 GB free in /home/aleff/.ligandry (ext4)

Fetching the tools needed to continue
  ok   uv 0.x.y  (39 MB, 43 s)  sha256 verified against the published .sha256 file
  ok   Python 3.12 (system)
  ok   Ligandry 0.1.0 with its web interface -> /home/aleff/.ligandry/envs/launcher
```

If the machine cannot proceed, phase A stops with one actionable message and a distinct exit code (3.7). It checks every
download's exit status; a failed fetch is never masked by a pipe (the old script printed `uv: not found` when astral.sh was
unreachable, `install-map.md` 1.2).

**Phase B: `ligandry setup` (Python, same event renderer as the browser).**

```
Starting the setup page
  -> Open  http://127.0.0.1:8000/setup#t=9f3c...e1    (opened in your browser; this link works once)
  Waiting for you. Everything you choose in the browser is mirrored here.

  [t] continue in this terminal   [l] show log   [q] quit (nothing has been installed yet)
```

After the user approves a plan in the browser, the terminal switches to a mirror of the same events:

```
Installing the plan you approved (7 components, about 6.9 GB to download)           3 of 7
  ok    core                  133 MB   ok
  ok    rdkit-meeko           371 MB   import rdkit ok, meeko 0.8.0 ok
  ...   autodock-gpu          compiling for your GPU (sm_120)   step 4 of 5   3 min 12 s   142 log lines   [l] log
  .     gnina                 waiting (1.96 GB)
  .     cuda-runtime          waiting (3.6 GB)

Closing the browser is fine: setup keeps running. Ctrl-C asks before cancelling.
```

Rules:

- **Flags:** `--yes` (accept the plan), `--profile minimal|docking|full|hpc-worker`, `--with a,b`, `--without c`,
  `--dry-run` (print the plan and exit), `--from components.lock`, `--offline <bundle>`, `--no-browser`, `--json` (NDJSON events
  on stdout for scripts), `--prefix DIR`. They are the same options the web wizard produces; the wizard prints the equivalent
  command (M9) so people learn the CLI by looking.
- **Exit codes:** `0` done; `2` usage; `10` system packages needed; `11` network; `12` disk; `13` unsupported platform;
  `20` finished with failed components; `130` cancelled.
- **Terminal-driven mode (`t`)** is a text-only version of steps 2 and 3 (checklist, plan, `Proceed? [y/N]`) for machines with
  no browser. It reads and writes the same server API, so a later browser visit sees the same state.
- **Headless machines** (no `DISPLAY`, no `WAYLAND_DISPLAY`, not WSL): no browser launch is attempted. The terminal prints
  the link and the tunnel command for the user's own computer:
  `ssh -L 8000:127.0.0.1:8000 user@thishost`, then "open http://127.0.0.1:8000/setup#t=..." in a browser there.
- **Ctrl-C** during installing prints what will be kept and what removed and asks `Cancel setup? [y/N]` (3.7.7). A second
  Ctrl-C within 3 s cancels without asking. Cancelling never leaves a half-installed component.

### 3.4 Hand-over from terminal to browser

1. `ligandry setup` binds `127.0.0.1` only, on the first free port from 8000. If a server for this prefix is already running
   (`<prefix>/run/server.json` holds pid, port), it is reused (idempotent; `ligandry open` re-opens it).
2. It mints a **one-time setup token** (10 minutes) and opens `http://127.0.0.1:PORT/setup#t=<token>`. The token is in the
   URL fragment, so it is never sent to the server in a request line or logged. The page POSTs it to `/api/session`, receives an
   `HttpOnly; SameSite=Strict` cookie, and removes the fragment with `history.replaceState`. Later requests are cookie-authenticated
   and the server checks `Host` and `Origin` against its own address. Reason: any web page in the user's browser can send requests
   to `127.0.0.1`, and the API reads server paths and starts processes **[inf, standard local-server threat model; R-17]**.
3. Browser opening: `xdg-open` on native Linux; on WSL, `wslview` if present, else `explorer.exe <url>`, else `cmd.exe /c start`.
   If all fail, the terminal prints the link and says so ("Could not open a browser. Open this link yourself").
4. The terminal and every browser tab subscribe to the same install event stream (`GET /api/install/{id}/events`), with
   `Last-Event-ID` resume. Opening a second tab is harmless.
5. If the server dies, the browser shows "Lost connection to the Ligandry server at 127.0.0.1:8000. An install in progress
   keeps running in its own process; reopen this page after `ligandry setup`." The install job is its own process group with a
   journal (3.9), so the statement is true.

### 3.5 The web wizard, step by step

The wizard lives outside the app shell (no left rail), with a five-dot progress header and a persistent footer showing the
equivalent CLI command and "Save plan as components.lock".

#### Step 1: Check this computer (automatic, 3 to 5 s)

Runs the preflight checks (P01 to P17, `install-map.md` 6.2), grouped, each with a status word and glyph (never colour alone), the
measured value, its source, and fix actions. The top card summarises the machine in one sentence:

```
+-----------------------------------------------------------------------------------------------+
|  This computer                                                                                |
|  Ubuntu 24.04.1 on WSL2 . 24 CPU threads . 20 GB RAM . 444 GB free at /home/aleff/.ligandry   |
|  NVIDIA GeForce RTX 5070 Laptop GPU . 8 GB (7 GB free) . compute 12.0 (Blackwell)             |
|  Driver supports CUDA 13.1 . Windows hosts the driver, so there is nothing to install here    |
|  [Show how we know]  (nvidia-smi, cudart probe, /etc/os-release, findmnt, df)   [Copy as JSON]|
+-----------------------------------------------------------------------------------------------+
  YOUR COMPUTER      ok  Ubuntu 24.04 (supported)   ok  glibc 2.39   ok  WSL2   ok  RAM 20 GB
  WHERE IT GOES      ok  /home/aleff/.ligandry is writable, ext4, no spaces   ok  444 GB free
  GRAPHICS           ok  NVIDIA GPU found   note  Blackwell: AutoDock-GPU must be compiled for it (3.7.4)
  TOOLS              ok  git   ok  make   ok  g++   note  no conda found: Ligandry will add a private one (18 MB)
  NETWORK            ok  11 of 12 sites reachable   note  zenodo.org not reachable (needed only by DynamicBind)
  [Continue]                                                          [Check again]
```

Behaviours:

- A row is `ok`, `note` (works, with something you should know), `fix` (you can fix it, with commands), or `blocked` (cannot
  work here, with alternatives). Words and glyphs, not colour, carry the status.
- Every check has "How we know" (the command or file read) so a sceptical user can reproduce it.
- **Existing installation.** If `<prefix>/state.json` exists, a card appears first: "Found an existing Ligandry in
  /home/aleff/.ligandry: 7 components, 7.9 GB. We will only **read** it unless you ask for changes. [Verify it] [Choose another
  folder]". Verification runs each component's check and reports. This protects a working install (the owner's real prefix).
- Not Ubuntu: see S04 below. Ubuntu derivatives (`ID_LIKE` contains `ubuntu`) are allowed with a note.

#### Step 2: Choose what to install

Two layers: **goals** (plain words) on top, **components** (exact) below. Goals are views over the manifests' profiles.

```
  What do you want to do with Ligandry?
  ( ) Dock small molecules                         recommended for this computer
      AutoDock-GPU (compiled for your GPU), GNINA, ligand and protein preparation       about 6.9 GB
  ( ) Dock peptides                                adds sequence tools
  ( ) Predict protein-ligand complexes with AI     Boltz-2                                about 6 GB, weights on first use
  ( ) Dock into a moving protein (blind)           DynamicBind     may not run on this GPU generation (untested; details)
  ( ) Everything that works on this computer
  ( ) Just look around with example data           about 40 MB
  ( ) This computer will be a worker for another   (no interface)
  [ Customise components v ]
```

The **component list** (expands from "Customise"): grouped Engines, Preparation, Runtime, Backends, Extras. Each row:

| Field | Content |
|---|---|
| Name and plain line | "GNINA: docking with neural-network scoring" |
| Size | "Download 1.96 GB, on disk 2.0 GB" (two numbers, computed for this machine; today `size_mb` is one static number that is wrong for AutoDock-GPU on Blackwell, 15 versus about 1.5 GB, `install-map.md` 1.8) |
| Compatibility, in words | **Works here**, **Works here, with a note**, **Can't run on this computer** (with "use it on another machine" and the reason). `info` text never demotes a working engine to "caveats" (`api-map.md` 3.2) |
| Needs | "Also installs: CUDA libraries (3.6 GB), because GNINA cannot start without them" with a nested row the user can inspect |
| Prerequisites | "Needs git, make and g++ (all found)" or the missing ones with the fix |
| Time | "a few minutes to compile" or "about 9 min at your measured speed", evidence-tagged |

Dependencies are visible and explained, not silent. Deselecting GNINA offers to drop the CUDA libraries if nothing else needs
them. Conditional dependencies (CUDA runtime unless Blackwell) are resolved by the server and the reason is printed.

#### Step 3: Review the plan (exactly what will happen)

```
  Install plan                                           7 components . download 6.9 GB . disk 8.2 GB (peak 10.1 GB)
  Takes about 40 to 55 min at your measured speed 3 MB/s (estimate)       [Show equivalent command]  [Save plan as file]
  1  core                      Python environment for the server                 133 MB       Show steps v
  2  rdkit-meeko               Prepares ligands and the protein                  371 MB       Show steps v
  ...
  5  autodock-gpu  (compile)   Builds AutoDock-GPU for your GPU (compute 12.0)   69 MB + 1.5 GB build tools
       a  Create build environment (conda-forge: CUDA 12.9 compiler, 1.5 GB)     Why: the prebuilt program stops at compute 9.0
       b  Download AutoDock-GPU v1.6 source (GitHub)
       c  Compile with 8 of 24 threads (limited by 20 GB RAM)                    Why: each compile job needs about 2 GB
       d  Install and run a 2-second test docking
  Sites contacted: github.com, release-assets.githubusercontent.com, pypi.org, files.pythonhosted.org, conda.anaconda.org  [Why each]
  Will not touch: system files, your shell profile or PATH, other Python or conda environments, your GPU driver, sudo.
  [x] Add a `ligandry` command to ~/.local/bin (a link; nothing else)
  [ Install 7 components ]
```

- Every step has a `title` and a `why` from the manifest (a new required manifest field, 3.10).
- "Sites contacted" lists hosts with purpose; clicking opens a one-line reason ("downloads PyTorch wheels"). A user behind a
  strict firewall can see in advance what to allow.
- The compile row states the hard facts the user would otherwise discover late: it takes a few minutes; the result runs only on
  this GPU generation; it is bound to this operating system's libraries and must not be copied to another machine; the
  1.5 GB build environment must stay (`install-map.md` 1.10, 3.2 row 10).
- Prerequisite blocks that need root appear here, above the install button, and disable it until resolved (3.7.1).
- Size and time are ranges with an evidence tag. Network speed is **measured** in step 1 (a short ranged download from the
  nearest required host), and shown as "your measured speed". At 60 KB/s the plan says "GNINA alone would take about 9 hours.
  [Choose a smaller set] [Use an offline bundle] [Continue anyway]" (`install-map.md` 1.5 measured 60 KB/s on this host).

#### Step 4: Installing

```
  Installing                                                       3 of 7 components . 41% by size (estimate)
  ok    core                    done in 18 s
  ok    rdkit-meeko             done in 41 s     [Details]
  ...   autodock-gpu            step c of d: compiling                3 min 12 s . 142 log lines . no data yet for time left
          [Show command] [Show log tail]    heartbeat: last output 2 s ago
  ...   gnina                   downloading 1.2 / 1.96 GB   3.1 MB/s   about 4 min left   (attempt 1 of 5)
  .     cuda-runtime            waiting
  [ Cancel after this component ]   [ Cancel now ]     You can close this tab. Setup keeps running and this page picks up where it left off.
```

- **Determinate progress where bytes are known** (downloads, uv package lines, micromamba package sizes from `--dry-run --json`);
  **indeterminate with elapsed time and a heartbeat** for builds. A build's time is "remembered from the last build on this
  machine" when available, otherwise "no estimate yet". Never a fake percentage (`install-map.md` 6.4).
- **Stall detection:** no bytes or output for 45 s shows "No data for 45 s. Still trying (attempt 2 of 5, next retry in 8 s)".
  Retries are visible; downloads resume with HTTP Range from a persistent `.part` cache.
- **Cancel** semantics are written in the button's confirm dialog (3.7.7).
- The log is persisted; "Show log tail" shows the last 40 lines; "Open full log" downloads it. Secrets (tokens, proxy
  credentials) are redacted.

#### Step 5: Verifying

Each component ends with a **real** test, shown as it runs:

```
  Checking that things actually work
  ok   AutoDock-GPU v1.6   started, initialised the GPU, docked a 4-atom test molecule in 1.2 s
  ok   GNINA 1.3.3         started, loaded CUDA and cuDNN libraries, scored a test pose
  ok   RDKit, Meeko        imported, prepared a test molecule (3 free bonds)
  ok   AutoGrid4           built a 5-point grid
```

This closes the gap where `doctor` printed a green check for a glibc loader error and never initialised CUDA
(`install-map.md` 1.7). A component whose test fails is shown as **Installed but not working** with the decoded reason
(3.7.8), never as "installed".

#### Step 6: Done

A summary that is truthful about partial outcomes: "6 of 7 ready. GNINA could not be installed (3.7.8). You can already dock with
AutoDock-GPU." Primary action: **Open the example screen** (a real, small screen on real files, labelled EXAMPLE). Secondary:
"Start a new screen", "Add more later (Components)". Also: where the `ligandry` command is, the install log path, and the
`components.lock` that reproduces this installation.

### 3.6 Catalogue of states

Every row has a stable id used by tests (section 10.9). "Detection" names the preflight check or error code (`install-map.md` 5,
6.2). All copy is final-draft.

| Id | Situation | Detection | What the user sees | What the installer does |
|---|---|---|---|---|
| S00 | Happy path | all checks `ok` | Steps 1 to 6 as above | Runs the plan |
| S01 | Existing installation | `state.json` present | "Found an existing Ligandry ... we will only read it" | Read-only verify; changes only on request |
| S02 | System packages missing | P13, P12 | Copy-paste block with "Check again" (3.7.1) | Waits; never calls sudo |
| S03 | No curl, wget, or Python | P07 (terminal) | Phase A stops: "This computer cannot download files yet" + the exact apt line; exit 10 | Offers the offline bundle path |
| S04 | Not Ubuntu | P01 | "Ligandry's installer supports Ubuntu 20.04, 22.04 and 24.04 for now. We found Fedora 40." Blocks components; offers "Copy diagnostics" | Refuses; derivatives of Ubuntu continue with a note |
| S05 | Ubuntu 20.04 (glibc 2.31) | P02 | "Supported with limits": GNINA is unavailable because it needs glibc 2.35 and this system has 2.31 | Removes GNINA from the plan with the reason; offers other machine / container |
| S06 | WSL1 | P03 | "GPU programs cannot run in WSL1. Upgrade to WSL2: `wsl --set-version Ubuntu 2` in Windows PowerShell" | Disables GPU components |
| S07 | WSL2 without GPU passthrough | `nvidia-smi` absent on WSL | "No GPU is visible to WSL. Update the Windows NVIDIA driver, then run `wsl --update` in PowerShell, then restart WSL" | Re-checks on demand; does not install a Linux driver |
| S08 | No GPU (native) | P14 negative | 3.7.2 | CPU-capable set only |
| S09 | `nvidia-smi` present but failing | P14 stderr | "The NVIDIA driver is installed but not working: Driver/library version mismatch. Restart this computer, then check again." Shows stderr verbatim | Blocks GPU components (never silently falls back to CPU, `install-map.md` row 15) |
| S10 | Driver too old for the component's CUDA | P14 cudart probe | 3.7.3 | Offers the CUDA 11 AutoDock-GPU build or a driver update |
| S11 | Blackwell (compute 10 or 12) | P14 | 3.7.4 | Source build for exactly the installed GPUs |
| S12 | GPU older than any shipped kernel (compute below 5.0) | P14 | "This GPU is too old for the CUDA programs." | Blocks CUDA components |
| S13 | Mixed GPU generations | P14 | A table of GPUs; "Choose which GPUs Ligandry may use"; build for the chosen set | Multi-target build is untested **[notes]**, shown as "not tried before" |
| S14 | aarch64 | P01 | x86_64-only components shown as "Can't run on this computer" and removed from the plan | Uses OpenCL asset; no CUDA build path yet **[notes]** |
| S15 | Low RAM | P06 | "20 GB RAM. Compiling will use 8 threads, not 24" or "Boltz-2 needs more memory than this computer has" | Caps `-j` by RAM (about 2 GB per job **[inf]**) |
| S16 | Low disk | P05 | 3.7.6 | Blocks, suggests smaller set or another folder |
| S17 | Prefix on `/mnt/c`, NFS, exFAT | P04 | "This folder is on a Windows drive. Programs are slower and some will not run. Choose a folder inside Linux." | Refuses `drvfs/9p/ntfs/nfs/cifs` without an explicit override |
| S18 | Prefix path has spaces or non-ASCII | P04 | "Folder names with spaces break some tools. Pick another." | Refuses |
| S19 | No internet at all | P08 | 3.7.5 | Offers offline bundle |
| S20 | Some hosts blocked, proxy or TLS inspection | P08 | "We reach 3 of 12 sites. If your network uses a proxy, set it here." Opens the Network panel (proxy, CA file, mirrors, test button) | Applies the same settings to every subprocess |
| S21 | GitHub rate limit | P09 | "GitHub allows 60 requests per hour without a token; 0 left until 15:40." Optional token field | Uses direct release URLs (no API) by default, so this is rare |
| S22 | One host down mid-install (Zenodo 504) | step error | "DynamicBind's model files are on zenodo.org, which is down right now. Everything before this step is kept. [Retry this step] [Skip DynamicBind]" | Keeps finished steps and the download cache; rolls back only corrupt results |
| S23 | Slow network | measured speed | "At 60 KB/s GNINA would take about 9 hours" with alternatives | Resumable downloads, pause and resume later |
| S24 | Offline bundle | user chooses a file | "Verified 14 files against checksums" then installs from it | `--no-index --find-links`, local channel |
| S25 | No conda | P11 | "Adding a private package manager (micromamba, 18 MB). Your own conda is left alone." | Always `--override-channels -c conda-forge` |
| S26 | No git | P12 | Note, not a blocker: "git is missing. We will download source archives instead." | Pinned tarball with sha256 |
| S27 | No compiler | P12 | Note: "No system compiler. We will use one from conda-forge." | Conda compilers with `-ccbin` **[inf]** |
| S28 | User cancels | Cancel | 3.7.7 | Stops the process group, rolls back the in-flight component, keeps finished ones and the cache |
| S29 | A component fails | step error | 3.7.8 | Others continue; Retry step, Skip, Show log, Copy diagnostics |
| S30 | Build failure | `E_BUILD_FAILED` | Last 40 lines plus the full log path; "This usually means a missing compiler or too little memory" only if the log says so | Keeps the log; offers retry |
| S31 | Checksum mismatch | `E_CHECKSUM_MISMATCH` | "The file we downloaded does not match its published checksum. It was deleted. [Retry]" | Deletes and re-downloads once, then stops |
| S32 | Interrupted (power loss, terminal closed) | journal at next start | Home and `/setup`: "Install interrupted at GNINA 62%. [Resume] [Remove partial files]" | Resumes from the journal |
| S33 | Another install is running | lock held | "Another install (started 12:31) is running. [Watch it]" | Prefix lock with pid and id |
| S34 | `state.json` corrupt | `E_STATE_CORRUPT` | "The list of installed components is damaged. We restored the last good copy" or rebuilt it from files | Atomic writes, `.bak` |
| S35 | Installed but cannot start (glibc, missing library) | smoke test | 3.7.8, with the decoded loader message and the apt package that provides the library | Marks component **Installed but not working** |
| S36 | Reboot required | driver changes | "Restart this computer, then open Ligandry again; setup will resume" | Journal persists |
| S37 | Running as root | uid 0 | "Setup was started as root. Run it as your normal user so files belong to you." | Warns; continues only with confirmation |
| S38 | Browser cannot reach the server | terminal-only | The terminal prints link, tunnel command, port-in-use fallback | Tries the next free port |
| S39 | Another prefix with user data | `libraries/`, `runs/` present | "This folder also holds your screens and libraries. We will never delete them during repair or uninstall." | Software and data are separated (3.8) |

### 3.7 The required edge states in full

Wireframes use ASCII; the production components are `PrereqBlock`, `StateCard`, `CommandPreview` (section 8.9).

#### 3.7.1 Missing prerequisites (copy-paste commands)

```
+---------------------------------------------------------------------------------------------+
| Two small system packages are missing                                    needs administrator|
| Ligandry never uses sudo. Run this in a terminal, then press Check again.                   |
|                                                                                             |
|   sudo apt-get update                                                          [Copy]       |
|   sudo apt-get install -y --no-install-recommends libgomp1 libx11-6 libxext6 libxrender1    |
|                                                                                             |
| Needed by:  libgomp1 -> AutoDock-GPU        libx11-6, libxext6, libxrender1 -> RDKit        |
| Not comfortable with sudo? [Leave out AutoDock-GPU and RDKit]  (you will not be able to     |
| prepare ligands or dock on this computer)                                                   |
| [Check again]                                                                               |
+---------------------------------------------------------------------------------------------+
```

- Blocks shown only for what the selected plan needs: base libraries; `git build-essential` only when a component builds or
  clones; OpenCL packages only for OpenCL components; the NVIDIA driver block only on native Linux, never on WSL
  (`install-map.md` section 4). Package names come from the manifest (`apt = [...]` per component, 3.10), verified with
  `apt-cache policy` on 24.04 **[notes]**.
- "Check again" re-runs only the relevant checks (`POST /api/preflight/recheck`), so the user's fix is acknowledged within a
  second.
- Where a root-free alternative exists, it is offered as a second option with its cost ("or we can download a private copy of
  libgomp from conda-forge, 3 MB, no sudo").

#### 3.7.2 No GPU

```
+--------------------------------------------------------------------------------------------+
| No NVIDIA GPU was found                                                                    |
| We looked: nvidia-smi is not installed. No OpenCL device is visible either.                |
| Docking on a CPU works but is far slower (GNINA measured 93 s instead of 3 to 4 s per      |
| ligand with 24 CPU threads, same ligand and box).                                          |
|                                                                                            |
|  ( ) Prepare ligands and proteins here, dock on another computer       recommended         |
|       Installs RDKit, Meeko, AutoGrid4 (about 0.5 GB). Export a script for the GPU machine,|
|       or install Ligandry there with:  ligandry install --profile hpc-worker               |
|  ( ) Also install CPU docking (AutoDock-GPU OpenCL build)         needs an OpenCL driver:  |
|       sudo apt-get install -y ocl-icd-libopencl1 pocl-opencl-icd         [Copy]            |
|  ( ) Only look around with example data                                                    |
| GNINA is not offered: it needs 3.6 GB of CUDA libraries even to start, and CNN scoring is  |
| much slower without a GPU.                                                                 |
+--------------------------------------------------------------------------------------------+
```

Honest limits: running a screen on a remote machine from this interface is **not** implemented (`api-map.md` G15, `_launch` never
passes a backend), so the card does not promise it; it offers script export, which exists for AutoDock-GPU. The 93 s versus 3 to
4 s figure is measured on this host with the GPU forced off **[notes, ran there]**. CPU OpenCL (pocl) docking has not been run
by anyone **[notes]**, which the card says: "CPU OpenCL docking has not been tested yet".

#### 3.7.3 Old driver

```
+-------------------------------------------------------------------------------------------+
| Your NVIDIA driver is too old for this program                                            |
| Your driver supports CUDA 11.4. GNINA needs 12.8; the CUDA 12 build of AutoDock-GPU needs |
| 12.0 (each number is the component's declared minimum).                                   |
| How we know: ctypes call to cudaDriverGetVersion (the same check the programs make).      |
|                                                                                           |
|  Option A  Update the driver, then restart.                                               |
|     Native Ubuntu:   sudo apt-get install -y nvidia-driver-580     [Copy]  then reboot    |
|     WSL2:            update the NVIDIA driver in Windows, then in PowerShell: wsl --update|
|  Option B  Use the older CUDA 11 build of AutoDock-GPU now (works with your driver).      |
|     GNINA stays unavailable until the driver is updated.                                  |
| [Check again after updating]                                                              |
+-------------------------------------------------------------------------------------------+
```

The test is "driver-supported CUDA version is at least the component's declared minimum" using `cudaDriverGetVersion` through the
`cuda-runtime` wheel (13.1 on this host **[notes, ran there]**), not a table of driver numbers. The manifest declares
`cuda_min` per component. The notes' minimum-driver figures (525 / 570 / 575 / 580) are **[inf]** and must be verified before
being printed; the first release shows only the CUDA-version comparison, which is measured on the user's machine. The CUDA 11
AutoDock-GPU asset exists (11.6 MB, kernels sm_50 to sm_86) **[notes, ran there]**.

#### 3.7.4 Blackwell: building AutoDock-GPU for this GPU

```
+------------------------------------------------------------------------------------------+
| AutoDock-GPU must be built for your graphics card                                        |
| Your GPU (RTX 5070 Laptop, compute 12.0) is newer than the ready-made program, which only|
| contains code up to compute 9.0. We compile it for exactly your GPU.                     |
|                                                                                          |
|   Compile for:  RTX 5070 Laptop GPU (sm_120)                                             |
|   Needs:        1.5 GB of build tools (kept, the program links to them) . git, make, g++ |
|                 found                                                                    |
|   Takes:        a few minutes with 8 of 24 threads (limited by 20 GB RAM)                |
|   Good to know: the result runs only on this GPU generation and must not be copied to    |
|                 another computer. If you replace the GPU, press Rebuild in Components.   |
| [Install with the build]   [Choose another engine]                                       |
+------------------------------------------------------------------------------------------+
```

This path is the one that works on the owner's host **[notes, ran there]** (compiled with CUDA 12.9, `TARGETS=120`). "A few
minutes" is the manifest's wording; the first build on a machine stores its duration and later plans quote it as "about N min
(measured on your last build)".

#### 3.7.5 No internet

```
+------------------------------------------------------------------------------------------------+
| This computer cannot reach the internet                                                        |
| We tried 12 sites; none answered (DNS lookup failed for github.com).                           |
|  If you use a proxy:   [Set proxy and certificates]                                            |
|  If this is an offline computer, install from a bundle made on a connected one:                |
|     on the connected machine:  ligandry bundle --with gnina,autodock-gpu,rdkit-meeko           |
|                                   --for ubuntu-24.04-x86_64 -o ligandry-bundle.tar.xz          |
|     here:                       [Choose bundle file...]   or  ligandry install --offline <file>|
| [Try again]                                                                                    |
+------------------------------------------------------------------------------------------------+
```

Notes: the bundle contains pinned `uv`, `micromamba`, a Python 3.12 archive, wheelhouse, conda packages, release assets, source
tarballs, weights and a checksum manifest, as `.tar.xz` because Python's `tarfile` has no zstd before 3.14 **[notes]**. A GPU-bound
build (sm_120) cannot be bundled; a bundle holds source and builder for the stated target (`install-map.md` 7.6). Features that
need internet later (fetch by PDB id, the Boltz-2 MSA server) are shown with a "needs internet" glyph and disabled with the reason.

#### 3.7.6 Low disk

```
+----------------------------------------------------------------------------------------------------+
| Not enough free space                                                                              |
| This plan needs 8.2 GB (10.1 GB while installing). /home has 5.1 GB free.                          |
|   [########################....................]  what takes space: GNINA 2.0 . CUDA libs 3.6 . ...|
|  Options:                                                                                          |
|   . Install a smaller set: without GNINA and CUDA libraries it needs 2.6 GB    [Apply]             |
|   . Install somewhere else:  [Choose folder...]   (we check the disk and file system)              |
|   . Free space: Ligandry cannot clean other programs' caches. Yours: uv 4.1 GB, pip 2.7 GB,        |
|     conda 3.8 GB (not ours; shown so you can decide).                                              |
| [Check again]                                                                                      |
+----------------------------------------------------------------------------------------------------+
```

The check repeats for the cache and temp filesystems and keeps a 10 to 15 percent margin (`install-map.md` 8.2). The
installer never offers to delete caches it did not create.

#### 3.7.7 The user cancels

Dialog text (the same in terminal and browser):

> **Cancel setup?**
> Finished and verified: core, rdkit-meeko, autogrid4. These stay.
> In progress: GNINA (62% of 1.96 GB). It will be removed. The part already downloaded is kept so resuming is quick.
> Not started: cuda-runtime, autodock-gpu.
> [Keep installing] **[Cancel and remove GNINA's partial files]**

Afterwards the page says **Setup was cancelled. Nothing is half-installed.** with [Resume] and [Remove what was installed]
([Leave it as it is] closes). "Cancel after this component" lets the current step finish, then stops cleanly. The terminal exits `130`.
A killed process (power loss) leaves the journal, so the next start offers Resume (S32).

#### 3.7.8 Partial failure and repair

```
+----------------------------------------------------------------------------------------------+
| 6 of 7 ready. GNINA could not be installed.                                                  |
|  ok   AutoDock-GPU . RDKit and Meeko . AutoGrid4 . Open Babel . CUDA libraries . Core        |
|  fail GNINA   Step 2 of 3: download          E_NET_UNREACHABLE                               |
|        Why:   github.com stopped answering after 1.2 GB (connection reset, 5 attempts).      |
|        Effect: you cannot use CNN scoring yet. AutoDock-GPU works and you can start a screen.|
|        Fix:    [Retry this step]  (resumes from 1.2 GB)   [Skip GNINA]   [Show log]          |
|        [Copy diagnostics]  shows exactly what will be copied before you copy it.             |
+----------------------------------------------------------------------------------------------+
```

- **Retry this step** re-runs only the failed step with the cache intact. Rollback happens only for corrupt or incompatible results,
  never for transient network failures (`install-map.md` S22, 5).
- **Installed but not working** (S35) example: "GNINA was installed but cannot start. It needs libcudnn.so.9, provided by the
  CUDA libraries component. [Install CUDA libraries]" or, for glibc: "GNINA needs glibc 2.35; this system has 2.31. It cannot work
  on Ubuntu 20.04. [Remove GNINA] [Use it on another computer]". This decoding broadens `runtime.probe`, which today reports a
  glibc loader error as healthy (`install-map.md` 1.7).
- **Repair** is the same machinery: Components, Doctor re-runs each component's check; failed ones show decoded reasons; "Repair"
  re-runs only the failing steps; if the cause is the environment, the card says "Reinstalling will not fix this" (7.3).
- **Diagnostics** are never sent anywhere. "Copy diagnostics" opens a preview of the exact text (host summary, check results,
  failing step, log tail; no paths outside the prefix, no username unless the user ticks it).

### 3.8 Software and data are separate

`get_home()` is today both the install prefix and the data directory (`api-map.md` 9.1). Repair or relocation of the prefix can
destroy screens, and a read-only shared prefix cannot hold user data. Decision: the wizard shows **two folders** (software,
`~/.ligandry`; data, default `~/.local/share/ligandry` or a path the user picks) and the backend gains `LIGANDRY_DATA`
(section 11, B3). Repair and uninstall never touch the data folder; "Remove Ligandry completely" lists the data folder and requires
a separate confirmation naming how many screens and ligands it holds.

### 3.9 What the installer must record

For the Record (6.9) and for repair: per component `version`, `source url`, `sha256`, `installed_at`, `prefix path`, host
fingerprint (glibc, arch, driver, compute capability), `duration`, last `check` result and time. `state.json` is written
atomically (temp file, fsync, rename) with a `.bak` copy. The journal `<prefix>/.install/<id>.jsonl` holds every event. The
lock `<prefix>/.install.lock` holds pid and id. All from `install-map.md` 6.5.

### 3.10 What each manifest must provide (so the wizard can be generic)

| Field | Used for |
|---|---|
| `title`, `why` on every step | Plan step list (M9); "no documentation" for installs |
| `download_mb`, `disk_mb` (static default; computed at plan time when possible) | Honest sizes (I-3) |
| `apt = ["libgomp1", ...]` and `needs_tools = ["git", "make", "g++"]` | Copy-paste blocks (3.7.1), per-component preflight |
| `min_glibc`, `cuda_min`, `gpu_min_cc`, `arch`, `os_versions` | Compatibility in words, S05, S10, S12 |
| `sha256` or digest source | Verification |
| `check = [...]` and `smoke = [...]` | Step 5 and Doctor; a tiny real job for engines |
| `pin` (tag or commit) | Reproducibility; no floating `HEAD` for git clones (3 of 4 today) |
| `info` separate from `caveat` | A working engine never reads "caveats" |
| `build_hint` (previous durations) | Time estimates |

Backend work for all of this is itemised in section 11.

---

## 4. The new-screen journey

Six steps: **Target, Pocket, Library, Engines, Flexibility and chemistry, Review.** After the first pass the steps are not
strictly linear: any step whose prerequisites are met can be opened from the rail. The right-hand **Plan panel** is on every
step, so the effect of every choice is visible where it is made.

### 4.1 Layout and behaviour common to all steps

```
+--------------+----------------------------------------------------------+------------------------------+
| STEPS        | Which protein are you docking into?                      | THE PLAN (live)              |
| 1 Target   ok| step content: controls, tables, viewer                   | Dock 1,204 ligands ... (M1)  |
| 2 Pocket   ok|                                                          | Decisions (2)                |
| 3 Library  ok|                                                          |   . 3 ligands over the limit |
| 4 Engines  ..|                                                          |   . Rigid needs your OK      |
| 5 Flexib.  !!|                                                          | Cost  41 min est . 1.2 GB    |
| 6 Review lock|                                                          | Engines ready: 2 of 2        |
| Draft saved  |                                                          | [ Review > ]                 |
| 12:41        |                                                          |                              |
+--------------+----------------------------------------------------------+------------------------------+
```

- **Step states**, always glyph plus word in the accessible name: `not started`, `in progress`, `complete`, `needs a decision`
  (triangle), `locked` (a prerequisite is missing, with the reason on hover and in the accessible description).
- **The draft is saved on the server after every change** (debounced 400 ms): "Draft saved 12:41". A failed save is shown
  next to the title ("Not saved: server unreachable. Your last change is kept in this tab") and retried visibly.
- **Plan recomputation**: each change patches the draft, the server returns a fresh Plan (debounced 300 ms). Only the affected
  clauses and panel items show a skeleton and "Updating", never the whole page. If the Plan takes more than 1.5 s the panel
  shows what is being computed ("Auditing ligand 412 of 1,204"). Controls never freeze.
- **Validation is server-side and local-feeling.** The Plan returns `issues[]` with `severity` (`info`, `warn`, `block`), `scope`
  (field path, ligand, engine), message parts, evidence tag, and `fixes[]` (a patch the user can apply with one click). The step
  renders them under the field concerned; the Plan panel lists the blocking ones. Client-side validation is limited to parsing
  (is this a number).
- **Provenance chips** (M4) appear on every setting; "Reset to default" is one click; the chip text reads "default", "set by
  you", "preset Balanced", "derived", "detected", "managed", "your policy 'Triage'".
- **Basic, Advanced, Managed.** Basic is visible. Advanced is a disclosure *below the Basic controls of the same group*, and
  counts what it hides ("Advanced (3 changed)"). Managed values are always listed read-only under "Ligandry sets these" so L4
  holds.

### 4.2 The Statement

The Statement is a sentence the server builds from the Plan as a list of **clauses**, each a list of text and slot parts
(section 11.3). The page styles and links the slots; the copy lives in one place (the server), so the Plan sheet, the Record,
the HTML report and the CLI print the same sentence.

> Dock **1,204 ligands** (all flexible: median **7** free bonds, at most **31**; none rigid) into **chain A of 4XYZ**,
> a **22.5 × 22.5 × 22.5 Å** box centred on the bound ATP, using **AutoDock-GPU** (20 runs each) and **GNINA**
> (exhaustiveness 8). **The protein stays rigid.** Ligands keep the charge state in your file. Random seed **3174426911**,
> one replicate. About **41 min** on this computer (estimate, from 31 measured ligands).

Underline styles carry the status of each clause (and the accessible description repeats it in words): dotted = default, solid
= chosen by you, wavy with a triangle = a Decision is open. Clicking a slot scrolls to and focuses its control. The Statement
is what you read aloud to a colleague; it is also the first line of every export.

### 4.3 Step 1: Target (the protein)

**Headline:** "Which protein are you docking into?"

**Sources** (tabs): *Upload a file* (drop zone: "Drop a .pdb, .cif or .pdbqt file here, or choose one. The file stays on this
computer."), *Download by PDB code* (field "4 characters, for example 1UBQ"; disabled with the reason "needs internet" when
the network check failed), *Use a saved target*, *Use the example* (labelled EXAMPLE).

**After the file arrives** the server analyses it (`POST /api/receptors`, worker in the `rdkit-meeko` environment using gemmi) and
the page shows the **Receptor report**: what is in the file, and one decision per thing that needs a human.

```
  4XYZ.pdb   14,938 atoms . 2 protein chains . sha256 9be2...  . prepared target not yet built
  +-- Chains --------------------------------------------------------------------------------+
  |  [x] A  491 residues  protein      [x] B  491 residues  protein                            |
  |  Boltz-2 models one chain only: choose  (o) A  ( ) B   (shown only when Boltz-2 is selected)|
  +-- Water, ligands, cofactors -------------------------------------------------------------+
  |  Water        312 molecules      (o) Remove  ( ) Keep                         default      |
  |  GOL, SO4     3 + 1 additives    (o) Remove  ( ) Keep   "common crystallisation additives" |
  |  FAD  x2      cofactor?          ( ) Keep as part of the protein  ( ) Remove   NEEDS YOU   |
  |  NDP  x2      cofactor?          ( ) Keep as part of the protein  ( ) Remove   NEEDS YOU   |
  +-- Hydrogens and charges -----------------------------------------------------------------+
  |  Hydrogens found in your file: kept as they are (7,464 of 14,938 atoms).                   |
  |  [If none: Ligandry adds them at pH [7.4] (PDB2PQR and PROPKA). Recommended 6.0 to 8.0.]   |
  |  Histidine states: from your file (HID/HIE/HIP)  [Show 12]     Charges: Gasteiger (managed) |
  +-- Other things we noticed ----------------------------------------------------------------+
  |  Alternate locations: 14 residues (using A)   Missing residues: 2 gaps (none near ...)     |
  |  Non-standard residues: MSE x4 (treated as methionine?)  [Decide]                           |
  +-----------------------------------------------------------------------------------------+
```

Rules:

- **No silent decisions about hetero groups.** Water and a built-in list of common crystallisation additives (glycerol,
  sulfate, ethylene glycol, and similar) default to *Remove* and say why. Any other hetero group is a **Decision**: the Plan
  blocks until the user chooses Keep or Remove, because a cofactor can shape the pocket and DynamicBind deletes small molecules
  anyway (`engine-params.md` 2.1, 3.5; the sample receptor has none, so the pipeline has never been exercised on one **[notes]**).
  The role label ("cofactor?", "ion", "additive") comes from a bundled lookup and is tagged **guess** when the group is not in it.
- The report states **what each selected engine will do** with each choice ("DynamicBind removes waters and small molecules
  itself, including FAD, so those will not be in its pocket").
- **Prepared target card** (after the first Plan computes): "What we changed: removed 312 waters and 4 additives; kept
  FAD x2, NDP x2; kept your hydrogens. Prepared protein sha256 c41a...". A "View what changed" toggle in the viewer shows removed
  atoms in red outline. This is the answer to F-RCP-3 (opaque preparation).
- **Receptor flexibility** shows as a read-only line: "**The protein is rigid** for AutoDock-GPU, Vina-GPU and GNINA. Flexible
  side chains are **not available yet**: they do not work end to end today (`engine-params.md` section 5, item 12), and we will
  not show a control that cannot deliver." The card appears only when the capability flag `receptor.flexible_residues` from the
  engine description is false. When it becomes true, a residue picker (with the maps built from the rigid part only, plus the
  residue torsions added to the ligand's torsion budget) replaces it. This is the honest alternative to a disabled picker.

**Validation (Step 1):** unsupported file type (422 from the server, shown as "That file is not a protein structure we can read:
it has no ATOM records", never a stack trace); no protein chain; more than one model (choose model, default 1); atoms with
zero occupancy; hydrogens below 20% of atoms (`prep/receptor.py` rule, so "Hydrogens will be added") **[notes]**.

### 4.4 Step 2: Pocket (where to look), with the 3D box

**Headline:** "Where on the protein should ligands be searched for?"

Left: a Mol* viewport (lazy-loaded, 3.5 MB; section 9.4). Right: the **Box panel**. The numeric fields are the primary control
and are complete without the viewer (so the step is fully usable by keyboard and screen reader and without WebGL); the 3D
gizmo is an enhancement.

```
  How should we place the box?
  ( ) Around a ligand already in the structure   [ATP x1 (chain A) v]        padding [4.0] Å
  ( ) Around residues you pick                   [A:HIS461, B:GLU466, ... ]  padding [4.0] Å
  ( ) Detect pockets                             needs the pocket finder  [Add it to Components]
  ( ) Type the numbers
  ( ) Whole protein (blind docking)              slow; read the note below
  Box                                    Å                         grid points (spacing 0.375 Å)
    centre   x [ 58.99 ]  y [ 58.47 ]  z [ 49.19 ]
    size     x [ 30.00 ]  y [ 26.25 ]  z [ 26.25 ]      80 x 70 x 70 intervals = 81 x 71 x 71 points   volume 20,672 Å3
  Grid spacing 0.375 Å  (Advanced)      Snapped from 30.2 to 30.0 Å: sizes are multiples of 2 spacings.
  Checks   ok Contains the reference ligand with 4.2 Å to spare   ok 61% of the box is within 4 Å of protein
           note Longest edge 30.0 Å: ligands longer than 26 Å will not fit (checked at Review for your library)
  Cost     Grid maps: about 9 s to build, 36 MB (estimate, measured on a 9,138-atom protein)
  Used by  AutoDock-GPU, GNINA          Not used by  Boltz-2, DynamicBind (we check where their poses land)
```

- **Units, both ways, always.** Size is entered in Å and shown with the derived intervals and points. The grid needs an even
  number of intervals; the field snaps to the nearest valid size and says so (VS_UI took points as input and README said Å,
  F-RCP-1; DLG header for the thesis box reads 30.000000 x 26.250000 x 26.250000 Å, 81 x 71 x 71 points **[notes, ran]**).
- **Methods** produce centre and size and nothing else; after any method the numbers are editable. Changing a number turns the
  method radio to "Type the numbers" with a note, so the interface never claims a box is "around ATP" when it was edited.
- **Reference ligand** (any hetero group or an uploaded file): optional; used for the box, for GNINA's `autobox_ligand`, for the
  **redocking check** (4.8) and for RMSD to the crystal pose in results.
- **Blind docking** shows a persistent explanation: "Searching the whole protein is much slower, and scores from different
  boxes answer different questions. Do not rank them together." Measured: a 90 Å cube took 203 s to build (711 MB maps) and gave
  energies 0.7 kcal/mol better than the pocket box because ligands found other sites **[notes, ran]**.
- **The gizmo:** translucent box in the viewer; six face handles resize; a centre handle moves; **arrow keys nudge 0.5 Å, with
  Shift 0.1 Å and Alt 2 Å**, when the box is focused. The residues inside are highlighted and listed ("Contains 47 residues
  including HIS461 and GLU466"). A "Box includes your reference ligand" check is drawn as a green outline (with the word, not just the colour).
- **Detect pockets** needs a pocket-finder component that does not exist in the manifests yet (`api-map.md` G2). Until then the
  option is shown with an "Add it to Components" link and no fake results. Candidate: fpocket **[inf, not evaluated here]**.

**Pocket checks** (computed by the server, thresholds come from the engine descriptions, never from the page, L2):

| Id | Check | Level | Message |
|---|---|---|---|
| BOX-REF-IN | A reference ligand is not fully inside with at least `margin` | warn | "Your reference ligand sticks out of the box by 3.1 Å." [Grow box] |
| BOX-BURIED | Fraction of the box near the protein is low (proposed default 15%, to be calibrated **[inf]**) | warn | "Only 9% of the box is near the protein. Most of it is empty solvent." |
| BOX-CENTRE | Centre lies outside the protein's bounding box | block | "The box centre is 40 Å away from the protein." |
| BOX-SMALL-LIG | An edge is shorter than a ligand's longest dimension plus 4 Å (evaluated per library at Review) | warn | "412 of 1,204 ligands are longer than this box." (`engine-params.md` ADG-BOX-SMALL **[inf]**) |
| BOX-BIG | An edge exceeds 60 Å | warn | "Large box: maps take minutes and hundreds of MB. Scores are not comparable with a pocket-sized box." (ADG-BOX-BIG [notes, ran]) |
| BOX-MAX | An edge needs more intervals than the engine allows at this spacing | block, per engine | "AutoDock-GPU refuses grids of 256 points or more per side: at 0.375 Å that is 95 Å." The limit is read from the engine description. (ADG-BOX-MAX [notes, ran]) |
| BOX-VINA | An edge reaches the variant's limit (100 Å Vina, 70 Å QuickVina) | block, per engine | VG-BOX (`engine-params.md` 3.3.3, **[U]**) |
| BOX-SPACING | Spacing above 0.5 Å (warn) or 1.0 Å (block, AutoDock-GPU) | warn / block | ADG-SPACING [notes, ran] |

### 4.5 Step 3: Library (what to dock)

**Headline:** "Which molecules do you want to dock?"

**Sources:** drop files (SMILES, SDF, MOL2, PDB, PDBQT, FASTA, zip or tar archives; CSV and gzip once the backend accepts
them, `api-map.md` G4), paste text (live line-by-line validation), build peptides from protein sequences (k-mer builder),
reuse a saved library, or example sets.

**Peptide builder.** Paste or upload FASTA; fields: shortest and longest length (default 3 and 9, 1 to 50 allowed), step,
"remove duplicates". The funnel updates live: "22 proteins, lengths 3 to 9, step 1: 82,000 windows, 16,212
unique" (the thesis numbers from `vsui-audit.md` section 2.7, used here as an illustration). Each peptide keeps its provenance (protein, start, end). (VS_UI's min and max inputs were dead controls, F-FBK-6.)

**The intake funnel is the heart of this step** (R-7; every silent drop in VS_UI, F-FBK-5, becomes a visible row):

```
  Library "trypanocidal_drugs.smi + b36mers.fasta"
  read 1,260 lines  ->  1,236 molecules  ->  1,204 unique  ->  1,204 ready
     24 lines could not be read [See why]       32 duplicates removed [See which]
  Unique means identical canonical SMILES. We kept the first of each group and list the others.
```

Every number is a button that opens the exact list: unreadable lines (with line number and reason: "invalid SMILES at
column 7"), duplicates (which was kept), names that collide after file-safe renaming (the worker maps `[^A-Za-z0-9_.-]` to
`_`, so two names can collapse, `flexibility.md` 8 item 11; the step blocks until names are unique and offers renaming), molecules
the selected engines cannot take (the funnel gains rows once engines are chosen: "17 over the AutoDock-GPU limit").

**Ligand table** (virtualised, 100k rows): 2D depiction, name, formula, weight, heavy atoms, formal charge, 3D source ("your 3D
coordinates" or "will be generated"), RDKit rotatable-bond baseline (Strict count on the heavy-atom graph **[notes]**), flags. Filters
and selection (MW range, heavy atoms, torsion count against engine limits). **Subset** and **pilot sample**: "Random sample of
50, seed 7 [Show which]". A pilot is random with a visible seed and a visible list; never "the first 50" (`vsui-audit.md` F-FBK-5).

**Roles.** Any ligand can be tagged `control` (known binder), `decoy` or `negative`. Controls are prepared **exactly like the
library** with the same flexibility rules, grid and engines (VS_UI docked the control flexibly and the peptides rigidly, F-FLX-3).
They appear pinned in results with their own seed spread.

**Pre-prepared PDBQT files** get a persistent banner: "These files were already prepared by someone else. We read them but did
not make them. Their torsions are audited at the Flexibility step, and a file with zero free bonds that should have some is a
Decision (this is how VS_UI's rigid ligands got in)." This closes the `-xr` back door (I7).

**Validation (Step 3):** nothing readable (422 with the first three reasons); library larger than the browser can upload
in one request (switch to "Add from a folder on this computer", a sandboxed server-side chooser rooted in folders listed in
Settings, Storage; R-17); file type unknown (names the sniffed type).

### 4.6 Step 4: Engines (how to dock)

**Headline:** "Which engines should score these molecules?"

Each engine is a card. A card says, before anything else, **what the engine does with flexibility and the box**, because that
decides whether its numbers mean what the user thinks:

```
+--[ AutoDock-GPU 1.6 ]----------------------------------------------------------[x] use  ready (tested 3 min ago)
|  Genetic-algorithm docking on precomputed maps.
|  Ligand        flexible: searches every free bond (this build accepts at most 57; quality drops above about 15 to 25)
|  Protein       rigid
|  Search region your box (maps are built from it)
|  Score         estimated free energy of binding, kcal/mol, lower is better. Includes 0.2983 kcal/mol per free bond.
|  Effort        ( ) Fast triage  (o) Balanced  ( ) Max accuracy  ( ) Custom        [Show the values this sets]
|                Balanced = 20 runs for up to 8 free bonds, 50 for 9 to 15, 100 and a larger budget for 16 or more
|  Time          about 41 min for your library          ~ Estimate. Measured on this machine: 0.3 to 2 s per drug-like ligand,
|                                                          20 to 100+ s above 23 free bonds. 31 ligands, RTX 5070 Laptop.
|  Seeds         3174426911  [Re-roll] [Fix]    Replicates [1 v]  (3 or 5 shows how much the answer moves)
|  Advanced (0 changed) v        Ligandry sets these (managed)  v        [Show command]
+-----------------------------------------------------------------------------------------------------------------
```

**Engine lines come from the engine description** (`GET /api/engines/{id}/describe`, section 11), not from the page. The five
capability lines per engine are:

| Engine | Ligand | Protein | Search region | Score |
|---|---|---|---|---|
| AutoDock-GPU | flexible, torsion limit read from the installed build | rigid | your box | kcal/mol, lower is better |
| GNINA | flexible, GNINA decides its own rotatable bonds from an SDF; it honours the torsions of a PDBQT, which Ligandry uses whenever your flexibility settings differ from the defaults (5.6). Torsion count shown as "estimated" for SDF input | rigid; flexible side chains once supported | your box, or a reference ligand | four numbers: Vina-style `minimizedAffinity` kcal/mol (lower), CNNscore 0 to 1, CNNaffinity pK-like (higher), CNN_VS. The pose shown is the best Vina pose, not GNINA's top-ranked one, and the card says so |
| Vina-GPU | flexible from the PDBQT | rigid | your box; limit 100 Å or 70 Å by variant **[U]** | kcal/mol, not on the AutoDock4 scale. **Unavailable here** if no OpenCL (WSL2 exposes CUDA only) |
| Boltz-2 | predicted, no flexibility setting | predicted, one chain only | none | binder probability 0 to 1 (higher) or log10 IC50 in µM (lower). Affinity limit 128 atoms; sends your protein sequence to api.colabfold.com unless you supply an alignment |
| DynamicBind | predicted | moves by default (switch to keep rigid) | none, blind | affinity pKd-like (higher) and pose confidence lDDT 0 to 1; poses not relaxed in screening mode. May not run on Blackwell **[notes]** |

**Presets.** "Fast triage / Balanced / Max accuracy" are **named lists of values, always expandable**, with an evidence-tagged
time. Changing any value switches the preset chip to "Custom" and shows the diff against the last preset. For AutoDock-GPU the
effort is **bucketed by free bonds** (`engine-params.md` 3.1.2): the card shows how many of your ligands fall in each bucket and
the time per bucket. The `nrun` values for 16 or more free bonds are **[inf]** and must be calibrated on the user's own control;
the card labels them "Estimate" until a control has been redocked.

**Seeds.** The effective seed is chosen at plan time and shown. "Re-roll" picks another. "Fix" accepts a typed value.
**Replicates** (1, 3, 5) run the whole engine with consecutive seeds and let results show spread; the card shows the cost
multiplier. Reason: a 14-torsion control moves about 1 kcal/mol between seeds at 20 runs, and a 26-torsion peptide up to 2.3
**[notes, ran]**.

**Time estimates.** `basis` is one of `measured` (a calibration on this machine), `history` (from your last runs on this
GPU, shown as "based on your last 3 runs"), `upstream` (the engine's documentation), `none`. Vina-GPU, Boltz-2 and DynamicBind
have **no measurement** on this host (`engine-params.md` A.6), so their cards read "No estimate yet: the first batch will tell
us" instead of a number (L8). Estimates are ranges, and the Live view replaces them with measured throughput after the
first batch.

**Advanced and managed parameters.** Generated from the enriched engine schema (10.5): label, help, unit, level, group,
`recommended` band, `requires`, `warnings`, `engine_default`. Each parameter shows its hard limit separately from its
recommended band. Examples of the inline rules the server enforces (IDs from `engine-params.md`):

| Rule | Behaviour |
|---|---|
| `lsmet` is `sd`, `fire` or `adam` with automatic budget on | Block ADG-LS-HEUR with a one-click fix: "Switch the automatic budget off and set 2,500,000 evaluations. These methods only refine poses; they found poses 2.5 kcal/mol worse on average." |
| GNINA `flexdist` without `flexdist_ligand` (or the reverse) | Block GN-FLEX-PAIR |
| GNINA `cnn_scoring` is `refinement`, `metrorescore`, `metrorefine` or `all` | Strong warn GN-CNN-SLOW with the multiplier and projected hours for this library; suggest "Refine the top 1% afterwards" |
| AutoDock-GPU runs below 50 and any ligand has 10 or more free bonds | Warn ADG-RUNS-LOW |
| Box larger than the engine's map limit | Block BOX-MAX, naming the engine |
| Boltz-2 `msa = server` | Warn once per screen: "Your protein's sequence will be sent to api.colabfold.com." with "Use my own alignment" |
| Device | Names shown; the index base each engine uses (AutoDock-GPU counts from 1, GNINA from 0) is handled by the server and visible in "Show command" |

**Consensus.** With two or more engines the card below the engines offers consensus terms: a preset (DBSA, vina+cnn, "equal
weights", "custom"), per-term weights, direction (shown, not editable), normalisation (min-max or rank). The note beside it
says what the code does: "Scores are rescaled **within this screen's own results**, so a consensus rank from one screen cannot be
compared with another. A ligand missing any term is left out of the consensus and listed as incomplete." (`consensus.py` excludes
ligands missing any term and normalises over the complete set **[ran: read in source]**). Weights remain editable in Results; the
Plan stores the starting weights.

**Where it runs.** "This computer" with the device list. Remote backends are not implemented in the API today (`api-map.md` G15),
so there is no selector pretending otherwise; Settings, Backends is where it will appear.

### 4.7 Step 5: Flexibility and chemistry

Its own section (5) specifies the controls, the per-ligand audit and the decisions. The step ends with a green summary
sentence or the list of open Decisions. It also holds chemistry statements that need no control but must be visible:

- **Starting conformer** (per library default; override per ligand): "Use my 3D coordinates as they are" or "Generate a 3D
  shape: ETKDGv3, seed 42, then MMFF94 relax (UFF if MMFF has no parameters)". The note beside it: "Ring shapes, cis or trans
  amides and double-bond geometry stay as in this one starting shape. Only free bonds are searched."
- **Ligand charge and protonation:** "Ligandry docks each molecule in the charge state written in your file. It does **not**
  predict protonation or tautomers." with a list of "drawn neutral but acidic or basic" ligands (X-LIG-PROTONATION) so the user can
  look. A pH-based ligand protonation option is not built; the card says "Not available yet" and offers nothing else.
- **Partial charges:** Gasteiger (managed, shown).
- **Receptor:** "The protein is rigid" repeated per engine (X-REC-RIGID), because the user is thinking about molecule motion here.

### 4.8 Step 6: Review (exactly what will happen)

The Plan sheet is the same component as the Record page, in future tense.

```
  Review                                               plan a3f9c2 (will be sealed when you press Start)
  Dock 1,204 ligands ... (the Statement, full)
  v Target        4XYZ chains A, B . water and 4 additives removed . FAD, NDP kept . hydrogens kept     [Edit]
  v Pocket        22.5 x 22.5 x 22.5 A centred (58.99, 58.47, 49.19) . 61% buried . maps 36 MB          [Edit]
  v Library       1,260 lines -> 1,204 ready . 3 controls . random pilot not used                          [Edit]
  v Flexibility   all flexible . median 7, max 31 free bonds . amides frozen . macrocycles open
                  3 ligands skipped for AutoDock-GPU by your choice . receipts will check every count     [Edit]
  v Engines       AutoDock-GPU Balanced (20/50/100 runs by free bonds), GNINA exhaustiveness 8
                  seeds 3174426911 . 1 replicate . [Show exact commands]  [Show every effective parameter]
  v Preparation   RDKit 2026.09.1 . Meeko 0.8.0 . PDB2PQR 3.7.1 . PROPKA 3.5.1 . AutoGrid4 . ETKDGv3 seed 42
  v Cost          about 41 min (estimate) . maps 36 MB . outputs about 1.2 GB . GPU memory under 1 GB
  Trust checks (optional, recommended)
     ( ) Redock the reference ligand ATP first: one engine run, about 20 s. Pass if the top pose is within 2 A RMSD.
     ( ) Dock the 3 controls first.   ( ) Run a random pilot of 50 (seed 7) before the rest.
  Decisions (2)   [!] 3 ligands over the AutoDock-GPU limit   [!] Rigid mode needs your OK
  [ Start screen: 1,204 ligands x 2 engines, about 41 min ]   [Save draft] [Duplicate] [Copy as script] [Export plan]
```

- **The Start button states the consequences** and changes with the Plan: "Start (3 ligands will be skipped for
  AutoDock-GPU)". While Decisions are open it is disabled and reads "2 decisions to make first", and pressing it moves focus to
  the first one (L5).
- **Sealing.** Start sends `POST /api/runs {plan_id}`. The server re-verifies that the Plan is still valid (input hashes
  unchanged), seals it into the Record, and starts. If something changed (a file moved, an engine became unhealthy), it
  answers 409 with a Plan diff and the page shows "This Plan changed since you reviewed it: [diff]. Review again." Nothing
  starts on a stale Plan.
- **Trust checks are optional, never mandatory, always offered**, with the redocking check first because it tests the box and
  the effort together before any real compute (`vsui-audit.md` 5.7). A check runs as a real mini-screen and its result is a
  line in the Plan ("Redocking: top pose 1.3 Å from the crystal pose: passed").
- **Large libraries: the streaming Plan.** Auditing every ligand (embedding a 25-residue peptide takes 56 s, a 30-mer 130 s
  **[notes, ran]**) can take hours for 100,000 ligands. The Plan therefore carries `completeness`:
  `{audited: 500, of: 100000, method: "random sample, seed 7", remaining_policy: {...}}`. The Review step says: "We checked a
  random 500 of 100,000 ligands (seed 7). Any ligand that turns out to be over a limit or rigid by accident will be **skipped and
  listed** (your policy 'Skip and list'), not docked wrongly. You can change this policy." Audit then continues server-side
  during the run, and flagged ligands enter the Decision inbox live (5.8). Nothing is silent; the unknown remainder is governed
  by a declared policy. Preparation is cached by `options_hash`, so what is reviewed is the file the engine reads (I2, I8).
  **[inf]**: whether a cheap embedding gives the same torsion tree as the full ETKDG plus MMFF is plausible (the tree is
  topological, and the three embedding seeds gave the same count **[notes]**) but unverified, so the first release audits with
  the production embedding and shows its cost.

### 4.9 Decisions

A Decision is a first-class object (`decisions[]` in the draft spec). It has: an id, a kind (`over_limit`, `rigid_ack`,
`engine_change`, `supplied_pdbqt`, `hetero_group`, `nonstandard_residue`, `box_conflict`), a scope (ligands, engine, or target
part), options each with a consequence sentence and the spec patch it applies, and the chosen option. Rules:

- **Nothing is ever chosen for the user** (P5). Suggestions can be offered ("assist") but each needs one click.
- Decisions live in a **Decision inbox** in the Plan panel with a count; each opens in place. At most three are expanded at
  once; the rest are a counted list, so the panel never becomes a wall.
- A resolved Decision stays visible as a chip in the Plan sheet and the Record ("3 ligands skipped for AutoDock-GPU by you,
  12:44"). It can be changed until Start.
- **Policies** let an experienced user pre-answer a *class* of Decision: "Over-limit ligands: skip and list". A policy is named,
  saved in Settings, Policies, and applied **visibly**: the Plan says "your policy 'Triage'" and the Record stores it. This is how
  Ligandry avoids nagging without ever going silent.


### 4.10 Defaults and validation at a glance

Every default is visible with its provenance chip and resets with one click. The principle behind the defaults: **a default may
choose a safe, reversible, recorded value; it may never make a scientific decision that has no safe value** (a pocket, a cofactor, a
rigid mode). Where no safe value exists the step stays incomplete and says what is missing.

| Step | Control | Default | Why | Validation (server-side; ids from section 4) |
|---|---|---|---|---|
| 1 | Chains kept | All protein chains | Removing a chain is a decision | At least one protein chain; Boltz-2 needs exactly one chosen |
| 1 | Water | Remove | Standard docking practice; shown and reversible | |
| 1 | Common crystallisation additives (built-in list) | Remove, with the list shown | Known noise; reversible | |
| 1 | Other hetero groups | **No default** (Decision) | A cofactor can define the pocket | Blocks Review until each is Keep or Remove |
| 1 | Alternate locations | Use `A`, with occupancies shown | Simple, visible, reversible; Meeko exposes `--default_altloc` and `--wanted_altloc` **[notes]** | Residues with altlocs near the pocket are listed |
| 1 | Hydrogens | Keep the file's if at least 20% of atoms are hydrogens, else add at pH 7.4 | `prep/receptor.py` rule **[notes]** | pH 0 to 14 accepted, 6.0 to 8.0 recommended |
| 1 | Histidine states | From the file, else PROPKA suggestion, shown per residue | Visible and editable | |
| 1 | Partial charges | Gasteiger (managed) | Meeko default | |
| 2 | Box | **No default**: Ligandry will not guess a pocket (VS_UI centred on the whole protein, F-RCP-2) | A box is the main scientific choice | BOX-* checks |
| 2 | Padding around a ligand or residues | 4.0 Å | GNINA's own `autobox_add` default **[notes]** | Grid size limits per engine |
| 2 | Grid spacing | 0.375 Å | AutoDock default; thesis used it | At most 1.0 Å (AutoDock-GPU), warn above 0.5 |
| 3 | Duplicates | Remove by canonical SMILES, listed | Silent drops are forbidden; listed ones are fine | |
| 3 | Peptide windows | 3 to 9 residues, step 1, remove duplicates | The thesis workflow | 1 to 50; min at most max |
| 3 | 3D coordinates | Use the file's own if 3D, else ETKDGv3 seed 42 with MMFF94 | `flexibility.md` 6.5 | Provenance shown per ligand |
| 3 | Roles | None | | Controls need a structure or SMILES |
| 4 | Engines | **None preselected**; "Use recommended for this computer" is one click (ready engines only) | Nothing runs that you did not pick | At least one; each must be ready or marked as such |
| 4 | Effort preset | Balanced | On 31 drug-like ligands it lowered the seed-to-seed spread of the engine default from 0.17 to 0.11 kcal/mol (mean over 3 seeds) at about 1.5 times the time **[notes, ran there]** | Any edit becomes Custom with a diff |
| 4 | Seed, replicates | A concrete random seed chosen at plan time; 1 replicate | Reproducible, recorded | Integer; for AutoDock-GPU up to three comma-separated |
| 4 | Batch size | Chosen from the time estimate so a batch lasts about 2 to 5 min | Progress and pause granularity (`engine-params.md` 2.4, **[inf]** formula) | 10 to 1,000 |
| 4 | Device | The first allowed GPU | Settings, Devices can exclude GPUs | Must exist and be allowed |
| 4 | Consensus | Off for one engine; equal weights, min-max when two or more | No preset assumes engines you did not choose | Weights at least 0, not all 0 |
| 5 | Flexibility mode | Flexible | The only default that cannot silently change science | Rigid needs acknowledgement |
| 5 | Amides, large rings, hydroxyl/amine hydrogens, symmetric tops, esters | frozen, open, free, free, free | Meeko 0.8.0 defaults, made visible | What-if counts shown |
| 5 | Over-limit policy | Stop and decide | No automatic choice (P5) | Start refused while open |
| 6 | Trust checks | All offered, none forced | | |
| 6 | Pilot sample | Off | | If on: random, seed shown |

---

## 5. Flexibility transparency and control

This section answers owner directive 2. It follows `docs/design/notes/flexibility.md` (the model, the invariants I1 to I15, the
measurements). Everything in the interface here is a **view over the server's audit**; the page decides nothing about chemistry (L2).

### 5.1 The promise, and what backs it

> **No molecule is ever docked rigid unless you chose that, knowingly. For every molecule you can see which bonds are free,
> which are frozen and why, what each engine will do with it, and what the engine reported afterwards.**

What the research found that the interface must make visible (all from `flexibility.md` section 0 **[notes, ran there]**):

1. The default path is flexible, but the torsion count Meeko computes was dropped before it reached the API. The interface
   needs it per ligand, from the audit.
2. Three different numbers per ligand disagree: RDKit strict rotatable bonds, Meeko's `TORSDOF`, and the number of `BRANCH`
   lines written. The engine moves and charges for the `BRANCH` count. **The interface counts `BRANCH` and shows the others as
   secondary facts** (I9). Example: muscone has `TORSDOF 0` but 14 `BRANCH` lines and AutoDock-GPU adds 4.18 kcal/mol for them.
3. Bonds freeze silently in five ways: amides, rings under 7 atoms, macrocycles Meeko cannot open, bonds that rotate nothing,
   and anything a supplied PDBQT already lacks. Each becomes a reason code the user can read.
4. A rigid-body ligand can still arrive through a **supplied PDBQT**. The interface audits every supplied file.
5. **AutoDock-GPU v1.6 here accepts 57 torsions and 256 atoms** (probed: 57 and 256 ran, 58 and 257 were rejected). The "32"
   in the brief is not reproduced on this build. **The interface never contains a limit; it reads it from the installed engine.**
6. An over-limit ligand does not fail the engine process: AutoDock-GPU prints the reason, skips the job, exits 0. Ligandry must
   quote the engine's own message, not "no DLG produced".
7. Flexibility changes the score: AutoDock-GPU adds 0.2983 kcal/mol per written torsion. Rigid and flexible ΔG are not
   comparable unless the term is shown.
8. Receptors are rigid in AutoDock-GPU, Vina-GPU and GNINA, and **flexible receptor residues do not work end to end today**
   (`engine-params.md` section 5, item 12). The interface says "rigid", and offers nothing else.

### 5.2 Where flexibility appears (every surface)

| Surface | What it shows | Spec |
|---|---|---|
| Library table (Step 3) | RDKit strict baseline per ligand, supplied-file banner | 4.5 |
| **Step 5** | Headline sentence, mode cards, rules, distribution, per-ligand table, decisions, engine capability panel | 5.3 to 5.8 |
| **Ligand drawer ("torsion ledger")** | Every bond, status and reason; counts and why they differ; conformer provenance; per-engine outcome; the head of the torsion tree | 5.6 |
| Plan panel and Statement | "all flexible: median 7, at most 31 free bonds; none rigid" or "RIGID BODY" | 4.2 |
| Run banner (every page of a screen) | "Ligands flexible" or a red **RIGID BODY** stamp; "protein rigid"; counts skipped | 2.2 |
| Live view | Per-ligand preparation audit events; "docking with 14 free bonds"; engine-confirmed count; the engine's rejection text | 5.9 |
| Results table | **Flexibility cell** on every row; columns for free bonds, frozen by you, torsional term, ΔG with and without it | 5.10 |
| Pose viewer | Free and frozen bonds drawn on the pose; measured check that frozen bonds held | 5.10 |
| Compare and consensus | Comparability chips; grouping by torsion model | 6.8 |
| Exports and Record | Flexibility fields in CSV, SDF properties, PDBQT remarks, report, script; the audit JSON | 6.10 |

### 5.3 Step 5 layout

```
+------------------------------------------------------------------------------------------------------+
| Flexibility and chemistry                                                                            |
| 1,204 ligands: all flexible (median 7 free bonds, at most 31). 0 rigid. 3 need your decision.        |
| Protein: rigid (no flexible residues). Starting shape: ETKDGv3 seed 42, MMFF94; rings and            |
| amides keep it.                                                                                      |
+------------------------------------------------------------------------------------------------------+
| How should ligands move?                                                                             |
| [ Flexible (recommended)  ] [ Custom: flexible, 3 changes ] [ Rigid: nothing moves ]                 |
|   Every bond rotates except   Flexible plus the changes     Each ligand is one fixed shape.          |
|   those chemistry freezes.    below.                        Needs your confirmation.                 |
+------------------------------------------------------------------------------------------------------+
| Rules (what chemistry freezes, and what you can change)                  what-if is computed live    |
|  Amide bonds         [frozen v]   "Planar in real molecules. Release only to test lactams."          |
|                      Releasing: +3,114 free bonds, 87 ligands move over a limit                      |
|  Large rings         [open v]     "Cut one bond per ring and keep it closed (AutoDock-GPU)."         |
|  Hydroxyl/amine H    [free v]     "Turns O-H and N-H hydrogens. Moves no heavy atom."                |
|  CF3, CCl3, t-Bu     [free v]     "Spins a symmetric top. Usually pointless."                        |
|  Esters              [free v]                                                                        |
|  Expert: ring opening, aromatic-cut remedy  (hidden unless Settings, Expert)                         |
+------------------------------------------------------------------------------------------------------+
| Free bonds per ligand     [histogram: 0 ... 31]   limit lines: AutoDock-GPU 57 (probed)  . 15 caution|
+------------------------------------------------------------------------------------------------------+
| Ligands (virtualised)   filter: [All] [Needs a decision 3] [Warnings 41] [Frozen by you 0]           |
|                         [Macrocycles 2] [Supplied PDBQT 0] [Rigid by chemistry 9]                    |
|  name       source   atoms  free bonds  RDKit  frozen (top reasons)   flags   AutoDock-GPU  GNINA    |
|  benznidaz. SMILES   20     5           5      16 (13 order, 1 amide)  -       ok            ok*     |
|  KLVFFAEDV  FASTA    91     39          34     ...                     HIGH    ok (caution)  ok*     |
|  ...                                         * torsion count estimated for SDF input                 |
+------------------------------------------------------------------------------------------------------+
```

- **The headline sentence is always present** and is computed from the audit (6.8 item 1 of the notes). Zero rigid ligands
  and zero open decisions render in plain words, not a green tick.
- The per-ligand **status cell per engine** takes one of: `ok`, `ok (caution)`, `needs a decision`, `will be rigid in GNINA`,
  `engine decides` (Boltz-2, DynamicBind), `not applicable`. These are the planner's outputs `honoured`, `honoured with change`,
  `not applicable` (I10) written as words.
- **Rigid by chemistry** is a separate, harmless state ("adamantane has no rotatable bond"): it is shown as information and is
  never a warning, so real rigid-body accidents stand out (`flexibility.md` 4.2).

### 5.4 Modes and the rigid acknowledgement

| Mode | Meaning | How it is applied (recorded) |
|---|---|---|
| **Flexible** (default) | Every bond rotates except those chemistry freezes (Meeko defaults) | `mode: flexible` |
| **Custom** | Flexible, plus the listed changes. The card title counts them: "Custom: flexible, 3 changes" | `mode: custom`, `rules`, `freeze[]` |
| **Rigid** | Nothing rotates; each ligand is one fixed shape | `mode: rigid`, `ack`; implemented as `rigidify_bonds_smarts=["[*]~[*]"]`, never as a converter flag |

**Rigid cannot be the run default silently** (I4). Choosing it opens a dialog; a per-ligand rigid override needs the same
acknowledgement once per screen.

> **Dock 1,204 ligands as rigid bodies?**
> Each ligand will be docked in one fixed shape. Nothing bends during the search, AutoDock's torsional term will be 0, and the
> scores cannot be compared with flexible screens. This is sometimes right (rigid fragments, ligands you have already placed).
> For flexible molecules it answers a different, easier question.
> Reason (saved with the screen, optional): [_______________]
> [Keep flexible]  **[Dock 1,204 ligands as rigid bodies]**

The acknowledgement is stored as `{ack: user, at, ligands: n, reason}`. After it, the **run banner shows a red "RIGID BODY"
stamp** (text and icon, on every page of the screen and in every export), "Switch back to flexible" stays one click away until Start,
and no result row can appear without the stamp. A rigid mode that an engine cannot honour (Boltz-2, DynamicBind) is not adapted
silently: the planner returns `not applicable` and the user chooses to run it anyway ("engine decides") or exclude it.

### 5.5 The rules panel

Each control states, in the row, **what it does in plain words, what it costs, and what changing it would do to this library**
(the "what-if" numbers come from `POST /api/plan/whatif`, computed server-side from the audit; section 11).

| Control (values, default first) | Plain explanation shown in the row | Meeko option (recorded, not shown by default) | Engines that can honour it |
|---|---|---|---|
| Amide bonds (frozen, free) | "Amide bonds are planar in real molecules, so they are frozen. Freeing them lets benznidazole go from 5 to 6 free bonds and a 9-mer from 39 to 47. Use only to explore lactam or rotamer questions." | `flexible_amides` | PDBQT engines |
| Large rings (open, rigid) | "Rings of 7 to 33 atoms can be opened at one bond and held closed, so the ring still flexes. 'Rigid' freezes every ring bond in the starting shape." | `rigid_macrocycles` | `open` only in AutoDock-GPU; other engines get rigid and the card says "macrocycle rigid in GNINA" |
| Hydroxyl and amine hydrogens (free, frozen) | "Turns O-H and N-H hydrogens. They move no heavy atom but add search dimensions and 0.2983 kcal/mol each in AutoDock scoring. Freezing them takes a 9-mer from 39 to 34 free bonds." | rule `[!#1]-!@[#7,#8,#16;!H0;!$(*(-[!#1])~[!#1])]` | PDBQT engines |
| Symmetric tops, CF3 CCl3 CBr3 t-Bu (free, frozen) | "Spinning a symmetric top changes nothing physical." | named rule | PDBQT engines |
| Esters (free, frozen) | "The C(=O)-O bond rotates in Meeko; chemists usually treat esters as planar." | rule `[OX2]-[CX3]=O` | PDBQT engines |
| Aromatic-cut remedy (off, on) | Offered only as the fix when the audit says a macrocycle is kept rigid because no carbon-carbon bond could be cut. "Lets the ring open at an aromatic bond; the 16-ring tetrasalicylide goes from 0 to 11 free bonds." | `macrocycle_allow_A` | AutoDock-GPU |
| Ring opening below 7 atoms (off) | **Expert**, hidden unless Settings, Expert is on. "Opens ordinary rings with glue atoms. Whether this is physically valid for steroid or sugar rings was not assessed." | `min_ring_size` | AutoDock-GPU |

Not exposed, deliberately (`flexibility.md` 6.3): `untyped_macrocycles` (rings not held closed), `double_bond_penalty` (no effect
in Meeko 0.8.0), `max_breaks`, `merge_these_atom_types`. If a future Meeko makes one meaningful, it re-enters through this table
with an explanation.

**Per-bond freezing.** The user can freeze a specific bond in the ledger (5.6). A SMARTS rule freezes **every** match, so the
interface offers two clearly different actions: "Freeze this bond" (by atom pair; requires the verified hook on Meeko's bond
typer, `flexibility.md` 7.2, version-pinned and golden-tested) and "Freeze every bond like this one" (SMARTS built from the
bond's environment, with "this will freeze 214 bonds in 190 ligands" shown before applying). A freeze request that matches nothing
is **flagged `FREEZE_NOOP`**, not silently accepted (it is silent in Meeko, `flexibility.md` 4.7).

**What the interface says about how Meeko can be asked.** Where Meeko can only do all-or-nothing (all amides in a molecule at
once), the bond popover says so ("Meeko can only release all amides in this molecule together"), instead of offering a control
that cannot be honoured.

### 5.6 The per-ligand audit: the torsion ledger

The **ligand drawer** opens from any row anywhere in the product (Library, Step 5, Results, Live). It is a route
(`/screens/:id/results/:ligand?tab=ledger` or the draft equivalent), so it can be linked.

```
+----------------------------------------------------------------------------------------------------------------+
| benznidazole    SMILES . 20 atoms . 3D: ETKDGv3 seed 42, MMFF94                                                |
|                                                                                                                |
| 5 free bonds    RDKit strict 5 . Meeko TORSDOF 5 . written 5 . 16 frozen . 11 hydrogens folded in . 0 cut      |
| AutoDock adds +1.49 kcal/mol for these 5 free bonds (5 x 0.2983)       limit 57 (probed): ok . caution 15: ok  |
| [Bonds] [Counts] [Conformer] [Engines] [File]                                                                  |
+----------------------------------------------------------------------------------------------------------------+
| 2D picture with bond encoding                     Bonds (list view, the accessible equivalent)                 |
|       .--.                                         free    N1-C3    nitro to imidazole                         |
|  O=N-C3 ... (bonds styled as below)                free    N7-C8    imidazole N to CH2                         |
|                                                    free    C8-C9    CH2 to C=O                                 |
|  free bond   = thick line + rotation mark          free    N11-C12  CH2 to NH                                  |
|  frozen bond = thin line + bar                     free    C12-C13  CH2 to phenyl                              |
|  cut bond    = dashed + gap mark                   frozen  C9-N11   amide (planar partial double bond) [Why?]  |
|  rigid by chemistry (aromatic, double)             frozen  N11-H23  rotation moves no atom (hidden by default) |
|    = plain drawing                                 ...                                                         |
|  [x] atom numbers  [ ] show frozen-by-chemistry                                                                |
+----------------------------------------------------------------------------------------------------------------+
```

**Bond encoding is never colour alone:** a free bond is a thick line with a small rotation mark at its midpoint; a frozen
bond is a thin line with a bar; a cut bond is dashed with a gap mark. Colour reinforces (accent for free, neutral grey for
frozen) and is theme-aware (dark, light, forced colours). Bonds are **individually focusable and named**
("Bond C9 to N11, frozen, amide"); the list view next to the drawing is the screen-reader-first equivalent and is rendered for
everyone, not only on request.

**The picture is drawn by the page from server geometry**, not from a pre-coloured image: the server returns 2D coordinates and
bond records (`GET .../depiction`: atoms with x, y and symbol, bonds with index, ends, order, state, reason). That keeps themes,
focus rings, forced-colours and localisation in CSS. (RDKit's own SVG carries per-bond class names `bond-N atom-i atom-j`, so a
pure-SVG route would also work **[ran]**; its inline stroke colours would need overriding, and bonds could not take an accessible
name, so the geometry route is preferred. Static list thumbnails still use server-rendered SVG in an `<img>`.)

**Bond popover** (click, Enter, or tap), one per reason code. Text is final-draft and the "can I change it" line is always true:

| Reason code | State | Plain-language explanation | What you can do |
|---|---|---|---|
| `rotatable` / class `skeleton` | free | "This bond turns. The engine searches its angle." | Freeze this bond; freeze every bond like it |
| `polar_h` | free | "Turns an O-H or N-H hydrogen. No heavy atom moves; costs search time and 0.2983 kcal/mol." | Freeze all hydroxyl and amine hydrogens |
| `symmetric_top` | free | "Spins a CF3-like top. No physical change." | Freeze all symmetric tops |
| `ester` | free | "An ester bond; Meeko lets it turn." | Freeze all esters |
| `released_amide` | free | "A proline-like tertiary amide, written as free so that cis and trans can both be found." | None (shown for transparency) |
| `ring_opened` | free | "Part of a large ring that was opened at another bond." | Set large rings to rigid |
| `cut` | cut | "This ring bond was cut to open the ring. AutoDock-GPU keeps the ring closed with two glue atoms." | Set large rings to rigid |
| `order` | frozen | "Double, triple or aromatic bonds do not rotate." | Nothing |
| `ring` | frozen | "A ring under 7 atoms keeps its starting shape. Chair and boat forms are not searched." | Expert: ring opening (AutoDock-GPU only) |
| `macro_rigid` / `no_cc_bond` | frozen | "A ring of 7 to 33 atoms that could not be opened: it has no single carbon-carbon bond to cut. It stays rigid in every engine." | Allow an aromatic cut (AutoDock-GPU) |
| `macro_rigid` / `rigid_macrocycles` | frozen | "You set large rings to rigid." | Set large rings to open |
| `macro_rigid` / `too_large` | frozen | "Rings above 33 atoms are not opened." | Expert: raise the ring-size limit |
| `amide` | frozen | "Amide, thioamide, urea, amidine or guanidine: a planar partial double bond." | Release all amides in this molecule |
| `linear` | frozen | "Next to a triple bond or a nitrile; rotation changes nothing." | Nothing |
| `terminal` | frozen | "Rotating this bond moves no atom." (hidden by default; counted) | Nothing |
| `user` | frozen | "You froze this bond (3 ligands, 12:44)." | Unfreeze |

**Counts tab: "RDKit says 5, Meeko wrote 5, because ..."** A short table splitting the written count by class: skeleton
rotors 5, hydroxyl/amine hydrogen rotors 0, other extras 0, ring torsions 0 (and the `TORSDOF` difference explained for
macrocycles: "Meeko's own TORSDOF line says 0; the engine uses the 14 BRANCH lines, so 14 is what is docked and charged for"). A budget bar splits
the torsions of a peptide by class (backbone phi and psi, side chain, hydroxyl/amine hydrogens, ring) because that is what the
"freeze to fit" assistant works on (`flexibility.md` 4.6).

**Conformer tab:** provenance in one sentence ("Your 3D file, used as is" or "ETKDGv3 seed 42, then MMFF94"), and the facts
that follow ("This ring keeps its chair or boat form from the starting shape; this amide is trans; this double bond is E").
Multi-conformer enumeration does not exist; the tab says "Other shapes are not sampled" (`flexibility.md` 3.3, 6.5).

**Engines tab:** per selected engine, the planner's outcome and the exact file it reads ("AutoDock-GPU reads the prepared PDBQT.
GNINA reads the SDF and decides its own rotatable bonds, so its count here is an estimate. [Use the prepared PDBQT for GNINA]
makes its free bonds equal this audit."). Limits against this ligand: atoms 20 of 256, torsions 5 of 57, atom types 6 of 32.

**File tab:** the head of the torsion tree (`ROOT`, `BRANCH` lines, `TORSDOF`) with `BRANCH` lines highlighted, the audit
JSON (`<name>.flex.json`), its hash, Meeko and RDKit versions. This is "show me the actual file" (M12).

**Penalty line:** "AutoDock adds +1.49 kcal/mol for these 5 free bonds (5 x 0.2983)." shown when the term exceeds 3 kcal/mol as a
flag `PENALTY` and always available in the drawer.

### 5.7 Flags, in the user's words

Severities: **block** (needs a Decision), **warn** (shown wherever the ligand appears), **info**, **invalidates** (a result is
marked untrustworthy). IDs from `flexibility.md` 6.7.

| Flag | Severity | User-facing text |
|---|---|---|
| `RIGID_BODY` | block | "This molecule has 7 rotatable bonds but would be docked as one rigid piece." (also for supplied PDBQT files) |
| `OVER_LIMIT(engine)` | block | "62 free bonds is more than AutoDock-GPU accepts here (57, measured on the installed build)." |
| `ENGINE_CANNOT_HONOUR(engine)` | block until chosen | "GNINA cannot open macrocycles: this ring will be rigid in GNINA." |
| `MACRO_KEPT_RIGID` | warn | "This 16-atom ring has no carbon-carbon single bond to cut, so it stays rigid. [Allow an aromatic cut]" |
| `AMIDES_FLEXIBLE` | warn | "Amide rotation is on for this ligand. Planar amides are chemically more realistic." |
| `FREEZE_NOOP` | warn | "Your freeze rule matched no bond in this molecule." |
| `HIGH_TORSIONS` | warn | "More than 15 free bonds: expect scores to move by about 1 kcal/mol between seeds." (the 15 comes from the engine README caution and the owner's 1 kcal/mol observation; shown with that evidence tag) |
| `PENALTY` | info | "AutoDock adds +4.18 kcal/mol for these 14 free bonds." |
| `TORSDOF_MISMATCH` | info | "Meeko's TORSDOF says 0; the file has 14 BRANCH lines. The engine uses 14." |
| `SUPPLIED_FILE_UNAUDITED` | warn | "You supplied this PDBQT. We can only read its branches; we did not make it." |
| `UNEXPLAINED_FREEZE` | fail | "A rotatable bond is missing from the prepared file for no known reason. This ligand was not prepared." |
| `ENGINE_DISAGREES` | invalidates | "The engine reported 12 free bonds; the plan said 14. This result is marked." |
| `FROZEN_MOVED` | invalidates | "A bond that was declared frozen changed its angle by 38 degrees across poses." |

**Flags cannot be dismissed for good** (I13). A user can collapse a flag in a list; it stays on the ligand in results, the Record
and exports. There is no "don't show again".

### 5.8 Limits and Decisions

When a ligand is over an engine limit (torsions, atoms, atom types, or Boltz-2's 128-atom affinity ceiling), the Decision card
offers four options, never an automatic one (forbidden: "if too many torsions, make it rigid"):

```
+----------------------------------------------------------------------------------------------+
| 3 ligands are over AutoDock-GPU's limit (57 free bonds, probed on this build)                |
|   KLVFFAEDVRGSPWY  62 free bonds   KLVFFAEDVRGSPWYQ  67   ...                                |
|   ( ) Stop and decide for each one (default)  the screen cannot start until each has a choice|
|   ( ) Skip them for AutoDock-GPU, keep them in the results as "skipped by your choice"       |
|   ( ) Freeze bonds to make them fit  [Open the assistant]  62 -> 55 of 57                    |
|   ( ) Send them only to engines that can take them  (GNINA, Boltz-2, DynamicBind)            |
|  Apply to: [these 3 ligands v]  [ Apply my choice ]                                          |
+----------------------------------------------------------------------------------------------+
```

- **Stop and decide** is the default policy (`over_limit: block`). Even if the user starts anyway ("Start and fail these 3 ligands
  for AutoDock-GPU"), they get result rows with status `failed` and the reason "62 torsions > 57 (AutoDock-GPU v1.6, probed)", never
  "no DLG produced" (`api-map.md` 7.2 row 4).
- **Skipped ligands** are counted in the run header ("1,201 docked, 3 skipped") and stay in tables and exports with status
  `skipped (by your choice)`.
- **Assistant: freeze to fit.** The user picks bonds on the picture or by named rule. A live counter reads "62 -> 55 / 57". The
  assistant may **propose** a set in this order: hydroxyl/amine hydrogens, symmetric tops, esters, torsions that move at most 3
  heavy atoms, side-chain torsions by increasing moved-atom count; **never backbone**. Every proposal is a diff and needs one
  click. If it is not enough it says so ("Hydroxyl/amine hydrogens are not enough: 3 more needed") and offers the next class; it
  never reaches further on its own. Measured basis: the 15-mer drops 62 to 55 with the hydrogen rule alone; the 16-mer 67 to 60
  and still needs 3 **[notes, ran]**. Applied bonds become `user` in the audit.
- **Supplied PDBQT with zero free bonds** shows as: "**This file has 0 free bonds.** Its structure suggests 7 rotatable bonds
  [or: we cannot tell, because Open Babel files carry no SMILES]. [Dock as is] [Re-prepare from the structure] [Exclude]".
  "Dock as is" is allowed and recorded; it never happens by default.
- **Macrocycle in GNINA**: "GNINA cannot open this ring (it rejects the glue atoms and keeps the ring rigid from an SDF).
  [Run GNINA with the ring rigid] [Skip this ligand for GNINA]". Both are recorded.

During a streaming Plan (4.8) these Decisions arrive **live** as the audit proceeds; the inbox count in the top bar and the
Live view changes, and the engine proceeds with the rest.

### 5.9 During the run

- Per-ligand **preparation events** carry the audit summary (`free bonds`, `flags`), so the drawer can be opened live. Long
  embeddings are shown as work in progress ("embedding KLVFFAEDVRGSPWYQNHIMTC: 47 s so far; 22-mers take about 47 s"), so they
  are not mistaken for hangs **[notes: 22-mer 46.8 s]**. This requires streaming the worker output (today it is parsed per chunk of 100).
- Per (ligand, engine): "docking with 14 free bonds" and, when the engine reports it, "engine confirmed 14". For GNINA,
  which prints no torsion count, the line reads "estimated 14; GNINA does not report this".
- **Engine rejections show the engine's own words**, quoted: `Error: Ligand includes too many rotatable bonds (more than 57).`
- A **persistent banner** whenever any ligand is rigid by choice or any engine changed a request.
- Flexibility settings are **read-only** while the screen exists. Changing them means a new screen, or an explicit resume that
  re-prepares and shows the diff (a stale prepared file is never reused when the `options_hash` differs, I8).

### 5.10 In the results

- **Flexibility cell** on every row of every table: `14 free bonds`, `rigid (your choice)`, `3 frozen by you`, `macrocycle rigid
  in this engine`, `engine decides`; with flags; a click opens the ledger.
- **Columns:** free bonds (engine-confirmed where available), RDKit strict, frozen by you, torsional term (kcal/mol), and ΔG
  **with and without** the torsional term (the DLG breakdown already has it **[notes]**). Both are shown; the interface does not
  recommend one.
- **Comparability guard.** Two kinds of chip appear when ligands in one view were produced under different torsion models
  (different rigid or flexible policy, different rules, GNINA SDF versus PDBQT): "Scores from different torsion models are not
  comparable." and a toggle "Group by torsion model". A plot "ΔG against free bonds" with the 0.2983 per-bond line makes torsion
  bias visible before anyone ranks across torsion counts.
- **Pose viewer:** free bonds highlighted on the pose with the same encoding as the ledger; a verification line:
  "Frozen bonds measured on 9 poses: 7 of 7 held within 1 degree" (I11), or the `FROZEN_MOVED` flag. For GNINA poses (SDF) this
  was demonstrated by hand (0.0 to 0.1 degree on frozen bonds against 114 to 178 degrees on free ones); for AutoDock-GPU PDBQT
  poses it needs the atom map from the prepared file and has **not been implemented or run** **[notes]**.
- **Exports** carry the flexibility fields and the audit JSON; the exported script reproduces the options, not only the defaults
  (I15).

### 5.11 Worked examples

**A. Benznidazole (the default path).** Dropping the sample drug library, the user sees, before any engine runs: "5 free bonds.
RDKit strict 5, Meeko TORSDOF 5, written 5; 16 frozen (13 aromatic or double, 1 amide, 2 terminal); 11 hydrogens folded in; AutoDock
adds +1.49 kcal/mol". The five free bonds are N1-C3 (nitro to imidazole), N7-C8, C8-C9, N11-C12 and C12-C13; C9-N11 is the frozen amide
(`flexibility.md` 4.3 **[ran]**). Setting amides to free changes the headline to "6 free bonds, +1.79 kcal/mol".

**B. The VS_UI failure, replayed.** The user drops a PDBQT made by `obabel -xr` (18 atoms, no `TORSDOF` line). Today this
passes with `ligand_errors: 0` and a score of -5.6 (`api-map.md` 7.2 row 2). In the new interface: the Library step shows the
pre-prepared banner; Step 5 shows `RIGID_BODY`: "This file has 0 free bonds. Its structure suggests 3 [or: we cannot tell]." Start is
disabled with "1 decision to make first". Choosing "Dock as is" records the decision and stamps the result row; it can never
happen quietly. A static check in CI proves the strings `-xr` and `--rigid` appear nowhere in ligand preparation (`flexibility.md` 6.9).

**C. A macrocycle.** Muscone (15-ring): `TORSDOF 0`, 14 `BRANCH`. The ledger says "14 free bonds (1 bond cut and held closed with two
glue atoms). Meeko's TORSDOF line says 0; the engine uses 14 and AutoDock adds +4.18 kcal/mol." With GNINA selected, the engines tab
adds: "GNINA cannot open this ring."

### 5.12 What the interface will never do (negative requirements)

| Never | Enforced by |
|---|---|
| Lower the number of free bonds without a recorded cause, including as an error fallback | Server audit I1, I3, I4; UI contains no code path that offers it; test (b) in `flexibility.md` 6.9 |
| Show a torsion count that is not the `BRANCH` count (or label it "estimated" for engines that do not report) | `Figure` provenance requires `basis`; lint on the field name |
| Contain an engine limit as a literal | ESLint rule `no-magic-limits`; limits arrive in `describe` and the Plan |
| Hide a flag after a refresh | Flags are server state |
| Start with an open block-level flag | Server refuses `POST /api/runs` with open Decisions (409) as well as the disabled button |
| Say "converged" for a stop the engine did not report as converged | Stop reason is parsed from engine output and quoted (L7) |
| Offer receptor flexibility that does not work end to end | Capability flag from engine description |

### 5.13 What is not known (stated in the product)

Vina-GPU, Boltz-2 and DynamicBind were never run on this host, so their limits, macrocycle support and exact flexibility
behaviour are inferred. The engine cards say "not measured here" and the Plan marks the corresponding lines as unverified.
Docking-quality loss as a function of torsion count, ring-pucker sampling, and ring opening below 7 atoms have not been
validated; the interface says "not sampled" or "not assessed" and offers no control where nothing is known (`flexibility.md` 4.10, 8).

---

## 6. Run monitoring, results, comparison and exports

### 6.1 The live screen

```
+--------------------------------------------------------------------------------------------------------------+
| TR dimer, 1,204 ligands                       RUNNING . plan a3f9c2           [Pause...] [Stop...]           |
| Protein rigid . Ligands flexible . Seed 3174426911 . 3 ligands skipped by your choice . Engines one at a time|
+--------------------------------------------------------------------------------------------------------------+
| Prepare ok --- Grids ok --- AutoDock-GPU .. --- GNINA o --- Rank o                                           |
| 1,204 in      cache hit,    412 / 1,201 docked   waiting        after both finish                            |
| 3 skipped     36 MB         0 failed . batch 1 of 3                                                          |
| 1,201 ready   (click any node to see the ligands behind each number)                                         |
+------------------------------------+-------------------------------------------------------------------------+
| Speed and time left                | Activity | Raw log | Receipts so far | Failures and skips (0)           |
|  412 docked in 7 min 40 s          | 12:47:03  Batch 1 started: 500 ligands, about 4 min                     |
|  about 28 to 41 min left           | 12:46:58  Grid maps ready (cache hit, 36 MB)                            |
|  estimate from this run's own rate | 12:45:12  Prepared 1,201 of 1,204; 3 skipped by your choice             |
|  GPU 71% . 3.1 of 8 GB             | 12:44:30  Embedding KLVFFAEDVRGSPWYQNHIMTC: 47 s so far                 |
+------------------------------------+-------------------------------------------------------------------------+
| Results so far (first batch lands in about 2 min)                                                            |
+--------------------------------------------------------------------------------------------------------------+
```

Behaviour:

- **Pipeline graph.** Nodes are stages (Prepare, Grids, each engine in order, Rank). Under each node: counts of *in, done,
  skipped, failed* with reasons one click away (R-7). The graph shows what is true today: **engines run one after another**
  (`api-map.md` section 2), so one node is active and the others say "waiting". When the scheduler becomes parallel the same graph
  shows several active nodes without redesign. Motion carries meaning here: when a ligand set moves from one stage to the next, a small
  token travels the edge once (reduced-motion users see the counters change instead).
- **Counts come from the server snapshot** (`GET /api/runs/{id}`, extended with expected totals, per-stage counts and flags),
  not from counting events. The 20,000-event buffer drops early events within a few hundred ligands (175 of 185 events were log
  lines in a 3-ligand run **[notes, ran]**), so the live view is rebuilt from the snapshot and the SSE stream is a trigger and a feed (10.6).
- **Progress granularity is stated.** For batch engines progress moves per batch. The header says "Batch 1 of 3: moves every
  about 4 min". If the batch is long (60 s per peptide times 500 is 8 hours **[notes, ran]**) the Plan already warned and offered
  a smaller batch size; the Live view repeats "no progress between batches" rather than showing a stuck bar.
- **Speed and time left.** Measured throughput from timestamps, shown as a range with its basis ("estimate from this run's own
  rate"); hidden until at least 10 results or 30 s ("measuring"). GPU utilisation and memory come from sampled device events
  (AutoDock-GPU also prints "Available memory on device: 6999 MB (total: 8150 MB)" **[notes, ran]**). Never a constant.
- **Activity** is structured: prepared counts, grid cache hit or build, batch starts and ends, engine warnings parsed into
  messages with their ids (ADG-BUDGET-CAP: "Search budget capped at 4% of what this ligand needs"), Decisions arriving live,
  skipped and failed ligands with reasons. **Raw log** is the engine output verbatim, virtualised, filterable by engine, ligand and
  level, **persisted** (today it is lost when the buffer goes, `api-map.md` 4.2) and downloadable. Nothing is rewritten (R-8).
- **Receipts so far** shows the verified-versus-planned ledger filling in as results arrive (6.7).
- **Heartbeat.** A small dot beside the status pulses when events or snapshots arrive. If nothing has arrived for 15 s the
  dot stops and the text reads "No signal for 15 s" (the stream has no keep-alive today; section 11 asks for one). After 30 s the
  page polls the snapshot every 5 s and says so.

### 6.2 Controls say what they really do

Today pause is checked only between ligands or batches, and stop discards the in-flight batch (`api-map.md` 9.3, items 17 and
19). The buttons carry the true consequence, read from `controls` in the snapshot:

| Button | Text (variables come from the server) | Confirmation |
|---|---|---|
| Pause | "Pause after the current batch (about 2 min)" or "Pause after the current ligand" | none; state becomes "Pausing..." then "Paused" (the `paused` flag is in the snapshot; today only an event says so) |
| Resume | "Resume" | none |
| Stop | "Stop now" | Dialog: "The batch in progress (500 ligands, started 4 min ago) will be **discarded** and redone if you resume. Finished batches are kept." [Keep running] **[Stop and discard the batch]** |
| Restart | "Continue from where it stopped: skips 412 finished ligands, retries 6 failed" | none |

If the server restarts, a run left `running` with no active thread is reconciled at start-up to `interrupted` (it is
`running, active: false` forever today **[notes, ran]**), and Home and the screen page say: "This screen stopped when the server
stopped. 412 of 1,201 were finished. [Resume]".

**Finish states** never claim more than happened (F-FBK-8): "Finished: everything docked", "Finished with 3 problems [See them]",
"Stopped by you at 61%", "Failed: AutoDock-GPU could not start (missing libcudnn.so.9) [Fix it]". The summary always lists
docked, failed, skipped and the first reasons.

### 6.3 Failures and skips are first-class data

A **Failures and skips** tab lists every ligand-engine pair that did not produce a score, with status (`failed`, `skipped by
your choice`, `not attempted`), the scope, the engine's own message, the flag or code, and actions ([Retry], [Open in
ledger], [Decide]). Failures are filterable, exportable (they appear in CSV with the error text; today they do not,
`api-map.md` 3.4), and retryable in bulk. No failure disappears into a count.

### 6.4 Results explorer: layout, state and the URL

```
+------------------------------------------------------------------------------------------------------------------------+
| TR dimer . finished 13:21 . record a3f9c2 -> 91be07 . Receipts: 4,812 confirmed, 0 differ, 1,204 not verifiable        |
| Comparable? same protein . same box . same flexibility policy . 2 engines on different torsion models (info)           |
+------------------------------------------------------------------------------------------------------------------------+
| Table | Charts | Consensus | Receipts | Failures and skips (3)                       [Export...]  [Columns]            |
| Filters: [status: all] [ADG dG <= -7.0 x] [free bonds 0 to 31]   Showing 412 of 1,204 (792 hidden by 2 filters) [Clear]|
+---------------------------------------------------------+--------------------------------------------------------------+
| TABLE (virtualised)                                     | DETAIL (drawer or split)                                     |
| rank  ligand      AutoDock-GPU        GNINA   ...       | benznidazole . pose 3 of 9 . ledger | poses                  |
|                   dG    +-   Ki range  Vina CNNaff       | [3D viewer: receptor, pose, box, contacts]                  |
|  0 control ts2   -8.4  0.7  ...                          | [Provenance and receipts for the selection]                 |
|  1 benznidazole  -7.1  ...                               |                                                             |
+---------------------------------------------------------+--------------------------------------------------------------+
```

- **The URL is the view** (M14). The route search holds a compact, versioned encoding of: tab, filters, sort, columns, density,
  selection, brush ranges, the consensus weights in use. Copying the URL reproduces the view. Invalid or outdated state degrades to
  defaults with a visible note ("Ignored 1 filter this version does not know").
- **No hidden filters.** The filter bar always names every active filter and the exact hidden count; failed and skipped rows are
  included by default (status filter "all"). A filtered-out ligand cannot silently vanish from an export: the export dialog shows
  what is in scope.
- **Server-driven table.** Sorting, filtering and paging happen on the server with keyset pagination (pages of 200, prefetching
  the next), so 100,000 rows are never in the DOM or all in memory (10.7). The row count is always exact.
- **Layouts.** Split (table left, detail right) on wide screens, table with a modal drawer on medium, stacked on narrow. The detail
  pane is also the route `/screens/:id/results/:ligand`.

### 6.5 The table

**Columns** (default set; every column has a unit in its header and a direction arrow where order matters):

| Group | Columns | Notes |
|---|---|---|
| Identity | Rank, ligand (name, 2D thumbnail on hover or row expand), roles (control), flags | Controls pinned at the top with their own seed spread |
| Per engine, one group per engine with a left rail in that engine's colour **and** the engine glyph and name in the group header | **AutoDock-GPU:** ΔG (kcal/mol), ± spread across runs or seeds, Ki as a range, ΔG without torsional term, cluster population and number of clusters, free bonds (engine-confirmed). **GNINA:** Vina score, CNNscore, CNNaffinity, CNNvariance, which pose. **Vina-GPU:** Vina score. **Boltz-2:** binder probability, affinity value (log10 µM), confidence, pose-in-box. **DynamicBind:** affinity, lDDT, pose-in-box | Direction per column from the server (`lower_better` / `higher_better`) |
| Consensus | Consensus score, complete (yes or the missing term) | Only when two or more engines |
| Provenance | Flexibility cell, torsional term, heavy atoms from the actual structure, ligand efficiency with the stated denominator | Efficiency never uses the name length (F-NUM-5) |

Behaviours: multi-column sort (Shift-click), column chooser with saved views, sticky header and first column, row density
(comfortable 36 px, compact 28 px, never below 24 px target), keyboard grid navigation (arrow keys, Home and End, Space to
select, Enter opens the detail), selection with a count ("34 selected: export, compare, re-dock").

**Cell states.** Every cell is a `Figure` (8.6) with one of eight states. Examples: `-7.1` (value), `0.00` (a real zero), `not
available: engine did not report` (missing), `n/a: Boltz-2 has no box` (not applicable), `not finite (NaN)` (the engine reported
a value that is not finite; JSON `null` and CSV `nan` are no longer ambiguous because the API sends a state, 11.3), `waiting for
GNINA` (pending), `failed: over the limit (62 > 57)` (failed). A bare dash never appears.

**Control and margin.** The control row is pinned. "Beats control" is a filter with an explicit margin (default is the
control's own measured seed spread when replicates exist, otherwise a labelled assumed 1.0 kcal/mol, chip text: "assumed; run
replicates to measure"). The words "validated" and "lead" never appear; "hit" is only used for a filter the user defined.

### 6.6 Every number opens: the provenance popover

Focusing or clicking a figure opens a popover with the same five parts every time (M5):

```
  ΔG = -7.1 kcal/mol                                                      AutoDock-GPU 1.6 . pose 3 of 20 runs
  What it is      Estimated free energy of binding of the lowest-energy cluster. Lower is better.
  How             Estimated by the engine's scoring function; includes +1.49 for 5 free bonds (5 x 0.2983).
  How sure        about +-2 kcal/mol for this kind of score. As Ki: 6.2 uM, plausible 0.21 uM to 180 uM (+-2 kcal/mol = 29-fold)
                  Seeds: this ligand moved 0.4 kcal/mol across 3 seeds (replicates).
  Compare it with Only AutoDock-GPU scores from this screen (same protein, box and torsion model). Not with GNINA's.
  Source          DLG line 214, seed 3174426911, plan a3f9c2, engine confirmed 5 free bonds      [Open in the record]
```

Content is generated from server metadata (`/results/{ligand}/{engine}/explain?field=`), loaded on demand. For derived values
(Ki, efficiency) the formula and constants are shown (Ki = exp(ΔG/RT), T = 298.15 K, matching AutoDock's definition **[notes]**).
Ki is **always shown as a range** and never to false precision; ΔG ≥ 0 is not turned into "> 1 mM" (F-NUM-4). The popover is
reachable by keyboard and has an accessible name and description.

### 6.7 Receipts

Receipts are the interface's answer to "can I trust this run?". Each line is a claim the Plan made, the observation, and a
verdict. Verdicts: **confirmed**, **differs** (with the difference), **not verifiable** (the engine does not report it, said
plainly), **not applicable**.

| Receipt | Planned | Observed from | Notes |
|---|---|---|---|
| Free bonds per ligand | `BRANCH` count in the prepared file | AutoDock-GPU DLG "Number of rotatable bonds" minus flexible residues (I2) | GNINA: not verifiable (prints none) |
| Box | Requested centre and size | AutoDock-GPU DLG header "Grid center / size" | GNINA: not verifiable unless its log echoes it **[inf]** |
| Seed | Planned seed(s) | DLG "Random seed" and XML `<seed>` | |
| Engine version | Component version | DLG and `--version` output | The old UI hard-coded v1.5.3 against a v1.6 DLG (F-RUN-4) |
| Runs executed and stop reason | `nrun`, autostop | DLG: converged versus evaluation cap versus generation cap, as printed (R-8) | |
| Search budget | Automatic budget | Engine warning "set number of evals is X% of the uncapped heuristics estimate" | Surfaces as per-ligand badge ADG-BUDGET-CAP |
| Protein used | Prepared protein hash | Maps cache key, receptor hash in the run folder | |
| Command | Planned argument list | Executed argument list | Equal modulo temp paths |
| Frozen bonds held | Declared frozen set | Dihedral spread over poses within 1 degree (I11) | GNINA SDF demonstrated; AutoDock-GPU PDBQT **not implemented** **[notes]** |
| Pose inside the box | Box | Pose centroid and extent | Boltz-2 and DynamicBind: warns "pose landed outside your pocket" (DB-BLIND, B2-NOT-DOCKING) |
| Files | Expected outputs | Parsable, complete (`is_dlg_valid`) | A truncated DLG is not "finished" |
| Device | Planned GPU | Engine log | |

The Receipts tab shows a count per verdict and a list; a **differs** receipt is also a flag on the affected rows
(`ENGINE_DISAGREES`, `FROZEN_MOVED`) that **invalidates** the result visibly, not silently.

### 6.8 Charts, consensus and comparability

Charts use ECharts, modular imports, a fixed engine colour per entity (never repainted when a filter changes the series
count), thin marks, 2 px lines, markers of at least 8 px, a surface-coloured 2 px ring on overlapping marks, one axis per chart
(never dual axis), a legend whenever there are two or more series with direct labels for at most four, and a **table view** of
every chart (the accessible equivalent). Colour is never alone: engines also have a glyph and a name. The engine palette was
validated (8.2).

| Chart | Encodes | Interaction | Why it is here |
|---|---|---|---|
| Score distribution, one small chart per engine | histogram of the primary score; control as a reference line with its seed band; selected ligands marked | brush a range to filter; bin count adjustable | Spread and where the control sits |
| Scatter, any two numeric columns | default: engine A score against engine B score, equal axes with y = x; point colour neutral, optional "colour by free bonds" (sequential) or "status" | brush to select; hover shows the ligand | Cross-engine agreement. **One chart per engine pair; engines are never overlaid in one scatter** because all-pairs engine colours do not separate safely (8.2) |
| ΔG against free bonds | scatter with the 0.2983 per bond reference slope | brush | Makes torsion bias visible before ranking |
| Rank-correlation matrix | Spearman correlation between engines, diverging blue to red with a grey midpoint | click a cell to open the scatter for that pair | Engine agreement at a glance |
| Top-N overlap (UpSet-style) | which engines put each ligand in their top N | click a set to filter the table | Consensus confidence. Custom-built (ECharts has no UpSet) |
| Per-engine profile for a selected ligand | the ligand's normalised score per engine as aligned bars (a radar is offered as an option, as the plan asks, but is not the default because angle and area are weak encodings) | | Why this ligand ranked where it did |
| Seed spread | per ligand, dots per seed with a range, control highlighted | | Whether a difference is bigger than noise |
| Convergence (per ligand detail) | cluster histogram and run energies from the DLG | | Whether the best pose was found once or often (ADG-NOT-CONVERGED) |

**Cross-filtering** goes through one filter store: a brush on any chart becomes a visible chip in the filter bar and a URL
parameter, and the table, other charts and the count update. For up to about 100,000 points the page receives binary column
buffers for the plotted columns; beyond that the server returns density bins and the top N points (10.7).

**Consensus panel.** Terms (engine, field, direction, weight slider), normalisation (min-max or rank) with a one-line
explanation each ("Min-max: one outlier compresses everyone else. Rank: robust to outliers, ignores gaps between scores."), and the
sentence "Rescaled within this screen only; a ligand missing a term is left out and listed." The server returns the **normalised term
columns**, so the page computes only the weighted sum while a slider moves (instant, exact, no second normalisation
implementation); "Save these weights" asks the server to re-rank and records the choice. Presets: `dbsa` (affinity 0.5 higher is better,
lDDT 0.5), `vina+cnn` (Vina score 0.4, CNNaffinity 0.6), `dbsa-legacy` (clearly marked: **ranks the weakest binders first, kept only to
reproduce old results**), equal weights, custom **[notes: `consensus.py`]**. The preset id `vina+cnn` becomes `vina-cnn` (a `+` becomes a
space in a URL, `api-map.md` 3.4).

**Comparability chips** at the top of every results and compare view: same protein hash, same box, same flexibility policy, same
engine versions, same seeds (or replicates). A chip that is not "same" opens a plain sentence ("Run B used a box 3 times larger: scores
answer different questions"). **Ranking across different boxes or rigid versus flexible policies requires an explicit acknowledgement**
and is stamped on the chart.

### 6.9 The pose viewer, ligand detail and the Record

**Pose viewer** (Mol*, lazy-loaded). Receptor as cartoon with pocket residues, ligand as sticks with the ledger's bond encoding,
the box as a translucent outline, contacts typed (hydrogen bond, hydrophobic, halogen, ionic, metal) from Mol*'s computed
interactions (the installed `molstar` 5.13.1 contains `mol-model-props/computed/interactions` with hydrogen-bond, hydrophobic,
halogen-bond, charged and metal modules **[ran: inspected the package]**), per chain, and as a table linked to the 3D view. The
viewer reads PDBQT directly (Mol* has a `PdbqtProvider` **[ran]**) but PDBQT carries merged hydrogens and no bond orders, so the
server also converts each pose to **SDF with the atom map** (Meeko can rebuild an RDKit molecule from a PDBQT given the
SMILES **[inf, Meeko `RDKitMolCreate`, not exercised here]**) for bond-order-correct display and for the frozen-bond
check. Pose provenance is a sentence: "Pose 3 of 9 from GNINA: minimizedAffinity -7.1, CNNscore 0.68. The table shows pose 2, the best
Vina score; GNINA's own top pose is 1." (GN-RANK).

The **pose list** shows every cluster and run: rank, energy, cluster size, run number, RMSD to the best pose and to the reference
ligand if present. A shared-element transition carries a table row into the viewer (Framer Motion layout animation; none under
reduced motion, 8.5). "Poses outside your box" are flagged for Boltz-2 and DynamicBind.

**Ligand detail** has tabs: Overview (figures and flags), Poses, Contacts, Ledger (5.6), Engines (per-engine numbers and receipts),
Log excerpt (the ligand's own lines), Files (prepared PDBQT, SDF, poses, DLG/XML).

**The Record page** (`/screens/:id/record`) is the screen's identity and the best single place to learn what happened. Sections:
the Statement in past tense; the Plan sheet exactly as approved with its hash; **Environment** (host, GPU, driver, every component
with version and sha256, the `components.lock`); **Inputs** (hashes of protein and library, retained copies, sizes, "Verify:
the protein file on disk still matches"); **Commands** (the argument list per engine and batch, redacted); **Seeds** (effective);
**Timeline** (stage durations); **Receipts**; **Decisions** with times; **Failures and skips**; **Notes** (editable text and tags);
hashes `plan a3f9c2` and `result 91be07`. Actions: **Duplicate as new screen**, **Re-run with changes** (opens a draft and shows
the Plan diff), **Reproduce with the same seeds**, **Export record.json**, **Export script**, **Print**. "Reproduce" promises the
same inputs, versions, seeds and command lines; it does **not** promise bit-identical scores across GPUs **[inf]**.

### 6.10 Comparison

- **Plan diff first.** `/screens/:id/compare?with=<id>` starts with a structured diff of the two Records: protein, box, library,
  flexibility policy, engine parameters, seeds, versions, host. Differences are listed in words ("Box: 30 x 26.25 x 26.25 Å versus
  22.5 cubed"), grouped, and drive the comparability chips.
- **Result comparison.** Scatter of score A against score B per ligand with y = x and, when replicates exist, a seed noise band;
  Spearman and Kendall rank correlation; "biggest movers" table; overlap of the top N. Screens that are replicates of each other
  (same plan, different seeds) are grouped automatically and show spread.
- **Ligand comparison.** Select 2 to 4 ligands: side-by-side cards (figures, flags, ledger summaries) and a 3D overlay in one
  receptor frame with a differences table.
- **Cross-box and cross-policy guard** as in 6.8.

### 6.11 Exports

An export is a dialog that **shows exactly what will be produced before anything downloads** (no silent truncation, F-EXP-1;
downloads go through the browser, never to a server path, F-EXP-3):

```
  Export from "TR dimer"                       Scope:  (o) 34 selected  ( ) 412 matching the filters  ( ) all 1,204 (+3 skipped, 6 failed)
  [x] Table, CSV              1,204 rows, 38 columns, 410 KB         [ ] with a # header block (some tools cannot read it)
  [x] record.json             the sealed Plan, environment, commands, seeds, receipts, decisions
  [x] Poses, SDF              34 ligands, best pose each, properties include scores and flexibility fields
  [ ] Poses, PDBQT            keeps the torsion tree and remarks
  [ ] Protein + pose complex  PDB, one file per ligand
  [ ] Maps and grid file      AutoGrid maps, GPF, box
  [ ] Engine outputs          DLG, XML, GNINA SDF.gz
  [ ] Script                  bash or SLURM from this Record: every edited value appears (tested)
  [ ] Report                  self-contained HTML (print to PDF from the browser)
  [ ] Citations               the engines and tools that were used, as BibTeX
  Total about 12 MB                                                                             [Download as .zip]
```

The CSV carries **failed and skipped rows with their reasons**, a state column that distinguishes missing from not applicable from
not finite, flexibility fields, units in headers, and a trailing `record_hash`. Every non-CSV file embeds the plan hash.
Exports always include `record.json` by default so a file never travels without its provenance. Script export is generated from
the Record (today it takes a free-form config and covers AutoDock-GPU only, `api-map.md` 3.5), and a test asserts that every
edited value appears in the script (the VS_UI generator ignored the form, F-EXP-2).

---

## 7. Components, settings and doctor

### 7.1 Component manager (`/components`)

Implements the plan's "Install this engine" cards, Setup Wizard and Component Manager (`docs/PLAN.md` section 3).
It is the same wizard engine as `/setup` (plan, install, verify) used inside the shell.

Each component is a card in a group (Engines, Preparation, Runtime, Backends, Extras) with one of these **states** (a word, a
glyph, and the verified time):

| State | Badge | Primary action | Notes |
|---|---|---|---|
| Installed and verified | "Working, verified 12:31" | Verify now | "Verified" means the component's smoke test passed since its files last changed |
| Installed, not verified | "Installed, not tested since the update" | Verify | Never shown as green |
| Installed but not working | "Cannot start: missing libcudnn.so.9" | Repair | Decoded loader or glibc message and the component that provides the fix (3.7.8) |
| Not installed | "Not installed" | Install | Shows size and what it needs |
| Unavailable on this computer | "Cannot run here: needs glibc 2.35, this system has 2.31" | none, or "Use another computer" | Alternatives are listed; no remote execution promised |
| Update available | "Update 1.3.3 to 1.3.4" | Update | Shows what changes and the new size; pinned versions only, never `latest` |
| Interrupted or failed | "Install stopped at 62%" | Resume | |

**Component detail** (`/components/:id`): version, source URL, sha256, installed time, disk use, host fingerprint it was built or
verified for, what it requires and what requires it, the engines it provides, last check output, install log, and, for engines, the
**engine facts** (7.2). **Uninstall** shows dependents ("CUDA libraries is needed by GNINA and AutoDock-GPU") and refuses unless the
user removes them or chooses "Remove anyway" (the existing `--force`), and always states what is kept (caches inside the prefix are
removed with the component; user data never). **Rebuild** (Blackwell AutoDock-GPU, or after a GPU change) repeats the build with its
plan and honest size and time. A prefix that was copied from another machine is detected by its host fingerprint and the compiled
engine is marked "built for a different computer: Rebuild" (`install-map.md` row 35).

### 7.2 Engine facts: what this engine can do here

A panel on each engine's component page and available from the engine cards in Step 4. It is the home of the limits, so that no
other screen needs to contain one:

```
  AutoDock-GPU 1.6   built from source on 2026-10-13 for compute 12.0 (this GPU)       Working, verified 12:31
  Limits on this build            Probed 2026-10-13 12:30 by running it       [Probe again]
    Free bonds per ligand 57 (57 ran, 58 was rejected)     Atoms per ligand 256 (256 ran, 257 rejected)
    Atom types per ligand 32 (read from the source's defines.h)      Grid points per side 255, spacing at most 1.0 Å
  Quality caution                 Above about 15 to 25 free bonds scores move between seeds (measured, 31 ligands). [Evidence]
  Devices                         GPU 1: RTX 5070 Laptop (sm_120) . numbering starts at 1 for this engine
  Self-test                       Docked a 4-atom molecule in 1.2 s at 12:31   [Run again]
  Receptor                        rigid        Flexible residues: not available yet
```

Each limit shows its **source**, in order of trust (probe, the engine's headers, a table keyed by engine version marked
"unverified"), and the time it was checked (`flexibility.md` 6.6). If a limit is unverified it says so; the planner treats it as
advisory.

### 7.3 Doctor (`/components/doctor`)

A one-button diagnosis that returns a structured list (every item has an id, severity, a plain statement, the measured evidence,
and zero or more fixes), streamed over SSE as each check finishes. It also exists as `ligandry doctor` (same events). Checks:

| Id | Check | Fix offered |
|---|---|---|
| D01 | `state.json` readable and consistent with files; `.bak` present | Restore from backup or rebuild from files |
| D02 | Each component's `check` | Repair this component |
| D03 | Each engine's **smoke test**: a tiny real job, not `--version` | Repair, or the decoded cause |
| D04 | GPU probe through `cudart`: driver CUDA version, device count, compute capability, free VRAM | Update driver (with the exact command), reboot hint |
| D05 | Engine built for another GPU (the prebuilt kernels or the local build do not match the installed compute capability) | Rebuild (ADG-WRONG-ARCH) |
| D06 | Every binary's shared libraries resolve (`ld.so --list` equivalent), glibc and GLIBCXX symbols satisfied | Install the component that provides it, or "cannot be fixed by reinstalling" |
| D07 | Preparation environments import (RDKit, Meeko, gemmi, PDB2PQR) | Repair; show missing system libraries and their apt package |
| D08 | Disk free on prefix, data, cache, tmp; filesystem type | Free space options |
| D09 | Network hosts reachable (the list from 3.5) | Network settings |
| D10 | Environment pollution (`LD_LIBRARY_PATH`, `PYTHONPATH`, `VIRTUAL_ENV`, `CONDA_PREFIX` leaking into subprocesses) | Explains and sanitises for Ligandry's children |
| D11 | Stale lock, interrupted install journal, orphaned engine processes (engines run in their own session, so they can outlive the server **[inf]**) | Clean up (previews exact processes and files) |
| D12 | Screens left `running` with no active worker | Mark interrupted and offer Resume |
| D13 | Libraries referenced by screens that no longer exist; targets with missing files | Re-link or remove with a preview |

Rules: **Doctor never changes anything without a preview**, shows exactly which files or processes, and never deletes user data
(screens, libraries, targets). "Fix all that are safe" applies only the fixes marked reversible. "Copy diagnostics" shows the text first (3.7.8).

### 7.4 Settings

| Page | Content |
|---|---|
| **Appearance** | Theme (System, Dark, Light), contrast (Standard, More), density (Comfortable, Compact), motion (System, Reduce, Full), text size. Switching theme never reloads the page; the setting is stored locally (and ignored gracefully when storage is blocked). |
| **Storage** | The two folders: **software** (`~/.ligandry`) and **data** (screens, libraries, targets, grid cache). Usage by category (environments, components, caches, libraries, screens, grids) with bars and sizes. **Cleanup with preview**: "Grid cache: 3 entries, 710 MB, last used 4 days ago. [Delete]"; screens can be archived or deleted with their dependents listed. Nothing is deleted by an automatic rule. Sandboxed roots for "Add from a folder on this computer". |
| **Network** | Proxy URL, `no_proxy`, CA bundle, mirrors (Python index, conda channel alias, GitHub base URL), GitHub token (masked, stored with 0600 permissions), offline mode, and a **Test** button that tries every host with its purpose and timing. Each setting says which environment variables it sets for child processes (`HTTPS_PROXY`, `SSL_CERT_FILE`, `UV_NATIVE_TLS`, `GIT_SSL_CAINFO`, conda `ssl_verify`), so the effect is visible (`install-map.md` rows 42, 43). |
| **Devices** | GPU table: name, memory total and free, compute capability, driver, CUDA version; a switch to allow or exclude each GPU; per-engine numbering shown read-only ("AutoDock-GPU numbers from 1, GNINA from 0"). A test button runs the `cudart` probe. |
| **Policies** | Saved answers to classes of Decision (4.9): "Over-limit ligands: skip and list", "Unknown hetero groups: ask", "Receptor pH 7.4", "Seeds: choose a concrete random seed", default effort preset. Each shows where it was applied. |
| **Privacy** | Ligandry collects nothing. A table of every network connection it can make and when (GitHub, PyPI, conda-forge, Hugging Face on a Boltz-2 first run, api.colabfold.com when Boltz-2 uses the alignment server, RCSB when fetching by PDB code, Zenodo for DynamicBind weights), each with an allow switch. |
| **Expert** | A switch that reveals options with unassessed validity (ring opening below 7 atoms, raising the ring-size limit, letting a flexible-residue file be supplied once supported). Each option still shows its warning. |
| **About** | Ligandry version and build, every component version and licence, the **citations** for the engines and tools used in the last screen (BibTeX), "Copy diagnostics" (with preview), keyboard shortcuts. |

---

## 8. Design system

### 8.1 Principles

1. **Colour is data.** A hue means an engine or a state, never decoration. Brand, interactive and selection states use
   luminance and shape, not a brand hue.
2. **Instrument-panel calm.** Graphite surfaces, thin rules, strong type, generous numeric alignment. Density without clutter.
3. **Everything legible without colour and without motion.** Status = glyph + word. Engine = glyph + name. Motion = reinforcement.
4. **Numbers are typography.** Tabular figures, a fixed number format per quantity, units always visible, uncertainty near its value.
5. **Dark-first, light equal.** Both themes are designed, selected and validated; neither is an automatic inversion.

### 8.2 Colour

All values are **[ran]**-validated for contrast (the validator exports a WCAG `contrast()`), and the engine palette was checked
with the data-viz validator in both modes.

**Surfaces and text (CSS tokens, dark-first).**

| Token | Dark | Light | Contrast (primary text on it, dark / light) |
|---|---|---|---|
| `--canvas` | `#0E1116` | `#F4F6F8` | 16.08 / 16.75 |
| `--surface-1` (cards) | `#151A21` | `#FFFFFF` | 14.86 / 18.15 |
| `--surface-2` (raised, popovers) | `#1C232C` | `#F9FAFB` | 13.47 / 17.36 |
| `--surface-3` (hover, selected row) | `#26303B` | `#EBEFF4` | 11.39 / 15.71 |
| `--inset` (code, logs) | `#0A0D11` | `#EEF1F5` | 16.56 / 16.02 |
| `--border-subtle` (decorative) | `#28313C` | `#DDE2E9` | not required |
| `--border-strong` (inputs, controls; needs 3:1) | `#627389` | `#7C8898` | 3.61 on surface-1 / 3.60 |
| `--text-primary` | `#E9EDF2` | `#12161C` | 14.86 / 18.15 on surface-1 |
| `--text-secondary` | `#AAB4C2` | `#475264` | 8.34 / 7.90 |
| `--text-tertiary` (meta, units) | `#8B97A8` | `#5B6677` | 5.90 / 5.81 on surface-1; 4.52 on surface-3 (dark) |
| `--text-disabled` (non-essential, exempt) | `#5E6A7B` | `#9AA4B2` | 3.18 / 2.52 |
| Primary button | bg `#E9EDF2`, text `#0E1116` | bg `#12161C`, text `#FFFFFF` | 16.08 / 18.15 |
| Focus ring | 2 px `#FFFFFF` with 2 px canvas gap | 2 px `#12161C` with 2 px canvas gap | 18.91 / 16.75 on canvas |

The brand is monochrome: primary actions are high-contrast neutral, selection is a filled marker plus underline, not a hue.

**Status (fixed, never themed; always with glyph and word).** Fill and glyph colours from the validated reference palette; text
uses stepped variants to reach 4.5:1:

| Role | Glyph and fill, dark / light | Text, dark / light | Contrast of text |
|---|---|---|---|
| Confirmed or ok | `#0ca30c` / `#0ca30c` | `#4CC764` / `#006300` | 8.04 / 7.54 |
| Needs attention (warn) | `#fab219` / `#fab219` | `#fab219` / `#8A5A00` | 9.53 / 5.93 |
| Blocked or failed | `#d03b3b` / `#d03b3b` | `#FF7B72` / `#B42318` | 6.93 / 6.57 |
| Info | `#6da7ec` / `#1c5cab` | same | 6.98 / 6.63 |

The light-surface warn fill `#fab219` is 1.83:1, below 3:1 **by design**: it is never the only carrier of meaning (the triangle
glyph and the word travel with it). The "serious" orange of the reference palette is **not used** for status, which frees orange
for an engine.

**Engine accents** (fixed entities; one accent per engine; legend order is fixed as listed):

| Engine | Glyph | Light | Dark |
|---|---|---|---|
| AutoDock-GPU | hexagon | `#2a78d6` | `#3987e5` |
| GNINA | triangle | `#eb6834` | `#d95926` |
| Vina-GPU | diamond | `#1baf7a` | `#199e70` |
| Boltz-2 | circle | `#4a3aa7` | `#9085e9` |
| DynamicBind | square | `#e87ba4` | `#d55181` |

**Validation results [ran, `validate_palette.js`].** In this fixed order the adjacent pairs pass every hard gate in both modes
(worst adjacent CVD separation ΔE 9.2 light and 9.4 dark against a target of 8; worst adjacent normal-vision ΔE 27.6 light and 19.7
dark against a floor of 15; marks at least 3:1 against the dark surface). On the light surface three accents
(GNINA 3.20, Vina-GPU 2.82, DynamicBind 2.69) are below 3:1 on white, which obliges visible labels or a table view: every use of an
engine accent is next to its glyph and name, and every chart has a table view.

**The measured limit and the rule it forces.** Five categorical hues cannot all be told apart in one chart: all-pairs checks
fail in both modes (dark worst pairs: AutoDock-GPU with Boltz-2 CVD ΔE 1.9, Vina-GPU with DynamicBind 1.6, GNINA with DynamicBind normal-vision 11.6). A search of every 5-hue subset of the reference palette
found none that passes all-pairs, and the best ones use green, yellow and red, which collide with status. Of the ten 3-engine
subsets only two pass all-pairs in both modes: **{AutoDock-GPU, GNINA, Vina-GPU}** and **{GNINA, Vina-GPU, Boltz-2}**; no 4-engine
subset passes. Therefore:

- **R-C1.** An engine accent is always accompanied by the engine glyph and name. It is a redundant cue, never the only one.
- **R-C2.** Two or more engines are overlaid in one chart only for the two validated triples above. Every other combination uses
  **small multiples** (one panel per engine, shared axes, panel title).
- **R-C3.** A scatter between two engines uses neutral points; engine hues appear only on axis titles and panel rails.
- **R-C4.** Engine colour follows the entity: removing an engine from a view never repaints the others.

**Sequential and diverging** (for heatmaps and the correlation matrix): sequential is one blue hue light to dark; diverging is
blue to red with a neutral grey midpoint (`#383835` dark, `#F0EFEC` light) and equal steps per arm, from the reference palette.

**High contrast and forced colours.** A "More contrast" setting raises borders to `--border-strong` everywhere and text-tertiary to
secondary. Under `@media (forced-colors: active)`, surfaces use `Canvas`, text `CanvasText`, focus and selection `Highlight`, and
the bond encoding falls back to line style and glyphs (5.6), which is why it was never colour-alone.

**Token declaration (both theme scopes, as the validated approach requires):**

```css
:root { color-scheme: dark light; /* dark is the default */
  --canvas:#0E1116; --surface-1:#151A21; --surface-2:#1C232C; --surface-3:#26303B; --inset:#0A0D11;
  --border-subtle:#28313C; --border-strong:#627389;
  --text-primary:#E9EDF2; --text-secondary:#AAB4C2; --text-tertiary:#8B97A8;
  --eng-adg:#3987e5; --eng-gnina:#d95926; --eng-vina:#199e70; --eng-boltz:#9085e9; --eng-dynb:#d55181;
  --st-ok:#4CC764; --st-warn:#fab219; --st-bad:#FF7B72; --st-info:#6da7ec; }
@media (prefers-color-scheme: light) {
  :root:not([data-theme="dark"]) { --canvas:#F4F6F8; --surface-1:#FFFFFF; --surface-2:#F9FAFB; --surface-3:#EBEFF4;
    --inset:#EEF1F5; --border-subtle:#DDE2E9; --border-strong:#7C8898;
    --text-primary:#12161C; --text-secondary:#475264; --text-tertiary:#5B6677;
    --eng-adg:#2a78d6; --eng-gnina:#eb6834; --eng-vina:#1baf7a; --eng-boltz:#4a3aa7; --eng-dynb:#e87ba4;
    --st-ok:#006300; --st-warn:#8A5A00; --st-bad:#B42318; --st-info:#1c5cab; } }
:root[data-theme="light"] { /* same values as the light block above */ }
body { background: var(--canvas); color: var(--text-primary); }
```

### 8.3 Typography

- **Families:** Inter Variable for text; JetBrains Mono Variable for identifiers, commands, logs, hashes and seeds. Both SIL OFL 1.1
  (fontsource packages, version 5.3.0 **[ran]**), bundled by Vite into `ligandry/web/assets`; no CDN, no Google Fonts.
- **A defect found while checking offline fonts [ran].** The fontsource subsets of Inter and JetBrains Mono contain
  Latin, Latin-ext, Greek and others, and **do not contain `≤`, `≥`, `→`, `≈` or `✓`** (U+2264, U+2265, U+2192, U+2248, U+2713);
  the glyphs are absent from the files, so the browser silently substitutes a system font (DejaVu on Ubuntu) with different metrics
  for the symbols that appear in `ΔG ≤ −9.0`. Å, Δ, μ, ±, ×, −, ° are covered (Å, ±, ×, −, ° in the Latin subset; Δ and μ in the Greek
  subset). **Decision:** the build subsets the upstream Inter and JetBrains Mono (OFL) into one `ligandry-text.woff2` plus one mono file with a defined glyph set:
  Basic Latin, Latin-1, Greek letters used in science (α β γ Δ δ θ λ μ π σ φ ψ ω), arrows `← → ↑ ↓ ⇄`, math `≤ ≥ ≈ ≠ ± × ÷ − ∞ √ ∑`,
  super- and subscript digits, and `· • …`. The upstream glyph coverage of these symbols is **[inf]** (Inter is believed to cover them) and is
  checked by a build test. A second test fails the build when any non-ASCII character in the copy deck is missing from the cmap, so a fallback
  font can never appear unnoticed. Icons are SVG; there is no text glyph for a check mark.
- **Measured font sizes [ran].** Inter latin variable woff2 48 kB, Greek 19 kB, latin-ext 85 kB; JetBrains Mono latin 40 kB, Greek 9 kB.
  A typical English session loads the Latin files only (about 88 kB) because the subsets use `unicode-range`; our custom subset is expected to be of similar size
  **[inf]**. `font-display: swap` with `size-adjust` fallbacks avoids layout shift.
- **Scale (rem, 16 px root):** 12 (meta, never smaller) / 13 (dense tables) / 14 (UI body) / 16 (inputs, reading text) / 18 / 22
  (page title) / 28 / 36 (hero numbers). Titles and hero numbers use `clamp()` for fluid size; body does not. Line height 1.45 text, 1.3 tables.
- **Numerals.** Tables use tabular figures (`font-variant-numeric: tabular-nums`; Inter has `tnum` in the fontsource files **[ran]**); identifiers
  and seeds use the mono face. The Latin subset of Inter has no slashed zero (`zero` feature absent **[ran]**), so ambiguous strings
  (hashes, seeds) are mono.
- **Number formats (one place: `shared/lib/format.ts`; ESLint forbids `toFixed` elsewhere).**

| Quantity | Table | Popover | Rule |
|---|---|---|---|
| ΔG, Vina score (kcal/mol) | 1 decimal, true minus `−`, non-breaking space before unit | 2 decimals | No more precision than the stated ±2 kcal/mol uncertainty |
| Ki | range, 2 significant digits, units nM or µM chosen to keep each number between 1 and 999, for ΔG −7.1: "6.2 µM (210 nM to 180 µM)" | same + formula | Never "> 1 mM" for ΔG ≥ 0; never a bare point value |
| CNNscore, probabilities | 2 decimals | 3 | |
| CNNaffinity, pKd, log10 IC50 | 2 decimals | 3 | |
| RMSD, distances | 1 decimal Å | 2 | |
| Box | 2 decimals Å | | Always with grid intervals and points |
| Counts | grouped (`1,204`) | | |
| Time | "41 min", "2 h 5 min"; ranges "28 to 41 min" | | |
| Seeds, hashes | mono, never grouped | | Short hashes are 6 hex, full in popover |

### 8.4 Space, layout, elevation

- **4 px base** spacing: 0, 2, 4, 8, 12, 16, 24, 32, 48, 64. **16 px** side gutter at phone width, 24 px from tablet up, content
  maximum 1280 px; tables and the viewer use the full width. Breakpoints 480, 768, 1024, 1280, 1600; panels use container queries so a
  panel behaves the same in a split pane and a drawer.
- **Density:** comfortable (control height 36 px, table row 36 px) and compact (28 px rows). The WCAG 2.2 target-size minimum of 24 by
  24 CSS px is the floor even in compact; touch contexts use 44 px.
- **Radii** 4 (controls), 6 (cards), 10 (dialogs). **Elevation:** flat surfaces separated by 1 px rules; overlays (popover, menu, dialog,
  command palette) use `--surface-2`, a 1 px strong border and one soft shadow. A subtle backdrop blur may be applied to overlays only
  (`backdrop-filter`, with a solid fallback in `@supports not`), never behind data text, so contrast is computed against the solid colour.

### 8.5 Motion

Tokens: `--dur-fast: 120ms`, `--dur-base: 200ms`, `--dur-slow: 320ms`, graph-token travel 600 ms; easing `cubic-bezier(.2,.8,.2,1)` out and
`cubic-bezier(.4,0,.2,1)` in-out; layout spring `{stiffness: 420, damping: 38}`.

Rules: motion must (a) show **causality** (a ligand moving from Prepare to AutoDock-GPU), (b) show **spatial continuity** (a table row
becoming the viewer, a drawer sliding from its trigger), or (c) show **liveness** (the heartbeat dot). Never decorative loops. Never
motion that conveys information not otherwise available. Counters tick at most once per 250 ms and finish in 200 ms. Progress bars
never animate toward a value the server did not report.

**Reduced motion.** `prefers-reduced-motion: reduce` or Settings, Motion, Reduce: no transforms or flights (shared-element
transitions become instant cross-fades of at most 100 ms), graph tokens become static counters, skeleton shimmer becomes a static
placeholder, the 3D viewer does not auto-rotate, and Framer Motion is configured with `MotionConfig reducedMotion="user"` plus the
app setting. Focus movement and state changes stay instant. A test renders every route under reduced motion (10.9).

### 8.6 Core data components

**Figure** (the unit of every number). Props: value, unit, state, uncertainty, provenance, evidence, explain target. Eight states, each
with distinct text (never a blank, L6):

| State | Renders as | Example |
|---|---|---|
| value | the number and unit | `−7.1 kcal/mol` |
| zero | a real zero, shown as a number | `0.00` (torsional term of a rigid ligand) |
| estimated | tilde, evidence tag | `≈ 41 min` |
| missing | "not available" plus the reason | `not available: engine did not report` |
| not applicable | "n/a" plus why | `n/a: Boltz-2 has no box` |
| not finite | "not finite" plus what the engine said | `not finite (NaN)` |
| pending | waiting text | `waiting for GNINA` |
| failed | failure code and reason | `failed: over the limit (62 > 57)` |

**Provenance chip** (M4), seven kinds, glyph plus word (the word may be visually hidden in dense tables but is always in the
accessible name): `default` (hollow dot), `chosen by you` (filled dot), `preset` (stack mark), `derived` (ƒ), `detected` (probe mark),
`managed` (lock), `policy` (bookmark). Click shows the source and "Reset to default".

**Evidence tag** (M7), four kinds: **Measured here** (ruler glyph; "measured 2026-10-13 on 31 ligands, RTX 5070 Laptop"), **Your history**
(clock; "based on your last 3 runs on this GPU"), **Engine documentation** (book; "upstream README, not run here"), **Estimate** (tilde; "our
estimate, unverified"). The popover always names the source and date. A guideline that is older than the engine version it was measured on is marked **Stale** (10.9, test).

**Status chip:** glyph, word, and optional count; never colour alone. **Decision card** (5.8) and **Flag badge** (5.7) build on it.

### 8.7 Iconography

- **Library:** Lucide (ISC), tree-shaken, drawn at 16, 20 and 24 px with stroke width 1.75, `aria-hidden` unless the icon is the only label.
- **Custom set (about 24 SVGs, hand-drawn, same grid):** the five engine glyphs (hexagon, triangle, diamond, circle, square), the bond
  encodings (free with rotation mark, frozen with bar, cut with gap), the evidence glyphs, provenance marks, the Ligandry mark.
- **Brand:** a monochrome mark of a ring (ligand) held in an open bracket (pocket); versions for light, dark and forced colours; favicon
  adapts with `prefers-color-scheme`. **Illustrated empty states:** three monochrome line illustrations (no target, no library, no results)
  on `--text-tertiary`, used only where the next action follows. The landing page is `/setup` for new installs and Home afterwards; there is no separate marketing page.
- **No emoji, no icon fonts** (F-UX-1).

### 8.8 Tailwind 4 mapping

Tailwind 4.3.3 with the Vite plugin compiled a CSS-first `@theme` block in the bundle probe **[ran]**. Tokens live in CSS custom properties and
Tailwind utilities reference them, so a theme switch never touches class names:

```css
@import "tailwindcss";
@theme inline {
  --color-canvas: var(--canvas);          --color-surface-1: var(--surface-1);
  --color-surface-2: var(--surface-2);    --color-surface-3: var(--surface-3);
  --color-text: var(--text-primary);      --color-text-2: var(--text-secondary);  --color-text-3: var(--text-tertiary);
  --color-line: var(--border-subtle);     --color-line-strong: var(--border-strong);
  --color-adg: var(--eng-adg); --color-gnina: var(--eng-gnina); --color-vina: var(--eng-vina);
  --color-boltz: var(--eng-boltz); --color-dynb: var(--eng-dynb);
  --color-ok: var(--st-ok); --color-warn: var(--st-warn); --color-bad: var(--st-bad); --color-info: var(--st-info);
  --font-sans: "Ligandry Text", "Inter Variable", system-ui, sans-serif;
  --font-mono: "Ligandry Mono", "JetBrains Mono Variable", ui-monospace, monospace;
}
```

Components use semantic classes (`bg-surface-1 text-text border-line`); no raw hex outside `tokens.css` (ESLint and a CSS lint).

### 8.9 Component inventory and states

States column: **D** default, **H** hover, **F** keyboard focus (2 px ring), **A** active or pressed, **S** selected, **X** disabled
(with a reason in text, never only dimmed), **L** loading (skeleton, not spinner, where the shape is known), **E** error, **R** read-only
or managed, **M** empty.

| Component | Purpose | States | Notes |
|---|---|---|---|
| `AppShell`, `Rail`, `TopBar`, `RunBanner` | Frame | D, collapsed rail | Banner is sticky within a screen |
| `Button` (primary, secondary, quiet, danger) | Actions | D H F A X L | Label states the consequence; danger needs a consequence sentence |
| `IconButton` | Compact actions | D H F A X | Always has an accessible name and tooltip |
| `Field` (text, number, unit, select, switch, radio card, slider, segmented, file drop, textarea) | Inputs | D H F S X E R M | Label, unit, help, provenance chip, recommended band on sliders; errors under the field |
| `ParamField` | Schema-driven control | as Field + `requires`, warnings | Generated from engine metadata |
| `PresetPicker` | Presets as values | D S Custom | Always expandable to the values |
| `Statement` | Plan sentence | D, clause states default, chosen, decision | Clauses focusable links |
| `PlanPanel`, `PlanSheet` | Live and sealed Plan | L (partial), D | Same component, future and past tense |
| `DecisionCard`, `DecisionInbox` | Choices | open, resolved, stale | Consequence buttons |
| `FlagBadge`, `StatusChip` | Status | all severities | Glyph and word |
| `Figure`, `ProvenancePopover`, `EvidenceTag`, `ProvenanceChip` | Numbers | the eight states | |
| `StepRail` | Journey steps | not started, in progress, complete, needs decision, locked | Locked has a reason |
| `TorsionLedger`, `LigandDepiction`, `BondPopover`, `BondList` | Flexibility | focus per bond, S, X | Drawn from server geometry; list view always rendered |
| `BoxFields`, `BoxGizmo` | Pocket | D F E; gizmo keyboard nudges | Numeric first |
| `ReceptorReport`, `HeteroDecisionRow` | Target | D, needs you | |
| `LibraryFunnel`, `IntakeIssues` | Library | D, with counts | Every number opens its list |
| `LigandTable`, `ResultsTable` | Virtualised data | D H F S, sort, resize, density, L E M | Keyboard grid pattern |
| `FilterBar`, `FilterChip` | Visible filters | D, hidden-count text | Reflects URL state |
| `ChartFrame` (histogram, scatter, matrix, UpSet, profile, spread) | Charts | D, brush, L, M, table view | Table view always available |
| `PoseViewer`, `PoseList`, `ContactTable` | 3D | L, no WebGL fallback | Never required to complete a task |
| `PipelineGraph`, `StageNode` | Live run | idle, active, done, failed, skipped | Static under reduced motion |
| `ActivityFeed`, `LogViewer` | Messages | follow, paused, filtered | Virtualised, persisted source |
| `ReceiptsList` | Verification | confirmed, differs, not verifiable, n/a | |
| `InstallPlan`, `InstallStepRow`, `PrereqBlock`, `CommandPreview`, `StateCard` | Installer | pending, running, retrying, ok, failed, cancelled | Copy buttons; never a spinner without elapsed time |
| `ComponentCard`, `EngineFacts` | Components | the seven component states | |
| `Dialog`, `Drawer`, `Popover`, `Menu`, `Tabs`, `Tooltip` | Overlays (Radix) | open, closing | Tooltips supplement, never hold essential text |
| `CommandPalette` | Search and verbs | D, empty, no results | |
| `Toast` | Transient confirmations only | info | Never for science, errors or decisions |
| `ErrorPanel` | Four-part errors | scope: field, ligand, engine, page | Code and Copy diagnostics |
| `EmptyState` | Next action | per surface | Illustration plus one action |
| `Skeleton`, `Spinner` | Loading | | Spinner only for unknown shape, with elapsed text after 3 s |
| `Kbd`, `Term`, `Glossary` | Learning | | `Term` expands on first use |

---

## 9. Accessibility, performance, offline operation, error philosophy

### 9.1 Accessibility: WCAG 2.2 AA by construction

Accessibility is a property of the components, not a late audit. Every row below has an automated or manual test (10.9).

| Criterion | Decision |
|---|---|
| 1.1.1 Non-text content | Every chart has a **table view** and a one-sentence summary as its accessible description. Ligand pictures have the bond list next to them. The 3D viewer has a text summary of the pose and the contacts table; no task requires the viewer. |
| 1.3.1 Info and relationships | Landmarks (`header`, `nav`, `main`, `aside`); real `<table>`/grid roles with `aria-rowcount` and `aria-rowindex` for virtualised tables; fieldsets for radio cards; headings in order. |
| 1.3.4, 1.4.4, 1.4.10 | No orientation lock; text scales to 200%; reflow at 320 px and 400% zoom without two-dimensional scrolling except data tables and the viewer, which scroll in their own region. |
| 1.4.1 Use of colour | Status = glyph + word. Engine = glyph + name. Bond encoding = line style + mark. A test greps rendered output for status chips without a text node. |
| 1.4.3, 1.4.11 Contrast | All text tokens verified (8.2): primary at least 11.4:1, tertiary at least 4.5:1 on every surface. Control borders at least 3:1. Engine accents below 3:1 on white are always paired with a glyph and a name (the relief rule). |
| 1.4.12 Text spacing | Layout survives user line, letter and word spacing overrides; no fixed-height text containers. |
| 1.4.13 Hover or focus content | Popovers open on focus as well as hover, stay open while hovered, dismiss with Escape; they never hide the control that opened them. |
| 2.1.1, 2.1.2 Keyboard | Everything works by keyboard. The viewer is a focusable region; Escape returns focus to the page (no trap). Tables follow the grid pattern (arrows, Home, End, Page keys, Space selects, Enter opens). |
| 2.1.4 Single-key shortcuts | Single-letter shortcuts (`/`, `e`, `?`, `g` then letter) are active only when focus is not in a text field and can be switched off in Settings. `Ctrl K` is the one global chord. |
| 2.4.3, 2.4.7, 2.4.11 | Logical focus order; 2 px focus ring that never relies on colour; `scroll-padding` for sticky headers so focus is never obscured. |
| 2.5.7 Dragging | Every drag has a numeric or button alternative: the box gizmo has the number fields and nudge keys; chart brushes have range inputs in the filter bar; reordering uses move buttons. |
| 2.5.8 Target size | At least 24 by 24 CSS px everywhere including compact density. |
| 3.2.6 Consistent help | The same "Why?" affordance and command palette on every screen; help is content in the page, never a link away. |
| 3.3.1, 3.3.3 Errors | Four-part errors tied to the field (9.4). |
| 3.3.7 Redundant entry | Drafts store everything; no step asks again for what an earlier step knows. |
| 3.3.8 Accessible authentication | The setup token is handled automatically (3.4); no puzzles or transcription. |
| 4.1.2, 4.1.3 Name, role, value; status messages | Radix primitives for dialogs, menus, tabs, popovers. Progress is `role="progressbar"` with value text. A polite live region announces milestones at most every 10 s ("Prepared 600 of 1,204"); assertive only for blocking failures. |
| 2.3.3 Motion (enhanced) | Satisfied by 8.5 (reduce setting plus OS preference). |

**Screen-reader numbers.** `Figure` produces an accessible name from value, unit and meaning: "minus 7.1 kilocalories per mole,
AutoDock-GPU estimated free energy of binding, lower is better" (the visible `−7.1` stays terse). `Å` is spoken "angstroms".

**Assistive-technology matrix** for the manual pass each release: NVDA with Firefox and with Chrome on Windows (WSL users browse from
Windows), Narrator with Edge, Orca with Firefox on Ubuntu, VoiceOver with Safari for macOS clients. Automated axe checks (10.9) cover only a part of WCAG; they
are a floor, not the audit.

**Keyboard map (global):** `Ctrl K` palette; `?` shortcut sheet; `g` then `h` Home, `s` Screens, `t` Targets, `l` Libraries, `c` Components;
in tables `/` focus the filter bar, `e` export, `x` select; in the viewer `r` reset view, `Esc` leave.

### 9.2 Performance

**Measured baselines [ran]**, from a throw-away Vite 8.3.4 build (Rolldown) with real versions of the stack and a few real
primitives from each library (not the app):

| Chunk | Contents | Minified | Gzip |
|---|---|---|---|
| Shell | React 18.3.1, TanStack Router and Query, Framer Motion (domMax), six Radix primitives, cmdk, zustand, five Lucide icons | 515 kB | **168 kB** (123 kB without Framer Motion; it costs about 45 kB gzip) |
| Results | ECharts 6.1.0 modular (bar, scatter, line, heatmap, radar, custom; grid, tooltip, brush, dataset, legend, visualMap, dataZoom, aria; canvas) + TanStack Table 8 + TanStack Virtual | 805 kB | **264 kB** |
| Pose and Pocket | Mol* 5.13.1 `createPluginUI` with the default UI spec | 3,547 kB | **987 kB** |
| CSS | Tailwind 4 plus fonts-face rules (probe only, will grow) | 10.6 kB | 4.4 kB |
| Fonts | Inter Latin 48 kB, Greek 19 kB; JetBrains Mono Latin 40 kB, Greek 9 kB (woff2) | | |

**Budgets** (CI fails when exceeded; the probe numbers are the floor, the app adds code):

| Item | Budget |
|---|---|
| Shell JS on the first route | at most 250 kB gzip; Setup route at most 200 kB (no charts, no viewer; Framer Motion loaded lazily through `LazyMotion`) |
| Results chunk | at most 350 kB gzip, loaded only on results routes |
| Mol* | at most 1.1 MB gzip, loaded only when the Pocket step or a pose view opens; **prefetched on idle only after the user reaches Pocket or Results**, never on Setup or Home. A custom, slimmer plugin spec is a follow-up with a measured goal |
| CSS | at most 30 kB gzip |
| Text fonts | at most 120 kB for the Latin and symbols subset |
| Table | 60 fps scroll at 100,000 rows; sort or filter feedback at most 250 ms (server, p95); brush to table update at most 300 ms |
| Memory | results route at most 300 MB heap with a 100,000-row screen open |
| Lighthouse (production build served by `ligandry serve`) | at least 95 for performance, accessibility, best practices |

**Large libraries and tables.**

- **Server-driven table.** TanStack Table with manual sorting, filtering and paging; TanStack Virtual renders only visible rows (fixed row
  height, overscan 8); an infinite query loads pages of 200 and prefetches the next. No per-row Framer Motion, no per-row popover mounted
  until opened, `content-visibility: auto` on heavy rows.
- **Column buffers for charts.** Plotted numeric columns are fetched as binary typed arrays (`Float32`), about 3 MB for 100,000 rows and
  8 columns; ECharts renders them with `large: true` scatter and progressive rendering; histograms and rank matrices are computed by the
  server. Above roughly 250,000 rows the server returns density bins and the top N points instead (the threshold is a server setting
  reported with the results metadata, L2). A Web Worker holds the buffers and does consensus weighted sums and local brushing.
- **Depictions.** Thumbnails load lazily through `IntersectionObserver` in batches of 50, cached in an LRU of about 2,000, and cached
  on the server by canonical-SMILES hash; the page never asks for 100,000 pictures.
- **Library intake** at 100,000 SMILES took 0.96 s to ingest, but each page request re-reads a 9.4 MB `library.json` (0.16 s); the
  server needs an indexed store before the UI can promise instant paging (**[notes, ran]**, B9).
- **Log viewer.** A 20,000-line ring buffer in memory, appended in animation-frame batches at 10 Hz maximum, virtualised; older lines
  are fetched from the persisted log on scroll.
- **SSE coalescing.** Events are applied through pure reducers in batches; a flood of `log` events can never block input.

### 9.3 Offline operation

- The whole interface is static assets in `ligandry/web`: no CDN, no web fonts from the internet, no analytics, no remote images.
  The server sets a strict CSP: `default-src 'self'; img-src 'self' data: blob:; worker-src 'self' blob:; style-src 'self';
  connect-src 'self'`. Whether any directive must be loosened (an inline-style allowance, `wasm-unsafe-eval` or `blob:` workers for
  Mol*) is checked at integration and recorded in the CSP comment; React and Framer Motion set styles through the CSSOM, which a strict
  CSP allows **[inf]**.
- **A test blocks every non-localhost request** and walks every route; any attempted external request fails the test.
- Features that need internet are marked with a glyph and the reason and are disabled, not hidden: fetch by PDB code, the Boltz-2
  alignment server, GitHub-backed installs and updates. Whether the computer is offline is decided by the server's network check,
  not `navigator.onLine`.
- **Server unreachable.** The page keeps showing what it has, read-only, and says: "Lost connection to the Ligandry server at
  127.0.0.1:8000. Screens in progress stop if the server stopped. Start it with `ligandry serve`, then reload. [Retry]". It never
  invents status.
- Hashed assets are served `Cache-Control: public, max-age=31536000, immutable` and `index.html` with `no-cache`, so a Ligandry
  update takes effect on reload **[inf]** (server change, B1).

### 9.4 Error philosophy

1. **Four parts, always:** **What happened** (one sentence), **Why** (the cause, if known, with the evidence), **What it affects**
   (scope: this field, this ligand, this engine, this step, everything), **What to do** (one or more actions, with copy-paste
   commands where relevant). Example: "GNINA could not start. It needs libcudnn.so.9, which the CUDA libraries component provides. Affects
   GNINA only; AutoDock-GPU still works. [Install CUDA libraries] `E_LIB_MISSING`".
2. **Smallest scope.** A failure appears where it happened (beside the field, in the ligand row, on the engine node, on the install
   step). The page never replaces everything with an alert. There is no `alert()` anywhere (lint).
3. **Stable codes, machine-readable.** Every server error has `code`, `message`, `hint`, `scope`, `fix_actions[]` (section 11.5). Codes
   come from five families: install (`E_*`), preflight (`P*`), doctor (`D*`), engine warnings (`ADG-*`, `GN-*`, `VG-*`, `B2-*`, `DB-*`, `X-*`) and
   flexibility flags. The code is shown small, in mono, copyable. Every code has copy in the copy deck (a contract test).
4. **Failures are data.** Listable, filterable, exportable, retryable (6.3). A count never replaces the list.
5. **Never lose input.** An error never clears a form. A failed draft save keeps the change in the tab and retries visibly.
6. **Retries are visible.** "Attempt 2 of 5, next retry in 8 s". No hidden retry loops.
7. **Confirmations state consequences.** Destructive actions use a sentence naming exactly what is lost and what is kept, and a button
   that repeats it ("Stop and discard the batch"). Reversible actions do not ask; irreversible ones that are cheap to redo give an Undo
   for 8 s. Deleting a library or a screen lists its dependents.
8. **Toasts are for transient confirmations only** ("Copied", "Draft saved"). Never for a scientific fact, a failure, or a decision.
9. **Unexpected errors in the interface itself** say so honestly: "Something unexpected happened in Ligandry (code E_INTERNAL, id 7f3a).
   Your screens and files are safe: nothing was changed. [Copy diagnostics] [Reload]". An error boundary per route keeps the shell alive,
   and the id correlates with the server log.
10. **Validation timing.** Parse as you type, explain on blur, block only at decision gates (Start, Install). Server issues arrive with
    the Plan and are never invented by the page.

---

## 10. Frontend technical architecture

### 10.1 Stack and pinned versions

Versions below were read from the npm registry on 2026-10-13 **[ran]**; compatibility with React 18 was checked in each package's
`peerDependencies` **[ran]**. The `Verified` column says what was actually exercised in the bundle probe.

| Concern | Package | Version | Verified here | Notes |
|---|---|---|---|---|
| UI | `react`, `react-dom` | 18.3.1 | built | The owner's stack names React 18 |
| Build | `vite` | 8.3.4 | built | Requires Node 20.19 or 22.12+ (build time only; the shipped UI needs no Node, as the plan says) |
| Language | `typescript` | pin at scaffold | not exercised | Registry latest is 7.0.2; choose the version `openapi-typescript`, ESLint and Vitest all support |
| Styling | `tailwindcss`, `@tailwindcss/vite` | 4.3.3 | built with `@theme` | CSS-first tokens (8.8) |
| Primitives | `@radix-ui/react-*` (dialog, popover, tabs, tooltip, dropdown-menu, select, ...) | 1.x | built (6) | Install only the primitives used |
| Motion | `framer-motion` | 14.2.0 | built (domMax) | Behind `LazyMotion`; `MotionConfig reducedMotion="user"` |
| Server state | `@tanstack/react-query` | 5.104.2 | built | |
| Routing | `@tanstack/react-router` | 1.170.44 | built | Typed search params carry the "URL is the view" state. Fallback: React Router, if its maturity matters more |
| Tables | `@tanstack/react-table` | **8.21.3** | built | **Do not take the registry's latest 9.3.1 yet: its API no longer exports `getCoreRowModel`, `getSortedRowModel` or `getFilteredRowModel`, and the probe build failed on them [ran]. Evaluate v9 as a separate migration.** |
| Virtualisation | `@tanstack/react-virtual` | 3.14.18 | built | |
| Charts | `echarts` | 6.1.0 | built (modular) | Canvas renderer, `large` scatter |
| 3D | `molstar` | 5.13.1 | built (`createPluginUI`) | Needs Node 22+ to build; ships PDBQT reader and computed interactions [ran] |
| API types | `openapi-typescript`, `openapi-fetch`, `openapi-react-query` | 7.13.0, 0.17.0, 0.5.4 | types generated from the live OpenAPI | 1,234 lines for today's 20 paths [ran] |
| Client state | `zustand` | 5.0.15 | built | Only for cross-component UI state (brush, selection) |
| Command palette | `cmdk` | pin | built | |
| Icons | `lucide-react` | 1.56.0 | built (5 icons) | ISC |
| Fonts | `@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono` | 5.3.0 | inspected | Source for our custom subset (8.3) |
| Test | `vitest`, `@playwright/test`, `@axe-core/playwright`, `msw`, `@lhci/cli` | 5.0.4, 1.64.0, 4.13.0, 3.0.3, 0.15.1 | not run | Playwright's Chromium revisions cached on this host (`chromium-1234`, headless shell 1223, 1228, 1234) may not match 1.64.0; run `npx playwright install chromium` or pin to the matching release |

Licences are MIT, Apache-2.0, ISC, BSD-3-Clause and SIL OFL 1.1 for the fonts; `@axe-core/playwright` is MPL-2.0 (test-only, not
shipped). The About page lists the shipped licences from a generated file.

### 10.2 Repository layout

Follows `docs/PLAN.md` section 4 (`apps/web`, `packages`) and builds into the Python package so that no Node is needed on the target.

```
apps/web/
  index.html  vite.config.ts  package.json  tsconfig.json  eslint.config.js
  public/            logo.svg, favicon.svg (monochrome, scheme-aware)
  scripts/           build-fonts.mjs (subset + glyph-coverage test), gen-tokens.mjs (tokens.json -> tokens.css), gen-api.mjs
  src/
    main.tsx  app/               providers, router, shell, error boundaries, theme, motion config
    routes/                      one lazy file per route in 2.3 (thin: compose features)
    features/
      setup/                     wizard, preflight list, plan, install progress, state cards
      home/                      next-step card, health, recents
      targets/  libraries/       intake funnels, receptor report, ligand tables
      screens/
        draft/                   step components, plan panel, decision inbox
        flexibility/             mode cards, rules, ledger, assistant
        live/  results/  compare/  record/  export/
      components-manager/  doctor/  settings/
    entities/                    pure, framework-free domain code with unit tests
      plan/ (Plan types, clause rendering helpers)   flexibility/ (reason codes, flag catalogue, bond encoding)
      figure/ (state model, formatting)   units/ (Quantity, Å, kcal/mol)   consensus/ (weighted sum)   scores/
    shared/
      ui/                        design-system components (8.9), icons/, Figure, Statement, tokens.css (generated)
      api/                       client, query keys, error mapping, sse.ts, events reducers
      viz/                       echarts setup and theme, molstar adapter
      workers/                   columns.worker.ts (typed arrays, brush, consensus)
      lib/                       format.ts (the only number formatting), url-state.ts, a11y.ts, keyboard.ts, storage.ts (try/catch)
      copy/                      the copy deck: microcopy, flag and warning texts, error texts, keyed by id
  tests/                         vitest setup, msw handlers (recorded fixtures), playwright specs
packages/api-client/             openapi.json (checked in), schema.d.ts (generated), events.d.ts, fixtures/
```

`ligandry/web/` is the Vite output directory (`build.outDir`), produced in CI and in release builds, **not committed**.

### 10.3 Layering rules

`shared` imports nothing from `features`; `entities` imports only `shared/lib`; `features` import `entities` and `shared`; `routes` import
`features`. Enforced with ESLint boundaries. **Entities contain no React** and carry the unit-tested rules the page is allowed to have: how
to render a clause, which glyph a reason code maps to, how to format a number. They contain **no scientific thresholds** (L2); those arrive from the server.

### 10.4 Routing and URL state

TanStack Router with route modules lazy-loaded. Search parameters are validated by a schema per route and serialised compactly
(`v=1` prefix; filters as a small DSL such as `adg.dg<=-7;fb:0..31`; sort and column ids; selection ids are not stored beyond a hash
reference to a server-side saved selection when above 50). Decoding is total: unknown or stale state degrades to defaults with a
visible "Ignored 1 filter this version does not know". Navigation between steps keeps the draft id in the URL.

### 10.5 API client, types and enriched metadata

- `openapi-typescript` generates `schema.d.ts` from the server's OpenAPI document (3.1.0 today, 20 paths) **[ran]**; `openapi-fetch`
  and `openapi-react-query` give typed calls. CI regenerates the schema and **fails on any diff** with the checked-in
  `packages/api-client/openapi.json`, so server and interface cannot drift silently.
- **Two things OpenAPI does not carry today:** SSE event payloads (the generated type for `/api/runs/{run_id}/events` has no body
  schema **[ran]**) and engine schemas (returned as an untyped object). The server exposes both as typed models: the event union as a
  discriminated union returned by a documentation route so that it lands in `components.schemas`, and the engine description as a typed
  response (11.3). The client then has types for every event and every engine field.
- **Engine metadata drives forms.** `GET /api/engines/{id}/describe` returns, per parameter: `label`, `help` (one sentence), `unit`, `level`
  (basic, advanced, managed), `group`, `recommended` (a band), `hard` (limits), `requires`, `warnings` (rule ids), `engine_default`, `presets`
  with an evidence-tagged time; and per engine: capabilities in words (the three lines in 4.6), limits with source and time, receptor
  treatment, score definitions with unit and direction, flags like `receptor.flexible_residues`. The page contains a generic `ParamField`
  renderer and no per-engine form code.

### 10.6 Server state and SSE

**Principle: the snapshot is truth, events are hints and a feed.** The event buffer holds 20,000 events and drops early ones, resume
has an edge case that hangs (a client that already has the last event gets HTTP 200 and then silence), there is no keep-alive, the
named `end` event differs from the default stream, and numbering restarts after a restart (`api-map.md` 4.2 **[notes, ran]**). The
client therefore:

1. Loads `GET /api/runs/{id}` (extended snapshot) and renders from it.
2. Opens **one** `EventSource` per page scope (run, install, doctor, plan) through `shared/api/sse.ts`, the only place `EventSource` is
   constructed (lint). On each event it applies a pure reducer (live counters, activity lines, log ring buffer) and **invalidates** the
   relevant queries (`['run', id]`, `['results', id, ...]`) with coalescing (at most 1 per 500 ms per key).
3. Closes the stream on `run_finished` or the `end` event, and never reconnects after the terminal event (the hang above).
4. Watches a heartbeat: any data or a server comment line within 15 s keeps the heartbeat; 30 s of silence switches to snapshot polling
   every 5 s and shows "stream quiet".
5. Reconnects with exponential backoff and jitter, sends `Last-Event-ID`, and checks the server's `epoch` field; a new epoch means numbering restarted, so it discards its cursor and refetches the snapshot.
6. Never trusts event order for counts; counts come from the snapshot.

```ts
// shared/api/sse.ts (shape, not final code)
export function useEventStream<E extends {type: string; seq: number; epoch: string}>(
  url: string | null,
  opts: { onEvent: (e: E) => void; terminal: ReadonlySet<string>; heartbeatMs?: number; onQuiet?: (q: boolean) => void },
): { state: 'connecting' | 'live' | 'quiet' | 'closed' } { /* EventSource, backoff, epoch check, terminal close */ }
```

**TanStack Query keys** are hierarchical (`['screens']`, `['screen', id]`, `['results', id, queryHash]`, `['ligand', id, name]`, `['plan', draftId]`,
`['install', id]`, `['components']`, `['preflight']`). Defaults: `staleTime` 0 for run and install keys, 30 s for catalogue keys; mutations
return the new Plan and the page sets it into the cache directly. Queries that must not retry silently (installs, runs) use
`retry: false` and surface the error.

### 10.7 Heavy views

- **Results table:** `useReactTable` in manual mode; `useVirtualizer` for rows; `useInfiniteQuery` for pages (`pageParam` is a server keyset
  cursor, not an offset); a `ResultsQuery` object (sort, filters, columns, consensus weights) is the single source of the query key and the URL.
- **Charts:** a thin `ChartFrame` owns the ECharts instance, resizes with `ResizeObserver`, applies the theme from tokens, exposes the
  table view, and routes brush events to the filter store (zustand) which writes the URL.
- **Mol\*:** one `PluginUIContext` per viewer, created lazily, disposed on unmount (WebGL contexts are limited), receptor and ligand loaded as separate
  structures so the ligand can be swapped without reloading the protein; custom representations for the box and the bond encoding;
  Mol*'s own UI chrome is hidden and replaced by Ligandry controls so the accessible, themed UI is ours.
- **Workers:** `columns.worker.ts` receives typed arrays once and answers weighted-sum, histogram and brush queries; transferables,
  no copies.

### 10.8 Client state and forms

URL state (view), server state (drafts, plans, records), ephemeral state (open popovers, hover), and preferences (`localStorage` for
theme, density, motion, with `try/catch` and a working default when storage is blocked; never for anything that must persist reliably
or reach Claude or other tabs). A draft edit is a **JSON merge patch** with the draft's `ETag` (`If-Match`), so two tabs cannot overwrite each other silently;
a conflict shows "This draft changed in another tab. [See differences] [Keep mine] [Take theirs]". The patch queue is serialised per draft.

### 10.9 Testing and quality gates

**Layers.**

| Layer | Tool | What it covers |
|---|---|---|
| Unit | Vitest | `entities` (clause rendering, reason-code mapping, number formatting, consensus weighted sum, URL state encode and decode), SSE reducers, error mapping |
| Component | Vitest + Testing Library | Every component in 8.9 in every listed state; `Figure` eight states; accessible names; keyboard behaviour |
| Contract | Vitest | Generated types match recorded fixtures; **every flag id, warning id, error code and reason code returned by the server has copy**; every non-ASCII character in the copy deck exists in the font |
| API mocks | MSW with fixtures **recorded from the real server** (stub engines in CI, real engines when present) | Deterministic component and page tests |
| End to end | Playwright against `ligandry serve` with a temporary `LIGANDRY_HOME` and stand-in engines (as the existing Python tests do); a second tier runs with the real installed engines and is skipped when they are absent (as `tests/test_e2e_real.py`) | Journeys: setup, example screen, new screen to results |
| Accessibility | `@axe-core/playwright` on every route, light and dark, forced colours, 200% and 400% zoom; manual AT pass (9.1) | A floor, not the audit |
| Visual | Playwright screenshots of the design-system gallery (every component state) in dark and light | Regression of tokens and layout |
| Performance | Lighthouse CI against the built UI; a 100,000-row synthetic screen | Budgets in 9.2 |
| Offline | Playwright route interception blocking non-localhost | 9.3 |

**The honesty suite** (these tests exist to make the laws fail loudly; each is named after its law):

| Id | Test | Law |
|---|---|---|
| H1 | Seed every fixture with all eight `Figure` states; assert that no cell, tile or popover renders empty text | L6 |
| H2 | Static scan: `-xr`, `--rigid`, `toFixed(`, `alert(`, `new EventSource`, raw hex colours and magic engine limits (`57`, `256`, `32` as limits) do not appear in `src` outside their single permitted module | L2, L7 |
| H3 | The VS_UI scenario: upload a PDBQT with 0 branches; assert a Decision, a disabled Start and a result stamp after "Dock as is" | L5 |
| H4 | Over-limit scenario with fixtures from the real engine message; assert the engine's own text is shown, not "no DLG produced" | L7 |
| H5 | Macrocycle: `TORSDOF 0`, 14 branches: the page shows 14, the +4.18 term, and the mismatch note | L7 |
| H6 | Rigid acknowledgement: the RIGID stamp is present on every route that shows results of that screen, in exports, and in the Record | L5 |
| H7 | Every flag in a ligand's audit appears in the ligand row, the drawer and the export, and cannot be dismissed | L5 |
| H8 | Block-level Decision open: Start is disabled **and** a direct API call is refused (409) | L5 |
| H9 | A stale Plan (input file changed) does not start; the diff is shown | L1 |
| H10 | The sentence in the Statement equals the sentence in the Record for the same Plan | L9 |
| H11 | Stop reason: a run that hit the evaluation cap never shows "converged" | L7 |
| H12 | Script export contains every value edited in the form | L9 |
| H13 | No third-party request on any route | L10 |
| H14 | Reduced motion: no transform animation runs on any route | 8.5 |
| H15 | Receipts: every claim in the Plan has a receipt row or an explicit "not verifiable" | M8 |

**Release gate** also includes the unaided-task test and the comprehension probe (1.5), the manual AT pass, and zero axe violations of
serious or critical impact.

**Lint rules (custom):** `no-magic-limits`, `no-alert`, `no-raw-tofixed`, `no-direct-eventsource`, `no-raw-hex`, `figure-requires-provenance`,
`copy-id-exists`. The last checks that every `copy('...')` id exists in the deck.

### 10.10 Build, packaging and release

- `npm run build` writes `ligandry/web/`. The Python wheel must include it: today the wheel has no `ligandry/web/` and `install.sh`
  builds a launcher with no `uvicorn` (**[notes, ran]**). Required: package data for `web/**`, a `server` extra in the launcher, and
  a CI test `tests/test_packaging.py` that builds the wheel and asserts `ligandry/web/index.html` and its assets are inside (B1).
- The existing hosting test expects `<title>Ligandry</title>` and the SPA fallback (`tests/test_web_hosting.py`); the built `index.html` keeps that title.
- `ligandry serve` refuses to serve the placeholder page: if `web/index.html` is missing or is the 447-byte placeholder, it prints
  "This install has no web interface. Reinstall with the interface component" instead of an empty page.
- Tokens are generated from one `tokens.json` into `tokens.css` (both theme scopes, no drift) and into a TypeScript constant used by the
  ECharts theme, so charts and CSS cannot disagree.
- Source maps are not shipped. A `licenses.json` is generated from the lock file and shown in About. Versions are exact in `package.json` and
  `package-lock.json` is committed.

---

## 11. Backend endpoints and event types the interface needs

Today the working tree serves 20 paths (OpenAPI 3.1.0 **[ran]**: health, system, components, engines with schema and health, libraries
with paths and kmers, runs with events, results, results.csv, stop, pause, resume, restart, export/script). The routers `install`, `plan`,
`poses`, `receptors`, `samples` are registered and empty. Status column: **exists**, **extend**, **new**. Priority: **P0** blocks the
journey or a directive, **P1** needed for a credible product, **P2** later.

### 11.1 Blocking work items (referenced by letter and number elsewhere)

| Id | Work | Why | Pri |
|---|---|---|---|
| B1 | Package the web UI in the wheel; launcher env gets the server dependencies; CI packaging test; refuse to serve the placeholder; serve hashed assets as immutable and `index.html` as `no-cache` | A fresh install cannot open the interface today (`install-map.md` 1.1) | P0 |
| B2 | **The Plan**: draft store, `POST /api/plan`, audit worker (Meeko options, per-bond ledger, flags, limits), preparation cache keyed by `options_hash`, sealed Record at Start, invariants I1 to I15 | Directive 2; every "exactly what will happen" screen | P0 |
| B3 | Separate software prefix from data (`LIGANDRY_DATA`) | Repair or uninstall must never touch screens (`api-map.md` 9.1) | P1 |
| B4 | Install job model: streaming steps in their own process group, journal, lock, atomic `state.json`, cancel, retry step, structured events, micromamba bootstrap, checksum-verified resumable downloads, direct release URLs and pins, preflight checks, post-install smoke tests | Directive 1; every state in 3.6 | P0 |
| B5 | Extend `detect()`: Ubuntu version, glibc, WSL kind, RAM, per-filesystem disk, prefix filesystem, driver CUDA version via `cudart`, `nvidia-smi` stderr, OpenCL platforms, fetchers, affinity and cgroup limits | Compatibility in words (`install-map.md` 2.6) | P0 |
| B6 | Engine description, probed limits, self-test, decoded health; the five adapter defects (GNINA CNN enum, macrocycle atom types breaking the grid, DLG positive-energy clusters, engine errors at exit code 0, `lsmet` with heuristics) and box and spacing validation | `engine-params.md` section 5; L7 | P0 |
| B7 | Receptor analysis and preparation endpoints (gemmi worker; chains, hetero groups, altlocs, hydrogens, histidines, diff) | Steps 1 and 2 (`api-map.md` G1) | P0 |
| B8 | Persisted events and logs; reconcile `running` screens at start-up; event envelope v2 (epoch, keep-alive, terminal close without hang); extended snapshot | Live view, honest recovery (`api-map.md` 4.2, 9.2) | P0 |
| B9 | Results store that can sort, filter, aggregate and serve typed columns at 100,000 rows; indexed library store | 9.2 | P1 |
| B10 | Poses: serving, PDBQT to SDF with atom map, pose clusters and per-pose scores, DynamicBind pose collection, GNINA "best CNN pose" option, I11 frozen-bond verification | Pose viewer, Receipts (`api-map.md` G9) | P0 for AutoDock-GPU and GNINA |
| B11 | Session and request guards (setup token, cookie, Host and Origin checks); sandboxed file chooser; upload limits | R-17, 3.4 | P1 |
| B12 | Record: sealing, hashes, receipts, citations, exports and scripts generated from the Record for every engine | 6.9 to 6.11 | P1 |
| B13 | Time estimator and calibration store | M7, L8 | P1 |
| B14 | Streaming Meeko worker (per-ligand audit events as they finish); batch size chosen by estimated duration | 5.9, 6.1 | P1 |
| B15 | Honest control semantics; keep finished DLGs on stop | 6.2 (`api-map.md` 9.3) | P2 |
| B16 | Pocket-finder component; remote backends | 4.4; out of scope here | P2 |
| B17 | Doctor and storage endpoints | 7.3, 7.4 | P1 |
| B18 | Consensus with custom weights, normalised term columns, URL-safe preset ids | 6.8 | P1 |
| B19 | One machine-readable error contract | 9.4 | P0 |
| B20 | New CLI commands: `ligandry setup`, `open`, `bundle`; `install --offline`, `--from components.lock`, `update` (promised in `docs/PLAN.md` section 3, not built **[notes]**) | 3.3 | P0 for `setup`, P1 for the rest |
| B21 | Flexible receptor residues end to end (rigid and flexible receptor split, maps from the rigid part, torsion budget, GNINA `--out_flex`) | Until then the UI says "rigid" (4.3) | P2 |

### 11.2 Endpoints

All paths are under `/api`. Mutating requests require the session cookie (B11). Lists use cursor pagination
(`cursor`, `limit`, response `next`).

**Session, system, home**

| Method and path | Purpose | Status | Pri |
|---|---|---|---|
| `POST /session` | Exchange the one-time setup token for a cookie | new | P1 |
| `GET /health` | Liveness and version | exists | |
| `GET /system` | Host facts with source of each (B5); cached for 10 s because it takes 0.56 s today | extend | P0 |
| `GET /devices` | GPUs: stable id, name, memory total and free, compute capability, driver, CUDA, per-engine numbering | new | P1 |
| `GET /home` | The next-step card, health, recent screens | new | P1 |
| `GET /network/check`, `PUT /settings/network` | Reachability with timings and purposes; proxy, CA, mirrors, token | new | P1 |
| `GET /settings/policies`, `PUT /settings/policies/{id}` | Saved Decision policies | new | P1 |

**Preflight and install**

| Method and path | Purpose | Status | Pri |
|---|---|---|---|
| `GET /preflight`, `POST /preflight/recheck` | Checks P01 to P17: id, severity, measured value, source, fixes | new | P0 |
| `POST /install/plan` | Resolve goal, profile or components for this host: ordered steps with title, why, bytes, seconds, hosts, prerequisites, totals, will-not-touch, CLI equivalent. Dry run, no side effects | new | P0 |
| `POST /install` | Start from a plan id; `409` with the running install when locked | new | P0 |
| `GET /install/current`, `GET /install/{id}` | Resume information, journal state | new | P0 |
| `GET /install/{id}/events` | SSE install events (11.4) | new | P0 |
| `POST /install/{id}/cancel` (`mode: now or after_component`), `/retry-step`, `/skip` | Control | new | P0 |
| `GET /components`, `GET /components/{id}` | State enum, versions, `download_mb`, `disk_mb`, verified time, dependents, info versus caveat, coded reasons | extend, new | P0 |
| `POST /components/{id}/verify`, `/repair`, `/update`, `/rebuild`; `DELETE /components/{id}?force=` | Component actions | new | P0 |
| `POST /bundle`, `POST /install/offline` | Offline bundle create and install (checksums verified) | new | P1 |
| `POST /doctor`, `GET /doctor/{id}/events` | Diagnosis and repair | new | P1 |
| `GET /storage`, `POST /storage/cleanup/preview`, `/apply` | Usage and previewed cleanup | new | P1 |

**Engines**

| Method and path | Purpose | Status | Pri |
|---|---|---|---|
| `GET /engines` | Add version, health, last self-test, devices, limits summary | extend | P0 |
| `GET /engines/{id}/describe` | The enriched description (10.5) | new | P0 |
| `GET /engines/{id}/schema` | Keep; typed; deprecated in favour of `describe` | exists | |
| `GET /engines/{id}/limits`, `POST /engines/{id}/limits/probe` | Probed or documented limits with source and time | new | P0 |
| `POST /engines/{id}/selftest` | A tiny real job; result with timing | new | P0 |
| `GET /engines/{id}/health` | Keep; decode glibc, GLIBCXX and exec-format errors; cache briefly | extend | P0 |

**Targets, pockets, samples**

| Method and path | Purpose | Status | Pri |
|---|---|---|---|
| `POST /receptors` (multipart), `POST /receptors/fetch` | Upload or fetch by PDB code; returns an analysis id | new | P0 |
| `GET /receptors`, `GET /receptors/{id}`, `GET /receptors/{id}/analysis` | Chains, hetero groups, waters, altlocs, models, gaps, hydrogens, non-standard residues, bounding box | new | P0 |
| `PUT /receptors/{id}/preparation` | Decisions (chains, waters, hetero, altloc, pH, histidines) and the prepared diff, hash | new | P0 |
| `GET /receptors/{id}/structure?variant=original or prepared&format=` | Structure for the viewer | new | P0 |
| `POST /boxes/check` | Box checks, grid cost, per-engine limits, and library fit when a library is given | new | P0 |
| `POST /pockets/detect` | Pocket predictions (needs a component) | new | P2 |
| `GET /samples`, `POST /samples/{id}/open` | Labelled example target, library and screen built through the real parsers | new | P1 |

**Libraries**

| Method and path | Purpose | Status | Pri |
|---|---|---|---|
| `POST /libraries`, `POST /libraries/paths`, `POST /libraries/kmers` | Intake; returns the funnel and the issue lists; paths are limited to configured roots | extend | P0 |
| `GET /libraries/{id}` | Cursor paging, filters, descriptors, RDKit baseline, flags | extend | P1 |
| `GET /libraries/{id}/funnel`, `GET /libraries/{id}/issues?kind=` | Counts and the exact lists behind each number | new | P0 |
| `GET /libraries/{id}/ligands/{name}/depiction` | 2D geometry for the ledger (atoms, bonds, indices) | new | P0 |
| `POST /depict/batch` | SVG thumbnails by canonical-SMILES hash | new | P1 |
| `DELETE /libraries/{id}` | Refuse (409) with the list of screens that use it | extend | P1 |

**Drafts and Plan**

| Method and path | Purpose | Status | Pri |
|---|---|---|---|
| `POST /drafts`, `GET /drafts/{id}`, `PATCH /drafts/{id}` (merge patch, `If-Match`), `DELETE`, `POST /drafts/{id}/duplicate` | The screen draft | new | P0 |
| `POST /plan` | Compute the Plan from a draft or spec (11.3). Idempotent. | new | P0 |
| `GET /plan/{id}/events` | SSE progress of the audit for large libraries | new | P0 |
| `POST /plan/whatif` | What a patch would change (counts, ligands over limits) without applying | new | P0 |
| `GET /plan/{id}/ligands` (cursor, filters), `GET /plan/{id}/ligands/{name}/audit` | The per-ligand audit table and the full ledger | new | P0 |
| `POST /plan/{id}/ligands/{name}/freeze-preview`, `POST /plan/{id}/assist` | Result of freezing bonds or a rule; the assistant's proposals | new | P1 |
| `POST /plan/{id}/decisions/{decision_id}` | Choose an option | new | P0 |
| `POST /plan/checks/redock` | The optional redocking trust check | new | P1 |

**Screens (runs)**

| Method and path | Purpose | Status | Pri |
|---|---|---|---|
| `POST /runs {plan_id}` | Seal and start; `409` for open decisions or a stale plan (with the diff). The legacy body keeps working until removed | extend | P0 |
| `GET /runs`, `GET /runs/{id}` | Snapshot: expected totals, per-stage counts (in, done, skipped, failed), per-engine state, paused flag, `controls` semantics, flags, hashes, effective seeds, interrupted state | extend | P0 |
| `POST /runs/{id}/stop`, `/pause`, `/resume`, `/restart` | Control; responses carry the state and what was discarded | extend | P0 |
| `GET /runs/{id}/events` | SSE v2 (11.4) | extend | P0 |
| `GET /runs/{id}/log?engine=&ligand=&level=&after=&limit=`, `GET /runs/{id}/log.txt` | Persisted log | new | P0 |
| `GET /runs/{id}/record`, `POST /runs/{id}/record/verify` | The sealed Record; re-hash inputs | new | P1 |
| `GET /runs/{id}/receipts`, `GET /runs/{id}/failures` | Verification ledger; failures and skips | new | P1 |
| `PATCH /runs/{id}` (name, notes, tags), `DELETE /runs/{id}` (previews dependents), `POST /runs/{id}/duplicate` | Management | new | P1 |

**Results, poses, exports**

| Method and path | Purpose | Status | Pri |
|---|---|---|---|
| `POST /runs/{id}/results/query` | Sort, filter, columns, consensus, cursor; rows carry value states; total and hidden counts | new | P1 |
| `POST /runs/{id}/results/aggregate` | Histogram, 2D bins, correlation, overlap, spread | new | P1 |
| `GET /runs/{id}/results/columns?cols=&format=f32` | Typed binary columns for charts | new | P1 |
| `GET /runs/{id}/results`, `.../results.csv` | Keep; CSV gains failed and skipped rows with reasons and state columns | extend | |
| `GET /runs/{id}/consensus/presets`, `POST /runs/{id}/consensus` | Presets (URL-safe ids), custom weights, normalised term columns | new | P1 |
| `GET /runs/{id}/results/{ligand}` | All engines, flags, flexibility, receipts for one ligand | new | P1 |
| `GET /runs/{id}/results/{ligand}/{engine}/explain?field=` | Provenance popover content | new | P1 |
| `GET /runs/{id}/results/{ligand}/{engine}/poses`, `.../poses/{n}.{sdf,pdb,pdbqt,cif}` | Pose list (rank, energy, cluster, run, RMSD) and files | new | P0 |
| `GET /runs/{id}/receptor?variant=`, `GET /runs/{id}/box` | Receptor and box in the pose frame | new | P0 |
| `POST /compare` | Plan diff, comparability, correlations | new | P1 |
| `POST /runs/{id}/export {scope, items}` | Streaming zip of exactly what the dialog listed | new | P1 |
| `GET /runs/{id}/script?flavor=&format=`, `POST /export/script` | Script from the Record (all engines); legacy kept | new, exists | P1 |
| `GET /runs/{id}/citations` | BibTeX for tools used | new | P2 |

### 11.3 Key shapes (abridged)

**Plan** (`POST /plan`). The page renders this and nothing else.

```jsonc
{ "plan_id": "a3f9c2...", "spec_hash": "...", "status": "ready|blocked|computing",
  "completeness": {"audited": 1204, "of": 1204, "method": "all", "remaining_policy": null},
  "statement": [ {"id": "dock", "state": "chosen",
      "parts": [ {"t": "Dock "}, {"slot": "n_ligands", "v": 1204, "fmt": "int", "link": {"step": "library"}, "prov": "detected"},
                 {"t": " ligands ("}, {"slot": "flex_summary", "v": "all flexible: median 7 free bonds, at most 31", "link": {"step": "chemistry"}} ] } ],
  "target": {"id": "...", "sha256": "...", "chains": ["A","B"], "actions": [{"kind": "removed_waters", "n": 312}], "prepared_sha256": "..."},
  "box": {"center": [58.99,58.47,49.19], "size": [30,26.25,26.25], "spacing": 0.375, "intervals": [80,70,70], "volume_A3": 20672, "checks": [...] },
  "library": {"id": "...", "funnel": {"read": 1260, "parsed": 1236, "unique": 1204, "ready": 1204}},
  "flexibility": {"mode": "flexible", "rules": {...}, "summary": {"median": 7, "max": 31, "rigid": 0, "rigid_by_chemistry": 9},
                   "per_engine": {"autodock-gpu": {"ok": 1201, "needs_decision": 3}}, "ack": null, "histogram": [...]},
  "engines": [ {"id": "autodock-gpu", "version": "1.6", "params": [{"key": "nrun", "value": 20, "prov": "preset", "level": "basic"}, ...],
                 "argv_sample": ["autodock_gpu", "--filelist", "..."], "limits": {"max_torsions": 57, "source": "probe", "checked_at": "..."},
                 "estimate": {"low_s": 1680, "high_s": 2460, "basis": "measured", "n": 31}, "health": {"ok": true, "tested_at": "..."} } ],
  "preparation": {"tools": {"meeko": "0.8.0", "rdkit": "2026.09.1", "pdb2pqr": "3.7.1"}, "conformer": {"method": "ETKDGv3", "seed": 42, "optimise": "MMFF94"}},
  "seeds": [3174426911], "cost": {"disk_bytes": 1288490188, "maps_bytes": 37748736},
  "decisions": [ {"id": "d1", "kind": "over_limit", "scope": {"engine": "autodock-gpu", "ligands": ["..."]},
                  "options": [ {"id": "block", "label": "...", "consequence": "..."}, {"id": "skip", ...}, {"id": "assist", ...}, {"id": "reroute", ...} ], "chosen": null} ],
  "issues": [ {"id": "BOX-REF-IN", "severity": "warn", "scope": {"field": "box"}, "parts": [...], "evidence": "measured", "fixes": [{"label": "Grow box", "patch": {...}}] } ],
  "checks": [ {"id": "redock", "optional": true, "est_s": 20} ] }
```

**Decision**, **Issue**, **Fix** use the same `parts` rich-sentence format as the Statement, so copy lives on the server once.

**Engine description** (abridged): `{id, name, version, ligand: {flexibility: "flexible|predicted", torsion_limit: {...}}, receptor: {treatment: "rigid|predicted|moves",
flexible_residues: false}, region: "box|reference|none", score: {primary: {key, unit, direction, definition}, others: [...]}, capability_lines: [...],
limits: {...}, devices: [...], presets: [{id, label, values, time: {...}}], params: [{key, label, help, unit, level, group, type, default, engine_default, hard, recommended, requires, warnings, managed}], warnings: [{id, severity, rule, message_parts, evidence, fix}]}`.

**Result row and value states (L6).** Typed numbers stay numbers; the reason a value is not a number travels beside it:

```jsonc
{ "ligand": "benznidazole", "status": "done", "cells": {"adg.score": -7.1, "adg.torsional_term": 1.49, "gnina.cnn_affinity": null, "boltz2.affinity": null},
  "gaps": {"gnina.cnn_affinity": {"state": "not_finite", "why": "engine reported nan"}, "boltz2.affinity": {"state": "not_applicable", "why": "Boltz-2 not selected"}},
  "flex": {"free_bonds": 5, "engine_confirmed": 5, "model": "flexible", "frozen_by_you": 0, "fingerprint": "t5-a91c"},
  "flags": ["HIGH_TORSIONS"], "pose": {"engine": "gnina", "n": 2, "of": 9, "is_engine_top": false} }
```

A real zero is `0`; missing is `null` plus a `gaps` entry; there is never a `null` without a reason.

**Receipt:** `{id, claim, planned, observed, source: "dlg:214", verdict: "confirmed|differs|not_verifiable|not_applicable", ligand?, engine?}`.

### 11.4 Event envelope and types

Every event: `{ "seq": 41, "epoch": "e7", "ts": "2026-10-13T12:31:07.412Z", "type": "...", ... }`. `epoch` changes when numbering restarts
(a restart or a new process). The server sends an SSE comment line (`: keep-alive`) every 10 s and closes after the terminal event; a
client that already has the last event receives an immediate close, never silence. Timestamps in new events are ISO 8601 UTC strings.

**Run events.** Existing: `run_started`, `prep_started`, `log`, `prep_finished`, `engine_started`, `result`, `progress`, `paused`,
`resumed`, `engine_finished` (`done`, `stopped`, `not_installed`, `prep_failed`, `unhealthy`), `run_finished` **[notes: `runner.py`, `api-map.md` 4.1]**. New:

| Type | Payload | Used by |
|---|---|---|
| `run_sealed` | plan hash, seeds, engines | Live header |
| `prep_progress` | done, total, cached, skipped, failed, current ligand and its elapsed seconds | Pipeline graph; "embedding 47 s so far" |
| `prep_ligand` | ligand, audit summary (free bonds, flags, atoms) | Live ledger, Decision inbox |
| `grid_ready` | cache `hit` or `built`, bytes, seconds, key | Pipeline graph |
| `batch_started`, `batch_finished` | engine, batch index and count, ligands, estimated and actual seconds | Honest progress granularity |
| `ligand_result` | result with `cells`, `gaps`, `flex`, flags (supersedes `result`; the old one stays for one version) | Live results |
| `engine_warning` | id, engine, ligand?, structured message, evidence, raw line | Activity, badges (ADG-BUDGET-CAP) |
| `engine_rejected` | engine, ligand, code, **engine's own message** | "Over the limit" rows |
| `decision_opened`, `decision_resolved` | decision id, scope | Inbox |
| `receipt` | receipt object | Receipts tab |
| `device_sample` | gpu id, utilisation, memory used and total | Live gauge |
| `control_ack` | action, effective granularity, state (`pausing`, `paused`, `stopping`, `stopped`) | Buttons |
| `stage_counts` | per stage: in, done, skipped, failed | Graph |
| `stalled`, `recovered` | engine, seconds without output | Heartbeat copy |

**Install events** (`install-map.md` 6.3): `install.plan`, `install.started`, `component.started`, `step.started`, `step.skipped`, `step.progress`
(phase, bytes done and total, items, rate, ETA, indeterminate flag), `step.log` (batched, rate-limited), `step.retrying`, `step.finished`,
`component.verifying`, `component.finished`, `rollback.started`, `rollback.finished`, `needs_input` (root-only prerequisite with commands), `error`
(stable code, message, tail, remediation list), `install.finished` (`success`, `partial`, `failed`, `cancelled`).

**Plan events:** `plan.progress` (audited of total, current ligand), `plan.updated`, `plan.decision_opened`. **Doctor events:** `check.started`,
`check.finished`, `fix.proposed`, `done`.

### 11.5 Error contract

All errors: `{ "code": "E_DISK_FULL", "message": "...", "hint": "...", "scope": {"kind": "install|ligand|engine|field|page", "id": "..."},
"fix_actions": [{"label": "...", "kind": "command|link|button|patch", "command": "...", "needs_root": true, "patch": {...}}],
"evidence": "...", "request_id": "7f3a", "detail": "<legacy string>" }`. The legacy `detail` string stays for one version; pydantic
validation errors (a list in `detail` today, `api-map.md` 3.0) are wrapped into the same shape with `scope.kind = field`.

---

## 12. Risks and honest weaknesses

### 12.1 Risks

| Id | Risk | Effect | Mitigation |
|---|---|---|---|
| R1 | **Backend volume.** The design depends on about twenty backend work items (11.1). The interface cannot deliver its core value without B2, B4, B6 and B8. | A UI built ahead of the server drifts or lies | Contract first: OpenAPI plus fixtures recorded from the real server; CI fails on schema drift; vertical slices (Appendix C). A capability the server lacks is shown as "Not available yet", never hidden and never faked |
| R2 | **The Plan is a single point of correctness.** A server bug becomes a confident, wrong sentence. | Silent untruth, the exact failure we exist to prevent | Defence in depth: Receipts compare the Plan with engine output; invariants I2 and I11; golden fixtures from `flexibility.md` (12 molecules, 26 probes); tests H3 to H5; tool versions are in the Plan hash |
| R3 | **Audit cost at scale.** Embedding a 22-mer took 46.8 s and a 30-mer 130 s **[notes, ran]**; 100,000 ligands cannot be audited before Start. | A "preview" that is slow or incomplete | Streaming Plan with `completeness`, a random audited sample with a visible seed, a declared policy for the remainder, live Decisions; preparation cached by `options_hash`. **Unverified:** that a cheaper embedding gives the same torsion tree **[inf]** |
| R4 | **Per-bond freezing uses a private Meeko attribute** (`_bond_typer`, tested on 0.8.0 only **[notes]**). | An upgrade can break "freeze this bond" | Pin Meeko; golden tests keyed to Meeko 0.8.0 and RDKit 2026.09.1; fallback to rule-based freezing (every bond like this one) with the count shown |
| R5 | **Mol\* weight and effort.** 987 kB gzip for the default UI spec **[ran]**; no editable box gizmo exists in Mol*; custom bond colouring and shapes need custom representations. | Slow first open of Pocket or poses; schedule risk | Numeric-first Pocket step; lazy load and idle prefetch only after Pocket or Results; budget 1.1 MB; a slimmer plugin spec as a measured follow-up. A custom Mol* build was **not** measured |
| R6 | **Library versions are new and move fast.** The registry's latest TanStack Table (9.3.1) is incompatible with the stable API and failed the probe build **[ran]**; TypeScript 7.0.2, Vite 8 and Vitest 5 were not exercised together beyond a bundle probe. | Surprise breakage on scaffold | Exact pins (10.1); upgrades as separate, tested changes; TanStack Table stays on 8.21.3 until v9 is evaluated |
| R7 | **Evidence-tag debt.** Advice and estimates go stale (the 32-versus-57 torsion confusion was exactly this). | Misleading guidance with a tag that looks authoritative | Every tag carries engine version and date; CI marks advice older than its engine version as **Stale**; limits come from probes, not text |
| R8 | **Over-explaining.** Too many Decisions, flags and popovers can fatigue experts and slow the first run. | Users learn to click through; trust erodes | Severity tiers; at most three expanded Decisions; info-level facts live in the Statement, not as alerts; **Policies** pre-answer classes visibly; usability tests measure time to first screen and comprehension |
| R9 | **"No estimate yet" for three engines** (Vina-GPU, Boltz-2, DynamicBind were never run here). | Less helpful than a number | The first batch calibrates; estimates then use "Your history". Honesty over convenience (L8) |
| R10 | **Unverified engine facts** for the same three engines (limits, macrocycle support, memory) come from upstream documentation or inference **[notes]**. | Warnings that are wrong in either direction | Every such line is tagged Engine documentation or Estimate; the first install runs the calibration listed in `engine-params.md` A.6 |
| R11 | **Accessibility of dense scientific graphics.** | Charts and 3D are the hardest parts to make accessible | Table views, bond lists, numeric alternatives, no task requires the viewer. "AA by construction" is a commitment; **no assistive-technology user has tested this design** |
| R12 | **Local-server security UX.** Cookie and Host guards (3.4) can confuse users who reach Ligandry through unusual tunnels. | Locked-out first run | The terminal always prints a working link; `ligandry open` re-issues a token; remote access beyond localhost is out of scope here |
| R13 | **Font pipeline.** The custom subset assumes upstream Inter and JetBrains Mono contain the symbols (`≤ ≥ → ≈`). **[inf]** | Fallback glyphs if not | A build test checks glyph coverage against the copy deck; failure is loud |
| R14 | **WSL specifics are untested.** Browser on Windows, `explorer.exe` or `wslview`, localhost forwarding in mirrored mode, upload from Windows paths. | First-run friction on the owner's own platform class | Terminal prints the link whatever happens; test on the owner's WSL2 host first |
| R15 | **Install matrix is mostly inferred.** Native 20.04 and 22.04, old drivers, AMD or Intel OpenCL, aarch64, DynamicBind environment, multi-target Blackwell builds were not run **[notes]**. | Wrong promises in rows S05, S10 to S15 | Simulated-host tests with synthetic `SystemInfo` (the technique in `install-map.md` Appendix B) cover decisions, not real behaviour; every unverified row is labelled in the product ("not tried before") |
| R16 | **Copy lives partly on the server** (Statement, issues, Decisions). | Wording changes need a server release; localisation is harder | The format is structured parts keyed by ids, so a translation layer can be added client-side later; the static UI copy stays in `shared/copy` |
| R17 | **"Not verifiable" may dominate Receipts** for engines that report little (GNINA prints no torsion count). | Lower perceived value | Honest by design; the tab leads with what *was* confirmed; each "not verifiable" says why |
| R18 | **Policies could become silent by habit.** | The thing we forbade, one click removed | A policy is always named in the Plan, the Record and the results header ("policy 'Triage' skipped 3 ligands"); Settings, Policies lists its recent applications |
| R19 | **Scope.** About forty distinct states and screens. | Unfinished product | Appendix C stages value; each phase ends with a demonstrable journey and passing honesty tests |
| R20 | **One machine's measurements.** Every **[ran]** figure here came from a single WSL2 laptop (RTX 5070, 8 GB). | Estimates and budgets may not transfer | Calibration store (B13) replaces them with local history; budgets are re-measured on a second machine |
| R21 | **URL state across versions.** A shared URL may outlive its schema. | Surprise filters | Versioned prefix; total decoding; a visible "Ignored N filters" note |
| R22 | **Long Statements.** Complex plans produce long sentences. | The sentence stops being readable | Truncation to a headline with "Show full sentence"; the Plan sheet always has the full itemisation |

### 12.2 Weaknesses of this proposal, stated plainly

1. **It is a design, not a build, and nothing here has been put in front of a user.** "No documentation is necessary" is a hypothesis
   with a falsifiable test (1.5), not a result.
2. **It asks a lot of the server.** The honest interface is mostly the server telling the truth in a structured way. If B2, B4, B6 and
   B8 slip, the interface is a good-looking shell over today's gaps.
3. **The lens trades speed for correctness.** A first screen takes more steps than VS_UI's one-click demo; decisions interrupt. I accept
   this for directive 2 and soften it with the example screen, policies and the redocking shortcut, but an experienced user may still
   find it deliberate. The owner should judge whether it is *too* deliberate.
4. **Austere visual language.** Monochrome brand, colour reserved for meaning, wireframes instead of visual mock-ups. It reads as an
   instrument, but I have not produced visual designs, motion prototypes or the illustrated empty states, so "award-level" polish is a
   specification, not something evaluated.
5. **Colour has a measured ceiling.** Five engines cannot share one chart (8.2). That is a real constraint on cross-engine charts; I
   chose small multiples and neutral scatters rather than weaker colour.
6. **Several thresholds are placeholders**: the 15% "buried" check, the "Stale" age rule, the recommended `nrun` for 16 or more free bonds
   (the notes mark them inferred), the 1.0 kcal/mol assumed control margin. They are shown with their basis and must be calibrated.
7. **Some choices are contestable.** TanStack Router over React Router (young but typed search params serve the "URL is the view" idea); radar
   not the default per-engine profile (the plan lists radar); depiction geometry drawn by the page instead of server SVG (more work, better accessibility); server-side
   sentence generation. All are reversible.
8. **Not designed:** remote backends (SSH, SLURM, containers), multi-user use, the printable report layout, notifications beyond
   in-app, the pocket-finder component, flexible receptor residues (until B21).
9. **Install claims rest on one verified host** and a simulated matrix (R15).
10. **I did not build a prototype**; the only things executed are the checks listed in Appendix B.

---

## Appendix A. Copy deck (selected strings, final draft)

Keys are the ids the `copy()` helper and the contract tests use. Strings with `{...}` are filled from server data.

| Id | String |
|---|---|
| `statement.protein_rigid` | **The protein stays rigid.** |
| `statement.seed` | Random seed **{seed}**, {n} replicate(s). |
| `setup.sudo` | Ligandry never uses sudo. Run this in a terminal, then press Check again. |
| `setup.will_not_touch` | Will not touch: system files, your shell profile or PATH, other Python or conda environments, your GPU driver. |
| `setup.cancel.title` | Cancel setup? |
| `setup.cancel.body` | Finished and verified: {done}. These stay. In progress: {current} ({pct}% of {size}). It will be removed; the part already downloaded is kept so resuming is quick. Not started: {rest}. |
| `setup.cancel.confirm` | Cancel and remove {current}'s partial files |
| `setup.cancelled` | Setup was cancelled. Nothing is half-installed. |
| `setup.partial` | {ok} of {total} ready. {failed} could not be installed. |
| `setup.nogpu.title` | No NVIDIA GPU was found |
| `setup.driver.title` | Your NVIDIA driver is too old for this program |
| `setup.blackwell.title` | AutoDock-GPU must be built for your graphics card |
| `setup.offline.title` | This computer cannot reach the internet |
| `setup.disk.title` | Not enough free space |
| `target.hetero.needs_you` | We found {name} ×{n}. It may be a cofactor. Keep it as part of the protein, or remove it? |
| `target.receptor_flex_na` | Flexible side chains are not available yet. They do not work end to end today, and Ligandry will not show a control that cannot deliver. |
| `pocket.units` | Size is in ångströms. The grid needs an even number of steps, so {requested} Å became {snapped} Å ({intervals} steps of {spacing} Å). |
| `pocket.blind` | Searching the whole protein is much slower, and scores from different boxes answer different questions. Do not rank them together. |
| `library.funnel` | Read {read} lines → {parsed} molecules → {unique} unique → {ready} ready. |
| `library.pdbqt_supplied` | These files were already prepared by someone else. We read them but did not make them. Their free bonds are audited at the Flexibility step. |
| `engine.estimate.none` | No estimate yet. The first batch will tell us. |
| `engine.seed.help` | Docking is random. Fixing the seed makes this screen repeatable. Several replicates show how much the answer moves. |
| `flex.headline` | {n} ligands: {flex_summary}. Protein: {receptor}. Starting shape: {conformer}. |
| `flex.rigid.title` | Dock {n} ligands as rigid bodies? |
| `flex.rigid.body` | Each ligand will be docked in one fixed shape. Nothing bends during the search, AutoDock's torsional term will be 0, and the scores cannot be compared with flexible screens. This is sometimes right (rigid fragments, ligands you have already placed). For flexible molecules it answers a different, easier question. |
| `flex.rigid.confirm` | Dock {n} ligands as rigid bodies |
| `flex.overlimit.title` | {n} ligands are over {engine}'s limit ({limit} free bonds, {source}) |
| `flex.supplied_zero` | This file has 0 free bonds. Its structure suggests {k} rotatable bonds. |
| `flex.noop` | Your freeze rule matched no bond in this molecule. |
| `flex.amide_all` | Meeko can only release all amides in this molecule together. |
| `flex.penalty` | AutoDock adds {x} kcal/mol for these {n} free bonds ({n} × 0.2983). |
| `run.stop.confirm` | The batch in progress ({n} ligands, started {ago} ago) will be discarded and redone if you resume. Finished batches are kept. |
| `run.finished.problems` | Finished with {n} problems. |
| `run.interrupted` | This screen stopped when the server stopped. {done} of {total} were finished. |
| `run.stream_quiet` | No signal for {s} s. |
| `figure.missing` | not available: {why} |
| `figure.na` | n/a: {why} |
| `figure.not_finite` | not finite ({what}) |
| `ki.range` | {ki} (plausible {lo} to {hi}) |
| `compare.box_differs` | Run B used a box {k} times larger: scores answer different questions. |
| `receipt.not_verifiable` | {engine} does not report this, so it cannot be checked. |
| `error.internal` | Something unexpected happened in Ligandry (code E_INTERNAL, id {id}). Your screens and files are safe: nothing was changed. |
| `conn.lost` | Lost connection to the Ligandry server at {origin}. Screens in progress stop if the server stopped. Start it with `ligandry serve`, then reload. |
| `policy.applied` | Your policy "{name}" skipped {n} ligands. |

---

## Appendix B. What was verified here and what was inferred

### B.1 Executed in this session

| # | What | Result used in this document |
|---|---|---|
| 1 | Data-viz palette validator on the five engine accents, both modes, adjacent and all-pairs; pairwise table; search of all 56 five-hue subsets and all 3- and 4-engine subsets | Adjacent order passes; all-pairs fails; best 5-hue subsets use status hues; only {AutoDock-GPU, GNINA, Vina-GPU} and {GNINA, Vina-GPU, Boltz-2} pass as triples (8.2) |
| 2 | WCAG contrast of every text, border, status and focus token with the validator's `contrast()` | Table in 8.2 |
| 3 | npm registry: version, licence, `peerDependencies`, `engines` for about 30 packages | 10.1 |
| 4 | Throw-away Vite 8.3.4 project with React 18.3.1, TanStack Router, Query, Table 8.21.3 and Virtual, Framer Motion, six Radix primitives, cmdk, zustand, Lucide, Tailwind 4.3.3 (`@theme`), ECharts 6.1.0 modular, Mol* 5.13.1 `createPluginUI`, both font packages | Chunk sizes in 9.2; TanStack Table 9.3.1 import failure; Framer Motion cost 45 kB gzip |
| 5 | Inspection of `@fontsource-variable/inter` and `jetbrains-mono` 5.3.0 woff2 files with fontTools | Subsets, `tnum` present in Inter, no `zero` feature, no `≤ ≥ → ≈ ✓` glyphs (8.3) |
| 6 | Reading the installed `molstar` 5.13.1 package | PDBQT provider and computed-interaction modules exist (6.9). **Not run in a browser** |
| 7 | `openapi-typescript` 7.13.0 against the working tree's live `app.openapi()` | Types generate (1,234 lines, 20 paths); event and engine-schema bodies are untyped (10.5) |
| 8 | RDKit (from the `rdkit-meeko` environment, read-only) SVG of benznidazole | Per-bond classes `bond-N atom-i atom-j` and inline stroke colours (5.6) |
| 9 | `ligandry/web/index.html` is 447 bytes; `tests/test_web_hosting.py` expects `<title>Ligandry</title>` and SPA fallback | 10.10 |
| 10 | Read `consensus.py`, `api/app.py`, `api/plan.py`, `api/install.py`, `runner.py` event emission | Consensus semantics (4.6, 6.8), stubs, event names |

### B.2 Taken from the notes (their evidence tags apply)

Flexibility audit model, invariants, measured torsion counts and AutoDock-GPU limits (57 torsions, 256 atoms) and the 0.2983 per-torsion term
(`flexibility.md`, all **[ran]** there); engine parameters, presets and measured timings for AutoDock-GPU and GNINA (`engine-params.md`);
install matrix and verified building blocks (`install-map.md`); API behaviour, SSE defects, data model (`api-map.md`); VS_UI findings and
requirements (`vsui-audit.md`).

### B.3 Not verified (inferred, upstream-only, or untested)

Vina-GPU, Boltz-2, DynamicBind behaviour and times; native 20.04, 22.04, aarch64, old drivers, AMD and Intel OpenCL, mixed-GPU builds;
minimum driver numbers; CPU-only OpenCL docking; whether a cheap embedding preserves the torsion tree; Meeko PDBQT to RDKit conversion for
poses; frozen-bond verification on AutoDock-GPU poses; Mol* box gizmo, custom bond theme and its real bundle size; Inter and JetBrains
Mono glyph coverage of the science symbols in the upstream files; CSP loosening needs; fpocket as the pocket finder; behaviour on WSL
mirrored networking; all assistive-technology behaviour; all usability claims.

---

## Appendix C. Delivery order

Each phase ends with a demonstrable journey and passing honesty tests. Phases 1 and 3 carry the owner's two directives.

| Phase | Scope | Backend | Exit criteria |
|---|---|---|---|
| 0. Foundations | Tokens and font pipeline; component gallery with every state in dark, light and forced colours; `Figure`, provenance, evidence, `ErrorPanel`; generated API client and drift check; MSW fixtures from the real server; SSE module and reducers; lint rules; packaging | B1, B19 | `ligandry serve` serves the real built UI from a wheel; gallery passes axe and visual baselines; H2 passes |
| 1. Install | Preflight, wizard, live install, verification, cancel, resume, state catalogue S00 to S39, component manager, doctor | B4, B5, B17, B20 (`setup`) | A fresh Ubuntu 24.04 machine and the owner's WSL2 host install the docking profile entirely from the browser; every state in 3.6 has a test (simulated host or injected failing step); the real prefix is never touched in tests |
| 2. Target, pocket, library | Receptor report and decisions, 3D box, library funnel, drafts, example screen to Review (no engines yet) | B7, B9 (library index), B11 | Example screen reaches Review; pocket step fully keyboard-operable; funnel lists every dropped item |
| 3. Plan, flexibility, engines | Plan and Statement, ledger, rules, Decisions, assistant, engine cards from `describe`, estimator, Review and sealing | B2, B6, B13, B14 | The six VS_UI acceptance probes below pass; H3 to H10 pass; limits come from a probe |
| 4. Live and results | Live view, persisted log, results table, charts, pose viewer, Receipts, failures | B8, B9, B10, B12 (receipts) | 100,000-row budgets met; H1, H11, H13, H14, H15 pass |
| 5. Compare, export, polish | Compare, Record page, exports, consensus, Settings, citations, manual assistive-technology pass | B12, B18, B15 | Unaided-task test and comprehension probe pass (1.5); Lighthouse at least 95; zero serious axe violations |

**VS_UI acceptance probes** (`vsui-audit.md` section 7), each a Playwright test:

1. Dock the five sample drugs with defaults: every row shows the audited free-bond count (benznidazole 5 with Meeko **[notes]**) and "flexible".
2. A protein named `trypsin.pdb` with default box numbers and AutoGrid4 made to fail: the run fails at the Grids node with the reason; engine nodes read "not attempted"; no other maps are used.
3. A pose request for an unknown ligand: "No pose for this ligand" (404), never another molecule.
4. A library with a 99-mer, a halogenated molecule and a 34-torsion molecule: all three appear in the funnel with reasons.
5. AutoStop switched off: no row claims convergence.
6. Generate a script after editing the form: every edited value appears in it.
