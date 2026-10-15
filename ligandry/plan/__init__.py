"""Planning: drafts, the immutable Plan, the flexibility audit, Decisions, Policies, engine limits and the Start gate.

The browser renders what this package computes (UX_SPEC L2, L11): no count, limit, flag, default or estimate exists
anywhere else. `POST /api/plan` builds a Plan from a draft (`plan.compute_plan`), `gate.check_startable` is the one door
every start passes (FX-7, U7), and `limits` knows what each installed engine accepts because it asked the engine.
"""
