# Integration notes

Cross-stream needs, append only, one heading per stream (UX_SPEC 10.3). A note belongs here when it asks another
stream for something, or when it records a decision another stream has to know. Nothing here changes a contract: that
goes to the owner of the contract with a line in `docs/CONTRACTS_CHANGELOG.md`.

Written during milestone M0 by the stream that finished it (W1 + W2 + W9 + W10).

## W1 (platform and shell)

- **Every route of 2.3 exists.** `src/routes/` has one file per route, each importing one feature `Page`. The screens
  that are not built yet render `ScreenPlaceholder` from `shared/ui`, which prints the screen id, the route, the
  milestone and the owning stream. **Replace the Page inside your feature folder; do not touch `routes/`** (10.3
  rule 3). The placeholder files were created by M0 so the route map is complete and testable:
  `features/setup` (W3, 6 pages), `features/engines-manager` (W3, 2), `features/doctor` (W3),
  `features/screens-new/{overview,engines,review}` (W6), `features/screens-new/{target,molecules}` (W4),
  `features/screens-new/pocket` (W5), `features/flexibility` (W7), `features/run` (W8, 2),
  `features/{results,molecule,consensus,export,compare}` (W8), `features/record` (W8, 2),
  `features/{targets,molecule-sets}` (W4, 2 each).
- **`/setup` has no layout route yet.** The six SETUP screens are children of the root, outside the shell, which is
  what 2.3 asks for. The common frame of 3.6 (the five-step header, the margin notes, the `Equivalent command`
  footer) is W3's: add `src/routes/setup.tsx` as a layout route when you build it, and the deep links keep working.
- **The shell slots are the contract between a page and the chrome** (`shared/shell`): `useBreadcrumb`,
  `useMarginNotes`, `useInspector`, `useRunBanner`, `usePrimaryAction` (what `Ctrl+Enter` runs), `useSearchFocus`
  (what `/` focuses) and `usePageShortcut`. A feature never imports `app/`.
- **`useFixRunner()` runs a `Fix` of contract 1.2** (navigate, link, command, install, recheck, retry) and takes an
  `onApply` callback for the `apply` kind, because only the owning feature can patch a draft. The notices centre and
  Home both use it; W3 and W6 should use it rather than writing their own.
- **The keyboard map of 2.7 is complete except the page-scoped keys.** Registered globally: `Ctrl+K`, `?`,
  `g h/s/e/d`, `[`, `]`, `m`, `/`, `Ctrl+Enter`, `n`. Still to register, by the stream that owns the page:
  `Alt+Left`/`Alt+Right` (previous and next step, W6 for the wizard and W3 for Setup), `Ctrl+S` (save the draft now,
  W6), `Ctrl+Z`/`Ctrl+Shift+Z` (undo and redo in the box editor, W5, and in the freeze assistant, W7). Use
  `usePageShortcut` so the key appears in the `?` sheet and the palette.
- **The Needs-you count and the install pill are top-bar elements that need live data.** They poll `GET /api/status`
  (5 s visible, 30 s hidden, 2 s during an install) and `GET /api/install/current`. The Status Strip renders only in
  the Workbench layout, as 2.2 says.
- **A decision for the designer to confirm:** at 360 px the top bar drops the wide palette trigger for its icon twin,
  and the GPU chip is hidden below 1024 px. Everything the chips carry is also on Home and in the bell, so nothing is
  only there, but the phone layout of the top bar is not drawn in 2.2 and wants a review.
- **Home renders the server's rule.** `GET /api/home` sends `rule_id`, the card's title and body, and the fixes; the
  page adds layout only (AC-HOME-03). If a rule needs a new card shape, it is a contract change, not a page change.
- **Settings writes through `shared/shell`'s `useAppearanceWriter`** (local first for the next first paint, then
  `PUT /api/settings`, which is the record). The Policies section is read-only for now: the editor is W6's (M4), and
  the section already lists the classes and the "no default policy" sentence.
- **Settings, Advanced "Reset snoozed notices" is disabled with its reason** (the button reads `Reset hints`,
  `ui.settings.advanced.reset_hints`): the server now keeps the snoozes (`SnoozeStore` in `ligandry/api/home.py`,
  `<data>/notices.json`) and `POST /api/home/attention/{id}/snooze` writes them, but that route takes only `days: 7`
  (`days: 0` cannot clear one) and nothing empties the file. A reset is one more route that clears `SnoozeStore` (for
  one notice or for all of them); W1 enables the button when it exists.

