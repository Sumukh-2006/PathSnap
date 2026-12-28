"""The public demo's API, on the sample drives."""

import re
import sys
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

ROOT: Path = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "web" / "hosted"))

import evidence  # noqa: E402
from app import app  # noqa: E402
from dataset import great_circle  # noqa: E402

client = TestClient(app)
METHODS: list[str] = ["hmm", "mcm", "segment", "mdp", "learned"]


def replay(drive: str, model: str) -> dict:
    return client.get(f"/api/match/{drive}/{model}").json()


def test_page_and_drives() -> None:
    assert "PathSnap" in client.get("/").text
    drives = client.get("/api/drives").json()
    assert [d["place"] for d in drives] == ["Veliky Novgorod", "Frolovo", "Biella", "Saku"]
    assert [d["fixes"] for d in drives] == [916, 458, 1031, 1144]
    assert all(2 <= len(d["outline"]) < 130 for d in drives)


def test_live_replay_covers_every_fix() -> None:
    reply = replay("00000067", "hmm")
    assert reply["frames"][-1]["at"] == len(reply["gps"]) == 916
    assert reply["score"]["correct_fraction"] == 1.0
    assert reply["mistakes"] == []


def test_batch_method_has_no_live_frames() -> None:
    assert replay("00000067", "segment")["frames"] is None


@pytest.mark.parametrize("model", METHODS)
def test_mistakes_add_up_to_the_score(model: str) -> None:
    """The page's list of mistakes is the benchmark's own error, in metres."""
    reply = replay("00000023", model)
    score = reply["score"]
    parts = [s for m in reply["mistakes"] for s in m["stretches"]]
    for wrong, length in ((True, "predicted_length_m"), (False, "true_length_m")):
        metres = sum(s["metres"] for s in parts if s["wrong"] == wrong)
        assert metres == pytest.approx(score[length] - score["overlap_m"], abs=1)
    assert all(m["first"] <= m["last"] < len(reply["gps"]) for m in reply["mistakes"])


@pytest.mark.parametrize("model", METHODS)
def test_decisions_belong_to_the_route(model: str) -> None:
    """Every decision names a fix, in order, and the road position chosen
    there lies on the route the method returned."""
    reply = replay("00000067", model)
    fixes = [d["fix"] for d in reply["decisions"]]
    assert fixes == sorted(fixes) and 0 <= fixes[0] and fixes[-1] < len(reply["gps"])
    lines = [np.array(part) for part in reply["route"]]
    a = np.concatenate([line[:-1] for line in lines])
    b = np.concatenate([line[1:] for line in lines])
    squash = np.array([np.cos(np.radians(a[0, 1])), 1])
    for decision in reply["decisions"]:
        spot = np.array(decision["options"][0][:2])
        along = (((spot - a) * (b - a) * squash ** 2).sum(1)
                 / np.maximum((((b - a) * squash) ** 2).sum(1), 1e-18))
        near = a + np.clip(along, 0, 1)[:, None] * (b - a)
        away = great_circle(np.full(len(near), spot[0]), np.full(len(near), spot[1]),
                            near[:, 0], near[:, 1])
        assert away.min() < 1


def test_the_vehicle_never_drives_backwards() -> None:
    reply = replay("00000067", "mcm")
    arcs: int = sum(len(part) - 1 for part in reply["route"])
    for name in ("along", "truth_along"):
        assert len(reply[name]) == len(reply["gps"])
        assert (np.diff(reply[name]) >= 0).all()
    assert reply["along"][-1] <= arcs


def test_in_order_finds_the_cheapest_line_up() -> None:
    generator = np.random.default_rng(1)
    for _ in range(50):
        cost = generator.random((4, 3))
        best = min(sum(cost[i, c] for i, c in enumerate(choice))
                   for choice in np.ndindex(3, 3, 3, 3) if list(choice) == sorted(choice))
        found = evidence.in_order(cost)
        assert (np.diff(found) >= 0).all()
        assert cost[np.arange(4), found].sum() == pytest.approx(best)


def test_road_network_and_benchmark() -> None:
    assert sum(len(line) - 1 for line in client.get("/api/roads/00000067").json()) > 2000
    reply = client.get("/api/benchmark").json()
    assert reply["drives"] == 10
    assert set(reply["scores"]) == set(METHODS)


def test_unknown_names_are_404() -> None:
    for path in ("match/nope/hmm", "match/00000067/nope", "roads/nope"):
        assert client.get(f"/api/{path}").status_code == 404


def test_everything_the_page_loads_is_served() -> None:
    page: str = client.get("/").text
    links: list[str] = re.findall(r'(?:src|href)="(/(?:static|vendor)/[^"#]+)', page)
    scripts: str = "".join(p.read_text() for p in (ROOT / "web/hosted/static/js").glob("*.js"))
    links += [f"/static/js/{name}" for name in re.findall(r'from "\./([^"]+)"', scripts)]
    assert len(set(links)) > 12
    assert all(client.get(link).status_code == 200 for link in links)
    icons: str = client.get("/vendor/icons.svg").text
    assert all(f'id="{name}"' in icons for name in re.findall(r"icons\.svg#([a-z0-9-]+)", page + scripts))
    assert client.head("/").status_code == 200


def test_scripts_only_look_up_ids_the_page_has() -> None:
    """The scripts find their parts by id; a renamed one would break the page."""
    folder: Path = ROOT / "web" / "hosted"
    scripts: str = "".join(p.read_text() for p in (folder / "static" / "js").glob("*.js"))
    ids: set[str] = set(re.findall(r'id="([^"$]+)"', (folder / "index.html").read_text() + scripts))
    wanted: set[str] = set(re.findall(r'(?:\$|getElementById)\("([\w-]+)"\)', scripts))
    assert len(wanted) > 40 and wanted <= ids, wanted - ids


def test_only_the_pages_own_files_are_served() -> None:
    for path in ("/vendor/app.py", "/static/../app.py", "/static/%2e%2e/app.py", "/static/js"):
        assert client.get(path).status_code == 404
