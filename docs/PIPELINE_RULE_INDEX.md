# Pipeline requirement index — 2026-10-26

This is a navigation index generated from the current [UX specification](UX_SPEC.md). The linked specification is authoritative; these excerpts do not replace its conditions, tables, or exceptions. Presence here does not mean a requirement is implemented or tested. See [the current assimilation](PIPELINE_ASSIMILATION_2026-10-26.md) for implementation evidence and gaps.

Installer `I-1`–`I-11` and molecular invariants `I1`–`I15` are different families. The 22 molecular degrees of freedom in UX_SPEC §5.2 are an additional checklist. S00–S47 are compatibility/failure states, HF01–HF14 are host fixtures, and OD1–OD14 retain the owner decisions and their assumed defaults.

Indexed 272 named requirements, acceptance criteria, states, fixtures and owner decisions: MD: 20, L: 12, AC: 76, I (installer): 11, SEC: 10, S: 48, HF: 14, FX: 16, I (molecular): 15, U: 14, HT: 22, OD: 14.

API payloads, enums, errors, pagination, hashing and event semantics remain authoritative in [API_CONTRACT.md](API_CONTRACT.md). See the contract section index at the end of this file.

The line anchors move whenever either document gains or loses a line above them. `python scripts/reanchor_rule_index.py` finds each one again from the line that defines the requirement (or the heading of the section), and `--check` says which are stale; they were last refreshed on 2026-11-21, against the specification of that day. The excerpts and counts are as of 2026-10-26.


## 0.2 The merge: what was taken from which proposal

