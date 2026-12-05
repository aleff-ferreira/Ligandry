"""F309, F259: the contract the web client is typed from says what the application serves.

`packages/api-client/openapi.json` is written by hand and `apps/web` generates `schema.d.ts` from it. It had drifted: it served 158
operations and the application 172, one documented operation did not exist, and of the schemas both name the same many differed in
properties or `required` (the interface coped with 63 `as unknown as` casts and tolerant readers). Nothing compared the two.
`scripts/contract_drift.py` does, by structure and ignoring names (its docstring says what is compared and how an id reads), and this
file is the guard:

  * the operations (method and path, `{name}` ignored) are the same, with no list to hide behind;
  * every other difference is on `tests/data/contract_drift_allow.json` (`{id: reason}`), so new drift fails the test;
  * every entry of that list is still a difference, so a fix must take its entries off, and the list only shrinks.

`python scripts/contract_drift.py --report` prints the differences, `--update` rewrites the list. The rest of the file tests the
comparison itself on small documents, so that a change to it cannot make the guard go blind unseen.
"""

import copy
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from ligandry.api.app import app

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "contract_drift.py"
ALLOW = ROOT / "tests" / "data" / "contract_drift_allow.json"


def load_script():
    spec = importlib.util.spec_from_file_location("contract_drift", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    sys.modules["contract_drift"] = module                 # a dataclass resolves its annotations through its module
    spec.loader.exec_module(module)
    return module


drift = load_script()


@pytest.fixture(scope="module")
def served():
    return app.openapi()


@pytest.fixture(scope="module")
def written():
    return drift.contract_document()


@pytest.fixture(scope="module")
def result(served, written):
    return drift.compare(served, written)


@pytest.fixture(scope="module")
def allow():
    return drift.load_allow_list(ALLOW)


# ---- the guard ----------------------------------------------------------------------------------------------------------------------
def test_the_file_serves_the_operations_the_application_serves(result):
    assert not result.operations, (
        "packages/api-client/openapi.json and the application serve different operations (never listed: fix the file):\n  "
        + "\n  ".join(result.operations)
        + "\nAdd an operation the application serves to the file in the style of its neighbours, take out one it does not serve, then "
        "`cd apps/web && npm run gen:api` and `python scripts/contract_drift.py --report`."
    )


def test_a_difference_between_the_file_and_the_application_is_fixed_or_listed(result, allow):
    new, _ = drift.check(result, allow)
    shown = new[:40]
    assert not new, (
        f"{len(new)} difference(s) between packages/api-client/openapi.json (file) and the application (app) that "
        f"tests/data/contract_drift_allow.json does not know:\n  " + "\n  ".join(shown) + (f"\n  ... and {len(new) - len(shown)} more" if len(new) > len(shown) else "")
        + "\nDecide which side is wrong. If the file is, edit it and run `cd apps/web && npm run gen:api` (the typecheck shows the call sites). "
        "If the route's model is, fix the code. Only a difference that cannot be fixed now goes on the list: "
        "`python scripts/contract_drift.py --update --reason \"why\"` (`--report` shows them grouped by schema)."
    )


def test_a_listed_difference_that_no_longer_exists_comes_off_the_list(result, allow):
    _, gone = drift.check(result, allow)
    shown = gone[:40]
    assert not gone, (
        f"{len(gone)} entr(y/ies) of tests/data/contract_drift_allow.json are not differences any more (fixed, or the schema changed): "
        "remove them from the list (`python scripts/contract_drift.py --update` does):\n  " + "\n  ".join(shown)
        + (f"\n  ... and {len(gone) - len(shown)} more" if len(gone) > len(shown) else "")
    )


def test_the_file_resolves_every_reference_and_names_each_operation_once(written):
    """What the comparison and the generator of the types both stand on."""
    references, operation_ids = set(), {}

    def walk(node):
        if isinstance(node, dict):
            if isinstance(node.get("$ref"), str):
                references.add(node["$ref"])
            for value in node.values():
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)

    walk(written)
    for path, item in written["paths"].items():
        for method, spec in item.items():
            operation_ids.setdefault(spec["operationId"], []).append(f"{method.upper()} {path}")
    schemas = written["components"]["schemas"]
    unresolved = sorted(ref for ref in references if not ref.startswith("#/components/schemas/") or ref.rsplit("/", 1)[-1] not in schemas)
    assert unresolved == [], f"openapi.json refers to schemas it does not define: {unresolved}"
    assert {i: where for i, where in operation_ids.items() if len(where) > 1} == {}, "two operations of openapi.json share an operationId"


