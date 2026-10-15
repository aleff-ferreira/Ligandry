"""Host simulator and fault injection for the installer (UX_SPEC 3.12, SEC-9).

Never imported by the product unless `LIGANDRY_SIMULATE_HOST` (a fixture id such as `HF02` or a path) and optionally
`LIGANDRY_FAULT` (comma-separated fault names) are set; excluded from the wheel by the packaging configuration.
Simulated hosts test decisions, not real behaviour: no download, build or engine runs here.
"""
