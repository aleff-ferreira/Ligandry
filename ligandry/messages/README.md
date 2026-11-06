# The message catalogue

Every user-facing sentence of Ligandry lives here, in one JSON file per domain (UX_SPEC 9.4):

| File | Domain | What it holds |
|---|---|---|
| `install.json` | `install` | the installer's states (`S00`..), steps, Doctor, preflight |
| `engines.json` | `engines` | engine cards, engine states, engine rule codes (`ADG-*`, `GN-*`, `VG-*`, `B2-*`, `DB-*`) |
| `plan.json` | `plan` | the Plan: Sentence, Decisions, notices, audit |
| `flex.json` | `flex` | flexibility: badges, flags, the "what is not sampled" text |
| `results.json` | `results` | results, ranking, exports |
| `errors.json` | `errors` | the API's own errors (`E_*`, `NOT_FOUND`, `PLAN_STALE`, ...) |
| `ui.json` | `ui` | navigation, buttons, empty states, glossary |

**This directory is the only copy.** The server (`GET /api/messages`), the CLI, the exporter, the engine rules and the
Python contract tests read it through `ligandry.messages` (`load()`, `text()`, `notice()`), and the wheel carries it
(`pyproject.toml` package-data). The web interface reads the same files from `apps/web/messages/`, which is a
**generated copy**: `apps/web/scripts/gen-messages.mjs` copies them there as part of `npm run gen` (so before every
build), and `node scripts/gen-messages.mjs --check` fails when the copy is stale. Edit the files here, then run
`npm run gen:messages` in `apps/web` (or `npm run gen`); never edit `apps/web/messages/*.json` by hand.

## Rules

- Ids are `domain.id.field` (`install.S05.title`, `flex.OVER_LIMIT.body`, `engines.gn.card.protein`). The id may contain
  dots (`plan.box.too_big.title`); the first segment is the file's domain and the last is the field. The loader and the
  web script refuse anything shorter.
- A notice or error is built from the fields `title`, `cause`, `effect` and `fixes` of one code with
  `ligandry.messages.notice(code, severity, ...)`; no module concatenates sentence fragments of its own.
- Placeholders are `{name}`; a value that is not supplied is left in place, so partial rendering never raises.
- Plurals are explicit objects: `{"one": "{count} decision", "other": "{count} decisions"}`; `text(id, n=1)` picks.
- English only; no exclamation marks, no exception names, no jargon (9.4). Every character must be in the shipped
  fonts: `apps/web/scripts/check-glyphs.mjs` checks the copy.
- Each domain file is owned by the stream that owns the domain (UX_SPEC 10.3).
