"""Words the web interface promised that the server wrote differently (the front-end results wave).

N086: the Home card for a screen that stopped when Ligandry stopped offered "Resume" and said "Resume skips the N molecules", while the screen's own page
offers Continue (UX_SPEC 6.1: a screen that is not running has no process to resume; Continue is the restart from the stored plan, and only a paused screen
is resumed). The words of the card are the catalogue's (`ui.home.rule.4.*`), not literals of the route.
"""

from test_fx_home_readiness import client, scratch  # noqa: F401  (fixtures)

from ligandry.api import runstate


def stopped_screen(done: int) -> str:
    db = runstate.store()
    rid = db.create_run("stopped one", {})
    db.set_status(rid, "running")                       # no process in this server: it is reconciled to interrupted when the page is read
    db.update_meta(rid, engines={"autodock-gpu": {"done": done}}, total=10)
    return rid


def test_the_home_card_of_a_screen_that_stopped_says_continue_like_the_screen_does(client, scratch):
    rid = stopped_screen(3)
    body = client.get("/api/home").json()
    card = body["card"]
    assert body["rule_id"] == 4
    assert card["title"] == "This screen stopped when Ligandry stopped"
    assert card["body"] == "Continue skips the 3 molecules that are finished."
    assert card["primary"]["label"] == "Continue" and card["primary"]["to"] == f"/screens/{rid}"
    assert card["secondary"]["label"] == "See what is done" and card["secondary"]["to"] == f"/screens/{rid}/results"
    assert card["values"] == {"done": 3}
    assert "Resume" not in card["body"] + card["primary"]["label"]


def test_the_home_card_counts_one_molecule_in_the_singular(client, scratch):
    stopped_screen(1)
    assert client.get("/api/home").json()["card"]["body"] == "Continue skips the 1 molecule that is finished."