## W2 (design system)

- **`shared/ui/index.ts` is the whole public surface**; `ligandry/no-deep-imports` enforces it. `shared/theme` now has
  an `index.ts` too, because `shared/ui` imported `theme/tokens` directly (the generated constants for ECharts and
  Mol\* are re-exported from there).
- **`/__gallery` has 43 components and 140 cells**, each addressable as
  `/__gallery?entry=<id>&state=<state>&theme=<dark|light>&density=<comfortable|compact>&motion=reduce`, and every cell
  carries `data-gallery-cell="<entry>/<state>"`. The page also publishes `window.__ligandryGallery`, which the specs
  read instead of importing the registry. **A component without a gallery entry is not done.**
- **Still missing from the gallery, by stream:** `MarginNote`, `NoticeRow`, `InstallPill`, `RunBanner`, `StatusStrip`,
  `Rail`, `TopBar`, `CommandPalette` (W1: they need the router and live queries, so they are covered by the page
  matrix of 13.5 instead); `Sentence`, `DecisionCard`, `DecisionInbox`, `PriceTag`, `WhyNot` (W6); `FlexHeadline`,
  `MoleculeDrawing`, `BondList`, `FreezeAssistant`, `RigidAcknowledgement`, `FlexBadge` (W7); `DataGrid`,
  `ColumnMenu`, `FilterBar`, `FilterChip`, `RangeFilter`, `ScoreCell`, `RangeBar`, `PoseList` and every chart (W8);
  `PreflightRow`, `SystemStepCard`, `InstallStepRow`, `CommandPreview`, `LogViewer`, `ComponentCard`, `DeviceCard`,
  `StorageBar`, `SupportReportPreview` (W3); `BoxFields`, `BoxEditor`, `PocketList`, `ViewerShell`,
  `PoseOverlayControls` (W5).
- **Two findings from the M0 accessibility runs are now rules, not notes** (both are in `PINS.md` with the pin they
  belong to): a close control inside an overlay is a labelled `Button`, never an `IconButton`, because a tooltip
  inside a dialog eats the first `Escape`; and a responsive `hidden` class cannot override a component's own
  `inline-flex`, so the switch goes on a wrapper.
- **The hidden file input of `FileDrop` carries its own `aria-label` and `tabIndex={-1}`**: axe reported it as an
  unlabelled form element, and the button twin is the keyboard path.
- **The shell bundle is at 251.57 kB gzip of the 260 kB budget (9.2), and `shared/ui` is 160.8 kB of it.** The barrel
  is eager because every route imports from it. W2 owns the split (a lazily loaded group for the data-page components,
  or a `manualChunks` rule); W8 should not land `DataGrid` and the charts before it exists, or the budget breaks.
  `PINS.md` has the measured breakdown.
- **The visual baselines are not committed yet.** `npm run test:e2e:visual` writes 140 images per theme and density
  (about 1.1 MB per set, 1.5 min per set on this host). 13.5 asks for a review by W2 and the designer before they
  land; M0 proved the pipeline (write, then a second run passes against them) and then removed the images.

## W9 (API contract and mocks)

- **The fake API answers every P0 endpoint** (`fake-api/README.md`). Three selectors, usable as a query string on any
  request and then kept in cookies: `host=HF01..HF14`, `state=<scenario>`, `fault=<a,b>`. Scenarios decide which Home
  rule the server answers with, which engines are ready and which screens and drafts exist.
- **The host fixtures are the one source for a simulated machine**: `e2e/fixtures/hosts/HF01..HF14.json` hold a
  `SystemInfo` document plus per-check preflight overrides, and the fake API reads those files. **B2 should read the
  same files from `ligandry/_testing/` for `ligandry serve --simulate-host`** so the wizard sees identical facts in
  both worlds (3.12, SEC-9: the module stays out of the wheel).
- **`fixed_shape_mode` is false in the fake API and stays false** until the audit worker ships (FX-2). The fake API
  never offers a rigid path; the rigid PDBQT of the rehearsal set is a Decision, not a mode.
