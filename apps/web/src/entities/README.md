# entities

Pure, framework-free domain code (UX_SPEC 10.2, 10.4). No React, no scientific thresholds (L2), no engine limits (U1).
Types are owned by W9; helpers are owned by the stream named in each folder's README. `entities` may import only
`shared/lib`.

| Folder | Types (W9) | Helpers owned by |
|---|---|---|
| `plan/` | Plan, Notice, Decision, Fix, SentenceToken, Evidence, Severity | W6 |
| `flexibility/` | FlexAudit, FlexMode, bond states, reason codes, flags | W7 |
| `figure/` | Figure, FigureState, Uncertainty | W2 |
| `units/` | units, directions, ranges | W2 |
| `scores/` | score columns and values per engine | W8 |
| `consensus/` | presets, weights, methods | W8 |
| `engines/` | engine ids, description, limits, health | W3, W6 |
