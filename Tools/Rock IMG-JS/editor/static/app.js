(function () {
  "use strict";

  const G = window.RockGeometry;

  const VERTEX_RADIUS = 6;
  const VERTEX_HIT_RADIUS = 10;
  const EDGE_HIT_RADIUS = 8;
  const MAX_HISTORY = 100;

  // ---- DOM refs ----------------------------------------------------

  const canvas = document.getElementById("canvas");
  const ctx = canvas.getContext("2d");
  const emptyState = document.getElementById("canvas-empty-state");

  const rockSelect = document.getElementById("rock-select");
  const btnAddMode = document.getElementById("btn-add-mode");
  const btnDelete = document.getElementById("btn-delete");
  const btnUndo = document.getElementById("btn-undo");
  const btnRedo = document.getElementById("btn-redo");
  const btnReset = document.getElementById("btn-reset");
  const chkHull = document.getElementById("chk-hull");
  const btnFit = document.getElementById("btn-fit");
  const btnSave = document.getElementById("btn-save");
  const unsavedIndicator = document.getElementById("unsaved-indicator");

  const selIndexEl = document.getElementById("sel-index");
  const selXEl = document.getElementById("sel-x");
  const selYEl = document.getElementById("sel-y");
  const vertexCountEl = document.getElementById("vertex-count");
  const selfIntersectEl = document.getElementById("self-intersect-flag");
  const manuallyEditedEl = document.getElementById("manually-edited-flag");
  const messagePanel = document.getElementById("message-panel");
  const messageText = document.getElementById("message-text");

  // ---- state ------------------------------------------------------

  const state = {
    rocks: [],
    name: null,
    record: null, // raw server record for the current rock
    bbox: null,
    pixelVertices: [], // live, editable, source-image pixel coordinates
    pixelHull: [],
    pixelGenerated: [],
    lastSavedPixelVertices: [],
    history: [],
    historyIndex: -1,
    selectedIndex: -1,
    mode: "select", // "select" | "add"
    showHull: true,
    view: { scale: 1, offsetX: 0, offsetY: 0 },
    image: null,
    imageLoaded: false,
    dragging: false,
    dragIndex: -1,
    panning: false,
    panStart: null,
    spaceHeld: false,
    hoverEdge: null, // {edgeIndex, point} while in add mode
  };

  // ---- helpers ---------------------------------------------------

  function showMessage(text, isError = true) {
    messagePanel.hidden = !text;
    messageText.textContent = text || "";
    messageText.style.color = isError ? "var(--danger)" : "var(--ok)";
  }

  function clearMessage() {
    showMessage("");
  }

  function hasUnsavedChanges() {
    if (state.pixelVertices.length !== state.lastSavedPixelVertices.length) return true;
    for (let i = 0; i < state.pixelVertices.length; i++) {
      const a = state.pixelVertices[i];
      const b = state.lastSavedPixelVertices[i];
      if (Math.abs(a.x - b.x) > 1e-6 || Math.abs(a.y - b.y) > 1e-6) return true;
    }
    return false;
  }

  function updateUnsavedIndicator() {
    unsavedIndicator.hidden = !hasUnsavedChanges();
  }

  function pushHistory() {
    // Truncate any redo branch, then push a deep snapshot.
    state.history = state.history.slice(0, state.historyIndex + 1);
    state.history.push(state.pixelVertices.map((p) => ({ x: p.x, y: p.y })));
    if (state.history.length > MAX_HISTORY) {
      state.history.shift();
    }
    state.historyIndex = state.history.length - 1;
    updateUndoRedoButtons();
    updateUnsavedIndicator();
  }

  function updateUndoRedoButtons() {
    btnUndo.disabled = state.historyIndex <= 0;
    btnRedo.disabled = state.historyIndex >= state.history.length - 1;
  }

  function setSelected(index) {
    state.selectedIndex = index;
    if (index === -1) {
      selIndexEl.textContent = "\u2013";
      selXEl.textContent = "\u2013";
      selYEl.textContent = "\u2013";
    } else {
      const normalized = G.normalizePoint(state.pixelVertices[index], state.bbox);
      selIndexEl.textContent = String(index);
      selXEl.textContent = normalized.x.toFixed(4);
      selYEl.textContent = normalized.y.toFixed(4);
    }
  }

  function updatePolygonInfoPanel() {
    vertexCountEl.textContent = String(state.pixelVertices.length);
    const selfInt = G.isSelfIntersecting(state.pixelVertices);
    selfIntersectEl.textContent = selfInt ? "yes" : "no";
    selfIntersectEl.className = selfInt ? "flag-bad" : "flag-ok";
    const manuallyEdited = state.record && (state.record.manually_edited || hasUnsavedChanges());
    manuallyEditedEl.textContent = manuallyEdited ? "yes" : "no";
  }

  // ---- loading rocks ------------------------------------------------

  async function loadRockList() {
    const res = await fetch("/api/rocks");
    const data = await res.json();
    state.rocks = data.rocks || [];
    rockSelect.innerHTML = "";
    for (const rock of state.rocks) {
      const opt = document.createElement("option");
      opt.value = rock.name;
      opt.textContent = `${rock.name} (${rock.vertex_count}v${rock.manually_edited ? ", edited" : ""})`;
      if (!rock.has_image) opt.textContent += " \u2014 no image";
      rockSelect.appendChild(opt);
    }
  }

  async function loadRock(name) {
    const res = await fetch(`/api/rocks/${encodeURIComponent(name)}`);
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "unknown error" }));
      showMessage(`Failed to load ${name}: ${err.error}`);
      return;
    }
    const record = await res.json();

    state.name = name;
    state.record = record;
    state.bbox = record.bounding_box;
    state.pixelVertices = G.denormalizePoints(record.vertices, record.bounding_box);
    state.pixelHull = record.convex_hull ? G.denormalizePoints(record.convex_hull, record.bounding_box) : [];
    state.pixelGenerated = G.denormalizePoints(record.generated_vertices || record.vertices, record.bounding_box);
    state.lastSavedPixelVertices = state.pixelVertices.map((p) => ({ x: p.x, y: p.y }));
    state.history = [state.pixelVertices.map((p) => ({ x: p.x, y: p.y }))];
    state.historyIndex = 0;
    setSelected(-1);
    updateUndoRedoButtons();
    updateUnsavedIndicator();
    clearMessage();

    state.imageLoaded = false;
    if (record.image_available && record.image_url) {
      const img = new Image();
      img.onload = () => {
        state.image = img;
        state.imageLoaded = true;
        emptyState.hidden = true;
        fitToViewport();
        redraw();
      };
      img.onerror = () => {
        showMessage(`Image failed to load: ${record.image_url}`);
      };
      img.src = record.image_url;
    } else {
      state.image = null;
      emptyState.hidden = false;
      emptyState.textContent = "No source image available for this rock.";
    }

    updatePolygonInfoPanel();
    redraw();
  }

  async function switchRock(name) {
    if (hasUnsavedChanges()) {
      const proceed = window.confirm(
        "You have unsaved changes to the current rock. Switch anyway and discard them?"
      );
      if (!proceed) {
        rockSelect.value = state.name;
        return;
      }
    }
    await loadRock(name);
  }

  // ---- view transform -------------------------------------------------

  function resizeCanvasToDisplaySize() {
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function fitToViewport() {
    if (!state.image) return;
    resizeCanvasToDisplaySize();
    const cw = canvas.width / (window.devicePixelRatio || 1);
    const ch = canvas.height / (window.devicePixelRatio || 1);
    const iw = state.image.naturalWidth;
    const ih = state.image.naturalHeight;
    const scale = Math.min(cw / iw, ch / ih) * 0.92;
    state.view.scale = scale;
    state.view.offsetX = (cw - iw * scale) / 2;
    state.view.offsetY = (ch - ih * scale) / 2;
  }

  // ---- rendering -------------------------------------------------

  function redraw() {
    resizeCanvasToDisplaySize();
    const cw = canvas.width / (window.devicePixelRatio || 1);
    const ch = canvas.height / (window.devicePixelRatio || 1);
    ctx.clearRect(0, 0, cw, ch);

    if (!state.image) return;

    const v = state.view;
    ctx.drawImage(state.image, v.offsetX, v.offsetY, state.image.naturalWidth * v.scale, state.image.naturalHeight * v.scale);

    // Convex hull (subtle, dashed)
    if (state.showHull && state.pixelHull.length >= 3) {
      drawPolygonOutline(state.pixelHull, "rgba(77,163,255,0.85)", 1.5, [4, 3]);
    }

    // Main polygon outline (thin, subtle)
    drawPolygonOutline(state.pixelVertices, "rgba(255,106,77,0.95)", 1.5, []);

    // Edge-insert preview in add mode
    if (state.mode === "add" && state.hoverEdge) {
      const c = G.imageToCanvas(state.hoverEdge.point, v);
      ctx.beginPath();
      ctx.arc(c.x, c.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255,210,77,0.9)";
      ctx.fill();
    }

    // Vertex handles
    state.pixelVertices.forEach((p, i) => {
      const c = G.imageToCanvas(p, v);
      const selected = i === state.selectedIndex;
      ctx.beginPath();
      ctx.arc(c.x, c.y, selected ? VERTEX_RADIUS + 1.5 : VERTEX_RADIUS, 0, Math.PI * 2);
      ctx.fillStyle = selected ? "#ffd24d" : "#ffffff";
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(0,0,0,0.6)";
      ctx.stroke();
    });
  }

  function drawPolygonOutline(pixelPoints, color, width, dash) {
    const v = state.view;
    ctx.save();
    ctx.setLineDash(dash);
    ctx.beginPath();
    pixelPoints.forEach((p, i) => {
      const c = G.imageToCanvas(p, v);
      if (i === 0) ctx.moveTo(c.x, c.y);
      else ctx.lineTo(c.x, c.y);
    });
    ctx.closePath();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
    ctx.restore();
  }

  // ---- mouse interaction -------------------------------------------

  function getCanvasMousePos(evt) {
    const rect = canvas.getBoundingClientRect();
    return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
  }

  canvas.addEventListener("mousedown", (evt) => {
    if (!state.image) return;
    const canvasPt = getCanvasMousePos(evt);

    if (state.spaceHeld || evt.button === 1) {
      state.panning = true;
      state.panStart = {
        x: canvasPt.x,
        y: canvasPt.y,
        offsetX: state.view.offsetX,
        offsetY: state.view.offsetY,
      };
      evt.preventDefault();
      return;
    }

    if (evt.button !== 0) return;
    const imagePt = G.canvasToImage(canvasPt, state.view);

    if (state.mode === "add") {
      const edge = G.findNearestEdge(state.pixelVertices, imagePt, EDGE_HIT_RADIUS / state.view.scale);
      if (edge) {
        state.pixelVertices = G.insertPointOnEdge(state.pixelVertices, edge.edgeIndex, edge.point);
        setSelected(edge.edgeIndex + 1);
        pushHistory();
        updatePolygonInfoPanel();
        redraw();
      }
      return;
    }

    const vertexIdx = G.findNearestVertexIndex(state.pixelVertices, imagePt, VERTEX_HIT_RADIUS / state.view.scale);
    if (vertexIdx !== -1) {
      setSelected(vertexIdx);
      state.dragging = true;
      state.dragIndex = vertexIdx;
    } else {
      setSelected(-1);
    }
    redraw();
  });

  window.addEventListener("mousemove", (evt) => {
    if (!state.image) return;
    const canvasPt = getCanvasMousePos(evt);

    if (state.panning) {
      state.view.offsetX = state.panStart.offsetX + (canvasPt.x - state.panStart.x);
      state.view.offsetY = state.panStart.offsetY + (canvasPt.y - state.panStart.y);
      redraw();
      return;
    }

    if (state.dragging && state.dragIndex !== -1) {
      const imagePt = G.canvasToImage(canvasPt, state.view);
      state.pixelVertices[state.dragIndex] = imagePt;
      setSelected(state.dragIndex);
      redraw();
      return;
    }

    if (state.mode === "add") {
      const imagePt = G.canvasToImage(canvasPt, state.view);
      state.hoverEdge = G.findNearestEdge(state.pixelVertices, imagePt, EDGE_HIT_RADIUS / state.view.scale);
      redraw();
    }
  });

  window.addEventListener("mouseup", () => {
    if (state.panning) {
      state.panning = false;
      state.panStart = null;
      return;
    }
    if (state.dragging) {
      state.dragging = false;
      state.dragIndex = -1;
      pushHistory();
      updatePolygonInfoPanel();
    }
  });

  canvas.addEventListener("wheel", (evt) => {
    if (!state.image) return;
    evt.preventDefault();
    const canvasPt = getCanvasMousePos(evt);
    const before = G.canvasToImage(canvasPt, state.view);

    const factor = evt.deltaY < 0 ? 1.1 : 1 / 1.1;
    let newScale = state.view.scale * factor;
    newScale = Math.max(0.02, Math.min(newScale, 40));

    state.view.scale = newScale;
    const after = G.imageToCanvas(before, state.view);
    state.view.offsetX += canvasPt.x - after.x;
    state.view.offsetY += canvasPt.y - after.y;
    redraw();
  }, { passive: false });

  canvas.addEventListener("contextmenu", (evt) => evt.preventDefault());

  // ---- keyboard ---------------------------------------------------

  window.addEventListener("keydown", (evt) => {
    if (evt.code === "Space") {
      state.spaceHeld = true;
      evt.preventDefault();
      return;
    }

    const isCtrl = evt.ctrlKey || evt.metaKey;

    if (isCtrl && evt.key.toLowerCase() === "z" && evt.shiftKey) {
      doRedo();
      evt.preventDefault();
      return;
    }
    if (isCtrl && evt.key.toLowerCase() === "y") {
      doRedo();
      evt.preventDefault();
      return;
    }
    if (isCtrl && evt.key.toLowerCase() === "z") {
      doUndo();
      evt.preventDefault();
      return;
    }

    if ((evt.key === "Delete" || evt.key === "Backspace") && state.selectedIndex !== -1) {
      // Avoid hijacking Backspace while a text field might be focused (none
      // exist in this UI today, but this keeps the shortcut well-behaved).
      if (document.activeElement && ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) {
        return;
      }
      doDeleteSelected();
      evt.preventDefault();
      return;
    }

    if (evt.key === "Escape") {
      setSelected(-1);
      setMode("select");
      redraw();
    }
  });

  window.addEventListener("keyup", (evt) => {
    if (evt.code === "Space") {
      state.spaceHeld = false;
    }
  });

  // ---- editing operations -------------------------------------------

  function doDeleteSelected() {
    if (state.selectedIndex === -1) return;
    if (state.pixelVertices.length <= 3) {
      showMessage("Cannot delete: a polygon needs at least 3 vertices.");
      return;
    }
    state.pixelVertices = G.deleteVertex(state.pixelVertices, state.selectedIndex);
    setSelected(-1);
    pushHistory();
    updatePolygonInfoPanel();
    clearMessage();
    redraw();
  }

  function doUndo() {
    if (state.historyIndex <= 0) return;
    state.historyIndex -= 1;
    state.pixelVertices = state.history[state.historyIndex].map((p) => ({ x: p.x, y: p.y }));
    setSelected(-1);
    updateUndoRedoButtons();
    updateUnsavedIndicator();
    updatePolygonInfoPanel();
    redraw();
  }

  function doRedo() {
    if (state.historyIndex >= state.history.length - 1) return;
    state.historyIndex += 1;
    state.pixelVertices = state.history[state.historyIndex].map((p) => ({ x: p.x, y: p.y }));
    setSelected(-1);
    updateUndoRedoButtons();
    updateUnsavedIndicator();
    updatePolygonInfoPanel();
    redraw();
  }

  function doReset() {
    if (!window.confirm("Reset to the automatically generated polygon? This discards your manual edits.")) {
      return;
    }
    state.pixelVertices = state.pixelGenerated.map((p) => ({ x: p.x, y: p.y }));
    setSelected(-1);
    pushHistory();
    updatePolygonInfoPanel();
    clearMessage();
    redraw();
  }

  function setMode(mode) {
    state.mode = mode;
    btnAddMode.classList.toggle("active", mode === "add");
    if (mode !== "add") state.hoverEdge = null;
    canvas.style.cursor = mode === "add" ? "crosshair" : "default";
  }

  async function doSave(force = false) {
    const validation = G.validatePolygon(state.pixelVertices.map((p) => G.normalizePoint(p, state.bbox)));
    if (!validation.valid) {
      showMessage(`Cannot save: ${validation.message}`);
      return;
    }

    const selfIntersecting = G.isSelfIntersecting(state.pixelVertices);
    if (selfIntersecting && !force) {
      const proceed = window.confirm(
        "This polygon has self-intersecting edges, which can cause problems for downstream physics/geometry use.\n\nSave anyway?"
      );
      if (!proceed) {
        showMessage("Save cancelled: polygon has self-intersecting edges.");
        return;
      }
      return doSave(true);
    }

    const normalized = state.pixelVertices.map((p) => G.normalizePoint(p, state.bbox));

    btnSave.disabled = true;
    try {
      const res = await fetch(`/api/rocks/${encodeURIComponent(state.name)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vertices: normalized, force }),
      });
      const data = await res.json();

      if (!res.ok) {
        if (res.status === 409 && data.self_intersecting) {
          // Race with a change in self-intersection state; retry the confirm flow.
          return doSave(false);
        }
        showMessage(`Save failed: ${data.error || "unknown error"}`);
        return;
      }

      state.lastSavedPixelVertices = state.pixelVertices.map((p) => ({ x: p.x, y: p.y }));
      state.record.manually_edited = true;
      state.record.self_intersecting = data.self_intersecting;
      updateUnsavedIndicator();
      updatePolygonInfoPanel();
      showMessage(
        data.self_intersecting ? "Saved (polygon is self-intersecting)." : "Saved.",
        false
      );
      await loadRockList();
      rockSelect.value = state.name;
    } catch (e) {
      showMessage(`Save failed: ${e.message}`);
    } finally {
      btnSave.disabled = false;
    }
  }

  // ---- wiring ------------------------------------------------------

  rockSelect.addEventListener("change", () => switchRock(rockSelect.value));
  btnAddMode.addEventListener("click", () => setMode(state.mode === "add" ? "select" : "add"));
  btnDelete.addEventListener("click", doDeleteSelected);
  btnUndo.addEventListener("click", doUndo);
  btnRedo.addEventListener("click", doRedo);
  btnReset.addEventListener("click", doReset);
  btnFit.addEventListener("click", () => {
    fitToViewport();
    redraw();
  });
  chkHull.addEventListener("change", () => {
    state.showHull = chkHull.checked;
    redraw();
  });
  btnSave.addEventListener("click", () => doSave(false));

  window.addEventListener("resize", () => {
    if (state.image) redraw();
  });

  window.addEventListener("beforeunload", (evt) => {
    if (hasUnsavedChanges()) {
      evt.preventDefault();
      evt.returnValue = "";
    }
  });

  // ---- boot --------------------------------------------------------

  async function init() {
    resizeCanvasToDisplaySize();
    await loadRockList();
    if (state.rocks.length > 0) {
      rockSelect.value = state.rocks[0].name;
      await loadRock(state.rocks[0].name);
    } else {
      emptyState.textContent = "No rocks found. Run convert.py first.";
    }
  }

  // Read-only introspection hook used by the automated test suite
  // (tests/test_editor_e2e.js via Playwright). Not used by the UI itself.
  window.__editorDebug = {
    getState: () => state,
    canvasRect: () => canvas.getBoundingClientRect(),
  };

  init();
})();