def test_the_list_is_one_sorted_reason_per_difference(allow):
    assert list(allow) == sorted(allow), "the list is kept sorted (`--update` writes it so)"
    assert all(isinstance(reason, str) and reason.strip() for reason in allow.values()), "every entry says why it is there"
    raw = ALLOW.read_text(encoding="utf-8")
    assert raw.endswith("\n") and json.loads(raw) == allow


def test_the_command_line_agrees_with_the_test():
    run = subprocess.run([sys.executable, str(SCRIPT), "--check"], capture_output=True, text=True, timeout=300)
    assert run.returncode == 0, run.stdout + run.stderr
    assert "0 operation differences, 0 differences not on the list, 0 listed entries gone" in run.stdout


def test_the_guard_sees_drift_put_into_the_real_documents(served, written):
    """The comparison is not blind on the real thing: take a property out of a schema of the file, and a path out of its operations."""
    clean = drift.compare(served, written)
    health = written["paths"]["/api/health"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]["$ref"].rsplit("/", 1)[-1]
    edited = copy.deepcopy(written)
    del edited["components"]["schemas"][health]["properties"]["version"]
    edited["components"]["schemas"][health]["required"].remove("version")
    changed = drift.compare(served, edited)
    assert f"schema {health} version: only in app" in changed.drift and f"schema {health} version: only in app" not in clean.drift
    edited = copy.deepcopy(written)
    del edited["paths"]["/api/health"]
    assert drift.compare(served, edited).operations == ["GET /api/health: only in app"]
    # and the other way round: a field a route's model gains is a difference at once
    grown = copy.deepcopy(served)
    model = grown["paths"]["/api/health"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]["$ref"].rsplit("/", 1)[-1]
    grown["components"]["schemas"][model]["properties"]["gained"] = {"type": "string"}
    assert f"schema {health} gained: only in app" in drift.compare(grown, written).drift
    grown["paths"]["/api/health"]["post"] = grown["paths"]["/api/health"]["get"]
    assert drift.compare(grown, written).operations == ["POST /api/health: only in app"]


def restyle(document):
    """The same document as another version of FastAPI and Pydantic could write it: every schema under another name, a `$ref` with an
    `allOf` around it, `enum` where there was `const`, `nullable` for a null branch, a title on everything."""
    doc = copy.deepcopy(document)
    names = {name: f"ligandry__restyled__{name}" for name in doc["components"]["schemas"]}
    verbatim = ("enum", "default", "example", "examples", "required")

    def walk(node):
        if isinstance(node, list):
            return [walk(item) for item in node]
        if not isinstance(node, dict):
            return node
        if isinstance(node.get("$ref"), str):                # a `$ref`, alone or with siblings (`default`, `description`: Pydantic writes both)
            siblings = {key: (value if key in verbatim else walk(value)) for key, value in node.items() if key != "$ref"}
            return {"allOf": [{"$ref": "#/components/schemas/" + names[node["$ref"].rsplit("/", 1)[-1]]}], **siblings}
        branches = node.get("anyOf")
        if isinstance(branches, list) and len(branches) == 2 and {"type": "null"} in branches:
            other = next(b for b in branches if b != {"type": "null"})
            if isinstance(other, dict) and set(other) == {"type"} and other["type"] in ("string", "integer", "number", "boolean"):
                return {**{k: walk(v) for k, v in node.items() if k != "anyOf"}, "type": other["type"], "nullable": True}
        out = {}
        for key, value in node.items():
            if key == "properties":
                out[key] = {name: walk(schema) for name, schema in value.items()}
            elif key in verbatim:
                out[key] = value
            elif key == "const":
                out["enum"] = [value]
            else:
                out[key] = walk(value)
        if "type" in out and "title" not in out:
            out["title"] = "Restyled"
        return out

    doc["components"]["schemas"] = {names[name]: walk(schema) for name, schema in doc["components"]["schemas"].items()}
    doc["paths"] = walk(doc["paths"])
    return doc


