"""The public demo's API, on the sample drives."""

import sys
from pathlib import Path

from fastapi.testclient import TestClient

ROOT: Path = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "web" / "hosted"))

from app import app  # noqa: E402

client = TestClient(app)


def test_page_and_drives() -> None:
    assert "PathSnap" in client.get("/").text
    assert len(client.get("/api/drives").json()) == 4


def test_live_replay_covers_every_fix() -> None:
    reply = client.get("/api/match/00000067/hmm").json()
    assert reply["frames"][-1]["at"] == len(reply["gps"]) == 916
    assert reply["score"]["correct_fraction"] == 1.0


def test_batch_method_has_no_live_frames() -> None:
    assert client.get("/api/match/00000067/segment").json()["frames"] is None


def test_unknown_names_are_404() -> None:
    assert client.get("/api/match/nope/hmm").status_code == 404
    assert client.get("/api/match/00000067/nope").status_code == 404
