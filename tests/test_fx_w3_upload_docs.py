"""What an upload route says it answers (wave 3, N124).

`POST /api/receptors` and the three other routes that take an upload declared no `responses` for the refusals they give (413 too large, 415
unreadable, 409 offline or referenced), so the generated client typed only the success. Documentation only: the answers do not change.
"""

import pytest

from documented import documented, model_for, operation
from ligandry.api.app import app
from ligandry.api.errors import ErrorBody
from test_fx_w3_upload_limit import ROUTES, client   # noqa: F401  (client is a fixture: the routes with a small limit)

DOCUMENTED = {("POST", "/api/receptors"): (404, 409, 413, 415, 422),
              ("POST", "/api/receptors/{target_id}/reference"): (404, 413, 422),
              ("POST", "/api/libraries"): (400, 413, 422),
              ("POST", "/api/libraries/{library_id}/files"): (400, 404, 409, 413, 422)}


@pytest.mark.parametrize("operation_key", list(DOCUMENTED), ids=[f"{m} {p}" for m, p in DOCUMENTED])
def test_every_upload_route_documents_the_refusals_it_answers(operation_key):
    method, template = operation_key
    route = operation(method, template)
    for status in DOCUMENTED[operation_key]:
        assert model_for(route, status) is ErrorBody, (template, status)
    published = app.openapi()["paths"][template][method.lower()]["responses"]
    assert {str(s) for s in DOCUMENTED[operation_key]} <= set(published), (template, sorted(published))


def test_the_413_an_upload_gets_is_the_documented_error(client):                       # noqa: F811  (the fixture, used)
    for path, _, field in ROUTES:
        template = {"/api/libraries/0123456789ab/files": "/api/libraries/{library_id}/files",
                    "/api/receptors/abcdef012345/reference": "/api/receptors/{target_id}/reference"}.get(path, path)
        documented(client.post(path, files=[(field, ("big.smi", b"C" * 5000))]), "POST", template, 413)