def test_the_comparison_does_not_depend_on_how_a_version_of_pydantic_spells_the_same_structure(served, written, result):
    again = drift.compare(restyle(served), written)
    assert again.operations == result.operations and again.drift == result.drift, (
        sorted(set(again.drift) ^ set(result.drift))[:20])


# ---- the comparison on small documents ------------------------------------------------------------------------------------------------
def doc(paths=None, schemas=None):
    return {"openapi": "3.1.0", "info": {"title": "t", "version": "1"}, "paths": paths or {}, "components": {"schemas": schemas or {}}}


def body(schema, media="application/json"):
    return {"content": {media: {"schema": schema}}}


def route(response=None, request=None, parameters=None, method="get", status="200", extra=None):
    spec = {"responses": {status: {"description": "ok", **(body(response) if response is not None else {})}}}
    if request is not None:
        spec["requestBody"] = {"required": True, **body(request)}
    if parameters:
        spec["parameters"] = parameters
    spec["responses"].update(extra or {})
    return {method: spec}


def compare(app_schema, file_schema, app_schemas=None, file_schemas=None, **kw):
    return drift.compare(doc({"/api/x": route(app_schema, **kw)}, app_schemas), doc({"/api/x": route(file_schema, **kw)}, file_schemas))


def obj(props, required=(), **extra):
    return {"type": "object", "properties": props, "required": list(required), **extra}


def ids(result):
    return sorted(result.drift)


def test_equal_documents_differ_in_nothing():
    schema = obj({"a": {"type": "string"}, "b": {"type": "array", "items": {"type": "integer"}}}, ["a"])
    assert compare(schema, copy.deepcopy(schema)).drift == {} and compare(schema, schema).operations == []


def test_names_titles_descriptions_examples_defaults_constraints_and_x_keys_are_not_compared():
    app_side = {"$ref": "#/components/schemas/ligandry__api__app__HealthOut"}
    file_side = {"$ref": "#/components/schemas/Health"}
    a = obj({"n": {"type": "integer", "title": "N", "default": 1, "minimum": 0, "description": "count"}}, ["n"], title="HealthOut", description="x")
    b = obj({"n": {"type": "integer", "maximum": 9, "pattern": "^1$", "format": "int32", "x-note": "y", "example": 3}}, ["n"], **{"x-owner": "z"})
    assert compare(app_side, file_side, {"ligandry__api__app__HealthOut": a}, {"Health": b}).drift == {}


def test_a_property_a_required_a_type_an_enum_and_a_null_that_differ_are_found_with_a_stable_id():
    a = obj({"only_app": {"type": "string"}, "req": {"type": "string"}, "kind": {"type": "string", "enum": ["a", "b"]},
             "n": {"type": "string"}, "maybe": {"anyOf": [{"type": "string"}, {"type": "null"}]}}, ["only_app", "req"])
    b = obj({"only_file": {"type": "string"}, "req": {"type": "string"}, "kind": {"type": "string", "enum": ["a", "c"]},
             "n": {"type": "integer"}, "maybe": {"type": "string"}}, ["only_file"])
    found = compare(a, b).drift
    assert found == {
        "GET /api/x 200 only_app: only in app": "only in app",
        "GET /api/x 200 only_file: only in file": "only in file",
        "GET /api/x 200 req: required only in app": "required only in app",
        'GET /api/x 200 kind: enum app=["a","b"] file=["a","c"]': "enum",
        "GET /api/x 200 n: type app=string file=integer": "type",
        "GET /api/x 200 maybe: nullable only in app": "nullable only in app",
    }, found


