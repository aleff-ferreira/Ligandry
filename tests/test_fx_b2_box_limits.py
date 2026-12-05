"""B2 regression tests: boxes that cannot be right (F032) and the grid a box becomes (F034)."""

from __future__ import annotations

import itertools

from fx_b2_data import FRAGMENT, client, home, upload_text  # noqa: F401  (client and home are fixtures)
from ligandry import pocket
from ligandry.engines.base import Box
from ligandry.prep.grid import GridSpec


def _post_raw(client, path: str, body: str):
    return client.post(path, content=body, headers={"Content-Type": "application/json"})


# ---- F032: boxes that cannot be right --------------------------------------------------------------------------------
def test_saving_a_pocket_refuses_degenerate_sizes_and_centres(client):
    tid = upload_text(client, FRAGMENT.read_text(), "frag.pdb").json()["id"]
    url = f"/api/receptors/{tid}/pockets/save"

    def save(center, size, name="p"):
        return _post_raw(client, url, '{"name": "%s", "box": {"center": %s, "size": %s}}' % (name, center, size))

    for size in ("[0, 10, 10]", "[-5, 10, 10]", "[1e9, 10, 10]", "[7.9, 10, 10]", "[10, 10, 120.5]"):
        r = save("[0, 0, 0]", size)
        assert r.status_code == 422 and r.json()["code"] == "BOX-SIZE", (size, r.text)
    for size in ("[NaN, 10, 10]", "[Infinity, 10, 10]", "[1e308, 10, 10]"):
        assert save("[0, 0, 0]", size).status_code == 422, size
    for centre in ("[NaN, 0, 0]", "[0, Infinity, 0]", "[1e308, 0, 0]", "[0, 0, -1e9]"):
        assert save(centre, "[10, 10, 10]").status_code == 422, centre
    assert client.get(f"/api/receptors/{tid}").json()["pockets"] == []                           # nothing was stored
    ok = save("[68.0, 85.0, 110.0]", "[8, 10.5, 120]", name="edges")                              # the limits themselves are allowed
    assert ok.status_code == 201, ok.text


def test_checking_a_box_refuses_a_centre_that_is_not_a_number(client):
    tid = upload_text(client, FRAGMENT.read_text(), "frag.pdb").json()["id"]
    url = f"/api/receptors/{tid}/box/check"
    for centre in ("[NaN, 0, 0]", "[0, Infinity, 0]", "[1e308, 0, 0]"):
        r = _post_raw(client, url, '{"box": {"center": %s, "size": [20, 20, 20]}}' % centre)
        assert r.status_code == 422, (centre, r.text)
    flat = _post_raw(client, url, '{"center": [NaN, 0, 0], "size": [20, 20, 20]}')
    assert flat.status_code == 422
    assert client.post(url, json={"box": {"center": [68, 85, 110], "size": [20, 20, 20]}}).status_code == 200


# ---- F034: the grid is the box that was reported ---------------------------------------------------------------------
def test_the_grid_a_run_builds_is_the_snapped_box_for_any_spacing():
    mismatches = []
    spacings = [0.2, 0.25, 0.3, 0.35, 0.375, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.9, 1.0]
    for spacing, size in itertools.product(spacings, [8.0 + 0.25 * i for i in range(0, 449, 7)]):
        for mode in ("nearest", "up"):
            snapped, _ = pocket.snap_size([size, size, size], spacing, mode)
            npts = GridSpec.from_box(Box((0.0, 0.0, 0.0), tuple(snapped)), spacing).npts
            if list(npts) != [round(s / spacing) for s in snapped]:
                mismatches.append((spacing, size, mode, snapped, npts))
    assert mismatches == []                                                                       # 771 of 7,900 pairs used to be two intervals too wide
    assert GridSpec.from_box(Box((0, 0, 0), (8.4, 8.4, 8.4)), 0.3).npts == (28, 28, 28)         # 8.25 snaps to 8.4 A at 0.3 A spacing, not 9.0
    assert GridSpec.from_box(Box((0, 0, 0), (30.2, 30.2, 30.2)), 0.375).npts == (82, 82, 82)    # a size that is not snapped still rounds up


def test_the_box_the_api_reports_and_the_grid_it_describes_agree_at_a_non_binary_spacing(client):
    tid = upload_text(client, FRAGMENT.read_text(), "frag.pdb").json()["id"]
    r = client.post(f"/api/receptors/{tid}/box/check", json={"box": {"center": [68.0, 85.0, 110.0], "size": [8.25, 8.25, 8.25]}, "spacing": 0.3})
    box = r.json()["box"]
    assert box["size_snapped"] == [8.4, 8.4, 8.4] and box["intervals"] == [28, 28, 28] and box["points"] == [29, 29, 29]
