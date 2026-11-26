"""
Tests for the polygon editor's server-side logic:
  1. Pure validation/geometry functions in editor/editor_geometry.py.
  2. The live HTTP server's save/validate/persist behavior, by actually
     starting editor/server.py as a subprocess against a throwaway copy
     of the sample rock data and hitting it with real HTTP requests
     (urllib, stdlib only -- no `requests` dependency).

Run with:
    python tests/test_editor_server.py
"""

import json
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "editor"))

import editor_geometry as geo  # noqa: E402


# --------------------------------------------------------------------------
# Part 1: pure function tests (no server, no I/O)
# --------------------------------------------------------------------------

def test_polygon_area_and_signed_area():
    square = [{"x": -0.5, "y": -0.5}, {"x": 0.5, "y": -0.5}, {"x": 0.5, "y": 0.5}, {"x": -0.5, "y": 0.5}]
    assert abs(geo.polygon_area(square) - 1.0) < 1e-9


def test_enforce_winding_is_idempotent_and_consistent():
    cw = [{"x": 0, "y": 0}, {"x": 10, "y": 0}, {"x": 10, "y": 10}, {"x": 0, "y": 10}]
    ccw = [{"x": 0, "y": 0}, {"x": 0, "y": 10}, {"x": 10, "y": 10}, {"x": 10, "y": 0}]
    out1 = geo.enforce_winding(cw)
    out2 = geo.enforce_winding(ccw)
    assert geo.signed_area(out1) < 0
    assert geo.signed_area(out2) < 0
    # idempotent
    assert geo.enforce_winding(out1) == out1


def test_is_self_intersecting_simple_polygon_false():
    square = [{"x": -0.5, "y": -0.5}, {"x": 0.5, "y": -0.5}, {"x": 0.5, "y": 0.5}, {"x": -0.5, "y": 0.5}]
    assert geo.is_self_intersecting(square) is False


def test_is_self_intersecting_crossing_polygon_true():
    crossing = [
        {"x": -0.5, "y": -0.5},
        {"x": 0.6, "y": -0.4},
        {"x": -0.4, "y": 0.5},
        {"x": 0.5, "y": 0.5},
        {"x": -0.5, "y": -0.1},
    ]
    assert geo.is_self_intersecting(crossing) is True
    assert geo.polygon_area(crossing) > 1e-3  # not a canceling symmetric bowtie


def test_validate_polygon_rejects_too_few_vertices():
    ok, err = geo.validate_polygon([{"x": 0, "y": 0}, {"x": 1, "y": 1}])
    assert ok is False
    assert "3 vertices" in err


def test_validate_polygon_rejects_zero_area():
    ok, err = geo.validate_polygon([{"x": -0.5, "y": 0}, {"x": 0, "y": 0}, {"x": 0.5, "y": 0}])
    assert ok is False
    assert "area" in err


def test_validate_polygon_accepts_normal_polygon():
    square = [{"x": -0.5, "y": -0.5}, {"x": 0.5, "y": -0.5}, {"x": 0.5, "y": 0.5}, {"x": -0.5, "y": 0.5}]
    ok, err = geo.validate_polygon(square)
    assert ok is True
    assert err is None


# --------------------------------------------------------------------------
# Part 2: live-server integration tests
# --------------------------------------------------------------------------

class ServerFixture:
    """Starts editor/server.py against a throwaway copy of input/+output/
    so these tests never touch the real project data, then tears it down.
    """

    def __init__(self, port=8799):
        self.port = port
        self.tmp_dir = None
        self.process = None

    def __enter__(self):
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="rock_editor_test_"))
        input_dir = self.tmp_dir / "input"
        output_dir = self.tmp_dir / "output"
        shutil.copytree(ROOT / "input", input_dir)
        shutil.copytree(ROOT / "output", output_dir)

        self.process = subprocess.Popen(
            [
                sys.executable, str(ROOT / "editor" / "server.py"),
                "--input", str(input_dir),
                "--output", str(output_dir),
                "--port", str(self.port),
            ],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        )
        self._wait_until_ready()
        return self

    def _wait_until_ready(self, timeout=5.0):
        deadline = time.time() + timeout
        last_err = None
        while time.time() < deadline:
            try:
                self.get("/api/rocks")
                return
            except Exception as e:
                last_err = e
                time.sleep(0.1)
        raise RuntimeError(f"server never became ready: {last_err}")

    def get(self, path):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{self.port}{path}", timeout=5) as resp:
                return resp.status, json.loads(resp.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def post(self, path, payload):
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}{path}", data=data,
            headers={"Content-Type": "application/json"}, method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def polygon_path(self, name):
        return self.tmp_dir / "output" / "polygons" / f"{name}.json"

    def __exit__(self, *exc):
        if self.process:
            self.process.terminate()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill()
        if self.tmp_dir and self.tmp_dir.exists():
            shutil.rmtree(self.tmp_dir, ignore_errors=True)


