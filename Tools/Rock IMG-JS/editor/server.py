#!/usr/bin/env python3
"""
Local polygon-editor server.

Serves the static editor UI (HTML/CSS/vanilla JS), the original rock
photographs (read-only), and a small JSON API for loading/saving polygon
edits. Uses only the Python standard library -- no Flask, no database, no
build step.

Usage (run from the rock-converter project root):

    python editor/server.py
    python editor/server.py --input input --output output --port 8765

Then open http://localhost:8765/ in a browser.

This tool only reads images from --input (never writes there) and only
edits the "vertices" / "vertex_count" / "manually_edited" /
"self_intersecting" fields of the JSON files under --output/polygons/; all
other fields (image, source_dimensions, bounding_box, coordinate_convention,
simplification, convex_hull, generated_vertices, name) are preserved as-is.
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import sys
import threading
import copy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, unquote

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import editor_geometry as geo  # noqa: E402

STATIC_DIR = Path(__file__).resolve().parent / "static"

# Guards concurrent writes to the same JSON file (ThreadingHTTPServer can
# serve requests on multiple threads at once).
_WRITE_LOCK = threading.Lock()


class EditorConfig:
    def __init__(self, input_dir: Path, output_dir: Path):
        self.input_dir = input_dir
        self.polygons_dir = output_dir / "polygons"


def _json_response(handler: BaseHTTPRequestHandler, status: int, payload: dict) -> None:
    body = json.dumps(payload, indent=2).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def _load_polygon_record(path: Path) -> dict:
    with open(path, "r") as f:
        return json.load(f)


def _save_polygon_record(path: Path, record: dict) -> None:
    tmp_path = path.with_suffix(".json.tmp")
    with open(tmp_path, "w") as f:
        json.dump(record, f, indent=2)
    tmp_path.replace(path)  # atomic on POSIX; avoids truncated-file corruption


def _backfill_generated_vertices(record: dict, path: Path) -> dict:
    """If this JSON predates the editor (no generated_vertices field),
    record the current vertices as the original automatically-generated
    geometry, exactly once, before anything can edit "vertices" further.
    This is the only case where the server writes to a file outside of an
    explicit Save.
    """
    if "generated_vertices" not in record:
        record = copy.deepcopy(record)
        record["generated_vertices"] = copy.deepcopy(record["vertices"])
        _save_polygon_record(path, record)
    return record


def list_rocks(cfg: EditorConfig) -> list[dict]:
    rocks = []
    if not cfg.polygons_dir.is_dir():
        return rocks
    for json_path in sorted(cfg.polygons_dir.glob("*.json")):
        try:
            record = _load_polygon_record(json_path)
        except Exception:
            continue
        image_name = record.get("image")
        image_path = cfg.input_dir / image_name if image_name else None
        has_image = bool(image_path and image_path.is_file())
        rocks.append({
            "name": record.get("name", json_path.stem),
            "vertex_count": record.get("vertex_count", len(record.get("vertices", []))),
            "has_hull": bool(record.get("convex_hull")),
            "has_image": has_image,
            "manually_edited": bool(record.get("manually_edited", False)),
        })
    return rocks


class EditorRequestHandler(BaseHTTPRequestHandler):
    cfg: EditorConfig = None  # set by make_handler_class

    def log_message(self, fmt, *args):  # quieter default logging
        sys.stderr.write("[editor-server] " + (fmt % args) + "\n")

    # ---- routing -----------------------------------------------------

    def do_GET(self):
        parsed = urlparse(self.path)
        path = unquote(parsed.path)

        if path == "/api/rocks":
            return self._handle_list_rocks()
        if path.startswith("/api/rocks/"):
            name = path[len("/api/rocks/"):]
            return self._handle_get_rock(name)
        if path.startswith("/images/"):
            return self._handle_get_image(path[len("/images/"):])

        return self._handle_static(path)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = unquote(parsed.path)

        if path.startswith("/api/rocks/"):
            name = path[len("/api/rocks/"):]
            return self._handle_save_rock(name)

        return _json_response(self, 404, {"error": f"no such endpoint: {path}"})

    # ---- API handlers --------------------------------------------------

    def _handle_list_rocks(self):
        try:
            rocks = list_rocks(self.cfg)
        except Exception as e:
            return _json_response(self, 500, {"error": str(e)})
        return _json_response(self, 200, {"rocks": rocks})

    def _handle_get_rock(self, name: str):
        json_path = self.cfg.polygons_dir / f"{name}.json"
        if not json_path.is_file():
            return _json_response(self, 404, {"error": f"no such rock: {name}"})

        try:
            record = _load_polygon_record(json_path)
            record = _backfill_generated_vertices(record, json_path)
        except Exception as e:
            return _json_response(self, 500, {"error": f"could not load {json_path.name}: {e}"})

        image_name = record.get("image")
        image_url = f"/images/{image_name}" if image_name else None
        image_available = bool(image_name and (self.cfg.input_dir / image_name).is_file())

        response = dict(record)
        response["image_url"] = image_url
        response["image_available"] = image_available
        return _json_response(self, 200, response)

    def _handle_save_rock(self, name: str):
        json_path = self.cfg.polygons_dir / f"{name}.json"
        if not json_path.is_file():
            return _json_response(self, 404, {"error": f"no such rock: {name}"})

        length = int(self.headers.get("Content-Length", 0))
        if length <= 0:
            return _json_response(self, 400, {"error": "empty request body"})
        raw = self.rfile.read(length)

        try:
            body = json.loads(raw.decode("utf-8"))
        except Exception as e:
            return _json_response(self, 400, {"error": f"invalid JSON body: {e}"})

        vertices = body.get("vertices")
        force = bool(body.get("force", False))

        ok, err = geo.validate_polygon(vertices if isinstance(vertices, list) else [])
        if not ok:
            return _json_response(self, 400, {"error": err})

        self_intersecting = geo.is_self_intersecting(vertices)
        if self_intersecting and not force:
            return _json_response(self, 409, {
                "error": "polygon is self-intersecting",
                "self_intersecting": True,
                "message": "This polygon has self-intersecting edges. Save anyway by confirming, or fix the overlap first.",
            })

        ordered = geo.enforce_winding(vertices, clockwise_image_coords=True)
        # Round for consistency with convert.py's own output precision.
        ordered = [{"x": round(float(p["x"]), 6), "y": round(float(p["y"]), 6)} for p in ordered]

        with _WRITE_LOCK:
            try:
                record = _load_polygon_record(json_path)
                record = _backfill_generated_vertices(record, json_path)
                record["vertices"] = ordered
                record["vertex_count"] = len(ordered)
                record["manually_edited"] = True
                record["self_intersecting"] = self_intersecting
                _save_polygon_record(json_path, record)
            except Exception as e:
                return _json_response(self, 500, {"error": f"failed to save {json_path.name}: {e}"})

        return _json_response(self, 200, {
            "ok": True,
            "vertex_count": len(ordered),
            "self_intersecting": self_intersecting,
        })

    def _handle_get_image(self, filename: str):
        # No path traversal: only serve a bare filename directly under input_dir.
        safe_name = Path(filename).name
        image_path = self.cfg.input_dir / safe_name
        if not image_path.is_file():
            return _json_response(self, 404, {"error": f"no such image: {safe_name}"})

        content_type, _ = mimetypes.guess_type(str(image_path))
        data = image_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def _handle_static(self, path: str):
        if path == "/":
            path = "/index.html"

        safe_rel = Path(path.lstrip("/"))
        if ".." in safe_rel.parts:
            return _json_response(self, 403, {"error": "forbidden"})

        file_path = STATIC_DIR / safe_rel
        if not file_path.is_file():
            return _json_response(self, 404, {"error": f"not found: {path}"})

        content_type, _ = mimetypes.guess_type(str(file_path))
        data = file_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def make_handler_class(cfg: EditorConfig):
    class Handler(EditorRequestHandler):
        pass
    Handler.cfg = cfg
    return Handler


def run_server(input_dir: Path, output_dir: Path, host: str, port: int) -> ThreadingHTTPServer:
    cfg = EditorConfig(input_dir=input_dir, output_dir=output_dir)
    handler_cls = make_handler_class(cfg)
    httpd = ThreadingHTTPServer((host, port), handler_cls)
    return httpd


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the local rock polygon editor server.")
    parser.add_argument("--input", type=Path, default=Path("input"), help="Directory of source rock PNGs")
    parser.add_argument("--output", type=Path, default=Path("output"), help="Converter output directory (contains polygons/)")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()

    if not args.input.is_dir():
        print(f"ERROR: input directory does not exist: {args.input}")
        return 1
    if not (args.output / "polygons").is_dir():
        print(f"ERROR: no polygons/ directory under {args.output}; run convert.py first")
        return 1

    httpd = run_server(args.input, args.output, args.host, args.port)
    print(f"Rock polygon editor running at http://{args.host}:{args.port}/")
    print(f"  input images:   {args.input.resolve()}")
    print(f"  polygon JSON:   {(args.output / 'polygons').resolve()}")
    print("Press Ctrl+C to stop.")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
