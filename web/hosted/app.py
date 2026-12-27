"""The public demo: replay a sample drive and see how each method matches it.

Unlike `serve` + `minimal.py`, nothing is kept between requests: one request
runs one method on one drive and returns the whole replay, and the page plays
it back. That is what lets it run on a serverless host such as Vercel, where
a session's next request may reach another machine.

`build.sh` computes every replay ahead of time into `replays/`, because the
first match on a cold server spends up to half a minute compiling. Without
that folder, matching runs on request.

Run: uv run python web/hosted/app.py   (then open http://127.0.0.1:5002)
"""

import csv
import json
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
from pathlib import Path

HERE: Path = Path(__file__).resolve().parent
ROOT: Path = next(p for p in [HERE, *HERE.parents] if (p / "src" / "serve").is_dir())
sys.path[:0] = [str(HERE), str(ROOT / "src")]
# Numba stores compiled code beside the source, which a serverless host
# mounts read-only.
if os.environ.get("VERCEL"):
    os.environ.setdefault("NUMBA_CACHE_DIR", "/tmp/numba")

from fastapi import FastAPI, HTTPException, Request, Response  # noqa: E402
from fastapi.middleware.gzip import GZipMiddleware  # noqa: E402
from fastapi.responses import FileResponse  # noqa: E402

import numpy as np  # noqa: E402

import evidence  # noqa: E402
from dataset import Corpus, Folder, RoadGraph, Route  # noqa: E402
from serve import models  # noqa: E402

RESULTS: str = str(ROOT / "results")
FOLDERS: dict[str, Folder] = {
    f.name(): f for f in Corpus.from_root(ROOT / "data" / "sample").folders("demo")}
# Where each drive was recorded, looked up once from its coordinates.
PLACES: dict[str, tuple[str, str]] = {
    "00000023": ("Frolovo", "Russia"), "00000059": ("Biella", "Italy"),
    "00000067": ("Veliky Novgorod", "Russia"), "00000073": ("Saku", "Japan")}
# Everything the page may load, by its address: the page's own code in
# `static`, other people's in `vendor`.
ASSETS: dict[str, Path] = {p.relative_to(HERE).as_posix(): p for folder in ("static", "vendor")
                           for p in (HERE / folder).rglob("*") if p.is_file()}
OUTLINE: int = 60  # OWN CHOICE: about this many points in a drive's small shape
FRAMES: int = 300  # OWN CHOICE: at most this many steps in a live replay

