/**
 * Tests for editor/static/geometry.js (coordinate conversion, winding
 * order, self-intersection detection, edge/vertex hit-testing, insert and
 * delete). Run with: node tests/test_editor_geometry.js
 */

const path = require("path");
const G = require(path.join(__dirname, "..", "editor", "static", "geometry.js"));

let failures = 0;
let total = 0;

function assertClose(actual, expected, msg, tol = 1e-6) {
  total++;
  if (Math.abs(actual - expected) > tol) {
    failures++;
    console.log(`FAIL ${msg}: expected ${expected}, got ${actual}`);
  } else {
    console.log(`PASS ${msg}`);
  }
}

function assertTrue(cond, msg) {
  total++;
  if (!cond) {
    failures++;
    console.log(`FAIL ${msg}`);
  } else {
    console.log(`PASS ${msg}`);
  }
}

// ---- normalize / denormalize round trip, bbox NOT at image origin -----

(function () {
  const bbox = { min_x: 200, min_y: 400, width: 100, height: 50 };
  const pixelPts = [
    { x: 200, y: 400 },
    { x: 300, y: 400 },
    { x: 300, y: 450 },
    { x: 200, y: 450 },
  ];
  const normalized = G.normalizePoints(pixelPts, bbox);
  const xs = normalized.map((p) => p.x).sort((a, b) => a - b);
  const ys = normalized.map((p) => p.y).sort((a, b) => a - b);
  assertClose(xs[0], -0.5, "normalize: min x is -0.5 (bbox not at image origin)");
  assertClose(xs[xs.length - 1], 0.5, "normalize: max x is 0.5");
  assertClose(ys[0], -0.25, "normalize: min y is -0.25");
  assertClose(ys[ys.length - 1], 0.25, "normalize: max y is 0.25");

  const recovered = G.denormalizePoints(normalized, bbox);
  for (let i = 0; i < pixelPts.length; i++) {
    assertClose(recovered[i].x, pixelPts[i].x, `round-trip x[${i}]`);
    assertClose(recovered[i].y, pixelPts[i].y, `round-trip y[${i}]`);
  }
})();

// ---- image <-> canvas view transform round trip ------------------------

(function () {
  const view = { scale: 0.73, offsetX: 50, offsetY: -20 };
  const pixelPt = { x: 345.2, y: 110.8 };
  const canvasPt = G.imageToCanvas(pixelPt, view);
  const back = G.canvasToImage(canvasPt, view);
  assertClose(back.x, pixelPt.x, "imageToCanvas/canvasToImage round trip x");
  assertClose(back.y, pixelPt.y, "imageToCanvas/canvasToImage round trip y");
})();

// ---- winding order ------------------------------------------------

(function () {
  const squareCW = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  const squareCCW = [{ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 0 }];

  const outCW = G.enforceWinding(squareCW, true);
  const outCCW = G.enforceWinding(squareCCW, true);
  assertTrue(G.signedArea(outCW) < 0, "enforceWinding: CW input stays negative-area (clockwise)");
  assertTrue(G.signedArea(outCCW) < 0, "enforceWinding: CCW input becomes negative-area too");
})();

// ---- self-intersection -----------------------------------------------

(function () {
  const square = [{ x: -0.5, y: -0.5 }, { x: 0.5, y: -0.5 }, { x: 0.5, y: 0.5 }, { x: -0.5, y: 0.5 }];
  assertTrue(!G.isSelfIntersecting(square), "simple square is not self-intersecting");

  const crossing = [
    { x: -0.5, y: -0.5 },
    { x: 0.6, y: -0.4 },
    { x: -0.4, y: 0.5 },
    { x: 0.5, y: 0.5 },
    { x: -0.5, y: -0.1 },
  ];
  assertTrue(G.isSelfIntersecting(crossing), "asymmetric crossing pentagon IS self-intersecting");
  assertTrue(G.polygonArea(crossing) > 1e-3, "crossing pentagon has non-trivial net area (not a canceling bowtie)");
})();

// ---- validation ------------------------------------------------------

(function () {
  const tooFew = [{ x: 0, y: 0 }, { x: 1, y: 1 }];
  const r1 = G.validatePolygon(tooFew);
  assertTrue(!r1.valid, "validatePolygon rejects < 3 vertices");

  const collinear = [{ x: -0.5, y: 0 }, { x: 0, y: 0 }, { x: 0.5, y: 0 }];
  const r2 = G.validatePolygon(collinear);
  assertTrue(!r2.valid, "validatePolygon rejects zero-area collinear points");

  const good = [{ x: -0.5, y: -0.5 }, { x: 0.5, y: -0.5 }, { x: 0.5, y: 0.5 }, { x: -0.5, y: 0.5 }];
  const r3 = G.validatePolygon(good);
  assertTrue(r3.valid, "validatePolygon accepts a normal square");
})();

// ---- vertex / edge hit testing and insert / delete ---------------------

(function () {
  const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];

  const nearIdx = G.findNearestVertexIndex(square, { x: 0.2, y: 0.1 }, 2);
  assertTrue(nearIdx === 0, "findNearestVertexIndex finds vertex 0 within radius");

  const farIdx = G.findNearestVertexIndex(square, { x: 5, y: 5 }, 2);
  assertTrue(farIdx === -1, "findNearestVertexIndex returns -1 when nothing is in range");

  const edge = G.findNearestEdge(square, { x: 5, y: 0.3 }, 2);
  assertTrue(edge !== null && edge.edgeIndex === 0, "findNearestEdge finds the bottom edge (index 0)");
  assertClose(edge.point.y, 0, "findNearestEdge projects onto the edge (y stays 0)");

  const withInserted = G.insertPointOnEdge(square, 0, { x: 5, y: 0 });
  assertTrue(withInserted.length === 5, "insertPointOnEdge adds one vertex");
  assertClose(withInserted[1].x, 5, "insertPointOnEdge places the new point right after edgeIndex");

  const afterDelete = G.deleteVertex(square, 0);
  assertTrue(afterDelete.length === 3, "deleteVertex removes exactly one vertex");

  let threw = false;
  try {
    G.deleteVertex([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }], 0);
  } catch (e) {
    threw = true;
  }
  assertTrue(threw, "deleteVertex refuses to go below 3 vertices");
})();

console.log(`\n${total - failures}/${total} tests passed`);
process.exit(failures ? 1 : 0);