def test_nullable_reads_the_same_in_the_three_spellings():
    spellings = [{"type": ["string", "null"]}, {"type": "string", "nullable": True}, {"anyOf": [{"type": "string"}, {"type": "null"}]},
                 {"oneOf": [{"type": "string"}, {"type": "null"}]}]
    for a in spellings:
        for b in spellings:
            assert compare(obj({"x": a}), obj({"x": b})).drift == {}, (a, b)
    assert ids(compare(obj({"x": spellings[0]}), obj({"x": {"type": "string"}}))) == ["GET /api/x 200 x: nullable only in app"]
    assert ids(compare(obj({"x": {"type": "string", "enum": ["a"]}}), obj({"x": {"type": ["string", "null"], "enum": ["a", None]}}))) \
        == ["GET /api/x 200 x: nullable only in file"]
    assert compare(obj({"x": {"const": "a"}}), obj({"x": {"type": "string", "enum": ["a"]}})).drift == {}


def test_a_schema_the_file_names_is_compared_once_and_reported_against_that_name():
    """Two operations that carry the same schema: one drift is one entry, whoever reaches it and whatever the application calls it."""
    app_schemas = {"RunOut": obj({"id": {"type": "string"}, "extra": {"type": "string"}}, ["id"]),
                   "RunOutToo": obj({"id": {"type": "string"}, "extra": {"type": "string"}}, ["id"])}
    file_schemas = {"Run": obj({"id": {"type": "string"}}, ["id"])}
    result = drift.compare(
        doc({"/api/a": route({"$ref": "#/components/schemas/RunOut"}), "/api/b/{run_id}": route({"type": "array", "items": {"$ref": "#/components/schemas/RunOutToo"}})}, app_schemas),
        doc({"/api/a": route({"$ref": "#/components/schemas/Run"}), "/api/b/{id}": route({"type": "array", "items": {"$ref": "#/components/schemas/Run"}})}, file_schemas))
    assert ids(result) == ["schema Run extra: only in app"]
    assert sorted(result.reached["schema Run"]) == ["GET /api/a 200", "GET /api/b/{} 200"]


def test_what_is_inline_in_an_operation_is_reported_against_the_operation():
    found = compare(obj({"rows": {"type": "array", "items": obj({"id": {"type": "string"}, "flags": {"type": "string"}})}}),
                    obj({"rows": {"type": "array", "items": obj({"id": {"type": "string"}})}}))
    assert ids(found) == ["GET /api/x 200 rows[].flags: only in app"]


def test_a_recursive_schema_ends():
    a = {"Node": obj({"name": {"type": "string"}, "children": {"type": "array", "items": {"$ref": "#/components/schemas/Node"}}}, ["name"])}
    b = {"Tree": obj({"name": {"type": "string"}, "children": {"type": "array", "items": {"$ref": "#/components/schemas/Tree"}}, "depth": {"type": "integer"}}, ["name"])}
    found = compare({"$ref": "#/components/schemas/Node"}, {"$ref": "#/components/schemas/Tree"}, a, b)
    assert ids(found) == ["schema Tree depth: only in file"]


def test_an_integer_is_a_number_but_a_number_is_not_an_integer():
    assert compare(obj({"n": {"type": "integer"}}), obj({"n": {"type": "number"}})).drift == {}
    assert compare(obj({"n": {"anyOf": [{"type": "integer"}, {"type": "number"}]}}), obj({"n": {"type": "number"}})).drift == {}
    assert ids(compare(obj({"n": {"type": "number"}}), obj({"n": {"type": "integer"}}))) == ["GET /api/x 200 n: type app=number file=integer"]