app = FastAPI(title="PathSnap demo", docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(GZipMiddleware, minimum_size=1000)


# Nothing changes within a deployment, so the CDN may keep every answer.
KEEP: dict[str, str] = {"Cache-Control": "public, max-age=0, s-maxage=31536000",
                        "X-Content-Type-Options": "nosniff"}


@app.api_route("/", methods=["GET", "HEAD"])
def page() -> FileResponse:
    return FileResponse(HERE / "index.html", headers=KEEP)


@app.get("/static/{name:path}")
@app.get("/vendor/{name:path}")
def asset(request: Request) -> FileResponse:
    name: str = request.url.path.lstrip("/")
    if name not in ASSETS:
        raise HTTPException(404)
    return FileResponse(ASSETS[name], headers=KEEP)


@app.get("/api/drives")
def drives(response: Response) -> list[dict]:
    response.headers.update(KEEP)
    return saved("drives") or drive_list()


def saved(name: str) -> dict | list | None:
    """What `precompute` stored under this name, if it ran."""
    path: Path = ROOT / "replays" / f"{name}.json"
    return json.loads(path.read_text()) if path.exists() else None


def drive_list(scores: dict[tuple[str, str], float] | None = None) -> list[dict]:
    """The drives, shortest first. `scores` holds each (drive, method) already
    matched; the page fills in the others as they are played."""
    known: dict[tuple[str, str], float] = scores or {}
    out: list[dict] = []
    for name, folder in FOLDERS.items():
        graph = models.graph(str(folder.path))
        route = folder.route(graph)
        shape: list = [p for part in models.geometry(graph, route.arcs.tolist())["coordinates"]
                       for p in part]
        place, country = PLACES.get(name, (f"Drive {int(name)}", "Unknown"))
        out.append({"id": name, "place": place, "country": country,
                    "km": round(route.length(graph) / 1000, 1),
                    "fixes": folder.track(graph).fix_count(),
                    "outline": shape[::max(1, len(shape) // OUTLINE)] + shape[-1:],
                    "scores": {m: known[(name, m)] for m in models.MODELS
                               if (name, m) in known}})
    return sorted(out, key=lambda d: d["km"])


@app.get("/api/match/{drive}/{model}")
def match(drive: str, model: str, response: Response) -> dict:
    if drive not in FOLDERS or model not in models.MODELS:
        raise HTTPException(404, "no such drive or method")
    response.headers.update(KEEP)
    return replay(drive, model)


@lru_cache(maxsize=32)
def replay(drive: str, model: str) -> dict:
    return saved(f"{drive}_{model}") or computed(drive, model)


def computed(drive: str, model: str) -> dict:
    folder: Folder = FOLDERS[drive]
    path: str = str(folder.path)
    graph = models.graph(path)
    track = folder.track(graph)
    truth = folder.route(graph)
    fixes = [list(f) for f in zip(track.lon.tolist(), track.lat.tolist(), track.t.tolist())]

    started: float = time.perf_counter()
    done: dict = models.run_batch(model, path, RESULTS, fixes, truth.arcs.tolist())
    seconds: float = time.perf_counter() - started
    route: Route = Route(np.array(done["route"], dtype=np.int64))
    on_route: np.ndarray = evidence.placement(graph, route, track)
    on_truth: np.ndarray = evidence.placement(graph, truth, track)
    p: dict = hmm_parameters()
    return {"drive": drive, "model": model, "seconds": round(seconds, 2),
            "gps": [f[:2] for f in fixes],
            "truth": models.geometry(graph, truth.arcs.tolist())["coordinates"],
            "route": done["geometry"]["coordinates"], "score": done["score"],
            "along": on_route.round(3).tolist(), "truth_along": on_truth.round(3).tolist(),
            "decisions": evidence.decisions(model, graph, track, p["sigma"], p["beta"]),
            "mistakes": mistake_list(graph, route, truth, on_route, on_truth),
            "frames": live_frames(graph, path, fixes) if model in models.ONLINE else None}


def mistake_list(graph: RoadGraph, route: Route, truth: Route, on_route: np.ndarray,
                 on_truth: np.ndarray) -> list[dict]:
    out: list[dict] = []
    for first, last, parts in evidence.mistakes(graph, route, truth, on_route, on_truth):
        out.append({
            "first": first, "last": last, "cause": evidence.cause(graph, parts, truth),
            "stretches": [{"wrong": part.wrong, "arc": part.start,
                           "metres": round(float(graph.arc_length[part.arcs].sum()), 1),
                           "line": models.geometry(graph, part.arcs.tolist())["coordinates"][0]}
                          for part in parts]})
    return out


def hmm_parameters() -> dict:
    return json.loads((ROOT / "results" / "hmm" / "parameters.json").read_text())


@app.get("/api/roads/{drive}")
def roads(drive: str, response: Response) -> list:
    """The road network the methods search for this drive, as [lon, lat] lines."""
    if drive not in FOLDERS:
        raise HTTPException(404, "no such drive")
    response.headers.update(KEEP)
    return saved(f"{drive}_roads") or road_lines(models.graph(str(FOLDERS[drive].path)))


def road_lines(graph: RoadGraph) -> list[list[list[float]]]:
    """Every road once, joined into lines that run from junction to junction."""
    beside: dict[int, set[int]] = {}
    for a, b in zip(graph.arc_from.tolist(), graph.arc_to.tolist()):
        if a != b:
            beside.setdefault(a, set()).add(b)
            beside.setdefault(b, set()).add(a)
    ends: set[int] = {node for node in beside if len(beside[node]) != 2}
    lines: list[list[list[float]]] = []
    # From every junction and dead end first; what is left then is closed loops.
    for start in [*ends, *beside]:
        while beside[start]:
            line: list[int] = [start]
            while len(line) == 1 or (line[-1] not in ends and beside[line[-1]]):
                node: int = beside[line[-1]].pop()
                beside[node].discard(line[-1])
                line.append(node)
            lines.append([[round(float(graph.node_lon[n]), 5), round(float(graph.node_lat[n]), 5)]
                          for n in line])
    return lines


@app.get("/api/benchmark")
def benchmark(response: Response) -> dict:
    """The project's measured results, read from `results/`."""
    response.headers.update(KEEP)
    scores: dict[str, float] = {}
    for model in models.MODELS:
        with open(ROOT / "results" / "benchmark" / model / "summary.csv") as file:
            row = next(r for r in csv.DictReader(file)
                       if (r["split"], r["group"]) == ("student_test", "all"))
        scores[model] = float(row["weighted_correct_fraction"])
    return {"drives": int(row["tracks"]), "scores": scores,
            "sigma": round(hmm_parameters()["sigma"], 1)}


def live_frames(graph, path: str, fixes: list) -> list[dict]:
    """What the streaming decoder knows after each chunk of fixes: the roads
    newly settled, and the current guess for the rest."""
    decoder = models.open_online("hmm", path, RESULTS)
    chunk: int = max(1, -(-len(fixes) // FRAMES))
    frames: list[dict] = []
    for first in range(0, len(fixes), chunk):
        update = decoder.push(fixes[first:first + chunk])
        frames.append({
            "at": min(first + chunk, len(fixes)),
            "settled": models.geometry(graph, update.committed)["coordinates"],
            "guess": models.geometry(graph, update.tentative)["coordinates"]})
    return frames


def precompute(target: Path) -> None:
    target.mkdir(parents=True)
    scores: dict[tuple[str, str], float] = {}
    with ProcessPoolExecutor(max_workers=2) as pool:  # OWN CHOICE: light on any machine
        for done in pool.map(computed, *zip(*((d, m) for d in FOLDERS for m in models.MODELS))):
            scores[(done["drive"], done["model"])] = done["score"]["correct_fraction"]
            store(target / f"{done['drive']}_{done['model']}.json", done)
    for drive in FOLDERS:
        store(target / f"{drive}_roads.json",
              road_lines(models.graph(str(FOLDERS[drive].path))))
    store(target / "drives.json", drive_list(scores))


def store(path: Path, content: dict | list) -> None:
    path.write_text(json.dumps(content, separators=(",", ":")))


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "precompute":
        precompute(Path(sys.argv[2]))
        sys.exit()
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", "5002")))
