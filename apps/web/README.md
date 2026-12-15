# `apps/web`: the Ligandry interface

The interface described by `docs/UX_SPEC.md`, built against the contract in `docs/API_CONTRACT.md`. It builds into
`ligandry/web/`, which the Python package serves, so the machine that runs Ligandry needs no Node.

Both documents are binding. Where this README and the specification differ, the specification wins.

## Start here

```bash
npm ci                     # the lock file is committed; use ci, not install
npm run gen                # messages, tokens, route tree, API types, licence list (every build runs it)
npm run dev:fake           # Vite on 127.0.0.1:5173 with the fake API on 8001 behind /api
# the real server instead: `ligandry open` in another terminal, then
npm run dev                # Vite proxies /api to 127.0.0.1:8000
```

| Address | What |
|---|---|
| <http://127.0.0.1:5173/> | the interface |
| <http://127.0.0.1:5173/__gallery> | every component of UX_SPEC 8.13 in all its states, both themes, both densities (`gallery/README.md`) |
| <http://127.0.0.1:8001/api/health> | the fake API (`fake-api/README.md`) |
| <http://127.0.0.1:8001/__fake/state> | which simulated machine, scenario and faults the fake API is in |

`npm run fake-api` starts the fake API alone; `node fake-api/server.mjs --static ../../ligandry/web` also serves the
built page, which is what Playwright drives.

## The checks

```bash
npm run check          # what CI runs: generate + typecheck + lint + stylelint + unit + build + size + contrast + palette + glyphs + licences
npm run test           # Vitest: units, the catalogue, the lint-rule fixtures, the static honesty scans HT02 and HT16
npm run test:e2e:all   # Playwright: smoke, honesty HT13 and HT14, axe, the gallery
npm run test:e2e:visual   # the baselines of 13.5; the first run writes them, then they are reviewed before they are committed
```

| Layer | Command | What it proves |
|---|---|---|
| Unit and component | `npm run test` | formatters and units (8.11), the keyboard map (2.7), URL state (2.4), the message catalogue (9.4), **every custom lint rule fires on its fixture** (10.4), and the static honesty scans: HT02 (`-xr` and the other single-module patterns), HT16 (catalogue ids, the generated copy, the font cmap) |
| End to end against the fake API | `npm run test:e2e:all` | Home rules 1 to 8 (AC-HOME-01 to 04), the palette and the keyboard map, theme and density persistence, the route map of 2.3, the not-signed-in and offline states, axe on the M0 routes in both themes and densities, HT13 (no third-party request on any route), HT14 (no transform animation under reduced motion) |
| Visual | `npm run test:e2e:visual` | one screenshot per component x state x theme x density from `/__gallery` (13.5). 140 cells per theme and density today |
| Real server | `npx playwright test --project real-temp` | the same journeys against `ligandry serve` with a temporary `LIGANDRY_HOME` (tagged `@real`) |

Playwright starts both servers it needs (the fake API on 8001 and, for the gallery and visual projects, the dev server
on 5173). `LIGANDRY_NO_WEBSERVER=1` turns that off when you already have them running.

## How the interface is laid out

```
src/
  main.tsx                 mounts the app
  routes/                  one tiny file per route of UX_SPEC 2.3; each imports one feature Page    [W1]
  app/                     providers, the shell (Rail, TopBar, StatusStrip, MarginRail, Inspector,
                           RunBanner), route error boundaries, the notices centre, the palette,
                           the keyboard map, the session bootstrap                                  [W1]
  features/<screen>/       one folder per screen; a feature never imports another feature
  entities/                framework-free domain code: no React, no scientific threshold
  shared/ui/               the design system of 8.13, exported through one index.ts                 [W2]
  shared/{api,lib,shell,theme}/   the client and the stores every feature may use             [W9, W2, W1]
  styles/                  generated tokens, fonts, base and forced-colours stylesheets             [W2]
gallery/                   /__gallery: every component, every state                                 [W2]
fake-api/                  a dependency-free Node server for every P0 endpoint                      [W9]
e2e/                       Playwright helpers, the host fixtures HF01..HF14, the specs               [W10]
test/                      Vitest setup, the lint-rule fixtures, the static honesty scans      [W9, W10]
messages/                  a generated copy of ligandry/messages/*.json: never edited by hand        [W9]
tokens/, public/, scripts/ the token source, the fonts and the generators                           [W2]
```