def test_list_rocks_returns_the_sample_rock():
    with ServerFixture() as srv:
        status, data = srv.get("/api/rocks")
        assert status == 200
        names = [r["name"] for r in data["rocks"]]
        assert "rock_01" in names


def test_get_rock_backfills_generated_vertices():
    with ServerFixture() as srv:
        status, data = srv.get("/api/rocks/rock_01")
        assert status == 200
        assert "generated_vertices" in data
        assert data["vertices"] == data["generated_vertices"]
        assert data["image_url"] == "/images/rock_01.png"
        assert data["image_available"] is True


def test_save_valid_edit_persists_and_preserves_metadata():
    with ServerFixture() as srv:
        _, before = srv.get("/api/rocks/rock_01")
        edited = [dict(p) for p in before["vertices"]]
        edited[0]["x"] = round(edited[0]["x"] + 0.02, 6)

        status, result = srv.post("/api/rocks/rock_01", {"vertices": edited})
        assert status == 200
        assert result["ok"] is True
        assert result["self_intersecting"] is False

        on_disk = json.loads(srv.polygon_path("rock_01").read_text())
        assert on_disk["manually_edited"] is True
        assert on_disk["self_intersecting"] is False
        assert on_disk["generated_vertices"] == before["generated_vertices"]
        assert on_disk["image"] == before["image"]
        assert on_disk["coordinate_convention"] == before["coordinate_convention"]
        assert on_disk["bounding_box"] == before["bounding_box"]
        assert on_disk["vertices"] != before["vertices"]


def test_save_rejects_too_few_vertices():
    with ServerFixture() as srv:
        status, result = srv.post("/api/rocks/rock_01", {"vertices": [{"x": 0, "y": 0}, {"x": 1, "y": 1}]})
        assert status == 400
        assert "3 vertices" in result["error"]

        # File on disk must be untouched by the rejected save.
        _, after = srv.get("/api/rocks/rock_01")
        assert len(after["vertices"]) >= 3


def test_save_self_intersecting_requires_force():
    crossing = [
        {"x": -0.5, "y": -0.5},
        {"x": 0.6, "y": -0.4},
        {"x": -0.4, "y": 0.5},
        {"x": 0.5, "y": 0.5},
        {"x": -0.5, "y": -0.1},
    ]
    with ServerFixture() as srv:
        status, result = srv.post("/api/rocks/rock_01", {"vertices": crossing})
        assert status == 409
        assert result["self_intersecting"] is True

        on_disk = json.loads(srv.polygon_path("rock_01").read_text())
        assert on_disk.get("self_intersecting") in (None, False)  # unchanged by rejected save

        status2, result2 = srv.post("/api/rocks/rock_01", {"vertices": crossing, "force": True})
        assert status2 == 200
        assert result2["self_intersecting"] is True

        on_disk2 = json.loads(srv.polygon_path("rock_01").read_text())
        assert on_disk2["self_intersecting"] is True
        assert on_disk2["vertex_count"] == len(crossing)


def test_get_unknown_rock_is_404():
    with ServerFixture() as srv:
        status, result = srv.get("/api/rocks/does_not_exist")
        assert status == 404


def _run_all():
    tests = [v for k, v in list(globals().items()) if k.startswith("test_")]
    failed = 0
    for t in tests:
        try:
            t()
            print(f"PASS {t.__name__}")
        except Exception as e:
            failed += 1
            print(f"FAIL {t.__name__}: {type(e).__name__}: {e}")
    print(f"\n{len(tests) - failed}/{len(tests)} tests passed")
    return failed


if __name__ == "__main__":
    sys.exit(1 if _run_all() else 0)
