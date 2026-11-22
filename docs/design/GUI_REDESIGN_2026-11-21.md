# GUI redesign: the Spectral bench (2026-11-21)

Brief (the owner's words): "Redesign the GUI as a visually striking scientific workbench with a distinctive visual identity, polished typography,
responsive 2D and 3D visualizations, and motion that helps users follow changes. Use sensible defaults, visible units, live previews, clear validation and
recovery, and easy-to-find advanced controls that users can adjust, compare, and reset."

Standing constraints that this work keeps: `docs/UX_SPEC.md` is binding (laws L1 to L12, honesty tests HT01 to HT22); the interface still works with no
documentation; protein-rigid and ligand-rigid behaviour is never silent; no third-party request is ever made (fonts, icons and charts are self-hosted);
nothing in the owner's real `~/.ligandry` was written; nothing was committed or pushed.

## 1. The identity: "Spectral bench"

**Idea.** An optical bench: a dark, quiet instrument table with a graticule, a few precise lines and one signature, the *spectrum band*. The five
docking engines are five spectral lines; their hues, in hue order, form the band that signs the product. It appears only as a 1 to 2 px rule (the hairline
under the top bar, the ring of the mark, the rule under the Home title, the active rail item, the line that grows under a primary button on hover) and is
never data and never an isolated engine colour. The previous name, "Graphite and signal", kept colour for meaning only; that rule is kept and a fifth job,
**the brand signature**, was added to it (UX_SPEC 8.1).

| Device | What it is | Where |
|---|---|---|
| Spectrum band | five engine hues, interpolated in OKLab, `--spectrum` | top-bar hairline, mark ring, Home rule, rail indicator, primary-button hover |
| Graticule | engineering-paper grid across the head of the page, faded out by 620 px (never behind a form or a table) | `main`, Setup |
| Contour art | seeded marching-squares iso-lines of an invented "energy landscape", decoration only | Home card, empty states |
| Reticle | two corner brackets | stages (3D view, charts) |
| Legends | mono capitals, `--ink-3`; units inside never capitalised | everywhere a block of data has a caption |
| Display numerals | tabular lining figures in the display face, unit in mono | `Kpi` |

**Palette** (tokens v2, `apps/web/tokens/tokens.json`; `check-contrast` and `check-palette` pass; UX_SPEC 8.2 carries the numbers).

| | Dark "ink indigo" | Light "vellum" |
|---|---|---|
| canvas / bg-1 / bg-2 / bg-3 | `#0a0c14` / `#10131d` / `#171b28` / `#1f2434` | `#eeebe3` / `#faf8f3` / `#f4f1ea` / `#e8e4da` |
| ink-1 / ink-2 / ink-3 | `#eceef7` / `#b8bed2` / `#939bb4` | `#15172a` / `#434762` / `#585c76` |
| worst text contrast (any text token on any surface) | 5.14:1 | 5.15:1 (one token, light `serious-text`, was darkened to `#9d3f17` to clear 5.0 on the paper tone) |
| engine hues | unchanged (all-pairs colour-blind 8.5 / 8.4, normal-vision 15.6, 3:1 on bg-1 and bg-2) | unchanged |

**Typography.** Three families, three jobs. Newsreader (OFL, 36 KB subset, optical size pinned to the display cut) for page titles, the Home sentence and big
numerals; Inter for everything you read; JetBrains Mono for legends, identifiers and readouts. New scale tokens `display`, `display-lg`, `kpi`; weight
440 for the display face; `text-wrap: balance` on titles and `pretty` on paragraphs. The display file is preloaded and self-hosted; HT13 (no third-party
request) is asserted again by `e2e/specs/smoke/identity.spec.ts`.

## 2. Primitives and where they live

`src/styles/identity.css` (utility classes: `.page-title`, `.display-lg`, `.legend`, `.quantity`, `.kpi`, `.readout`, `.panel`, `.panel-well`, `.graticule`,
`.reticle`, `.spectrum-rule`, `.spectrum-v`, `.brand-mark`, `.wordmark`, `.gauge-bar`, `.rise`, `.fade-in`, `.changed`); React primitives in
`shared/ui/identity.tsx` (`BrandMark`, `Legend`, `Panel`, `Quantity`, `Kpi`, `SpectrumRule`, `MiniBar`, `AnimatedNumber`) and `ContourField`; motion hooks
in `shared/lib/motion.ts` (`useTween`, `useChangeFlash`, `useMotionReduced`, `motionReduced`). A codemod moved 80 panel class strings, 39 legend class
strings and 24 page titles onto the shared classes, so the look is one rule, not 140 copies. Table heads stay in the sans.

## 3. Motion that helps users follow change

Every motion explains a cause: a number glides to its new value (at most 400 ms), a value that changed is washed once and keeps a 2 px underline for 3 s,
text containers rise 6 px on first paint (transform only: a half-transparent label would fail contrast mid-animation), decorative art fades in level by
level. Under reduced motion (system or Settings) each of these is its static twin. Only the live-state marker loops, and stylelint allows loops in
`base.css` only.

## 4. Verification of the identity layer

- `check-contrast`, `check-palette`, `check-glyphs`, `licenses --check`, `size-limit` (display subset 36.2 KB of 40 KB) pass.
- Unit: 18 new tests (motion helpers, contour generator, primitives); the whole unit suite stays green.
- Browser: `e2e/specs/smoke/identity.spec.ts` (7 checks in the mock and forced-colours projects) plus the existing smoke and honesty specs.
- Screenshots before and after, dark and light, at 1440 x 900, 820 x 1180 and 390 x 844: `scripts/shoot.mjs` (`npm run shoot`).

## 5. Responsive 2D visualisations (milestone M3; notes in `docs/design/charts/CHART_NOTES.md`)

Token-styled SVG at the real pixel width (ResizeObserver, no scaled `viewBox`, so type stays 12 px), not ECharts: nothing imported it and its chunk would have been
about 230 KB gzip against 14.9 KB for the whole shared charts chunk (budget line 25 KB in `.size-limit.json`). Pure layout modules carry the arithmetic and are
unit-tested; only `transform` and `opacity` animate and each at most 400 ms; reduced motion cuts them.

| Chart | Where | What helps the reader |
|---|---|---|
| Score landscape | Results | one lane per engine (each has its own unit and direction, so one axis, never dual), unit and "lower is better" on every lane, the control compound labelled where it falls, a brush (drag, click a bin, or the two slider handles with arrow keys) mirrored in typed Min and Max fields with units, an inline `Min is above Max` with a `Swap them` fix, reset, and a **live count** (`38 of 128 molecules`, `About` when it can only sum bins) announced politely |
| Score against free bonds | Results | AutoDock's reference slope through the centroid; a picked dot marks its table row and scrolls it into view |
| Spearman matrix, agreement scatter, top-N overlap | Consensus | a number in every cell (never colour alone), a cell picks the pair, the scatter shows that pair |
| Funnel, engine lanes, speed sparkline | live run | counted tiles with `AnimatedNumber`, one proportional bar, rate and ETA, the sparkline glides at most 4 times a second and is a static twin under reduced motion |

Forced colours and print replace colour by two rects per bar (colour and a hatch at a different angle per engine); the Patterns setting shows the hatch over the colour.
A chart the server did not send does not exist: a histogram whose edges do not match its counts, or a matrix that is not square, is dropped, never repaired.

## 6. Settings and controls (milestone M4; notes in `docs/design/controls/CONTROLS_NOTES.md`)

| Requirement | What exists | Where the fact comes from |
|---|---|---|
| Sensible defaults | every setting shows its default with its source (`DEFAULT 50 runs · Balanced preset`) and the recommended band; the server's recommended engines and preset are preselected | engine schema `x-ligandry`, presets, `Plan` (L2: the page holds no scientific rule) |
| Visible units | the unit is part of the control (dimmed, tabular), in the label of the step, in the tray and in the cost line | schema `unit` |
| Live previews | the cost line under the Sentence (`TIME about 3 h 35 min to 4 h 11 min · GPU MEMORY 2.0 GB · DISK 1.2 GB · MOLECULES 1,198 [Estimate]`) refreshes after each save and glides; Compare asks the server what the default would cost with an inline draft | `Plan.estimates` with its evidence chip; never computed by the page (L3) |
| Clear validation and recovery | instant check in words beside the field, fixes as buttons (`Use 1000 runs`, `Restore 80 runs`), an error summary linking to every invalid field, Continue disabled with its reason, an invalid number never reaches the draft | schema `minimum`, `maximum`, `multipleOf`, `integer`; the server stays the authority |
| Easy-to-find advanced controls | the Fine-tuning fold at the end of each engine card and step: its title carries the count of changes, a changed value is never hidden, search above six rows, open state remembered | |
| Adjust, compare, reset | `Changed` marker, per-setting **Reset** (`Alt+Backspace`), **Compare**, the settings tray (`3 changed`) with from → to values, Reset one / step / all, **Undo / Redo** (`Ctrl+Z`, `Ctrl+Shift+Z`) | labelled merge patches with inverses; the Draft is unchanged on the wire |

**Round 2 (the caveats of the first delivery).** The pattern now covers every settings surface, and no page holds a default of its own.

- **Defaults come from the server.** `GET /api/defaults` (API_CONTRACT 4.25) returns the default, unit, limits, step, recommended band, options, reason and basis of the nine
  Draft settings the Plan does not describe and of every leaf of the settings document. It is **derived from the Pydantic models that validate a draft and a settings patch**
  and from `settings.DEFAULTS`, so what is shown and what is enforced cannot drift apart (`tests/test_defaults.py` proves both directions, including that the server refuses
  exactly outside the stated limits); the sentences are the message catalogue's. The client constants (`DOCUMENTED_DEFAULTS`, `DOCUMENTED_RULES`) are deleted; while the answer
  is loading or has failed, a row shows no default and says so, and its Reset states why it is unavailable. Reset on a Settings row is `PUT {section: {key: null}}`
  (RFC 7396), which the server already honoured; the fake API now does too.
- **Settings pages.** Appearance, Computer, Storage, Network, Privacy and Advanced all use `SettingRow` with the server's default, `Changed`, Reset, a page summary
  (`N settings differ from the defaults`, `Reset all`) and a `Restore` of the value a reset replaced. Their existing flows (the LAN token shown once, disabled controls with
  reasons, AC-SETTINGS-01 to 03) are untouched.
- **The Flexibility step** puts its rules on the pattern (default from the Plan, `Changed`, Reset, Compare through the same what-if, one named Undo step per edit, rows in the
  tray). The **target step's** pH, waters, additives and hydrogens (receptor choices, not draft edits) have a `Restore {previous}` and Compare, kept in a step-local history that
  the tray shows. Declined, with the reason in the notes: the pilot sample (the server states no default for it), the flexibility mode and the rigid acknowledgement (never reset
  from a tray, never recorded for Undo), and a Restore for the first cofactor answer (no inverse request exists).
- **Compare is a preview.** Asking what the default would cost used to store a Plan and could start the audit job on the real server. `POST /api/plan` now takes
  `preview: true` (API_CONTRACT 7.2): the Plan is computed and returned, nothing is stored, no job starts, no draft is linked (`tests/test_plan.py`; the e2e asserts the web sends it).
- **Glossary help** (`TermHelp`) sits on pH, padding, spacing, hydrogens, seed, replicates, free bonds, the rules, install folder and MSA (the glossary grew from 66 to 75 terms,
  UX_SPEC A.5), and schema fields get theirs from the field key.
- **`NumberField` had a real bug**, found while closing the re-key workaround: typing `12.25` in a one-decimal field became `1.0.25`. It now rewrites its text only for an outside
  change, with StrictMode tests, and the workaround in the score landscape is deleted.

## 7. A real 3D viewer (milestone M2; notes in `docs/design/viewer/VIEWER_NOTES.md`)

The SVG point-and-line projection that stood in for the viewer is replaced by a first-party WebGL 2 renderer with the same `ViewerShell` props (Mol* was never wired in and is not used).
Atoms are ray-cast impostor spheres, bonds and the backbone instanced cylinders; the backbone is a thin tube through the C-alpha trace (thicker where the geometry says helix or
strand); the pocket is every residue within 4.5 Å of a docked atom or inside the box, as thin sticks (at most 400, nearest first, and the page says how many were left out); the
contact surface is dots, on demand, with a progress readout and the words "a drawing aid, not a measured area"; the docked pose is ball-and-stick with carbon in the engine's accent
(so two engines can be told apart) and the receptor in front of the focus plane fades out so a buried pocket is never hidden.

| Need | How it is met |
|---|---|
| Responsive | ResizeObserver, device pixel ratio capped at 2; the controls under the canvas wrap; looked at in dark and light at 1440 and 390 px |
| Motion that explains | the camera glides to a new focus, a pose fades in, a drag is one edit committed at release; under reduced motion (system or Settings) the camera cuts and fades jump |
| Nothing loops | the controller draws on demand: an idle viewer draws no frame (a test counts them), a hidden or off-screen viewer draws nothing |
| Units always visible | scale bar (1, 2, 5, 10 ... Å at the focus plane), axis triad, `Box 30.0 × 26.3 × 26.3 Å · Centre 58.99, 58.47, 49.19 Å` readout, tooltip `C CD · GLU 18 B · 55.26, 63.45, 45.46 Å`, a two-atom measure `Distance 6.39 Å` |
| Live preview | while a box handle is held the readout in the canvas **and the six numeric fields of the Pocket step** follow it (`onBoxPreview`); the edit is one undoable step at release |
| Validation and recovery | a lost context shows the existing fallback sentence and the view returns when the browser restores it; no WebGL 2 shows the exact sentence of UX_SPEC 4.2 with the numeric path; nothing requires the viewer to finish a task |
| Control | orbit, pan, zoom (wheel once the view has focus, so a viewer in a long page does not swallow the scroll), keys (arrows orbit, `+` `-` zoom, `Home` resets, `?` lists them), double-click to focus, `Reset`, `Focus pocket`, `Whole protein`, snapshot, surface toggle |
| Colour | palette slots read from the CSS tokens and re-read on a theme change; forced colours draw in the system ink with shapes and words kept in the legend; each element hue clears 3:1 against the stage in both themes (a test) |
| Size | `webgl-viewer` chunk 23.3 KB gzip (budget 28 KB), loaded only when a viewer opens; the always-loaded shell part is 7.3 KB |

**Round 2 (the "not built" list of the first delivery).** Built: a `Measure` control with **distance and angle** (by click or by keyboard, in Å and degrees, announced);
**keyboard selection of atoms** (`[` and `]` walk the ligand then the pocket, the atom is ringed and announced, `Enter` or `M` adds it to the measurement); **full screen**;
**`Save image`** with four PNGs made in the browser (theme background, transparent, white, and a publication image with a scale bar and twice the pixels); **copy link**
(the address of the page; the pose is part of it, the camera is not, and the tooltip says so); and **bond orders from the pose file** (double and triple bonds as parallel sticks,
aromatic as a thick stick beside a thin one, and a caption that says when a file states none).

**The frozen-bond overlay in 3D: declined at first, then built once the server could place the bonds.** `Free and frozen bonds` draws the audit's plan for the molecule on the pose
as shapes (free = a thick sleeve with a collar, frozen = a thin cross-bar, fixed by you = the cross-bar with a dot, cut = a dashed sleeve) in the neutral inks of the 2D ledger, so it
reads in forced colours and in greyscale; it is **the plan, not a measurement** (the page, the key and `bond_roles.measured: false` say so). It was declined first because the audit's atom
numbers are the prepared molecule's and a pose SDF numbers its atoms its own way, and nothing exported the map: on the repository's own GNINA fixture the two orders differ, and copying
the numbers would have put two of the five free bonds on the wrong pair. The server now matches the molecule's graph in the audit's drawing to the pose's (`ligandry/atom_map.py`,
API_CONTRACT 9.2 `bond_roles`; no chemistry toolkit, so it runs in the server) and sends each bond as a pair of the pose's own atoms; a bond whose identical twin has another role is left out
and counted. **Held to the engine's own record:** on six real molecules prepared by the real Meeko (another SMILES order, estradiol, a cut macrocycle, erythromycin A, a 9-mer peptide with three
carboxylic acids, adamantane) the free bonds placed on the pose equal, bond for bond, the BRANCH bonds that the PDBQT itself lists, read through its own `REMARK SMILES IDX`; matching heavy atoms alone
left three acid bonds of the peptide unmarked, and the polar hydrogens resolve them. It is off until asked for; disabled with the server's reason in words for a GNINA pose that chose its own bonds,
for Boltz-2 and DynamicBind, for a molecule that came as a PDBQT; a file of another size than the roles were made for gets nothing drawn; switching it keeps the camera and the person's picks.
**The measured check (I11), built the same day.** The overlay stays the plan; what the engine did with it is a separate chip under the viewer (`Frozen bonds stayed frozen (largest change 0.1 degrees)`, or, when a frozen bond moved, `A frozen bond changed by 38.0 degrees on this pose` as an invalid result, or `Frozen bonds were not measured for this pose` with the reason in words). The server reads the dihedral around every bond the audit declared free or frozen on the molecule the engine was handed (the prepared PDBQT, accepted only when its checksum is the audit's) and on the pose, and ties the two files' atoms by the engine's own record (`REMARK SMILES IDX` for AutoDock-GPU and Vina, the PDBQT's own order for GNINA handed the PDBQT), refusing the tie unless every atom is the same element in both (`ligandry/frozen_check.py`, API_CONTRACT 9.2 `frozen_check`, 7.13 `frozen_verified`). **Measured on real output:** five AutoDock-GPU poses, nine GNINA poses and nine AutoDock Vina 1.2.7 poses (the CPU Vina, run for this: it keeps the Meeko `REMARK` lines and the atom order, so the tie holds) and nine **Vina-GPU 2.1** poses (run on this host's RTX 5070 Laptop GPU through PoCL's CUDA backend, with the project's own component after it was fixed, see below) keep every frozen bond to 0.11 degrees or less while every free bond turns, by up to 179 degrees; an amide turned by hand on a real pose is caught with the bond and the angle. The reason a dihedral is a sound test: the neighbours of a frozen bond that sit across a free bond lie on that bond's axis, so no motion the engine is allowed changes the angle. Measured when a pose or a molecule's audit is asked for, not for every molecule of a screen (so the Record's `frozen_bonds_held` receipt stays `not verifiable` and `FROZEN_MOVED` is not raised in the results table).
Pictures of it on the example pose, in both themes: `docs/design/redesign-2026-11-21/after-molecule-roles.dark.png` and `after-molecule-roles.light.png`.