def test_unions_are_compared_by_position_by_kind_when_the_order_differs_and_a_missing_kind_is_a_difference():
    tagged = [obj({"kind": {"const": "a"}, "x": {"type": "string"}}), obj({"kind": {"const": "b"}, "y": {"type": "string"}})]
    tagged_file = [obj({"kind": {"type": "string", "enum": ["a"]}, "x": {"type": "string"}}), obj({"kind": {"type": "string", "enum": ["b"]}, "y": {"type": "string"}})]
    assert compare({"anyOf": tagged}, {"oneOf": tagged_file}).drift == {}
    assert compare({"anyOf": tagged}, {"oneOf": tagged_file[::-1]}).drift == {}                  # only the order differs
    drifted = copy.deepcopy(tagged_file[::-1])
    drifted[1]["properties"]["z"] = {"type": "string"}                                            # the branch is still found by its kind
    assert ids(compare({"anyOf": tagged}, {"oneOf": drifted})) == ["GET /api/x 200 |0.z: only in file"]
    third = {"anyOf": tagged + [{"type": "string"}]}
    assert [i for i in ids(compare(third, {"oneOf": tagged_file})) if "union kinds" in i] \
        == ['GET /api/x 200: union kinds app=[object{kind="a"};object{kind="b"};string] file=[object{kind="a"};object{kind="b"}]']


def test_a_dict_without_properties_is_untyped_against_a_record_and_more_additional_properties_than_the_file_says_is_not_a_difference():
    record = obj({"a": {"type": "string"}})
    free = {"type": "object", "additionalProperties": True}
    assert ids(compare(obj({"cmd": free}), obj({"cmd": record}))) == ["GET /api/x 200 cmd: untyped in app"]
    assert ids(compare(obj({"cmd": record}), obj({"cmd": free}))) == ["GET /api/x 200 cmd: untyped in file"]
    assert compare(obj({"a": {"type": "string"}}, additionalProperties=True), obj({"a": {"type": "string"}})).drift == {}
    assert ids(compare(obj({"a": {"type": "string"}}), obj({"a": {"type": "string"}}, additionalProperties=True))) \
        == ["GET /api/x 200 {}: additionalProperties only in file"]
    typed_map = {"type": "object", "additionalProperties": {"type": "string"}}
    assert ids(compare(typed_map, {"type": "object", "additionalProperties": {"type": "integer"}})) == ["GET /api/x 200 {}: type app=string file=integer"]


def test_a_missing_schema_is_untyped_and_an_event_stream_or_a_file_need_none():
    assert ids(compare({}, {"type": "string"})) == ["GET /api/x 200: untyped in app"]
    a = {"/api/x": {"get": {"responses": {"200": {"description": "ok", "content": {"text/event-stream": {"schema": {}}}}}}}}
    b = {"/api/x": {"get": {"responses": {"200": {"description": "ok", "content": {"text/event-stream": {"schema": {"type": "string"}}}}}}}}
    assert drift.compare(doc(a), doc(b)).drift == {}


def test_path_parameters_are_matched_by_position_headers_by_lower_case_and_the_rest_by_name_and_requiredness():
    def op(path, params):
        return {path: {"get": {"parameters": params, "responses": {"200": {"description": "ok"}}}}}
    path_a = {"name": "run_id", "in": "path", "required": True, "schema": {"type": "string"}}
    path_f = {"name": "id", "in": "path", "required": True, "schema": {"type": "string"}}
    head_a = {"name": "if-match", "in": "header", "required": False, "schema": {"type": "string"}}
    head_f = {"name": "If-Match", "in": "header", "required": False, "schema": {"type": "string"}}
    same = drift.compare(doc(op("/api/r/{run_id}", [path_a, head_a])), doc(op("/api/r/{id}", [path_f, head_f])))
    assert same.drift == {} and same.operations == []
    q_a = {"name": "limit", "in": "query", "required": True, "schema": {"anyOf": [{"type": "integer"}, {"type": "null"}], "default": 5}}
    q_f = {"name": "limit", "in": "query", "required": False, "schema": {"type": "integer", "minimum": 1}}
    extra = {"name": "q", "in": "query", "required": False, "schema": {"type": "string"}}
    found = drift.compare(doc(op("/api/r/{run_id}", [path_a, q_a])), doc(op("/api/r/{id}", [path_f, q_f, extra])))
    assert ids(found) == ["GET /api/r/{} param query:limit: required only in app", "GET /api/r/{} param query:q: only in file"]    # a parameter's null is not compared