| ID | Specification location | Requirement excerpt |
|---|---|---|
| MD1 | [line 73](UX_SPEC.md#L73) | One question per step, margin notes, one next action on Home, Starter profile, goal cards, start-while-installing |
| MD2 | [line 74](UX_SPEC.md#L74) | The Sentence is server-written, tokenised, identical in wizard, run header, results, exports, record |
| MD3 | [line 75](UX_SPEC.md#L75) | Reviewed is executed: `POST /api/runs {plan_id}`; the server answers 409 on open Decisions or a stale plan |
| MD4 | [line 76](UX_SPEC.md#L76) | Degrees-of-freedom matrix (seen, changed, recorded) is the acceptance checklist for directive 2; a gap is a defect |
| MD5 | [line 77](UX_SPEC.md#L77) | Receipts (planned claim, observed value, verdict) and a sealed Record with hashes |
| MD6 | [line 78](UX_SPEC.md#L78) | `Figure` component with eight value states; provenance popover with five parts and "Compare it with"; no blank cell |
| MD7 | [line 79](UX_SPEC.md#L79) | Hetero groups other than water and a listed set of additives are a no-default Decision |
| MD8 | [line 80](UX_SPEC.md#L80) | Named, visible Policies that pre-answer a class of Decision |
| MD9 | [line 81](UX_SPEC.md#L81) | Over-limit policy for unaudited remainder is a radio group with no preselection that blocks Start |
| MD10 | [line 82](UX_SPEC.md#L82) | Engine accent palette that passes all-pairs in both themes (section 8.3) |
| MD11 | [line 83](UX_SPEC.md#L83) | Host simulator (`HF01` to `HF14`) with fault injection, Playwright drives every install row on one machine |
| MD12 | [line 84](UX_SPEC.md#L84) | Manifest fields `relocatable`, `rebuild_on`, `driver_min.verified`, `selftest`, `est_seconds`; host-fingerprint "machine changed, rebuild" |
| MD13 | [line 85](UX_SPEC.md#L85) | Minimal Status Strip, launch bar whose label states the consequence, generated Methods paragraph, live freeze preview |
| MD14 | [line 86](UX_SPEC.md#L86) | Installer: "Existing installation" read-only card, "Sites contacted", "Will not touch", "Cancel after this component", diagnostics preview, stable state ids `S00` to `S47`, never clean caches Ligandry did not create |
| MD15 | [line 87](UX_SPEC.md#L87) | Stack pins: TanStack Table 8.21.3 behind our `DataGrid`, TypeScript 5.9.x, React 18.3.1; Table 9, TypeScript 7 and Vitest majors are separate, tested upgrades |
| MD16 | [line 88](UX_SPEC.md#L88) | One `EventSource` per page scope with epoch and `Last-Event-ID`; snapshot is truth; close on the terminal event. Status Strip polls |
| MD17 | [line 89](UX_SPEC.md#L89) | Detached server and install job; closing the terminal never stops Ligandry or an install |
| MD18 | [line 90](UX_SPEC.md#L90) | No legacy front door: the CLI, exported scripts, resume and the legacy `POST /api/runs` body all pass the same server-side audit gate |
| MD19 | [line 91](UX_SPEC.md#L91) | Product copy contains no reference to the previous interface; the owner's word "rigid body" is used for the explicit mode |
| MD20 | [line 92](UX_SPEC.md#L92) | Provenance marks are shown only when a value differs from its default or is derived, detected or managed; every figure still opens |

## 1.2 The laws

| ID | Specification location | Requirement excerpt |
|---|---|---|
| L1 | [line 169](UX_SPEC.md#L169) | **Plan before action.** No control starts work (a screen, an install, a cleanup) without showing a Plan the user can read. Review is a step, not a modal. |
| L2 | [line 170](UX_SPEC.md#L170) | **No rules in the page.** The browser renders facts the server computed (limits, audits, defaults, thresholds, estimates). The page contains no engine limit, no scientific threshold, no default value of its own. A lint rule forbids literals such as `57`,… |
| L3 | [line 171](UX_SPEC.md#L171) | **Every number opens.** Focus or click on any figure opens a provenance popover (8.12). |
| L4 | [line 172](UX_SPEC.md#L172) | **Advanced hides controls, never facts.** Managed and advanced values are listed read-only in the Review. Flexibility controls are never inside "Advanced". |
| L5 | [line 173](UX_SPEC.md#L173) | **Decisions, not warnings.** Anything that changes the science and needs a human is a Decision with options, consequences and no preselected risky option. It blocks Start. It is stored. A flag cannot be dismissed for good (I13). |
| L6 | [line 174](UX_SPEC.md#L174) | **Missing is not zero is not "not applicable".** Every figure renders as one of eight states (8.12). A blank cell is a bug. Zero from an engine is a value. |
| L7 | [line 175](UX_SPEC.md#L175) | **Say what the engine did, not what we hoped.** Engine output is parsed and quoted, never rewritten. Where an engine does not report a fact, the interface says "not verifiable". |
| L8 | [line 176](UX_SPEC.md#L176) | **Be honest about how much we know.** Estimates and advice carry an evidence chip. An unmeasured engine shows "No estimate yet", never a plausible number. |
| L9 | [line 177](UX_SPEC.md#L177) | **Reproducible by default.** Seeds are concrete and recorded. The Plan is sealed at Start. The Record regenerates a screen or a script. |
| L10 | [line 178](UX_SPEC.md#L178) | **The interface only touches what you chose.** No fallback changes the target, library, maps or pose silently; no telemetry; no network call not listed in Settings, Privacy (that list includes the connectivity probe behind `GET /api/network` and the… |
| L11 | [line 179](UX_SPEC.md#L179) | **Server decides, browser renders.** One authority for validity: `POST /api/plan`. The browser validates syntax only. |
| L12 | [line 180](UX_SPEC.md#L180) | **Colour is data.** A hue means an engine or a state, always with a glyph and a word. Everything is legible without colour and without motion. |

## 2.5 Screen HOME

| ID | Specification location | Requirement excerpt |
|---|---|---|
| AC-HOME-01 | [line 415](UX_SPEC.md#L415) | With no engine installed Home shows rule 6 and no other primary card. [E2E] |
| AC-HOME-02 | [line 416](UX_SPEC.md#L416) | With an interrupted install journal Home shows rule 1 above all later rules. [E2E, host simulator] |
| AC-HOME-03 | [line 417](UX_SPEC.md#L417) | The page contains no condition logic: the rule that fired is `rule_id` in the response and is rendered, not computed. [C] |
| AC-HOME-04 | [line 418](UX_SPEC.md#L418) | No dashboard tile is rendered in Guided layout. [C] |
| AC-HOME-05 | [line 419](UX_SPEC.md#L419) | Axe reports no serious or critical violation in dark, light, forced colours. [A11Y] |

## 3.1 Principles (binding)

| ID | Specification location | Requirement excerpt |
|---|---|---|
| I-1 | [line 535](UX_SPEC.md#L535) | **No sudo, ever.** Ligandry never calls it and never asks for a password. |
| I-2 | [line 536](UX_SPEC.md#L536) | **Plan first, in full.** Nothing is downloaded before the user has seen every step, size, host and build. |
| I-3 | [line 537](UX_SPEC.md#L537) | **Every byte is accounted for.** |
| I-4 | [line 538](UX_SPEC.md#L538) | **Two faces, one event stream.** |
| I-5 | [line 539](UX_SPEC.md#L539) | **The job outlives the window.** The server and the install job run detached (own session and process group) with a journal. |
| I-6 | [line 540](UX_SPEC.md#L540) | **Installed means verified.** Each component ends with a smoke test that runs the real thing (an engine docks a tiny molecule). |
| I-7 | [line 541](UX_SPEC.md#L541) | **Failure is per component and per step.** |
| I-8 | [line 542](UX_SPEC.md#L542) | **Honest about the machine.** Detected values show their source ("from nvidia-smi"). |
| I-9 | [line 543](UX_SPEC.md#L543) | **Reversible.** Caches live inside the prefix; user data lives outside it. |
| I-10 | [line 544](UX_SPEC.md#L544) | **Only what was selected.** |
| I-11 | [line 545](UX_SPEC.md#L545) | **Never touch what Ligandry did not create.** |

## 3.5 Hand-over and the security model

| ID | Specification location | Requirement excerpt |
|---|---|---|
| SEC-1 | [line 715](UX_SPEC.md#L715) | The server binds `127.0.0.1` (and `::1`) only. Letting other computers connect is a Settings, Advanced switch, off by default, and then requires a persistent API token shown once. |
| SEC-2 | [line 716](UX_SPEC.md#L716) | `ligandry setup` mints a random one-time token (128 bit), held in memory, valid until used or 24 h. It opens `http://127.0.0.1:{port}/#t={token}`. The token is in the **fragment**, so it never reaches a request line, a log or a Referer. |
| SEC-3 | [line 717](UX_SPEC.md#L717) | The page posts the token to `POST /api/session`. The server answers with `Set-Cookie: ligandry_sid=...; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000` (30 days, sliding), burns the token, and the page runs `history.replaceState` to remove the fragment. |
| SEC-4 | [line 718](UX_SPEC.md#L718) | Every `/api/*` route except `GET /api/health`, `POST /api/session`, `GET /api/session/links` (the launcher's own link mint, protected by a control key only the launcher holds) and the read-only `GET /api/messages` (the catalogue; a signed-out page and the… |
| SEC-5 | [line 719](UX_SPEC.md#L719) | No `Access-Control-Allow-*` header is ever sent. JSON routes require `Content-Type: application/json`; multipart upload routes require the non-simple header `X-Ligandry-Upload: 1`. |
| SEC-6 | [line 720](UX_SPEC.md#L720) | Opening the bare URL without a cookie shows the "not signed in" message of 2.9. In the terminal, **Enter** mints and opens a new link; `ligandry open` does the same. |
| SEC-7 | [line 721](UX_SPEC.md#L721) | "Quit and sign out" (Settings, Advanced; palette) revokes the session and stops the server. |
| SEC-8 | [line 722](UX_SPEC.md#L722) | No endpoint accepts a server file path from the browser. Files are uploaded, or chosen through a sandboxed chooser rooted in folders listed in Settings, Storage (R-17 of the audit). |
| SEC-9 | [line 723](UX_SPEC.md#L723) | Fault-injection (`--simulate-host`, `--fault`) lives in `ligandry/_testing/`, excluded from the wheel by packaging config and imported only when the flag is given; the packaging test asserts the module is absent from the wheel. |
| SEC-10 | [line 724](UX_SPEC.md#L724) | The cookie is shared across ports of the same host by browser design [I]; the name carries no secret and the value is an opaque server-side session id, so another local server learning it gains nothing without the `Origin` allow-list passing. |

## SETUP.CHECK ("Let's see what this computer can do")

| ID | Specification location | Requirement excerpt |
|---|---|---|
| AC-SETUP.CHECK-01 | [line 771](UX_SPEC.md#L771) | Rows for computer, graphics card, disk, internet, tools and permissions appear for every host fixture `HF01` to `HF14`; none is blank. [E2E] |
| AC-SETUP.CHECK-02 | [line 772](UX_SPEC.md#L772) | With `HF05` (GPU failing) the `nvidia-smi` stderr is shown verbatim in a code box and the graphics row reads `fix`, not `no GPU`. [E2E] |
| AC-SETUP.CHECK-03 | [line 773](UX_SPEC.md#L773) | With an existing `state.json` the first thing on the page is the S01 card, and no write endpoint is called until the user clicks something that changes. [E2E, network trace] |
| AC-SETUP.CHECK-04 | [line 774](UX_SPEC.md#L774) | Every status is shape plus word; axe finds no colour-only status. [A11Y] |
| AC-SETUP.CHECK-05 | [line 775](UX_SPEC.md#L775) | Check completes in under 8 s on `HF01` with a stub network. [E2E] |

## SETUP.CHOOSE ("What do you want to do?")

| ID | Specification location | Requirement excerpt |
|---|---|---|
| AC-SETUP.CHOOSE-01 | [line 802](UX_SPEC.md#L802) | On `HF08` (Ubuntu 20.04) the GNINA card is greyed with the glibc reason and GNINA is absent from the Review plan. [E2E] |
| AC-SETUP.CHOOSE-02 | [line 803](UX_SPEC.md#L803) | Ticking GNINA ticks and labels `cuda-dnn`; unticking offers to remove it. [C] |
| AC-SETUP.CHOOSE-03 | [line 804](UX_SPEC.md#L804) | No component rated unavailable appears in `POST /api/install/plan`'s steps. [E2E] |
| AC-SETUP.CHOOSE-04 | [line 805](UX_SPEC.md#L805) | Every size shown has two numbers (download, disk). [C] |

## SETUP.REVIEW ("Here is exactly what will happen")

| ID | Specification location | Requirement excerpt |
|---|---|---|
| AC-SETUP.REVIEW-01 | [line 843](UX_SPEC.md#L843) | The plan shown equals the plan the server executes: `plan_hash` is sent with `POST /api/install` and a mismatch returns 409. [E2E] |
| AC-SETUP.REVIEW-02 | [line 844](UX_SPEC.md#L844) | "Sites contacted" and "Will not touch" are always present. [C] |
| AC-SETUP.REVIEW-03 | [line 845](UX_SPEC.md#L845) | With a missing system package, Install is disabled and the reason is text beside it. [E2E, `HF03`] |
| AC-SETUP.REVIEW-04 | [line 846](UX_SPEC.md#L846) | On a 60 KB/s measured speed the S23 banner offers the smaller set before Install. [E2E, `HF13` slow] |

## SETUP.INSTALL ("Installing: you can start as soon as the first part is ready")

| ID | Specification location | Requirement excerpt |
|---|---|---|
| AC-SETUP.INSTALL-01 | [line 880](UX_SPEC.md#L880) | Reloading the page during an install re-attaches without restarting anything and shows the same state. [E2E] |
| AC-SETUP.INSTALL-02 | [line 881](UX_SPEC.md#L881) | A step with no percentage never shows `%`; it shows elapsed time and a line counter. [C, E2E] |
| AC-SETUP.INSTALL-03 | [line 882](UX_SPEC.md#L882) | Killing the terminal during an install does not stop it (process group check). [E2E] |
| AC-SETUP.INSTALL-04 | [line 883](UX_SPEC.md#L883) | With `LIGANDRY_FAULT=net_down` mid-step the page shows attempt counters and offers Retry now, Retry in 10 min, Skip. [E2E] |
| AC-SETUP.INSTALL-05 | [line 884](UX_SPEC.md#L884) | Secrets never appear in the log drawer or file. [E2E, scan] |

## Group A. The system

| ID | Specification location | Requirement excerpt |
|---|---|---|
| S00 | [line 920](UX_SPEC.md#L920) | Happy path. Detect: all checks `ok`. Check title `This computer can run Ligandry`; Review, Install, Test, Done as in 3.6. Fixture `HF01`. |
| S01 | [line 922](UX_SPEC.md#L922) | Existing installation. Detect: `<prefix>/state.json` exists (P04). |
| S03 | [line 926](UX_SPEC.md#L926) | No way to download. Detect: P07, no curl, no wget, no Python with a working CA store (terminal phase only). Copy and exit code 3: see 3.4.2. Offers the offline bundle path: `Or install from a bundle: ligandry install --offline {file}`. |
| S04 | [line 928](UX_SPEC.md#L928) | Not Ubuntu. Detect: P01 `ID` not `ubuntu` and `ID_LIKE` lacks `ubuntu`. |
| S05 | [line 932](UX_SPEC.md#L932) | Ubuntu 20.04. Detect: P01 `VERSION_ID` 20.04, P02 glibc 2.31. [N: glibc 2.35 is GNINA's exact floor] |
| S40 | [line 936](UX_SPEC.md#L936) | Ubuntu newer than 24.04. Detect: `VERSION_ID` greater than 24.04. [I] |
| S06 | [line 939](UX_SPEC.md#L939) | WSL1. Detect: P03 kernel string lacks `WSL2` or `WSLInterop` missing. |
| S07 | [line 942](UX_SPEC.md#L942) | WSL2 without GPU passthrough. Detect: P03 WSL2 and `nvidia-smi` absent. |
| S14 | [line 946](UX_SPEC.md#L946) | aarch64. Detect: P01 `platform.machine()` is `aarch64`. [N: release assets exist; nothing was run] |
| S37 | [line 949](UX_SPEC.md#L949) | Running as root. Detect: `id -u` is 0, or `/.dockerenv`. |
| S41 | [line 952](UX_SPEC.md#L952) | Jetson. Detect: L4T release file, no `nvidia-smi`. Title `Jetson boards are not supported`. Effect: blocked. [I] |

## Group B. Graphics card and driver

| ID | Specification location | Requirement excerpt |
|---|---|---|
| S08 | [line 956](UX_SPEC.md#L956) | No NVIDIA GPU. Detect: P14 negative and no NVIDIA PCI device. |
| S09 | [line 963](UX_SPEC.md#L963) | `nvidia-smi` present but failing. Detect: P14 non-zero exit with stderr. |
| S10 | [line 967](UX_SPEC.md#L967) | Driver too old. Detect: P14 cudart probe: driver CUDA version below the component's `cuda_min`. The test compares CUDA versions measured on this computer, never a table of driver numbers (the minimum-driver table in the notes is from memory [I] and is not… |
| S11 | [line 973](UX_SPEC.md#L973) | Blackwell (compute capability 10.x or 12.x). Detect: P14 `gpu:blackwell`. [N: worked on this host with CUDA 12.9, `TARGETS=120`] |
| S12 | [line 979](UX_SPEC.md#L979) | GPU older than any shipped kernel (compute capability below 5.0). Title `This graphics card is too old for the CUDA programs`. Effect: CUDA components blocked; processor plan offered. [N: lowest shipped SASS is `sm_50`] Fixture `HF11`. |
| S13 | [line 981](UX_SPEC.md#L981) | Mixed GPU generations. Detect: per-GPU compute capability differs. |
| S43 | [line 984](UX_SPEC.md#L984) | Older cards (compute capability 5.x to 6.x). Title `AutoDock-GPU works on this card`. Body `AI engines (Boltz-2) are not offered: current PyTorch builds no longer include this generation.` Chip `Not verified` [I: cuDNN 9 on Pascal unverified]. Fixture… |
| S44 | [line 986](UX_SPEC.md#L986) | Small GPU memory. Detect: free VRAM below an engine's minimum. Chip on the engine card: `Boltz-2 may not fit in {vram} GB for proteins over about 500 residues.` [I] Not a blocker. Fixture `HF11` variant `b`. |
| S42 | [line 988](UX_SPEC.md#L988) | The machine changed. Detect: startup health check compares the host fingerprint stored at install (glibc, arch, GPU compute capabilities, driver, prefix path) with the present one. |

## Group C. Tools, permissions, filesystem

| ID | Specification location | Requirement excerpt |
|---|---|---|
| S02 | [line 993](UX_SPEC.md#L993) | System packages missing (needs administrator). Detect: P12 or P13 for the selected components only. Shown as the **System step card** (3.9) on Check, Review or, for one paused component, during Install. Fixture `HF03`. |
| S26 | [line 995](UX_SPEC.md#L995) | No git. Detect: P12 `git` absent and a selected component clones. If the manifest has a pinned source archive with sha256: note `git is missing. Ligandry will download a checked source archive instead.` Otherwise the System step card lists `git`. [I: no… |
| S27 | [line 997](UX_SPEC.md#L997) | No compiler or `make`. Detect: P12 and a selected component builds. System step card lists `build-essential`. (A compiler from conda-forge is [I] and is not offered until verified.) |
| S25 | [line 999](UX_SPEC.md#L999) | No conda. Note, never a blocker: `Adding a private package manager (micromamba, 18 MB). Your own conda is left alone.` Ligandry always uses its own micromamba with `--override-channels -c conda-forge` (OD2). [N: micromamba worked here] |
| S17 | [line 1001](UX_SPEC.md#L1001) | Install folder on a Windows or network drive. Detect: P04 `findmnt -T` reports drvfs, 9p, ntfs, nfs, cifs, exFAT, or the path starts with `/mnt/`. |
| S18 | [line 1004](UX_SPEC.md#L1004) | Path with spaces or non-ASCII. Body `Folder names with spaces break some tools. Choose another folder.` Effect: refused. [I] Review 2026-10-14: `system.mount_info` reports the filesystem, `noexec` and the `/mnt/*` rule (S17, S45, S46); the character rule… |
| S46 | [line 1006](UX_SPEC.md#L1006) | Folder not writable. Body `Ligandry cannot write to this folder.` [N] |
| S45 | [line 1008](UX_SPEC.md#L1008) | Temporary folder cannot run programs. Detect: `/tmp` mounted `noexec` or too small. Note (no action): `/tmp cannot run programs here, so Ligandry will use {prefix}/tmp for temporary files.` Effect: `TMPDIR` set for every step. [I] |
| S39 | [line 1010](UX_SPEC.md#L1010) | The folder also holds your data. Detect: `libraries/`, `runs/` present in the prefix. Note: `This folder also holds your screens and molecule sets. We will never delete them during repair or uninstall.` (3.14) |
| S33 | [line 1012](UX_SPEC.md#L1012) | Another install is running. Detect: lock held with a live pid. Title `Another installation is running` Body `It started {time} ago from the {terminal or browser}.` Buttons: **Watch it**. Stale lock (dead pid): `A previous installation stopped without… |
| S38 | [line 1014](UX_SPEC.md#L1014) | The browser cannot reach the server. Terminal prints the link, the tunnel command (3.4.4) and tries the next free port. Browser side: `Lost connection to Ligandry at 127.0.0.1:{port}. An installation in progress keeps running. Run ligandry open to reopen… |

## Group D. Disk

| ID | Specification location | Requirement excerpt |
|---|---|---|
| S16 | [line 1018](UX_SPEC.md#L1018) | Not enough disk (preflight). Detect: P05, required = sum of `disk_mb` + sum of `download_mb` when the cache is on another filesystem + 15 percent margin, for the prefix, cache and temp filesystems separately. |
| S47 | [line 1023](UX_SPEC.md#L1023) | Disk fills during install. Detect: ENOSPC. The install **pauses** (no rollback). Title `Your disk is full`. Body `Free some space, then continue. Finished parts are kept.` A live free-space meter. Buttons: **Continue**, **Stop**. [N: today it rolls back… |

## Group E. Network

| ID | Specification location | Requirement excerpt |
|---|---|---|
| S19 | [line 1027](UX_SPEC.md#L1027) | No internet. Detect: P08 all hosts fail, DNS failure. |
| S20 | [line 1032](UX_SPEC.md#L1032) | Some hosts blocked, proxy or TLS inspection. Detect: P08 partial failure; `https_proxy` set; certificate verification failure. |
| S21 | [line 1035](UX_SPEC.md#L1035) | GitHub rate limit. Not shown to people normally: pinned direct release URLs avoid the API. If hit: `GitHub is limiting requests from your network. Retry after {time}, or add a free access token (optional).` [N] |
| S22 | [line 1037](UX_SPEC.md#L1037) | One host down mid-install. Example (a model host returned 504 during research [N]). Title `{host} is not answering`. Body `Everything before this step is kept.` Buttons: **Retry now**, **Retry in 10 minutes**, **Install the rest and come back to this… |
| S23 | [line 1039](UX_SPEC.md#L1039) | Slow network. Detect: measured speed below 1 MB/s. [N: 60 KB/s to 0.9 MB/s observed on this host in one hour] |
| S24 | [line 1042](UX_SPEC.md#L1042) | Offline bundle. `Verified {n} files against checksums.` then installs with `--no-index --find-links` and a local channel. Offline installs never contact a host; the Review's "Sites contacted" reads `none (offline bundle)`. |
| S31 | [line 1044](UX_SPEC.md#L1044) | Checksum mismatch. Code `E_CHECKSUM_MISMATCH`. Title `The downloaded file is damaged`. Body `It does not match its published checksum. It was deleted and will be downloaded again once.` After a second failure: **Retry**, **Copy report**. Fixture `HF13`… |

## Group F. Process, integrity, repair

| ID | Specification location | Requirement excerpt |
|---|---|---|
| S15 | [line 1048](UX_SPEC.md#L1048) | Low memory. Note: `Compiling will use {j} of {cpus} threads because each build job needs a lot of memory.` The cap is computed from free RAM (about 2 GB per job [I]) and CPU affinity and shown. A selected engine needing more memory than the computer has… |
| S28 | [line 1050](UX_SPEC.md#L1050) | The user cancels. Same dialog text in terminal and browser (3.10.1). Afterwards: `Setup was cancelled. Nothing is half-installed.` with **Resume** and **Remove what was installed**. Terminal exit 130. |
| S29 | [line 1052](UX_SPEC.md#L1052) | A component fails. Per-component card (3.10.2); the others continue. |
| S30 | [line 1054](UX_SPEC.md#L1054) | Build failure. Code `E_BUILD_FAILED`. Title `{engine} could not be built for your GPU`. Body: the last 15 log lines folded, a link to the full log, and, only if the log says so, `This usually means a missing compiler or too little memory.` Buttons:… |
| S32 | [line 1056](UX_SPEC.md#L1056) | Interrupted. Detect: journal without `install.finished` at the next start (killed, power loss, crash). Home attention item and `/setup`: `Setup was interrupted while installing {component}.` **Resume** (skips finished steps) or **Clean up**. Partial… |
| S34 | [line 1058](UX_SPEC.md#L1058) | The install record is damaged. Code `E_STATE_CORRUPT`. `Ligandry's install record was damaged. We restored the last good copy.` (from `state.json.bak`; if absent, rebuilt by scanning the prefix: `...and rebuilt it from what is on disk.`) Fixture `HF13`… |
| S35 | [line 1060](UX_SPEC.md#L1060) | Installed but cannot start. Detect: smoke test fails; the loader message is decoded. |
| S36 | [line 1065](UX_SPEC.md#L1065) | Restart needed. After a driver change: `Restart this computer, then open Ligandry again. Setup will resume.` The journal persists. |

## 3.12 Host simulator and fault injection

| ID | Specification location | Requirement excerpt |
|---|---|---|
| HF01 | [line 1214](UX_SPEC.md#L1214) | native Ubuntu 22.04 and 24.04, NVIDIA compute capability 7.5 to 9.0, current driver, prebuilt engines; variants: `a` existing `state.json` (S01), `b` Ubuntu 26.04 (S40), `c` a prefix that also holds `libraries/` and `runs/` (S39) |
| HF02 | [line 1215](UX_SPEC.md#L1215) | this host: WSL2, Blackwell `sm_120`, 24 CPUs, 20 GB, source-build path |
| HF03 | [line 1216](UX_SPEC.md#L1216) | missing system packages; variants `a` Fedora (S04), `b` WSL1 (S06), `c` root (S37), `d` no git (S26), `e` no compiler (S27), `f` no curl, wget or Python downloader (S03), `g` Jetson (S41) |
| HF04 | [line 1217](UX_SPEC.md#L1217) | no NVIDIA GPU, processor only; variant `a` WSL2 without passthrough (S07) |
| HF05 | [line 1218](UX_SPEC.md#L1218) | `nvidia-smi` fails with "Driver/library version mismatch"; variant `a` a driver change that needs a restart (S36) |
| HF06 | [line 1219](UX_SPEC.md#L1219) | Turing, driver CUDA 11.4 |
| HF07 | [line 1220](UX_SPEC.md#L1220) | RTX 3090 and RTX 5090 |
| HF08 | [line 1221](UX_SPEC.md#L1221) | Ubuntu 20.04, glibc 2.31 |
| HF09 | [line 1222](UX_SPEC.md#L1222) | offline |
| HF10 | [line 1223](UX_SPEC.md#L1223) | proxy and TLS inspection; variant `a` GitHub rate limit (S21) |
| HF11 | [line 1224](UX_SPEC.md#L1224) | compute capability below 5.0; variants `a` Pascal (S43), `b` 4 GB (S44) |
| HF12 | [line 1225](UX_SPEC.md#L1225) | small disk and `noexec` `/tmp`; variant `a` low memory; variants for S17, S18, S46 |
| HF13 | [line 1226](UX_SPEC.md#L1226) | fault injection: `disk_full`, `net_down`, `build_fail`, `checksum`, `glibc_old`, `driver_old`, `no_git`, `slow_net`, `host_down`, `state_corrupt`, `stale_lock`, `step_killed`, `gpu_changed`, `port_busy` (the terminal prints the next free port and the… |
| HF14 | [line 1227](UX_SPEC.md#L1227) | aarch64 with an OpenCL device |

## 4.0 The frame every step shares (and `NEW.OVERVIEW`)

| ID | Specification location | Requirement excerpt |
|---|---|---|
| AC-NEW-01 | [line 1287](UX_SPEC.md#L1287) | The page contains no scientific rule: every limit, threshold and default shown arrives from the Plan or engine description (lint `no-magic-limits`, HT02). [U] |
| AC-NEW-02 | [line 1288](UX_SPEC.md#L1288) | Reloading any step restores the draft; browser Back never discards a draft or a Decision. [E2E] |
| AC-NEW-03 | [line 1289](UX_SPEC.md#L1289) | The primary button label names the next step. [C] |
| AC-NEW-04 | [line 1290](UX_SPEC.md#L1290) | Every disabled control has visible reason text. [C] |
| AC-NEW-05 | [line 1291](UX_SPEC.md#L1291) | At 320 px and 400 percent zoom the step reflows without horizontal page scroll (the 3D view shows its numeric twin). [A11Y] |

## 4.1 `NEW.TARGET` ("Which protein do you want to find binders for?")

| ID | Specification location | Requirement excerpt |
|---|---|---|
| AC-NEW.TARGET-01 | [line 1335](UX_SPEC.md#L1335) | A file with FAD or NDP produces one open Decision per group, the step shows `Needs you`, and Start is blocked server-side with 409 until all are resolved. [E2E] |
| AC-NEW.TARGET-02 | [line 1336](UX_SPEC.md#L1336) | Water and the listed additives default to Remove and are named in the report; no other group has a default. [E2E] |
| AC-NEW.TARGET-03 | [line 1337](UX_SPEC.md#L1337) | The protein-flexibility line is present for every selected engine that holds the protein rigid. [C] |
| AC-NEW.TARGET-04 | [line 1338](UX_SPEC.md#L1338) | Offline, the PDB-code source is disabled with the globe glyph and the reason. [E2E] |
| AC-NEW.TARGET-05 | [line 1339](UX_SPEC.md#L1339) | An upload never sends a server path. [E2E, network trace] |

## 4.2 `NEW.POCKET` ("Where on the protein should we look?")

| ID | Specification location | Requirement excerpt |
|---|---|---|
| AC-NEW.POCKET-01 | [line 1412](UX_SPEC.md#L1412) | The step has no default box; Continue is enabled only after a way produced a box, and Review lists `Pocket: not chosen` otherwise. [E2E] |
| AC-NEW.POCKET-02 | [line 1413](UX_SPEC.md#L1413) | A 96 Å edge at 0.375 Å blocks AutoDock-GPU **before** map building, with the engine's limit read from the description. [E2E] |
| AC-NEW.POCKET-03 | [line 1414](UX_SPEC.md#L1414) | Every number of the box is operable without a pointer (fields and nudge keys) and the new size is announced. [A11Y] |
| AC-NEW.POCKET-04 | [line 1415](UX_SPEC.md#L1415) | Å and grid points are shown together. [C] |
| AC-NEW.POCKET-05 | [line 1416](UX_SPEC.md#L1416) | With `pocket_scan` false the option is disabled with a reason and shows no fake result. [E2E] |

## 4.3 `NEW.MOLECULES` ("What do you want to test?")

| ID | Specification location | Requirement excerpt |
|---|---|---|
| AC-NEW.MOLECULES-01 | [line 1461](UX_SPEC.md#L1461) | Upload a library with a 99-mer, a halogenated molecule and a 34-bond molecule: all three appear in the funnel with reasons (audit probe). [E2E] |
| AC-NEW.MOLECULES-02 | [line 1462](UX_SPEC.md#L1462) | An invalid SMILES is rejected at upload with its line number. [E2E] |
| AC-NEW.MOLECULES-03 | [line 1463](UX_SPEC.md#L1463) | A random subset records and displays its seed. [E2E] |
| AC-NEW.MOLECULES-04 | [line 1464](UX_SPEC.md#L1464) | Optional filters are off and show `would remove N` before activation. [C] |
| AC-NEW.MOLECULES-05 | [line 1465](UX_SPEC.md#L1465) | A PDBQT file raises the intake banner, not a later surprise. [E2E] |
| AC-NEW.MOLECULES-06 | [line 1466](UX_SPEC.md#L1466) | With 100,000 rows the table scrolls without a frame over 50 ms. [E2E, perf] |

## 4.4 `NEW.ENGINES` ("How should we dock?")

| ID | Specification location | Requirement excerpt |
|---|---|---|
| AC-NEW.ENGINES-01 | [line 1561](UX_SPEC.md#L1561) | A preset shows its values; editing one turns the chip to Custom with a diff. [C] |
| AC-NEW.ENGINES-02 | [line 1562](UX_SPEC.md#L1562) | No page code contains an engine limit or parameter label: all come from the description. [U, lint] |
| AC-NEW.ENGINES-03 | [line 1563](UX_SPEC.md#L1563) | Vina-GPU, Boltz-2 and DynamicBind cards show `Not verified` and no time estimate. [C] |
| AC-NEW.ENGINES-04 | [line 1564](UX_SPEC.md#L1564) | Selecting `lsmet` `sd` with the automatic budget on is blocked with the one-click fix. [E2E] |
| AC-NEW.ENGINES-05 | [line 1565](UX_SPEC.md#L1565) | The seed is concrete before Review. [E2E] |
| AC-NEW.ENGINES-06 | [line 1566](UX_SPEC.md#L1566) | Boltz-2 selected with no alignment choice leaves `msa_server` open and blocks Start with 409. [E2E] |

## 4.6 `NEW.REVIEW` ("Here is exactly what Ligandry will do")

| ID | Specification location | Requirement excerpt |
|---|---|---|
| AC-NEW.REVIEW-01 | [line 1672](UX_SPEC.md#L1672) | With an open Decision, Start is disabled and a direct `POST /api/runs {plan_id}` returns 409 `DECISIONS_OPEN`. [E2E, API test] (HT08) |
| AC-NEW.REVIEW-02 | [line 1673](UX_SPEC.md#L1673) | If the receptor file changes after Plan, Start returns 409 `PLAN_STALE` and the page shows the diff. [E2E] (HT09) |
| AC-NEW.REVIEW-03 | [line 1674](UX_SPEC.md#L1674) | The Start label names the skip count when molecules will be skipped. [C] |
| AC-NEW.REVIEW-04 | [line 1675](UX_SPEC.md#L1675) | The Sentence on Review equals the Sentence on the Record page for the same plan. [E2E] (HT10) |
| AC-NEW.REVIEW-05 | [line 1676](UX_SPEC.md#L1676) | An exported script contains every edited value (HT12). [E2E] |
| AC-NEW.REVIEW-06 | [line 1677](UX_SPEC.md#L1677) | With a sampled audit, Start is blocked until the over-limit policy radio is answered or a named Policy applies, and the answer appears in the Sentence. [E2E] |
| AC-NEW.REVIEW-07 | [line 1678](UX_SPEC.md#L1678) | Heads-ups are grouped by cause; the page shows at most five and a count of the rest, and a blocker is never hidden by them. [C] |

## 5.1 The promise, the facts behind it, and the binding requirements

| ID | Specification location | Requirement excerpt |
|---|---|---|
| FX-1 | [line 1767](UX_SPEC.md#L1767) | The default mode is **flexible**: every bond rotates except those chemistry freezes. No code path lowers the number of free bonds without a recorded cause chosen by the user, including error fallbacks and timeouts. |
| FX-2 | [line 1768](UX_SPEC.md#L1768) | **Rigid body** is reachable only through the acknowledgement of 5.4, recorded `{ack:user, at, molecules:n, text_version, reason?}`, per screen. It is implemented through Meeko's `rigidify_bonds_smarts` (`["[*]~[*]"]`, indices `[[0,1]]`), **never** a… |
| FX-3 | [line 1769](UX_SPEC.md#L1769) | The free-bond count shown everywhere is the number of `BRANCH` lines **parsed back from the written file** (I2, I9). `TORSDOF` appears only as a secondary fact for opened macrocycles. |
| FX-4 | [line 1770](UX_SPEC.md#L1770) | The **audit worker** is built first among backend items. It builds the audit from the same Meeko setup that writes the file, accounts for every bond (I1), explains every reduction (I3) and reads the file back (I14). No rigid path is offered until it exists. |
| FX-5 | [line 1771](UX_SPEC.md#L1771) | Limits (free bonds, atoms, atom types) are **probed on the installed build**, stored with the engine version and date, and checked **before** the run and **again** on the engine's own output (I6). A literal limit in interface code fails lint… |
| FX-6 | [line 1772](UX_SPEC.md#L1772) | No automatic choice among over-limit options exists, including "if too many free bonds, make it rigid". The options are 5.7's, none preselected, answerable by a visible named Policy. |
| FX-7 | [line 1773](UX_SPEC.md#L1773) | **One front door.** The UI, the CLI, exported scripts, resume and any legacy request body pass the same server-side audit; no prepared file reaches an engine without an audit record (the gate sits in the engine-adapter layer). Supplied files are read back… |
| FX-8 | [line 1774](UX_SPEC.md#L1774) | An engine never adapts a request quietly. For each (molecule, engine) the planner returns `honoured`, `honoured with change` or `not applicable`; the user chooses to run with the stated change or exclude; the choice is stored per pair (I10). |
| FX-9 | [line 1775](UX_SPEC.md#L1775) | Flexibility **travels with the score**: a badge on every row, columns in every table, fields in every export, grouping in consensus and compare (I12). |
| FX-10 | [line 1776](UX_SPEC.md#L1776) | A flag attached to a molecule cannot be dismissed for good (I13). |
| FX-11 | [line 1777](UX_SPEC.md#L1777) | Flexibility settings are **read-only** once a screen exists. Changing them means **Duplicate with changes**, or an explicit resume that re-prepares and shows the diff (I8). |
| FX-12 | [line 1778](UX_SPEC.md#L1778) | A failed preparation is a **visible failure** for that molecule, never a rigid fallback. |
| FX-13 | [line 1779](UX_SPEC.md#L1779) | The page computes no count, limit or flag; it renders the Plan and the audit (U1). |
| FX-14 | [line 1780](UX_SPEC.md#L1780) | The protein is stated rigid wherever it is rigid; no flexible-receptor control exists until it works end to end (5.11). |
| FX-15 | [line 1781](UX_SPEC.md#L1781) | What no engine samples is stated plainly and never hidden (5.11). |
| FX-16 | [line 1782](UX_SPEC.md#L1782) | For GNINA on default settings (an SDF input) the count is labelled **estimated**; the user can switch GNINA to the audited PDBQT, and GNINA automatically receives the PDBQT whenever the effective settings differ from plain defaults (5.8). |

## 5.5 Screen `NEW.FLEX`

| ID | Specification location | Requirement excerpt |
|---|---|---|
| AC-NEW.FLEX-01 | [line 1935](UX_SPEC.md#L1935) | The default mode is flexible and the third card is disabled with a reason while `fixed_shape_mode` is false. [E2E] |
| AC-NEW.FLEX-02 | [line 1936](UX_SPEC.md#L1936) | The headline sentence appears on this page and on Review with identical text. [E2E] (HT10) |
| AC-NEW.FLEX-03 | [line 1937](UX_SPEC.md#L1937) | A supplied PDBQT made with a rigid converter option yields `RIGID_BODY`, one Decision, a disabled Start with `1 decision to make first`, and a server 409. [E2E] (HT03) |
| AC-NEW.FLEX-04 | [line 1938](UX_SPEC.md#L1938) | The distribution rules sit at the engines' limits from the description, and no literal limit exists in the bundle. [U, lint] (HT02) |
| AC-NEW.FLEX-05 | [line 1939](UX_SPEC.md#L1939) | A molecule whose preparation fails is shown as failed with the worker's reason; no rigid file exists for it. [E2E] (FX-12) |
| AC-NEW.FLEX-06 | [line 1940](UX_SPEC.md#L1940) | After "I understand" on a heads-up card, the flag remains in the ledger, the row badge and the export. [E2E] (HT07) |

## 5.12 Invariants and interface rules (each has a test)

| ID | Specification location | Requirement excerpt |
|---|---|---|
| I1 | [line 2079](UX_SPEC.md#L2079) | **Complete accounting.** Every bond is exactly one of free, frozen+reason, cut, merged hydrogen; the four counts sum to the bond count |
| I2 | [line 2080](UX_SPEC.md#L2080) | **Declared = written = engine-run.** audit count = `BRANCH` lines parsed from the staged file = engine-reported count |
| I3 | [line 2081](UX_SPEC.md#L2081) | **Explained reduction.** Every RDKit-strict rotor not written has a reason; `UNEXPLAINED_FREEZE` fails the molecule |
| I4 | [line 2082](UX_SPEC.md#L2082) | **Rigid only on request.** The run config carries an explicit `flexibility` object; the rigid path needs the acknowledgement record; nothing substitutes rigid for a failure |
| I5 | [line 2083](UX_SPEC.md#L2083) | **No silent zero.** written = 0 with candidate bonds > 0 and mode not rigid raises `RIGID_BODY` (block) |
| I6 | [line 2084](UX_SPEC.md#L2084) | **Limits before launch and again after** |
| I7 | [line 2085](UX_SPEC.md#L2085) | **Supplied files are audited** |
| I8 | [line 2086](UX_SPEC.md#L2086) | **No stale reuse.** reuse only when `options_hash` matches |
| I9 | [line 2087](UX_SPEC.md#L2087) | **Count from `BRANCH`, never `TORSDOF`**; both shown for macrocycles |
| I10 | [line 2088](UX_SPEC.md#L2088) | **Engines never adapt quietly** |
| I11 | [line 2089](UX_SPEC.md#L2089) | **Frozen is measured.** Each declared-frozen bond keeps its dihedral within 1 degree on every pose, else `FROZEN_MOVED` |
| I12 | [line 2090](UX_SPEC.md#L2090) | **Flexibility travels with the score** in store, API, CSV, SDF, reports, consensus |
| I13 | [line 2091](UX_SPEC.md#L2091) | **Flags cannot be dismissed for good** |
| I14 | [line 2092](UX_SPEC.md#L2092) | **One code path.** The audit is built from the same setup that writes the file, then verified by reading the file back |
| I15 | [line 2093](UX_SPEC.md#L2093) | **Reproducible export** |
| U1 | [line 2099](UX_SPEC.md#L2099) | No interface code computes a free-bond count, a limit or a flag. |
| U2 | [line 2100](UX_SPEC.md#L2100) | No default, fallback, retry or error handler changes a count. |
| U3 | [line 2101](UX_SPEC.md#L2101) | Only `RigidAcknowledgement` can set `flexibility.mode = 'rigid'`. |
| U4 | [line 2102](UX_SPEC.md#L2102) | The strings `-xr` and `--rigid` appear nowhere in interface or preparation code. |
| U5 | [line 2103](UX_SPEC.md#L2103) | A flag on a molecule is never dismissed for good. |
| U6 | [line 2104](UX_SPEC.md#L2104) | Flexibility controls are never inside Advanced (only Expert rule rows are). |
| U7 | [line 2105](UX_SPEC.md#L2105) | There is one door: every path that starts docking runs the audit gate; the legacy request body, CLI, scripts and resume pass it. |
| U8 | [line 2106](UX_SPEC.md#L2106) | The Start label and the server's 409 agree on open Decisions. |
| U9 | [line 2107](UX_SPEC.md#L2107) | Flexibility fields appear in every table, export, report and the Record. |
| U10 | [line 2108](UX_SPEC.md#L2108) | The rigid-body stamp appears on every route that shows that screen's results, and in every export. |
| U11 | [line 2109](UX_SPEC.md#L2109) | A count estimated for an engine that does not report it (GNINA on SDF) is labelled `estimated`, never shown as confirmed. |
| U12 | [line 2110](UX_SPEC.md#L2110) | A printed limit carries its source and date; a literal limit fails lint. |
| U13 | [line 2111](UX_SPEC.md#L2111) | Flexibility settings are read-only once the screen exists. |
| U14 | [line 2112](UX_SPEC.md#L2112) | Receptor flexibility is never implied; a control exists only when it works end to end. |

## 6.1 `RUN.LIVE` (`/screens/:id`)

| ID | Specification location | Requirement excerpt |
|---|---|---|
| AC-RUN.LIVE-01 | [line 2188](UX_SPEC.md#L2188) | Reloading mid-run restores counts from the snapshot; no event buffer is needed. [E2E] |
| AC-RUN.LIVE-02 | [line 2189](UX_SPEC.md#L2189) | No percentage appears for a batch engine that reports none. [C, E2E] |
| AC-RUN.LIVE-03 | [line 2190](UX_SPEC.md#L2190) | A run that hit the evaluation cap never shows "converged" (HT11). [E2E] |
| AC-RUN.LIVE-04 | [line 2191](UX_SPEC.md#L2191) | The summary states problems when any exist and links to them. [E2E] |
| AC-RUN.LIVE-05 | [line 2192](UX_SPEC.md#L2192) | The stream closes on the terminal event and never reconnects after it. [E2E, network trace] |
| AC-RUN.LIVE-06 | [line 2193](UX_SPEC.md#L2193) | Pause and Stop popovers state their real behaviour as read from capability flags. [C] |

## 6.3 `RESULTS` (`/screens/:id/results`)

| ID | Specification location | Requirement excerpt |
|---|---|---|
| AC-RESULTS-01 | [line 2274](UX_SPEC.md#L2274) | Every cell renders one of the eight `Figure` states; no blank cell exists for any fixture (HT01). [C] |
| AC-RESULTS-02 | [line 2275](UX_SPEC.md#L2275) | With 100,000 rows no frame exceeds 50 ms while scrolling and the DOM holds at most 80 rows. [E2E, perf] |
| AC-RESULTS-03 | [line 2276](UX_SPEC.md#L2276) | The hit rule contains no literal threshold in the bundle. [U] |
| AC-RESULTS-04 | [line 2277](UX_SPEC.md#L2277) | A filtered view is a URL; opening it reproduces the filters, sort, columns and selection query. [E2E] |
| AC-RESULTS-05 | [line 2278](UX_SPEC.md#L2278) | A row with `ENGINE_DISAGREES` shows its score struck through and is absent from the ranking. [E2E] |
| AC-RESULTS-06 | [line 2279](UX_SPEC.md#L2279) | Every chart has a table view and a text summary. [C, A11Y] |
| AC-RESULTS-07 | [line 2280](UX_SPEC.md#L2280) | Axe: no serious or critical violation with 100,000 rows in dark, light and forced colours. [A11Y] |

## 13.2 The honesty suite (`HT01` to `HT22`)

| ID | Specification location | Requirement excerpt |
|---|---|---|
| HT01 | [line 3435](UX_SPEC.md#L3435) | Seed every fixture with all eight `Figure` states; no cell, tile or popover renders empty text |
| HT02 | [line 3436](UX_SPEC.md#L3436) | Static scan of `src`: `-xr`, `--rigid`, `toFixed(`, `alert(`, `new EventSource`, raw hex colours and magic engine limits (`57`, `256`, `32` as limits) appear nowhere outside their single permitted module |
| HT03 | [line 3437](UX_SPEC.md#L3437) | A PDBQT with 0 `BRANCH` and candidate bonds: a Decision, a disabled Start with `1 decision to make first`, a server 409, and after `Dock as supplied` a stamp on the result row |
| HT04 | [line 3438](UX_SPEC.md#L3438) | Over-limit scenario with the real engine message: the page shows the engine's own text, never "no DLG produced" |
| HT05 | [line 3439](UX_SPEC.md#L3439) | Macrocycle with `TORSDOF 0` and 14 `BRANCH`: the page shows 14, the +4.18 term and the mismatch note |
| HT06 | [line 3440](UX_SPEC.md#L3440) | Rigid acknowledgement: the stamp is present on every route that shows that screen's results, in exports and in the Record |
| HT07 | [line 3441](UX_SPEC.md#L3441) | Every flag of a molecule's audit appears in the row, the drawer and the export and cannot be dismissed for good |
| HT08 | [line 3442](UX_SPEC.md#L3442) | With a block-level Decision open, Start is disabled **and** a direct `POST /api/runs {plan_id}` is refused (409) |
| HT09 | [line 3443](UX_SPEC.md#L3443) | A stale plan (an input file changed) does not start; the diff is shown |
| HT10 | [line 3444](UX_SPEC.md#L3444) | The Sentence on the Review step equals the Sentence on the Record for the same plan |
| HT11 | [line 3445](UX_SPEC.md#L3445) | A run that hit the evaluation cap never shows "converged" |
| HT12 | [line 3446](UX_SPEC.md#L3446) | A script export contains every value edited in the form |
| HT13 | [line 3447](UX_SPEC.md#L3447) | No third-party request on any route |
| HT14 | [line 3448](UX_SPEC.md#L3448) | Reduced motion: no transform animation runs on any route |
| HT15 | [line 3449](UX_SPEC.md#L3449) | Receipts: every claim of the plan has a receipt row or an explicit `not verifiable`; a forced mismatch yields `differs` and invalidates the row |
| HT16 | [line 3450](UX_SPEC.md#L3450) | Contract: every code has catalogue copy and every catalogue entry is used; every non-ASCII character in the catalogue and in `src` is in the font cmap |
| HT17 | [line 3451](UX_SPEC.md#L3451) | Resume with changed flexibility options re-prepares (never re-adopts a stale file) |
| HT18 | [line 3452](UX_SPEC.md#L3452) | Fault injection: Meeko raises, then no PDBQT exists, `-xr` does not appear, and the molecule shows a visible failure with no rigid fallback |
| HT19 | [line 3453](UX_SPEC.md#L3453) | Security: wrong `Host`, foreign `Origin`, missing cookie, missing upload header, CORS headers, token reuse, simulator absent from the wheel, root start |
| HT20 | [line 3454](UX_SPEC.md#L3454) | A target with FAD and NDP blocks Start until each group is Keep or Remove; water and the listed additives default to Remove and nothing else has a default |
| HT21 | [line 3455](UX_SPEC.md#L3455) | The degrees-of-freedom matrix: for each of the 22 rows of 5.2 the "seen" and "changed" controls exist and the Record carries the field |
| HT22 | [line 3456](UX_SPEC.md#L3456) | The six audit probes: the five sample drugs show 4, 2, 5, 3, 5 free bonds (or the recorded override) and "flexible"; a lookalike receptor name with a broken grid fails at the grid stage; an unknown pose is a 404 page; a library with a 99-mer, a halogenated… |

## 14.2 Decisions needed from the owner

| ID | Specification location | Requirement excerpt |
|---|---|---|
| OD1 | [line 3558](UX_SPEC.md#L3558) | Distribution channel and URL for the one-line install; where wheels and manifests are hosted |
| OD2 | [line 3559](UX_SPEC.md#L3559) | Always use Ligandry's own micromamba, even when the user has conda |
| OD3 | [line 3560](UX_SPEC.md#L3560) | Ubuntu 20.04: supported with limits (no GNINA) or refused |
| OD4 | [line 3561](UX_SPEC.md#L3561) | Ship the **rigid body (your choice)** mode in v1? The engine note says do not offer a plain rigid switch; the flexibility note specifies an acknowledged mode. |
| OD5 | [line 3562](UX_SPEC.md#L3562) | DynamicBind on Blackwell: block, or offer only through a container or remote backend |
| OD6 | [line 3563](UX_SPEC.md#L3563) | Data folder separate from the install prefix (`~/.local/share/ligandry`) |
| OD7 | [line 3564](UX_SPEC.md#L3564) | The Example's protein, molecules, control and their provenance; corrected drug SMILES; a cofactor fixture (FAD and NDP) |
| OD8 | [line 3565](UX_SPEC.md#L3565) | The AutoDock-GPU torsion limit: confirm that 32 in the brief belongs to an older build |
| OD9 | [line 3566](UX_SPEC.md#L3566) | Telemetry |
| OD10 | [line 3567](UX_SPEC.md#L3567) | Stack pins: React 18.3.1, TanStack Table 8.21.3 behind our wrapper, TypeScript 5.9.3, Vite 8.3.4, Tailwind 4.3.3 |
| OD11 | [line 3568](UX_SPEC.md#L3568) | A pocket finder in v1 |
| OD12 | [line 3569](UX_SPEC.md#L3569) | The server and the install job detach by default; the app-menu entry is optional and off; a user-level service is optional |
| OD13 | [line 3570](UX_SPEC.md#L3570) | The owner's Windows browser and screen reader for the manual accessibility pass |
| OD14 | [line 3571](UX_SPEC.md#L3571) | The initial list of "common crystallisation additives" removed by default (GOL, EDO, PEG, PGE, PG4, 1PE, P6G, SO4, ACT, FMT, DMS, MPD, BME) |

## API contract section index

Each link covers the complete operation or shared contract, including its validation and error cases.

- [0. Status, scope and how to read this document](API_CONTRACT.md#L11)
- [0.1 What was verified and what was not (honesty statement)](API_CONTRACT.md#L13)
- [0.2 Scope](API_CONTRACT.md#L41)
- [0.3 How to read a type](API_CONTRACT.md#L62)
- [0.4 Owner modules](API_CONTRACT.md#L78)
- [1. Conventions binding on every endpoint](API_CONTRACT.md#L102)
- [1.1 Security model (SEC-1 to SEC-10 of UX_SPEC 3.5)](API_CONTRACT.md#L104)
- [1.2 The error object](API_CONTRACT.md#L118)
- [1.3 Ids, time, units, values](API_CONTRACT.md#L190)
- [1.4 Pagination](API_CONTRACT.md#L203)
- [1.5 Jobs](API_CONTRACT.md#L220)
- [1.6 Server-sent event streams](API_CONTRACT.md#L249)
- [1.7 Capability flags](API_CONTRACT.md#L273)
- [1.8 Backward compatibility policy](API_CONTRACT.md#L281)
- [1.9 Data directory [D]](API_CONTRACT.md#L290)
- [2. Shared types](API_CONTRACT.md#L306)
- [2.1 Enumerations](API_CONTRACT.md#L308)
- [2.2 Figure (every rendered number)](API_CONTRACT.md#L322)
- [2.3 Notices, fixes, decisions, acknowledgements](API_CONTRACT.md#L340)
- [2.4 Box and grid](API_CONTRACT.md#L409)
- [2.5 Limits and quality bands (read from the installed engine, never typed into the interface)](API_CONTRACT.md#L426)
- [2.6 Flexibility options (the run-level object; defaults are Meeko 0.8.0's, made visible)](API_CONTRACT.md#L444)
- [2.7 The flexibility audit (one per ligand, produced by the worker from the same Meeko setup that writes the file)](API_CONTRACT.md#L476)
- [2.8 Host facts](API_CONTRACT.md#L542)
- [2.9 Preflight check](API_CONTRACT.md#L556)
- [3. Module map](API_CONTRACT.md#L576)
- [4. `ligandry/api/install.py`: session, machine, components, installer, engines, doctor, jobs](API_CONTRACT.md#L594)
- [4.1 `POST /api/session`, `GET /api/session`](API_CONTRACT.md#L599)
- [4.2 `DELETE /api/session`, `POST /api/session/links`](API_CONTRACT.md#L620)
- [4.3 `GET /api/system` (changed, additive)](API_CONTRACT.md#L630)
- [4.4 `GET /api/status`](API_CONTRACT.md#L687)
- [4.5 `GET /api/preflight` and `POST /api/preflight/recheck`](API_CONTRACT.md#L709)
- [4.6 `GET /api/profiles`](API_CONTRACT.md#L743)
- [4.7 `GET /api/components` (changed, additive)](API_CONTRACT.md#L777)
- [4.8 `POST /api/install/plan`](API_CONTRACT.md#L829)
- [4.9 `POST /api/install`](API_CONTRACT.md#L893)
- [4.10 `GET /api/install/current`, `GET /api/install/{id}`](API_CONTRACT.md#L915)
- [4.11 `GET /api/install/{id}/events`, `GET /api/install/{id}/log`](API_CONTRACT.md#L948)
- [4.12 Install control](API_CONTRACT.md#L955)
- [4.13 Repair, uninstall, lock, bundle, storage](API_CONTRACT.md#L968)
- [4.14 Doctor: `POST /api/doctor`, `GET /api/doctor/report`](API_CONTRACT.md#L1031)
- [4.15 Jobs](API_CONTRACT.md#L1051)
- [4.16 `GET /api/engines` (changed, additive), `GET /api/engines/{id}`](API_CONTRACT.md#L1063)
- [4.17 `GET /api/engines/{id}/schema` (changed)](API_CONTRACT.md#L1117)
- [4.18 `GET /api/engines/{id}/health` (changed, additive)](API_CONTRACT.md#L1162)
- [4.19 `POST /api/engines/{id}/selftest`](API_CONTRACT.md#L1177)
- [4.20 `POST /api/engines/{id}/probe-limits`](API_CONTRACT.md#L1192)
- [4.21 `GET /api/devices`](API_CONTRACT.md#L1198)
- [4.22 `GET /api/network`, `POST /api/network/test`](API_CONTRACT.md#L1210)
- [4.23 `GET /api/settings`, `PUT /api/settings`](API_CONTRACT.md#L1220)
- [4.24 `GET /api/messages`](API_CONTRACT.md#L1263)
- [5. `ligandry/api/receptors.py`: targets, preparation choices, structure, box, pockets, redock](API_CONTRACT.md#L1306)
- [5.1 `POST /api/receptors`](API_CONTRACT.md#L1314)
- [5.2 `GET /api/receptors`, `GET /api/receptors/{id}`](API_CONTRACT.md#L1339)
- [5.3 `PATCH /api/receptors/{id}`](API_CONTRACT.md#L1414)
- [5.4 `GET /api/receptors/{id}/structure`](API_CONTRACT.md#L1440)
- [5.5 `POST /api/receptors/{id}/prepare`](API_CONTRACT.md#L1449)
- [5.6 `POST /api/receptors/{id}/box/suggest`, `POST /api/receptors/{id}/reference`](API_CONTRACT.md#L1463)
- [5.7 `POST /api/receptors/{id}/box/check`](API_CONTRACT.md#L1495)
- [5.8 `POST /api/receptors/{id}/pockets`, `GET /api/receptors/{id}/pockets`](API_CONTRACT.md#L1518)
- [5.9 `POST /api/receptors/{id}/redock`, `GET /api/receptors/{id}/redock`](API_CONTRACT.md#L1541)
- [5.10 `DELETE /api/receptors/{id}`](API_CONTRACT.md#L1609)
- [5.11 `POST /api/receptors/{id}/pockets/save`, `DELETE /api/receptors/{id}/pockets/{pocket_id}`](API_CONTRACT.md#L1614)
- [6. `ligandry/api/libraries.py` (existing module; changes): molecule sets](API_CONTRACT.md#L1637)
- [6.1 `POST /api/libraries` (changed, additive)](API_CONTRACT.md#L1645)
- [6.2 `GET /api/libraries/{id}` (changed, additive)](API_CONTRACT.md#L1715)
- [6.3 New molecule-set endpoints](API_CONTRACT.md#L1747)
- [7. `ligandry/api/plan.py`: drafts, the Plan, the audit, Decisions, Policies, Record, Receipts](API_CONTRACT.md#L1842)
- [7.1 Drafts: `POST /api/drafts`, `GET /api/drafts`, `GET /api/drafts/{id}`, `PATCH /api/drafts/{id}`, `PUT /api/drafts/{id}`, `DELETE /api/drafts/{id}`](API_CONTRACT.md#L1848)
- [7.2 `POST /api/plan`](API_CONTRACT.md#L1910)
- [7.3 `GET /api/plan/{id}`](API_CONTRACT.md#L2039)
- [7.4 `GET /api/plan/{id}/ligands`](API_CONTRACT.md#L2044)
- [7.5 `GET /api/plan/{id}/ligands/{name}/audit`](API_CONTRACT.md#L2074)
- [7.6 `POST /api/plan/{id}/ligands/{name}/whatif`](API_CONTRACT.md#L2082)
- [7.7 `POST /api/plan/rules/preview`](API_CONTRACT.md#L2101)
- [7.8 `GET /api/plan/{id}/events`](API_CONTRACT.md#L2109)
- [7.9 Policies: `GET /api/settings/policies`, `POST /api/settings/policies`, `PUT /api/settings/policies/{id}`, `DELETE /api/settings/policies/{id}`](API_CONTRACT.md#L2115)
- [7.10 `GET /api/home`, `GET /api/home/attention`, `POST /api/home/attention/{id}/snooze`, `DELETE /api/home/attention/snoozes`](API_CONTRACT.md#L2128)
- [7.11 `GET /api/runs/{id}/record`, `POST /api/runs/{id}/record/verify`, `PATCH /api/runs/{id}/record`](API_CONTRACT.md#L2175)
- [7.12 `GET /api/runs/{id}/receipts`](API_CONTRACT.md#L2229)
- [7.13 `GET /api/runs/{id}/results/{ligand}/flex`](API_CONTRACT.md#L2258)
- [8. `ligandry/api/runs.py`: screens (runs), results, ranking, comparison, exports](API_CONTRACT.md#L2271)
- [8.1 `POST /api/runs` (changed)](API_CONTRACT.md#L2273)
- [8.2 `GET /api/runs` (changed, additive)](API_CONTRACT.md#L2319)
- [8.3 `GET /api/runs/{id}` (changed, additive)](API_CONTRACT.md#L2331)
- [8.4 `PATCH /api/runs/{id}`, `DELETE /api/runs/{id}`](API_CONTRACT.md#L2384)
- [8.5 `POST /api/runs/{id}/duplicate`, `POST /api/runs/{id}/followup`](API_CONTRACT.md#L2394)
- [8.6 Control: `POST /api/runs/{id}/stop`, `POST /api/runs/{id}/pause`, `POST /api/runs/{id}/resume`, `POST /api/runs/{id}/restart` (changed semantics, same paths)](API_CONTRACT.md#L2407)
- [8.7 `GET /api/runs/{id}/ledger`, `POST /api/runs/{id}/retry`](API_CONTRACT.md#L2435)
- [8.8 `GET /api/runs/{id}/log`](API_CONTRACT.md#L2457)
- [8.9 `GET /api/runs/{id}/events` (changed)](API_CONTRACT.md#L2464)
- [8.10 Results: `GET /api/runs/{id}/results` (changed), `GET /api/runs/{id}/results.csv` (changed), `GET /api/runs/{id}/results.xlsx`, `GET /api/runs/{id}/results/summary`, `GET /api/runs/{id}/results/aggregates`](API_CONTRACT.md#L2473)
- [8.11 `GET /api/runs/{id}/results/{ligand}`](API_CONTRACT.md#L2587)
- [8.12 `GET /api/runs/{id}/results/{ligand}/explain`](API_CONTRACT.md#L2617)
- [8.13 Ranking: `GET /api/runs/{id}/ranking`, `POST /api/runs/{id}/ranking`, `GET /api/consensus/presets`](API_CONTRACT.md#L2629)
- [8.14 `GET /api/compare`](API_CONTRACT.md#L2649)
- [8.15 Exports: `POST /api/runs/{id}/exports`, `POST /api/runs/{id}/exports/preview`, `GET /api/exports/{id}`, `GET /api/exports/{id}/download`, `GET /api/runs/{id}/report`, `POST /api/export/script` (changed)](API_CONTRACT.md#L2668)
- [9. `ligandry/api/poses.py`: pose and receptor files for the viewer, energy, contacts](API_CONTRACT.md#L2840)
- [9.1 `GET /api/runs/{id}/results/{ligand}/poses`](API_CONTRACT.md#L2847)
- [9.2 `GET /api/runs/{id}/poses/{pose_id}`](API_CONTRACT.md#L2881)
- [9.3 `GET /api/runs/{id}/receptor`](API_CONTRACT.md#L2958)
- [9.4 `GET /api/runs/{id}/results/{ligand}/energy`](API_CONTRACT.md#L2964)
- [9.5 `GET /api/runs/{id}/results/{ligand}/contacts`](API_CONTRACT.md#L2977)
- [10. `ligandry/api/samples.py`: the Example and the rehearsal set](API_CONTRACT.md#L3042)
- [10.1 `GET /api/samples`](API_CONTRACT.md#L3049)
- [10.2 `POST /api/samples/{id}/open`](API_CONTRACT.md#L3072)
- [11. Event streams (binding schemas)](API_CONTRACT.md#L3208)
- [11.1 Install scope: `GET /api/install/{id}/events`](API_CONTRACT.md#L3217)
- [11.2 Run scope: `GET /api/runs/{id}/events?v=2`](API_CONTRACT.md#L3249)
- [11.3 Job scope: `GET /api/jobs/{id}/events` (also `GET /api/plan/{id}/events`)](API_CONTRACT.md#L3280)
- [11.4 Polled, not streamed](API_CONTRACT.md#L3299)
- [12. Backward compatibility: every existing operation and what changes](API_CONTRACT.md#L3306)
- [13. Capability flags and the endpoints they gate](API_CONTRACT.md#L3339)
- [14. What this contract decides, and what it leaves open](API_CONTRACT.md#L3381)
- [Appendix A. Endpoint index (generated from the headings and tables of sections 4 to 10)](API_CONTRACT.md#L3439)
