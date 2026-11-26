"""
Pure, dependency-free geometry and validation helpers for the polygon
editor's server side.

These intentionally mirror (but are a separate implementation from) the
algorithms in editor/static/geometry.js, which does the equivalent work in
the browser for live interaction. The server is the final authority: every
edit is re-validated here before anything is written to disk, independent
of whatever the client already checked.

Vertices throughout are lists of {"x": float, "y": float} dicts in the
SAME normalized coordinate system as convert.py's output: origin at the
polygon's bounding-box center, +x right, +y down, scaled so the longest
bounding-box dimension is 1.0.
"""

from __future__ import annotations

from typing import Optional

Point = dict  # {"x": float, "y": float}

EPS = 1e-9


# --------------------------------------------------------------------------
# Basic polygon measures
# --------------------------------------------------------------------------

def signed_area(points: list[Point]) -> float:
    """Shoelace formula. Sign depends on winding order and axis sense;
    see enforce_winding for the convention this project uses."""
    n = len(points)
    if n < 3:
        return 0.0
    total = 0.0
    for i in range(n):
        x1, y1 = points[i]["x"], points[i]["y"]
        x2, y2 = points[(i + 1) % n]["x"], points[(i + 1) % n]["y"]
        total += x1 * y2 - x2 * y1
    return total / 2.0


def polygon_area(points: list[Point]) -> float:
    return abs(signed_area(points))


def enforce_winding(points: list[Point], clockwise_image_coords: bool = True) -> list[Point]:
    """Reorder points so winding matches the project convention: clockwise
    in +x-right/+y-down axes (same convention as convert.py's
    enforce_winding_order, reimplemented here for normalized-coordinate
    dict inputs instead of pixel-space numpy arrays)."""
    area = signed_area(points)
    is_clockwise = area < 0  # y-down system: negative shoelace == clockwise
    if clockwise_image_coords and not is_clockwise:
        return list(reversed(points))
    if not clockwise_image_coords and is_clockwise:
        return list(reversed(points))
    return list(points)


# --------------------------------------------------------------------------
# Self-intersection detection
# --------------------------------------------------------------------------

def _orientation(p: Point, q: Point, r: Point) -> int:
    val = (q["y"] - p["y"]) * (r["x"] - q["x"]) - (q["x"] - p["x"]) * (r["y"] - q["y"])
    if abs(val) < EPS:
        return 0
    return 1 if val > 0 else 2


def _on_segment(p: Point, q: Point, r: Point) -> bool:
    """True if q lies on segment p-r, given p, q, r are already known
    collinear."""
    return (
        min(p["x"], r["x"]) - EPS <= q["x"] <= max(p["x"], r["x"]) + EPS
        and min(p["y"], r["y"]) - EPS <= q["y"] <= max(p["y"], r["y"]) + EPS
    )


def segments_intersect(p1: Point, p2: Point, p3: Point, p4: Point) -> bool:
    """Standard orientation-based segment intersection test, including the
    collinear-overlap edge cases."""
    o1 = _orientation(p1, p2, p3)
    o2 = _orientation(p1, p2, p4)
    o3 = _orientation(p3, p4, p1)
    o4 = _orientation(p3, p4, p2)

    if o1 != o2 and o3 != o4:
        return True

    if o1 == 0 and _on_segment(p1, p3, p2):
        return True
    if o2 == 0 and _on_segment(p1, p4, p2):
        return True
    if o3 == 0 and _on_segment(p3, p1, p4):
        return True
    if o4 == 0 and _on_segment(p3, p2, p4):
        return True

    return False


def is_self_intersecting(points: list[Point]) -> bool:
    """Checks every pair of non-adjacent edges of the (implicitly closed)
    polygon for intersection. Adjacent edges (which always share an
    endpoint) are skipped since touching at a shared vertex is normal, not
    a self-intersection."""
    n = len(points)
    if n < 4:
        return False  # a triangle can never self-intersect

    for i in range(n):
        a1, a2 = points[i], points[(i + 1) % n]
        for j in range(i + 1, n):
            b1, b2 = points[j], points[(j + 1) % n]
            # Skip edges that share a vertex (adjacent, including the
            # wrap-around pair (last edge, first edge)).
            if j == i or j == (i + 1) % n or (j + 1) % n == i:
                continue
            if segments_intersect(a1, a2, b1, b2):
                return True
    return False


# --------------------------------------------------------------------------
# Validation
# --------------------------------------------------------------------------

def validate_polygon(points: list[Point], min_area: float = 1e-6) -> tuple[bool, Optional[str]]:
    """Hard validation: things that make a polygon unusable outright.
    Returns (is_valid, error_message_or_None).

    Self-intersection is deliberately NOT a hard failure here -- it is
    checked separately (see is_self_intersecting) and surfaced to the user
    as a warning they can choose to save past, per the project's
    "detect and warn" (not "refuse") requirement for self-intersection.
    """
    if not isinstance(points, list):
        return False, "vertices must be a list"

    if len(points) < 3:
        return False, f"a polygon needs at least 3 vertices, got {len(points)}"

    for i, p in enumerate(points):
        if not isinstance(p, dict) or "x" not in p or "y" not in p:
            return False, f"vertex {i} is not a valid {{x, y}} point"
        try:
            float(p["x"])
            float(p["y"])
        except (TypeError, ValueError):
            return False, f"vertex {i} has non-numeric coordinates"

    area = polygon_area(points)
    if area < min_area:
        return False, f"polygon area ({area:.2e}) is below the minimum ({min_area:.2e}); vertices may be collinear or coincident"

    return True, None
