"""F266: every status the server can send for an engine's cell in the ledger has words in the message catalogue.

The web ledger prints `flex.engines.status.<status>`; a status with no entry used to reach the person as the code itself (`supplied` on every
molecule of a supplied-PDBQT plan, `rigid_body`, `pending`), and the generated TypeScript type listed only nine of the twelve, so the compiler
could not notice.
"""

import json
from pathlib import Path
from typing import get_args

from ligandry.plan.models import CellStatus
from ligandry.plan.plan import CELLS

MESSAGES = Path(__file__).resolve().parents[1] / "ligandry" / "messages"


def test_every_cell_status_has_words_in_the_catalogue():
    flex = json.loads((MESSAGES / "flex.json").read_text(encoding="utf-8"))
    missing = [status for status in get_args(CellStatus) if f"flex.engines.status.{status}" not in flex]
    assert missing == [], f"statuses the ledger would print as their code: {missing}"


def test_the_statuses_the_planner_builds_are_all_in_the_enum():
    # the planner's table maps its internal kinds to the statuses it sends; none may be missing from the declared set
    sent = {status for status, _copy in CELLS.values()}
    assert sent <= set(get_args(CellStatus)), sorted(sent - set(get_args(CellStatus)))