### Who owns what (UX_SPEC 10.3)

| Stream | Owns | Public surface other streams use |
|---|---|---|
| **W1** platform and shell | `app/`, `routes/`, `features/home\|examples\|screens-list\|settings`, `ligandry/messages/ui.json` | the `app` providers; `shared/shell` (stores, slots, capability flags, the fix runner) |
| **W2** design system | `shared/ui`, `shared/theme`, `shared/lib/{format,a11y,keyboard}`, `styles/`, `tokens/`, `public/`, `gallery/` | everything `shared/ui/index.ts` exports |
| **W3** setup, engines, doctor | `features/setup\|engines-manager\|doctor`, `shared/system`, `ligandry/messages/install.json`, `engines.json` | `SystemStepCard`, `CommandPreview`, `LogViewer` |
| **W4** target and molecule intake | `features/screens-new/target\|molecules`, `features/targets\|molecule-sets` | their Pages |
| **W5** pocket and 3D | `features/screens-new/pocket`, `shared/viewer` | `ViewerShell`, `BoxEditor`, `PoseOverlayControls` |
| **W6** plan, engines, review | `features/screens-new/overview\|engines\|review`, `shared/plan`, `shared/form`, `ligandry/messages/plan.json` | `usePlan`, `useDraft`, `Sentence`, `DecisionCard`, `SchemaForm`, `PriceTag`, `WhyNot` |
| **W7** flexibility | `features/flexibility`, `shared/chem`, `ligandry/messages/flex.json` | `MoleculeDrawing`, `BondList`, `FlexBadge`, `FreezeAssistant`, `RigidAcknowledgement` |
| **W8** run and results | `features/run\|results\|molecule\|consensus\|compare\|record\|export`, `shared/data`, `shared/charts`, `ligandry/messages/results.json` | `DataGrid`, `ChartFrame`, `ScoreCell`, `PoseList` |
| **W9** API contract and mocks | `packages/api-client`, `shared/api`, `shared/lib/{url-state,storage}`, `entities/*` types, `fake-api/`, `test/`, `ligandry/messages/errors.json`, `scripts/gen-messages.mjs`, `placeholder/` | the generated client and the event reducers |
| **W10** QA and infrastructure | `e2e/`, the host fixtures, CI, the lint rules, the visual, a11y and performance pipelines | the test commands above |

A directory has exactly one owner. Cross-stream needs go in `INTEGRATION_NOTES.md` under your stream's heading
(append only); contract changes go to the owner with a line in `docs/CONTRACTS_CHANGELOG.md`.

## The rules the code is held to

These are the ones that break a build, not advice:

1. **No rules in the page** (L2). No limit, threshold, estimate or default lives in a component: render what the
   server sent. `ligandry/no-magic-limits` fails on a literal used as a limit.
2. **Every user-visible string comes from the catalogue** (9.4) through `copy('domain.id.field')`, and
   `ligandry/copy-id-exists` fails on an id that is not there. The one source is `ligandry/messages/*.json`;
   `apps/web/messages/` is a generated, byte-identical copy (`npm run gen:messages`) and is never edited by hand.
   To add copy, append to the Python-side file your stream owns and regenerate.
   Only `ui` and `errors` ship in the first paint; the other domains load with the routes that use them (the build
   attaches them to each module that mentions one of their ids, `vite/message-domains.ts`). Shared building blocks that
   load at first paint may use only those two; `test/message-domains.test.ts` says which file does not. A small part
   that needs a few words of a big domain says which section it reads (`@copy-sections: plan.notice`) and gets only
   those words, which keeps the weight of a page down (9.2); the same test checks that it reads nothing else of that
   domain. See `ligandry/messages/README.md`, "How the web bundle carries it".
