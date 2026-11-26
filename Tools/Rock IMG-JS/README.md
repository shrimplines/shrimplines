# Rock Converter

Converts transparent-background rock photographs (PNG, RGBA) into simplified
polygon geometry suitable for later use as Matter.js rigid bodies.

This tool is a **standalone preprocessing step**. It does not run Matter.js,
build a website, or touch any other project files — it only reads a folder
of PNGs and writes JSON + debug preview images.

## Installation

```bash
cd rock-converter
python3 -m venv venv && source venv/bin/activate   # optional but recommended
pip install -r requirements.txt
```

Requires Python 3.9+.

## Usage

```bash
python convert.py --input input/ --output output/
```

- `--input` — directory containing transparent PNG rock images (one rock
  per image).
- `--output` — directory to write results into. It is created if it does
  not exist, and **must not** be the same directory as `--input` (so your
  source photos are never at risk).

Three subfolders are created under `--output`:

```
output/
  polygons/     one <name>.json per processed rock
  previews/     <name>_overlay.png and <name>_polygon_only.png per rock
  silhouettes/  <name>_mask.png — the cleaned binary alpha mask
```

The tool reports a per-file `OK`/`FAIL` line and a summary count. A single
bad image never aborts the batch; it is reported and skipped.

### Changing parameters without editing the script

All tunable parameters live in a `Config` dataclass and can be overridden
two ways, which compose (CLI flags win over a config file, which wins over
the built-in defaults):

```bash
# Via a JSON file (see config.sample.json for every available key):
python convert.py --input input/ --output output/ --config my_config.json

# Via individual flags:
python convert.py --input input/ --output output/ \
    --alpha-threshold 24 --no-convex-hull --target-vertices-max 18
```

Run `python convert.py --help` for the full flag list.

Key parameters:

| Parameter | Default | Meaning |
|---|---|---|
| `alpha_threshold` | 16 | Alpha value (0-255) above which a pixel counts as "solid rock". Antialiased edges need tuning per image set. |
| `morph_kernel_size` | 3 | Morphological opening kernel (px) to remove speckle noise. 0 disables it. |
| `min_component_area_ratio` | 0.01 | Disconnected blobs smaller than this fraction of total opaque area are discarded as noise. |
| `target_vertices_min/max` | 10 / 25 | Target vertex count range for the simplified contour (binary-searched via `approxPolyDP`). |
| `compute_convex_hull` | true | Also emit a convex hull, kept as a **separate** output field. |
| `hull_simplify_epsilon_ratio` | 0.0 | Optional light simplification of the hull. 0 keeps the raw hull, which is mathematically guaranteed to contain the full silhouette; a nonzero value trims near-collinear points at the cost of an approximate (not exact) containment guarantee. |
| `overwrite_outputs` | true | If false, the tool refuses to overwrite an existing `polygons/<name>.json`. |

### Running the tests

A small set of unit tests covers the pure geometry functions (normalization,
winding order, degenerate detection, noise removal, hull containment) using
synthetic data, so they run without any image files:

```bash
python tests/test_geometry.py
# or, if pytest is installed:
python -m pytest tests/
```

## Output JSON schema

One JSON file per input image, named `<name>.json`:

```json
{
  "name": "rock_01",
  "image": "rock_01.png",
  "source_dimensions": { "width": 1080, "height": 1080 },
  "bounding_box": { "width": 734.0, "height": 339.0 },
  "coordinate_convention": {
    "origin": "center of bounding box",
    "axes": "+x right, +y down (image pixel convention)",
    "scale": "1.0 unit == max(bounding_box.width, bounding_box.height) source pixels",
    "winding_order": "clockwise, in the +x-right/+y-down axes above"
  },
  "simplification": {
    "epsilon_px": 12.3,
    "hit_target_vertex_range": true,
    "target_vertex_range": [10, 25]
  },
  "vertices": [ { "x": -0.247, "y": 0.456 }, "..." ],
  "vertex_count": 17,
  "convex_hull": [ { "x": -0.25, "y": 0.44 }, "..." ],
  "convex_hull_vertex_count": 13,
  "convex_hull_contains_contour": true
}
```

`vertices` is the simplified (possibly concave) silhouette contour.
`convex_hull` is a **separate**, independently usable polygon — the two are
never merged, so you can compare visual fidelity against collision
simplicity later.

## Coordinate conventions (read this before integrating)

- **Origin**: the center of the rock's axis-aligned bounding box (not the
  image's top-left corner, and not the rock's centroid).
- **Axes**: `+x` points right, `+y` points **down**, matching both normal
  image-pixel coordinates and Matter.js / HTML canvas's default rendering
  coordinate system. This is a deliberate, non-obvious choice — see the
  technical report for why it matters.
