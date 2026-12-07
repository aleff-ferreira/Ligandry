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

## How the web bundle carries it

The first paint needs only `ui` and `errors`; the other five domains are about three quarters of the words and belong to
screens that load later. They are not in the shell bundle (UX_SPEC 9.2: 260 KB gzipped): each is a module of its own,
`apps/web/src/shared/messages/domains/<domain>.ts`, and `apps/web/vite/message-domains.ts` appends its import to every
web module that mentions one of its ids, so the words travel with the routes that use them. A shared building block
that is loaded at first paint (`shared/ui`, `shared/shell`, `shared/api`, `app/`) must therefore only use `ui` and
`errors` words; `apps/web/test/message-domains.test.ts` names the file that breaks this rule. A module that reads ids it
did not write (the server's) says which domains it may meet in a comment, `@copy-domains: plan flex`; one whose strings
only look like ids (event type names such as `install.started`) says `@copy-domains: none`.
A whole domain is a whole file, and a page that loads it loads every word (`plan` is 27 KB gzipped). A small shared part
that needs a few words of a big domain says which section it reads instead, `@copy-sections: plan.notice` (a section is
the ids that share their first two words), and the plugin gives it a virtual module of just those words; the module
must read nothing else of that domain, which `apps/web/test/message-domains.test.ts` checks. The ids and the words do not
change: only which chunk carries them.
`apps/web/e2e/specs/honesty/HT16-no-catalogue-id-on-screen.spec.ts` walks the built page and fails on any id shown.

## Rules

- Ids are `domain.id.field` (`install.S05.title`, `flex.OVER_LIMIT.body`, `engines.gn.card.protein`). The id may contain
  dots (`plan.box.too_big.title`); the first segment is the file's domain and the last is the field. The loader and the
  web script refuse anything shorter.
- A notice or error is built from the fields `title`, `cause`, `effect` and `fixes` of one code with
  `ligandry.messages.notice(code, severity, ...)`; no module concatenates sentence fragments of its own.
- A code whose words differ by cause keeps its generic words under `errors.E_OFFLINE.*` and each variant's under
  `errors.E_OFFLINE.<variant>.*` (`errors.E_OFFLINE.pdb_fetch.title`, `errors.E_OFFLINE.work_offline.cause`): the variant is part of
  the id's code, the field is still the last segment, and `Catalog.fields("errors", "E_OFFLINE")` lists only the generic ones.
- Placeholders are `{name}`; a value that is not supplied is left in place, so partial rendering never raises.
- Plurals are explicit objects: `{"one": "{count} decision", "other": "{count} decisions"}`; `text(id, n=1)` picks.
- English only; no exclamation marks, no exception names, no jargon (9.4). Every character must be in the shipped
  fonts: `apps/web/scripts/check-glyphs.mjs` checks the copy.
- Each domain file is owned by the stream that owns the domain (UX_SPEC 10.3).
