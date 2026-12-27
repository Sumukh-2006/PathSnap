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

import json
import os
import sys
import time
from functools import lru_cache
from pathlib import Path

HERE: Path = Path(__file__).resolve().parent
ROOT: Path = next(p for p in [HERE, *HERE.parents] if (p / "src" / "serve").is_dir())
sys.path.insert(0, str(ROOT / "src"))
# Numba stores compiled code beside the source, which a serverless host
# mounts read-only.
if os.environ.get("VERCEL"):
    os.environ.setdefault("NUMBA_CACHE_DIR", "/tmp/numba")

from fastapi import FastAPI, HTTPException, Response  # noqa: E402
from fastapi.middleware.gzip import GZipMiddleware  # noqa: E402
from fastapi.responses import FileResponse  # noqa: E402

from dataset import Corpus, Folder  # noqa: E402
from serve import models  # noqa: E402

RESULTS: str = str(ROOT / "results")
FOLDERS: dict[str, Folder] = {
    f.name(): f for f in Corpus.from_root(ROOT / "data" / "sample").folders("demo")}
FRAMES: int = 300  # OWN CHOICE: at most this many steps in a live replay

app = FastAPI(title="PathSnap demo", docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(GZipMiddleware, minimum_size=1000)


@app.get("/")
def page() -> FileResponse:
    return FileResponse(HERE / "index.html")


@app.get("/api/drives")
def drives() -> list[dict]:
    out: list[dict] = []
    for name, folder in FOLDERS.items():
        graph = models.graph(str(folder.path))
        out.append({"id": name, "fixes": folder.track(graph).fix_count(),
                    "km": round(folder.route(graph).length(graph) / 1000, 1)})
    return sorted(out, key=lambda d: d["km"])


@app.get("/api/match/{drive}/{model}")
def match(drive: str, model: str, response: Response) -> dict:
    if drive not in FOLDERS or model not in models.MODELS:
        raise HTTPException(404, "no such drive or method")
    # The answer never changes within a deployment, so the CDN may keep it.
    response.headers["Cache-Control"] = "public, max-age=0, s-maxage=31536000"
    return replay(drive, model)


@lru_cache(maxsize=32)
def replay(drive: str, model: str) -> dict:
    saved: Path = ROOT / "replays" / f"{drive}_{model}.json"
    if saved.exists():
        return json.loads(saved.read_text())
    return computed(drive, model)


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
    return {"drive": drive, "model": model, "seconds": round(seconds, 2),
            "gps": [f[:2] for f in fixes],
            "truth": models.geometry(graph, truth.arcs.tolist())["coordinates"],
            "route": done["geometry"]["coordinates"], "score": done["score"],
            "frames": live_frames(graph, path, fixes) if model in models.ONLINE else None}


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
    for drive in FOLDERS:
        for model in models.MODELS:
            (target / f"{drive}_{model}.json").write_text(json.dumps(computed(drive, model)))


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "precompute":
        precompute(Path(sys.argv[2]))
        sys.exit()
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", "5002")))