- **Scale**: both axes are divided by the *same* number —
  `max(bounding_box.width, bounding_box.height)` in source pixels — so the
  rock's aspect ratio is preserved. The longest bounding-box dimension
  becomes exactly `1.0` in normalized units; the shorter dimension becomes
  whatever fraction of `1.0` it actually is.
- **Winding order**: every polygon (simplified contour and convex hull) is
  emitted clockwise in these `+x`-right/`+y`-down axes.

## Integrating with Matter.js (not implemented here, for later)

1. **Scale to world units.** Decide how many Matter.js world units should
   equal one normalized unit for a "typical" rock, e.g. `const ROCK_SCALE
   = 120;`. Then for each vertex:

   ```js
   const worldVerts = rock.vertices.map(v => ({
     x: v.x * ROCK_SCALE,
     y: v.y * ROCK_SCALE,
   }));
   ```

   You can vary `ROCK_SCALE` per rock (e.g. driven by a desired physical
   size) since the JSON already stores `bounding_box` in source pixels if
   you want to preserve relative real-world scale between rocks.

2. **Create the body.**

   ```js
   const body = Matter.Bodies.fromVertices(
     spawnX, spawnY,
     [worldVerts],          // fromVertices expects an array of point-sets
     { friction: 0.6, restitution: 0.1 }
   );
   ```

   Pass `spawnX`/`spawnY` as the world-space position of the bounding-box
   center — that's what the origin in the JSON represents.

