# Ligandry Console: the instrument-panel proposal

Design proposal for the Ligandry web interface, installer experience and the backend it needs.
Lens: **instrument panel**. A command center for a computational chemist or HPC user who runs thousands of
ligands and wants live telemetry, density and speed, and who must still be able to use every screen without a manual.

- Written 2026-10-13 against the uncommitted working tree of `/home/aleff/vs/Ligandry` (version 0.1.0).
- Inputs: `docs/PLAN.md`, `README.md`, and all five notes in `docs/design/notes/` (`api-map`, `install-map`,
  `vsui-audit`, `engine-params`, `flexibility`). Where this document leans on a finding, it names the note.
- The product is called **Ligandry**. The UI concept is called **the Console**.
- No code outside this file was changed. Everything that ran for this proposal ran in `/tmp` scratch directories.

Owner directives (verbatim, they override everything else here):

1. "The interface should be state of the art and user friendly to the point no documentation is necessary. Including the
   installation process (it should also be as modular and compatible as possible considering multiple machine
   configurations, and for now only linux ubuntu)."
2. "VS_UI docked small molecules as rigid bodies - this should never happen; the user must have full control and know
   what is happening."

## 0. Reading guide, evidence tags, and what was actually run

**Tags** used in this document:

| Tag | Meaning |
|---|---|
| **[ran]** | I executed it while writing this proposal (list and numbers in Appendix C). |
| **[notes: x]** | Established by sibling note `x`. Those notes carry their own ran/read/inferred tags; I repeat only what I rely on. |
| **[infer]** | My inference or an upstream claim nobody ran here. Treat as a hypothesis to check before hard-coding. |
| **[new]** | Does not exist today. Backend or frontend work this design requires. |
| **[owner]** | A decision that belongs to the owner. I give a recommendation. |

**What I verified by running it for this proposal** (details in Appendix C):

- The five engine accent colours pass the dataviz validator under its strictest setting (all pairs, both modes, against the
  stated surfaces): worst colour-blind separation 8.4 (target 8), worst normal-vision separation 15.6 (floor 15), contrast at
  least 3:1. Text, status and focus tokens were contrast-checked with a script.
- Mol* 5.13.1 (MIT) has a PDBQT parser registered (not rendered by me), ships a contacts module (hydrogen bonds, hydrophobic, halogen, metal, charged,
  water bridges) and a PDBQT-plus-MOL2 docking-viewer sample. Full viewer bundle: 5.27 MB, 1.50 MB gzipped. This partly answers an open
  question in `api-map.md` section 11 and `flexibility.md` (the format is readable; rendering is untested).
- The fontsource "latin" and "greek" subsets of Inter and JetBrains Mono contain the angstrom sign (Å), Δ, ±, μ, σ, −, ×, °
  but **not** ≤ ≥ → ≈ ⁻. A naive font setup would render those from random system fonts (the VS_UI missing-glyph problem).
  Inter's variable font exposes `tnum` and `pnum`.
- Headless Chromium 151 from the cached Playwright build gives WebGL2 on this host (software SwiftShader), so Mol* can be
  end-to-end tested in CI here.
- `app.openapi()` can be generated in-process with no server: 20 paths, 23 operations, 10 schemas today. Type generation
  needs no running API.
- The existing hosting test already mounts the SPA route `/screens/new/target` (`tests/test_web_hosting.py`), so "screen" is the
  established word for a run and the route map below keeps that path.

**Not verified** (and flagged where it matters): everything about Vina-GPU, Boltz-2 and DynamicBind behaviour (none installed
here); how PDB2PQR and Meeko treat hetero groups; any usability claim (nobody has used this design); every rendering claim
(no pixels were drawn); Mol* box-drag interaction (not prototyped).

### 0.1 The proposal in twelve sentences

1. The whole UI is a projection of **one server-computed Plan document**; the browser holds no scientific rules.
2. Every screen starts with a **Sentence of record** in plain English that says exactly what will happen or did happen, and every word links to the control that changes it.
3. Every number is a **Readout**: value, unit, direction, and a provenance popover (measured here, engine output, computed, estimate, unverified).
4. A permanent **Status Strip** shows GPU, queue, disk, engine health and the count of **decisions waiting for you**.
5. Anything that needs the user's judgement (a ligand that would be rigid, an over-limit ligand, a missing system package) goes into one **Decision Queue**; nothing is ever decided silently.
6. Installation is a **power-on self-test**: checks light up one at a time, failures say what, why, what it affects and what to do, and system packages come as copy-paste commands with a "Check again" button.
7. Flexibility is a first-class, visible choice: a per-ligand **bond ledger** (torsion, frozen with reason, cut) drawn on a 2D depiction, counted against each engine's **probed** limits, and stamped on every result row and export.
8. Results use a server-windowed table designed to hold 60 fps at 100,000 rows (a target, not yet measured), linked charts, a pose viewer that colours bonds by their audit role, and a comparison tray with a "can these be compared?" verdict.
9. The command palette is the manual: every verb, every object, and "explain torsion" with an example from your own data.
10. The design is dark-first graphite and monochrome; colour is reserved for meaning (engine identity, state), and every colour pair was machine-checked.
11. The frontend is React 18 + Vite + TypeScript with generated API types, a `/__kit` component gallery that doubles as the visual-regression suite, and a **host simulator** so Playwright can exercise every row of the install compatibility matrix on this one machine.
12. The backend work is large: about 110 operations are listed (about 17 exist today in changed form, about 93 are new; the API has 23 operations in total today) and about twenty event types across four streams. Section 11 lists them, and section 10.9 gives a build order that lets the UI start on today's API.

---

## 1. Concept and the mechanisms that make documentation unnecessary

### 1.1 The metaphor

A good bench instrument has a **power-on self-test**, a **front panel that always shows its state**, a **readout for every
measured quantity**, and a **logbook**. It never does anything the panel did not announce. The Console is that, for virtual
screening. Three laws apply to every screen:

1. **Every state has a light and every light has a sentence.** A coloured dot never stands alone: it is a shaped glyph plus words ("Blocked: GNINA needs the CUDA libraries").
2. **Every number has a source.** Nothing is invented, defaulted silently or shown without a unit. A missing value reads "not available" with the reason; a zero from an engine is a value (`vsui-audit.md` R-5).
3. **Nothing happens that the Console did not say first.** Actions that change the world show a consequence receipt before they run. No fallback substitutes anything silently (`vsui-audit.md` R-4).

The name for the visual language is **graphite and signal**: neutral graphite surfaces, monochrome chrome, colour used only to
carry meaning (five engine accents, a small set of state lights).

### 1.2 Mechanisms (the concrete list)

These are components and behaviours, not intentions. Each is specified later and has a test.