- **Shapes to keep an eye on when the Python side lands**, because the fake API follows the contract and the current
  server does not yet: `POST /api/session` answers **201**; `GET /api/runs/{id}.counts` carries `skipped`; `Notice`
  has both `id` and `code`; an unknown engine id is **404 `E_NOT_FOUND``; `POST /api/runs` answers **409
  `DECISIONS_OPEN`** while a required Decision is open and **409 `PLAN_STALE`** for a stale plan; a draft `PATCH`
  with a wrong `If-Match` answers **412** with the current document under `current`.
- **`POST /api/network/test` has no response model in the committed contract.** The Settings page reads only
  `hosts[].{host,ok,ms}` and shows nothing it did not receive; W9 adds the model when B2 implements the endpoint.
- **The catalogue entry type grew.** `ligandry/messages/engines.json` now holds `*.fixes` entries that are arrays of
  `{id, label, kind}`, so `CatalogueEntry` is `string | PluralForms | CatalogueFix[]` and `copyFixes(id)` reads them.
  `copy()` on such an id joins the labels, the way `AppError` builds its "what to do" line.
- **`packages/api-client/schema.d.ts` is generated from the committed `openapi.json`**, not from a running server.
  Once the Python side serves the new operations, CI must run `npm run gen:api -- --live` and fail on a diff (10.9).

## W10 (QA and infrastructure)

- **`npm run check` is the gate** and passes: generate, typecheck, lint, stylelint, 45 unit tests, the production
  build, the size budgets, contrast, palette, glyphs and licences. `.github/workflows/web.yml` runs it, then the
  Playwright projects, and uploads the report.
- **Every custom lint rule has a failing fixture** and `test/lint-rules.test.ts` proves all 11 fire (an M0 exit
  criterion). Adding a rule means adding its fixture, or that test fails.
- **The honesty suite so far:** HT02 and HT16 are static scans in `test/honesty.test.ts` (the Unit layer of 13.1);
  HT13 (no third-party request on any route) and HT14 (no transform animation under reduced motion, and the twins)
  are Playwright specs. HT01 is partly covered by the gallery's eight `Figure` cells and the fake API's result rows;
  the rest of HT01 to HT22 belong to the streams whose screens they test.
- **The installer matrix is built and CI runs it:** `e2e/install/S##-name.spec.ts` for all 48 states and five journeys
  (`journey-*.spec.ts`), with the Playwright config of its own, `e2e/install/playwright.config.ts`. `npm run
  test:e2e:install` runs it, `.github/workflows/web.yml` has an `e2e-install` job for it, and
  `test/e2e-coverage.test.ts` fails when a spec lies under no config that a workflow runs.
- **Still to build, with the stream that owns it:** the pseudo-terminal harness of 13.4 for the terminal face (W10
  with B1); the page matrix of 13.5 (every route x theme x viewport, per stream); Lighthouse CI and the performance
  suite of 13.7 (W10, M6); the keyboard-only run of the full six-step journey (W10, M4); the manual screen-reader
  pass (W10, before each release).
- **`eslint-plugin-react-hooks` is not installed**, so nothing checks effect dependencies or the rules of hooks.
  It needs a download; `PINS.md` records why it is missing and the one command and block of configuration that add it.
- **A test that needs its own server** uses `startFakeApi` from `e2e/helpers` (its own port, stoppable), which is how
  the "Ligandry is not responding" banner and the reconnect backoff of 2.9 will be tested.

## W6 (plan, engines, review: the wizard frame)

Built: `shared/plan` (the frame, the draft and Plan store, the Sentence, Decisions, notices, price tag, why-not, Policy and its
editor), `shared/form` (`SchemaForm` over `x-ligandry`), and the screens `NEW.OVERVIEW`, `NEW.ENGINES` and `NEW.REVIEW`. Specs:
`e2e/specs/plan/*.spec.ts` (mock tier, plus the `@gallery` one), their contract double `e2e/specs/plan/double.ts`, and Vitest files
beside the code. Everything below is something another stream has to do, or a decision they have to know.

**For the owners of the other steps (W4 target and molecules, W5 pocket, W7 flexibility): render inside `StepFrame`.**