3. **Use the convex hull for collision, the full contour for art (optional).**
   `Matter.Bodies.fromVertices()` internally decomposes concave input using
   convex decomposition (via the `poly-decomp` library, which must be
   installed and registered as `Matter.Common.setDecomp(decomp)` for
   non-convex shapes to decompose correctly — otherwise Matter.js silently
   falls back to each vertex's convex hull anyway). For predictable physics
   on the first prototype, simplest is to **build the body from
   `convex_hull`** and render the sprite/art using the full `vertices`
   contour (or just the original PNG) on top of it.

4. **Why convex matters.** Matter.js's narrow-phase collision resolution
   (SAT) assumes convex shapes. A concave polygon fed in without
   decomposition will either silently collapse to its own convex hull
   (if `poly-decomp` isn't set up) or, if decomposition runs, actually
   becomes several convex sub-bodies glued into one compound body — which
   is more expensive and can misbehave at the seams (small gaps, jitter)
   if the decomposition isn't clean. For the first physics prototype,
   using `convex_hull` directly avoids all of this at the cost of losing
   concave nooks in the collision shape (the rock will feel slightly
   "rounder" than it looks where it's concave).

5. **Collision geometry vs. visual geometry.** It's normal — and often
   better — for the shape rocks *collide* as to be simpler than the shape
   they *look* like. A 10-25 vertex hull is already a good physics budget;
   you can always render the original PNG sprite on top of a cruder
   collision hull without anyone noticing, since players respond to how
   rocks move and stack, not to exact edge pixels.

6. **Origin and winding order matter for integration, not just looks.**
   `Matter.Bodies.fromVertices()` recenters vertices on their own centroid
   internally and is tolerant of winding order, but *your* spawn-position
   math is not automatically tolerant: if you mix up this tool's
   "bounding-box-center" origin with a "centroid" origin elsewhere in your
   code, rocks will spawn/rotate around the wrong point and visibly drift
   when they rotate. Keep the convention in `coordinate_convention`
   consistent everywhere you consume this JSON.

See `docs/REPORT.md` for the full design discussion, including limitations
and what the convex-hull option trades away.

---

## Polygon editor

A local, browser-based tool for visually inspecting and manually
correcting the polygons `convert.py` generates, overlaid on the original
photograph. It's a separate add-on: `convert.py`'s CLI, output schema,
tests, and behavior are unchanged by it (with one exception described in
"A bug this editor surfaced" below, which affects both tools and was worth
fixing in `convert.py` directly).

### Architecture

- **`convert.py`** (unchanged) still does all image processing.
- **`editor/server.py`** is a small local HTTP server, Python standard
  library only (`http.server`) — no Flask, no database, no build step.
  It serves the static editor UI, serves the original rock photos
  read-only, and handles loading/validating/saving polygon edits.
- **`editor/static/`** is plain HTML, CSS, and vanilla JavaScript (no
  React, no bundler). `geometry.js` holds the pure coordinate-conversion
  and polygon math, usable from both the browser and Node (for tests).
- **`editor/editor_geometry.py`** mirrors that same math server-side, in
  Python, so the server is the final authority on every save — it
  re-validates independently of whatever the browser already checked.

### Running it

```bash
# From the rock-converter project root, after running convert.py at least once:
python editor/server.py --input input --output output --port 8765
```

Then open **http://localhost:8765/** in a browser. Use `--input`/`--output`
to point at different directories; run `python editor/server.py --help`
for all options.

### Using the editor

- **Switch rocks** with the dropdown in the top-left of the toolbar.
- **Select a vertex**: click its white handle (it turns yellow).
- **Move a vertex**: click-drag it.
- **Add a vertex**: click **Add Vertex** in the toolbar, then click
  anywhere on the polygon's edge — a vertex is inserted there, projected
  onto the edge under your cursor.
- **Delete a vertex**: select it, then **Delete Vertex** or press
  Delete/Backspace. Refused if it would leave fewer than 3 vertices.
- **Undo / Redo**: toolbar buttons, or Ctrl+Z / Ctrl+Shift+Z.
- **Reset**: discards all edits and restores the original
  automatically-generated polygon (after a confirmation prompt).
- **Convex hull overlay**: toggle with the "Show convex hull" checkbox —
  view-only, not part of the edit history.
- **Zoom**: mouse wheel, centered on the cursor.
- **Pan**: hold Space and drag. Neither zooming nor panning changes the
  underlying geometry — they're pure view transforms.
- **Fit to Viewport**: re-centers and re-scales the view to fit the image.
- **Save**: writes your edits back to the rock's JSON file. If there are
  unsaved changes, a red "Unsaved changes" label appears next to Save, and
  switching rocks (or closing the tab) will prompt you to confirm you want
  to discard them.

### What gets saved, and what doesn't

Saving only ever changes `vertices`, `vertex_count`, `manually_edited`,
and `self_intersecting` in the rock's JSON file. Everything else —
`image`, `source_dimensions`, `bounding_box`, `coordinate_convention`,
`simplification`, `convex_hull`, `name`, and `generated_vertices` — is
preserved untouched. `generated_vertices` is the original
automatically-generated polygon; the editor writes it once, the first
time a rock is opened, and never overwrites it again, specifically so you
can always **Reset** back to where you started even after saving edits
multiple times. The server never writes to anything under `--input`
(the source photos).

### Self-intersection: detected and warned about, not silently fixed

The editor deliberately does **not** auto-repair a self-intersecting
polygon (e.g. by replacing it with its convex hull) — that would throw
away a deliberate manual edit without asking. Instead:
- A polygon with fewer than 3 vertices, or with ~zero area, is a **hard**
  validation failure: the server refuses to save it and tells you why.
- A **self-intersecting** polygon is a **soft** failure: saving it the
  first time returns an HTTP 409 with a warning; the browser shows a
  confirm dialog ("save anyway?"); confirming resends the save with a
  `force` flag, and the file is written with `self_intersecting: true` so
  anything consuming this JSON later (including a future Matter.js
  integration) can check for it explicitly rather than being surprised.

### Testing

Three layers, each runnable independently:

```bash
# Pure functions, server side (Python) -- validation, winding, self-intersection
python tests/test_editor_server.py    # also starts a real throwaway server + HTTP round trip

# Pure functions, browser side (JS) -- coordinate conversion, hit-testing, insert/delete
node tests/test_editor_geometry.js

# Full browser interaction test (optional) -- actually drives a headless
# Chromium through selecting, dragging, adding, deleting, undo/redo,
# reset, zoom, pan, save, and rock-switching. Requires Playwright with a
# Chromium build installed, which not every environment has:
python editor/server.py --input input --output output --port 8765 &
node tests/test_editor_e2e.js http://127.0.0.1:8765
```

### A bug this editor surfaced (and fixed) in `convert.py`

While building the editor's coordinate conversion, a real bug turned up
in the original converter: `normalize_points()` computed the polygon's
normalization center as `(bbox_width / 2, bbox_height / 2)`, which is only
correct if the polygon's bounding box happens to start at pixel (0, 0) of
the source image. In practice it almost never does, so every previously
generated normalized coordinate was silently offset from the documented
"centered on the bounding box" convention by the bounding box's actual
top-left position. The preview images were unaffected (they're drawn
directly from pixel-space contours, never round-tripped through
normalization), which is why this went unnoticed before the editor needed
to reconstruct exact image positions from the JSON. Fixed by centering on
the bbox's real midpoint and additively storing `bounding_box.min_x` /
`min_y` in the JSON schema, so the normalized coordinates can be mapped
back onto the original photograph exactly — see `docs/REPORT.md` for the
full before/after and the regression tests added to catch it.
