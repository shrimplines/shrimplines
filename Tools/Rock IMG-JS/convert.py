#!/usr/bin/env python3
"""
convert.py — Transparent Rock Image -> Matter.js Polygon Converter

Takes a directory of transparent-background rock PNGs and produces, for each
image:
  - a cleaned binary silhouette mask (PNG)
  - a simplified polygon contour (and, optionally, a convex hull) as JSON
  - two debug preview images (overlay on original, and polygon-only)

This tool does NOT talk to Matter.js. It only prepares geometry that is
documented to be easy to feed into Matter.Bodies.fromVertices() later.
See README.md for the integration recipe and docs/REPORT.md for the full
design discussion.

Usage:
    python convert.py --input input/ --output output/
    python convert.py --input input/ --output output/ --config config.json
    python convert.py --input input/ --output output/ --alpha-threshold 20 \
        --no-convex-hull

Run `python convert.py --help` for the full list of parameters.
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import sys
import traceback
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Optional

import numpy as np

try:
    import cv2
except ImportError:  # pragma: no cover
    print("ERROR: OpenCV (opencv-python) is required. Install with:")
    print("    pip install -r requirements.txt")
    sys.exit(1)

try:
    from PIL import Image, ImageDraw
except ImportError:  # pragma: no cover
    print("ERROR: Pillow is required. Install with:")
    print("    pip install -r requirements.txt")
    sys.exit(1)


SUPPORTED_EXTENSIONS = {".png"}


# --------------------------------------------------------------------------
# Configuration
# --------------------------------------------------------------------------

@dataclass
class Config:
    """All tunable parameters for the pipeline.

    Every field here can be overridden from a JSON config file (--config)
    and/or individual CLI flags, so the script itself never needs editing
    to change behavior.
    """

    # --- Step 1: loading / silhouette threshold ---
    # Alpha values >= this (0-255) are treated as "solid rock" pixels.
    # Antialiased edge pixels sit between 0 and 255; this threshold decides
    # where the silhouette boundary actually falls.
    alpha_threshold: int = 16

    # --- Step 2: silhouette cleanup ---
    # Morphological opening kernel size (pixels) used to remove speckle
    # noise from the alpha mask before contour extraction. 0 disables it.
    morph_kernel_size: int = 3

    # Disconnected blobs smaller than this fraction of the mask's total
    # opaque area are treated as noise and discarded. Only components at
    # or above this fraction are kept; the largest is always kept.
    min_component_area_ratio: float = 0.01

    # --- Step 3: polygon simplification ---
    # Target vertex count range for the simplified (non-convex) contour.
    # The script performs a binary search over approxPolyDP's epsilon to
    # land inside this range.
    target_vertices_min: int = 10
    target_vertices_max: int = 25

    # Safety bounds (as a fraction of the contour perimeter) for the
    # epsilon search, and how many bisection steps to try before giving up
    # and using the closest result found.
    epsilon_search_min_ratio: float = 0.0002
    epsilon_search_max_ratio: float = 0.05
    epsilon_search_iterations: int = 25

    # --- Convex hull ---
    # Whether to additionally compute a convex hull of the silhouette.
    # Matter.js collision bodies work best when convex (see README), but
    # a convex hull always loses concave detail, so it is optional and
    # kept as a SEPARATE output from the simplified contour.
    compute_convex_hull: bool = True

    # Convex hulls from noisy contours can carry many near-collinear
    # points; this epsilon (as a fraction of hull perimeter) lightly
    # simplifies the hull. Set to 0 (the default) to keep the raw hull
    # untouched, which guarantees it fully contains the original contour.
    # A nonzero value trims near-collinear hull vertices but can shave the
    # hull slightly inward on smooth curves, so the "contains contour"
    # guarantee becomes approximate (within ~epsilon) rather than exact.
    hull_simplify_epsilon_ratio: float = 0.0

    # --- Degenerate-polygon detection ---
    # A polygon with fewer than 3 vertices, or with normalized area below
    # this threshold, is flagged as degenerate and skipped.
    min_normalized_area: float = 1e-6

    # --- Output behavior ---
    overwrite_outputs: bool = True  # outputs only; source images are never touched

    @staticmethod
    def from_file(path: Path) -> "Config":
        with open(path, "r") as f:
            data = json.load(f)
        valid_fields = {f.name for f in dataclasses.fields(Config)}
        unknown = set(data.keys()) - valid_fields
        if unknown:
            raise ValueError(f"Unknown config key(s) in {path}: {sorted(unknown)}")
        return Config(**data)


# --------------------------------------------------------------------------
# Data classes for intermediate / final results
# --------------------------------------------------------------------------

@dataclass
class ProcessResult:
    name: str
    success: bool
    message: str = ""
    vertex_count: Optional[int] = None
    hull_vertex_count: Optional[int] = None


# --------------------------------------------------------------------------
# Step 1: Image loading and validation
# --------------------------------------------------------------------------

def load_rgba_image(path: Path) -> np.ndarray:
    """Load a PNG as an RGBA numpy array (H, W, 4), uint8.

    Raises ValueError with a clear message if the image is invalid or has
    no usable alpha channel.
    """
    try:
        pil_img = Image.open(path)
    except Exception as e:
        raise ValueError(f"could not open image ({e})")

    if pil_img.mode not in ("RGBA", "LA", "PA"):
        # Try to see if it at least has an alpha band some other way.
        if "A" not in pil_img.getbands():
            raise ValueError(
                f"image has no alpha channel (mode={pil_img.mode}); "
                "a transparent-background PNG is required"
            )

    pil_img = pil_img.convert("RGBA")
    arr = np.array(pil_img)  # H, W, 4

    if arr.ndim != 3 or arr.shape[2] != 4:
        raise ValueError(f"unexpected array shape after RGBA conversion: {arr.shape}")

    alpha = arr[:, :, 3]
    if alpha.max() == 0:
        raise ValueError("alpha channel is entirely transparent; no rock pixels found")

    return arr


# --------------------------------------------------------------------------
# Step 2: Silhouette extraction
# --------------------------------------------------------------------------

def extract_silhouette_mask(rgba: np.ndarray, cfg: Config) -> np.ndarray:
    """Build a clean binary mask (uint8, 0/255) of the rock silhouette from
    the alpha channel only (RGB color is intentionally ignored).
    """
    alpha = rgba[:, :, 3]
    mask = (alpha >= cfg.alpha_threshold).astype(np.uint8) * 255

    if mask.sum() == 0:
        raise ValueError(
            f"no pixels pass alpha_threshold={cfg.alpha_threshold}; "
            "try lowering alpha_threshold"
        )

    if cfg.morph_kernel_size and cfg.morph_kernel_size > 1:
        k = cfg.morph_kernel_size
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel)
        if mask.sum() == 0:
            raise ValueError(
                "morphological opening removed the entire silhouette; "
                "reduce morph_kernel_size"
            )

    # Remove small disconnected components (noise), keep the largest
    # component plus any others above the area ratio threshold.
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(
        mask, connectivity=8
    )
    if num_labels <= 1:
        raise ValueError("no connected components found in silhouette mask")

    areas = stats[1:, cv2.CC_STAT_AREA]  # exclude background label 0
    largest_idx = int(np.argmax(areas)) + 1
    largest_area = stats[largest_idx, cv2.CC_STAT_AREA]
    total_area = areas.sum()

    keep_labels = {largest_idx}
    for lbl in range(1, num_labels):
        if lbl == largest_idx:
            continue
        area = stats[lbl, cv2.CC_STAT_AREA]
        if area / max(total_area, 1) >= cfg.min_component_area_ratio:
            keep_labels.add(lbl)

    cleaned = np.isin(labels, list(keep_labels)).astype(np.uint8) * 255
    return cleaned


def extract_external_contour(mask: np.ndarray) -> np.ndarray:
    """Return the single largest external contour, shape (N, 2) int32."""
    contours, _ = cv2.findContours(
        mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE
    )
    if not contours:
        raise ValueError("no external contour found in silhouette mask")

    contour = max(contours, key=cv2.contourArea)
    if cv2.contourArea(contour) <= 0:
        raise ValueError("largest contour has zero area")

    return contour.reshape(-1, 2)


# --------------------------------------------------------------------------
# Step 3: Polygon simplification
# --------------------------------------------------------------------------

def simplify_to_target_vertex_count(
    contour: np.ndarray, cfg: Config
) -> tuple[np.ndarray, float, bool]:
    """Binary-search approxPolyDP's epsilon so the resulting polygon's
    vertex count falls within [target_vertices_min, target_vertices_max].

    Returns (simplified_points, epsilon_used, hit_target_range).
    If the search cannot land exactly inside the range within the allowed
    iterations, returns the closest candidate found and hit_target_range=False.
    """
    perimeter = cv2.arcLength(contour.reshape(-1, 1, 2).astype(np.int32), True)
    if perimeter <= 0:
        raise ValueError("contour has zero perimeter; cannot simplify")

    lo = cfg.epsilon_search_min_ratio * perimeter
    hi = cfg.epsilon_search_max_ratio * perimeter

    def approx_at(eps: float) -> np.ndarray:
        pts = cv2.approxPolyDP(
            contour.reshape(-1, 1, 2).astype(np.int32), eps, True
        )
        return pts.reshape(-1, 2)

    best_pts = approx_at(lo)
    best_diff = _distance_from_range(len(best_pts), cfg)

    # Larger epsilon -> fewer vertices. We search for an epsilon that
    # yields a vertex count within range.
    for _ in range(cfg.epsilon_search_iterations):
        mid = (lo + hi) / 2.0
        pts = approx_at(mid)
        n = len(pts)

        diff = _distance_from_range(n, cfg)
        if diff < best_diff:
            best_diff = diff
            best_pts = pts

        if cfg.target_vertices_min <= n <= cfg.target_vertices_max:
            return pts, mid, True

        if n > cfg.target_vertices_max:
            # too many vertices -> increase epsilon to simplify further
            lo = mid
        else:
            # too few vertices -> decrease epsilon to keep more detail
            hi = mid

    return best_pts, (lo + hi) / 2.0, False


def _distance_from_range(n: int, cfg: Config) -> int:
    if n < cfg.target_vertices_min:
        return cfg.target_vertices_min - n
    if n > cfg.target_vertices_max:
        return n - cfg.target_vertices_max
    return 0


def enforce_winding_order(points: np.ndarray, clockwise_image_coords: bool = True) -> np.ndarray:
    """Return points reordered so their signed area (shoelace, computed in
    image pixel coordinates where +x is right and +y is DOWN) has a
    consistent sign across every polygon this tool emits.

    With clockwise_image_coords=True (the default and documented
    convention used throughout this tool's output), the vertex order is
    clockwise as the rock silhouette is viewed normally in image-space
    (y-down). See README.md "Coordinate conventions" for why this matters
    for Matter.js integration.
    """
    area2 = _signed_area_x2(points)
    is_clockwise = area2 < 0  # in a y-down system, negative shoelace = clockwise
    if clockwise_image_coords and not is_clockwise:
        return points[::-1].copy()
    if not clockwise_image_coords and is_clockwise:
        return points[::-1].copy()
    return points


def _signed_area_x2(points: np.ndarray) -> float:
    x = points[:, 0].astype(np.float64)
    y = points[:, 1].astype(np.float64)
    return float(np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y))


def compute_convex_hull(contour: np.ndarray, cfg: Config) -> tuple[np.ndarray, float]:
    """Returns (hull_points, containment_tolerance_px).

    containment_tolerance_px is 0 for the raw, unsimplified hull (which is
    mathematically guaranteed to contain every contour point) and equal to
    the approxPolyDP epsilon actually used when hull simplification is
    enabled (since approxPolyDP never moves a kept vertex, but can drop
    vertices that bulge outward by up to epsilon, pulling the boundary
    inward by at most that amount).
    """
    hull = cv2.convexHull(contour.reshape(-1, 1, 2).astype(np.int32))
    hull = hull.reshape(-1, 2)
    tolerance = 0.0

    if cfg.hull_simplify_epsilon_ratio > 0:
        perimeter = cv2.arcLength(hull.reshape(-1, 1, 2).astype(np.int32), True)
        eps = cfg.hull_simplify_epsilon_ratio * perimeter
        simplified = cv2.approxPolyDP(
            hull.reshape(-1, 1, 2).astype(np.int32), eps, True
        ).reshape(-1, 2)
        if len(simplified) >= 3:
            hull = simplified
            tolerance = eps

    return hull, tolerance


def hull_contains_contour(hull: np.ndarray, contour: np.ndarray, tolerance: float) -> bool:
    """Sanity check: every contour point should lie on or inside the hull,
    within `tolerance` pixels (0 for an unsimplified hull, since that case
    is mathematically exact; a small positive buffer is used when the hull
    was simplified, see compute_convex_hull)."""
    hull_i32 = hull.reshape(-1, 1, 2).astype(np.int32)
    buffer_px = tolerance + 1e-6
    for pt in contour:
        dist = cv2.pointPolygonTest(hull_i32, (float(pt[0]), float(pt[1])), True)
        if dist < -buffer_px:
            return False
    return True


# --------------------------------------------------------------------------
# Step 4: Coordinate normalization
# --------------------------------------------------------------------------

def normalize_points(
    points: np.ndarray, bbox_min_x: float, bbox_min_y: float, bbox_w: float, bbox_h: float
) -> list[dict]:
    """Normalize SOURCE-IMAGE pixel-space points (i.e. coordinates as they
    appear in the original, uncropped photograph) to be centered on the
    bounding box center, scaled so the LONGEST bounding-box dimension maps
    to 1.0.

    Convention (documented in README.md):
      - Origin (0, 0) is the center of the rock's bounding box, i.e. pixel
        position (bbox_min_x + bbox_w/2, bbox_min_y + bbox_h/2) in the
        original image -- NOT pixel (0, 0) of the image itself, and not
        (bbox_w/2, bbox_h/2) unless the bounding box happens to start at
        the image's top-left corner.
      - +x points right, +y points DOWN (same sense as image pixel coords
        and as Matter.js's default rendering coordinate system).
      - Scale: 1.0 unit == max(bbox_w, bbox_h) in original source pixels.
        Aspect ratio is preserved (both axes use the SAME scale factor).

    bbox_min_x/bbox_min_y are the top-left corner of the bounding box in
    source-image pixel coordinates (i.e. min(x) / min(y) over the polygon
    whose bounding box this is) -- passing 0 for both reduces to the old
    (incorrect) behavior, which silently assumed every polygon's bounding
    box started at the image origin.
    """
    scale = max(bbox_w, bbox_h)
    if scale <= 0:
        raise ValueError("bounding box has zero size; cannot normalize")

    cx = bbox_min_x + bbox_w / 2.0
    cy = bbox_min_y + bbox_h / 2.0

    out = []
    for x, y in points:
        nx = (float(x) - cx) / scale
        ny = (float(y) - cy) / scale
        out.append({"x": round(nx, 6), "y": round(ny, 6)})
    return out


def denormalize_points(
    normalized: list[dict], bbox_min_x: float, bbox_min_y: float, bbox_w: float, bbox_h: float
) -> list[tuple[float, float]]:
    """Inverse of normalize_points: maps normalized vertices back to
    SOURCE-IMAGE pixel coordinates. Used by the editor server to overlay
    the polygon on the original photograph and to round-trip edits.
    """
    scale = max(bbox_w, bbox_h)
    if scale <= 0:
        raise ValueError("bounding box has zero size; cannot denormalize")

    cx = bbox_min_x + bbox_w / 2.0
    cy = bbox_min_y + bbox_h / 2.0

    out = []
    for p in normalized:
        x = p["x"] * scale + cx
        y = p["y"] * scale + cy
        out.append((x, y))
    return out


def polygon_area_from_normalized(points: list[dict]) -> float:
    xs = np.array([p["x"] for p in points])
    ys = np.array([p["y"] for p in points])
    return abs(float(np.sum(xs * np.roll(ys, -1) - np.roll(xs, -1) * ys))) / 2.0


# --------------------------------------------------------------------------
# Step 5: Visualization
# --------------------------------------------------------------------------

def render_overlay_preview(
    rgba: np.ndarray,
    contour_px: np.ndarray,
    hull_px: Optional[np.ndarray],
    out_path: Path,
) -> None:
    img = Image.fromarray(rgba, mode="RGBA").convert("RGB")
    draw = ImageDraw.Draw(img)

    contour_pts = [tuple(p) for p in contour_px]
    draw.line(contour_pts + [contour_pts[0]], fill=(255, 60, 60), width=3)
    for p in contour_pts:
        draw.ellipse([p[0] - 3, p[1] - 3, p[0] + 3, p[1] + 3], fill=(255, 60, 60))

    if hull_px is not None:
        hull_pts = [tuple(p) for p in hull_px]
        draw.line(hull_pts + [hull_pts[0]], fill=(40, 120, 255), width=2)
        for p in hull_pts:
            draw.ellipse([p[0] - 2, p[1] - 2, p[0] + 2, p[1] + 2], fill=(40, 120, 255))

    img.save(out_path)


def render_polygon_only_preview(
    canvas_size: tuple[int, int],
    contour_px: np.ndarray,
    hull_px: Optional[np.ndarray],
    out_path: Path,
) -> None:
    img = Image.new("RGB", canvas_size, (245, 245, 245))
    draw = ImageDraw.Draw(img)

    contour_pts = [tuple(p) for p in contour_px]
    draw.polygon(contour_pts, outline=(255, 60, 60), width=3)
    for p in contour_pts:
        draw.ellipse([p[0] - 3, p[1] - 3, p[0] + 3, p[1] + 3], fill=(255, 60, 60))

    if hull_px is not None:
        hull_pts = [tuple(p) for p in hull_px]
        draw.line(hull_pts + [hull_pts[0]], fill=(40, 120, 255), width=2)

    img.save(out_path)


# --------------------------------------------------------------------------
# Step 6 + per-image pipeline
# --------------------------------------------------------------------------

def process_image(path: Path, cfg: Config, output_dir: Path) -> ProcessResult:
    name = path.stem

    rgba = load_rgba_image(path)
    h, w = rgba.shape[0], rgba.shape[1]

    mask = extract_silhouette_mask(rgba, cfg)

    silhouette_path = output_dir / "silhouettes" / f"{name}_mask.png"
    Image.fromarray(mask).save(silhouette_path)

    contour_px = extract_external_contour(mask)

    simplified_px, epsilon_used, hit_target = simplify_to_target_vertex_count(
        contour_px, cfg
    )

    if len(simplified_px) < 3:
        return ProcessResult(name, False, "degenerate polygon: fewer than 3 vertices after simplification")

    simplified_px = enforce_winding_order(simplified_px)

    xs = simplified_px[:, 0]
    ys = simplified_px[:, 1]
    bbox_min_x = float(xs.min())
    bbox_min_y = float(ys.min())
    bbox_w = float(xs.max() - xs.min())
    bbox_h = float(ys.max() - ys.min())
    if bbox_w <= 0 or bbox_h <= 0:
        return ProcessResult(name, False, "degenerate polygon: zero-width or zero-height bounding box")

    normalized_vertices = normalize_points(simplified_px, bbox_min_x, bbox_min_y, bbox_w, bbox_h)
    area = polygon_area_from_normalized(normalized_vertices)
    if area < cfg.min_normalized_area:
        return ProcessResult(name, False, f"degenerate polygon: normalized area {area:.2e} below threshold")

    hull_px = None
    normalized_hull = None
    hull_ok = None
    if cfg.compute_convex_hull:
        hull_px, hull_tolerance = compute_convex_hull(contour_px, cfg)
        hull_px = enforce_winding_order(hull_px)
        # Same bbox origin/scale as the simplified contour, so both
        # polygons share one consistent coordinate frame.
        normalized_hull = normalize_points(hull_px, bbox_min_x, bbox_min_y, bbox_w, bbox_h)
        hull_ok = hull_contains_contour(hull_px, contour_px, hull_tolerance)

    overlay_path = output_dir / "previews" / f"{name}_overlay.png"
    polygon_only_path = output_dir / "previews" / f"{name}_polygon_only.png"
    render_overlay_preview(rgba, simplified_px, hull_px, overlay_path)
    render_polygon_only_preview((w, h), simplified_px, hull_px, polygon_only_path)

    record = {
        "name": name,
        "image": path.name,
        "source_dimensions": {"width": w, "height": h},
        "bounding_box": {
            "width": bbox_w,
            "height": bbox_h,
            # Top-left corner of the bounding box in SOURCE IMAGE pixel
            # coordinates. Needed to map normalized vertices back onto the
            # original photograph (normalized (0,0) == pixel
            # (min_x + width/2, min_y + height/2), not image pixel (0,0)).
            "min_x": bbox_min_x,
            "min_y": bbox_min_y,
        },
        "coordinate_convention": {
            "origin": "center of bounding box",
            "axes": "+x right, +y down (image pixel convention)",
            "scale": "1.0 unit == max(bounding_box.width, bounding_box.height) source pixels",
            "winding_order": "clockwise, in the +x-right/+y-down axes above",
        },
        "simplification": {
            "epsilon_px": round(epsilon_used, 4),
            "hit_target_vertex_range": hit_target,
            "target_vertex_range": [cfg.target_vertices_min, cfg.target_vertices_max],
        },
        "vertices": normalized_vertices,
        "vertex_count": len(normalized_vertices),
        "convex_hull": normalized_hull,
        "convex_hull_vertex_count": (len(normalized_hull) if normalized_hull else None),
        "convex_hull_contains_contour": hull_ok,
    }

    json_path = output_dir / "polygons" / f"{name}.json"
    if json_path.exists() and not cfg.overwrite_outputs:
        return ProcessResult(name, False, f"output already exists and overwrite_outputs=False: {json_path}")

    with open(json_path, "w") as f:
        json.dump(record, f, indent=2)

    msg = "ok" if hit_target else f"ok (vertex count {len(normalized_vertices)} outside target range; used closest achievable epsilon)"
    if hull_ok is False:
        msg += "; WARNING: convex hull did not fully contain simplified contour (check preview)"

    return ProcessResult(
        name, True, msg,
        vertex_count=len(normalized_vertices),
        hull_vertex_count=(len(normalized_hull) if normalized_hull else None),
    )


# --------------------------------------------------------------------------
# Step 7: Batch processing / CLI
# --------------------------------------------------------------------------

def find_input_images(input_dir: Path) -> list[Path]:
    return sorted(
        p for p in input_dir.iterdir()
        if p.is_file() and p.suffix.lower() in SUPPORTED_EXTENSIONS
    )


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Convert transparent rock PNGs into simplified Matter.js-ready polygon JSON."
    )
    parser.add_argument("--input", required=True, type=Path, help="Input directory of PNG images")
    parser.add_argument("--output", required=True, type=Path, help="Output directory (created if missing)")
    parser.add_argument("--config", type=Path, default=None, help="Optional JSON file overriding default parameters")

    parser.add_argument("--alpha-threshold", type=int, default=None)
    parser.add_argument("--morph-kernel-size", type=int, default=None)
    parser.add_argument("--min-component-area-ratio", type=float, default=None)
    parser.add_argument("--target-vertices-min", type=int, default=None)
    parser.add_argument("--target-vertices-max", type=int, default=None)
    parser.add_argument("--hull-simplify-epsilon-ratio", type=float, default=None)

    hull_group = parser.add_mutually_exclusive_group()
    hull_group.add_argument("--convex-hull", dest="convex_hull", action="store_true", default=None)
    hull_group.add_argument("--no-convex-hull", dest="convex_hull", action="store_false", default=None)

    parser.add_argument(
        "--no-overwrite-outputs", dest="overwrite_outputs", action="store_false", default=None,
        help="Fail instead of overwriting an existing output JSON for the same rock name",
    )

    return parser


def apply_cli_overrides(cfg: Config, args: argparse.Namespace) -> Config:
    overrides = {}
    for field in (
        "alpha_threshold", "morph_kernel_size", "min_component_area_ratio",
        "target_vertices_min", "target_vertices_max", "hull_simplify_epsilon_ratio",
    ):
        val = getattr(args, field)
        if val is not None:
            overrides[field] = val
    if args.convex_hull is not None:
        overrides["compute_convex_hull"] = args.convex_hull
    if args.overwrite_outputs is not None:
        overrides["overwrite_outputs"] = args.overwrite_outputs
    return dataclasses.replace(cfg, **overrides)


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()

    if args.config:
        try:
            cfg = Config.from_file(args.config)
        except Exception as e:
            print(f"ERROR: could not load config file {args.config}: {e}")
            return 1
    else:
        cfg = Config()

    cfg = apply_cli_overrides(cfg, args)

    input_dir: Path = args.input
    output_dir: Path = args.output

    if not input_dir.is_dir():
        print(f"ERROR: input directory does not exist: {input_dir}")
        return 1

    try:
        if input_dir.resolve() == output_dir.resolve():
            print("ERROR: --output must not be the same directory as --input (source images would be at risk)")
            return 1
    except Exception:
        pass

    for sub in ("polygons", "previews", "silhouettes"):
        (output_dir / sub).mkdir(parents=True, exist_ok=True)

    images = find_input_images(input_dir)
    if not images:
        print(f"No supported images ({', '.join(sorted(SUPPORTED_EXTENSIONS))}) found in {input_dir}")
        return 1

    print(f"Found {len(images)} image(s) in {input_dir}")
    print(f"Config: {json.dumps(asdict(cfg), indent=2)}")
    print()

    results: list[ProcessResult] = []
    for path in images:
        try:
            result = process_image(path, cfg, output_dir)
        except Exception as e:
            traceback.print_exc()
            result = ProcessResult(path.stem, False, f"{type(e).__name__}: {e}")
        results.append(result)

        status = "OK  " if result.success else "FAIL"
        print(f"[{status}] {result.name}: {result.message}")

    succeeded = [r for r in results if r.success]
    failed = [r for r in results if not r.success]

    print()
    print(f"Summary: {len(succeeded)} succeeded, {len(failed)} failed out of {len(results)} total")
    if failed:
        print("Failed files:")
        for r in failed:
            print(f"  - {r.name}: {r.message}")

    return 0 if not failed else 2


if __name__ == "__main__":
    sys.exit(main())