**The real GPU.** Headless Chromium on this WSL2 host cannot reach the RTX 5070 (no `/dev/dri`, no Vulkan-on-D3D12 driver; ANGLE `gl-egl`, `gl`, Vulkan and WSLg flags all fall back to
SwiftShader or llvmpipe), so the real-hardware check goes through the **Windows Chrome 157** instead: `apps/web/scripts/gpu-check-windows.ps1` drives it over the DevTools protocol (a
throw-away profile, localhost only), clicks the Doctor's `3D view in this browser`, opens the 14,938-atom example protein and orbits it. Result: the view is `ready` and correct on both cards;
**3.0 ms per frame on the Intel integrated graphics, 1.0 to 1.1 ms on the NVIDIA RTX 5070 Laptop GPU, against about 254 ms in software.** The product also reports this itself on any
browser: when the renderer's name says software, one calm line under the legend says so (with the renderer string on request), and the Doctor row names the renderer and the median
milliseconds per frame (nothing is sent anywhere). Measured the same day in Windows **Edge 158** (headless: 3.3 ms per frame on the integrated card, 1.2 ms on the RTX 5070) and in **headed** Edge and Chrome sessions (3.1 and 4.1 ms per frame): a headed browser did **not** honour the page's `powerPreference: 'high-performance'` here and took the integrated card in both, so which card a Windows browser uses is Windows' setting, not the page's (the Doctor row says which it got). Not measured: Firefox (not installed on this machine, and the check speaks the Chrome DevTools protocol) and Safari (macOS only) (`docs/design/viewer/VIEWER_NOTES.md`).