3. **Every number is a `Figure` with a provenance basis** (8.12, L3), in one of its eight states. A blank cell is a
   bug (L6), and `ligandry/figure-requires-provenance` fails a `Figure` without a basis.
4. **Every disabled control states its reason** next to it (2.8), linked with `aria-describedby`. No dead buttons.
5. **Shape and word for every state** (L12): a colour never carries meaning alone, and `/__gallery` shows it.
6. **Only `RigidAcknowledgement` may set `mode: 'rigid'`** (U3), and `-xr`/`--rigid` appear nowhere (U4):
   `ligandry/no-rigid-assignment`, `ligandry/no-forbidden-strings` and HT02 all check it.
7. **Keyboard everywhere, reduced-motion twins, tokens only**: `jsx-a11y` plus the axe runs, HT14, and
   `no-raw-hex` with stylelint's `color-no-hex`.
8. **Layering** (10.4): `features` never import `features`; `shared/*` and `features/*` expose their `index.ts` only
   (`ligandry/no-deep-imports`, `eslint-plugin-boundaries`).

## Definition of done for a screen (UX_SPEC 10.3 rule 7)

A screen is done when **all** of this holds:

1. Its acceptance criteria pass, and each test title names the `AC-*` id it proves.
2. Every new component has a `/__gallery` entry with **all** its states, and the visual baselines were reviewed.
3. `npm run check` passes, and so do the Playwright projects your screen touches.
4. axe reports no serious or critical violation in dark and light, comfortable and compact, and under forced colours.
5. It works with the keyboard only, and every moving part has its reduced-motion twin.
6. Every message it can show exists in `ligandry/messages/*.json` and is covered by the catalogue test.
7. Nothing in it decides a scientific question the server owns, and every number opens its provenance.
8. The capability flag it sits behind is real: with the flag false the control is visible, disabled and explains why.

## What M0 left for the streams that come next

`INTEGRATION_NOTES.md` is the list. The short version: every route of 2.3 exists and renders a labelled placeholder
for the screens that are not built yet, so no route moves when a feature lands; the fake API answers every P0
endpoint so no screen waits for Python; and `PINS.md` records what the probe build measured.

## Viewer performance

The renderer benchmark measures a small helix, a synthetic protein and the bundled TR receptor at 640 × 400, 1440 × 900 and 1920 × 1080. Use the same browser, power mode and refresh rate for every pair. Close other GPU workloads and keep the tab visible. From `apps/web`, start `npm run fake-api` and `npm run dev:fake` in separate terminals. Install Chromium with Playwright if needed.

```bash
export LIGANDRY_DEV_ORIGIN=http://127.0.0.1:5173
export LIGANDRY_FRAMES=120
export LIGANDRY_POWER=high-performance
node scripts/benchmark-viewer.mjs > sync.json
LIGANDRY_PACED=1 node scripts/benchmark-viewer.mjs > paced.json
```

For the Linux NVIDIA measurements we set `LIGANDRY_ANGLE=vulkan` and `LIGANDRY_CHROMIUM` to the installed Playwright Chromium executable. Omit the ANGLE override to use the platform default. Repeat with `LIGANDRY_POWER=low-power` on a machine with an integrated GPU. Inspect `info.renderer` and `info.software` in each output. A power preference alone cannot identify the physical device.

The first command times the draw and a one-pixel synchronized readback. Its reciprocal is throughput and cannot establish display cadence. The second attaches the canvas over the app in a 1920 × 1080 viewport and measures animation-frame timestamps after warmup. Read `cadence.rafHz`, `cadence.intervalP95Ms` and the raw intervals. In this mode `p95Ms` describes CPU submission. Hardware tests use 12 warmup draws. Confirm the application itself by orbiting a loaded pose, releasing the pointer and observing that the stage's `data-frame` counter stops increasing. Check idle power separately on the device.
