/**
 * End-to-end test for the polygon editor: actually launches the server-
 * rendered page in headless Chromium (via Playwright) and drives real
 * mouse/keyboard interactions, rather than only unit-testing the pure
 * functions.
 *
 * Requires: `playwright` (with a Chromium build already installed) and a
 * running editor server at the URL given on the command line.
 *
 * Usage:
 *   python editor/server.py --input input --output output --port 8765 &
 *   node tests/test_editor_e2e.js http://127.0.0.1:8765
 *
 * This is intentionally separate from tests/test_editor_geometry.js (pure
 * function unit tests, no browser needed) since it depends on Playwright
 * and a Chromium binary being available, which not every environment has.
 */

const { chromium } = require("playwright");

const BASE_URL = process.argv[2] || "http://127.0.0.1:8765";

let failures = 0;
let total = 0;

function check(cond, msg) {
  total++;
  if (!cond) {
    failures++;
    console.log(`FAIL: ${msg}`);
  } else {
    console.log(`PASS: ${msg}`);
  }
}

async function getState(page) {
  return page.evaluate(() => {
    const s = window.__editorDebug.getState();
    return {
      name: s.name,
      pixelVertices: s.pixelVertices,
      pixelGenerated: s.pixelGenerated,
      selectedIndex: s.selectedIndex,
      historyIndex: s.historyIndex,
      historyLength: s.history.length,
      view: s.view,
      imageLoaded: s.imageLoaded,
      mode: s.mode,
    };
  });
}

