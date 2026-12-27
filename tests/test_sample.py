"""Checks that need only the repository: the four public drives in
data/sample against the routes saved in results/executor_test, and the
server and demo page running on them."""

import csv
import io
import multiprocessing
import os
import signal
import sys
import time
from pathlib import Path

import pytest

from dataset import Corpus, Folder
from hmm.online import OnlineHMM
from serve.app import create_app
from serve.models import MODELS, open_online, run_batch

ROOT: Path = Path(__file__).resolve().parent.parent
SAMPLE: Path = ROOT / "data" / "sample"
RESULTS: Path = ROOT / "results"
FOLDERS: list[Folder] = Corpus.from_root(SAMPLE).folders("demo")


def fixes_of(folder: Folder) -> list[list[float]]:
    track = folder.track(folder.graph())
    return [list(fix) for fix in zip(track.lon.tolist(), track.lat.tolist(),
                                     track.t.tolist())]


def saved_route(model: str, name: str) -> list[int]:
    path = (RESULTS / "executor_test" / model / "routes" / "executor_test"
            / f"{name}.route")
    return [int(arc) for arc in path.read_text().split()]


def saved_score(model: str, name: str) -> float:
    path = RESULTS / "executor_test" / "benchmark" / model / "per_track.csv"
    with path.open(newline="") as handle:
        return next(float(row["correct_fraction"]) for row in csv.DictReader(handle)
                    if row["id"] == name)


@pytest.mark.parametrize("folder", FOLDERS, ids=lambda f: f.name())
@pytest.mark.parametrize("model", MODELS)
def test_routes_match_the_saved_results(model: str, folder: Folder) -> None:
    done = run_batch(model, str(folder.path), str(RESULTS), fixes_of(folder),
                     folder.route(folder.graph()).arcs.tolist())
    if model == "mcm":
        # A road's two directions can tie, and rounding, which differs between
        # platforms, then picks one: compare the score, not the arcs.
        assert done["score"]["correct_fraction"] == pytest.approx(
            saved_score(model, folder.name()), abs=0.02)
        return
    assert done["route"] == saved_route(model, folder.name())


@pytest.mark.parametrize("folder", FOLDERS, ids=lambda f: f.name())
def test_streaming_equals_batch(folder: Folder) -> None:
    online: OnlineHMM = open_online("hmm", str(folder.path), str(RESULTS))
    committed: list[int] = []
    for fix in fixes_of(folder):
        committed += online.push([fix]).committed
    route = online.finish()[0].arcs.tolist()
    assert route == saved_route("hmm", folder.name())
    assert route[:len(committed)] == committed


@pytest.fixture(scope="module")
def server(tmp_path_factory):
    results: Path = tmp_path_factory.mktemp("results")
    (results / "hmm").symlink_to(RESULTS / "hmm")
    app = create_app(SAMPLE, results, ROOT / "src", 1, 1)
    return app.test_client(), results / "serve" / "maps"


def test_ready_only_after_warm_up(server) -> None:
    client, _ = server
    until: float = time.monotonic() + 90
    while not client.get("/v1/health").get_json()["ready"]:
        assert time.monotonic() < until, "never became ready"
        time.sleep(0.2)


def test_session_end_to_end(server) -> None:
    client, _ = server
    folder: Folder = FOLDERS[0]
    row = next(r for r in client.get("/v1/corpus").get_json() if r["id"] == folder.name())
    sid = client.post("/v1/sessions", json={
        "map_id": row["map_id"], "models": ["hmm", "learned"]}).get_json()["session_id"]
    fixes = fixes_of(folder)
    for seq in range(0, len(fixes), 100):
        reply = client.post(f"/v1/sessions/{sid}/fixes",
                            json={"seq": seq, "fixes": fixes[seq:seq + 100]})
        assert reply.status_code == 200
    done = client.post(f"/v1/sessions/{sid}/finish?wait=30").get_json()
    for model in ["hmm", "learned"]:
        assert done["results"][model]["route"] == saved_route(model, folder.name())


@pytest.mark.parametrize("nodes, arcs", [
    (b"8 49\n8.001 49\n", b"0 " + b"9" * 30 + b"\n"),   # overflows an int64
    (b"8 49\n", b""), (b"", b""), (b"8 49\n", b"0 5\n"),
    (b"nan 49\n8 49\n", b"0 1\n"), (b"\xff\xfe", b"0 1\n")])
def test_bad_map_is_refused_and_not_kept(server, nodes: bytes, arcs: bytes) -> None:
    client, store = server
    reply = client.post("/v1/maps", data={"nodes": (io.BytesIO(nodes), "n"),
                                          "arcs": (io.BytesIO(arcs), "a")})
    assert reply.status_code == 400
    assert reply.get_json()["error"]["code"] == "invalid_map"
    assert list(store.iterdir()) == []


