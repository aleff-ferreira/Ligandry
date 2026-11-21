# Settings and controls (2026-11-21, rounds 1 and 2)

Part of the GUI redesign (M4). The requirement: **sensible defaults, visible units, live previews, clear validation and recovery, and
easy-to-find advanced controls that users can adjust, compare and reset.** This note says what exists, where each fact comes from, which rules
it keeps, and what was declined on purpose. The binding behaviour is `docs/UX_SPEC.md` 4.4 (one control anatomy), 4.7 (defaults), 4.8 (where
validation lives) and 7.4 (Settings), and the laws L2 (the page holds no scientific rule), L3 (every number names its basis) and L11 (the server
is the authority); nothing here changes them. Round 1 built the pattern on the Engines, Pocket, Molecules and Review steps; round 2 took the
defaults to the server and put the pattern on the Protein step, the Flexibility rules and every Settings page.

## The pattern, in one picture

```
  Search repetitions (runs) (?)                                     <- label (the control's own) and the glossary help, when the term is in the glossary
  How many independent searches are run for each molecule...        <- one sentence of help, always visible
  [ 80                                   runs ] [-] [+]             <- the control; the unit is part of it, dimmed
  recommended 20 to 100                                             <- the band, from the schema
  (Changed)  DEFAULT 50 runs  Balanced preset   [Reset] [Compare]   <- SettingMeta: the default, its source, Reset, Compare
  Search repetitions (runs) must be at most 1000 runs.              <- the instant check, in words, beside the field
  [Use 1000 runs] [Restore 80 runs]                                 <- the fixes, as buttons
```

