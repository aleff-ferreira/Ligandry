from fastapi.testclient import TestClient

from ligandry.api.app import app


def test_api_endpoints():
    c = TestClient(app)
    assert c.get("/api/health").json()["status"] == "ok"
    assert any(x["id"] == "gnina" for x in c.get("/api/components").json())
    assert c.get("/api/engines").json()[0]["id"] == "autodock-gpu"
    assert "nrun" in c.get("/api/engines/autodock-gpu/schema").json()["properties"]
    assert c.get("/api/engines/nope/schema").status_code == 404
