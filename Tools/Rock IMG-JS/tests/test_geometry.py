"""
Small, dependency-light unit tests for convert.py's pure geometry helpers.

These do not require any input images -- they construct synthetic
contours/masks in memory. Run with:

    python -m pytest tests/
or simply:
    python tests/test_geometry.py
"""

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import convert as c  # noqa: E402


def test_normalize_points_centers_and_scales():
    # A 100x50 bbox starting at the image origin; longest dimension is
    # 100 -> scale = 100.
    pts = np.array([[0, 0], [100, 0], [100, 50], [0, 50]])
    normalized = c.normalize_points(pts, bbox_min_x=0, bbox_min_y=0, bbox_w=100, bbox_h=50)
    # Corners should land at +/-0.5 in x, +/-0.25 in y.
    xs = sorted(p["x"] for p in normalized)
    ys = sorted(p["y"] for p in normalized)
    assert xs[0] == -0.5 and xs[-1] == 0.5
    assert ys[0] == -0.25 and ys[-1] == 0.25


def test_normalize_points_accounts_for_bbox_not_starting_at_origin():
    # Regression test: the bounding box of a polygon's vertices in a real
    # photo almost never starts at pixel (0, 0) of the source image. The
    # center of normalization must be the bbox's actual midpoint in image
    # space, not half of its width/height.
    pts = np.array([[200, 400], [300, 400], [300, 450], [200, 450]])
    # bbox: min_x=200, min_y=400, width=100, height=50 -> true center is
    # image pixel (250, 425), NOT (50, 25).
    normalized = c.normalize_points(pts, bbox_min_x=200, bbox_min_y=400, bbox_w=100, bbox_h=50)
    xs = sorted(p["x"] for p in normalized)
    ys = sorted(p["y"] for p in normalized)
    assert xs[0] == -0.5 and xs[-1] == 0.5
    assert ys[0] == -0.25 and ys[-1] == 0.25


def test_normalize_denormalize_round_trip():
    pts = np.array([[200, 400], [300, 410], [280, 460], [210, 450]])
    xs, ys = pts[:, 0], pts[:, 1]
    bbox_min_x, bbox_min_y = float(xs.min()), float(ys.min())
    bbox_w, bbox_h = float(xs.max() - xs.min()), float(ys.max() - ys.min())

    normalized = c.normalize_points(pts, bbox_min_x, bbox_min_y, bbox_w, bbox_h)
    recovered = c.denormalize_points(normalized, bbox_min_x, bbox_min_y, bbox_w, bbox_h)

    for (ox, oy), (rx, ry) in zip(pts, recovered):
        assert abs(ox - rx) < 1e-3
        assert abs(oy - ry) < 1e-3


def test_winding_order_is_consistent_regardless_of_input_order():
    # Square, input clockwise in image coords (y-down): TL, TR, BR, BL
    square_cw = np.array([[0, 0], [10, 0], [10, 10], [0, 10]])
    # Same square, input counter-clockwise: TL, BL, BR, TR
    square_ccw = np.array([[0, 0], [0, 10], [10, 10], [10, 0]])

    out_cw = c.enforce_winding_order(square_cw, clockwise_image_coords=True)
    out_ccw = c.enforce_winding_order(square_ccw, clockwise_image_coords=True)

    area_cw = c._signed_area_x2(out_cw)
    area_ccw = c._signed_area_x2(out_ccw)

    assert area_cw < 0  # clockwise in y-down coords -> negative shoelace
    assert area_ccw < 0
    assert np.sign(area_cw) == np.sign(area_ccw)


def test_degenerate_polygon_detected_by_zero_area():
    # Three collinear points -> zero area "polygon"
    collinear = [{"x": -0.5, "y": 0.0}, {"x": 0.0, "y": 0.0}, {"x": 0.5, "y": 0.0}]
    area = c.polygon_area_from_normalized(collinear)
    assert area < 1e-9


def test_extract_silhouette_mask_removes_small_noise_blob():
    h, w = 200, 200
    alpha = np.zeros((h, w), dtype=np.uint8)
    # Main rock blob
    alpha[50:150, 50:150] = 255
    # Tiny disconnected noise speck far away
    alpha[5:8, 5:8] = 255

    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    rgba[:, :, 3] = alpha

    cfg = c.Config(morph_kernel_size=0, min_component_area_ratio=0.05)
    mask = c.extract_silhouette_mask(rgba, cfg)

    # Noise speck should be gone, main blob should remain.
    assert mask[6, 6] == 0
    assert mask[100, 100] == 255


def test_convex_hull_contains_contour_exact_when_unsimplified():
    # An L-shaped (non-convex) contour
    contour = np.array([
        [0, 0], [40, 0], [40, 20], [20, 20], [20, 40], [0, 40]
    ])
    cfg = c.Config(hull_simplify_epsilon_ratio=0.0)
    hull, tolerance = c.compute_convex_hull(contour, cfg)
    assert tolerance == 0.0
    assert c.hull_contains_contour(hull, contour, tolerance)


def test_simplify_to_target_vertex_count_hits_range_on_circle():
    # Approximate a circle with many points; simplification should reduce
    # it into the configured target vertex range.
    theta = np.linspace(0, 2 * np.pi, 200, endpoint=False)
    radius = 100
    circle = np.stack([
        (radius * np.cos(theta) + 150).astype(np.int32),
        (radius * np.sin(theta) + 150).astype(np.int32),
    ], axis=1)

    cfg = c.Config(target_vertices_min=10, target_vertices_max=25)
    simplified, eps, hit = c.simplify_to_target_vertex_count(circle, cfg)
    assert hit is True
    assert cfg.target_vertices_min <= len(simplified) <= cfg.target_vertices_max


def _run_all():
    tests = [v for k, v in globals().items() if k.startswith("test_")]
    failed = 0
    for t in tests:
        try:
            t()
            print(f"PASS {t.__name__}")
        except AssertionError as e:
            failed += 1
            print(f"FAIL {t.__name__}: {e}")
    print(f"\n{len(tests) - failed}/{len(tests)} tests passed")
    return failed


if __name__ == "__main__":
    sys.exit(1 if _run_all() else 0)