## 8. Verification (2026-11-21, this host, after round 2)

| Check | Result |
|---|---|
| `npm run check` (message parity, typecheck, eslint, stylelint, unit tests, build, size budgets, contrast, palette, glyphs, licences) | passes, exit 0 |
| Web unit tests | **1,086 in 103 files** (identity 18, charts 76, settings pattern and defaults about 200, viewer about 190, plus the rest of the suite) |
| Backend tests (`pytest tests`, without the opt-in benchmarks) | **496 passed, 9 skipped** (new: 6 for `/api/defaults`, 10 for the aggregates shape, 1 for the plan preview) |
| Browser suite, `mock`, `mock-reduced-motion`, `mock-light`, `mock-forced-colors` projects (6 workers) | **232 passed, 25 skipped by design, 0 failed**, on the final build |
| Gallery accessibility (`--project=gallery`, serial) | **42 passed** (6.7 min): all 94 entries and 329 cells, including the new identity, chart, settings and viewer entries, are axe-clean in dark and light, comfortable and compact |
| Visual baselines (`--project=visual --update-snapshots=missing`) | **Created and proven reproducible**: 1,316 baselines (329 cells x 2 themes x 2 densities, about 23 MB under `apps/web/e2e/__screenshots__`); a second full run compared every one of them and passed (4 tests, 16 min each run) |
| Contrast and palette | every ratio of UX_SPEC 8.2 holds; text at least 5.14:1 dark and 5.15:1 light on every surface; engine hues unchanged and pass all-pairs |
| Size budgets | shell JS 229.0 of 260 KB, **route chunks 149.1 of 150 KB (0.9 KB of headroom: the next feature must make room)**, WebGL viewer layer 24.5 of 30 KB, charts 15.2 of 25 KB, shell CSS 14.8 of 40 KB, fonts Inter 95.7 of 96 KB, mono 66.6 of 67 KB, display 36.2 of 40 KB |
| Screenshots | `docs/design/redesign-2026-11-21/` (before and after, dark and light) and the six README images in `docs/screenshots/`, regenerated by `npm run readme-shots` |