def test_good_map_is_stored_once(server) -> None:
    client, store = server
    for status in [201, 200]:
        reply = client.post("/v1/maps", data={
            "nodes": (io.BytesIO(b"8 49\n8.001 49\n"), "n"),
            "arcs": (io.BytesIO(b"0 1\n"), "a")})
        assert reply.status_code == status
    assert [p.name for p in store.iterdir()] == [reply.get_json()["map_id"]]


def test_demo_page_passes_on_only_its_own_calls() -> None:
    sys.path.insert(0, str(ROOT / "web"))
    from minimal import ALLOWED
    for path in ["corpus", "models", "corpus/demo/00000067/track", "sessions/aB_-1"]:
        assert ALLOWED["GET"].fullmatch(path)
    for path in ["sessions", "sessions/aB_-1/fixes", "sessions/aB_-1/finish"]:
        assert ALLOWED["POST"].fullmatch(path)
    for path in ["maps/x", "sessions/../maps/x", "sessions/..", "corpusx", "health"]:
        assert not ALLOWED["GET"].fullmatch(path)
        assert not ALLOWED["POST"].fullmatch(path)


def test_track_33_uses_its_documented_tolerance() -> None:
    from mdp.hyperparameters import SIMPLIFY_TOLERANCE, TRACK_TOLERANCE
    assert SIMPLIFY_TOLERANCE == 5.0 and TRACK_TOLERANCE == {"00000033": 20.0}


MAP: str = "the sample drive's map"    # stands for its id in the cases below


@pytest.mark.parametrize("body", [
    {"map_id": [1], "models": ["hmm"]},
    {"map_id": MAP, "models": [{}]},
    {"map_id": MAP, "models": ["hmm"], "options": [1]},
    {"map_id": MAP, "models": ["hmm"], "options": {"truth": "x"}},
    {"map_id": MAP, "models": ["hmm"], "options": {"truth": [10 ** 30]}},
    {"map_id": MAP, "models": ["hmm"], "options": {"truth": [-1]}},
    {"map_id": MAP, "models": ["hmm"], "options": {"truth": {"corpus": {"split": []}}}}])
def test_malformed_session_is_refused(server, body: dict) -> None:
    client, _ = server
    if body["map_id"] == MAP:
        body = body | {"map_id": client.get("/v1/corpus").get_json()[0]["map_id"]}
    reply = client.post("/v1/sessions", json=body)
    assert reply.status_code in (400, 404) and "error" in reply.get_json()


def start(client, models: list[str]) -> str:
    row = client.get("/v1/corpus").get_json()[0]
    reply = client.post("/v1/sessions", json={"map_id": row["map_id"], "models": models})
    assert reply.status_code == 201, reply.get_json()
    return reply.get_json()["session_id"]


@pytest.mark.parametrize("fix", [[10 ** 400, 1, 1], [True, True, True], [1, 2], "x"])
def test_malformed_fix_is_refused(server, fix) -> None:
    client, _ = server
    reply = client.post(f"/v1/sessions/{start(client, ['hmm'])}/fixes",
                        json={"seq": 0, "fixes": [fix]})
    assert reply.status_code == 400


def test_drive_off_the_map_ends_quickly() -> None:
    fixes = [[100 + i * 1e-4, 10.0, float(i)] for i in range(5)]
    began: float = time.monotonic()
    for model in ["hmm", "mcm", "segment"]:
        run_batch(model, str(FOLDERS[0].path), str(RESULTS), fixes, None)
    for model in ["mdp", "learned"]:
        with pytest.raises(Exception, match="no road within"):
            run_batch(model, str(FOLDERS[0].path), str(RESULTS), fixes, None)
    assert time.monotonic() - began < 30


def test_finished_sessions_make_room(server) -> None:
    client, _ = server
    fix = fixes_of(FOLDERS[0])[:1]
    for _ in range(70):    # the server holds 64
        sid = start(client, ["hmm"])
        client.post(f"/v1/sessions/{sid}/fixes", json={"seq": 0, "fixes": fix})
        assert client.post(f"/v1/sessions/{sid}/finish").status_code == 200


def test_server_recovers_when_its_processes_die(server) -> None:
    client, _ = server
    for process in multiprocessing.active_children():
        os.kill(process.pid, signal.SIGKILL)
    time.sleep(0.5)
    fixes = fixes_of(FOLDERS[0])[:50]
    sid = start(client, ["hmm", "segment"])
    client.post(f"/v1/sessions/{sid}/fixes", json={"seq": 0, "fixes": fixes})
    done = client.post(f"/v1/sessions/{sid}/finish?wait=30").get_json()
    assert [done["results"][m]["status"] for m in ["hmm", "segment"]] == ["done"] * 2