| # | Mechanism | What the user sees | Replaces |
|---|---|---|---|
| M1 | **Sentence of record** | A structured sentence at the top of Review, the Live page and Results: "Dock **240 ligands** (median 6 torsions, max 41) into the **30.0 × 26.25 × 26.25 Å** box on **trypanothione reductase, chains A and B**. The protein is held **rigid**. Engines: **AutoDock-GPU** (Balanced) and **GNINA** (Balanced). About **45 min** on GPU 0 (estimate)." Built on the server from the Plan, so the UI has no copy of the rules. Each coloured segment is a link to the control that changes it. While editing, changed segments flash once and a diff chip shows the previous wording. | The README, a "summary" page, a changelog |
| M2 | **Readout with provenance** | Value, unit, direction arrow (lower is better / higher is better). Hover, focus or Enter opens a popover: where it came from (engine and file), formula if derived, when, and an **evidence chip**: `MEASURED` (on this machine), `ENGINE` (reported by the engine), `COMPUTED` (deterministic from other values, formula shown), `ESTIMATE` (model, with basis and range), `UNVERIFIED` (inferred or untested, for example every Vina-GPU time). `ESTIMATE` and `UNVERIFIED` chips are always visible; the others show on demand or via "Show provenance everywhere" in the palette. | Footnotes, an "Equations Guide" modal |
| M3 | **State lights with reasons, and no dead controls** | A disabled primary button is never silent: the reason is printed beside it ("Start is blocked by 2 decisions and 1 missing engine") with jump links. Disabled secondary controls carry the reason in the tooltip and in `aria-describedby`. | Greyed-out mystery buttons |
| M4 | **Consequence receipt** | Before install, start, stop, delete, rigid mode or repair, a dialog lists what will change, what will stay, what cannot be undone, and the exact command when one exists. The primary button repeats the consequence ("Stop and discard 180 ligands in flight"). | Confirmation dialogs that say "Are you sure?" |
| M5 | **Term hovercards with live examples** | Dotted-underlined terms (torsion, ΔG, Ki, autobox, cluster, CNNscore, seed) open a one-sentence definition. On pages with data they add "On your data" (for torsion: the ligand's rotatable bonds highlighted on its depiction). About 60 terms, one catalog. | A glossary page, tooltips that restate the label |
| M6 | **Visible, right defaults** | Presets (Fast triage, Balanced, Max accuracy) always show the exact values they set. Sliders show a **recommended band** separate from the **hard limit**. Values the Console decides itself (Managed) are listed read-only in the review. | "Read the engine's manual" |
| M7 | **Empty states that act, and a real example** | Every empty panel has one primary action. First run ends with "Run the example": a real screen on real engines that finishes in about a minute, so the UI is learned by using it. No tour, no coach-marks that block. | Onboarding tours |
| M8 | **Command palette as manual** | `Ctrl+K`: navigate, act (context-sensitive, each with its shortcut and a one-line consequence), find objects (ligand, screen, target), change settings, **Explain** terms. `?` lists the shortcuts valid right now. | A shortcuts cheat sheet PDF |
| M9 | **Four-part errors with a fix button** | What happened, why, what it affects, what to do, plus a button that does it when it can be done. Errors attach to the object they concern. | Stack traces, toasts that vanish |
| M10 | **One grammar for every object page** | Header = state light + name + sentence; body = panels; right = Inspector; bottom = Status Strip. The same verbs sit in the same places on every page. | Learning each screen separately |
| M11 | **Decision Queue** | One inbox, shown in the Status Strip (◆ 3) and in the launch bar, for every item that needs a human choice. Opening it walks through them one by one with the evidence and the options. | Warnings that scroll past |
| M12 | **Honest waiting** | Loading states name what they wait for and how long it usually takes. ETAs show their basis and range ("from 3 finished batches, 30 to 52 min"). Progress is never faked: where the engine reports only per batch, the UI says so. | Spinners |

### 1.3 What the Console deliberately does not do

- No guided tour, no modal "welcome", no marketing copy, no "learn more" link that is required to finish a task. Background links (citations, upstream project pages) exist but are never the only explanation.
- No emoji or emoji-like icons (VS_UI icons rendered as missing-glyph boxes on this host: `vsui-audit.md` F-UX-1).
- No defaults that decide a consequential question when information is incomplete. Where a choice has scientific consequences and the Console cannot know the answer (what to do with ligands that turn out to exceed an engine's limit on a 16,000-ligand library), the radio group has no preselection and the Start button says so.
- No modal alerts. No state that exists only in the browser (drafts, decisions and acknowledgements live on the server, so a reload or a second browser shows the same thing).

### 1.4 How we will know it works (acceptance, not hope)

"No documentation needed" is a hypothesis, so it gets a test: **five computational chemists who have never seen Ligandry,
six tasks, no help, no facilitator hints, screen recorded.**

| Task | Success criterion |
|---|---|
| Install Ligandry on a fresh Ubuntu 24.04 WSL2 host with an NVIDIA GPU | Reaches "Ready" with the engines the host supports, without leaving the terminal and the browser |
| Dock a SMILES file against a PDB code's pocket with two engines | Starts a screen and explains, unprompted, what "rigid protein" means for it |
| Find out how many torsions the largest ligand has and which bonds are frozen | Opens the bond ledger within 60 s |
| Make a deliberately rigid PDBQT (VS_UI style) visible | Notices the RIGID_BODY decision, chooses re-prepare |
| Find the three best consensus hits and export them as SDF with poses | Correct file within 3 min |
| Recover from a deliberately broken install (missing package) | Runs the shown command and "Check again" |

Pass bar: at least 24 of 30 task attempts complete without outside help; every failure is a finding that produces a UI change,
not a documentation page. [owner] to approve running this before release.

---

## 2. Information architecture and route map

### 2.1 Object model (UI words, API words)

| UI noun | API resource | Notes |
|---|---|---|
| **Target** | `/api/receptors` | Receptor file plus its analysis, the user's keep/remove choices and saved pockets. Reusable across screens (`api-map.md` G14). The stub router `receptors` exists. |
| **Pocket** | `/api/receptors/{id}/pockets` | Named box (centre, size, spacing), optionally with a reference ligand. |
| **Library** | `/api/libraries` | Exists. Gains server-side paging, validation and controls. |
| **Screen** | `/api/runs` | A run. The route prefix is `/screens` because the existing hosting test uses it. |
| **Draft** | `/api/drafts` [new] | An unfinished screen, server-stored. |
| **Plan** | `/api/plan` [new] | The computed preview of a draft. The stub router `plan` exists. |
| **Prep** | `/api/preps` [new] | The ligand-preparation and flexibility-audit job that a screen reuses. |
| **Component** | `/api/components` | Exists (read-only). Gains detail and actions. |
| **Install** | `/api/install` [new] | A background installation job. Stub router exists. |
| **Export** | `/api/exports` [new] | A background export job. |

### 2.2 Shell anatomy

```
+----------------------------------------------------------------------------------------------+
| (L) Ligandry   Bridge / Screens / TR vs 240 ligands          Ctrl+K  Search or run...   ?  (o)|  top bar, 44 px
+------+-----------------------------------------------------------------+---------------------+
| Rail |                                                                 |  Inspector          |
| 56px |   Workspace (the route)                                         |  360 px, docked or  |
|      |                                                                 |  overlay, collapsible
|      |                                                                 |  (ligand, provenance|
|      |                                                                 |   help, decisions)  |
+------+-----------------------------------------------------------------+---------------------+
| * API  GPU0 [####-] 71% 5.2/8.0 GB 62 C | Queue 1 run, 0 wait | <> 2 decisions | Disk 412 GB | AD GN VG B2 DB |  Status Strip, 28 px
+----------------------------------------------------------------------------------------------+
```

- **Top bar**: breadcrumb (always shows the object and its state light), palette trigger, `?`, theme/density quick menu.
- **Rail** (icon + label on hover or when expanded): Bridge, Screens, Targets, Libraries, Compare, Components; Settings at the bottom. `[` collapses it.
- **Workspace**: the route. Pages are layouts of **panels**; each panel has a title bar with its own actions and collapse. Panels can be rearranged on Bridge and Live only (saved per user in preferences); every other page has a fixed layout so that "where is X" has one answer.
- **Inspector**: one dock for the thing under the cursor or selected: ligand audit, run provenance, term definition, a pinned decision. `]` toggles it. It overlays instead of docking below 1280 px.
- **Status Strip** (`role="region"`, `aria-label="System status"`): every segment is a button that opens a popover with detail and "Open on Bridge". Fields:
  - connection LED (API reachable, SSE alive);
  - one mini-gauge per GPU (utilisation bar, VRAM used/total, temperature or "n/a");
  - queue (running, waiting);
  - ◆ decisions waiting (count, opens the Decision Queue);
  - free disk on the data directory (and a warning below 10 GB or 10 percent);
  - five engine monograms with LEDs (installed and healthy, installed and failing, not installed, unavailable here);
  - network chip ("Online", "Offline: downloads and Boltz-2 MSA server unavailable") from the server's own reachability probe, not `navigator.onLine`.

### 2.3 Route map

All routes are client-side; the server already falls back to `index.html` for unknown non-API paths (`api-map.md` section 2).
State that should be linkable (filters, sort, selected ligand, pose, open panel) lives in typed **search params**, so every view
can be copied as a link. These links work only on the machine that has the data; the UI says so on "Copy link".

| Route | Page | Job it does | Notes |
|---|---|---|---|
| `/` | **Bridge** | Command center: gauges, running screens, recent screens, engine health, decisions, quick actions | Redirects to `/setup` on a host with no engine installed and no skip flag |
| `/setup` | **Setup Console** | First-run install wizard (section 3) | Also reachable later from Components as "Add components" |
| `/setup/install/:installId` | Install progress | Live install, rejoinable after a tab close | Backed by `GET /api/install/current` |
| `/screens` | Screens | Table of all screens with bulk actions (rename, tag, star, duplicate, delete, export) | Search params: `q`, `state`, `tag`, `sort` |
| `/screens/new/target` | New screen, station 1 | Choose and analyse the target | `?draft=<id>` once the first edit happens |
| `/screens/new/pocket` | station 2 | Define the search box | |
| `/screens/new/library` | station 3 | Bring ligands in | |
| `/screens/new/engines` | station 4 | Choose engines, presets, devices | |
| `/screens/new/flexibility` | station 5 | Flexibility and chemistry review (section 5) | `?ligand=<name>` opens its drawer |
| `/screens/new/review` | station 6 | Plan, costs, decisions, Start | |
| `/screens/:id` | Screen | Redirects to `live` while active, else `results` | |
| `/screens/:id/live` | Live | Pipeline graph, gauges, funnel, warnings, log | |
| `/screens/:id/results` | Results | Table + charts + facets | `?q=`, `sort`, `cols`, `sel`, `ligand`, `pose` |
| `/screens/:id/results/:ligand` | Ligand detail | Full-page version of the Inspector (all engines, poses, audit, log excerpt) | Deep-linkable |
| `/screens/:id/consensus` | Consensus | Weights, rank correlation, overlap, profiles | `?preset=`, `w=` |
| `/screens/:id/ligands` | Ligands and prep | The preparation audit of this screen's ligands, failures and skips | Reuses the station 5 components read-only |
| `/screens/:id/provenance` | Provenance | Sentence, parameters, versions, commands, seeds, hashes, decisions, logbook | |
| `/screens/:id/files` | Files | Exports and artifacts of this screen | |
| `/compare` | Compare | Runs, ligands or poses side by side | `?runs=a,b` or `?pins=...` |
| `/targets`, `/targets/:id` | Targets | List; one target's analysis, pockets, history | |
| `/libraries`, `/libraries/:id` | Libraries | List; one library's intake report, ligands, controls | |
| `/components` | Components | Cards by group, install, verify, repair | |
| `/components/:id` | Component detail | Steps, sizes, limits, last self-test | |
| `/components/doctor` | Doctor | Checks, self-tests, diagnostics export | |
| `/samples` | Examples | Example projects | |
| `/settings/:section` | Settings | `general`, `appearance`, `keyboard`, `paths`, `network`, `server`, `about` | |
| `/__kit` | Component gallery | Dev and CI only: every component in every state | Excluded from the production build |

### 2.4 Navigation principles

- **Station rail instead of wizard modals.** The new-screen stations are normal pages with a left rail of six lights (empty, ok, needs decision, blocked). Any station can be opened at any time; the rail shows what is missing. Enter goes to the next station, Shift+Enter back.
- **The launch bar is always on the new-screen pages**: the Sentence of record (shorter at early stations), the Decision Queue count and **Start**. Start is enabled only when the Plan says `can_start: true`, and its label states the consequence.
- **Drafts autosave to the server** (debounced, 800 ms). Closing the browser loses nothing. "Duplicate as new screen" from any finished screen creates a draft with an editable diff against the original.
- **Back is always safe.** Browser back never discards a draft or a decision.
- **Responsive**: ultrawide (at least 1920 px) three columns with a docked Inspector; desktop 1280 to 1919; narrower than 1280 the Inspector overlays; tablet (768 to 1023) rail collapses to icons and tables scroll horizontally inside their panel; below 768 only the monitoring pages (Bridge, Live, Results summary) are laid out for use, the authoring stations show a notice "Use a wider window to set up a screen; you can still monitor and stop runs here". [owner] decision whether phone monitoring matters; it costs little because the Live page is built from panels.

---

## 3. First run and installation

Goal: from a bare Ubuntu machine to a finished example screen using only a terminal line and a browser, with no document
open, on any supported host, and with every failure explained where it happens. The installer is **one engine with two
renderers**: the terminal and the browser consume the same event stream (`install-map.md` 6.6), so they can never disagree.

### 3.1 Principles

1. **Preflight before any download, and the plan excludes what cannot work here.** The current installer plans GNINA on aarch64 and downloads 2 GB, or pulls 3.5 GB of CUDA libraries on a host with no GPU (`install-map.md` 1.3, 3.1). Unavailable components are shown as "Not available here" with alternatives, and never enter the executable plan.
2. **Failures are per component, not per plan.** One failed component does not abort the rest or roll back the finished ones (`install-map.md` 1.4). Rollback is for corrupt or incompatible results only, never for network failures.
3. **Nothing needs root, and the Console never asks for a password.** Root-only prerequisites are copy-paste commands with a reason and a "Check again" button. The installer never calls `sudo`.
4. **Every step has a plain-language title and a one-sentence reason**, written in the manifest (`title`, `why`), so the progress screen explains itself.
5. **Nothing leaves the prefix.** Software goes under the prefix (default `~/.ligandry`), user data under a separate data directory, caches inside the prefix by default so "disk used" and "uninstall" are honest. The only thing outside is an optional launcher link `~/.local/bin/ligandry`. Shell profiles are never edited.
6. **Honest time.** Downloads show bytes, rate and ETA; builds show elapsed time against the remembered duration on this machine; anything indeterminate says so.
7. **Resume, don't restart.** Downloads are `.part` files with HTTP Range resume in a persistent cache, with sha256 verification. A failed step retries alone.
8. **The same state again in the browser.** `ligandry status` and the Components page read the same journal.

### 3.2 Phase 0: the terminal bootstrap

Entry points (the release URL is an [owner] decision; I do not invent one):

```
sh install.sh                      # from a release archive or a checkout; web-first on a desktop, text installer on a bare TTY
sh install.sh --profile docking    # non-interactive plan, still opens the browser to watch
sh install.sh --yes --no-browser   # headless: install in the terminal, print the URL at the end
sh install.sh --offline bundle.tar.gz
ligandry install --from components.lock
```

What the bootstrap does (all of it needs no root and no Python on the machine; `install-map.md` 7.2):

| # | Step | Detail |
|---|---|---|
| 1 | Check the machine | `/etc/os-release`, `getconf GNU_LIBC_VERSION`, arch, free disk at the prefix, writable prefix, a way to fetch (curl, then wget, then `python3`). Stops here with an exit code and exact commands if something root-only is missing. |
| 2 | Get `uv` | A **pinned** `uv-<triple>.tar.gz` and its `.sha256` from the release URL (not the astral shell script), verified, extracted into `<prefix>/bin`. A failed fetch is reported with the host that failed (the current pipe masks it: `install-map.md` 1.2). |
| 3 | Make the launcher | `uv venv --python 3.12` (uv fetches a managed Python if the system has none). `uv pip install` the Ligandry **wheel with the server extra and the prebuilt web UI inside** from the release, a local file or a wheelhouse. This fixes the two P0 packaging defects: the missing `uvicorn` and the missing `ligandry/web` (`api-map.md` 9.26-9.27). |
| 4 | Start the server | `127.0.0.1` only, a random free port if 8000 is taken, a one-time setup token. |
| 5 | Hand over | Open the browser at `/setup`, or print the URL. |

**What the terminal shows** (illustrative values; plain text when not a TTY or `NO_COLOR` is set; colour and a single redrawn status line on a TTY;
`--json` emits the NDJSON event stream):

```
Ligandry 0.1.0 setup                                        full log: ~/.ligandry/logs/bootstrap.log

 1/5  This computer
      ok   Ubuntu 24.04.1 (WSL2), x86_64, glibc 2.39        ok   ~/.ligandry is writable (ext4, 444 GB free)
      ok   can download (curl)                              ok   github.com, pypi.org, conda-forge reachable
      ok   NVIDIA RTX 5070 Laptop GPU, 8 GB, driver 592.02 (supports CUDA 13.1)
 2/5  Tools Ligandry needs (no administrator rights, nothing outside ~/.ligandry)
      ok   uv 39 MB .................................................... done  (verified sha256)
 3/5  Ligandry itself
      ok   Python 3.12 + Ligandry 0.1.0 (web interface included) ....... done
 4/5  Starting the server
      ok   http://127.0.0.1:8000  (this computer only)
 5/5  Opening your browser
      ok   opened in your default browser (Windows, through WSL)

 Continue in the browser. Choose what to install there; this window stays open, shows
 what happens, and keeps Ligandry running.
   Not opened?  http://127.0.0.1:8000/setup#t=7f3a-91c2-ab40
   Prefer text? Press  i  for the installer in this terminal.        Stop Ligandry: Ctrl-C
```

While the browser installs, the terminal prints one line per component state change and a rate-limited progress line:

```
 14:02:11  rdkit-meeko   installed  (371 MB, 38 s)
 14:02:49  cuda-runtime  downloading  812 / 3670 MB   0.75 MB/s   about 64 min
 14:41:20  autodock-gpu  building for compute capability 12.0   elapsed 02:10 (last build here: 04:35)
 15:12:03  Ligandry is ready:  http://127.0.0.1:8000     Next time:  ligandry      (launcher: ~/.local/bin/ligandry)
```

**Failure screens in the terminal** (each ends with an exit code so scripts can react):

```
 1/5  This computer
      ok   Ubuntu 24.04.1, x86_64, glibc 2.39
      FIX  Missing: ca-certificates, curl, libgomp1
           These need administrator rights. Ligandry never asks for them. Run this, then run the installer again:

             sudo apt-get update && sudo apt-get install -y --no-install-recommends ca-certificates curl libgomp1 libx11-6 libxext6 libxrender1

           (exit code 20: needs system packages)
```

```
 1/5  This computer
      FIX  Cannot reach github.com (timed out after 10 s). pypi.org ok, conda-forge ok.
           GitHub hosts uv, GNINA and AutoDock-GPU, so nothing can be installed yet. Options:
             behind a proxy?          HTTPS_PROXY=http://host:3128 sh install.sh
             company CA certificate?  SSL_CERT_FILE=/path/to/ca.pem sh install.sh
             no internet here?        sh install.sh --offline ligandry-bundle.tar.gz   (bundle made with: ligandry bundle)
           (exit code 21: cannot reach the internet)
```

**Exit codes** (stable, documented in the `--help` footer and in the error catalog):

| Code | Meaning |
|---|---|
| 0 | Installed what was asked |
| 10 | Cancelled by the user (Ctrl-C or a Cancel in the browser), state is clean |
| 20 | System packages needed (commands printed) |
| 21 | Network unreachable or offline bundle missing |
| 22 | Not enough disk space (numbers printed) |
| 23 | Platform not supported (OS, arch, WSL1) |
| 24 | Prefix unusable (read-only, `/mnt/*`, spaces, no exec) |
| 30 | Installed with failures (list printed, `ligandry doctor` suggested) |
| 31 | Another installation holds the lock |
| 1 | Internal error (log path printed) |

**Security of the handover.** The install endpoints download and execute things, so they are protected: the server binds to
`127.0.0.1`, validates the `Host` header (DNS-rebinding), checks `Origin` on mutating requests, and requires a **one-time
token**. The URL carries the token in the fragment (`#t=...`, never sent over HTTP); the page exchanges it with
`POST /api/session` for an HttpOnly, SameSite=Strict cookie and strips the fragment. Reading status needs no token on
localhost. `ligandry serve --host 0.0.0.0` requires `--token` (`vsui-audit.md` R-17). [new]

**Headless host** (no `DISPLAY`, no `wslview`, SSH session): the bootstrap does not try to open a browser. It prints the URL and,
when it detects `SSH_CONNECTION`, the exact tunnel: `ssh -L 8000:127.0.0.1:8000 user@this-host`, then open
`http://127.0.0.1:8000/setup#t=...` on your own computer. `i` (text installer) is the default when stdin is a TTY and no
graphical session exists.

### 3.3 Phase 1: the Setup Console (browser)

Five steps in a left rail with the same lights as the new-screen stations. Enter advances, Shift+Enter goes back. The page
works with no internet because it is served by the local server.

#### Step 1. Self-test: "Checking this computer"

The checks run on arrival and light up one at a time (this is the instrument's power-on self-test: it is also why the user
trusts the result). Layout: a **host card** on the left, the **check list** on the right, a sentence on top that changes from
"Checking this computer... 9 of 17 done" to "This computer can run Ligandry. 2 things need your attention."

Host card for the reference machine: `Ubuntu 24.04.1 (WSL2) · x86_64 · 24 CPUs · 20 GB RAM · NVIDIA RTX 5070 Laptop GPU, 8 GB, compute capability 12.0 (Blackwell) · driver 592.02 (supports CUDA 13.1) · 444 GB free on ext4`.

Check rows (catalogue P01 to P17 from `install-map.md` 6.2; each row is `LED · name · measured value · one-sentence meaning · fix buttons`):

| Id | Row title | Block / needs you / warn | Fix actions the row offers |
|---|---|---|---|
| P01 | Operating system | unsupported OS (block); Ubuntu 20.04 or non-Ubuntu Linux (warn: limits) | Continue anyway (non-Ubuntu), Stop |
| P02 | C library (glibc) | block per component with `min_glibc` | shows which components are removed from the plan |
| P03 | WSL | WSL1: block GPU components | Copy `wsl --set-version <distro> 2` (run in Windows PowerShell) [infer: not run here] |
| P04 | Install location | not writable, `/mnt/*`, NFS/cifs, spaces or non-ASCII in the path: block | Choose another folder (path field with live validation) |
| P05 | Disk space | needs more than free: block; less than 15 percent margin: warn | Choose another folder, deselect components (live), Clean caches (preview) |
| P06 | Processor and memory | RAM below build need: warn (limits parallel build jobs) | none |
| P07 | Downloader | none of curl, wget, python3: needs you | Copy `sudo apt-get install -y ca-certificates curl` |
| P08 | Network | host unreachable: warn or block per component | Network settings (proxy, CA, mirrors), Test again |
| P09 | GitHub download quota | fewer than 10 left: warn | Add a token (Network settings) |
| P10 | uv | absent: info ("will be fetched, 39 MB") | none |
| P11 | conda-compatible tool | absent: info ("Ligandry will use its own 18 MB micromamba; your conda, if any, is left alone") | Use my conda instead (advanced) |
| P12 | git, make, C++ compiler | missing and a selected component needs it: needs you | Copy `sudo apt-get install -y git build-essential`; or "use tarball and conda compilers" when the manifest allows |
| P13 | System libraries | `libgomp1`, `libx11-6`, `libxext6`, `libxrender1`, `libOpenCL.so.1` missing for a selected component: needs you | Copy block, Check again |
| P14 | NVIDIA GPU | see cases C4 to C7 | per case |
| P15 | OpenCL | loader or platform missing: info or needs you | Copy block, or root-free `pocl` option |
| P16 | Environment | `LD_LIBRARY_PATH`, `PYTHONPATH`, `VIRTUAL_ENV`, `CONDA_PREFIX` set: info ("Ligandry runs its tools with a clean environment") | none |
| P17 | Administrator rights | shown only when system packages are needed: info ("Ligandry never uses them; you run the command") | none |

Plus one **speed row** that is not in the catalogue [new]: a 3-second sample download from the largest host the plan needs,
so the plan can state honest durations: "Download speed from github.com: 0.9 MB/s. GNINA (1.96 GB) would take about 36 min."
(On this host the same hour gave 0.9 MB/s and 60 KB/s: `install-map.md` 1.5, so the row can be re-run and the plan shows a range.)

Fix actions are typed (`command`, `button`, `link`, `recheck`) and rendered by one component, **CopyCommand**: monospaced block,
a copy button, the sentence "Why you need it: X", whether it needs administrator rights, and a **Check again** button that
re-runs only the checks the command affects. Never a password field.

#### Step 2. "What do you want to install?"

- **Recommended for this computer** is preselected, computed from the host: hardware-compatible engines plus their prep tools. For the reference host (RTX 5070, WSL2): core, rdkit-meeko, openbabel, autogrid4, cuda-runtime, autodock-gpu (built for your GPU), gnina. About 7 GB including the 1.5 GB build environment (`install-map.md` 2.7: `docking` profile 7,205 MB minus vina-gpu).
- Profile chips above the list: Recommended, Minimal, Docking, Full, HPC worker, Pick myself. Each shows its total for this host.
- **Component cards** grouped Core, Engines, Prep tools, Backends, Extras. Card anatomy: checkbox, name, one-sentence description, size as `download · on disk` (computed at plan time, not the static `size_mb`), time estimate with basis, compatibility rating with the **reason in words**, dependency chips ("needs core", "needs CUDA libraries (3.6 GB), because GNINA needs cuDNN to start"). Required dependencies are checked and locked with "required by GNINA". Conditional dependencies are resolved and explained.
- Rating semantics (fixing `install-map.md` 1.3 and `api-map.md` 3.2): `ok`, `caveats` (something the user should know that costs them), `unavailable here` (with alternatives). Informational notes are shown as notes and never demote a rating (the installed, working Blackwell AutoDock-GPU is currently rated "caveats" only because of an info note).
- Cards for the reference host's non-recommended components:
  - **Vina-GPU**: "Unavailable here. It needs OpenCL and this WSL2 GPU exposes CUDA only. Run it on a native Linux GPU machine." No checkbox.
  - **DynamicBind**: "Not expected to run on this GPU. It pins PyTorch 2.0 with CUDA 11.7, which has no kernels for compute capability 12.0 (unverified: nobody has installed it here). [Install anyway] [Why?]" Default off, the install is allowed because rating is advisory (PLAN: `detect()` is advisory) but the card says what will happen.
  - **Boltz-2**: "Needs a GPU with plenty of memory. Yours has 8 GB; large proteins may not fit (unverified). 6 GB download. The first run downloads model weights. It sends your protein's sequence to a public MSA server unless you set your own."
- Live recomputation: every toggle updates totals, the disk bar, the system-package block (only what the selection needs) and the plan.
- Always visible: the **equivalent command** (`ligandry install --with gnina,autodock-gpu ...`) and "Save as components.lock" (reproducible installs on other machines).

#### Step 3. "Review the plan"

An ordered list of steps with title, reason, size and estimated time; a total with range; the **Where** panel; and the **What this will not do** panel. (Numbers in the mockup are illustrative.)

```
 Plan: 7 components, 31 steps, about 6.4 GB download, 7.9 GB on disk, 34 to 70 min at your current speed
  1  Tools           micromamba   Why: AutoGrid4 and Open Babel come from conda-forge; this avoids touching your conda.   18 MB
  2  Prepare ligands rdkit-meeko  Why: builds 3D ligands and their torsion trees.                                          371 MB
  ...
  6  Build AutoDock-GPU for your GPU  Why: the downloadable AutoDock-GPU stops at GPU generation 9.0; yours is 12.0.        1.5 GB build environment (kept), 3 to 10 min [ESTIMATE]
 Where:  Software ~/.ligandry   Data ~/.local/share/ligandry [owner: see below]   Caches inside the software folder
 This will not: use administrator rights, edit your shell profile, change your conda, send anything to anyone.
```

[owner] decision: data directory separate from the software prefix. Recommendation: **separate**, default `~/.local/share/ligandry`,
because the notes show that wiping or relocating the prefix destroys campaigns and breaks the Blackwell build (`api-map.md` 9.1,
`install-map.md` 1.10), and HPC users want data on a larger disk. An existing `~/.ligandry` with data in it is left alone
("Keep data where it is" is the default for an existing install; moving is an explicit, previewed action).

Buttons: **Install** (the consequence receipt: "Install 7 components, 31 steps, 6.4 GB download. Nothing outside the folders above."),
Back, Save plan. Dry run is the same page with no Install ("Preview only").

#### Step 4. Install (live)

```
+----------------------------------------------------------------------------------------------+
| Installing: 3 of 7 components   [=========-----------------------]  41%  (estimate)           |
| about 28 min left (range 19 to 55, based on 2 finished steps and your download speed)         |
+--------------------------------------------+-------------------------------------------------+
|  ok  core                      38 s        |  cuda-runtime: CUDA libraries                   |
|  ok  rdkit-meeko               1 min 12 s  |  Why: GNINA needs cuDNN and cuBLAS to start.    |
|  >>  cuda-runtime              step 2 of 4 |  Step 2 of 4: downloading nvidia-cudnn-cu12     |
|      . download CUDA wheels    812/3670 MB |  [=====-----------]  812 / 3670 MB              |
|      . link into the env                   |  0.75 MB/s    about 64 min    retries: 0        |
|  ..  gnina                     waiting     |  Show details                                   |
|  ..  autodock-gpu              waiting     |                                                 |
+--------------------------------------------+-------------------------------------------------+
| Run in background (opens the Bridge; installation continues)                        Cancel   |
+----------------------------------------------------------------------------------------------+
```

- **Overall progress is weighted** by estimated bytes for transfers and by remembered duration for builds, and labelled "(estimate)" whenever any part is indeterminate (`install-map.md` 6.4). Per-step meters: bytes done and total, EWMA rate, ETA, retry count. Builds show elapsed against the remembered duration and a heartbeat (last output N seconds ago, line count). Stall detection: no bytes for 30 s shows "Stalled, retrying (2 of 4)" in the step, not just the log.
- **Show details** reveals the redacted command and a live log tail; the full log is on disk (`<prefix>/logs/install-<id>.log`) and its path is shown.
- **Run in background**: the install is a server-side job in its own process group. Closing the tab does not cancel it. Reopening `/setup` joins it (`GET /api/install/current`). The Status Strip shows an install chip with progress; the Bridge shows the Install panel. The user can already explore Targets and Libraries once `core` and `rdkit-meeko` are in; engines appear as they finish.
- **Cancel** opens a consequence receipt (case C11).
- **Needs-input pause**: if a step discovers a root-only prerequisite mid-way (a missing `libgomp1` found by the smoke test), the install pauses that component with the CopyCommand block and continues the other components.

#### Step 5. Verify and finish

Each component gets a **self-test with a real tiny job**, never just `--version` (which cannot catch a wrong-generation GPU build
or a too-old driver: `engine-params.md` 5.16, `install-map.md` 1.7):

| Component | Self-test | What the row says (illustrative output) |
|---|---|---|
| rdkit-meeko | prepare benznidazole from SMILES | "Prepared a ligand with 5 torsions" |
| autogrid4 | build maps for the bundled 81-atom fragment | "Built maps in 0.4 s" |
| autodock-gpu | dock 3 molecules from the bundled fragment (about 2 s), then **probe limits**: 57/58 torsions and 256/257 atoms (about 0.5 s each, `flexibility.md` 7.4) | "Docked 3 molecules in 2.1 s on GPU 0 (RTX 5070). Limits of this build: 57 torsions, 256 atoms (probed just now)" |
| gnina | dock one molecule with `--cnn_scoring rescore` | "Docked 1 molecule in 4.2 s, CNN scoring on GPU" |
| cuda-runtime | `cudaGetDeviceCount`, driver and runtime versions, free VRAM through the wheel's `libcudart` (the verified ctypes probe, `install-map.md` 1.9) | "Driver supports CUDA 13.1; runtime 12.9; 6999 of 8150 MiB free" |

The result is a **Ready card**: "Ligandry is ready. 7 of 7 components work." with three actions: **Run the example** (about 1 minute),
**Start a screen**, **Open the Bridge**. Failures here use the same four-part error card and offer **Repair**.

**The example** [new]: the `sample-data` component must carry real content (today it has no install steps: `api-map.md` 3.2):
the trypanothione reductase receptor (`tr.pdb`, 1.2 MB, two chains, no hetero groups), the thesis box (centre 58.99, 58.47,
49.19; size 30 × 26.25 × 26.25 Å, kept as the named pocket "Thesis box"), and five drugs **with corrected SMILES** (VS_UI's are
mislabelled: `vsui-audit.md` F-ENV-5) plus one flexible control. Running it executes two engines in about a minute
(`README.md`: about 45 s for a campaign from raw inputs) and lands on Results, so the first-run path exercises prep,
grids, docking, consensus, the pose viewer and the flexibility badges. A label on every page of the example says
"Example project (real engines, sample data)": `vsui-audit.md` R-6 forbids mixing example values into live views.

### 3.4 The compatibility matrix, state by state

For each state: how it is **detected**, what the Console **shows**, the real **microcopy**, the **buttons**, what the **plan does**,
and the **host fixture** that tests it (section 10.8). Source facts are in `install-map.md` sections 3 to 5.

**C1. Happy path, prebuilt GPU engines** (native Ubuntu 22.04 or 24.04, NVIDIA compute capability 7.5 to 9.0, current driver, conda or not).
All rows green. Plan: release AutoDock-GPU CUDA 12 binary, `cuda-runtime`, GNINA. No system packages if the base libraries exist.
Fixture `H01`.

**C2. Reference host: Blackwell on WSL2** (this machine; also native Blackwell, compute capability 10.x or 12.x).
- Detect: compute capability at least 10.0 (`gpu:blackwell`), WSL2.
- AutoDock-GPU card: **"Built for your GPU"** badge. Copy: "Your GPU (compute capability 12.0) is newer than the downloadable AutoDock-GPU, which stops at 9.0. Ligandry will build AutoDock-GPU for your GPU: about 1.5 GB of build tools (kept, the program needs them), 3 to 10 minutes. It will work only on this GPU generation; if you change GPU, use Components > Rebuild."
- Prerequisites shown **only here**: `git`, `make`, a C++ compiler (`build-essential`), micromamba (auto-fetched, 18 MB). If the manifest gains a conda-compiler path they disappear (`install-map.md` 3.2 row 26).
- During install: indeterminate meter with heartbeat, elapsed vs remembered duration ("last build on this machine: 4 min 35 s"), lines of compiler output counted. The `make` parallelism is capped by free RAM (about 2 GB per job) and CPU affinity, and the cap is shown ("using 8 of 24 CPUs: memory limited") [new: `install-map.md` row 38].
- After install: note on the component page "Not relocatable: it points into `<prefix>/envs/autodock-gpu-build`. Moving the prefix needs Rebuild."
- GNINA needs no build on Blackwell (its binary already carries sm_120 kernels and ran here: `install-map.md` 3.2 row 10). The 3 to 10 minute range is a placeholder: `install-map.md` records only "a few minutes" and no timed build, so the manifest `est_seconds` must come from a timed build on the reference host, after which the screen shows the measured value. Fixture `H02` (= real host).

**C3. Missing system packages** (needs root).
- Detect: `ldconfig -p` lacks a library a selected component needs; `command -v git make g++ curl` fails.
- Show: a **System packages** panel on Step 1 or Step 3 listing only what the *current selection* needs, each with a reason: "git: needed to download the AutoDock-GPU source. build-essential: nvcc needs a C++ compiler to build it. libgomp1: AutoDock-GPU is linked against it." One CopyCommand block built from the consolidated blocks in `install-map.md` section 4. Buttons: Copy, **I ran it, check again**, Remove the components that need it.
- Plan: components needing the missing package are held "Waiting for system packages", the rest can install now.
- Fixture `H03`.

**C4. No NVIDIA GPU** (CPU only, or AMD/Intel with OpenCL).
- Detect: `nvidia-smi` absent *and* no NVIDIA PCI device. Distinguish from C5.
- Copy: "No NVIDIA GPU found. Ligandry can still dock, more slowly. GNINA is about 20 to 30 times slower without a GPU (measured: 93.5 s against 3 to 4.4 s for the same molecule). Boltz-2 and DynamicBind need an NVIDIA GPU."
- Cards: AutoDock-GPU is offered in its **OpenCL build**. It needs `libOpenCL.so.1` and an OpenCL device. Two paths: (a) `sudo apt-get install -y ocl-icd-libopencl1 clinfo pocl-opencl-icd` (CPU) or the vendor line for AMD/Intel; (b) root-free `pocl` from conda-forge (517 MB, 4.5 min), flagged **UNVERIFIED**: "The loader resolves; nobody has run a docking on it yet. The self-test will tell you in about 5 seconds." (`install-map.md` 1.9, 9.2).
- GNINA: cuda-runtime (3.5 GB) is **not** pulled by default on a no-GPU host. Card: "GNINA needs 3.5 GB of CUDA libraries just to start, even on CPU. Whether it then runs without any NVIDIA driver is unverified. Install it only if you want to try" (`install-map.md` 3.2 row 17).
- Remote backend: "Run the heavy engines on another machine" is shown as **coming** (backends are milestone 3, and the API always runs locally today: `api-map.md` G15). The card does not offer an action that does not exist.
- Fixture `H04`.

**C5. GPU present but failing** (driver/library mismatch after an apt upgrade without reboot; WSL2 without GPU passthrough; container without the device).
- Detect: `nvidia-smi` exists and exits non-zero. Today stderr is discarded and the host is treated as GPU-less (`install-map.md` row 15).
- Show the **stderr verbatim** in a monospaced box. Copy: "The NVIDIA driver is installed but not working: `Failed to initialize NVML: Driver/library version mismatch`. This usually means the driver was updated and the computer has not restarted. Restart, then Check again." On WSL2: "On WSL2 the driver lives in Windows. Update the NVIDIA driver in Windows and run `wsl --update` in PowerShell, then restart WSL." (Suggestions, phrased "usually", because the exact cause is inferred.)
- Buttons: Check again, Continue without GPU (C4 plan), Copy report.
- Fixture `H05`.

**C6. Old driver.**
- Detect: driver CUDA version (the `nvidia-smi` banner or the cudart probe) lower than the selected components' `driver_min`. `driver_min` in the manifest carries a `verified = false` flag until someone checks NVIDIA's tables (`install-map.md` row 11: about 525 for CUDA 12 minor-version compatibility, about 570 for 12.8 and Blackwell, about 575 for 12.9, about 580 for CUDA 13; all from memory).
- Copy: "Your NVIDIA driver (470.82, supports CUDA 11.4) is older than the CUDA 12 programs need. Update it on native Ubuntu: `sudo ubuntu-drivers install` (restart afterwards). On WSL2 update the Windows driver." Alternatives: "Install the CUDA 11 build of AutoDock-GPU instead (works with this driver, GPU generations 5.0 to 8.6). GNINA needs CUDA 12.8 and cannot run." Then: Continue with the CUDA 11 plan, Update driver and Check again, Skip GPU engines.
- Fixture `H06` (Turing, driver 470).

**C7. Old or mixed GPUs.**
- Compute capability below 5.0: "This GPU generation is not supported by any engine here." (block). 5.x to 6.x: warn "GNINA has kernels for it; cuDNN 9 support for this generation is unverified; today's PyTorch wheels dropped it, so Boltz-2 would run on CPU" (`install-map.md` row 13; mark UNVERIFIED).
- Mixed generations (for example RTX 3090 + RTX 5090): the per-GPU table appears with a checkbox per GPU ("Use for AutoDock-GPU: yes / no"); the Blackwell source build targets all selected architectures (`TARGETS="86 120"`), flagged UNVERIFIED because a multi-target build was never run.
- Fixtures `H07`, `H11`.

**C8. Platform limits.**

| Host | Detect | What the Console shows |
|---|---|---|
| Ubuntu 20.04 (glibc 2.31) | `VERSION_ID`, `getconf` | "Supported with limits. GNINA needs glibc 2.35 and cannot start here (it would download 2 GB and then fail). Removed from the plan. Use a newer Ubuntu or a container/remote machine later." AutoDock-GPU release binaries work. Python is pinned to 3.12, fetched by uv, so system Python 3.8 does not matter. Fixture `H08`. |
| Ubuntu 22.04 | | Works. Pin Python 3.12 on every venv step so package sets match 24.04. |
| Ubuntu newer than 24.04 | glibc and gcc versions | Works for prebuilt parts; the Blackwell build uses conda-forge compilers and a pinned host-compiler flag so the system GCC version is irrelevant [infer: `install-map.md` row 4]. Show a notice if the build step is selected. |
| Other Linux (Debian, Fedora) | `ID` | "Not tested. Ligandry may work. Package commands are given for Ubuntu only." [Continue anyway] [Stop]. |
| macOS, Windows without WSL | | Block: "Ligandry installs on Ubuntu Linux and on Ubuntu inside WSL2 for now." |
| WSL1 | kernel string and `WSLInterop` | GPU components blocked with the WSL2 upgrade command. |
| aarch64 | `platform.machine()` | Components marked unavailable (GNINA, Blackwell build) are **removed from the plan before anything downloads**; AutoDock-GPU OpenCL aarch64 build offered; message "Not available on this CPU: GNINA. [Use a remote machine later]". |
| Running as root | `id -u` | Warn: "Running as administrator. Ligandry should run as a normal user; the server will not start as root unless you pass `--allow-root`." (container case) |
| Jetson / L4T | | "Not supported." |

**C9. Network.**
- Detect: P08 probes every host in the plan (`astral.sh`, `github.com`, `release-assets.githubusercontent.com`, `pypi.org`, `files.pythonhosted.org`, `conda.anaconda.org`, `archives.boost.io` if needed, `huggingface.co` for Boltz-2, `zenodo.org` for DynamicBind) with timing, **from the server's side**.
- Show a **host table** ("github.com 0.2 s ok; zenodo.org timed out") and, per component, "needs github.com (reachable)" or "needs zenodo.org (unreachable now)". Components with an unreachable host are held, not failed.
- No host reachable: the **Offline** card: "No internet. Install from an offline bundle: [Choose bundle file] (a `.tar.gz` made with `ligandry bundle` on a connected machine, containing the engines, Python packages and checksums)". The bundle path is typed or dropped; the Console verifies checksums before extracting. `bundle` and `--offline` do not exist yet [new, PLAN section 3]; format `.tar.gz` or `.tar.xz`, not `.tar.zst`, because `tarfile` has no zstd before Python 3.14 (`install-map.md` 7.6).
- Proxy and TLS-intercepting CA: **Network settings** panel with proxy URL, `no_proxy`, CA bundle file, mirror base URLs and a **Test** button; applied identically to uv, micromamba, git, curl and Python (`install-map.md` rows 42-43). It opens from the failing row, not from a menu.
- Rate limit: direct release URLs are pinned, so the API quota rarely matters; an optional token lives in Network settings.
- **A host fails late** (Zenodo returned 504 during research): the step fails with "zenodo.org is not answering (HTTP 504)". Everything already downloaded stays in the cache; **Retry this step** and **Install the rest and come back to this later** are offered. Nothing is rolled back.
- Fixtures `H09` (offline), `H10` (proxy), a fault-injection mode for mid-install failures.

**C10. Low disk, unusable location.**
- Detect: required = sum of `disk_mb` + sum of `download_mb` when the cache is on another filesystem + 15 percent margin, for the prefix, cache and tmp filesystems separately; mount options (`noexec` tmp), filesystem type via `findmnt`.
- Show: a stacked bar "Needs 8.7 GB, you have 6.1 GB free on / (where `~/.ligandry` is)", with the component sizes that make it up. Copy: "Not enough space. You can: remove components (the bar updates), choose a folder on a bigger disk, or free space."
- Buttons: **Choose another folder** (validated live: writable, not `/mnt/*`, no spaces, enough space), **Deselect biggest** (suggests unticking the largest optional component with its size), **Clean caches** (lists known uv, pip, conda caches with sizes and deletes only those, with a receipt; never unknown folders).
- Block below the margin, warn below 20 percent. Moving a built prefix later turns hard links into copies and breaks the Blackwell build; the folder picker says so.
- Fixture `H12` (small disk, noexec tmp).

**C11. The user cancels.**
- **Cancel in the browser** shows a receipt: "Stop installing now? The step in progress (downloading CUDA libraries, 812 of 3670 MB) is stopped and its partial component is removed. 2 finished components stay. Completed downloads are kept so a retry continues from 812 MB. Nothing outside the folders shown is touched." Buttons: **Stop installing**, Keep going. While stopping: "Stopping the running tools..." (the server kills the step's process group, then the partial component).
- Result card: "Cancelled. Installed: core, rdkit-meeko. Not installed: cuda-runtime, gnina, autodock-gpu. [Resume] [Leave as it is]".
- **Ctrl-C in the terminal** produces the same card text and exit code 10.
- **Tab or terminal closed**: nothing is cancelled; the job is detached. Reopen `/setup`: "An installation is running (started 12 min ago): rejoin".
- **Server or machine dies** (power loss, SIGKILL): the journal (`<prefix>/.install/<id>.jsonl`) shows the last state; at next start: "An earlier installation stopped at cuda-runtime, step 2 of 4. [Resume] [Clean up and start over]". Partial component directories are removed or resumed, never left half-registered. [new]

**C12. Partial failure and repair.**
- A component fails: its card shows the four-part error. Example:

```
GNINA did not finish installing
What happened    The download from github.com stopped at 1.1 of 1.96 GB and made no progress for 60 s (after 3 retries).
Affects          GNINA only. 5 other components are installed and working. CUDA libraries (needed by GNINA) are installed.
What to do       [Retry this step]  resumes at 1.1 GB.   [Install the rest, retry later]   [Show log]   [Copy report]
```

  Dependents of a failed component read "Not attempted: needs X". Install ends with a **summary card**: installed, failed, skipped, not attempted, with next actions, and exit code 30 in the terminal.
- **Repair** (Components and Doctor): re-verifies every installed component with its self-test and fixes what it can: restore `state.json` from the filesystem and `.bak` when corrupt (today a truncated file crashes every command: `install-map.md` 1.4), decode loader errors into the apt package that provides the library, rebuild AutoDock-GPU when the GPU changed, re-download a file whose sha256 differs. Anything that needs root becomes a CopyCommand block.
- **Concurrent install**: second start gets "Another installation is running (started 3 min ago, 41 percent). [Watch it]" (HTTP 409 with the install id); stale locks (dead PID) are detected and offered for clearing.
- Fixture `H13` (fault injection: truncated state, stale lock, killed step).

**C13. The machine changes later.**
- Doctor and the Bridge compare the **host fingerprint** stored at install (glibc, arch, GPU compute capabilities, driver, prefix path) with the present one. New GPU generation or a moved prefix: engine tile turns to "Needs rebuild: built for compute capability 12.0, this machine now has 8.9" with **Rebuild for this machine**. Driver update: re-run the CUDA probe automatically on the next start. [new]

**C14. Unusual environments.**
- No browser: the headless text path of phase 0 (above). Browser without WebGL2: the Console works; only the 3D viewer is replaced by a notice, and the pose and contact tables remain.
- Port 8000 busy: the bootstrap chooses a free port and prints it.
- Corporate proxy affecting `localhost`: documented in the error catalog under `E_LOCALHOST_PROXIED` with the `no_proxy` fix. [infer: common, not tested here]

### 3.5 Manifest and event additions the installer UX depends on

These are the minimum manifest fields (TOML) and backend capabilities; section 11 lists the endpoints and events.

```toml
# per component
id = "autodock-gpu"
download_mb = 12              # computed at plan time when possible; static fallback
disk_mb = 1570                # includes the 1.5 GB build env on the Blackwell path
min_glibc = "2.35"            # blocks, with reason
driver_min = { cuda = "12.8", driver = "570", verified = false }
gpu_min_cc = "5.0"
relocatable = false           # true for pure-Python envs
rebuild_on = ["gpu", "prefix_moved"]
check = ["{component_dir}/autodock_gpu", "--version"]       # executed, never just parsed
selftest = "autodock-gpu-dock3"                               # a named tiny job
hosts = ["github.com", "release-assets.githubusercontent.com", "conda.anaconda.org"]
apt = { git = "git", make = "build-essential", gxx = "build-essential", "libgomp.so.1" = "libgomp1" }

# per step
[[install]]
type = "run"
title = "Build AutoDock-GPU for your GPU"
why   = "The downloadable AutoDock-GPU stops at GPU generation 9.0; yours is 12.0."
est_seconds = [180, 600]
resumable = false
```

Every `github_release` step is pinned to a tag with an exact asset name and sha256 (GitHub publishes `digest`: verified for GNINA in
`install-map.md` 1.9) so no unauthenticated API call is needed. `git` steps pin a commit or use tarballs.

---

## 4. The new-screen journey

Six stations, one page each, reachable in any order from the station rail. The page has a persistent **Viewport** (one Mol*
instance, mounted once per journey and reused so memory stays flat), a **work panel**, the **Inspector**, and the **launch bar**.
The browser sends the *draft* to `POST /api/plan` after every edit (debounced 300 ms, stale responses discarded); the response
is the Plan document (section 11.3) that drives every light, warning, estimate and sentence. The browser contains no rules.

Station lights: ○ empty · ● ok · ◆ needs your decision · ▲ warning · ■ blocked. Lights are shapes first, colours second.

```
+--------+--------------------------------------------------------+---------------------+
| 1 Target  ●|  [ Viewport (Mol*):   protein, box, ligand ]          |  Inspector          |
| 2 Pocket  ●|                                                        |  (selected residue, |
| 3 Library ●|--------------------------------------------------------|   ligand audit,     |
| 4 Engines ●|  Work panel for the current station                    |   term help ...)    |
| 5 Flexib. ◆|                                                        |                     |
| 6 Review  ○|                                                        |                     |
+--------+--------------------------------------------------------+---------------------+
| Dock 240 ligands into 30.0 x 26.25 x 26.25 A on TR (A,B). Protein rigid. AD-GPU + GNINA.  |
| About 45 min (estimate).     <> 2 decisions          [ Start blocked: 2 decisions ]       |
+---------------------------------------------------------------------------------------+
```

### 4.1 Station 1: Target

Purpose: get a receptor in, **see everything the preparation will do to it**, and make the explicit keep/remove choices
(`vsui-audit.md` F-RCP-3, R-13). Backend: `POST /api/receptors` (multipart), `POST /api/receptors/fetch` (PDB code),
`GET /api/receptors/{id}/analysis` [new, `api-map.md` G1].

| Control | Default | Level | Rules and limits | Microcopy |
|---|---|---|---|---|
| Source | none | Basic | Drop a file, browse, enter a 4-character PDB code, choose an existing target, or "Use the example". Accepts `.pdb`, `.cif`/`.mmcif`, `.pdbqt`. | Dropzone: "Drop a protein structure here (.pdb, .cif, .pdbqt), or enter a PDB code". PDB code field offline: disabled, "Fetching from the PDB needs internet; you are offline." |
| Chains kept | all protein chains | Basic | At least one protein chain. Nucleic-acid chains listed separately, off by default. | "Keep chains: [A] [B]. Chain A and B are 491 residues each." |
| Hetero groups | each non-water group asks | Basic | Table: residue name, chain, count, centroid, a **Keep / Remove** switch, and a one-line effect per engine. Non-water groups raise a Decision until chosen (we cannot know whether a cofactor belongs in the pocket). | "2 FAD and 2 NDP found. Cofactors shape many pockets. Keep them in the receptor? Not verified: how the receptor preparation treats kept cofactors. The prepared receptor is shown so you can check." Chips: `AutoDock-GPU, GNINA, Vina-GPU: part of the receptor` · `DynamicBind: always removes them` · `Boltz-2: sequence only, ignores them`. |
| Waters | remove | Basic | Show count. | "312 waters removed. Keep crystallographic waters only if you know a bridging water matters." |
| Hydrogens and pH | auto, 7.4 | Advanced (pH) | The status line is Basic. If under 20 percent of ATOM records are hydrogens, they are added with PDB2PQR/PROPKA at the pH. pH slider 6.0 to 8.0 (API allows 0 to 14, `api-map.md` 3.4). | Found: "Hydrogens found in your file: kept as they are." Missing: "Your file has few hydrogens (4 percent). They will be added at pH 7.4 with PDB2PQR and PROPKA." |
| Alternate locations | highest occupancy | Advanced | Count shown when any. | "12 residues have alternate locations. Using the highest-occupancy copy (A when equal)." |
| Histidine states | from PROPKA | Advanced | Table with an override per histidine. | "HIS 461 (chain A): neutral, hydrogen on NE2 (from PROPKA). Change" |
| Receptor identity | computed | read-only | sha256, source, atom and residue counts, bounding box. | "tr.pdb, sha256 3f9a..., 14,938 atoms (7,464 hydrogens), 2 chains" |

Also shown as readouts: missing residues and chain breaks ("Chain A: residues 211 to 218 are missing in the file"), non-standard
residues, disulfides, a sequence strip per chain with gaps and (later) the pocket marked. The Viewport shows chains as neutral tints
(never an engine colour), hetero groups as sticks, and the **prepared** receptor as a toggle ("Original / As prepared"), because
what the engines see is not what the file contains.

Validation messages: "No protein found in this file: it contains one DNA chain and 3 ligands. Ligandry docks into proteins."
"Cannot tell the format of `model.xyz`." "This file has 4 models (an NMR ensemble). Using model 1; [choose another]." A file over
the size limit (100 MB, configurable) is refused with the limit stated.

### 4.2 Station 2: Pocket (the box, in 3D)

The main scientific decision gets the most visible controls (`vsui-audit.md` F-RCP-2, R-12). Six ways in, one result (a box):

| Method | What it does | Notes |
|---|---|---|
| **Around a ligand in this structure** | Pick a hetero group; box = its extent + padding | Default padding 4 Å (GNINA autobox default is 4.0). Enables redocking and GNINA `autobox_ligand` |
| **Around residues** | Pick residues in 3D, in the sequence strip, or type `A:461, A:466, B:461` | Same padding |
| **Find pockets** | Ranked suggestions from a geometric scan | [new] zero-install grid scan in the analysis worker (numpy and scipy are in `rdkit-meeko`, [infer: feasible, unbuilt]); a fpocket component can replace it later. Labelled `UNVERIFIED`: "Suggestions from a geometric scan of buried cavities. They are starting points, not predictions of where your ligands bind." |
| **A reference ligand file** | Upload SDF/PDB/MOL2 already placed in the receptor frame | Box + redocking + GNINA autobox |
| **Type the numbers** | Centre, size | For published boxes. The thesis box is a built-in named pocket |
| **Whole protein** | Blind docking | Shows per-engine feasibility (see limits below) and "scores from this box answer a different question than a pocket box" |

Box controls:

| Control | Default | Level | Rules | Microcopy |
|---|---|---|---|---|
| Centre X, Y, Z | from method | Basic | Å, step 0.1; arrows nudge 0.5, Shift 2, Alt 0.1 | |
| Size X, Y, Z | from method | Basic | Å, 8 to 120; lock-as-cube toggle; **Fit to selection** | |
| Grid spacing | 0.375 Å | Advanced | recommended 0.25 to 0.5 (marker on the slider); hard limit 1.0 for AutoDock-GPU (the API accepts up to 2.0 but the engine refuses above 1.0: `engine-params.md` 2.2) | "Finer maps are slower to build and bigger; coarser ones lose accuracy." |
| Padding | 4 Å | Basic | 0 to 12 | |

Derived readouts (all `COMPUTED`, shown live next to the box in the HUD and the panel):

- "**80 × 70 × 70 intervals = 81 × 71 × 71 grid points** (your 30.0 × 26.3 × 26.3 Å was adjusted to 30.0 × 26.25 × 26.25 Å: AutoGrid needs an even number of intervals)". Points and Å are always shown together, because VS_UI's README confused them (`vsui-audit.md` F-RCP-1).
- Volume, residues inside (expandable), **fraction of the box inside the protein** (a box mostly in solvent is suspicious), distance of the centre to the reference ligand.
- **Cost**: "AutoDock-GPU maps: 36 MB, about 9 s to build `ESTIMATE` (measured here on a 9,000-atom receptor: 9 s at 30 Å, 34 s at 45 Å, 73 s at 60 Å, 203 s at 90 Å; scaled by receptor size [infer])".
- **Per-engine verdict chips**:
  - AutoDock-GPU: ok; blocked when any edge exceeds the engine's grid limit (255 points per side, about 95 Å at 0.375), warns above 60 Å.
  - GNINA: ok at all sizes tested (no ceiling found up to 60 Å).
  - Vina-GPU: block at 100 Å (Vina variant) or 70 Å (QuickVina variants) `UNVERIFIED`.
  - Boltz-2 and DynamicBind: "does not use the box. Their poses will be checked against it afterwards."

Validation (from `engine-params.md` ADG-BOX-*, `vsui-audit.md` 5.3):

| Condition | Severity | Message |
|---|---|---|
| Edge above the engine's point limit | block for that engine | "This box is 96.0 Å wide. AutoDock-GPU supports at most 255 grid points per side, which is 95 Å at 0.375 Å spacing. Make the box smaller or the spacing coarser (up to 0.5 Å is reasonable)." |
| Edge above 60 Å | warn | "Large box: building maps takes minutes and uses hundreds of MB. Scores from a large box are not comparable with scores from a pocket box (ligands find other sites)." |
| Shortest edge below the longest ligand + 4 Å (once a library exists) | warn | "Your longest ligand is 24.1 Å; this box is 22.0 Å at its narrowest. It cannot fit inside." |
| Reference ligand not inside with a 2 Å margin | warn | "Part of the reference ligand is outside the box." |
| Centre more than 10 Å outside the protein | warn | "The box is mostly outside the protein." |
| Spacing above 0.5 / above 1.0 | warn / block | |

**Viewport behaviour**: the box is a wireframe with six face handles and a centre handle; the HUD prints Å. Drag is a progressive
enhancement; the numeric fields and keyboard nudging are the primary controls (they are also the accessible path). Mol* has no
box gizmo, so handle picking and dragging are custom work on camera un-projection (risk R-4).

**Calibration** (optional, `ESTIMATE` about 10 s): with a reference ligand, **"Redock the known ligand to check this box"** runs
the first selected docking engine on the crystal ligand and reports "Top pose is 1.3 Å from the crystal pose. This box and
setting can find the known binding mode (success: 2 Å or less)" or "Top pose is 6.8 Å away. Try a larger box or more runs." [new].
**Save pocket** names the box ("Thesis box") for reuse.

### 4.3 Station 3: Library

Purpose: turn files into a **funnel the user can see** (`vsui-audit.md` R-7): read, parsed, duplicates, rejected with reasons,
ready.

Sources (tabs): **Files** (drop files, folders, archives: `.smi .smiles .txt .sdf .sd .mol .mol2 .pdb .pdbqt .fasta .fa`, `.zip .tar .tgz`; plus `.csv` with a column mapper and `.gz` [new, `api-map.md` 3.3]), **Paste**, **Peptide fragments** (k-mers), **Existing library**, **Example**.

Intake report (one panel, replaces VS_UI's silent drops):

```
compounds.smi    240 read   232 ready    5 duplicates (same structure, kept the first)    3 rejected
  line 41   C1CC((           invalid SMILES: unclosed ring
  line 77   [Na+].[Cl-]      salt: 2 fragments; keep the largest? [Keep largest] [Reject]
  line 112  (empty)
```

Validate **at intake**, not at run time (today an invalid SMILES is accepted and fails later: `api-map.md` 3.3). Duplicates are by
canonical SMILES, not by name; the list is expandable. Multi-fragment entries (salts) raise a visible choice, never a silent cut.

**Peptide fragment builder** (the thesis workflow, `vsui-audit.md` section 3): FASTA in; **min length 3**, **max length 9**,
**step 1**, **remove duplicates on** (the existing API defaults); live counts ("22 sequences: about 82,000 windows, about 16,200
unique") and a length histogram; provenance kept per fragment (source protein, start, end). A **cost preview** is shown before the
user commits: "Preparing 16,212 peptides: 3D embedding takes about 1 s at 9 residues, 5 s at 14 and 56 s at 25 on one CPU core
`ESTIMATE` (`flexibility.md` 4.5). About 3 to 5 core-hours; on 24 CPUs about 10 to 15 minutes **if preparation runs in parallel**
(it may not today)." A **Check torsion counts on a sample** button (about 30 s) shows the torsion range by length, so the user
learns before docking that most 8- and 9-mers carry about 30 to 40 torsions (`flexibility.md` 4.5) and that AutoDock-GPU results
above about 25 are unreliable (`engine-params.md` 3.1.3).

Ligand table (virtualised, server-paged): structure thumbnail (drawn from server-supplied 2D coordinates, section 8.6), name,
source file and line, class (small molecule, peptide, pre-prepared), **atoms**, heavy atoms, charge, **rotatable bonds (RDKit strict,
heavy-atom graph)**, MW, HBD/HBA, logP, 3D given (yes/no), flags. Cheap pre-checks, before any preparation, produce flags:
`NO_STRUCTURE`, `SUPPLIED_PDBQT` (will be audited in station 5), `TOO_MANY_ATOMS(engine)` (atoms over the engine limit, for example
AutoDock-GPU 256), `ELEMENT(B/Si/metal)` (needs extra atom-type handling), `IONISABLE_DRAWN_NEUTRAL` ("docked in the charge state
you gave: neutral"), `ATOMTYPE_NO_MAP` (halogens and P need extra maps; the grid step adds them, `engine-params.md` X-LIG-ATOMTYPE).

Selection: all by default; filter by any column; **Run only selected (N)**; tag; **Mark as control** (reference active, decoy).
Controls are prepared and docked exactly like the library, shown as reference lines in tables and charts, and carried as
"Control: <name>" in provenance (fixes `vsui-audit.md` F-FLX-3, where a flexible control was compared with rigid peptides).

Conformer provenance is stated per ligand in the drawer and summarised here: "232 ligands: 18 with your 3D coordinates (used as
given), 214 from SMILES (ETKDGv3, seed 42, MMFF94)". The Console never re-embeds a 3D input unless asked (`vsui-audit.md` R-3).

### 4.4 Station 4: Engines

One **engine card** per engine, in a fixed order (AutoDock-GPU, GNINA, Vina-GPU, Boltz-2, DynamicBind), each wearing its accent
monogram (AD, GN, VG, B2, DB) and state light. Cards of engines that are not installed are "Install this engine" cards that start
the same install flow.

Card anatomy (all text from the engine description endpoint [new, `api-map.md` G6], not hard-coded):

| Part | Example (AutoDock-GPU) |
|---|---|
| State | `● Ready · self-test passed 12 min ago · v1.6 · GPU 0` or `■ Installed but failing: missing libcudnn.so.9 (provided by CUDA libraries)` or `○ Not installed [Install]` or `■ Unavailable here: no OpenCL` |
| One-sentence what | "Genetic-algorithm docking on precomputed energy maps. Fast on a GPU." |
| What it does with flexibility | "The protein is held rigid. The ligand's free torsions are searched." (Section 5 sentences, taken from `engine-params.md` section 1) |
| Score | "Estimated free energy of binding, kcal/mol. Lower is better." (a `ScoreDef` with unit, direction, scale note) |
| Needs | "A box. Builds AutoGrid maps once per receptor and box (cached)." |
| Time | "About 1.4 s per drug-like ligand at Balanced `MEASURED` on this machine; 20 to 100 s above 23 torsions" or, for Vina-GPU, "Not measured on this machine `UNVERIFIED`" |
| Preset | segmented control: Fast triage · Balanced · Max accuracy · Custom |
| Effort summary | "Runs scale with flexibility: 20 / 50 / 100 / 100" with a "How" popover showing the bucket table |
| Enable | switch |

**Presets always show their values.** A preset chip opens the exact parameter list it sets. Changing any parameter turns the chip
into **Custom** with a diff against the preset. Numbers for presets come from `engine-params.md`: AutoDock-GPU Fast triage
`nrun 10, nev 1,000,000, lsit 100` (0.33 s per ligand; 19 percent of ligands more than 0.5 kcal/mol worse than Max), Balanced
`nrun 50` (1.38 s), Max accuracy `nrun 200, heurmax 50M, stopstd 0.05` (2.17 s). GNINA Fast triage exhaustiveness 4 and 3 modes,
Balanced 8 and 9 modes, Max accuracy 64.

**AutoDock-GPU effort scales with flexibility, visibly.** The preset expands to a table by torsion bucket
(`engine-params.md` 3.1.2), and the Plan reports the actual grouping ("Ligands are run in 3 groups so that flexible ligands get
more effort: up to 8 torsions: 20 runs (180 ligands); 9 to 15: 50 runs (40); 16 to 24: 100 runs and a higher budget (15); 25 or
more: 100 runs, flagged unreliable (5)"). This needs batches grouped by torsion count in the runner [new]. Batches are also sized
by estimated duration (about 3 minutes) so progress, pause and stop respond (`engine-params.md` 2.4, 5.8).

**Advanced drawer** (schema-driven, section 10.3): parameters grouped by `group` (Search effort, Results, Hardware,
Reproducibility, Inputs), each row `label · control · unit · one-sentence help · recommended band · reset-to-engine-default ·
inline warnings`. Rows at level **Managed** appear as read-only "The Console decides this" lines in the review. Rules the
form encodes (all from `engine-params.md`):

- Choosing `lsmet` of `sd`, `fire` or `adam` while the automatic budget is on is **blocked** with the fix button "Switch the automatic budget off and set 2,500,000 evaluations", and labelled "Refinement only: finds poses about 2.5 kcal/mol worse on average than docking" (ADG-LS-HEUR, ADG-LS-NOT-DOCKING).
- GNINA `cnn_scoring` offers `none` and `rescore` as Basic; `refinement`, `metrorescore`, `metrorefine`, `all` sit behind a warning with a price tag ("about 64 times slower here; for 1,000 ligands expect days. Better: run it on the top 1 percent from the results page"). The current menu entries `metrics_rescore` and `metrics_refinement` do not exist in GNINA 1.3.3 and must be fixed in the adapter first.
- GNINA `flexdist` requires a reference ligand (and the reverse): both-or-neither validation.
- Device pickers list GPUs by name and a stable id; the Plan converts to each engine's index base (AutoDock-GPU counts from 1, GNINA and DynamicBind from 0) and shows the conversion as a Managed row.
- `seed`: "Random (recorded)" by default; the Plan resolves and **stores the effective seed**, shown in the review, and a **Pin** button fixes it (`vsui-audit.md` R-9).
- Boltz-2: chain picker (the target's protein chains; "only this chain is modelled, even if your target is a dimer"), `msa` source with a **privacy decision**: "Your protein's sequence will be sent to api.colabfold.com. [Allow once] [Use my own alignment file] [No alignment (lower accuracy)]" (B2-MSA-SERVER); offline disables the server option with the reason. Pocket-hint residues are entered as PDB numbers and the Console shows the conversion to sequence positions.
- DynamicBind: "No box: searches the whole protein; your box is not used." and "The protein is allowed to move" with the `rigid_protein` switch; `no_relax` and `num_workers` are **hidden** because they do nothing in screening mode (`engine-params.md` 3.5).

**Consensus**: with two or more engines the card strip ends with "Combine results?" and a preset menu (vina+cnn, dbsa, none). The
weights are editable later on the results page because ranking is computed per request. The legacy preset `dbsa-legacy`, which ranks
the weakest predicted binders first, is shown only with its warning and labelled "reproduces old results only".

**Backends**: "Run on: This computer (GPU 0: NVIDIA RTX 5070 Laptop)". Other backends are shown only as "coming" text, because the
API always runs locally today (`api-map.md` G15). Two screens targeting the same GPU raise a notice ("both use GPU 0 and will
slow each other") until the real queue exists.

### 4.5 Station 5: Flexibility and chemistry

This station is the answer to directive 2 and has its own section (5). Here only the frame: the page opens with the **flexibility
headline** ("240 ligands: 238 flexible (median 6 torsions, max 41), 2 need your decision. Protein: rigid. Conformer: ETKDGv3
seed 42 + MMFF94; rings and amide geometry keep it."), then the distribution, the ligand table, the drawer and the mode controls.
**The station cannot be skipped**: its light is ○ until the Plan has an audit, and ◆ until every blocking flag has a decision.

Chemistry controls (Advanced unless noted):

| Control | Default | Rules |
|---|---|---|
| Starting 3D shape | "Use my 3D coordinates when I gave them; otherwise build one" | Basic, read-only summary with counts; re-embed only per ligand by choice |
| Build method | ETKDGv3, seed 42, MMFF94 minimisation (UFF if MMFF has no parameters) | Seed editable; "Relax the starting shape" switch on |
| Partial charges | Gasteiger | choice (Meeko models: gasteiger, espaloma, nagl, zero, read) |
| Protonation and tautomer | "As written" | Basic read-only line plus the `IONISABLE_DRAWN_NEUTRAL` flag per ligand: "Docked in the charge state you gave: neutral." |
| Amides | frozen (planar) | Section 5 |
| Macrocycles | open where possible | Section 5 |

### 4.6 Station 6: Review

The Plan, rendered. Order, top to bottom:

1. **Sentence of record**, full.
2. **Before you start** (readiness list, one line each with its light): Target ●, Box ●, Library ● (232 ready, 8 left out, listed), Engines ● (healthy, self-test 12 min ago), Flexibility ◆ (2 decisions), Disk ● (412 GB free, about 3 GB needed), GPU ● (7.0 GB free), Network ● (not needed for this plan; or "needs api.colabfold.com").
3. **Decisions** (inline, each resolvable in place with the evidence beside it).
4. **Cost**: table per engine with ligands, batches, **time (range, evidence chip)**, disk, GPU memory; preparation time; total.
5. **What will happen**: the Managed and effective values, **seeds**, grid reuse ("maps for this receptor and box exist: reused" or "will be built, about 9 s"), and **the exact command line** per engine for a sample ligand (collapsible, copyable), all from the Plan (`Engine.build_command`).
6. **Reproducibility**: software versions (Meeko, RDKit, engines, with the probed limits), receptor and library hashes.
7. **Launch bar**: **Start**. Its label states the consequence: `Start screen · 240 ligands · 2 engines · about 45 min`, or `Start (3 ligands will be skipped for AutoDock-GPU)`, or, when blocked, `Start blocked: 2 decisions, 1 missing engine` with links. Secondary: **Save draft**, **Export script** (bash or SLURM, generated from this Plan so every edited value appears: fixes `vsui-audit.md` F-EXP-2), **Copy run manifest**.

Start creates the screen (the Plan is stored with it, unchanged), opens `/screens/:id/live`, and the draft becomes a template
("Duplicate as new screen" later restores it).

---

## 5. Flexibility: transparency and control

This section turns `flexibility.md` (the model, 15 invariants, the measured counts) into screens. The owner's directive is
"this should never happen; the user must have full control and know what is happening." Everything below exists to make a silent
rigidification **impossible to ship**, and to make flexible docking **inspectable**.

### 5.1 What the Console must make true

| # | Statement | How the UI enforces it |
|---|---|---|
| F1 | Flexible is the default; rigid happens only by an explicit, recorded act | The mode control has no default of "rigid"; choosing it opens a consequence receipt (5.5); the acknowledgement is stored with the screen (`flexibility.md` I4) |
| F2 | The user always sees how many torsions each ligand will be docked with, per engine | Written torsions are on the library table, the ligand drawer, the Review sentence, the live log and every result row |
| F3 | Every bond has a visible state and, when frozen, a reason | The bond ledger and the 2D depiction (5.4); the counts sum to every bond of the molecule (`flexibility.md` I1) |
| F4 | A ligand that would be rigid although it has rotatable bonds is a **blocking decision**, including a supplied PDBQT | `RIGID_BODY` and `SUPPLIED_FILE_UNAUDITED` flags (5.7); Start is disabled until each has a recorded decision |
| F5 | Engine limits are checked before the run **and again on the engine's own output** | `OVER_LIMIT` flags from probed limits; engine "Error:" lines parsed into the result so the user sees "62 torsions > 57", never "no DLG produced" (`api-map.md` 7.2 row 4) |
| F6 | An engine that cannot honour a request is never adapted quietly | The capability panel (5.8) and the `ENGINE_CANNOT_HONOUR` decision |
| F7 | What the engine did is compared with what was declared | "Declared 14 · written 14 · engine confirmed 14" on each result, with a red mismatch state that invalidates the result (`flexibility.md` I2, I11) |
| F8 | The receptor's flexibility is stated, for every engine, in every summary | One sentence in the Review, the Live header, the Results header and the exports |
| F9 | Flexibility travels with the score | A **Flexibility cell** on every row of every table, a columns preset, comparability grouping, export fields (`flexibility.md` I12) |
| F10 | What is not sampled is said once, plainly, where it matters | The "Not sampled" box (5.10) on station 5 and in provenance |

### 5.2 Vocabulary and counting

The UI uses these words and no others (each is a hovercard term with an example drawn on the user's ligand):

- **Torsion**: a bond the engine can turn, written as a `BRANCH` in the prepared file. **The count shown everywhere is the number of `BRANCH` lines**, never Meeko's `TORSDOF` (`flexibility.md` I9). Where they differ (every opened macrocycle: muscone `TORSDOF 0`, 14 `BRANCH` lines, AutoDock-GPU +4.18 kcal/mol), the drawer shows both and says which the engine uses.
- **Frozen bond**: a bond that could rotate in principle and does not, always with a **reason** (plain words, below).
- **Cut bond**: the bond removed to open a macrocycle, replaced by closure atoms; the ring is still held closed by the engine.
- **Rigid by chemistry** versus **rigid body**: adamantane has no rotatable bond and is *rigid by chemistry* (information, no flag). A ligand with at least one candidate bond and 0 torsions that the user did not ask for is a *rigid body* (a blocking flag).
- **RDKit strict**: the baseline count on the heavy-atom graph. The drawer explains the difference to the written count as a stacked bar: skeleton rotors, polar-hydrogen rotors, symmetric tops, esters, released amides (X-Pro), macrocycle ring torsions (`flexibility.md` 4.2). Always the heavy-atom graph, and the UI says so.

Reason codes and their plain words (stable ids from `flexibility.md` 6.7; the catalog is localisable microcopy):

| Code | Words shown | User can |
|---|---|---|
| `order` | "Double, triple or aromatic bond: cannot turn." | nothing |
| `ring` | "In a ring of fewer than 7 atoms: ring shapes are not sampled." | expert: ring opening (AutoDock-GPU only) |
| `macro_rigid` + cause | "Large ring kept in its starting shape: no ring C-C single bond could be cut" or "ring of 40 atoms is over the limit of 33" or "you chose rigid macrocycles" | allow cutting at aromatic atoms, change the setting |
| `amide` | "Amide: planar, like real amides." | let amides rotate (labelled "chemically wrong; use for lactam or rotamer questions only") |
| `linear` | "Next to a triple bond or nitrile: nothing to turn." | nothing |
| `terminal` | "Rotation moves no atom." (collapsed by default: 17 trivial bonds) | nothing |
| `user` | "Frozen by you." | unfreeze |
| `polar_h`, `symmetric_top`, `ester` | torsions Meeko writes that RDKit strict does not count ("O-H turns a hydrogen only") | freeze by rule |
| `released_amide` | "X-Pro peptide bond: allowed to turn (cis or trans)." | nothing (transparency) |
| `ring_opened`, `cut` | "Part of an opened macrocycle." / "Cut here to open the ring." | rigid macrocycles |

### 5.3 The station page

```
+-----------------------------------------------------------------------------------------------+
| 240 ligands: 238 flexible (median 6 torsions, max 41), 2 need your decision.                    |
| Protein: rigid. Conformer: ETKDGv3 seed 42 + MMFF94; rings and amide geometry keep it.   [Why?]|
+-----------------------------------------------------------------------------------------------+
| Written torsions per ligand               | Decisions (2)                                        |
|  count |                                   |  <> RIGID_BODY  pep_07.pdbqt  0 torsions, 6 bonds  |
|    60  |   ###                             |      [Re-prepare] [Dock it rigid] [Leave out]       |
|    40  |  #####   |15  |25      |57 AD      |  <> MACRO  muscone  GNINA keeps the ring rigid      |
|    20  | #######  |    |        |           |      [Rigid ring in GNINA] [Exclude from GNINA]     |
|     0  +-----------------------------------+------------------------------------------------------+
| Ligand mode: (o) Flexible   ( ) Flexible with my changes   ( ) Rigid body        [Options v]    |
+-----------------------------------------------------------------------------------------------+
| Ligand table (virtualised)  filter: flags:any   cols: Source Atoms Torsions RDKit Frozen AD GN  |
| muscone      SMILES  19  14 (TORSDOF 0)  0  2   AD ok        GN <> ring rigid                   |
| benznidazole SMILES  20   5               5  16  AD ok        GN ok (estimated 5)               |
| pep_07       PDBQT   91   0 !!            34 --  AD <> RIGID_BODY   GN <> RIGID_BODY            |
+-----------------------------------------------------------------------------------------------+
| Engine capability: AutoDock-GPU honours all.  GNINA: 1 ring rigid (decision).  Boltz-2: decides itself.|
+-----------------------------------------------------------------------------------------------+
```

Panels:

1. **Headline** (server-built sentence; the line the owner quoted in `flexibility.md` 6.8).
2. **Distribution**: histogram of written torsions per ligand with vertical rules at each selected engine's **probed** limit and at the quality marks (15 caution, 25 unreliable: `engine-params.md` 3.1.4). Brushing filters the table.
3. **Decision Queue** for this screen.
4. **Mode controls** (5.5) at library level, per-ligand override chips in the table.
5. **Ligand table**: ligand, source (SMILES, 2D file, 3D file, supplied PDBQT), atoms, **written torsions** (with `TORSDOF` in a hover when different), RDKit strict, frozen count with top reasons ("16: 11 aromatic, 2 double, 1 amide, 2 terminal"), flags, and **one status cell per selected engine**: `ok`, `needs decision`, `will be rigid in GNINA`, `engine decides`, `over limit`. Server-paged and filterable like the results table; the audit of large libraries is computed in the background and streams in (5.12).
6. **Engine capability panel** (5.8).
7. **Not sampled** box (5.10) and the **Protein** line (5.9).

### 5.4 The ligand drawer (the bond ledger)

Opened from any ligand row (`?ligand=<name>`), in the Inspector or full-page. The same component is used on the Results page.

```
 muscone    SMILES -> ETKDGv3 seed 42, MMFF94         19 atoms (2 closure atoms)   charge 0
 Written torsions 14   (Meeko TORSDOF says 0: the 14 are ring bonds of the opened macrocycle)   RDKit strict: 0
 AutoDock-GPU  14 / 57 probed [########..........................]   +4.18 kcal/mol torsional term (14 x 0.2983)
 GNINA         ring stays rigid here <>   [Rigid ring in GNINA] [Exclude]

   2D depiction (click a bond)                       Bond ledger (17 bonds: 14 torsions, 1 cut, 2 frozen)
      thick bar + curved arrow = torsion             C3-C4   torsion   ring bond of an opened macrocycle
      thin grey = frozen (reason on hover)           C9-C10  CUT       cut to open the ring (closure atoms added)
      dashed + scissors = cut                        C12=O13 frozen    double bond
      lock = frozen by you                           C1-C15  frozen    rotation moves no atom (methyl)
   [ freeze this bond ]  14 -> 13 / 57   torsional term +4.18 -> +3.88 kcal/mol   [ Hide trivial bonds (1) ]

 Why 14 and not 0:  14 ring torsions  (skeleton 0, polar-H 0, tops 0, esters 0, released amides 0)
 Starting shape: your 3D file? no. Built from SMILES (ETKDGv3, seed 42). Ring pucker, E/Z and stereo are fixed here.
 Options in force: amides frozen, macrocycles open, no freeze rules       flex #a41c
 Prepared file: muscone.pdbqt (sha 9be1...)  declared 14 = written 14 = engine confirmed (after the run)
```

**Depiction encoding is never colour alone**: torsion = thick stroke plus a small rotation arc glyph at the bond midpoint;
frozen = thin grey stroke (the reason on hover and in the ledger); cut = dashed stroke plus a scissors glyph; frozen-by-you = thin
stroke plus a lock glyph and the word "you" in the ledger; polar-H rotors = a small dot at the heavy atom with the same arc glyph.
Merged non-polar hydrogens are never drawn. The depiction is drawn by the frontend from **server-supplied 2D coordinates and the
bond ledger** (section 8.6), so every bond is a real hit target and the same renderer serves thumbnails, the drawer and the
results.

**Accessible equivalent**: the ledger is a sortable table (bond, type, state, reason, atoms moved, class, overridable by).
Selecting a row highlights the bond; clicking a bond selects the row. Keyboard: arrow keys move through the ledger, `F` toggles
freeze, `Esc` returns to the table. Trivial bonds collapse under one row with a count.

**Freezing**: clicking **freeze this bond** on one bond (or a rule) shows a **live preview** (`13 / 57`, penalty, flags) computed by the
server from the cached conformer in about a second, without re-embedding (`POST /api/preps/{id}/ligands/{name}/preview`, [new]).
**Apply** records `user` freezes by atom-index pair (single bond) and stores the exact input string or file hash the indices refer
to (`flexibility.md` 7.2). **Freeze rules** (library-wide) offer the validated rules (polar-H rotors, symmetric tops, esters),
a custom SMARTS field, and always report **how many bonds the rule matched in total and on this ligand**. A rule that matched
nothing raises `FREEZE_NOOP` ("matched 0 of 232 ligands") instead of passing silently.

### 5.5 Modes, options and the rigid acknowledgement

One **flexibility object** per screen (run default), with overrides by library rule, by ligand and by bond (precedence: run
default, library rule, ligand override, bond override). The Plan echoes it fully filled in, so the user sees defaults.

| Setting | Control | Default | Plain-language label and help |
|---|---|---|---|
| Mode | 3 radio cards | **Flexible** | "**Flexible (recommended).** Every rotatable bond can turn, except those chemistry keeps fixed: amides, double bonds, rings smaller than 7." / "**Flexible with my changes.** (3 bonds frozen by you.)" / "**Rigid body.** Nothing turns. Only for fragments or poses that are already placed." |
| Amide bonds | segmented: Planar / Can rotate | Planar | "Real amides are planar. Letting them rotate adds one torsion each (a 9-mer gains 8) and is chemically wrong; use it only for lactam or rotamer questions." |
| Large rings | segmented: Open / Keep rigid | Open | "Open: Ligandry cuts one bond per ring so the ring can flex, and keeps it closed. Only AutoDock-GPU can do this; GNINA will keep the ring rigid." |
| Allow cutting at aromatic atoms | switch | off | Offered as the remedy when `MACRO_KEPT_RIGID` says no C-C bond could be cut |
| O-H, N-H rotors | segmented: Turn / Freeze | Turn | "These turn hydrogens only; freezing them saves a search dimension and 0.3 kcal/mol of penalty each." |
| CF3, CCl3, tert-butyl tops | segmented | Turn | |
| Ester O-C(=O) bonds | segmented | Turn | |
| Freeze by rule | rule list | none | validated SMARTS plus custom; reports matches |
| Open ordinary rings (expert) | switch behind a warning | off | "Physical validity is not assessed. AutoDock-GPU only." The never-exposed options (`untyped_macrocycles`, `double_bond_penalty`, `max_breaks`, `merge_these_atom_types`) have no UI (`flexibility.md` 6.3). |
| Starting shape | per ligand | as in 4.3 | |

**Rigid body acknowledgement** (consequence receipt, appears for the run-level mode and once per screen for per-ligand overrides):

```
Dock every ligand as one rigid piece?
 Each ligand is docked in a single fixed shape. No bond can turn.
 Scores are not comparable with flexible runs, and AutoDock's torsional term becomes 0.
 This is how VS_UI docked small molecules.
 Results will carry a RIGID stamp, and so will exports and reports.
 You can switch back before starting.
                                            [ Keep flexible ]   [ Dock as rigid bodies ]
```

The stored record is `{ack: "user", at, ligands: n, mode}`. The **RIGID** stamp is a distinct chip (outlined, ink, never tinted green or blue) shown in
the Review sentence, the Live header, every results row it applies to, the exports and reports.

### 5.6 Limits and the over-limit policy

Limits are **engine metadata, probed on the installed build** (`flexibility.md` 6.6): AutoDock-GPU v1.6 as built here accepts 57
torsions and 256 atoms (57 and 256 ran, 58 and 257 were rejected: `flexibility.md` 4.8). The brief's "32" is never shown. Each
limit displays its source: `PROBED 2026-10-13 · v1.6` or `TABLE (unverified)`. Checked: written torsions plus flexible-residue
torsions, PDBQT atoms including closure atoms, distinct atom types (AutoDock-GPU: 32).

When a ligand exceeds a limit the Decision Queue item reads:

```
pep_12  KKFWKKFWKKFW   67 torsions   AutoDock-GPU v1.6 as built here accepts 57 (probed).
  [ Freeze bonds to fit ]   [ Skip for AutoDock-GPU ]   [ Run only on engines that can take it ]   [ Start and fail it visibly ]
```

| Option | Behaviour | Result row |
|---|---|---|
| **Freeze bonds to fit** (assist) | Opens the drawer in assist mode (below) | docked with your frozen bonds, tagged "3 frozen by you" |
| **Skip for this engine** | Counted in the header ("1,204 docked, 3 skipped") | status `skipped (by your choice)`, still in tables and exports |
| **Run only on engines that can take it** | Ligand is excluded from AutoDock-GPU and runs on GNINA, Boltz-2, DynamicBind | tagged "not docked by AutoDock-GPU (your choice)" |
| **Start and fail visibly** | | status `failed: 62 torsions > 57 (AutoDock-GPU v1.6, probed)` |

**Assist: freeze bonds to fit.** The assistant *proposes*, never applies. Proposals come in a fixed order of least impact
(`flexibility.md` 6.6): polar-H rotors, symmetric tops, esters, torsions moving at most 3 heavy atoms, side-chain torsions by
increasing moved-atom count; **never backbone**. Each proposal is a diff on the depiction (bonds to be frozen are outlined) with
a live counter, one click to accept. If a class is not enough the assistant says so and offers the next class instead of reaching
further: "Polar-H rotors bring 67 to 60. 3 more must go. Next: symmetric tops (0 found), esters (0), side-chain torsions moving up to 3 atoms (5 found)."
Measured: the 15-mer (62) fits with the polar-H rule alone (55); the 16-mer (67) does not (60).

**Large libraries**: when a full audit before launch is not feasible (preparing 16,000 peptides takes core-hours, `flexibility.md` 4.5),
station 5 audits a **stratified sample** immediately (about 200 ligands, by length and class), and says so: "Audited 200 of 16,212
(sampled by length). The rest are audited as they are prepared." The Review then has a **policy radio group with no preselection**:
"Ligands that turn out to exceed AutoDock-GPU's limit of 57 torsions: ( ) skip and count them ( ) fail them visibly ( ) pause the
screen and ask me". Start stays blocked until one is chosen. This is not an automatic choice (forbidden by `flexibility.md` 6.6),
it is a recorded user choice made when information is incomplete.

### 5.7 Supplied PDBQT files (the VS_UI door)

A PDBQT that the user brings is never regenerated and, today, never audited (`flexibility.md` 0.4, `api-map.md` 7.2 row 2). The
library intake therefore **reads it back**: `BRANCH` count, `TORSDOF`, atom count, atom types, and the Meeko `REMARK SMILES` when
present (Open Babel files have none). Station 5 shows a banner per affected file or a grouped banner:

> **12 ligands came as PDBQT files from you.** 3 of them have 0 torsions. Their structures have 4 to 9 rotatable bonds (from the
> SMILES in the file for 2 of them). They would be docked as rigid pieces.
> [ Re-prepare from structure (recommended) ] [ Dock them as supplied ] [ Leave them out ]
> For the 9 PDBQT files with no SMILES, a rigid ligand and a molecule that is rigid by chemistry look the same here; the Console
> cannot tell which you have. [ Re-prepare from structure ] needs a structure file or SMILES.

"Dock as supplied" is allowed, recorded and stamped `SUPPLIED` on every row (and `RIGID` if the torsion count is 0 with candidate bonds).

### 5.8 What each engine will do with each request

A matrix with one column per selected engine and one row per effective setting that matters for flexibility: ligand torsions,
macrocycle handling, user-frozen bonds, amide setting, protein. Each cell is `Honoured`, `Honoured with change (explain)` or
`Not applicable (the engine decides)`, with per-ligand counts and a drill-down to the ligands affected.

| Request | AutoDock-GPU | GNINA | Vina-GPU `UNVERIFIED` | Boltz-2 | DynamicBind |
|---|---|---|---|---|---|
| Ligand torsions from the prepared file | Honoured exactly (DLG header equals `BRANCH`) | Honoured if given the PDBQT; with the SDF GNINA chooses its own (amide rigid, rings rigid) and prints no count | Honoured via PDBQT [infer] | Not applicable: the model generates the ligand | Not applicable |
| Opened macrocycle | Honoured (closure held, verified) | **Changed**: the PDBQT is rejected ("CG0 is not a valid AutoDock type") and the SDF keeps rings rigid | Unknown, probably not [infer] | Internal | Internal |
| Frozen bonds you chose | Honoured | Honoured via PDBQT (verified: 0.1 degree movement) | via PDBQT [infer] | Not applicable | Not applicable |
| Rigid body | Honoured | Honoured via PDBQT | via PDBQT [infer] | Not applicable | Not applicable |
| Protein | Rigid | Rigid unless flexible side chains are set | Rigid | Predicted together with the ligand | Moves (unless `rigid_protein`) |

Rules from `flexibility.md` 6.4: the planner returns one of the three outcomes for every (ligand, engine) pair and the user
chooses **run with the stated change** or **exclude the ligand from that engine**; the choice is stored per pair. GNINA receives the
prepared PDBQT whenever settings differ from defaults, so that what GNINA moves equals what the audit shows. Making the PDBQT the
unconditional GNINA input needs a docking-quality comparison nobody has run (`flexibility.md` 8.3), so the card says when GNINA
chose its own torsions and labels the count "estimated". [owner]/[verify] before changing the default.

### 5.9 The protein

A one-line statement per engine in the Review, the Live header, the Results header and exports, and a panel on station 5:

- "The protein is held rigid at this one structure." (AutoDock-GPU, GNINA, Vina-GPU)
- "The protein and ligand are both predicted. There is no rigid or flexible switch." (Boltz-2)
- "The protein is allowed to move." / "The protein is held rigid." (DynamicBind, per `rigid_protein`)

**Flexible side chains** are shown as a control that is **disabled with its reason**: "Not available yet for AutoDock-GPU and
Vina-GPU: the maps would be built from the full receptor, so the residues would be counted twice; this needs a rigid/flexible split
that Ligandry does not build yet. GNINA: available by distance once the moved side chains are saved (`--out_flex`)." This is the
honest state of `engine-params.md` section 5 item 12: the Console says "rigid" until both pieces work, then enables the control
with the residue picker, the torsion-budget counter ("flexible residues share the 57-torsion budget") and the 3D view of the moved
side chains.

### 5.10 "Not sampled" (said once, plainly)

A fixed panel on station 5 and in provenance, never dismissable and never collapsed to nothing:

> **What these engines do not explore.** One starting conformer per ligand. Ring shapes (chair or boat, sugar and proline puckers),
> cis or trans amides, E or Z double bonds, stereocentres, tautomers and protonation stay exactly as built. The protein does not
> move (unless stated above). Docking is random: the same ligand can move about 1 kcal/mol between seeds at 20 runs, up to 2.3
> measured for a 26-torsion peptide.

### 5.11 During the run

- The preparation stage emits **one event per ligand** with its audit summary (torsions, flags), so the audit can be opened live. Embedding cost is shown ("preparing pep_204: 25 residues, embedding takes about a minute") so long preparations are not mistaken for hangs.
- Per ligand and engine, the live log line reads "docking with 14 torsions" and, when the engine reports it, "engine confirmed 14".
- Engine rejections show the engine's own message, parsed from its log ("Error: Ligand includes too many rotatable bonds (more than 57)"), as a **warning attached to the ligand** and in the warnings channel.
- A **persistent run banner** appears whenever any ligand is rigid by choice, any request was changed for an engine, or any ligand is skipped: "3 ligands skipped for AutoDock-GPU by your choice · 1 ring rigid in GNINA by your choice · 0 rigid bodies".
- Flexibility settings are read-only while the screen exists. Changing them means a new screen (Duplicate as new) or a resume that re-prepares and shows the diff (`flexibility.md` I8): "Options changed since this screen started: amides now flexible. Re-prepare 240 ligands? [Re-prepare] [Cancel]".

### 5.12 In results

| Place | What is added |
|---|---|
| Every table row | **Flexibility cell**: `14 torsions`, `rigid (your choice)` + RIGID stamp, `3 frozen by you`, `macrocycle rigid in this engine`, `supplied file`, plus flag chips. Click opens the drawer. |
| Columns preset "Flexibility" | written torsions, RDKit strict, frozen by you, torsional term (kcal/mol), **ΔG reported** and **ΔG without the torsional term** (the DLG breakdown has both), engine-confirmed torsions |
| Comparison and consensus | Grouping and warnings by **flexibility fingerprint** (`flex #a41c`): "Scores from different torsion models are not comparable. 12 ligands were docked with frozen bonds; 228 without. [Show only comparable]" |
| Pose viewer | Bonds coloured by audit role on the pose (thick = torsion, grey = frozen), the reason on click, and the **frozen-bond check**: "All 9 frozen bonds kept their angle within 1 degree" or `FROZEN_MOVED` (invalidates the result, `flexibility.md` I11) |
| Exports | Flexibility fields in CSV, SDF properties and PDBQT remarks, the audit JSON, the options, Meeko and RDKit versions, the flex fingerprint, engine-confirmed count; the exported script reproduces the options, not only the defaults (`flexibility.md` I15) |
| Provenance | the full flexibility object, acknowledgements with timestamps, every decision, Meeko and RDKit versions, seeds |

**Audit at scale.** The preparation worker streams per-ligand audits; they are stored in a table keyed by (screen, ligand) with the
options hash, and served paged. The UI never receives 100,000 audits at once.

### 5.13 Flag catalogue with copy

| Flag | Severity | Words |
|---|---|---|
| `RIGID_BODY` | block | "This ligand has 0 torsions although it has 7 rotatable bonds. It would be docked as one rigid piece." |
| `SUPPLIED_FILE_UNAUDITED` | warn | "This PDBQT came from you. Its torsion count (7) can be read; how it was made cannot." |
| `OVER_LIMIT(engine)` | block | "62 torsions. AutoDock-GPU v1.6 as built here accepts 57 (probed)." |
| `ENGINE_CANNOT_HONOUR(engine)` | block until chosen | "GNINA cannot open macrocycles: this ring will be rigid in GNINA." |
| `MACRO_KEPT_RIGID` | warn | "The 16-membered ring could not be opened (no ring C-C single bond to cut)." / "Ring of 40 atoms is over the limit of 33." |
| `TORSDOF_MISMATCH` | info | "Meeko's TORSDOF says 0; 14 torsions are written. AutoDock-GPU uses 14 and adds +4.2 kcal/mol." |
| `AMIDES_FLEXIBLE` | warn | "Amide bonds can rotate in this run. Real amides are planar." |
| `FREEZE_NOOP` | warn | "Your freeze rule matched 0 bonds." / "These bonds were already frozen." |
| `HIGH_TORSIONS` | warn (strong at 25 or more) | "More than 15 torsions: scores can move more than 1 kcal/mol between seeds (measured 0.3 to 2.3). At 25 or more the search gets under 7 percent of the evaluations it asks for." |
| `PENALTY` | info | "AutoDock adds +0.298 kcal/mol per torsion: +4.2 for these 14." (coefficient read from the audit, not hard-coded) |
| `UNEXPLAINED_FREEZE` | fail | "A rotatable bond was left fixed and no rule explains it. This ligand was not docked rather than docked with a hidden constraint." |
| `ENGINE_DISAGREES` | invalidates | "AutoDock-GPU used 12 torsions; the prepared file has 14. This result is marked invalid." |
| `FROZEN_MOVED` | invalidates | "A bond declared frozen turned 37 degrees between poses. This result is marked invalid." |

Flags are never dismissable for good (`flexibility.md` I13). A decision can be **recorded** ("acknowledged by you, 14:03"), and
the flag stays visible on the ligand in results and exports.

### 5.14 Tests that keep this honest

Golden fixtures keyed to the pinned Meeko 0.8.0 and RDKit 2026.09.1 (a library upgrade that moves a count fails loudly and is
reviewed). The frontend renders them from fixture audits, and Playwright runs the real flow against the real prep worker:

- Counts and wording for benznidazole (5, +1.49), muscone (14 written, `TORSDOF` 0, +4.18, GNINA ring rigid), erythromycin (25 written, 12 `TORSDOF`), the 9-mer KLVFFAEDV (39, +11.63), adamantane (0, "rigid by chemistry", no flag): `flexibility.md` Table A.
- The VS_UI scenario: a library holding an `obabel -xr` PDBQT produces `RIGID_BODY`; Start is disabled; each of the three options records and clears it; the exported CSV carries the `SUPPLIED` and `RIGID` stamps.
- The over-limit scenario with the real binary (58 `BRANCH`, 257 atoms): the result row says "58 torsions > 57" and never "no DLG produced".
- Rigid mode: Start is impossible without the acknowledgement; the stamp appears in Review, Live, Results, export; the acknowledgement is in provenance.
- `FREEZE_NOOP`, the resume-with-changed-options re-prepare prompt, and "freeze to fit" assisting 62 to 55 and refusing to touch the backbone.
- A static check that no UI or backend string constructs a rigid fallback (`-xr`, `--rigid`) outside the explicit rigid path.

---

## 6. Monitoring, results, comparison, exports

### 6.1 The Bridge (command center)

The home page is the instrument panel itself. It answers, in one glance: *is the machine healthy, what is running, what needs me,
what finished.*

```
+- GPU 0  RTX 5070 Laptop ---------+ +- CPU 24 -------+ +- RAM 20 GB -----+ +- Data disk -----+ +- Queue ---+
| util  [########............] 71% | | [#####.....] 54%| | 11.2 / 20 GB    | | 412 GB free     | | 1 running |
| VRAM  5.2 / 8.0 GB               | | ~~~~~~~~~~~~~~~ | | ~~~~~~~~~~~~~~~ | | screens 38 GB   | | 0 waiting |
| temp  62 C    power  n/a (WSL2)  | +-----------------+ +-----------------+ | caches  6.1 GB  | +-----------+
| ~~~~~~~~~~~~~~~~~~~~ 5 min  AD|GN|                                         +-----------------+
+----------------------------------+
+- Running ------------------------------------------------------------------------------------------+
| TR vs 240 ligands   running   AD  [####------] 168/240  batch 2 of 3    GN  waiting                  |
| prep ok - grids ok - AD-GPU 70% - GNINA - consensus        38 ligands/min    ETA about 21 min (16-29) |
+------------------------------------------------------------------------------------------------------+
+- Engines -----------------------------+ +- Needs you (2) ----------------+ +- Recent screens -------------+
| AD  v1.6   ok   self-test 12 min ago  | | <> pep_07 would be rigid       | | TR vs drugs  done  232 / 240 |
| GN  v1.3.3 ok   self-test 12 min ago  | | <> muscone: GNINA ring rigid   | | Example      done  5 / 5     |
| VG  not installed [Install]           | +--------------------------------+ +------------------------------+
| B2  not installed [Install]           |
| DB  unavailable here: no kernels      |   [ New screen ]   [ Run the example ]   [ Add components ]
+---------------------------------------+
```

Panels (each has a title bar with its own actions and a collapse):

| Panel | Content | Source |
|---|---|---|
| **GPU tiles** | one per device: utilisation bar (20 LED-style segments plus the number), VRAM used/total, temperature, power; a 5-minute sparkline with **engine bands** behind it (which engine held the GPU when) | telemetry stream, `nvidia-smi` or NVML at 1 Hz. Fields the driver does not report show "n/a" with the reason. Never zero. WSL2 may not report power or temperature [infer: untested here] |
| **CPU, RAM, disk** | utilisation, used/total, free on the data directory with the split (screens, grids, libraries, caches) | telemetry |
| **Queue** | running and waiting screens, reorder by drag, **device contention** warning ("both screens use GPU 0") | `GET /api/queue` [new] |
| **Running** | one card per active screen: Sentence of record (short), mini pipeline graph, per-engine counts, throughput, ETA with range and basis, Pause and Stop | run snapshot + SSE |
| **Engines** | five tiles: state, version, **probed limits**, last self-test time, **Self-test** button | `GET /api/engines` + health + limits |
| **Needs you** | the Decision Queue across drafts and screens | `GET /api/decisions` [new] |
| **Recent screens** | compact table, state light, counts (docked / total, failed), best score sparkline | `GET /api/runs` |
| **Quick actions** | New screen, Run the example, Add components | |

Telemetry states (every gauge implements all four): **live**, **stale** (no update for 5 s: dimmed with "stale 12 s"),
**not available** (a dash plus the reason), **error** (the reason and a retry). Gauges are text-first: the number is the
accessible name, the bar is decoration.

Empty variants: no engine installed ("Nothing to run yet. [Open setup]"), engines but no screens ("Run the example to see a
full result in about a minute"), server unreachable (the whole shell shows "Lost connection to Ligandry. Your work is saved
on the server. Reconnecting... If it does not come back, restart it with `ligandry serve`" and a copy button).

### 6.2 The Live page

```
+----------------------------------------------------------------------------------------------+
| TR vs 240 ligands   running                         [ Pause after this batch ] [ Stop ... ]   |
| Dock 240 ligands into 30.0 x 26.25 x 26.25 A on TR (A,B). Protein rigid. AD-GPU + GNINA.      |
| banner: 3 ligands skipped for AutoDock-GPU (your choice) . 1 ring rigid in GNINA (your choice) |
+--------------------------------------------------+-------------------------------------------+
| Pipeline                                         | Gauges                                    |
|  [Intake]-[Receptor]-[Grids]-[Ligands]-[AD-GPU]-[GNINA]-[Consensus]     | GPU 0 util / VRAM / temp |
|   238 ok   ok         ok      238/240   168/240   --       --           | throughput (per engine)   |
|   2 failed                                                              | ETA about 21 min (16-29)  |
+--------------------------------------------------+-------------------------------------------+
| Funnel (per engine)       | Best so far (AD-GPU, lower is better)  | Warnings (7)                |
| AD  done 168 / failed 2 / | 1 benznidazole  -7.4  5 torsions       | OVER_LIMIT  pep_12  62 > 57  |
|     skipped 3 / pending 67| 2 ...                                  | BUDGET_CAP  pep_30  23 torsions|
+---------------------------+----------------------------------------+-----------------------------+
| Log  [engine v] [ligand] [level v] [search /]   follow [x]                              [save] |
| 14:02:11  prep   $ mk_prepare_ligand ...                                                      |
+----------------------------------------------------------------------------------------------+
```

- **Pipeline graph**: nodes Intake, Receptor, Grids, Ligands, one node per selected engine (in its accent), Consensus. Each node shows state light, counts (done, failed, skipped, total), duration; clicking a node filters the log and warnings to it. While active, a thin flow marker moves along the edge into the active node; under reduced motion it is a static arrow and an "active" outline. Layout is a plain horizontal flex of nodes (no graph library): the pipeline is linear.
- **Progress honesty**: AutoDock-GPU reports **per batch** (one process per batch, results at the end of the batch: `api-map.md` section 4.1), GNINA per ligand. The node says so ("updates every batch, about 2 to 3 min") and shows an indeterminate "working" pulse inside the current batch. Per-ligand progress for batch engines is parsed from the engine's `Job #N took X sec` lines and tagged `parsed from log` [new, `api-map.md` G7].
- **Pause** is labelled for what it does: **"Pause after this batch"**, with the explanation "ligands already running finish; the next batch does not start", and, when the screen is a single batch (the AutoDock-GPU default of 500 in one batch), "This screen has 1 batch and cannot be paused; start with smaller batches" (the Plan sizes batches by duration, so this normally does not occur: `engine-params.md` 5.8). **Stop** opens a receipt: "Stops the engines now. 12 ligands in the current batch are discarded; 168 finished results are kept. Resuming redoes the 12." A softer **Stop after this batch** exists [new].
- **ETA**: per engine from the EWMA of the last 5 batch rates, initialised from the Plan estimate; shown as "about 21 min (16 to 29), from 2 finished batches". Before any batch finishes the chip says `ESTIMATE from this machine's history` or `UNVERIFIED` for engines never measured. The Console records the measured rate per (engine, GPU, preset) in a **calibration store** that feeds the next Plan [new].
- **Funnel**: per engine stacked bar of done, failed, skipped (by your choice), pending. Segments carry texture and a count label so they are readable without colour; clicking a segment filters the table of ligands in that state, with reasons grouped by code ("2 failed: invalid SMILES (1), 62 torsions > 57 (1)"). **Retry failed** is a button when the screen is not active.
- **Best so far**: live top 10 for the primary engine with torsion chips; refreshes when a batch lands.
- **Warnings channel**: engine and preparation warnings as structured items (`code`, `engine`, `ligand`, `message`), deduplicated, separate from the raw log; counted per code. Examples: convergence budget capped, engine rejection with the engine's own message, kernels recompiled, MSA server used.
- **Log**: virtualised terminal with the last 5,000 lines in memory and server-paged history (logs are persisted: `api-map.md` 4.2 says they are not today). Filters by engine, ligand, level, regex search; Follow toggle; text is selectable; **Save log** downloads the server file. Command lines are shown, with secrets redacted.
- **States**: queued, preparing, running (engine), pausing, paused, stopping, stopped, done, done with failures ("232 of 240 docked, 8 failed"), failed ("nothing succeeded: the receptor could not be prepared"), **interrupted** (the server restarted while it ran: today such a run stays `running` with `active: false` forever, `api-map.md` 3.4). Interrupted shows "The server restarted while this ran. 168 results are saved. [Resume] [Mark as stopped]".
- **Notifications**: opt-in browser notification when a screen finishes or needs a decision; the tab title carries progress (`(41%) TR vs 240 ligands`) and the favicon a progress ring. All are off by default.

### 6.3 The Results page

Layout: **facets** (collapsible, left), **table and charts** (centre, resizable split), **Inspector** (right, ligand detail).
The header carries the Sentence of record, the flexibility and protein line, the screen state, and the **hit rule** chip.

**The table** (TanStack Table with TanStack Virtual; rows are fixed height; server-side sort, filter and paging):

| Column group | Columns |
|---|---|
| Identity | rank, structure thumbnail on hover, name, tags, control chip, source |
| Scores | one **ScoreCell** per engine: value, unit, direction in the header; failed ligands show a `failed` chip with the reason ("62 torsions > 57"), never a blank; consensus score with `complete` marker |
| Chemistry | heavy atoms (from the actual structure, not the name: fixes `vsui-audit.md` F-NUM-5), MW, ligand efficiency |
| Flexibility | the Flexibility cell, written torsions, RDKit strict, frozen by you, torsional term, **ΔG** and **ΔG without the torsional term** |
| Quality | convergence badge (budget capped, low cluster agreement, no favourable pose), top cluster size, seed spread when replicates exist, `ENGINE_DISAGREES` or `FROZEN_MOVED` invalidation chips |
| Affinity | Ki as a **range** ("78 µM, plausible 2.7 µM to 2.3 mM", from exp(ΔG/RT) at 298.15 K and the ±2 kcal/mol band, a factor of about 29: `vsui-audit.md` F-NUM-4), ΔΔG against the control with margin |

Numbers: kcal/mol to two decimals as the engines print them; Ki and ranges to two significant figures; tabular numerals; units
in headers only; direction arrow in the header (`↓ better` / `↑ better`) driven by the row's `direction` field
(`api-map.md` 3.4). Ordering respects direction. Null is a dash with the reason, never zero.

**Column presets** (Scores, Chemistry, Flexibility, Quality) and a column chooser; widths and the chosen preset persist per user.

**Filter bar**: a one-line query with autocomplete and chips, parsed into a typed AST sent to the server.

```
engine:gnina  autodock-gpu.score<-7  torsions>15  flag:RIGID_BODY  status:failed  tag:control  name:~KKF  mw<500
```

Facets repeat the same filters as checkboxes and ranges with counts. **Saved views** keep a query plus columns and sort; the URL
carries them, so they can be shared.

**Selection and bulk actions**: checkbox, Shift-range, `x` toggles the focused row, "**Select all N matching this filter**"
(server-side selection by query, as in a mail client, so 100,000 rows never travel to the browser). The toolbar appears with
the count:

| Action | What it does |
|---|---|
| Pin to compare | up to 4 (ligands in this screen, poses, or screens) into the Compare tray |
| Export... | the Export dialog with the selection preloaded (6.8) |
| Tag, Hide, Copy names / SMILES | local bookkeeping stored on the server |
| **Re-run these with...** | creates a **child screen draft** with the parent's target, box and library subset, where engine, preset or flexibility can be changed. Used for "Refine the top 1 percent with GNINA `refinement`" and for "Max accuracy on the shortlist". Lineage ("derived from X, 120 ligands, filter: ...") appears in provenance |
| Re-run with 3 more seeds | replicate seeds for the selection; the spread appears in the table |
| Open poses | multi-pose viewer for the selection |

**Keyboard**: `j`/`k` or arrows move, `Space` or `x` selects, `Enter` opens the ligand, `p` the pose, `c` pins to compare, `/` focuses the
filter, `f` toggles the flag filter, `e` exports, `g` then `c` goes to Consensus. Single-key shortcuts can be turned off
(WCAG 2.1.4) in Settings > Keyboard.

**Live results**: while a screen runs, the table is a snapshot (`as_of` the last event sequence it saw); a pill "12 new results, refresh" avoids rows shifting under the cursor.

**Hit rule**: the header chip reads "Hit: ΔG < control − 1.0 kcal/mol (default, set by you)" and is editable. A control's own seed spread is used as the margin when replicates exist. With no control in the screen the chip becomes "No control in this screen: add one to judge scores" (`engine-params.md` X-NO-CONTROL). There are no hard-coded thresholds anywhere (`vsui-audit.md` F-NUM-7).

### 6.4 Charts

Charts are ECharts, built from server **aggregates**, never from raw rows above 5,000 points. Every chart sits in a **ChartFrame**
that provides title, the question it answers, a legend whenever there are two or more series (identity is never colour alone),
selective direct labels, a hover tooltip on every mark, a **View as table** toggle, and PNG/SVG save. Rules adopted from the
dataviz method: one axis (never dual axes), thin marks with a 2 px surface gap, recessive grid, text in text tokens (series colour
only on the mark), engine colours assigned per engine and never repainted when a filter changes the series count, dark and light
sets both validated (section 8.2).

| Chart | Job | Encoding | Linking |
|---|---|---|---|
| **Score distribution** | where do scores fall, how do they compare with the control | histogram per engine as small multiples (not overlays), adjustable bins, control as a dashed reference line with its label | brush sets a score-range filter on the table |
| **Score vs torsions** | does flexibility bias the ranking | scatter, x torsions, y score; colour = engine (monogram in the legend); marker shape = flexibility class (circle flexible, square frozen by you, triangle rigid by choice); density bins above 5,000 points | brush selects ligands |
| **Score vs heavy atoms** | size bias, ligand efficiency | scatter or binned density | brush |
| **Engine against engine** | do two engines agree | scatter with Spearman ρ in the corner, rank-rank toggle, density bins | brush |
| **Funnel** | where did ligands go | stacked bars: done, failed, skipped, pending | click filters |
| **Seed spread** | how reliable is each score | dumbbell: min to max across seeds per ligand (needs replicates) | click opens ligand |
| **Top cluster size** | confidence in the best pose | bar for the top hits | |

Chart-wide notes: a ΔG axis is inverted by default for lower-is-better so "up is better" reads consistently, with the axis label
saying so ("Estimated free energy of binding (kcal/mol), lower is better"); engines with different units never share an axis.

### 6.5 Consensus

Opened from the results page or `/screens/:id/consensus`. Ranking is computed **per request on the server** (today `/results` does
it per call and presets are not listed: `api-map.md` 3.4), so editing weights re-ranks live (debounced 250 ms).

- **Terms table**: rows are `engine.field` terms (for example `gnina.score`, `gnina.cnn_affinity`, `dynamicbind.lddt`). Columns: engine chip, field, **direction** (read from the data; override is possible and carries a warning), weight slider (shown normalised), live contribution. Method: min-max (default) or rank, with the help line "Scores are rescaled 0 to 1 within this screen before weighting. They cannot be compared across screens."
- **Presets**: `vina+cnn` (0.4 Vina score lower is better, 0.6 CNNaffinity higher is better), `dbsa` (0.5 affinity, 0.5 lDDT, both higher is better), `dbsa-legacy` (shown only with "ranks the weakest predicted binders first; reproduces old results only"), and **My presets**. The preset ids must be URL-safe (`vina-cnn`): today `vina+cnn` breaks unless `%2B` is sent (`api-map.md` 3.4).
- **Incomplete ligands** (missing any term) are listed separately with reasons ("missing GNINA: failed, invalid SMILES"), never ranked with a partial score.
- **Rank correlation**: a heatmap of Spearman ρ between engines (diverging blue-red with a neutral midpoint; the number in every cell so colour is not the only carrier).
- **Overlap**: an UpSet-style plot of the top K of each engine (custom, drawn as bars plus a membership matrix).
- **Per-ligand profile**: a dot-per-engine strip on the 0 to 1 normalised axis with a thin connecting line, which reads more accurately than a radar. The PLAN names a radar view; offer it as an alternative toggle, not the default, because radial areas compare poorly. [owner]
- **Stability** [new]: "7 of the top 10 stay in the top 10 when each weight changes by 20 percent" (server perturbation).
- **Comparability banner**: if the screen mixes flexibility fingerprints or box sizes, a banner states it and offers "Show only comparable".

### 6.6 The pose viewer

One Mol* plugin instance per page, lazy-loaded (the viewer bundle is 5.27 MB raw and 1.50 MB gzipped [ran], so it is a separate chunk
loaded when a pose or the pocket station opens). Layout: pose list (left), viewport (centre), contacts and metrics (right).

**Facts that shape the design** [ran unless noted]:

- Mol* 5.13.1 registers a PDBQT parser and ships a contacts module covering hydrogen bonds, hydrophobic contacts, halogen bonds, metal coordination, charged (ionic) contacts and water bridges. So the viewer should need no format conversion for AutoDock-GPU and Vina-GPU poses, only clean-up (see the closure atoms below). I confirmed the parser is registered; I did not render a pose, so the first build task is a one-hour spike loading a real `-best.pdbqt` and a GNINA SDF [infer]. This answers the open question in `api-map.md` section 11 as far as the code goes.
- PDBQT poses are united-atom (non-polar hydrogens merged) and macrocycle closure pseudo-atoms (`CG0`, `G0`) are present in the file. The **display structure** served by the backend strips closure atoms and maps AutoDock types to elements, so the viewer never shows a stray atom [new].
- **Contacts are geometric definitions**, labelled so: "Contacts: geometric definitions from Mol* 5.13.1, not energies". The UI never calls them "analysis of binding" (`vsui-audit.md` F-VWR-2). Residues are always listed with their **chain** (VS_UI mixed chains).

Features:

| Feature | Detail |
|---|---|
| Pose list | AutoDock-GPU: one row per cluster (rank, lowest energy, run, mean, size), plus all runs; GNINA: each mode with `minimizedAffinity`, `CNNscore`, `CNNaffinity`, `CNN_VS`, variance. The row **marked "reported"** is the one whose numbers appear in the table, with "GNINA's own top pose is #1 (CNNscore 0.68); the reported pose is #2 (best Vina score)" when they differ (`engine-params.md` GN-RANK) |
| Box and reference | the box as a wireframe; the reference or control pose as a ghost; **distance of the ligand centroid from the box centre** for engines that do not use the box (Boltz-2, DynamicBind) with an "outside the pocket" flag |
| Contacts | toggle per type; table (residue with chain, atom pair, type, distance); selecting a row focuses it. Buried fraction, residue list |
| Flexibility on the pose | ligand bonds coloured by audit role (thick torsion, thin frozen), reason on click, the frozen-bond check result (needs the atom map from the prepared file, `flexibility.md` I11) |
| Receptor | **as prepared** (the protonated, waters-removed structure the engine used) with a toggle to the original; chains tinted neutrally |
| Boltz-2 | its predicted complex is in its own frame; the backend superposes receptor Cα atoms onto the target structure and serves the transformed ligand, with the RMSD of the superposition shown [new, `api-map.md` G9] |
| DynamicBind | no pose files are collected today, so the tab is disabled with the reason "This engine's poses are not collected yet" [new] |
| Images | PNG snapshot with a "publication" preset (white background, chain-qualified residue labels); transparent option |
| Keyboard | `r` reset view, `b` box, `h` contacts, `[` and `]` previous/next pose, `1` to `9` pick pose, `f` focus ligand; arrow keys nudge the camera (accessible alternative to dragging) |

The row-to-viewer **shared-element transition** (the table row's thumbnail grows into the pose header) uses one Framer Motion
`layoutId` at a time and is replaced by a plain cross-fade, or nothing, under reduced motion. No WebGL2: the viewer is replaced
by a notice and the pose list and contacts table keep working.

### 6.7 Comparison

A **Compare tray** docks bottom-right of Results and Live; it holds up to 4 pins (ligands in a screen, poses, screens) and opens
`/compare`. **No comparison happens silently across non-comparable inputs**: the first panel is always the
**comparability verdict**.

| Check | Result |
|---|---|
| Same target (receptor hash and keep/remove choices) | ● / ▲ / ■ |
| Same box and spacing | a different box size is called out: "box 30 Å against 60 Å: scores answer different questions" |
| Same library or the intersection | counts |
| Same engines and versions | |
| Same flexibility fingerprint | "flex #a41c against #77de: 12 ligands had frozen bonds" |
| Same preset and parameters; seeds | diff list |

Then the mode-specific views:

- **Screen against screen**: score A against score B per ligand (scatter with ρ), **rank-shift table** (largest movers), overlap of the top K, and a **diff of the two Sentences of record** with changed words highlighted. Only raw per-engine scores are compared, never cross-screen normalised consensus.
- **One ligand across engines**: scores side by side, pose overlay with the RMSD between engines' poses, contacts diff, consensus rank.
- **Pose against pose**: overlay, RMSD, contacts gained and lost, a **dihedral table** for every torsion bond of the ligand (angle in each pose).
- **Seed replicates**: spread per ligand.

### 6.8 Exports, reports, scripts

Every export is a **job** (`POST /api/exports`) streamed to the browser as a normal download; the UI never prints a server path
(`vsui-audit.md` F-EXP-3). A small export is immediate; a big one shows a progress row in the Files tab and the notification
centre.

| Export | Content |
|---|---|
| **CSV** | one row per ligand; a commented header block carries provenance (receptor hash, box, engine versions and flags, seeds, flexibility fingerprint, library hash, date); failed ligands included with their error text and code; booleans as `true`/`false`; NaN distinguished from missing (`api-map.md` section 2) |
| **SDF** (poses) | pose coordinates plus properties: scores, torsions written, flags, the audit hash, the pose rank; one file per engine or merged |
| **PDBQT** poses; **merged complex** (receptor + pose, PDB) | for downstream viewers |
| **Audit JSON** | the per-ligand bond ledgers and options |
| **Failures CSV** | every failed or skipped ligand, engine, code, message |
| **Images** | PNG and SVG of charts and poses |
| **Report (HTML)** | a single offline file: Sentence of record, **Methods paragraph**, parameters, software versions and probed limits, tables, charts as SVG, top poses, the flexibility summary and stamps, decisions and acknowledgements. No external requests |
| **Script (bash or SLURM)** | generated **from the screen's manifest**, covering every engine and the flexibility options (today the exporter knows only AutoDock-GPU and ignores the form: `vsui-audit.md` F-EXP-2, `api-map.md` 3.5); SLURM form fields (partition, GPU request, memory, time, CPUs) are inputs with sensible defaults from the detected host, not hard-coded |
| **Run manifest** (`ligandry.run.json`) | everything needed to recreate the screen (inputs by hash, Plan, decisions); importable in New screen |
| **Bundle** (zip) | the above with checksums |

The **Methods paragraph** is generated server-side from stored provenance so it cannot drift, and it is copyable:

> Docking was run with AutoDock-GPU v1.6 (built for compute capability 12.0) and GNINA v1.3.3 into a 30.0 × 26.25 × 26.25 Å box
> centred at (58.99, 58.47, 49.19) on trypanothione reductase (chains A and B; receptor sha256 3f9a...; hydrogens present in the file were kept; no
> waters or hetero groups were present; the protein was held rigid). Ligands (n = 240) were built from SMILES with
> RDKit 2026.09.1 (ETKDGv3, seed 42, MMFF94) and prepared with Meeko 0.8.0 (Gasteiger charges, amides planar, macrocycles
> opened); all ligands were flexible (median 6 torsions, maximum 41). AutoDock-GPU used the Balanced preset (20 to 100 runs by
> torsion count, seeds recorded). Docking is stochastic; scores for flexible ligands can move about 1 kcal/mol between seeds.

### 6.9 The command palette and keyboard

`Ctrl+K` (also `Cmd+K`) opens a centred palette built on Radix Dialog and `cmdk`. One input, grouped results, each result with its
shortcut and a one-line consequence. Prefix filters: `>` actions, `@` objects, `?` explain, `#` tags.

| Group | Examples |
|---|---|
| **Go to** | "Bridge", "Screens", "Components", "Doctor", "Settings: Network" |
| **Do** (context-sensitive) | "New screen", "Run the example", "Pause after this batch", "Export selection as SDF", "Re-run these with GNINA refinement", "Open the Decision Queue", "Check again (system packages)", "Self-test AutoDock-GPU", "Rebuild AutoDock-GPU for this GPU" |
| **Find** | ligands in the current screen (`@benznidazole`), screens, targets, libraries, saved views |
| **Set** | "Theme: light", "Density: compact", "Show provenance on every number", "Reduce motion", "Turn single-key shortcuts off" |
| **Explain** | "explain torsion", "explain CNNscore", "explain seed": the hovercard text with an example from the data on screen |

Global keys: `Ctrl+K` palette, `?` shortcuts for the current page, `g` then `b/s/t/l/c` go to Bridge/Screens/Targets/Libraries/Components,
`n` new screen, `/` focus the filter, `[` and `]` toggle rail and Inspector, `Esc` closes the top layer. **Destructive actions never
have single-key shortcuts** (Stop and Delete are reachable by keyboard through the palette and a receipt). All single-key
shortcuts can be disabled.

---

## 7. Components, settings, doctor

### 7.1 Components

The same install engine as the Setup Console, available any time. Layout: a filter row (All, Installed, Available, Needs attention),
then cards grouped Core, Engines, Prep tools, Backends, Extras.

Card states (a shaped light plus words):

| State | Words | Primary action |
|---|---|---|
| ● Installed and verified | "v1.6 · built for compute capability 12.0 · self-test 12 min ago" | Self-test, Details |
| ▲ Installed, attention | "Update available: 1.3.4" or "Built for a GPU this machine no longer has" | Update, Rebuild |
| ■ Installed but failing | "Missing libcudnn.so.9, provided by CUDA libraries" | Repair |
| ○ Available | "1.96 GB download · about 36 min at your speed `ESTIMATE` · compatible" | Install |
| ○ Available with caveats | the caveat in words, never an info note | Install |
| ■ Unavailable here | the reason and the alternatives ("Needs OpenCL: this WSL2 GPU exposes CUDA only") | none (no dead button; the reason is the content) |
| ◐ Installing / queued | the progress meter | Cancel |

**Component detail** (`/components/:id`): description; requirements with their reasons (required and conditional dependencies
resolved for this host); the steps with titles and reasons; sizes (download, on disk, build env); **limits probed on this build**
with date, version and a **Re-probe** button (AutoDock-GPU: 57 torsions, 256 atoms, 32 atom types); source, version, sha256;
installed at; host fingerprint (glibc, arch, GPU compute capabilities, driver); last self-test; which screens used it.

Actions, each behind a receipt:

- **Verify** (self-test with a real tiny job). **Repair** (4.12). **Update**: manual, never automatic; "Check for updates" reads a pinned release index and needs the network (offline: disabled with the reason); updates are per component.
- **Rebuild for this machine** (AutoDock-GPU on Blackwell when the GPU or prefix changed). Receipt: "Builds again for compute capability 8.9: about 1.5 GB of build tools, 3 to 10 minutes. The current build stays until the new one passes its self-test."
- **Uninstall**. Receipt: "Removes GNINA (2.0 GB). Needed by: nothing installed. Your screens, libraries and targets are not touched. Screens that used GNINA stay viewable and cannot be resumed until it is reinstalled." A component that other installed components require is blocked with the names, and the CLI `--force` equivalent is mentioned but not offered here.
- **Add to a profile / Save components.lock**: the exact installed set with versions and checksums, for reproducing on another machine.

### 7.2 Doctor

A page of checks with the same row anatomy as Setup step 1, plus **Run all self-tests** (about 10 to 20 s, progress per engine).

| Group | Checks |
|---|---|
| Installation | every installed component's files exist and match their sha256; `state.json` is valid (auto-restored from `.bak` or rebuilt from the filesystem when truncated); no stale install lock |
| Engines | each engine's self-test (a real tiny dock, not `--version`); **loader errors decoded**: `libcudnn.so.9` becomes "provided by CUDA libraries"; `libOpenCL.so.1` becomes `ocl-icd-libopencl1`; `GLIBC_2.34 not found` becomes "needs Ubuntu 22.04 or newer"; exec format error becomes "built for a different CPU type" (today a glibc error is reported healthy: `install-map.md` 1.7) |
| Machine | host fingerprint against install time (GPU generation, driver, glibc, prefix path); free disk on prefix, data and temp; RAM |
| Prep tools | `import rdkit`, run `autogrid4`, Meeko and PDB2PQR present (today `doctor` never tests them: `install-map.md` 1.7) |
| Data | database opens, library files referenced by screens exist, screens left `running` by a dead server (offer **Mark as interrupted**) |
| Network | each host in use, with timing; proxy and CA in effect |

**Repair everything that is safe** is one button with a receipt listing each action. **Copy diagnostic report** copies a redacted text
block (home directory shown as `~`, tokens removed, host, GPUs, versions, check results, last 40 log lines) and **Download diagnostics**
saves a zip with logs, the last Plan and the host JSON. Nothing is sent anywhere.

### 7.3 Settings

All preferences live on the server (so they follow the user across browsers on the machine); per-viewer conveniences (a collapsed
panel, the last tab) use `localStorage` inside try/catch and the UI renders correctly without it.

| Section | Contents |
|---|---|
| **General** | default presets per engine; default data directory (view; changing it **moves** with a preview of what moves and how long); "Open the Bridge or the last screen on start" |
| **Appearance** | Theme (System, Dark, Light), Density (Compact, Comfortable, Spacious), Motion (System, Reduce), Text size (85 to 150 percent), "Use patterns as well as colours in charts", "Show provenance on every number" |
| **Keyboard** | the full list, remap, **turn single-key shortcuts off** |
| **Paths and disk** | software prefix (read-only), data directory, cache locations; **disk usage by category** (screens, libraries, grid cache, download cache, logs) with cleanup actions behind receipts: "Delete screen files older than 90 days (keeps results and provenance): frees 21 GB", "Clear grid maps not used by any screen: frees 1.2 GB" |
| **Network** | proxy URL and `no_proxy`, CA bundle file, mirror base URLs (GitHub releases, PyPI index, conda channel alias, Hugging Face endpoint), GitHub token, **Test** table (host, time, result), "I am offline: do not try the network" |
| **Server** | bind address (default `127.0.0.1`, "This computer only"), port, **token** (rotate), "Allow other computers" with a warning and a mandatory token; the current Host/Origin allow-list |
| **What leaves this computer** | an itemised list with a switch each: PDB downloads from RCSB, Boltz-2's alignment server (your protein sequence goes to api.colabfold.com), installer downloads, update checks. Anything not listed does not leave |
| **About** | versions, **licences and citations** for every engine and tool with Copy buttons ("cite these when you publish"), open-source licence list for the UI (generated at build time) |

---

## 8. Design system

Name: **Graphite and signal**. Dark-first: dark is the default when the OS expresses no preference, light follows the OS or the
toggle. Chrome is monochrome; **colour is reserved for meaning** (five engine accents, a small set of state lights, one pair of
chart ramps). Every colour pair below was machine-checked [ran]; the checks and their numbers are in Appendix C.

### 8.1 Tokens (the contract)

Tokens are CSS custom properties on `:root` (the source of truth); Tailwind reads them through its `@theme` layer, so classes and
raw CSS agree. Dark values are the default; light applies under the OS preference unless the user chose dark, and always under
`data-theme="light"`.

```css
:root {                                  /* dark: default */
  color-scheme: dark;
  /* surfaces */
  --bg-canvas:#0d0f12;  --bg-1:#13161a;  --bg-2:#1a1d23;  --bg-3:#22262d;
  --line-1:#262b33;     --line-2:#3a404a; --line-input:#6b7380;   /* input border 3.53:1 on bg-2 */
  /* ink */
  --ink-1:#e9ecf1;      --ink-2:#b4bbc7;  --ink-3:#8f97a4;        /* 15.3 / 9.4 / 6.2 on bg-1; 5.2 on bg-3 */
  --focus:#e9ecf1;                                                /* 2px ring + 2px offset in the surface colour */
  /* state (marks) and their text variants */
  --ok:#0ca30c;  --warn:#fab219;  --serious:#ec835a;  --crit:#d03b3b;
  --ok-text:#3fc23f; --warn-text:#fab219; --serious-text:#ec835a; --crit-text:#ef6b6b;
  /* engine accents, validated all-pairs; marks only on bg-1 and bg-2 */
  --eng-ad:#236cb9; --eng-gn:#1ca198; --eng-vg:#a075e0; --eng-b2:#a24d80; --eng-db:#b76417;
}
@media (prefers-color-scheme: light) {
  :root:not([data-theme="dark"]) { /* light tokens, below */ }
}
:root[data-theme="light"] {
  color-scheme: light;
  --bg-canvas:#f1f2f4;  --bg-1:#fbfbfa;  --bg-2:#f5f6f7;  --bg-3:#eaecef;
  --line-1:#dcdfe5;     --line-2:#c3c8d0; --line-input:#7c8492;   /* 3.64:1 on bg-1 */
  --ink-1:#14171c;      --ink-2:#474e5c;  --ink-3:#5b6270;        /* 17.4 / 8.1 / 5.9 on bg-1; 5.2 on bg-3 */
  --focus:#14171c;
  --ok:#0ca30c; --warn:#fab219; --serious:#ec835a; --crit:#d03b3b;
  --ok-text:#006300; --warn-text:#7a5200; --serious-text:#a8441a; --crit-text:#b02a2a;
  --eng-ad:#265c98; --eng-gn:#008c84; --eng-vg:#8b6cbc; --eng-b2:#853d68; --eng-db:#b65c00;
}
```

(The second block under `@media` is identical to `[data-theme="light"]`; the build emits it once from a single source.)

Rules that follow from the numbers [ran]:

- **Text** wears `--ink-*` tokens only, never an engine or state colour (the dataviz rule that text never wears the series colour). Body text uses `ink-1` or `ink-2` (at least 7.7:1 on `bg-2`); `ink-3` is for captions and placeholders (at least 4.5:1 everywhere it is allowed: `bg-1`, `bg-2`, `bg-3`).
- **State marks**: dark mode, all four clear 3:1 on `bg-1` and `bg-2` (good 5.4, warning 9.9, serious 6.9, critical 3.8). **Light mode: warning (1.77) and serious (2.55) are below 3:1 as fills**, so state lights always carry a distinct glyph and, in light mode, a 1.5 px `ink-1` outline; state *text* uses the `-text` variants (at least 5.0:1 on `bg-1`, `bg-2`, `bg-3`).
- **Engine marks on `bg-3`** (hover and selected rows) fall to 2.83:1 for AutoDock-GPU and Boltz-2 in dark mode, so on `bg-3` the accent appears only on the monogram chip, which carries a 1 px `ink-1` outline; plotted marks stay on `bg-1` and `bg-2` (3.14:1 or better).
- **Focus** is a 2 px `--focus` ring with a 2 px gap in the surface colour: at least 12.8:1 against every surface, in both themes. A visible focus ring is never removed.
- **Selected row**: `bg-3` plus a 2 px `ink-1` bar on the leading edge. **Links** are `ink-1` with an underline (blue is taken by AutoDock-GPU).
- Forced-colors: `@media (forced-colors: active)` maps surfaces to `Canvas`, text to `CanvasText`, focus and selection to `Highlight`, and engine/state glyphs rely on shape and text, which are already present.

### 8.2 Engine accents and chart colours

| Engine | Monogram | Dark | Light | Notes |
|---|---|---|---|---|
| AutoDock-GPU | **AD** | `#236cb9` | `#265c98` | blue |
| GNINA | **GN** | `#1ca198` | `#008c84` | teal |
| Vina-GPU | **VG** | `#a075e0` | `#8b6cbc` | violet |
| Boltz-2 | **B2** | `#a24d80` | `#853d68` | plum |
| DynamicBind | **DB** | `#b76417` | `#b65c00` | orange |

**Validation [ran]** with the dataviz validator, `--pairs all` (the strictest setting, because any two engines can sit side by side
in a scatter, a matrix or an UpSet plot), dark against `#14171c` and light against `#fbfbfa`. Re-run against the shipped surfaces: dark `bg-1` (`#13161a`) and `bg-2` (`#1a1d23`) pass the 3:1 contrast gate; dark `bg-3` (`#22262d`) warns for AD and B2 (2.83:1), the case the rule in 8.1 handles; light `bg-1`, `bg-2` and `bg-3` all pass:

| | Lightness band | Chroma floor | Worst colour-blind pair (protan/deutan, target 8) | Worst normal-vision pair (floor 15) | Contrast vs surface (3:1) |
|---|---|---|---|---|---|
| Dark | pass | pass | 8.5 (`#a075e0` against `#236cb9`, protan); tritan 6.3 (reported, not gated) | 15.6 (`#a24d80` against `#a075e0`) | pass |
| Light | pass | pass | 8.4 (`#8b6cbc` against `#008c84`, deutan); tritan 11.5 | 15.6 (`#853d68` against `#8b6cbc`) | pass |

The reference palette of the dataviz skill passes all-pairs only for its first three slots, and no five of its eight hues pass all
pairs [ran: 0 of 56 five-hue subsets passed both modes]. These five hues are my own, found by search over OKLCH with the validator
as the objective and the **hue arcs of the state lights (red, amber, green) deliberately excluded**, so an engine chip is never
mistaken for a state light. The colour-blind separations sit close to the target, so identity is **never colour alone**: every
engine appears as its two-letter monogram in a rectangular chip (state lights are circles, triangles, diamonds and squares), charts have a legend and
direct labels, and "patterns as well as colours" is a setting. Engine colours are fixed per engine, not per rank, so a filter never
repaints a series.

**Other chart colour roles** (reused from the dataviz reference palette, not re-run by me): sequential = its blue ramp steps 100 to
700, only for continuous magnitude (heat cells), never in a cell that also encodes an engine; diverging = its blue to red pair with
a neutral midpoint (`#f0efec` light, `#383835` dark) for correlation; status colours as in 8.1. Chart surfaces use `bg-1`.

### 8.3 Typography (offline)

Two families, self-hosted, no CDN: **Inter** (variable, wght 100 to 900) for the interface; **JetBrains Mono** (variable, wght 100 to 800) for
readouts, the terminal, SMILES, hashes and commands. Both are SIL OFL 1.1. Fallback stack `system-ui, "Segoe UI", sans-serif` and
`ui-monospace, "SF Mono", Menlo, monospace`; text is never emoji.

**Verified [ran] on the fontsource 5.3.0 woff2 subsets**: the latin and greek subsets contain Å, Δ, ±, μ, σ, −, ×, ·, °, ↑, ↓
but **not ≤ ≥ → ≈ ⁻** (they are outside Google's latin range [infer: why]), and Inter's variable file exposes `tnum` and `pnum` (no `zero`
feature). Sizes: Inter latin 48 KB, greek 19 KB; JetBrains Mono latin 40 KB, greek 9 KB; about 117 KB for the four files.
Consequences:

1. The build runs **`pyftsubset`** from the upstream OFL font files with an explicit glyph list (Basic Latin, Latin-1, Greek, and `≤ ≥ → ≈ ⁻ ¹ ² ³ ∞ ≠ − · …`), instead of using fontsource subsets blindly. [new] [infer: that the upstream full fonts contain those glyphs; the first build step verifies it].
2. A **glyph-coverage test** collects every character in the microcopy catalog and the glossary and fails CI if any is missing from the shipped fonts (the VS_UI missing-glyph problem, prevented by a test).
3. Numbers in tables and readouts use `font-variant-numeric: tabular-nums` (Inter `tnum`) or JetBrains Mono (monospaced); the thousands separator is a thin space in tables and a comma in prose.

Type scale (rem, 16 px root; the UI base is 14 px, captions never below 12 px; fluid between 1024 and 2560 px with
`clamp()`, honouring the user's text-size setting):

| Token | Size / line | Use |
|---|---|---|
| `--text-xs` | 12 / 16 | captions, units, chips |
| `--text-sm` | 13 / 18 | table cells, secondary text, log |
| `--text-base` | 14 / 20 | body, controls |
| `--text-md` | 16 / 24 | panel titles, sentence of record |
| `--text-lg` | 20 / 28 | page titles |
| `--text-xl` | 28 / 34 | hero readouts (ETA, counts) in Inter |
| `--text-gauge` | 40 / 44 | gauge numerals in JetBrains Mono |

Weights: 400 body, 500 labels and table headers, 600 titles. Letter-spacing 0 except +0.02em on small caps and monograms. Line length
in prose panels is capped at 72 characters.

### 8.4 Spacing, layout, density, elevation

- 4 px grid. Spacing tokens: 2, 4, 8, 12, 16, 24, 32, 48, 64. Radii: 3 (chips, inputs), 6 (cards), 10 (dialogs). Borders are 1 px hairlines; depth comes from surface steps (`bg-canvas` to `bg-3`), not shadows. Glass (a 12 px backdrop blur over a 92 percent surface) only on the palette and popovers, with a solid fallback and none under forced-colors.
- **Density** (a global setting, scoped by a data attribute): Compact (table rows 28 px, controls 28 px), Comfortable (36 and 32), Spacious (44 and 40). Default **Comfortable** for the stations and Setup; the Bridge, Live and Results tables default to **Compact** to deliver instrument density. Every interactive target is at least 24 by 24 CSS px (WCAG 2.5.8), primary actions at least 32.
- Layout: a CSS grid shell; panels are resizable splits (min size enforced); the Status Strip and top bar are fixed; page content scrolls inside panels, never the whole window, so telemetry never leaves the screen.
- z-order: content 0, sticky headers 10, Inspector overlay 20, dialogs 30, palette 40, toasts 50.

### 8.5 Motion

Principle: **motion communicates state change or continuity, nothing else.** Tokens: `--dur-fast` 120 ms, `--dur-base` 200 ms,
`--dur-slow` 320 ms (no animation longer than 400 ms); easings `--ease-out` for entering, `--ease-in-out` for movement, springs only
for the gauge smoothing (stiffness high, no overshoot).

| Motion | Where | Reduced-motion behaviour |
|---|---|---|
| Panel and drawer slide, dialog fade-scale (opacity and transform only) | overlays | opacity step, no movement |
| Sentence of record: changed words flash once (background wash 600 ms) | Review, Plan edits | the changed segments get a static underline and a "changed" chip for 3 s |
| Gauge bars and sparklines glide between samples (at most 4 visual updates per second) | Bridge, Live | values step without interpolation |
| Pipeline flow marker moving along an edge | Live | static arrow plus an "active" outline |
| Running light (rotating arc), install heartbeat | everywhere active | static arc and a text suffix "working" |
| Row to pose shared-element transition (one `layoutId` at a time) | Results | cross-fade, then instant |
| Skeleton shimmer | loading panels | static tinted skeleton |
| Toasts | system notices | appear without slide |

Rules: only `transform` and `opacity` animate; nothing animates inside virtualised rows; `MotionConfig reducedMotion="user"` wraps
the app and Framer Motion is loaded with `LazyMotion` (`domAnimation`) to keep it small; the user setting (Settings > Appearance >
Motion) overrides the OS in either direction; no looping decoration anywhere (the only loops are live-state indicators, and they stop under reduced motion).

### 8.6 Iconography, brand and the molecule depiction

- **Icons**: Lucide (ISC) at 16, 20 and 24 px with a 1.5 px stroke, inlined as an SVG sprite (no icon font, no emoji; the VS_UI emoji icons rendered as boxes on this host). A **custom domain set** is drawn in the same grid: torsion bond (bond with rotation arc), frozen bond, cut bond (scissors), rigid body, box, pocket, receptor, ligand, pose, cluster, consensus, self-test, build, decision (diamond), evidence chips. Decorative icons are `aria-hidden`; meaningful ones carry a label.
- **State glyph set**: ● ok (filled circle), ○ info (outline circle), ▲ warning, ◆ decision (diamond, "needs you"), ■ block (stop square), ✕ failed (cross in a circle), ◐ running (arc, rotating, static under reduced motion), ◌ queued (dashed circle), ❚❚ paused, ⊘ skipped, – not available. Each pairs with a word wherever space allows.
- **Brand**: a wordmark (Inter 600, tight tracking) and a mark of a ring (the pocket) with an offset dot (the ligand), monochrome. The mark, a favicon set (including a progress-ring variant), and illustrated empty states (line drawings in `ink-3`) are a designer task, not specified here beyond that. The old working name does not appear anywhere.
- **Molecule depiction contract**: `GET /api/.../depiction` returns `{atoms:[{i, el, x, y, charge, h}], bonds:[{a, b, order, aromatic, state, reason, cls, moves}]}` with 2D coordinates from RDKit `Compute2DCoords` (server, cached by canonical SMILES) and atom indices of the **prepared molecule** (heavy atoms in input order). One React component, `MoleculeDepiction`, draws it as SVG in three modes: `thumbnail` (skeleton only, memoised per ligand), `audit` (bond roles, hit targets of at least 14 px, tooltips, keyboard via the ledger), and `static` for reports. Because the frontend draws it, it also serves the freeze preview, the assist overlay and the print report, and no RDKit.js (a multi-megabyte WASM bundle) is needed in the browser.

### 8.7 Component inventory

Every component ships in the `/__kit` gallery with **all** its states, in both themes and all three densities; those screenshots are the
visual-regression baseline (section 10.8).

**Foundations** (Radix primitives with our tokens)

| Component | States and variants | Notes |
|---|---|---|
| Button, IconButton | default, hover, focus-visible, active, loading, **disabled-with-reason** (reason text or `aria-describedby`), danger (outlined, never filled red), primary (`ink-1` fill) | the label states the consequence when destructive |
| TextField, NumberField | default, focus, invalid (message + icon), read-only, **unit adornment**, steppers, drag-scrub, locked-by-system ("Managed") | NumberField formats with `Intl`, never `parseFloat` on text; hard limit and recommended band props |
| Slider | with **recommended band** and **hard-limit** markers, tick labels, keyboard steps, value in text | |
| Select, Combobox, SegmentedControl, RadioCards, Switch, Checkbox, Tabs | default, focus, disabled-with-reason, error, indeterminate (checkbox) | RadioCards for modes (Flexible / Rigid) |
| Tooltip, Popover, HoverCard, Menu, ContextMenu | closed, open, focus-trapped (popover), delay rules (tooltip 400 ms, instant on focus) | tooltips never hold the only copy of important information |
| Dialog (receipt), Drawer, Toast | enter, exit, stacked, focus return | toasts also land in the notification centre |
| Banner | info, notice, warning, decision, error; dismissible only when not a flag | |
| CommandPalette | empty, results, loading, no results, prefix modes | |
| Skeleton, EmptyState | loading, empty (with primary action) | |
| Kbd | shortcut keys per platform (Ctrl or Cmd) | |

**Instrument**

| Component | States and variants | Notes |
|---|---|---|
| StatusLight | ok, info, warning, decision, block, failed, running, queued, paused, skipped, n/a; sizes 12/16/20 | shape + colour + optional word |
| StateLine | light + sentence + action | the unit used for every check and flag row |
| Readout | value, unit, direction, evidence, **null with reason**, stale | the only way to show a measured value; null never renders as 0 |
| EvidenceChip | MEASURED, ENGINE, COMPUTED, ESTIMATE, UNVERIFIED | the last two always visible |
| Gauge | LED-bar, bar, sparkline, ring; live, stale, n/a, error, over-threshold | text-first, `role="meter"` where it is a meter |
| ProgressMeter | determinate, indeterminate (heartbeat), stalled, retrying, done, failed; bytes, rate, ETA with range | install and run use the same |
| SentenceOfRecord | static, editing (diff chips), frozen (run) | segments typed and linked |
| StationRail | empty, ok, decision, warning, blocked, current | |
| DecisionQueue, DecisionCard | pending, resolved (recorded, with time), conflicting | |
| ConsequenceReceipt | the dialog pattern with change, keep, irreversible lists | |
| CopyCommand | default, copied, needs-root badge, check-again | |
| PreflightRow, InstallStepList | pending, running, ok, warn, needs-you, blocked, skipped | |
| PipelineGraph | idle, active node, done, failed node, filtered | |
| FunnelBar | segments with textures and labels | |
| LogTerminal | follow, paused, filtered, history paging, selection | virtualised |
| DiffView | key-value diff (settings), text diff (sentence) | |

**Data**

| Component | States and variants | Notes |
|---|---|---|
| DataGrid | loading windows (skeleton rows), empty, error, partial, stale snapshot ("12 new results"), selecting, bulk-selected (N matching), row focus, column resize/reorder, sort indicators | `role="grid"`, `aria-rowcount`, roving tabindex |
| FilterBar | empty, typing (autocomplete), chips, invalid query (inline), saved view | |
| FacetPanel | checkbox/range facets with counts | |
| ChartFrame | chart, table view, empty, loading, error | every chart sits in it |
| ScoreCell | value, failed (reason), null, direction, best-in-column marker, control reference | |
| FlexCell, FlagChip, EngineChip, TagChip | all flags; RIGID and SUPPLIED stamps | |
| UpSet, CorrelationHeatmap, ProfileStrip, SeedDumbbell | custom ECharts or SVG | |

**Chemistry**

| Component | States and variants | Notes |
|---|---|---|
| MoleculeDepiction | thumbnail, audit, static; bond hover, selected, frozen-by-you preview | 8.6 |
| BondLedger | sorted, filtered, trivial collapsed, selection sync with depiction | the accessible twin of the depiction |
| TorsionCounter | count with limit marker, quality zones, live preview delta | |
| LigandDrawer | tabs: ledger, why-this-count, engines, provenance | |
| BoxEditor | numeric, keyboard-nudge, handle-drag, invalid per engine, derived readouts | |
| Viewport3D (Mol*) | loading, ready, no-WebGL2 fallback, context lost | lazy chunk |
| PoseList, ContactsTable, SequenceStrip | | |

---

## 9. Accessibility, performance, offline operation, error philosophy

### 9.1 Accessibility (WCAG 2.2 AA, by construction)

| Area | Measure |
|---|---|
| Structure | landmarks: banner, navigation (rail), main, complementary (Inspector), region "System status" (Status Strip); one `h1` per page; heading levels follow panel nesting; skip links ("Skip to table", "Skip to system status"); `F6` cycles landmarks |
| Contrast (1.4.3, 1.4.11) | tokens verified in section 8.1; **a unit test recomputes every token pair from `tokens.css`** and fails on regression; axe in Playwright on every route and state, in both themes and all densities |
| Not colour alone (1.4.1) | every state is shape + word; engines are monogram chips; charts have legends, direct labels, a table view and a "patterns as well as colours" setting; the bond depiction uses stroke weight, glyphs and the ledger |
| Keyboard (2.1.1, 2.1.2, 2.1.4) | every function reachable; no traps; the Viewport has keyboard camera and pose controls, the box has numeric fields and nudging, the depiction has the ledger; single-key shortcuts can be turned off or remapped; destructive actions have no single-key shortcut |
| Focus (2.4.7, 2.4.11) | a 2 px ring with a 2 px gap, at least 12.8:1; `scroll-padding` equal to the sticky header and Status Strip heights so focus is never hidden behind them; focus returns to the trigger when overlays close |
| Target size (2.5.8) | at least 24 by 24 CSS px everywhere, 32 for primary actions; the depiction's bond hit area is at least 14 px *and* the ledger offers the same action |
| Reflow and zoom (1.4.4, 1.4.10, 1.4.12) | usable at 200 percent zoom and 320 CSS px for non-data content; data tables may scroll in two dimensions inside their panel; text-spacing overrides do not clip |
| Hover and focus content (1.4.13) | popovers and tooltips are dismissible (Esc), hoverable and persistent until dismissed |
| Errors (3.3.1 to 3.3.4, 3.3.7) | four-part errors; `aria-invalid` and `aria-describedby` on fields; an error summary at the top of a form; consequence receipts as prevention; drafts mean nothing is retyped |
| Status messages (4.1.3) | run and install state changes use a polite `role="status"` region (rate-limited: at most one announcement per 5 s, coalesced); errors use `role="alert"`; **gauges and telemetry are not announced continuously** (`role="meter"` with an accessible value, no live region) |
| Names (4.1.2) | the `Readout` component builds the accessible name with units spelled out ("minus 7.40 kilocalories per mole, lower is better"); icons are decorative or labelled |
| Data grid | ARIA grid pattern with `aria-rowcount`, `aria-rowindex`, `aria-colindex`, roving tabindex, "rows loaded N of M"; virtualised rows keep the focused row mounted |
| Charts | every chart has a `View as table` toggle reading the same aggregate, a summary label ("Histogram of AutoDock-GPU scores, 240 ligands, median −6.4"), ECharts `aria` enabled; keyboard access to data points is not promised, the table is the accessible path |
| 3D | WebGL cannot be a screen-reader surface; the equivalents are the pose list, contacts table, numeric readouts, and keyboard camera nudging |
| Motion | `prefers-reduced-motion` and the setting (8.5); no flashing: gauge updates are not luminance flashes and the Sentence flash happens once per change |
| Forced colours | `forced-colors: active` mapping (8.1); shapes and text already carry state |
| Language | `lang="en"`; units use `<abbr>` with expansions |

**Not done here**: no screen reader was run against anything (no UI exists). The plan is a manual pass with Orca on Ubuntu and NVDA on
Windows (WSL users open the Console in a Windows browser) on six flows (install, new screen to Start, Live, Results table,
ligand drawer, pose), recorded as part of acceptance. Lighthouse (performance, accessibility, best practices) targets at least 95
on the Bridge and Results with a fixture, as in `PLAN.md`; its SEO and PWA categories do not apply.

### 9.2 Performance

| Budget | Target | Notes |
|---|---|---|
| Shell JS (first load, gzip) | at most 220 KB | React 18, router, Query, design system, fonts excluded |
| Route chunks | at most 120 KB gzip each | stations, Results, Compare, Components, Settings |
| Lazy heavy chunks | Mol* about 1.5 MB gzip [ran: 5.27 MB raw, 1.50 MB gz]; ECharts tree-shaken via `echarts/core` with only the used charts (the full `echarts.min.js` is 368 KB gzip [ran]; the tree-shaken size is an estimate of 150 to 200 KB [infer]) | loaded on first use, preloaded on hover or when idle |
| Fonts | about 117 KB for Inter and JetBrains Mono latin and greek [ran] plus the symbols subset | two files preloaded, `font-display: swap`, no FOIT |
| Time to interactive on localhost | under 1 s to a usable shell | no SSR; skeletons name what is loading |
| Table scroll | 60 fps at 100,000 rows | server windowing + virtual rows (below) |
| Page fetch | p95 under 100 ms for 200 sorted rows of a 100,000-row screen | **target for the backend**, to be validated; today results are unpaged and committed row by row (`api-map.md` 5.2) |
| Telemetry overhead | under 2 percent of one core | one shared stream, one external store, selector subscriptions |

**100,000-row tables.** The browser never holds the dataset. TanStack Table runs in manual mode (server sort, filter, paging); TanStack
Virtual renders only visible rows at a fixed height; the scrollbar maps to the server's `total`; jumping uses offset with a limit of
at most 500 and sequential scrolling uses a prefetched next window; the cache keeps at most 20 windows (4,000 rows). Sort and filter
need server indexes on `(run, engine, score)` and the flag and torsion columns [new]. Results are served as compact column-major
JSON (a column list and arrays of arrays), gzip, with an `ETag` keyed to `as_of`. Aggregates (histograms, density bins, correlation
matrices, set sizes) are computed on the server. Cell renderers are pure and memoised, thumbnails load lazily through an
`IntersectionObserver` with an LRU cache of 2,000 drawn paths, nothing inside a row animates, and filter text uses
`useDeferredValue`.

**Large libraries.** Ingest is already fast (100,000 SMILES in 0.96 s: `api-map.md` section 3.3), but a library is one JSON file
re-read per request (0.16 s per page at 100,000, an estimated second per page at a million). The library moves to SQLite [new] so
paging, filtering and descriptors are indexed. The UI shows the funnel and a virtualised table the moment ingest returns; descriptors
and depictions stream in. Preparation time is shown before the user commits (4.3).

**Live streams.** One `EventSource` for telemetry shared by the shell (reference-counted; closed when the tab is hidden, reopened with
a snapshot refetch when visible); one per active screen page. Events are queued and applied once per animation frame; logs go to a
ring buffer; results update counters and the top-10 only. Per-result events are never turned into per-result renders.

### 9.3 Offline operation

The Console works with no internet after install. No CDN, no web fonts, no analytics, no telemetry to anyone; the Content-Security-Policy is
`default-src 'self'` with `worker-src 'self' blob:` for Mol* and `img-src 'self' data: blob:`. Mol* and ECharts ship in the bundle.
Network-dependent features are labelled and degrade:

| Feature | Offline behaviour |
|---|---|
| Fetch a structure by PDB code | field disabled: "Fetching from the PDB needs internet; you are offline." |
| Boltz-2 alignment server | option disabled with the reason; "your own alignment file" and "no alignment" remain |
| Boltz-2 weights, DynamicBind weights, any component download | held with the host table; installable from an offline bundle |
| Update check | disabled with the reason |
| Everything else (prep, grids, docking, results, poses, exports, reports) | unaffected |

The Status Strip's network chip reads the **server's** reachability probe (`GET /api/network`), not `navigator.onLine`, because the
browser can be online while the machine running Ligandry is not. Settings > Network has an explicit "I am offline" switch that stops
the probes and silences retries.

### 9.4 Error philosophy

1. **Four parts, always**: *what happened*, *why*, *what it affects*, *what to do*, plus a button that does it when it can be done. "Cannot reach github.com" is a fact; "GNINA, AutoDock-GPU and uv come from GitHub, so nothing can be installed yet" is the meaning.
2. **Attach errors to the object they concern**: the ligand row, the engine card, the field, the install step. Global toasts only for system-level facts (connection lost, install finished). No `alert()`; no modal for an error that can be shown in place.
3. **Codes, not strings**: the backend returns `{code, params, message, hint, fix_actions[], field?}`; the frontend renders from a **microcopy catalog keyed by code** (it can improve wording without a backend change and falls back to the server `message`). Python class names and stack traces never reach the user (today `ValueError: invalid SMILES` leaks: `api-map.md` G16); "Show technical details" reveals the raw tail and is copyable.
4. **Failures are data**: failed and skipped ligands are rows with reasons, grouped by code, filterable, retryable, exported. A screen that lost ligands says so in its summary (`vsui-audit.md` R-7).
5. **No silent fallback, ever**: any substitution the system makes appears in the Plan under **Substitutions** ("GNINA receives the SDF because no setting differs from the defaults") and is recorded in provenance. A substitution that changes scientific meaning is a Decision, not a notice (`vsui-audit.md` R-4).
6. **Never lose input**: drafts autosave on the server, forms keep invalid values with the error beside them, a reconnect restores the page.
7. **Severity ladder**, used by every component: `info` (FYI), `notice` (worth knowing, costs nothing), `warning` (costs something: time, accuracy, comparability), `decision` (needs your choice; blocks Start), `block` (cannot proceed; says what unblocks it), `failed` (it happened).
8. **Undo where cheap**: tag, hide, rename, freeze preview, settings. Where not cheap, a receipt first.

Example catalog entry:

```json
"E_NO_FETCHER": {
  "title": "Ligandry cannot download anything yet",
  "what": "Neither curl nor wget was found on this computer.",
  "why": "The installer needs one of them (or Python) to fetch its first file.",
  "affects": "Everything: no component can be installed.",
  "fix": [
    {"kind": "command", "needs_root": true, "command": "sudo apt-get update && sudo apt-get install -y ca-certificates curl",
     "why": "Installs curl and the list of trusted certificates."},
    {"kind": "recheck", "checks": ["P07"]}
  ]
}
```

Codes the notes already name: `E_NO_FETCHER`, `E_NET_UNREACHABLE`, `E_OFFLINE_CACHE_MISS`, `E_RESOLVE_FAILED`, `E_CHECKSUM_MISMATCH`, `E_DISK_FULL`,
`E_ARCH_UNSUPPORTED`, `E_GLIBC_TOO_OLD`, `E_DRIVER_TOO_OLD`, `E_LIB_MISSING`, `E_BUILD_FAILED`, `E_CONDA_SOLVE_FAILED`, `E_CONDA_TOS`, `E_CANCELLED`,
`E_STATE_CORRUPT`, `E_PREFIX_UNUSABLE`, `E_PACKAGING`; the Console adds run-time ones: `E_PREP_INVALID_SMILES`, `E_PREP_EMBED_TIMEOUT`, `E_OVER_LIMIT`,
`E_NO_BOX`, `E_ENGINE_UNHEALTHY`, `E_RECEPTOR_NO_PROTEIN`, `E_RUN_INTERRUPTED`, `E_SSE_RESET`.

---

## 10. Frontend technical architecture

### 10.1 Stack

| Layer | Choice | Version note (npm, 2026-10-13 [ran]) and decision |
|---|---|---|
| UI | React 18, TypeScript (strict, `noUncheckedIndexedAccess`) | npm's latest React is 19.3.0; the owner specified 18, so **pin 18.3.x**. Re-evaluate 19 after M4 [owner] |
| Build | Vite | 8.3.4 |
| Styling | Tailwind CSS with a token layer (`@theme` over the CSS variables of section 8.1) | latest is 4.3.3 (CSS-first config; needs modern evergreen browsers). If an older browser matters, stay on 3.x [owner] |
| Primitives | Radix UI (Dialog, Popover, HoverCard, Tooltip, Tabs, ToggleGroup, Slider, Switch, Select, DropdownMenu, ContextMenu, ScrollArea) | 1.x per package |
| Palette | `cmdk` (4 KB, Radix-based) | the one dependency beyond the PLAN's list; accepted |
| Motion | Framer Motion (`motion`), `LazyMotion` | 14.2.0 |
| Server state | TanStack Query | 5.104 |
| Tables | TanStack Table + TanStack Virtual | Table is at **9.3.1** today; I know the v8 API, so the first task is a one-day spike on v9 against the 100,000-row fixture, with v8 as the fallback [infer] |
| Routing | TanStack Router (typed routes and typed search params) | 1.170; React Router is the fallback. Typed search params are what makes shareable filtered views cheap |
| Charts | Apache ECharts (`echarts/core`, tree-shaken) | 6.1.0, Apache-2.0 |
| 3D | Mol* | 5.13.1, MIT |
| API types | `openapi-typescript` + `openapi-fetch` (types and a tiny fetch wrapper) | 7.13 and 0.17; hand-written query hooks with a key factory |
| UI-only state | Zustand | 5.0 |
| Validation | `ajv` for JSON Schema (draft forms), `zod` only for local settings | |
| Icons | `lucide-react` (ISC) tree-shaken into a sprite | |
| Fonts | `@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono` as *sources*, subset by our build (8.3) | OFL |
| Tests | Vitest 5 + Testing Library; MSW 3; Playwright 1.64 + `@axe-core/playwright` (MPL-2.0 test-only) | |

Versions are exact-pinned in the lockfile at project start; a CI job reports outdated majors weekly.

### 10.2 Folder layout

The source lives in `web/` at the repo root; `npm run build` writes to `ligandry/web/` (package data), so the wheel carries the
prebuilt UI and **a target machine never needs Node**. (`PLAN.md` section 4 sketches `apps/web` and `packages/`; the repo as it exists is a
single Python package, so this keeps one `web/` directory and a generated client folder rather than a monorepo.)

```
web/
  package.json   vite.config.ts   tsconfig.json   index.html   eslint.config.js
  src/
    app/                 providers (Query, Router, MotionConfig, Theme), shell (TopBar, Rail, Inspector, StatusStrip), error boundaries
    routes/              one file per route, lazy; typed search-param schemas
    features/
      setup/             Setup Console: self-test, choose, review, install, verify
      bridge/            gauges, running, engines, queue
      screens/           list, bulk actions
      draft/             station pages, launch bar, plan hook, decision queue
        target/ pocket/ library/ engines/ flexibility/ review/
      live/              pipeline graph, funnel, warnings, log
      results/           grid, filter bar, facets, charts, ligand drawer
      consensus/  compare/  exports/  components/  doctor/  settings/
      palette/           command palette, actions registry
      glossary/          terms, hovercards
    entities/            ligand, screen, engine, target, plan, flag, evidence: types, selectors, small views
    shared/
      ui/                the design system (section 8.7)
      chem/              MoleculeDepiction, BondLedger, TorsionCounter
      viewer/            Mol* adapter (lazy), box overlay, pose loader
      charts/            ChartFrame, ECharts theme from tokens, custom UpSet and heatmap
      lib/               format (units, numbers), provenance, keyboard, a11y helpers, perf
    api/
      generated/         openapi.d.ts (generated), events.d.ts (generated)
      client.ts          openapi-fetch instance, error envelope normaliser
      keys.ts            query key factory
      queries/           hooks per resource
      sse/               EventSource wrapper, snapshot+tail, coalescer, ring buffers
    microcopy/           error catalog, flag copy, glossary, reason codes (JSON, typed keys)
    styles/              tokens.css, tailwind.css, fonts/ (subset woff2), forced-colors.css
    test/                MSW handlers from OpenAPI examples, fixtures (Table A audits), factories
  e2e/                   Playwright specs, host fixtures, helpers
  scripts/               gen-api, subset-fonts, check-contrast, check-glyphs, licenses
  kit/                   /__kit gallery entries (excluded from production)
```

### 10.3 State and data flow

| Kind | Where | Examples |
|---|---|---|
| Server state | TanStack Query, keyed by a factory (`['screens', id, 'results', {q, sort, window}]`) | runs, results windows, plan, engines, components |
| Shareable view state | **URL search params** (typed, validated) | filter, sort, columns preset, selected ligand, pose, open panel |
| Ephemeral UI state | Zustand slices, selector subscriptions | selection set, panel sizes (persisted), compare pins, palette open |
| Live telemetry | an external store (`useSyncExternalStore`) fed by the shared stream | GPU gauges, queue |
| Drafts, decisions, acknowledgements, preferences | **the server** | nothing scientific lives only in the browser |
| Per-viewer convenience | `localStorage` in try/catch | last tab, collapsed panels; UI renders without it |

**The plan loop.** `usePlan(draft)` debounces edits (300 ms), aborts the stale request, posts the draft, and exposes
`{plan, isStale}`. Responses carry `draft_hash`; a response whose hash does not match the latest draft is dropped. The Sentence of record,
station lights, launch bar, decision queue, estimates and warnings are pure renderings of `plan`. Field-level issues arrive as
`{path, code, severity, params}` and are attached to the control whose path matches.

**Schema-driven engine forms.** `GET /api/engines/{id}/schema` returns JSON Schema with `x-ligandry` annotations (section 11.4);
`<SchemaForm>` renders each property by type and annotation: `label`, `help`, `unit`, `level` (basic, advanced, managed), `group`,
`recommended {min,max}`, `presets`, `requires`, `visible_if`, `engine_default`, `evidence`. It evaluates only `visible_if` and
`requires` locally with a tiny expression evaluator; **semantic validation is the server's** (the Plan), so the form cannot drift from
the engines. The generated form is the only place engine parameters are rendered (no per-engine forms), which is what keeps adding
an engine cheap.

### 10.4 Server-sent events

```ts
// api/sse/runStream.ts (shape, not final code)
export function openRunStream(runId: string, afterSeq: number, sink: RunSink) {
  const es = new EventSource(`/api/runs/${runId}/events?after=${afterSeq}`); // Last-Event-ID is added by the browser on reconnect
  const queue: RunEvent[] = []
  const flush = () => { sink.apply(queue.splice(0)); }                          // once per animation frame
  es.onmessage = m => { queue.push(JSON.parse(m.data)); schedule(flush) }
  es.addEventListener('reset', () => sink.resnapshot())                        // server evicted our position
  es.addEventListener('end',   () => es.close())                               // server has nothing to replay
  es.onerror = () => sink.setConnection('reconnecting')                        // EventSource retries; cap and surface it
  sink.onRunFinished(() => es.close())                                         // never reconnect after run_finished (see below)
  return () => es.close()
}
```

Protocol points, each from a verified defect in `api-map.md` section 4.2:

1. **Snapshot plus tail.** The page never rebuilds state from events (a few hundred ligands evict early events from the 20,000-event buffer). On entry: fetch `GET /api/runs/{id}?include=snapshot` (counts, per-engine state, expected totals, paused flag, `last_event_seq`, top 10), then open the stream with `?after=<last_event_seq>`. Applying events is an optimisation; the snapshot is the truth.
2. **Close on `run_finished`.** A client that reconnects with the last id after `run_finished` hangs forever against today's server. The client closes on `run_finished`, and the server must also end the stream when asked for an id at or past the last event (P0 backend fix).
3. **`reset` and `end` events.** The server sends a named `reset` when the requested position was evicted (client refetches the snapshot) and `end` when nothing is left to replay.
4. **Heartbeat**: a `: keepalive` comment every 15 s so proxies and the browser's stall detection stay honest.
5. **Coalescing and ring buffers**: events queue and apply once per animation frame; log lines go to a 5,000-line ring; `result` events update counters and the top 10 and never trigger a per-row render; `batch_finished` and `engine_finished` invalidate the result queries.
6. **Visibility**: hidden tabs close the stream after 30 s and reopen with a snapshot when visible.
7. **Install streams** (`/api/install/{id}/events`) and **telemetry** (`/api/telemetry/stream`) use the same envelope and client.

### 10.5 Types and API contract

`app.openapi()` is dumped by a script (no server needed [ran]) into `web/src/api/generated/openapi.json`; `openapi-typescript` produces
`openapi.d.ts`. Server-sent event payloads are **declared in OpenAPI as component schemas with a `type` discriminator**
(`RunEvent`, `InstallEvent`, `TelemetryEvent`) so codegen yields discriminated unions; a Python test asserts every emitted event
validates against its schema. A CI job regenerates the types and **fails on diff** (drift between backend and frontend is a build error),
and a backend test fails if a new endpoint lacks a response model. Error bodies share one envelope (11.2). Query hooks wrap
`openapi-fetch` and normalise the two error shapes the API has today.

### 10.6 Build, packaging, serving

- `npm run build` outputs hashed assets to `ligandry/web/`; `pyproject.toml` `package-data` gains `web/**` (today it lists only `components/*.toml`, so the wheel has no UI: `api-map.md` 9.26). A packaging test builds the wheel and asserts `ligandry/web/index.html` is inside, and that `uvicorn` is importable from the launcher env (9.27).
- The server keeps its `index.html` fallback (a test already asserts it for `/screens/new/target`). Add `Cache-Control: immutable` for hashed assets, `no-cache` for `index.html`, and the CSP of 9.3.
- Dev: Vite dev server proxies `/api` to a local `ligandry serve` (there is no CORS today: `api-map.md` section 2).

### 10.7 Performance and quality gates in CI

Bundle-size budgets (section 9.2) fail the build; contrast and glyph-coverage tests (8.1, 8.3) fail the build; `eslint` rules ban raw
numbers for domain values in JSX (domain values render through `Readout` only) and ban `alert()`, `confirm()` and `innerHTML`.

### 10.8 Testing

| Layer | Tooling | What it asserts |
|---|---|---|
| Unit | Vitest | unit/number formatting (`Intl`), the reason-code and microcopy catalogs, the filter-query parser, contrast math from tokens, SSE coalescer and ring buffer, ETA estimator |
| Component | Vitest + Testing Library + MSW | every component in `/__kit` states; `Readout` renders `null` as "not available: reason", `0` as `0`; `SentenceOfRecord` diffs; `DecisionQueue` blocks Start |
| Contract | MSW handlers generated from the OpenAPI examples; backend event-schema validation | the frontend works against the schema, the backend emits the schema |
| E2E (real API, stub engines) | Playwright against `ligandry serve` with a temporary `LIGANDRY_HOME` and stand-in executables (the pattern the Python tests already use) | install wizard, new screen to Start, Live, Results, exports |
| E2E (real engines) | Playwright, skipped when engines are absent (the `test_e2e_real.py` pattern) | the example project end to end on this host |
| **Host simulator** | `ligandry serve --simulate-host fixtures/hosts/H06.json` | the **install compatibility matrix**: the resolver and `rate()` already accept synthetic hosts (`install-map.md` appendix B), so `GET /api/system`, `/api/preflight` and the install plan and event stream follow a host fixture; Playwright runs every case of section 3.4 (fixtures H01 to H13) on this one machine, including old driver, no GPU, no conda, low disk, offline and mid-install failures by fault injection |
| Visual regression | Playwright screenshots of `/__kit` (light and dark, three densities) and key pages | catches token and layout drift |
| Accessibility | axe on every route and state; manual screen-reader pass (9.1) | no serious or critical violations |
| Performance | Playwright trace on the 100,000-row fixture (server-generated, deterministic) | scroll frame times, time to interactive, bundle sizes |
| Flexibility invariants | fixtures from `flexibility.md` Table A, the VS_UI `-xr` scenario, the over-limit probes | section 5.14 |

Browser and environment: Playwright's cached Chromium (`chromium-1234`, plus headless shells 1223, 1228 and 1234, in `~/.cache/ms-playwright`) needs
`LD_LIBRARY_PATH=/home/aleff/.tools/browser-libs/lib/usr/lib/x86_64-linux-gnu` on this host, and gives WebGL2 through SwiftShader
[ran: Chromium 151, Playwright 1.64], so Mol* is testable (slowly, in software). Viewer tests assert state and DOM, not pixels.

### 10.9 Build order (so the UI can start before the backend finishes)

| Milestone | UI deliverable | Needs from the backend |
|---|---|---|
| **M0** | Design system, tokens, fonts, `/__kit`, shell, Status Strip (static), palette, host simulator wiring, packaging fix (UI inside the wheel, `uvicorn` in the launcher) | packaging fixes only |
| **M1** | **Setup Console and Components** | install/preflight/plan endpoints and the install event stream (P0) |
| **M2** | Bridge, Screens, Live and Results on **today's API** (libraries, runs, SSE, results, CSV): table in client-paged mode, SSE with the snapshot protocol | event-hang fix, run snapshot, persisted logs (P0) |
| **M3** | New-screen stations 1 to 4 and 6 | receptors upload and analysis, plan endpoint, library validation (P0) |
| **M4** | **Station 5 (flexibility)** and result tagging | preparation audit, probed limits, supplied-PDBQT audit, flexibility object in runs (P0 for the owner's directive 2) |
| **M5** | Pose viewer, consensus, compare, exports, reports | poses endpoint, aggregates, export jobs (P1) |
| **M6** | Polish: performance on 100,000 rows, accessibility pass, usability acceptance test (1.4) | server windowing, indexes |

Because directive 2 is the owner's non-negotiable, the **flexibility audit backend (prep worker emitting the audit, probed limits,
the flexibility object in the run config) is scheduled first among the backend items**, even though its station ships in M4. Until
then the UI must not offer a rigid path at all and must show the written torsion count it already gets from `extras.rotatable_bonds`.

---

## 11. Backend endpoints and event types the Console needs

Priorities: **P0** blocks the journey or an owner directive; **P1** needed for a credible product; **P2** later. Status: *exists*,
*changed* (exists, behaviour or shape must change), *new*. The five stub routers (`install`, `plan`, `poses`, `receptors`, `samples`) exist and
are empty in this snapshot (`api-map.md` 3.6). Re-read `GET /openapi.json` before building against this section.

### 11.1 Conventions

- JSON in and out; IDs lowercase hex; times are ISO-8601 UTC strings in new endpoints (today epoch floats; keep both for one release).
- **One error envelope** for every non-2xx (11.2). **Paging**: `offset` and `limit` (at most 500) plus `total`, with `as_of` (an event sequence) for stable windows. **Selection by query**: bulk endpoints accept `{"ids": [...]}` or `{"query": {...}}` so 100,000 rows never travel.
- **Long operations are jobs**: `POST` returns `{id}` at once; progress comes from `GET /…/{id}` and an SSE stream with the common envelope (11.6). Jobs survive a server restart or are reported `interrupted`, never stuck `running`.
- Mutating endpoints require the session cookie (section 3.2); `Host` and `Origin` are validated.
- Every response that carries a computed number carries its **evidence** (`measured | engine | computed | estimate | unverified`) and, for estimates, a `basis` and `low`/`high`.

### 11.2 Error envelope

```json
{"error": {"code": "E_OVER_LIMIT", "message": "62 torsions; AutoDock-GPU v1.6 as built here accepts 57.",
           "hint": "Freeze bonds to fit, skip the ligand for this engine, or run it on another engine.",
           "params": {"ligand": "pep_15", "engine": "autodock-gpu", "torsions": 62, "limit": 57, "limit_source": "probe"},
           "field": null,
           "fix_actions": [{"id": "freeze_assist", "label": "Freeze bonds to fit", "kind": "ui", "target": "flexibility?ligand=pep_15"}],
           "request_id": "r-91f2"}}
```

HTTP statuses: 400 bad input, 401/403 session, 404 unknown id, 409 conflict (run active, install lock held, stale `draft_hash`), 422 validation (the `params` carry the
field paths; many issues are returned as `error.issues[]`), 5xx never carries a Python class name. The old `{"detail": ...}` shapes are emitted too for one release.

### 11.3 The Plan document

`POST /api/plan` takes a **draft** and returns the Plan (abridged; every key shown is consumed by a screen in sections 3 to 6):

```jsonc
// request
{"draft": {
   "receptor_id": "r-3f9a1c",
   "receptor_choices": {"chains": ["A","B"], "hetero": {"FAD": "keep", "NDP": "keep"}, "waters": "remove", "ph": 7.4, "altloc": "auto"},
   "pocket": {"name": "Thesis box", "center": [58.99,58.47,49.19], "size": [30,26.25,26.25], "spacing": 0.375, "reference_ligand_id": null},
   "library_id": "80e922a4c92f", "selection": {"mode": "all"},
   "controls": [{"ligand": "ts2", "role": "reference_active"}],
   "engines": [{"engine_id": "autodock-gpu", "preset": "balanced", "params": {}, "devices": ["GPU-4c1e"]},
               {"engine_id": "gnina", "preset": "balanced", "params": {}}],
   "flexibility": {"mode": "flexible", "amides": "frozen", "macrocycles": "open", "freeze_rules": [], "over_limit": null, "overrides": {}},
   "seeds": {"mode": "random"},
   "consensus": {"preset": "vina-cnn"},
   "decisions": [{"id": "d1", "choice": "reprepare"}]},
 "prep_id": "p-1c0d"}

// response
{"plan_id": "pl-77a2", "draft_hash": "sha256:9c1e...", "computed_at": "2026-10-13T14:02:11Z", "can_start": false,
 "sentence": [{"t": "Dock "}, {"t": "240 ligands", "kind": "count", "link": "library"},
              {"t": " (median 6 torsions, max 41) into the "}, {"t": "30.0 × 26.25 × 26.25 Å", "kind": "box", "link": "pocket"},
              {"t": " box on "}, {"t": "trypanothione reductase, chains A and B", "kind": "target", "link": "target"}, {"t": ". The protein is held "},
              {"t": "rigid", "kind": "protein", "link": "flexibility"}, {"t": ". Engines: "}, "..."],
 "stations": {"target": {"state": "ok"}, "pocket": {"state": "ok"}, "library": {"state": "ok"}, "engines": {"state": "ok"},
              "flexibility": {"state": "decision", "count": 2}, "review": {"state": "empty"}},
 "decisions": [{"id": "d1", "kind": "RIGID_BODY", "ligand": "pep_07", "engine": null, "options": ["reprepare","dock_rigid","leave_out"],
                "evidence": {"torsions": 0, "candidate_bonds": 6, "source": "supplied_pdbqt"}}],
 "blocks": [], "warnings": [{"code": "HIGH_TORSIONS", "ligand": "pep_30", "params": {"torsions": 41}}],
 "substitutions": [{"engine": "gnina", "what": "receives the SDF", "why": "no setting differs from the defaults", "scientific": false}],
 "target": {"hash": "sha256:3f9a...", "atoms": 14938, "chains": ["A","B"], "hydrogens": "kept", "removed": ["HOH x312"]},
 "box": {"intervals": [80,70,70], "points": [81,71,71], "adjusted_from": [30.0,26.3,26.3], "volume_a3": 20672, "protein_overlap": 0.62,
         "grid_mb": {"value": 36, "evidence": "estimate"}, "per_engine": {"autodock-gpu": {"ok": true}, "vina-gpu": {"ok": false, "code": "E_BOX_TOO_LARGE"}}},
 "library": {"total": 240, "ready": 232, "duplicates": 5, "rejected": 3, "left_out": 8, "sources": {"given_3d": 18, "built": 214}},
 "flexibility": {"headline": "240 ligands: 238 flexible (median 6 torsions, max 41), 2 need your decision. ...", "fingerprint": "a41c",
                 "audit": {"audited": 240, "of": 240, "sampled": false}, "limits": {"autodock-gpu": {"torsions": 57, "atoms": 256, "atom_types": 32, "source": "probe", "checked_at": "2026-10-13"}},
                 "protein": {"autodock-gpu": "rigid", "gnina": "rigid"}, "not_sampled": true, "acks": []},
 "engines": {"autodock-gpu": {"ready": true, "version": "1.6", "preset_values": {"nrun": 50}, "managed": {"devnum": "1 (1-based)", "gbest": true},
                              "buckets": [{"torsions": "0-8", "nrun": 20, "ligands": 180}, "..."],
                              "command_preview": ["autodock_gpu","--filelist","..."],
                              "estimate": {"seconds": {"low": 280, "mid": 331, "high": 420}, "evidence": "estimate", "basis": "calibration: this machine, 31 ligands"}}},
 "totals": {"seconds": {"low": 2400, "mid": 2700, "high": 3600}, "prep_seconds": {"mid": 240, "evidence": "estimate"}, "disk_mb": 3100, "gpu_mem_mb": 1200},
 "seeds": {"autodock-gpu": {"value": 8132441, "source": "random-recorded"}},
 "network": [{"host": "api.colabfold.com", "reason": "Boltz-2 alignment server", "decision": "required"}]}
```

Server rules: the Plan validates every parameter against the engine schema (today `exhaustiveness: "banana"` and a box of `[-5, 0, 1e6]`
are accepted with 201: `api-map.md` 3.4), checks engine health, builds `command_preview` through `Engine.build_command`, and **never
silently substitutes**. `POST /api/runs` accepts `plan_id`, **re-validates**, rejects with 409 if the draft changed, and stores the Plan
verbatim with the run.

### 11.4 Engine metadata (`x-ligandry` annotations and description)

`GET /api/engines/{id}/schema` stays JSON Schema; each property gains annotations (the checklist of `engine-params.md` Appendix B):

```json
"nrun": {"type": "integer", "default": 20, "minimum": 1, "maximum": 8192,
         "x-ligandry": {"label": "Search repetitions", "help": "How many independent searches are run per ligand; each ends in one pose.",
                        "unit": "runs", "level": "basic", "group": "Search effort", "recommended": {"min": 20, "max": 100},
                        "engine_default": 20, "evidence": "measured",
                        "scales_with": "torsions", "visible_if": null, "requires": null}}
```

`GET /api/engines` and `/api/engines/{id}` gain: `version`, `describe` (what it does, needs, flexibility sentences, `ScoreDef` with unit, direction and scale
note, typical time with evidence), `presets` (name, values, per-ligand time, evidence), `limits` (`max_torsions`, `max_atoms`, `max_atom_types`,
`source: probe | header | table`, `engine_version`, `checked_at`), `devices` and their index base, `ligand_formats`, `receptor_format`, and `selftest` metadata.
The schema fixes from `api-map.md` 6.1 apply: `maps_fld` is not required, Vina-GPU `variant` is honoured, devices are listed by name with a stated base.

### 11.5 Endpoints

**Session, host, telemetry, settings**

| Method and path | Purpose | Status |
|---|---|---|
| `POST /api/session` | exchange the one-time token for a cookie | new, P0 |
| `GET /api/system` | add Ubuntu `VERSION_ID`, glibc, WSL kind, RAM, free disk and filesystem per location, writable prefix, per-GPU index and free VRAM and driver CUDA version, OpenCL platforms, fetchers, proxies, root/sudo, affinity and cgroup limits (`install-map.md` 2.6); cache and make non-blocking (today 0.56 s) | changed, P0 |
| `GET /api/devices` | GPUs: stable id, name, per-engine index base, memory, compute capability, telemetry capability | new, P0 |
| `GET /api/telemetry`, `GET /api/telemetry/stream` (SSE) | gauges, queue, disk, engine health, network, `components.changed`, `decisions.changed` | new, P1 |
| `GET /api/network`, `POST /api/network/test` | server-side reachability with timings per host, proxy and CA in effect | new, P1 |
| `GET /api/queue`, `POST /api/queue/reorder` | real queue with per-device locks (two runs on one GPU today) | new, P1 |
| `GET /api/decisions` | all pending decisions across drafts and screens | new, P1 |
| `GET /api/settings`, `PUT /api/settings` | preferences (8.7); server bind and token | new, P1 |
| `GET /api/health` | liveness, version, `data_dir`, `prefix` | changed, P0 |

**Install and components**

| Method and path | Purpose | Status |
|---|---|---|
| `GET /api/preflight`, `POST /api/preflight/recheck` | structured checks P01 to P17 with severity, measurement, fix actions (typed `command/button/link/recheck`, `needs_root`) | new, P0 |
| `GET /api/profiles` | profiles with totals for this host | new, P0 |
| `POST /api/install/plan` | resolved executable plan: components in order with reasons, per-step title and why, `download_bytes`, `disk_bytes`, `est_seconds` with basis, `needs_system[]` (apt packages and why), `unavailable[]` with alternatives, conditional dependencies explained, equivalent CLI command | new, P0 |
| `POST /api/install` | start (409 if the lock is held); detached process group; journal | new, P0 |
| `GET /api/install/current`, `GET /api/install/{id}` | rejoin and status | new, P0 |
| `GET /api/install/{id}/events` | SSE (11.6) with `Last-Event-ID` | new, P0 |
| `POST /api/install/{id}/cancel`, `/retry-step`, `/resume` | control | new, P0 |
| `GET /api/components`, `GET /api/components/{id}` | richer: computed sizes, ratings with typed reasons (`info`, `caveat`, `blocker`), `requires` with conditions, steps, limits, last self-test, fingerprint, version, sha256 | changed/new, P0 |
| `POST /api/components/{id}/verify`, `/repair`, `/update`, `/rebuild`; `DELETE /api/components/{id}` | actions (uninstall returns dependents and freed disk first via `?dry_run=1`) | new, P1 |
| `POST /api/doctor/run`, `GET /api/doctor`, `GET /api/diagnostics` | checks with self-tests, redacted report, zip | new, P1 |
| `POST /api/engines/{id}/selftest`, `POST /api/engines/{id}/probe-limits`, `GET /api/engines/{id}/limits` | a real tiny job; the N and N+1 probes (`flexibility.md` 7.4) | new, P0 |
| `GET /api/engines/{id}/health` | cache the result, probe in the background (today up to 30 s blocking); decode glibc, GLIBCXX, exec-format errors | changed, P0 |
| `POST /api/components/lock`, `POST /api/bundle` | components.lock export; offline bundle creation (`.tar.gz`) | new, P2 |

**Targets and pockets**

| Method and path | Purpose | Status |
|---|---|---|
| `POST /api/receptors` (multipart), `POST /api/receptors/fetch` | upload (`.pdb`, `.cif`, `.pdbqt`) or fetch by PDB code (online only); returns a job and the record | new, P0 |
| `GET /api/receptors`, `GET /api/receptors/{id}`, `DELETE` | list, detail | new, P0 |
| `GET /api/receptors/{id}/analysis` | chains (id, residues, sequence, class), hetero groups (resname, chain, count, centroid), waters, ions, altlocs, models, missing residues, hydrogens, non-standard residues, disulfides, atoms, bounding box, hash (`api-map.md` G1) | new, P0 |
| `PUT /api/receptors/{id}/choices` | chains, hetero keep/remove, waters, altloc, histidine states, pH | new, P0 |
| `GET /api/receptors/{id}/structure?view=original\|prepared` | the structure for the Viewport | new, P0 |
| `GET/POST/DELETE /api/receptors/{id}/pockets` | named pockets | new, P0 |
| `POST /api/receptors/{id}/box/suggest` | box from `ligand`, `residues`, or an uploaded reference ligand, with padding | new, P0 |
| `POST /api/receptors/{id}/pockets/detect` | suggestions (job, geometric scan) | new, P1 |
| `POST /api/validate/redock` | redock the reference ligand, return RMSD and success | new, P1 |

**Libraries, preparation, drafts, plans**

| Method and path | Purpose | Status |
|---|---|---|
| `POST /api/libraries`, `/paths`, `/kmers` | accept `.csv` with column mapping and `.gz`; validate SMILES at intake with line numbers; salts and duplicates by canonical SMILES; read back supplied PDBQT (`BRANCH`, `TORSDOF`, atom types, `REMARK SMILES`) | changed, P0 |
| `GET /api/libraries/{id}/summary` | the funnel, facets, source counts | new, P0 |
| `GET /api/libraries/{id}/ligands` | server-side page, sort, filter, selection by query; descriptors (MW, heavy atoms, rotatable bonds strict, HBD/HBA, logP, charge, 3D flag) | changed, P0 |
| `PATCH /api/libraries/{id}/ligands` | tags, controls, left-out | new, P0 |
| `POST /api/libraries/kmers/preview` | counts and length histogram without creating | new, P1 |
| `GET /api/libraries/{id}/ligands/{name}/depiction`, `POST /api/depict` | 2D coordinates JSON (8.6), cached by canonical SMILES | new, P0 |
| `POST /api/preps`, `GET /api/preps/{id}`, `GET /api/preps/{id}/events` (SSE) | the preparation and **audit job** for (library, flexibility options), reused by the screen via `options_hash` | new, P0 |
| `GET /api/preps/{id}/ligands`, `GET /api/preps/{id}/ligands/{name}` | paged audit summaries; the full audit (bond ledger, counts, limits per engine, flags, penalty, provenance, `flex.json`) | new, P0 |
| `POST /api/preps/{id}/ligands/{name}/preview` | freeze preview from the cached conformer in about 1 s | new, P0 |
| `POST /api/preps/{id}/overrides`, `POST /api/preps/{id}/decisions` | apply freezes or re-prepare; record decisions and acknowledgements (with time) | new, P0 |
| `POST /api/preps/sample` | stratified torsion sample for the k-mer builder | new, P1 |
| `POST/GET/PUT/DELETE /api/drafts` | server-stored drafts | new, P0 |
| `POST /api/plan` | 11.3 | new, P0 |

**Screens (runs)**

| Method and path | Purpose | Status |
|---|---|---|
| `POST /api/runs` | accept `plan_id`; validate; store Plan, decisions, flexibility object, effective seeds, host fingerprint, versions; real queue | changed, P0 |
| `GET /api/runs` | paging, filters (`state`, `q`, `tag`) | changed, P1 |
| `GET /api/runs/{id}` | add `expected` totals per engine and pair, paused flag, per-engine state, stage, `last_event_seq`, `include=snapshot` (top 10, throughput, ETA), `parent_run_id`, `interrupted` reconciliation on start-up | changed, P0 |
| `PATCH /api/runs/{id}`, `DELETE /api/runs/{id}` | rename, notes, tags, star; delete with disk accounting | new, P1 |
| `POST /api/runs/{id}/stop` (`mode`: `now` or `after_batch`), `/pause`, `/resume`, `/restart` | semantics stated: pause after the current batch; stop discards the in-flight batch | changed, P0 |
| `POST /api/runs/{id}/retry-failed`, `/derive`, `/duplicate` | child screens and drafts | new, P1 |
| `GET /api/runs/{id}/events` | 11.6; `?after=`; `reset`, `heartbeat`, `end`; **end the stream when the requested id is at or past the last event** (today it hangs) | changed, P0 |
| `GET /api/runs/{id}/logs`, `/warnings`, `/failures` | persisted, paged, filterable; failures grouped by code | new, P0 |
| `POST /api/runs/{id}/results/query` | server-side window: filter AST, sort, `offset`, `limit`, `as_of`, columns; compact column-major JSON; facets | new, P0 |
| `GET /api/runs/{id}/aggregate` | histogram bins, 2D density bins, Spearman matrix, set overlaps, funnel counts, per-engine summary | new, P1 |
| `POST /api/runs/{id}/consensus`, `GET /api/consensus/presets` | custom weights and methods, preset list with URL-safe ids, incomplete ligands with reasons, stability | new, P1 |
| `GET /api/runs/{id}/ligands/{name}` | all engines, poses, audit, log excerpt, warnings | new, P1 |
| `GET /api/runs/{id}/ligands/{name}/poses`, `GET …/poses/{n}/structure?format=pdbqt\|sdf\|pdb` | pose list with per-pose metrics (clusters, runs; GNINA modes with CNN tags); the **display structure** with closure atoms removed; Boltz-2 superposed | new, P0 |
| `GET /api/runs/{id}/receptor?view=prepared` | the receptor in the same frame as the poses | new, P0 |
| `GET /api/runs/{id}/provenance`, `GET …/manifest` | versions, commands, seeds, hashes, flexibility object, decisions and acknowledgements, logbook; importable manifest | new, P0 |
| `POST /api/compare` | comparability verdict and the requested comparison data | new, P1 |
| `POST /api/exports`, `GET /api/exports/{id}`, `GET /api/exports/{id}/download` | export jobs (CSV with header block, SDF, PDBQT, complexes, audit JSON, failures, report HTML, bundle) | new, P1 |
| `POST /api/export/script` | accept a run id and cover every engine and the flexibility options; SLURM fields | changed, P1 |
| `GET /api/samples`, `POST /api/samples/{id}/open` | the example project (receptor, named pocket, corrected ligands, a control) as a draft | new, P0 |
| `GET /api/calibration` | measured throughput per (engine, GPU, preset) feeding estimates | new, P2 |

Counted: about **110 operations** listed here (about 17 of them exist today in changed form, about 93 are new; the API has 23 operations in total today). That is the honest size of the gap, which is why 10.9 starts the UI on today's API and orders the
backend work by the milestone that needs it.

### 11.6 Event types

Common envelope for every stream: `{"seq": 41, "ts": "2026-10-13T12:31:07.412Z", "type": "...", "<scope>_id": "...", ...}`; `id:` is the sequence number;
keepalive comment `: keepalive` every 15 s; named events `reset` and `end`. Payloads are OpenAPI components with a `type` discriminator (10.5).

**Screen stream** (`/api/runs/{id}/events`): existing types in **bold** keep their meaning and gain fields.

| `type` | Fields | Notes |
|---|---|---|
| **`run_started`** | `plan_id`, `engines[]`, `ligands_total`, `pairs_total` | pairs for the denominator |
| `stage` | `stage` (intake, receptor, grids, ligands, engine, consensus), `state`, `counts` | drives the pipeline graph |
| `prep_ligand` | `ligand`, `source`, `torsions_written`, `torsdof`, `atoms`, `flags[]`, `embed_ms` | one per ligand, streamed (today the chunk is read after it ends) |
| `prep_progress` | `done`, `total`, `failed` | |
| **`prep_finished`** | `ligands_ok`, `ligands_failed`, `flag_counts`, `engine_errors` | today only a count |
| **`engine_started`** | `engine`, `total`, `pending`, `batches`, `batch_sizes` | |
| `batch_started`, `batch_finished` | `engine`, `batch`, `size`, `est_s` / `done`, `failed`, `seconds` | |
| `ligand_progress` | `engine`, `batch`, `ligand`, `took_s`, `source: "parsed_log"` | batch engines (`Job #N took X sec`) |
| **`result`** | `engine`, `ligand`, `status`, `score`, `direction`, `error_code`, `error`, `torsions_engine`, `flags[]` | no `extras`; fetch rows from the query endpoint |
| `warning` | `engine`, `ligand?`, `code`, `params`, `message` | convergence budget capped, rejections, etc. |
| `engine_rejected` | `engine`, `ligand`, `code`, `engine_message` | the engine's own words |
| `log` | `engine`, `lines[{ligand, level, line}]` | batched (up to 50 lines), persisted server-side |
| `throughput`, `eta` | `engine`, `per_min`, `window_s` / `seconds`, `low`, `high`, `basis` | |
| **`paused`**, `resuming`, `stopping`, **`stopped`** | | `stopping` is new (today stop shows only as `run_finished`) |
| **`engine_finished`** | `engine`, `status`, `message?`, `error_code?` | statuses as today plus `skipped` |
| **`run_finished`** | `status`, `error_code?`, `summary` (counts by state and code) | the client closes here |

**Preparation stream** (`/api/preps/{id}/events`): `prep_started`, `prep_ligand`, `prep_progress`, `audit_sample_ready`, `prep_finished`.

**Install stream** (`/api/install/{id}/events`), from `install-map.md` 6.3: `install.plan`, `install.started`, `component.started`, `step.started`, `step.skipped`, `step.progress`
(`phase`, `bytes_done`, `bytes_total`, `rate_bps`, `eta_s`, `indeterminate`), `step.log` (batched), `step.retrying`, `step.finished`, `component.verifying`, `component.finished`, `rollback.started`,
`rollback.finished`, `needs_input` (check ids, commands), `error` (stable code, human message, raw tail, remediation), `install.finished` (`success | partial | failed | cancelled`).

**Telemetry stream**: `gpu` (`devices[{id, index, name, util, mem_used_mb, mem_total_mb, temp_c|null, power_w|null, na_reason}]`), `host` (cpu, ram), `disk`, `queue`, `engine_health`
(`engine`, `state`, `reason`), `network`, `components.changed`, `decisions.changed`, `settings.changed`. Fields the driver does not report are `null` with a reason, never 0.

### 11.7 Storage changes (what the endpoints imply)

- **Separate data from software**: `LIGANDRY_DATA` (default `~/.local/share/ligandry`; an existing `~/.ligandry` keeps its data in place) next to the prefix (`api-map.md` 9.1).
- SQLite additions: `drafts`, `plans`, `decisions` (with time and user), `preps`, `prep_ligands` (audit JSON, `options_hash`, flags, torsion counts), `log_lines` (run, seq, engine, level), `run_events` (replay beyond the in-memory ring), `libraries` and `library_ligands` (descriptors, indexed) replacing the per-request `library.json`, `receptors` and `pockets`, `calibration`, `install_journal`.
- `results` gains `torsions_written`, `torsions_engine`, `flags`, `reason_code`, `flex_fingerprint`, `stamps` and **indexes** on `(run_id, engine, score)` and the filter columns; WAL mode and **batched commits** (today every row commits).
- `runs` gains `plan` (JSON), `flexibility` (JSON, filled in), `acks`, `seeds_effective`, `host_fingerprint`, `versions`, `parent_run_id`, `tags`, `notes`, `interrupted`.
- The Plan, decisions and acknowledgements are **immutable once the screen starts**; edits create a child.

### 11.8 Existing defects the UI depends on (all P0 unless noted)

SSE hang after `run_finished` and the evicted-buffer behaviour (`api-map.md` 4.2); restart renumbers events; preset id `vina+cnn` (needs `%2B`); two error shapes;
`counts` has no denominator; `queued` is never real; a run stuck `running` after a restart; NaN and infinity both become `null`; components rated `caveats` for info notes;
`DELETE /api/libraries` ignores runs that use it; no `DELETE /api/runs`; GNINA `cnn_scoring` menu has two invalid entries; macrocycle atom types (`CG0`, `G0`) break the AutoGrid4 type list and fail the
whole AutoDock-GPU engine; AutoDock-GPU exits 0 on setup failures and the reason is lost ("no DLG produced"); the DLG cluster parser ignores positive energies; `lsmet` `sd`/`fire` with heuristics aborts the batch;
box and spacing limits are not validated; the 500-ligand batch hides progress (size batches by duration); the `flexres` split is not built; `runtime.probe` calls glibc errors healthy;
the wheel has no UI and the launcher has no `uvicorn`; `state.json` is not atomic; Boltz-2 repeats the MSA query for every ligand; DynamicBind returns no poses. Each has evidence in `api-map.md`, `engine-params.md`
section 5 or `install-map.md` sections 1 and 5.

---

## 12. Risks and honest weaknesses

| # | Risk | Likelihood and impact | Mitigation |
|---|---|---|---|
| R-1 | **Backend gap is large**: about 110 operations listed against 23 today, many P0. The Console is blocked on them for stations 1, 5 and the installer | high, high | build order 10.9; M0 and M2 run on today's API; the flexibility audit is scheduled first; a **host simulator** and MSW fixtures let UI work proceed in parallel |
| R-2 | **The preparation audit does not scale** to 16,000 peptides before launch (embedding takes core-hours and 56 s per 25-mer) | high, high | stratified sample audit plus the no-default over-limit policy (5.6); parallel prep; cache conformers; show costs before commit. Whether prep parallelises today is unknown [infer] |
| R-3 | **Density versus self-explanation.** An instrument panel can intimidate a bench chemist; "no documentation" is only a hypothesis | medium, high | density defaults (Comfortable in stations, Compact on monitoring pages); one grammar; the acceptance test in 1.4; a "Simple" density is just the Spacious setting, not a second UI |
| R-4 | **Mol\* has no box gizmo**; drag handles need custom picking and camera maths; not prototyped | medium, medium | numeric fields and keyboard nudging first (they are the accessible path); drag is progressive enhancement; spike in M3 |
| R-5 | **Three of five engines are unverified** (Vina-GPU, Boltz-2, DynamicBind not installed): their presets, times, limits and warnings come from upstream docs and inference | high, medium | every such number wears `UNVERIFIED`; the first install on a capable host replaces estimates with measurements through the calibration store; no UI string asserts an unverified fact |
| R-6 | **Estimates can mislead.** Even AutoDock-GPU time varies 15 percent and by torsions; GNINA time varies 40 percent | high, medium | ranges, evidence chips and basis; the first batch replaces the estimate with a measurement |
| R-7 | **Hetero group handling is untested** (PDB2PQR and Meeko on cofactors, metals, waters); the thesis receptor has none | medium, high | the choices are explicit Decisions with an `UNVERIFIED` chip and the prepared structure is shown; add a test receptor with a cofactor before M3 |
| R-8 | **Hard-coded scientific values drifting** (limits, coefficients, thresholds) | medium, high | limits probed, coefficients read from the audit, thresholds user-set; tests with golden fixtures keyed to pinned Meeko and RDKit versions |
| R-9 | **Private Meeko attribute** (`_bond_typer`) is the way to freeze a single bond (`flexibility.md` 7.2) | medium, medium | pin Meeko, golden tests fail on upgrade; the public SMARTS route as fallback |
| R-10 | **Frontend dependency drift**: TanStack Table is at v9, React latest is 19, Tailwind 4, Vitest 5, Vite 8 (versions I know less well) | medium, medium | exact pins, a Table v9 spike, React pinned at 18 as specified, a weekly outdated-majors job |
| R-11 | **No WebGL2** in some environments (remote desktops, WSL without GPU acceleration) | medium, low | everything except the 3D view works; a clear notice; Chromium SwiftShader gives software WebGL2 (verified) |
| R-12 | **GPU telemetry on WSL2** may omit temperature and power | medium, low | `null` with a reason, never zero; gauges designed for n/a |
| R-13 | **Fonts and glyphs**: our subset build depends on upstream fonts containing `≤ ≥ → ≈ ⁻` | low, low | glyph-coverage test fails CI; fall back to inline SVG for those symbols |
| R-14 | **Security of a local server that installs software**: DNS rebinding, CSRF, other local users | medium, high | localhost bind, Host and Origin checks, session token, no arbitrary path endpoints, uploads instead of server paths (`vsui-audit.md` R-17) |
| R-15 | **Install matrix coverage**: the simulator reproduces the installer's *decisions*, not real old drivers, 20.04 or aarch64 | high, medium | real tests on one 22.04 VM and one 20.04 container before release; mark the matrix cells that were never run natively (`install-map.md` 9.2) |
| R-16 | **Scope.** About thirty routes, four event streams, a design system | high, high | the milestone order; each milestone ends runnable with tests; the `/__kit` gallery makes the design system reviewable early |
| R-17 | **Phone monitoring and remote use** are assumed cheap but need token auth and a responsive Live page | low, low | [owner] decision; the panel layout makes it inexpensive |
| R-18 | **The instrument metaphor can become decoration** (dials for their own sake) | medium, low | gauges are text-first and carry numbers; no skeuomorphic dials; every gauge answers a stated question |

**Weaknesses of this proposal, stated plainly.**

1. **Nothing was built or rendered.** Every layout, density and colour judgement is on paper. The only machine-checked facts are the numeric ones in Appendix C.
2. **The Console is the heaviest of the plausible designs** (telemetry, queue, calibration store, host simulator, compare, bulk actions). It is the right lens for a user who runs thousands of ligands and the wrong one for someone who wants one ligand docked in two minutes; the Setup and the New screen stations are deliberately plain to cover that, but the Bridge is not.
3. **It leans on server work that does not exist**, and some of it is research-grade: pocket detection, redocking calibration, flexible side chains (blocked by the `flexres` split), frozen-bond verification on poses (needs an atom map nobody has implemented), conformer caching for fast freeze previews.
4. **The audit-before-launch promise cannot be kept for very large libraries**; the design admits it and asks the user for a recorded policy, which is the honest compromise but is more friction than the owner may want.
5. **Estimates for three engines are guesses**; presets for them are copied from upstream defaults.
6. **The accessibility plan is untested**; the 100,000-row grid, the Mol* viewport and the charts are the three hardest places to be accessible, and the answer for each is an alternative (table, ledger, tables), not parity.
7. **Several choices rest on inference marked [infer]** (WSL1 command, geometric pocket scan feasibility, cuDNN on old GPUs, localhost proxy behaviour, upstream fonts' glyph coverage, Tailwind 4 browser floor).

---

## Appendix A. Glossary terms that get hovercards (the content list)

torsion, written torsion, frozen bond, cut bond, rigid body, rigid by chemistry, rotatable bond (RDKit strict), TORSDOF, BRANCH, torsional term, conformer, starting shape, ring pucker,
macrocycle, closure atoms, amide planarity, X-Pro bond, polar-H rotor, ΔG (estimated free energy of binding), Ki (and its ±2 kcal/mol band), ΔΔG, ligand efficiency, cluster, run (AutoDock),
pose, mode, RMSD, CNNscore, CNNaffinity, CNN_VS, minimizedAffinity, binder probability, pIC50, lDDT, pLDDT, ipTM, confidence score, seed, replicate, autostop, heuristics budget, exhaustiveness,
grid map, grid spacing, grid points versus intervals, box, autobox, pocket, blind docking, reference ligand, redocking, control, decoy, decision, consensus, min-max normalisation, rank normalisation,
Spearman ρ, comparability, flexibility fingerprint, probed limit, evidence (measured, engine, computed, estimate, unverified), compute capability, driver CUDA version, OpenCL, glibc, prefix,
data directory, micromamba, sha256, self-test.

## Appendix B. Mapping to the owner's directives

| Directive | Where it is met |
|---|---|
| State of the art, user friendly, no documentation | section 1 (12 mechanisms and the acceptance test), the Plan-driven UI, the palette as manual, the design system (8), accessibility and performance (9) |
| Installation needs no documentation | section 3: self-test, copy-paste system packages with Check again, four-part errors per component, per-step title and reason, live progress with honest ETAs, resume and repair, hand-over from the terminal, the example as the first real run |
| Modular and compatible across machine configurations (Ubuntu now) | per-component manifest fields (3.5), plan excludes what cannot work here, 14 compatibility cases (3.4), host simulator tests (10.8), separate software and data directories, components added or removed any time (7.1) |
| Rigid small-molecule docking must never happen silently; full control and knowledge | section 5: flexible default, explicit acknowledged rigid mode, bond ledger with reasons, probed limits checked before and after, supplied-PDBQT audit, engine capability panel, stamps on every result, comparability grouping, tests that reproduce the VS_UI scenario |

## Appendix C. What I ran for this proposal

All in `/tmp` scratch directories; `~/.ligandry` and the repo were not written to (the repo only received this file).

| # | What | Result |
|---|---|---|
| C1 | `validate_palette.js` (dataviz skill) on all 56 five-hue subsets of the reference palette's eight hues, light and dark, `--pairs all`, against my surfaces | none pass both modes (confirms the three-slot all-pairs cap) |
| C2 | OKLCH random search (joint over dark and light, hues restricted to arcs away from red, amber and green, per-mode lightness bands) with the validator as the objective, then the CLI validator on the chosen set | dark: lightness, chroma, contrast pass; worst CVD 8.5 (protan; tritan 6.3 reported), worst normal-vision 15.6. Light: all pass; worst CVD 8.4 (deutan; tritan 11.5), worst normal-vision 15.6 |
| C2b | The same validator, `--pairs all`, re-run on each shipped surface (dark `#13161a`, `#1a1d23`, `#22262d`; light `#fbfbfa`, `#f5f6f7`, `#eaecef`) | all pass except dark `#22262d`: WARN for `#236cb9` and `#a24d80` at 2.83:1 (rule: marks never sit on `bg-3`) |
| C3 | WCAG contrast of every text, state, focus, input-border and engine token on `bg-canvas`, `bg-1`, `bg-2`, `bg-3` in both themes (the exported `contrast()` function) | numbers quoted in 8.1; engine marks on dark `bg-3` are 2.83 for AD and B2 (rule written), light state fills for warning (1.77) and serious (2.55) below 3:1 (glyph and outline rule written) |
| C4 | `npm view` for 23 packages | versions and licences in 10.1 (React latest is 19.3.0; TanStack Table 9.3.1; Tailwind 4.3.3; Vite 8.3.4; Vitest 5.0.4; Playwright 1.64.0) |
| C5 | `npm pack molstar@5.13.1`, extracted and inspected (nothing executed): `lib/mol-plugin-state/formats/trajectory.js` registers `PdbqtProvider`; `lib/mol-model-props/computed/interactions/` has hydrogen-bonds, hydrophobic, halogen-bonds, metal, charged, water-bridges; `lib/apps/docking-viewer` loads a PDBQT and a MOL2; `build/viewer/molstar.js` is 5,268,685 bytes (1,504,378 gzipped), CSS 16,093 gzipped | quoted in 0 and 6.6; **not rendered** |
| C6 | `npm pack echarts@6.1.0`; gzip of `dist/echarts.min.js` | 367,915 bytes gzipped; `echarts.esm.min.js` 1,121,654 bytes raw |
| C7 | fontTools cmap and GSUB inspection of `@fontsource-variable/inter` and `/jetbrains-mono` 5.3.0 latin, latin-ext and greek woff2 | contain Å Δ ± μ σ − × · ° ↑ ↓; missing ≤ ≥ → ≈ ⁻; Inter has `tnum`, `pnum`; sizes 48,256 / 18,996 (Inter latin, greek) and 40,404 / 9,004 (JetBrains Mono) bytes |
| C8 | `playwright-core@1.64.0` (installed with `--ignore-scripts`) driving the cached `chromium-1234` with the browser-libs path | WebGL2 available (ANGLE over SwiftShader), `MAX_TEXTURE_SIZE` 8192, browser version 151.0.7922.34 |
| C9 | `app.openapi()` imported in-process with a temporary `LIGANDRY_HOME` | 20 paths, 23 operations, 10 schemas; the five stub routers contribute none |
| C10 | `grep` of the tests for SPA routes; read `install.sh`, the `gnina` and `autodock-gpu` manifests, `consensus.py`, `pyproject.toml`, `ligandry/web/index.html` | `tests/test_web_hosting.py` mounts `/screens/new/target`; `pyproject.toml` `package-data` lists only `components/*.toml`; the router stubs are still 7 lines each; consensus presets and the `vina+cnn` id |