| Piece | File | What it is |
|---|---|---|
| `SettingMeta`, `SettingRow` | `src/shared/ui/settings.tsx` | the line under a control (default with unit, source and reason, `Changed`, Reset, Compare, `Restore`, a Source popover with the server's `basis`); a row wraps any control and gives it **Alt+Backspace**. With no default to show it says why Reset waits (`unavailableReason`) |
| `AdvancedPanel`, `ErrorSummary`, `FieldFixes`, `PreviewStrip` | `src/shared/ui/settings.tsx` | the fold of advanced settings, the step's error list, the fixes, the live cost line |
| `NumberField`, `SeedInput`, `TermHelp` | `src/shared/ui/inputs.tsx` | a number field follows a value that changes from outside and never rewrites what is being typed; `TermHelp` is the glossary button beside a label |
| `useCheckedNumber`, `rangeField`, `checkNumber` | `src/shared/form/` | the instant check against `minimum`, `maximum` (exclusive too), `multipleOf`, `integer`, with the fix |
| `useDefaults`, `makeDefaults` | `src/shared/plan/defaults.ts` | the server's defaults (`GET /api/defaults`); `whyNot` says in words why none is shown |
| `collectChanges`, `composeResets`, `flexDefaultOf` | `src/shared/plan/changes.ts` | what differs from the defaults across the steps, and the one patch that resets it |
| `ChangesTray` | `src/shared/plan/ChangesTray.tsx` | the list with *from → to*, Reset one / this step / all, Undo and Redo, `Recent changes to the protein` with Restore |
| `applyReceptorChoices` and the history of the protein | `src/shared/plan/receptorChoices.ts` | a choice of the receptor, the request that puts it back, a small history |
| `WhatIfCompare`, `ValueCompare`, `useFlexibilityDefaults(For)` | `src/shared/plan/WhatIf.tsx` | Compare, and the Flexibility defaults the Plan cannot name |
| History: `inversePatch`, `record`, `WizardStore.undo/redo` | `src/shared/plan/history.ts`, `store.ts` | Undo and Redo of settings edits of the draft |
| Pocket, Protein settings | `screens-new/pocket/PocketSettings.tsx`, `screens-new/target/TargetSettings.tsx` | padding, spacing; pH, waters, additives, the hydrogens default |
| Flexibility rules | `features/flexibility/RulesPanel.tsx` | every rule is a row of the pattern |
| Settings pages | `features/settings/rows.tsx`, `SettingsPage.tsx` | `useSettingRows`, `SectionSummary`, `CheckedNumberSetting`, `SavedTextField` |

## Where each fact comes from (L2, L3)

| Shown | Read from |
|---|---|
| The unit, the label, the help, the band, the hard limits of an engine value | the engine schema's `x-ligandry`, `minimum`, `maximum`, `multipleOf` |
| An engine value's default | the chosen preset's value for that key, else `engine_default`; the source is printed |
| The Draft's own fields, the protein's choices, the trust checks and **every leaf of the settings record** | **`GET /api/defaults`** (API_CONTRACT 4.25): value, unit, range, step, band, options, `reason`, `basis` |
| A Flexibility option's default | the Plan: an option not in `flexibility.changed_from_defaults` is at its default; a changed two-valued one has the other value; the ring opening, the patterns and the mode are the Plan of the same draft with the option cleared (asked once, only while needed) |
| Time, GPU memory, disk, molecules | `Plan.estimates`, `Plan.molecules`, with the evidence chip |
| What the default would cost (Compare) | a second `POST /api/plan` with an inline draft (contract 7.2), asked when the popover opens; a Flexibility rule adds the server's rule preview; a choice of the protein prints the server's sentence and `No estimate for this setting.` |

While the defaults are loading or could not be read, a row prints **no default** and its Reset says why in words; nothing is ever shown from memory.
The client constants of round 1 (`DOCUMENTED_DEFAULTS`, `DOCUMENTED_RULES`) are gone.

## Reset, Compare, Undo

* **Reset** removes the value the person set. For the draft it is a merge patch with `null` for the key; for the settings record it is
  `PUT {section: {key: null}}` (RFC 7396: the server drops the stored value and the default applies again; the page never sends the default). Per setting:
  the `Reset` button, **Alt+Backspace** anywhere in the row, or the tray. A Reset is its own step of history.
* **Compare** (only for a changed value) shows the two values and what each costs; `Use the default` applies it.
* **Undo / Redo** (the tray buttons, **Ctrl+Z** / **Ctrl+Shift+Z** outside text fields): a settings edit of the draft is a labelled merge patch and its inverse
  (`Amide bonds: Frozen to Rotate`); edits to one setting within 1.2 s are one step. The Flexibility rules, the Pocket, the Molecules, the Engines and the Review
  are all recorded this way. A choice of the **protein** is a request of its own (`PATCH /api/receptors/{id}`, with the ETag), so it keeps a small history of its
  own: each change offers **`Restore {previous}`** by the same request, also listed in the tray. A Settings page offers `Restore` after a Reset.
* **Never from the tray, never recorded:** the rigid-body choice and its acknowledgement (5.4), and the flexibility **mode** with it. They have their own card, dialog
  and `Switch back`. A rule edit made before a rigid choice can still be undone without touching it.

## The fold of advanced settings

`AdvancedPanel`: the title carries the count of changed settings; **shut, it lists what differs, with a Reset each**; open, the rows carry their own marker;
a search box appears above six rows; the open state is remembered per key for the session; Workbench opens it on a first visit.

## Settings pages (7.4)

Appearance, Computer, Storage, Network, Privacy and Advanced use the pattern; Policies keeps its editor and About has nothing to set. Each page says
`N settings differ from the defaults` with **`Reset these settings to the defaults`** (one request nulling every leaf that differs), or `Every setting on this page is at its default.`;
the default prints in words (`every graphics card`, `none set`, `Normal`), numbers are checked against the server's range (the port 1024 to 65535) and written only when they pass,
the LAN token is still shown once (a Reset takes it off the screen), and Appearance resets the interface's copy at once and sends `null` only after the interface has read the
server's record. A control whose backend is not in this version stays disabled with its reason.

## Live preview and validation

The Sentence bar of every step carries `TIME … · GPU MEMORY … · DISK … · MOLECULES … [Estimate]` from the Plan the server recomputes after each saved edit (autosave
800 ms, Plan 250 ms); while the Plan is behind, the numbers stay, dimmed, with `Updating`. A typed number is checked at once: the message says what is wrong with the unit, `aria-invalid`
and `aria-describedby` are set, the buttons offer the values that would pass and the last good one, and **the draft never sees an invalid value**. The step lists every one in an error
summary and Continue is disabled with its reason. Semantics stay the server's (L11).

## Keyboard

`Alt+Backspace` reset in a row; `Ctrl+Z`, `Ctrl+Shift+Z`, `Ctrl+Y` undo and redo; the tray and Compare are buttons that open dialogs (Esc closes); the glossary help
opens on focus; every control keeps its place in the tab order (the help buttons are tab stops before the control they explain).

## Tests

* unit: `shared/plan/{history,changes,store.history,WhatIf,WhatIf.hooks,ChangesTray,defaults,receptorChoices}.test`, `shared/form/{validate,useCheckedNumber}.test`,
  `shared/ui/{settings,inputs}.test` (the number field under StrictMode with an outside change, typing never rewritten), `features/flexibility/{RulesPanel,FlexibilityPage}.test`,
  `features/screens-new/target/TargetSettings.test`, `features/settings/{rows,SettingsPage}.test`.
* browser: `e2e/specs/plan/settings.spec.ts` (engines, pocket, molecules), `e2e/specs/plan/target-settings.spec.ts` (pH, waters, additives: Changed, Reset, Restore, Compare, the tray),
  `e2e/specs/flex/rules-pattern.spec.ts` (default, Changed, Reset, Alt+Backspace, Compare, Undo/Redo, tray, the rigid choice untouched), `e2e/specs/settings/settings.spec.ts` (change,
  reset one, reset all, the `null` PUT reaches the server and the default applies again). Each has axe in dark and light and in forced colours; `LIGANDRY_SHOTS=<folder>` leaves screenshots in
  both themes at 1440, 820 and 390.
* gallery: `SettingMeta` (with source, Restore, marker shown elsewhere, defaults loading and failed), `SettingRow` (glossary help, a rule with segments), `AdvancedPanel`, `ErrorSummary`, `PreviewStrip`.

## Declined, on purpose

* **The pilot sample** has no default in the server's list: it is not compared and not reset from the tray (it keeps its checkbox and its Undo).
* **The hydrogens** have no control (the file decides, the pH is above): the step prints the server's default and why, nothing to reset.
* **The flexibility mode and the rigid acknowledgement** are never reset from the tray (above).
* **The first answer to a cofactor** has no `Restore`: the request that puts back "not answered yet" does not exist.
* **`storage.upload_roots`**: its Reset removes the folders the server may read from, so it offers `Restore` at once.
* **Compare through an inline draft asks the server for a whole Plan**, which on the real server stores a Plan and may start the audit job (`POST /api/plan`, `api/plan.py`).
  A `preview` flag on that request (compute, store nothing, start nothing) would make Compare free; until then it is asked only when the popover opens.