- `<StepFrame step="pocket" title={copy('...')} notes={notes}>...</StepFrame>` from `shared/plan`. The frame draws the screen marker
  (`NEW.POCKET`), the stepper (never a gate), the draft name and its save status, the sticky Sentence bar, the Needs-you button, Back
  and `Continue to {next step}`, and registers `Alt+Left`, `Alt+Right`, `Ctrl+S` and `Ctrl+Enter`. A page must not draw its own
  stepper, Back or Continue. `notes` (about, noticed, unsure) goes to the margin rail; memoise it. `continueDisabledReason` and
  `onContinue` exist for the rare step that cannot continue, and say why.
- Read and edit the draft with `useDraft()`: `draft` (the server document with unsent edits laid over it, `null` until the first
  edit), `patch(change)` (a JSON merge patch, or `(draft) => change` when the edit needs the server's own defaults) and `saveNow()`.
  The first `patch` creates the draft; later ones are saved 800 ms after the last, serialised, with `If-Match`. Read the Plan with
  `usePlan()`. Never read `draftsQuery().data[0]` again: the M0 pages did, and it is wrong with two drafts.
- A Sentence slot or a notice points at `{step, field}`. Mark the control it concerns with `<div {...planField('pocket', 'box')}>`
  (`data-plan-field="pocket:box"`); the frame scrolls to it and focuses it (the first focusable part, or the one marked
  `data-plan-focus`), and falls back to the page heading when the page has no such control. The `field` names are the server's.
- Decisions: `DecisionCard`, `DecisionInbox`, `useDecisionActions()`. An option with `needs_ack: true` is never answered inline
  (U3): its button leads to `/screens/new/flexibility#rigid`. **W7: put `planField('flexibility', 'rigid')` on the
  `RigidAcknowledgement` so that this link lands on it.** Nothing in `shared/plan` sets `mode: 'rigid'` or writes an `Ack`.
- To open a particular draft link with `?draft=<id>`; without it a tab keeps the draft it is on, adopts one it has not seen (the
  Examples create one, so `navigate('/screens/new')` after `POST /api/samples/{id}/open` works), else the newest.

**W1 (shell, Settings, Home).**

- **Settings, Policies:** replace the read-only table of `features/settings` by `<PoliciesEditor />` from `shared/plan` (list, create,
  edit, delete with a consequence-naming dialog; classes and answers are the contract's; it never offers a class a Policy may not
  answer). Keep your intro paragraph (`ui.settings.policies.intro`); the editor adds the sentence of what a Policy never answers.
  The fake API has no `POST/PUT/DELETE /api/settings/policies`; `PoliciesEditor.test.tsx` covers the calls with a mocked client.
- **The margin rail's `noticed` links fail axe `target-size` (serious, WCAG 2.2) as soon as two of them stand in a list:** they are
  16 px high and 4 px apart. Give the `li > a` a `min-h-6` (or `py-1`). `NEW.ENGINES` passes links; `NEW.REVIEW` passes none for
  this reason.
- Home and the Screens list link every draft to `/screens/new`; pass `search={{ draft: id }}` so that the draft the person picked opens.
- **320 px (AC-NEW-05, page-wide):** at 320 px the shell (top bar and rail) makes the document 327 to 375 px wide, so the page scrolls
  sideways whatever the step draws. The steps of this stream add nothing to that: `reflow.spec.ts` compares the stepper, the Sentence bar
  and the step's own regions with the shell's own width, and passes. The criterion as written (no horizontal scroll on the whole page) is
  the shell's to meet.

**W2 (design system): two findings.**

- **`Figure` is a keyboard trap.** It opens its popover on focus, and Radix moves focus into the popover, so pressing Tab on the first
  `Figure` of a page leaves focus in the popover and every further Tab stays there (traced on the engines step). It should open on
  click and Enter (and hover), or its popover should not take focus (`onOpenAutoFocus`). Until then W6 draws its numbers with
  `QuantityFigure` (`shared/plan`), which opens on click or Enter and still names its basis.
- `ChoiceCardGroup` ids are `choice-<value>`: two groups with an equal option value on one page duplicate ids. `DecisionCard` does
  not use it for that reason.
- **`Button` with `loading` is disabled with no reason and no spinner** (`disabled = Boolean(disabledReason) || Boolean(loading)`; the
  loading state only sets `aria-busy`), which breaks "every disabled control shows reason text" (AC-NEW-04). W6 passes a
  `disabledReason` ("Saving your answer.") with every `loading` it uses; the Button could do it by itself with a `loadingReason`.
- **`Button` loses its reason link when the caller also passes `aria-describedby`:** `{...rest}` comes after the merged
  `aria-describedby={describedBy(rest['aria-describedby'], reasonId)}` and overwrites it. W6 never passes both; the merge should be the
  last prop.

**W9 (contract and fake API): where the fake API differs from the contract, which the page now reads both ways.**

- Draft engines have no `use`, `seeds` or `replicates` (an entry without `use: false` is read as in use); `POST` and `PATCH` of a draft
  ignore the body and never change the ETag; `POST /api/plan` ignores the draft. The Plan has no `readiness`, `blockers`, `commands`,
  `methods`, `reproducibility`, `trust_checks`, `start_label`, `estimates.per_engine` or `disk_bytes`, and its engines lack `name`, `use`,
  `status`, `counts`, `estimate`, `preset`, `seeds`, `device`, `rules` and `buckets`; `effective_params` are bare values, not `{value,
  provenance, label, unit, level}`; `PLAN_STALE` carries the plan as `current`, not `{plan, diff}`. Sections whose data is missing are
  left out, never filled in.
- Engine documents carry catalogue ids in `card.*`, `protein` and `molecule`, `blocked: []`, `presets` as a list of ids, and the schema
  as `{engine, schema, 'x-ligandry'}` with plain group titles; `GET /api/devices` answers `gpus`. All are read; none is needed.
- `POST /api/export/script` and the policy writes are not served. **`e2e/specs/plan/double.ts` is a contract-typed double of drafts,
  Plans, engines, schemas, devices, runs (409 `DECISIONS_OPEN` and `PLAN_STALE`) and the script; fold it into `fake-api/` if you want.**

**B-streams (server): readings the page depends on.**

- `Plan.start_label` is used as it is in the ready and blocked states when it is not empty; the page builds the same label from the
  catalogue (`plan.launch.*`) when it is empty. `plan.trust_checks.pilot` is read as the **offer** (`{n, seed, seconds}`) whether or not
  the draft chose it, and `null` as "no pilot offered"; ticking it writes `{n, seed}` into `draft.trust_checks.pilot`.
- The remainder radio of a sampled audit is open when `flexibility.audit.status === 'sampled'` and `remaining_policy` is null; the page
  writes `draft.over_limit_remainder` and hides a Decision of kind `over_limit_remainder` from the inbox so it is not asked twice.
- `Recommended before {n} molecules` on `Try 5 molecules first` needs a server fact (the rule is "over 200 or the first own screen",
  which the page must not hold): the page shows the chip only when the Plan sends `trial_recommended: true`. A contract line is needed.
  `Try 5 molecules first` creates a draft from the effective one with `molecules.selection = {kind: 'random', n: 5, seed}` and the
  name `{name} (pilot of 5)`, plans it, and starts it; the 5 is `TRIAL_MOLECULES` in `review/actions.ts` and in the copy.
- Stepper words from `Plan.readiness`: `ok` is Done, `note` is Ready, `missing` is Not started, `needs_you` and `blocked` are Needs you;
  `locked` only when a `blocked` step has a `missing` step before it, with the readiness text as the reason.
- The seed shown is the first used engine's `seeds[0]`, else the Plan's; Re-roll and typing write `[seed]` to every used engine.
  A seed in the draft reads as given by the person (`typed by you`) after a reload, whether it was typed or re-rolled: the draft keeps no
  record of which.

**Disabled controls (AC-NEW-04) and keyboard use (AC-NEW-05), as the pages of this stream do them, for the other steps to copy.**

- A control that cannot be used says why in text beside it, linked by `aria-describedby` (`WhyNot`, or `disabledReason` on the shared
  controls). Where a reason would only repeat a missing step, the control is not drawn disabled at all: the Policy answer is asked once
  the class is chosen, and an engine parameter the adapter does not honour is drawn as a read-only fact with its reason, not as a
  disabled input. The blocked Start is `aria-disabled` and stays focusable; pressing it moves focus to the first thing that blocks it, and
  the reasons list beside it is its description.
- `unexplainedDisabledControls(root)` (`shared/plan`, for Vitest) and `e2e/specs/plan/disabled.ts` (in the page) return the disabled
  controls with no reason text; every screen's tests of this stream assert that the list is empty. Other steps can use the same two.
- After a refused Start the focus goes to the next step (the confirmation of the changes, the first open Decision, or Start again after a
  failure), because the button that was pressed is disabled or gone.

**W10 (QA).** Several agents running Playwright at once delete each other's `test-results/`: run with `--output=<private folder>`. The
specs set `LIGANDRY_NO_WEBSERVER=1` only when the server is already running; the gallery spec of this stream needs the dev server.

## W7 (flexibility: `shared/chem` and `NEW.FLEX`)

Built: `shared/chem` (public surface only through `index.ts`: `MoleculeDrawing`, `DrawingLegend`, `BondList`, `FlexBadge`,
`FlexHeadline`, `RigidAcknowledgement`, `FreezeAssistant`, `FlexAuditPanel`, `FocusSafeFigure`, the reason words and the contract types
of the audit), the step `NEW.FLEX` (`features/flexibility`, rendered inside W6's `StepFrame`) and its drawer (`?ligand=`, a route-addressable
sheet with five tabs). Specs: `e2e/specs/flex/` (mock tier with a stateful stand-in of the server, `flex-mock.ts`, plus `chem-gallery.spec.ts`
for the dev server) and Vitest files beside the code. Everything below is something another stream has to do, or a decision they have to know.

**For W8 (MOLECULE screen, Record, receipts, exports) and for whoever shows a finished screen.**

- Show the audit of one molecule with `<FlexAuditPanel audit={...} readOnly ... />` (`audit` is `GET /api/plan/{id}/ligands/{name}/audit`, or
  the run's own). `readOnly` removes every remedy, every Decide button and the GNINA switch and prints one sentence (`flex.bonds.read_only`):
  flexibility settings are read-only once a screen exists (FX-11, U13). Tables and CSV use `<FlexBadge summary={row.flex} />` (mode, count,
  `estimated` or `engine confirmed`, flags that never leave, U5, U11). `drawingSummary` is the text twin of a drawing.
- **The rigid-body stamp (U10, HT06) is `RigidStamp` from `shared/ui`.** NEW.FLEX draws it on its own page; every route that shows results of
  a rigid screen and every export has to draw it too. The audit export of this step (`Export audit`, `flex/exportAudit.ts`) carries
  `stamp`, the limits with source and date, and the fixed `Not sampled` text; it pages `GET /api/plan/{id}/ligands` (limit 1000) because no
  set-level audit export exists (see below).
- The engine-confirmed chip (I11: `FROZEN_MOVED`, pose viewer hook 6.5) is not built here: it belongs on the pose viewer.

**For W6 (frame, Decisions, Review).**

- `RigidAcknowledgement` (`shared/chem`) is the only file that writes `mode: 'rigid'` (U3; lint `no-rigid-assignment`, the HT02 scan, and a
  second scan in `features/flexibility/invariants.test.ts`). It is a dialog: `scope` is `{kind: 'set'}` or `{kind: 'molecule', name}`,
  `molecules` the server's count, and `onAcknowledge({patch, ack})` hands back the merge patch of `flexibility` and the `Ack`
  (`text_version` from the catalogue). The page applies it with `answerChange(...)` plus `acks` when it answers a Decision, or as a plain
  `flexibility` patch when the person chose the third card.
- A Decision option with `needs_ack` is answered on this step, never inline (`DecisionInbox.onAcknowledge`). `planField('flexibility', 'rigid')`
  is on the third mode card, so W6's link `/screens/new/flexibility#rigid` lands on the card; it does not open the dialog by itself.
- **Review label.** The page's Continue says `plan.DECISIONS_OPEN.title` (`4 need your decision`) while Decisions are open; the Review's Start
  says `Start blocked: 1 decision to make`, where UX_SPEC 5.5 says `1 decision to make first`. The two are W6's words; HT03 reads the Review's.
- `SoftLink` is used for the link to the screen of a draft that was started. The wizard never loads a started draft (`store.ts` keeps
  `status: 'draft'` only), so the read-only state of this page is reachable only from a tab that holds an older copy; it is covered by
  `FlexibilityPage.test.tsx` and component tests, not by a browser spec.

**For W2 (design system).**

- **`Figure` is a keyboard trap inside a dialog (WCAG 2.1.2), confirmed on this step.** It opens its provenance popover on focus; the popover takes
  the focus; the dialog's focus scope gives it back to the same number, which opens again. In the drawer every Tab stayed on the first number for
  ever (traced with 70 presses). W6 reported it before and drew its numbers with `QuantityFigure`. `shared/chem` now exports `FocusSafeFigure`
  (the shared `Figure` with the focus-open swallowed: it opens on hover, click, Enter and Space) and every number of this stream uses it; Tab
  now walks the drawer and the page (`new-flex-flows.spec.ts`, two specs). The fix belongs in `Figure` itself (open on click and Enter, and
  `onOpenAutoFocus={(e) => e.preventDefault()}` for hover); once it lands `FocusSafeFigure` is one line to delete.
- **`SegmentedControl` shows a disabled option's reason only as a `title`** (a tooltip), which breaks "every disabled control shows its reason as
  text". The rules panel prints one visible line above its controls (`WhyNot`) and also passes the reason to each option.
- **`Sheet` cannot be told where the focus goes on close.** A drawer opened from a keyboard row returned the focus to `body` as soon as the plan
  changed under the row. NEW.FLEX restores it itself (the ledger asks for the row's focus on every frame for a second); a `onCloseAutoFocus` prop
  on `Sheet` would make that one line.
- `ProvenanceChip kind="chosen"` is only visible when it has `onReset` unless `showAll` is set; the locked rules panel passes `showAll`.

**For W9 and the B-streams (contract and server).** Where the page reads something the fake API does not serve yet; none of it blocks the page,
which leaves a section out rather than inventing one.

- The fake API is stateless and still serves the old shapes for `GET /api/plan/{id}/ligands` rows and `plan.flexibility` (no `flex`, `engines`,
  `frozen`, `prep`, `audited` on a row; no `per_engine`, `histogram`, `limits`, `quality_bands`, `changed_from_defaults`, `gnina_input` on the
  plan). `readRow` fills the gaps with `null`, never with 0 (U2). It has no `POST /api/plan/{id}/ligands/{name}/whatif`, no
  `POST /api/plan/rules/preview` and no `flex-sample`. `e2e/specs/flex/flex-mock.ts` stands in for all of them (contract-typed, stateful:
  ETag and `If-Match`, 412, the 202-then-audit job, 409 on Start); fold it into `fake-api/` if you want it served.
- The audit's drawing must be in screen orientation (y grows downward); a molecule drawn with y up is mirrored.
- **Missing, asked of B3:** a set-level audit export (`Export audit` pages the ledger today); a pattern builder for "freeze every bond like this"
  (`freeze_like` is offered disabled with `ui.state.gated`); a charge-model field (the Chemistry panel of 4.5 cannot show one, so it shows none);
  per-molecule starting-shape facts in the audit (the Starting shape tab says what the plan says about the whole set); the ledger filter field
  `free` and the sorts `name`, `free` and `-free` are assumed to be in the grammar of `GET /api/plan/{id}/ligands`.
- `?ligand=` is parsed by the router: a molecule named `1234` arrives as a number; `ligandParam` reads it back as text.

**Files outside the folders W7 owns (disclosed).** `gallery/entries/chem.tsx` (new: the seven gallery entries, owner `W7`); one line in
`gallery/Gallery.tsx` (`import { chem }` and `...chem` in `ENTRIES`); `e2e/specs/flex/*` (new); `messages/flex.json` through
`npm run gen:messages` (535 keys: the 107 that were there, the copy of 5.3 to 5.8 and the strings of the components).

**Known limits.** The ledger scrolls sideways inside the 880 px column (nine columns; the first is not sticky yet). The Starting shape tab and
the charge model wait for the fields above. Fixtures of the golden molecules (`shared/chem/fixtures.ts`) are loaded lazily and never reach the
production bundle; the limits 57, 256 and 32 live only in `golden-limits.json` for the tests.