def test_a_request_body_its_media_types_its_requiredness_and_the_success_statuses_are_compared_and_the_error_responses_are_not():
    a = {"/api/x": {"post": {"requestBody": {"required": True, **body({"type": "object"}, "multipart/form-data")},
                             "responses": {"201": {"description": "ok"}, "422": {"description": "x"}}}}}
    b = {"/api/x": {"post": {"requestBody": {"required": False, **body({"type": "object"})},
                             "responses": {"200": {"description": "ok"}, "401": {"description": "x"}, "404": {"description": "y"}}}}}
    assert ids(drift.compare(doc(a), doc(b))) == [
        "POST /api/x request: body required only in app", "POST /api/x request: media type only in app multipart/form-data",
        "POST /api/x request: media type only in file application/json", "POST /api/x responses: status 200 only in file",
        "POST /api/x responses: status 201 only in app"]
    c = {"/api/x": {"post": {"responses": {"200": {"description": "ok"}}}}}
    assert ids(drift.compare(doc(a), doc(c)))[0] == "POST /api/x request: body only in app"


def test_the_operations_are_the_method_and_the_path_with_the_names_taken_out():
    a = {"/api/r/{run_id}/x": route({"type": "string"}), "/api/only-app": route({"type": "string"})}
    b = {"/api/r/{id}/x": route({"type": "string"}), "/api/only-file": route({"type": "string"}, method="patch")}
    found = drift.compare(doc(a), doc(b))
    assert found.operations == ["GET /api/only-app: only in app", "PATCH /api/only-file: only in file"] and found.drift == {}


def test_update_keeps_the_reason_of_what_is_still_a_difference_gives_new_ones_the_default_and_drops_what_is_fixed(tmp_path):
    path = tmp_path / "allow.json"
    path.write_text(json.dumps({"a: only in app": "needs the model typed", "b: only in file": "fixed since"}), encoding="utf-8")
    fresh = drift.write_allow_list({"a: only in app": "only in app", "c: untyped in app": "untyped in app", "e": "something else"}, path)
    assert fresh == {"a: only in app": "needs the model typed", "c: untyped in app": drift.reason_for("untyped in app"), "e": drift.DEFAULT_REASON}
    assert fresh["c: untyped in app"].startswith(drift.DEFAULT_REASON) and json.loads(path.read_text(encoding="utf-8")) == fresh
    assert drift.write_allow_list({"d": "x"}, path, reason="because")["d"] == "because"
    path.write_text(json.dumps({"f": drift.DEFAULT_REASON, "g": "by hand"}), encoding="utf-8")                # a bare default becomes the category's, a hand-written reason stays
    assert drift.write_allow_list({"f": "untyped in app", "g": "untyped in app"}, path) == {"f": drift.reason_for("untyped in app"), "g": "by hand"}


def test_the_guard_builds_the_application_in_memory_and_never_reads_the_owners_installation(monkeypatch):
    """`served_document` is `app.openapi()`: nothing is started, and the command line sets a home of its own before it builds the app."""
    assert drift.served_document() == app.openapi()
    for name in ("LIGANDRY_HOME", "LIGANDRY_DATA", "XDG_DATA_HOME"):
        monkeypatch.setenv(name, "/nonexistent/owner")                            # monkeypatch puts them back
    drift._isolate_home(force=True)
    home = os.environ["LIGANDRY_HOME"]
    assert home != "/nonexistent/owner" and os.environ["LIGANDRY_DATA"].startswith(home) and os.environ["XDG_DATA_HOME"].startswith(home)
