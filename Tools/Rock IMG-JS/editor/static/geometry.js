/**
 * Pure geometry helpers for the rock polygon editor.
 *
 * No DOM dependency -- this file runs unmodified in the browser (as a
 * plain <script> global, window.RockGeometry) and in Node for automated
 * tests (tests/test_editor_geometry.js), via the UMD-style export at the
 * bottom.
 *
 * Conventions:
 *   - "normalized" points are {x, y} in the project's documented
 *     coordinate system: origin at the polygon's bounding-box center,
 *     +x right, +y down, scaled so the longest bbox dimension is 1.0.
 *   - "pixel" points are {x, y} in SOURCE IMAGE pixel coordinates (the
 *     same space the original photograph's pixels live in).
 *   - "canvas" points are {x, y} in on-screen canvas pixel coordinates,
 *     related to image-pixel coordinates by a pan/zoom "view" transform
 *     { scale, offsetX, offsetY } such that
 *         canvas.x = pixel.x * view.scale + view.offsetX
 *         canvas.y = pixel.y * view.scale + view.offsetY
 *
 * This mirrors (as a separate implementation, by design -- see
 * editor/editor_geometry.py's module docstring) the server-side Python
 * validation logic. The server is the final authority on save; this
 * module exists so the browser can give immediate feedback without a
 * round trip.
 */

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.RockGeometry = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const EPS = 1e-9;

  // ---- coordinate conversion: normalized <-> source-image pixels --------

  function denormalizePoint(normPt, bbox) {
    const scale = Math.max(bbox.width, bbox.height);
    const cx = bbox.min_x + bbox.width / 2;
    const cy = bbox.min_y + bbox.height / 2;
    return {
      x: normPt.x * scale + cx,
      y: normPt.y * scale + cy,
    };
  }

  function normalizePoint(pixelPt, bbox) {
    const scale = Math.max(bbox.width, bbox.height);
    const cx = bbox.min_x + bbox.width / 2;
    const cy = bbox.min_y + bbox.height / 2;
    return {
      x: (pixelPt.x - cx) / scale,
      y: (pixelPt.y - cy) / scale,
    };
  }

  function denormalizePoints(normPts, bbox) {
    return normPts.map((p) => denormalizePoint(p, bbox));
  }

  function normalizePoints(pixelPts, bbox) {
    return pixelPts.map((p) => normalizePoint(p, bbox));
  }

  // ---- coordinate conversion: source-image pixels <-> canvas -----------

  function imageToCanvas(pt, view) {
    return { x: pt.x * view.scale + view.offsetX, y: pt.y * view.scale + view.offsetY };
  }

  function canvasToImage(pt, view) {
    return { x: (pt.x - view.offsetX) / view.scale, y: (pt.y - view.offsetY) / view.scale };
  }

  // ---- polygon measures ---------------------------------------------

  function signedArea(points) {
    const n = points.length;
    if (n < 3) return 0;
    let total = 0;
    for (let i = 0; i < n; i++) {
      const a = points[i];
      const b = points[(i + 1) % n];
      total += a.x * b.y - b.x * a.y;
    }
    return total / 2;
  }

  function polygonArea(points) {
    return Math.abs(signedArea(points));
  }

  function enforceWinding(points, clockwiseImageCoords = true) {
    const area = signedArea(points);
    const isClockwise = area < 0; // y-down system: negative shoelace == clockwise
    if (clockwiseImageCoords && !isClockwise) return points.slice().reverse();
    if (!clockwiseImageCoords && isClockwise) return points.slice().reverse();
    return points.slice();
  }

  // ---- self-intersection -----------------------------------------------

  function orientation(p, q, r) {
    const val = (q.y - p.y) * (r.x - q.x) - (q.x - p.x) * (r.y - q.y);
    if (Math.abs(val) < EPS) return 0;
    return val > 0 ? 1 : 2;
  }

  function onSegment(p, q, r) {
    return (
      q.x >= Math.min(p.x, r.x) - EPS &&
      q.x <= Math.max(p.x, r.x) + EPS &&
      q.y >= Math.min(p.y, r.y) - EPS &&
      q.y <= Math.max(p.y, r.y) + EPS
    );
  }

  function segmentsIntersect(p1, p2, p3, p4) {
    const o1 = orientation(p1, p2, p3);
    const o2 = orientation(p1, p2, p4);
    const o3 = orientation(p3, p4, p1);
    const o4 = orientation(p3, p4, p2);

    if (o1 !== o2 && o3 !== o4) return true;

    if (o1 === 0 && onSegment(p1, p3, p2)) return true;
    if (o2 === 0 && onSegment(p1, p4, p2)) return true;
    if (o3 === 0 && onSegment(p3, p1, p4)) return true;
    if (o4 === 0 && onSegment(p3, p2, p4)) return true;

    return false;
  }

  function isSelfIntersecting(points) {
    const n = points.length;
    if (n < 4) return false;
    for (let i = 0; i < n; i++) {
      const a1 = points[i];
      const a2 = points[(i + 1) % n];
      for (let j = i + 1; j < n; j++) {
        if (j === i || j === (i + 1) % n || (j + 1) % n === i) continue;
        const b1 = points[j];
        const b2 = points[(j + 1) % n];
        if (segmentsIntersect(a1, a2, b1, b2)) return true;
      }
    }
    return false;
  }

  function validatePolygon(points, minArea = 1e-6) {
    if (!Array.isArray(points)) return { valid: false, message: "vertices must be an array" };
    if (points.length < 3) {
      return { valid: false, message: `a polygon needs at least 3 vertices, got ${points.length}` };
    }
    for (const p of points) {
      if (typeof p.x !== "number" || typeof p.y !== "number" || Number.isNaN(p.x) || Number.isNaN(p.y)) {
        return { valid: false, message: "all vertices must have numeric x/y" };
      }
    }
    const area = polygonArea(points);
    if (area < minArea) {
      return { valid: false, message: `polygon area (${area.toExponential(2)}) is below the minimum (${minArea.toExponential(2)})` };
    }
    return { valid: true, message: null };
  }

  // ---- editing operations -------------------------------------------

  function pointToSegmentProjection(p, a, b) {
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const lenSq = abx * abx + aby * aby;
    let t = lenSq > EPS ? ((p.x - a.x) * abx + (p.y - a.y) * aby) / lenSq : 0;
    t = Math.max(0, Math.min(1, t));
    const proj = { x: a.x + t * abx, y: a.y + t * aby };
    const dx = p.x - proj.x;
    const dy = p.y - proj.y;
    return { point: proj, t, distance: Math.sqrt(dx * dx + dy * dy) };
  }

  function findNearestVertexIndex(points, p, maxDist) {
    let bestIdx = -1;
    let bestDist = maxDist;
    for (let i = 0; i < points.length; i++) {
      const dx = points[i].x - p.x;
      const dy = points[i].y - p.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d <= bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  /** Returns {edgeIndex, point} for the nearest polygon edge within
   * maxDist of p, or null. edgeIndex i means the edge from points[i] to
   * points[(i+1) % n]; `point` is where a new vertex would be inserted
   * (projected onto that edge). */
  function findNearestEdge(points, p, maxDist) {
    const n = points.length;
    let best = null;
    let bestDist = maxDist;
    for (let i = 0; i < n; i++) {
      const a = points[i];
      const b = points[(i + 1) % n];
      const { point, distance } = pointToSegmentProjection(p, a, b);
      if (distance <= bestDist) {
        bestDist = distance;
        best = { edgeIndex: i, point };
      }
    }
    return best;
  }

  function insertPointOnEdge(points, edgeIndex, point) {
    const copy = points.slice();
    copy.splice(edgeIndex + 1, 0, point);
    return copy;
  }

  function deleteVertex(points, index) {
    if (points.length <= 3) {
      throw new Error("cannot delete: polygon would have fewer than 3 vertices");
    }
    const copy = points.slice();
    copy.splice(index, 1);
    return copy;
  }

  return {
    denormalizePoint,
    normalizePoint,
    denormalizePoints,
    normalizePoints,
    imageToCanvas,
    canvasToImage,
    signedArea,
    polygonArea,
    enforceWinding,
    segmentsIntersect,
    isSelfIntersecting,
    validatePolygon,
    pointToSegmentProjection,
    findNearestVertexIndex,
    findNearestEdge,
    insertPointOnEdge,
    deleteVertex,
  };
});