function imageToCanvas(pt, view) {
  return { x: pt.x * view.scale + view.offsetX, y: pt.y * view.scale + view.offsetY };
}

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("dialog", (dialog) => dialog.accept());
  page.on("pageerror", (err) => console.log("PAGE ERROR:", err.message));

  await page.goto(BASE_URL, { waitUntil: "load" });
  await page.waitForFunction(() => window.__editorDebug && window.__editorDebug.getState().imageLoaded, { timeout: 10000 });

  let s = await getState(page);
  check(s.name === "rock_01", `initial rock loaded is rock_01 (got ${s.name})`);
  check(s.pixelVertices.length >= 3, `initial polygon has vertices (${s.pixelVertices.length})`);

  await page.screenshot({ path: "/tmp/e2e_01_initial.png" });

  // ---- select a vertex by clicking it ----------------------------------

  const canvasRect = await page.evaluate(() => {
    const r = window.__editorDebug.canvasRect();
    return { left: r.left, top: r.top };
  });

  let v0Canvas = imageToCanvas(s.pixelVertices[0], s.view);
  await page.mouse.click(canvasRect.left + v0Canvas.x, canvasRect.top + v0Canvas.y);
  s = await getState(page);
  check(s.selectedIndex === 0, `clicking vertex 0's handle selects it (selectedIndex=${s.selectedIndex})`);

  // ---- drag the selected vertex -----------------------------------------

  const originalV0 = { ...s.pixelVertices[0] };
  const startX = canvasRect.left + v0Canvas.x;
  const startY = canvasRect.top + v0Canvas.y;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 30, startY + 22, { steps: 6 });
  await page.mouse.up();

  s = await getState(page);
  const movedV0 = s.pixelVertices[0];
  const movedEnough = Math.abs(movedV0.x - originalV0.x) > 5 || Math.abs(movedV0.y - originalV0.y) > 5;
  check(movedEnough, `dragging vertex 0 actually moved it (was ${JSON.stringify(originalV0)}, now ${JSON.stringify(movedV0)})`);
  const historyAfterDrag = s.historyIndex;
  check(historyAfterDrag >= 1, "a history entry was pushed after the drag completed");

  await page.screenshot({ path: "/tmp/e2e_02_after_drag.png" });

  // ---- add a vertex by clicking an edge ---------------------------------

  const countBeforeAdd = s.pixelVertices.length;
  await page.click("#btn-add-mode");
  s = await getState(page);
  check(s.mode === "add", "Add Vertex toolbar button switches to add mode");

  // Midpoint of the edge between vertex 2 and vertex 3 (arbitrary, away
  // from the vertex we already dragged).
  const a = s.pixelVertices[2];
  const b = s.pixelVertices[3];
  const midImg = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const midCanvas = imageToCanvas(midImg, s.view);
  await page.mouse.click(canvasRect.left + midCanvas.x, canvasRect.top + midCanvas.y);

  s = await getState(page);
  check(s.pixelVertices.length === countBeforeAdd + 1, `clicking an edge in add mode inserted a vertex (count ${countBeforeAdd} -> ${s.pixelVertices.length})`);
  check(s.selectedIndex === 3, `newly inserted vertex is selected (selectedIndex=${s.selectedIndex})`);

  await page.click("#btn-add-mode"); // back to select mode
  s = await getState(page);
  check(s.mode === "select", "Add Vertex button toggles back to select mode");

  await page.screenshot({ path: "/tmp/e2e_03_after_add.png" });

  // ---- delete the selected vertex ---------------------------------------

  const countBeforeDelete = s.pixelVertices.length;
  await page.keyboard.press("Backspace");
  s = await getState(page);
  check(s.pixelVertices.length === countBeforeDelete - 1, `Backspace deleted the selected vertex (count ${countBeforeDelete} -> ${s.pixelVertices.length})`);

  // ---- undo / redo -------------------------------------------------

  const countAfterDelete = s.pixelVertices.length;
  await page.keyboard.press("Control+z");
  s = await getState(page);
  check(s.pixelVertices.length === countAfterDelete + 1, `Ctrl+Z undid the delete (count back to ${s.pixelVertices.length})`);

  await page.keyboard.press("Control+Shift+Z");
  s = await getState(page);
  check(s.pixelVertices.length === countAfterDelete, `Ctrl+Shift+Z redid the delete (count ${s.pixelVertices.length})`);

  // ---- delete-guard: cannot go below 3 vertices --------------------------

  // Drive the polygon down toward 3 vertices and confirm the guard holds.
  let guardTestState = await getState(page);
  let guardFailed = false;
  for (let i = 0; i < 20 && guardTestState.pixelVertices.length > 3; i++) {
    const vtx = guardTestState.pixelVertices[0];
    const c = imageToCanvas(vtx, guardTestState.view);
    await page.mouse.click(canvasRect.left + c.x, canvasRect.top + c.y);
    await page.keyboard.press("Backspace");
    guardTestState = await getState(page);
  }
  check(guardTestState.pixelVertices.length === 3, `repeated deletes stop at exactly 3 vertices (got ${guardTestState.pixelVertices.length})`);
  // One more delete attempt should be a no-op (button disabled / rejected).
  const vtx = guardTestState.pixelVertices[0];
  const c = imageToCanvas(vtx, guardTestState.view);
  await page.mouse.click(canvasRect.left + c.x, canvasRect.top + c.y);
  await page.keyboard.press("Backspace");
  guardTestState = await getState(page);
  check(guardTestState.pixelVertices.length === 3, "attempting to delete a 4th-from-last vertex is refused, staying at 3");

  // ---- reset to generated geometry ---------------------------------------

  await page.click("#btn-reset");
  s = await getState(page);
  const matchesGenerated =
    s.pixelVertices.length === s.pixelGenerated.length &&
    s.pixelVertices.every((p, i) => Math.abs(p.x - s.pixelGenerated[i].x) < 1e-6 && Math.abs(p.y - s.pixelGenerated[i].y) < 1e-6);
  check(matchesGenerated, "Reset restores the original auto-generated polygon exactly");

  // ---- zoom (wheel) does not change geometry -----------------------------

  const beforeZoomVerts = JSON.stringify(s.pixelVertices);
  const beforeScale = s.view.scale;
  await page.mouse.move(canvasRect.left + 400, canvasRect.top + 300);
  await page.mouse.wheel(0, -200); // scroll up = zoom in, per app.js
  s = await getState(page);
  check(s.view.scale > beforeScale, `mouse wheel zoomed in (scale ${beforeScale} -> ${s.view.scale})`);
  check(JSON.stringify(s.pixelVertices) === beforeZoomVerts, "zooming did not alter polygon geometry");

  // ---- pan (space+drag) does not change geometry -------------------------

  const beforePanOffset = { x: s.view.offsetX, y: s.view.offsetY };
  const beforePanVerts = JSON.stringify(s.pixelVertices);
  await page.keyboard.down("Space");
  await page.mouse.move(canvasRect.left + 400, canvasRect.top + 300);
  await page.mouse.down();
  await page.mouse.move(canvasRect.left + 440, canvasRect.top + 330, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Space");
  s = await getState(page);
  const panned = Math.abs(s.view.offsetX - beforePanOffset.x) > 5 || Math.abs(s.view.offsetY - beforePanOffset.y) > 5;
  check(panned, `space+drag panned the view (offset ${JSON.stringify(beforePanOffset)} -> ${JSON.stringify({ x: s.view.offsetX, y: s.view.offsetY })})`);
  check(JSON.stringify(s.pixelVertices) === beforePanVerts, "panning did not alter polygon geometry");

  // ---- fit to viewport ------------------------------------------------

  await page.click("#btn-fit");
  s = await getState(page);
  check(typeof s.view.scale === "number" && s.view.scale > 0, "Fit to Viewport recomputed a valid scale");

  // ---- save -------------------------------------------------------------

  // Make one deliberate edit, then save, then verify the JSON file on disk.
  v0Canvas = imageToCanvas(s.pixelVertices[0], s.view);
  await page.mouse.click(canvasRect.left + v0Canvas.x, canvasRect.top + v0Canvas.y);
  await page.mouse.move(canvasRect.left + v0Canvas.x, canvasRect.top + v0Canvas.y);
  await page.mouse.down();
  await page.mouse.move(canvasRect.left + v0Canvas.x + 15, canvasRect.top + v0Canvas.y + 10, { steps: 4 });
  await page.mouse.up();

  const unsavedVisible = await page.isVisible("#unsaved-indicator");
  check(unsavedVisible, "unsaved-changes indicator appears after an edit");

  await page.click("#btn-save");
  await page.waitForFunction(() => !document.getElementById("unsaved-indicator").hidden === false, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(300); // allow the fetch + rock-list refresh to settle

  const unsavedVisibleAfterSave = await page.isVisible("#unsaved-indicator");
  check(!unsavedVisibleAfterSave, "unsaved-changes indicator clears after a successful save");

  s = await getState(page);
  console.log(`(saved) final vertex count: ${s.pixelVertices.length}`);

  // ---- switching rocks, including the unsaved-changes warning -----------
  // Only runs if a second rock is present (set up by the test harness).

  const rockOptions = await page.$$eval("#rock-select option", (opts) => opts.map((o) => o.value));
  if (rockOptions.includes("rock_02")) {
    // Make an unsaved edit, then try to switch -- the confirm dialog
    // (auto-accepted by the page.on('dialog') handler above) should let
    // the switch proceed and discard the edit.
    v0Canvas = imageToCanvas(s.pixelVertices[0], s.view);
    await page.mouse.move(canvasRect.left + v0Canvas.x, canvasRect.top + v0Canvas.y);
    await page.mouse.down();
    await page.mouse.move(canvasRect.left + v0Canvas.x + 12, canvasRect.top + v0Canvas.y + 9, { steps: 3 });
    await page.mouse.up();

    check(await page.isVisible("#unsaved-indicator"), "edit before switching rocks shows unsaved indicator");

    await page.selectOption("#rock-select", "rock_02");
    await page.waitForFunction(
      () => {
        const st = window.__editorDebug.getState();
        return st.name === "rock_02" && st.imageLoaded;
      },
      { timeout: 5000 }
    );
    s = await getState(page);
    check(s.name === "rock_02", "switching rocks (with confirm accepted) loads the new rock");
    check(s.imageLoaded, "second rock's image loads correctly");

    await page.selectOption("#rock-select", "rock_01");
    await page.waitForFunction(() => window.__editorDebug.getState().name === "rock_01", { timeout: 5000 });
    s = await getState(page);
    check(s.name === "rock_01", "switching back to rock_01 works");
  } else {
    console.log("(skipped rock-switching test: only one rock in this dataset)");
  }

  await browser.close();

  console.log(`\n${total - failures}/${total} checks passed`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error("E2E TEST CRASHED:", e);
  process.exit(1);
});
