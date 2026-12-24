# Charts, gauges and sparklines: build notes (2026-11-21)

M3 of the GUI redesign (`docs/design/GUI_REDESIGN_2026-11-21.md`): the 2D visualisations of Results, Consensus and the live screen,
in the Spectral bench identity. Everything is additive to the contracts: no endpoint changed, no export changed, no number is computed
on the page that the server owns (the live count is a sum over rows the page already holds, and says "about" when it is only a sum of bins).

## What exists now

| Piece | File | What it is |
|---|---|---|
| `ScoreLandscape` | `shared/charts/ScoreLandscape.tsx` (+ `landscapeModel.ts`, `histogram.ts`, `scales.ts`, `layout.ts`) | The score distribution, **one lane per engine** (every engine has its own scale: one axis, never dual). Real width (ResizeObserver), units and "lower is better" on every lane, the control as a labelled line with its seed band, bars that grow and morph (transform only), a tooltip with every number and unit. The **first lane filters the table** |
| The brush | same | Drag across the lane, click a bin, or move the two handles. The handles are `role="slider"` (arrow keys one bin, Shift or Page keys five, Home and End the ends, Escape clears); the typed Min and Max fields (with the unit, steppers and an inline `Min is above Max` with a `Swap them` fix) are the accessible twin and follow every gesture. A **live line** says `38 of 128 molecules · −9.0 to −6.5 kcal/mol` while dragging, typing or nudging (exact when the page holds every row, `About` when it only has bins); a screen reader hears it after a pause. A reset puts the full range back. Ends at the edge of the data are stored open, so the URL stays clean |
| `Scatter`, `ScatterChart` | `Scatter.tsx`, `ScatterChart.tsx`, `scatterModel.ts` | One engine against two named axes, units in the titles, a 24 px target around every dot whatever its size, crosshair and tooltip with every number, identity line or reference slope, a pick the page follows, arrow-key walking (a `listbox` with `aria-activedescendant`), a density grid above 1,500 dots |
| `EngineAgreement` | `EngineAgreement.tsx` | The Spearman matrix (value in every cell, blue arm = agreement, warm arm = disagreement, never colour alone; a cell picks the pair), the agreement scatter of that pair (neutral dots, whole-number rank axes, identity line) and the overlap of every engine's best N, each in a `ChartFrame` with its table twin |
| `Funnel`, `Sparkline` | `Funnel.tsx`, `Sparkline.tsx` | The live screen's funnel (counted tiles with `AnimatedNumber` + one proportional bar made of layers scaled from the left) and the last minute of an engine's speed (glides one step per sample, at most four a second; draws nothing for fewer than two samples) |
| `ChartFrame` | `ChartFrame.tsx` | Title in the display face, summary sentence, legend slot, an inset well with reticle corners, a status slot (the live count), the table twin, the controls |
| Data | `shared/charts/aggregates.ts` | `resultAggregatesQuery` (asks for `charts=distribution,size,agreement,matrix,overlap&top_n=20`) and a strict parser for the one shape of `GET /api/runs/{id}/results/aggregates` (API_CONTRACT 8.10, below) |
| Pages | `features/results`, `features/consensus`, `features/run` | Results: the landscape, **score against free bonds** (the server's `size` dots for the main-rank engine, the reference slope through their centroid with the basis it rests on) whose pick marks the table row and scrolls it into view; unit and direction in the table headers. Consensus: the three agreement charts, the pick marks the ranking row. Run: the funnel and the engine lanes (big counts, rate, ETA with its evidence chip, sparkline) |

## Decisions

- **Custom SVG, not ECharts.** ECharts is installed but nothing imports it, and the spec's own budget for it (about 230 KB gzip) would blow the route budget. The charts are pure SVG at their real pixel width (no scaled `viewBox`, so type stays 12 px), laid out by small pure modules that are unit-tested. The shared chunk is **14.9 KB gzip** (`charts-*.js`, loaded by the three routes; a budget line of 25 KB is in `.size-limit.json`). UX_SPEC 6.3 and 8.10 still say "ECharts"; they should say "token-styled SVG".
- **Lanes, not an overlay.** AutoDock-GPU is kcal/mol, lower is better; GNINA's CNNaffinity is unitless, higher is better. They cannot share an axis. A 2 px gap separates adjacent bars inside a lane; the engine's colour is always paired with its marker shape and name in the lane header.
- **The brush filters one score, the table's main rank column.** Other lanes are read-only context. A brush on any other engine would need a per-engine filter in the URL; the page has one `score` filter.
- **Only `transform` and `opacity` animate** (UX_SPEC 8.8). Bars are full-height rects scaled from their baseline; the selection is a translated and scaled rect; the funnel is layers scaled from the left; dots move with `translate`. Each is at most 400 ms. Under reduced motion (system or Settings) bars and dots appear at their final size, the sparkline does not glide, and the changed-value wash becomes the static underline (`useChangeFlash`).
- **Forced colours and print**: every bar is two rects, a colour one (`forced-colors:hidden print:hidden`) and a hatch one (`forced-colors:block print:block`, a different angle per engine). The Patterns setting shows the hatch over the colour.
- **A chart the server did not send does not exist.** A histogram whose edges do not match its counts is dropped; a matrix that is not square (or whose counts are not) is dropped; points that are not pairs of numbers drop that engine's chart; a slope without its basis is not shown (L3); points above the row cap arrive as `bins2d`, which the page says it does not draw. Nothing is repaired or invented. **Names make a dot a molecule**: `names` is parallel to the points, and a pick (a dot to its table or ranking row) works only when it lines up with them. A server that sends none gets a plain sentence under the chart (`The server sent no molecule names with the dots...`), a read-only picture (hover and arrow keys still read the numbers) and no pick; the overlap table then says it has counts and no names.

## The one aggregates shape (API_CONTRACT 8.10)

`GET /api/runs/{id}/results/aggregates?charts=distribution,size,agreement,matrix,overlap&top_n=20` (sections not listed are omitted; an unknown name is 422 `E_CHARTS`; `bins` 2 to 200, default 30):

| Section | Per | What the charts take from it |
|---|---|---|
| `distribution` | engine | `edges`, `counts`, `n`, `unit`, `direction`, `control`, `control_band`: one landscape lane each (unit and direction from the server, not guessed) |
| `size` | engine | `points` `[free bonds, score]` with parallel `names`, or `bins2d`; `slope_per_bond {value, basis}`: score against free bonds and its reference line |
| `agreement` | pair | `x`, `y`, `n`, `spearman`, `rank_points` with parallel `names`, or `bins2d`: the agreement scatter and the figure beside its title |
| `matrix` | run | `engines`, `spearman` (full, symmetric, diagonal 1), `n`: the Spearman matrix |
| `overlap` | run | `n` (the `top_n` used), `sets` (engine ids sorted and joined with `&` -> molecules in exactly that combination of the best lists), `members` (the same keys, the names): the overlap bars and their table |

`profile` and `stability` are reserved (empty and null today) and not requested.

## Keyboard map

| Where | Keys |
|---|---|
| Range start / Range end (sliders) | `←` `↓` one bin down, `→` `↑` one bin up, `Shift` or `PgUp` `PgDn` five, `Home` `End` the ends, `Esc` clears the range |
| Scatter (listbox) | arrows walk to the nearest dot in that direction, `Home` `End` the leftmost and rightmost, `Enter` or `Space` picks (again to clear), `Esc` clears |
| Matrix | each off-diagonal cell is a button (`aria-pressed` for the shown pair) |

## Findings for the owner (outside this milestone's files)

- `NumberField` (shared/ui) re-seeds its text during render; in a development build (React renders twice) it can miss an outside change. The landscape works around it by re-keying the two fields after a brush, key or reset (to be removed once `NumberField` is fixed); production is unaffected.
- Axe `target-size` at 390 px: the top bar's breadcrumb link ("Screens") is 5.8 px wide there.
- `Figure`'s screen-reader span is `position: absolute` with no positioned ancestor inside the results table, so it escaped the table's scroll box and made the whole page scroll sideways on a phone. The table region is now `relative` (`ResultsPage.tsx`).
- HT14 (no transform animation under reduced motion) failed twice in a run of many parallel browsers on a `div.panel` and passes alone; it looks load-sensitive, not a regression of this work.

## Verification (2026-11-21, after the single aggregates shape)

- `npx vitest run src/shared/charts src/features/results src/features/consensus`: 8 files, 76 tests (arithmetic; the parser on the contract's shape, on malformed input and on the **recorded output of the real Python service**; the request it makes; landscape interactions; scatter; agreement with and without names; funnel and sparkline; the page flows: a typed range filters the table, a pick marks its row, no names means no pick, 2D bins are said to be bins).
- The recorded service output lives in `shared/charts/fixtures/` (`service.json`, `service-binned.json`) and is written by `docs/design/charts/make_service_fixtures.py` from the table of `tests/test_aggregates.py`; re-run it when the service's shape changes.
- `e2e/specs/results/charts.spec.ts`: 15 tests (14 run, 1 skips outside the forced-colours project by design) across `mock`, `mock-reduced-motion` and `mock-forced-colors`, and the other `e2e/specs/results` specs: 17 pass. They cover a real drag, the live count, keyboard handles, the request's `charts=` and `top_n=`, 390 px without sideways scroll, a server that sends no names (Results and Consensus), axe on Results, Consensus and the live screen, and no transform animation under reduced motion.
- Gallery: `ScoreLandscape`, `Scatter`, `EngineAgreement` (with and without names), `Funnel`, `Sparkline`; the gallery axe test passes in all four theme and density combinations (one run in five lost its page to a dev-server reload and passed on the rerun). The visual baselines (`@visual`) need regenerating with the rest of the redesign.
- Screenshots (dark and light; 1440, 820 and 390 px wide) of the results, consensus and run pages, and Results and Consensus fed with the real service document, were read and corrected until they held up. The real service's 30 equal-width bins have uneven edges, so bin edges read with two decimals (three below 0.02 wide); it also describes GNINA's score as kcal/mol, lower is better, and the lane says what the server says.

## The instrument look (23 December 2026)

- **A bar is its colour, solid.** The histogram bars of the score landscape had a gradient from the engine's colour to 55% of it; data is not shaded, so each bar is the engine's colour with a lit top edge (a 1.5 px white line at 42% that keeps its width while the bar grows, `vector-effect: non-scaling-stroke`). Forced colours and print keep their hatch.
- **The rank concordance of COMPARE is the shared `Scatter`** (it was a 148-unit-high SVG of its own, a few dots in a small corner): rank axes with whole-number ticks, the line y = x, a tooltip with every number, the pick that stays and the arrow keys. The dots are neutral ink (they are the molecules of two runs, not an engine); the ring of a dot is the colour of the well it lies in.
- **The pocket map is laid out from the files** (`features/molecule/pocketGeometry.ts`): see VIEWER_NOTES, "Contacts, the shared stage and the pocket map".
- The well of every chart, the groove of every lane, the rods of every fill and the keys of every control take their light from the one lamp of UX_SPEC 8.1; nothing in a chart is lit differently.