What the browser suite taught: with half a 24-thread host's cores as browsers the software-rendered viewer starves everything else, so the local default is now 6 workers
(`playwright.config.ts`, CI keeps 2); the entrance animation had to be removed outright under reduced motion (not merely shortened) so no browser can report a transform animation
mid-frame (HT14); and **the one spec that kept "failing under load" was a real bug.** The Review page threw a `TypeError` when a Plan's box carried no grid facts (the fake plan lacked
`points`, which the real server always sends), and the route boundary called every `TypeError` "Ligandry is not responding". The page now tolerates the absence, the fake plan carries
the facts, and only exceptions a failed `fetch` throws are called network failures (`shared/api/errors.ts`, with tests). The spec passed 12 of 12 repeats afterwards.

## 9. The caveats of the first delivery, and how each was resolved

| Caveat | Resolution |
|---|---|
| UX_SPEC 8.1 gains a fifth job for colour (the brand signature) | **Decided and kept** (the owner delegated the decision): the spectrum band is a 1 to 2 px signature, never data, never an isolated engine colour; the wording in 8.1 is final |
| Mol* and ECharts installed and unused | **Removed** (`npm uninstall`): the lock file lost about 2,400 lines and the production licence list went from 289 to 86 packages; PINS.md and the spec stack table say so |
| Aggregates contract and service disagreed | **The contract won; one shape now.** Service, models, `openapi.json`, `schema.d.ts`, the charts parser and the fake API all emit and read it; per-engine `size`, `names` parallel to points, exclusive-intersection `overlap` with `members`, `E_CHARTS` for an unknown section; 10 backend tests |
| Defaults for pocket, molecule and target settings hard-coded in the page | **`GET /api/defaults`** derived from the server's own models (API_CONTRACT 4.25); the client constants are deleted; Reset is a `null` patch |
| Other Settings pages and the Flexibility step off the pattern | **On it** (section 6); the target step has Restore and Compare; `TermHelp` on the jargon labels |
| Viewer: angle tool, fullscreen, transparent snapshots, keyboard atom picking, copy link, bond orders | **Built** (section 7) |
| Viewer: frozen-bond overlay in 3D | **Built** (section 7): the server matches the audit's molecule to the pose's (`bond_roles`, API_CONTRACT 9.2), verified against the engine's own BRANCH bonds on six real molecules; the viewer draws each role as a shape; it is the plan, not a measurement; the measured check (I11) is the separate chip under the viewer, built the same day and held to real AutoDock-GPU and GNINA output |
| Viewer and charts only seen with software rendering; real hardware unverified | **Measured on real hardware** through the Windows Chrome 157 (section 7): 3.0 ms per frame on the Intel integrated graphics and 1.0 to 1.1 ms on the RTX 5070 Laptop GPU, against about 254 ms in software; and the product reports it itself on any browser (software notice, Doctor row `3D view in this browser`) |
| Three failing browser specs (two specs, one of them in two projects) | **Fixed**: both were stale expectations, not product defects (the audit drawer's legend count now follows the bonds the drawing wears; the Review decision count follows the scenario the page opens). Separately, the shell route spec's intermittent failure, first taken for load, was the real bug of section 8 |
| Compare could store a Plan and start an audit job | **`POST /api/plan` takes `preview: true`** (API_CONTRACT 7.2); the web sends it; tested on both sides |
| README screenshots showed the previous look | **Regenerated** by `npm run readme-shots` (same states and routes as before) |
| `@visual` baselines missing | **Created** (see section 8) |
| Found on the way | the run banner stuttered (`Molecules: molecules free to bend`) on the real server and in the fake data; the fake settings did not follow RFC 7396 and showed a proxy the server never stores; `NumberField` corrupted a typed `12.25` into `1.0.25` |

**Still open** (none blocks the interface): (1) real hardware was measured in Windows Chrome and Edge, headless and headed; Firefox and Safari could not be (Firefox is not installed here, Safari is macOS only); (2) the measured frozen-bond check (I11) is built but on demand: it is not run for every molecule of a screen, so no `FROZEN_MOVED` flag reaches the results table, and it has run on real AutoDock-GPU, AutoDock Vina (CPU), Vina-GPU and GNINA output (Vina-GPU on one small molecule); (3) the route chunks have 0.9 KB of budget left (the bond-roles overlay took 1.4 KB; its geometry is kept out of the always-loaded shell on purpose, the size gate caught the first version pulling the palette in); (4) the pilot-sample default, the flexibility mode and the rigid acknowledgement are deliberately not on the pattern
(the server states no default for the first; the other two must never reset silently).

## 10. Merging with the v0.2.2 line (2026-11-21)

While the redesign was being built, `main` moved 26 commits (tags v0.1.0 to v0.2.2): the pose alignment of Boltz-2 and DynamicBind in the receptor frame, built-in pose plausibility
telemetry, the cross-engine interaction fingerprint, RRF and Pareto consensus, medicinal-chemistry efficiency and chemotype clusters, the compare modes, new export targets, AlphaFold intake,
the pocket profile, and the release, updater and CI machinery. The redesign branch and `main` were merged (39 conflicted files, about 115 hunks). The rule was: **keep both sides' behaviour**,
take the side that does a thing more completely when they overlap, and put the redesign's identity (panels, legends, the page title face) on every page that main added or changed.
Their pass of a code formatter over several files made many hunks pure formatting; those were resolved by normalising both sides with the same formatter and checking that every line main
really added is still present (`audit_theirs`: 0 lost lines in 16 files; the lines absent are the intended ones: my charts, my classes, my row selection).

| Area | Decision |
|---|---|
| 3D viewer | **The WebGL viewer stays; main's changes to the old SVG viewer are superseded** (zoom, pocket focus, hover, box faces: all in the new one). Ported from main: the **induced-fit protein** a Boltz-2 or DynamicBind pose brings (a thin dashed trace in its own ink, never sticks, legend entry and a sentence in the text twin); the **docking box on the pose page** (an outline there, so the pocket sticks are chosen around the molecule, not around everything inside the box, and the camera frames the molecule). |
| Results | My score landscape and scatter on the one aggregates shape; main's chemotype shortlist, LE sorting, enrichment curve and `j`, `k`, Enter row keys. A row picked from a chart is `data-selected`; the row under the keys is `data-cursor`. |
| Live run | Main's five-stage strip and live top hits, **and** my funnel with its counts in words and numerals (main's bar says docked, failed and skipped by colour and tooltip only, which the interface's own rule L12 does not allow on its own). |
| Consensus | Main's RRF, Pareto badges and live preview, with my engine-agreement charts and row selection. Oriented ranks (a higher-is-better engine against a lower-is-better one) are main's fix, now in the single aggregates shape; `kendall_tau` kept. |
| Home, top bar, compare, export, targets, pocket | Main's workflow strip, theme switch, compare modes (screens and engines), AlphaFold accessions, pocket profile and Refit button, in the redesign's identity. |
| Aggregates contract | One shape (API_CONTRACT 8.10). The one test of main that asserted the old two-dictionary shape (`tests/test_consensus.py`) asserts the same facts on the contract's shape. |
| Two plausibility checks | Main's quick built-in checks (in the pose table) and the published PoseBusters checks (the `Physical checks` tab) coexist: different depth, different cost, both labelled for what they are. |
| Budgets | The sum of all route chunks (162 KB gzip after the merge) is not something a person downloads and grew with every feature; the gate now measures the heaviest page (`scripts/check-route-weight.mjs`, limit 150 KB, measured 138.7 KB, the pocket step). First-paint JS 230 of 260 KB; the 3D layer 28.5 of 30 KB. |

Verification of the merge: backend 559 passed, 12 skipped (opt-in external data); web check green (106 test files, 1,126 tests, lint, contrast, palette, glyphs, licences, budgets);
browser 281 passed, 25 skipped, 0 failed across the everyday, reduced-motion, forced-colours, light and gallery projects. The README screenshots are regenerated from the merged
interface by `npm run readme-shots` (nine now: the three main added are part of the script).


## 11. Vina-GPU, run for the first time on this host (2026-11-21)

The component's own note said Vina-GPU could not use the GPU in WSL2 (the NVIDIA driver there has CUDA but no OpenCL), and the engine had never run. It now has, on this host's NVIDIA GeForce
RTX 5070 Laptop GPU, with what the run found fixed. The installer was pointed at a scratch prefix (never `~/.ligandry`); everything below is in `ligandry/components/vina-gpu.toml`,
`ligandry/components/patches/` and `ligandry/engines/vina_gpu.py`, held by tests on the real output (`tests/data/vina_gpu_benznidazole_out.README.md`).

| Found by running it | What was wrong | Fixed |
|---|---|---|
| The installer's own check failed: `E_LIB_MISSING`, `libboost_program_options.so.1.84.0` | The program was linked against Boost's shared libraries with no rpath to them, so it could not start | `-Wl,-rpath` to Boost's `stage/lib` in the compile step |
| `Cannot find any NVIDIA platform` | The program accepts an OpenCL platform only if its name says NVIDIA, AMD or Intel; there was no OpenCL here at all | The component adds **PoCL** (conda-forge `pocl`: CPU and CUDA backends) and NVIDIA's `libdevice` (`cuda-nvcc-tools`) to its environment when the host has an NVIDIA card and no OpenCL; PoCL lists the card as a GPU device |
| Still `Cannot find any platform` | PoCL's platform is "Portable Computing Language" | A small source patch: with no vendor macro, fall back to the first platform that has a GPU-type device (a platform it knows by name is chosen as before) |
| `Failed to build program executable`, then `CUDA_ERROR_INVALID_VALUE` at the first launch | PoCL's CUDA backend needs `libdevice` (`POCL_CUDA_TOOLKIT_PATH`), and it copies `__constant` kernel arguments into CUDA's 64 KiB constant memory, while Vina-GPU's tables are larger | The kernels pass those read-only tables as `__global const` (second patch, applied only with PoCL); NVIDIA's own OpenCL does not need it |
| The adapter looked for `<run folder>/<ligand>_out.pdbqt` | `--output_directory` is for virtual screening only: with one ligand the program writes next to the input file, in the folder of the prepared molecules | The command names its output (`--out`) |
| Kernel sources and binaries | The program reads `./OpenCL` and saves `Kernel1_Opt.bin` in its working directory, so parallel jobs would overwrite each other's | Each job runs in its own folder with a link to the kernels; PoCL's kernel cache is inside the prefix (`POCL_CACHE_DIR`) |
| The engine card would say `Vina-GPU needs OpenCL` | The rule read the host's OpenCL only | An engine whose component carries its own runtime (`Engine.brings_opencl`) is not blocked |
| The install into the real prefix stopped at `E_SUDO_NEEDED` (`sudo apt-get install ocl-icd-libopencl1`) | The manifest asked for a system `libOpenCL.so.1` that the program does not use: it is linked against the loader of its own environment (conda-forge `ocl-icd`, the first install step) and finds it through its rpath. This host has never had a system loader (no OpenCL package in its `apt` history), `ldd` with no `LD_LIBRARY_PATH` resolves it to the environment, and every run above used it | The manifest no longer asks for it (`needs_libs` and `apt` removed); a test covers the manifest and the plan on a host with no loader, and fails on the old manifest |

Result: nine modes for benznidazole in 3 s after a first run of 6 to 13 s that compiles the two kernels for the card, scores to one decimal (best -4.8 kcal/mol), byte-identical output from two
builds with the same seed. **Vina-GPU keeps the Meeko `REMARK` lines and writes the atoms in the order of the file it was given**, so the pose converts, the audit's free bonds are placed on it
(equal to the BRANCH bonds), and the measured frozen-bond check (5.10) holds its frozen bonds to 0.09 degrees. **Not shown:** NVIDIA's own OpenCL runtime (there is none under WSL2), any timing
on a real screen, the variants QuickVina2-GPU and QuickVina-W-GPU, and the engine's limits; the card's other claims stay `Not verified`, and the one install was measured at 2.8 GB on disk.

**Installed into the real prefix (2026-11-22)**, with the owner's go-ahead: `ligandry --prefix ~/.ligandry install --with vina-gpu -y` run from this repository (the dry run planned `vina-gpu` alone, `core`
already installed, 388 MB to download and 2.8 GB on disk), 3 min 36 s, `vina-gpu ready (AutoDockVina-GPU 2.1)`; `ligandry status` and `ligandry doctor` list it and its engine check as ok, and the opt-in campaign
of `tests/test_e2e_real.py` passes against that prefix (`LIGANDRY_TEST_PREFIX=~/.ligandry`, 13 s). **The installed app is another matter:** the launcher environment of that prefix still runs the released v0.2.2
code (the old adapter and the old engine card, which says `VG-NO-OPENCL`), so the app shows Vina-GPU as blocked until a release carrying this change reaches it with `ligandry update`, or the app is run from
this repository with the web interface built.
