// ============================================
// SHRIMPLINES — ROCKS: PHYSICS INTEGRATION TEST
// ============================================
// Minimal, self-contained Matter.js sandbox for the Rocks project
// page. This is deliberately NOT the rock-stacking tool: no image
// import, no polygon editing, no asset pipeline. Five primitive
// bodies (square, circle, triangle, long rectangle, pentagon) that
// fall under gravity, collide, and can be dragged with the mouse.
// Extended with a shape tray (drag a mini shape in to spawn a
// full-size body) and drag-to-delete (drag a body out past the
// viewport edge to remove it).
//
// Loaded only on pages with project_js: rocks (see _projects/rocks.md
// and _layouts/default.html). Matter.js itself is loaded just before
// this file, from assets/js/vendor/matter.min.js, only when
// uses_matter: true is set in front matter.
//
// Self-contained IIFE, own module-local state, no globals besides the
// Matter.js library global it depends on. Bails out quietly if the
// stage element or Matter isn't present, so this file is harmless to
// include anywhere it doesn't apply.
(function () {
  "use strict";

  function init() {
    var stage = document.getElementById("rocks-stage");
    var section = document.getElementById("rocks-physics");
    if (!stage || typeof Matter === "undefined") {
      return;
    }

    var Engine = Matter.Engine,
      Render = Matter.Render,
      Runner = Matter.Runner,
      Bodies = Matter.Bodies,
      Composite = Matter.Composite,
      Mouse = Matter.Mouse,
      MouseConstraint = Matter.MouseConstraint,
      Events = Matter.Events;

    // ----------------------------------------
    // Palette (color, not tray) — pulled from the --rocks-color-*
    // custom properties on .rocks-physics (see rocks.css), which are
    // also what the tray icons and spawn-preview ghost render with.
    // One definition, shared by the DOM and the Matter.js bodies.
    // ----------------------------------------
    var styles = getComputedStyle(section || document.documentElement);
    function cssColor(name, fallback) {
      var v = styles.getPropertyValue(name).trim();
      return v || fallback;
    }
    var colors = {
      square: cssColor("--rocks-color-square", "#c4573f"),
      circle: cssColor("--rocks-color-circle", "#306880"),
      triangle: cssColor("--rocks-color-triangle", "#5c7a4a"),
      rect: cssColor("--rocks-color-rect", "#e0a938"),
      pentagon: cssColor("--rocks-color-pentagon", "#7a5c80"),
      stroke: cssColor("--text-main", "#363028"),
      bg: cssColor("--bg-canvas", "#f0f4f7")
    };

    var SHAPE_TYPES = ["square", "circle", "triangle", "rect", "pentagon"];

    // ----------------------------------------
    // Engine + renderer
    // ----------------------------------------
    var engine = Engine.create();
    var world = engine.world;

    engine.positionIterations = 8;
    engine.velocityIterations = 8;
    engine.constraintIterations = 2;

engine.gravity.y = 1;

    var width = stage.clientWidth || 600;
    var height = Math.max(360, Math.round(width * 0.6));

    var render = Render.create({
      element: stage,
      engine: engine,
      options: {
        width: width,
        height: height,
        wireframes: false,
        background: colors.bg,
        pixelRatio: window.devicePixelRatio || 1
      }
    });

    var runner = Runner.create();

    // ----------------------------------------
    // Static boundaries: floor, left/right walls, ceiling.
    // Rebuilt on resize since they depend on width/height.
    // ----------------------------------------
    var wallThickness = 60;
    var bounds = [];

    function buildBounds(w, h) {
      if (bounds.length) {
        Composite.remove(world, bounds);
      }
      var halfT = wallThickness / 2;
      var floor = Bodies.rectangle(w / 2, h + halfT, w + wallThickness * 2, wallThickness, {
        isStatic: true,
        render: { fillStyle: colors.stroke }
      });
      var ceiling = Bodies.rectangle(w / 2, -halfT, w + wallThickness * 2, wallThickness, {
        isStatic: true,
        render: { visible: false }
      });
      var left = Bodies.rectangle(-halfT, h / 2, wallThickness, h + wallThickness * 2, {
        isStatic: true,
        render: { visible: false }
      });
      var right = Bodies.rectangle(w + halfT, h / 2, wallThickness, h + wallThickness * 2, {
        isStatic: true,
        render: { visible: false }
      });
      bounds = [floor, ceiling, left, right];
      Composite.add(world, bounds);
    }

    buildBounds(width, height);

    // ----------------------------------------
    // Surface friction — the one exposed simulation parameter besides
    // gravity. Read by createBody() at creation time, so initial
    // spawn, Reset, and tray-spawned bodies all pick up whatever the
    // slider currently says. Changing the slider also walks every
    // live dynamic body and updates it in place.
    // ----------------------------------------
    var DEFAULT_FRICTION = 0.7;
    var frictionValue = DEFAULT_FRICTION;

    function extend(base, extra) {
      var out = {};
      for (var k in base) out[k] = base[k];
      for (var k2 in extra) out[k2] = extra[k2];
      return out;
    }

    // ----------------------------------------
    // Single reusable body factory. Both the original five-shape
    // layout and tray-spawned bodies go through this, so there is
    // exactly one definition of what each shape type *is* physically.
    // `size` is the shape's nominal scale (see clampSize below) —
    // individual geometry ratios are tuned per type but all derive
    // from this one number, so everything scales together.
    // ----------------------------------------
    function sharedPhysics() {
      return {
        restitution: 0.05,
        friction: Math.min(1, frictionValue * 1.75),
        frictionStatic: Math.min(2, frictionValue * 3.5),
        frictionAir: 0.01,
        density: 0.003
      };
    }

    function createBody(type, x, y, size) {
      var opts = extend(sharedPhysics(), { render: { fillStyle: colors[type] } });
      switch (type) {
        case "square":
          return Bodies.rectangle(x, y, size, size, opts);
        case "circle":
          return Bodies.circle(x, y, size * 0.55, opts);
        case "triangle":
          return Bodies.polygon(x, y, 3, size * 0.65, opts);
        case "rect":
          return Bodies.rectangle(x, y, size * 2.1, size * 0.45, opts);
        case "pentagon":
          return Bodies.polygon(x, y, 5, size * 0.6, opts);
        default:
          return null;
      }
    }

    // Approximate on-screen footprint (CSS px) of a body created with
    // createBody(type, _, _, size) — used only to size the translucent
    // drag-preview ghost, never fed back into physics.
    function previewSize(type, size) {
      switch (type) {
        case "square":
          return { w: size, h: size };
        case "circle":
          return { w: size * 1.1, h: size * 1.1 };
        case "triangle":
          return { w: size * 1.3, h: size * 1.2 };
        case "rect":
          return { w: size * 2.1, h: size * 0.45 };
        case "pentagon":
          return { w: size * 1.2, h: size * 1.15 };
        default:
          return { w: size, h: size };
      }
    }

    function clampSize(w) {
      return Math.max(34, Math.min(56, w * 0.07));
    }

    // ----------------------------------------
    // The five original shapes, staggered above the floor. Reset
    // rebuilds exactly this layout, so it's kept as one function keyed
    // off current render size rather than hand-written per shape.
    // ----------------------------------------
    var shapeYOffset = {
      square: 0,
      circle: -0.4,
      triangle: 0,
      rect: -0.2,
      pentagon: 0
    };

    function makeShapes(w, h) {
      var size = clampSize(w);
      var baseY = h * 0.18;
      var step = size * 1.6;
      var startX = w / 2 - step * 2;

      return SHAPE_TYPES.map(function (type, i) {
        var y = baseY + (shapeYOffset[type] || 0) * size;
        return createBody(type, startX + step * i, y, size);
      });
    }

    // `shapes` = the original five (tracked separately so Reset can
    // restore exactly them). `spawned` = anything the tray has added
    // since. Both are "live dynamic bodies" for friction updates and
    // drag-to-delete bookkeeping.
    var shapes = makeShapes(width, height);
    var spawned = [];
    Composite.add(world, shapes);

    function allDynamicBodies() {
      return shapes.concat(spawned);
    }

    function forgetBody(body) {
      var i = shapes.indexOf(body);
      if (i !== -1) {
        shapes.splice(i, 1);
        return;
      }
      i = spawned.indexOf(body);
      if (i !== -1) {
        spawned.splice(i, 1);
      }
    }

    // ----------------------------------------
    // Mouse dragging (in-world)
    // ----------------------------------------
    var mouse = Mouse.create(render.canvas);
    var mouseConstraint = MouseConstraint.create(engine, {
      mouse: mouse,
      constraint: {
        stiffness: 0.2,
        render: { visible: false }
      }
    });
    Composite.add(world, mouseConstraint);
    render.mouse = mouse;

    // Converts viewport (client) coordinates into Matter.js world
    // coordinates, using the canvas's own actual rendered size —
    // never assuming client px map 1:1 to world units. Also reports
    // whether the point fell inside the canvas's on-screen bounds,
    // which is what both "drop inside the world" (spawn) and "release
    // outside the viewport" (delete) are judged against.
    function pointFromClient(clientX, clientY) {
      var rect = render.canvas.getBoundingClientRect();
      var scaleX = rect.width ? render.options.width / rect.width : 1;
      var scaleY = rect.height ? render.options.height / rect.height : 1;
      return {
        x: (clientX - rect.left) * scaleX,
        y: (clientY - rect.top) * scaleY,
        inside:
          clientX >= rect.left &&
          clientX <= rect.right &&
          clientY >= rect.top &&
          clientY <= rect.bottom
      };
    }

    // ----------------------------------------
    // Drag-to-delete: throw an in-world body out past the viewport
    // edge and let go to remove it.
    //
    // Matter's own MouseConstraint only listens for mousemove/mouseup
    // on the canvas element itself (see Matter.Mouse), so once the
    // cursor leaves the canvas mid-drag, Matter stops hearing about it
    // — the constraint would otherwise freeze the body at the last
    // in-canvas point, or release could simply never register. We
    // cooperate with Matter's own drag rather than replace it: while a
    // body is being dragged, a document-level listener keeps feeding
    // Matter's own `mouse.position` so the drag keeps tracking the
    // cursor past the edge, and on release we either let Matter's own
    // (in-canvas) mouseup handle it normally, or — only when the
    // release genuinely happened outside the canvas — remove the body
    // ourselves and reset Matter's mouse/constraint state exactly the
    // way Matter's own mouseup handler would have.
    // ----------------------------------------
    var draggedBody = null;

    Events.on(mouseConstraint, "startdrag", function (evt) {
      draggedBody = evt.body;
    });
    Events.on(mouseConstraint, "enddrag", function () {
      // Fires only when Matter's own canvas-bound mouseup processed
      // the release, which only happens when the release point is
      // inside the canvas — i.e. "keep it". Nothing to clean up.
      draggedBody = null;
    });

    function onDocumentMouseMove(e) {
      if (!draggedBody) return;
      var pt = pointFromClient(e.clientX, e.clientY);
      if (!pt.inside) {
        // Canvas has stopped receiving mousemove; keep the constraint
        // tracking the cursor by writing Matter's own mouse position
        // directly (same field MouseConstraint.update reads each
        // tick) rather than inventing a parallel drag mechanism.
        mouse.position.x = pt.x;
        mouse.position.y = pt.y;
      }
    }

    function onDocumentMouseUp(e) {
      if (!draggedBody) return;
      var pt = pointFromClient(e.clientX, e.clientY);
      if (pt.inside) {
        // Release was on-canvas: Matter's own mouseup already fired
        // (canvas is the event target, so its listener runs before
        // this bubbled document listener) and already cleared
        // draggedBody via "enddrag". Nothing to do.
        return;
      }
      var body = draggedBody;
      Composite.remove(world, body);
      forgetBody(body);
      // Mirror exactly what Mouse.mouseup / MouseConstraint.update
      // would have reset, since the canvas never saw this release.
      mouseConstraint.body = null;
      mouseConstraint.constraint.bodyB = null;
      mouseConstraint.constraint.pointB = null;
      mouse.button = -1;
      draggedBody = null;
    }

    // Safety net: if focus leaves the window entirely mid-drag (e.g.
    // alt-tab) and no mouseup ever arrives, don't leave a body
    // permanently stuck to an invisible constraint.
    function onWindowBlur() {
      if (!draggedBody) return;
      mouseConstraint.body = null;
      mouseConstraint.constraint.bodyB = null;
      mouseConstraint.constraint.pointB = null;
      mouse.button = -1;
      draggedBody = null;
    }

    document.addEventListener("mousemove", onDocumentMouseMove);
    document.addEventListener("mouseup", onDocumentMouseUp);
    window.addEventListener("blur", onWindowBlur);

    // ----------------------------------------
    // Shape tray: drag a mini shape in to spawn a full-size body.
    // ----------------------------------------
    var palette = document.getElementById("rocks-palette");
    var paletteItems = palette ? palette.querySelectorAll(".rocks-palette-item") : [];
    var spawnDrag = null; // { type, item, el, dims }

    function positionPreview(el, dims, clientX, clientY) {
      el.style.left = clientX - dims.w / 2 + "px";
      el.style.top = clientY - dims.h / 2 + "px";
    }

    function onPaletteDown(e) {
      // Primary button / primary touch only.
      if (typeof e.button === "number" && e.button !== 0) return;
      var item = e.currentTarget;
      var type = item.getAttribute("data-shape");
      if (SHAPE_TYPES.indexOf(type) === -1) return;
      e.preventDefault();

      var size = clampSize(render.options.width);
      var dims = previewSize(type, size);
      var ghost = document.createElement("div");
      ghost.className = "rocks-spawn-preview rocks-shape rocks-shape--" + type;
      ghost.style.width = dims.w + "px";
      ghost.style.height = dims.h + "px";
      positionPreview(ghost, dims, e.clientX, e.clientY);
      document.body.appendChild(ghost);
      item.classList.add("is-picked");

      spawnDrag = { type: type, item: item, el: ghost, dims: dims };

      document.addEventListener("pointermove", onSpawnMove);
      document.addEventListener("pointerup", onSpawnUp);
    }

    function onSpawnMove(e) {
      if (!spawnDrag) return;
      positionPreview(spawnDrag.el, spawnDrag.dims, e.clientX, e.clientY);
    }

    function onSpawnUp(e) {
      if (!spawnDrag) return;
      var type = spawnDrag.type;
      var pt = pointFromClient(e.clientX, e.clientY);
      if (pt.inside) {
        var size = clampSize(render.options.width);
        var body = createBody(type, pt.x, pt.y, size);
        Composite.add(world, body);
        spawned.push(body);
      }
      endSpawnDrag();
    }

    function endSpawnDrag() {
      if (!spawnDrag) return;
      spawnDrag.item.classList.remove("is-picked");
      if (spawnDrag.el.parentNode) {
        spawnDrag.el.parentNode.removeChild(spawnDrag.el);
      }
      document.removeEventListener("pointermove", onSpawnMove);
      document.removeEventListener("pointerup", onSpawnUp);
      spawnDrag = null;
    }

    for (var pi = 0; pi < paletteItems.length; pi++) {
      // pointerdown (not mousedown) so this coexists cleanly with
      // touch input without a separate touchstart handler, and never
      // touches the canvas at all — so it can never be mistaken for
      // the start of a Matter.js MouseConstraint drag, which only
      // listens on the canvas element itself.
      paletteItems[pi].addEventListener("pointerdown", onPaletteDown);
    }

    // ----------------------------------------
    // Controls: pause/resume, reset, gravity, friction
    // ----------------------------------------
    var pauseBtn = document.getElementById("rocks-pause");
    var resetBtn = document.getElementById("rocks-reset");
    var gravityInput = document.getElementById("rocks-gravity");
    var frictionInput = document.getElementById("rocks-friction");
    var running = true;

    function setPaused(paused) {
      running = !paused;
      if (paused) {
        Runner.stop(runner);
      } else {
        Runner.run(runner, engine);
      }
      if (pauseBtn) {
        pauseBtn.textContent = paused ? "Resume" : "Pause";
        pauseBtn.setAttribute("aria-pressed", String(paused));
      }
    }

    if (pauseBtn) {
      pauseBtn.addEventListener("click", function () {
        setPaused(running);
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener("click", function () {
        // Cancel any in-flight drags first so nothing stale references
        // a body that's about to disappear.
        endSpawnDrag();
        draggedBody = null;
        mouseConstraint.body = null;
        mouseConstraint.constraint.bodyB = null;
        mouseConstraint.constraint.pointB = null;
        mouse.button = -1;

        Composite.remove(world, shapes);
        Composite.remove(world, spawned);
        spawned = [];

        // Friction must be back to default BEFORE rebuilding the
        // original five, since createBody() reads frictionValue at
        // creation time — otherwise Reset would recreate them with
        // whatever friction the slider happened to be left at.
        frictionValue = DEFAULT_FRICTION;
        if (frictionInput) {
          frictionInput.value = String(DEFAULT_FRICTION);
        }

        shapes = makeShapes(render.options.width, render.options.height);
        Composite.add(world, shapes);

        if (!running) {
          setPaused(false);
        }
      });
    }

    if (gravityInput) {
      gravityInput.addEventListener("input", function () {
        engine.gravity.y = parseFloat(gravityInput.value);
      });
    }

    if (frictionInput) {
      frictionInput.value = String(DEFAULT_FRICTION);
      frictionInput.addEventListener("input", function () {
        frictionValue = parseFloat(frictionInput.value);
        allDynamicBodies().forEach(function (body) {
          body.friction = Math.min(1, frictionValue * 1.75);
          body.frictionStatic = Math.min(2, frictionValue * 3.5);
        });
      });
    }

    // ----------------------------------------
    // Resize: keep the canvas matched to its container's width and
    // rebuild the boundary walls to match. Debounced on
    // requestAnimationFrame so continuous resizing doesn't thrash.
    // ----------------------------------------
    var resizeScheduled = false;

    function handleResize() {
      resizeScheduled = false;
      var w = stage.clientWidth || width;
      var h = Math.max(320, Math.round(w * 0.6));
      if (w === render.options.width && h === render.options.height) {
        return;
      }
      render.options.width = w;
      render.options.height = h;
      render.canvas.width = w * (window.devicePixelRatio || 1);
      render.canvas.height = h * (window.devicePixelRatio || 1);
      render.canvas.style.width = w + "px";
      render.canvas.style.height = h + "px";
      Render.setPixelRatio(render, window.devicePixelRatio || 1);
      buildBounds(w, h);
    }

    function onWindowResize() {
      if (!resizeScheduled) {
        resizeScheduled = true;
        requestAnimationFrame(handleResize);
      }
    }

    window.addEventListener("resize", onWindowResize);

    // ----------------------------------------
    // Run
    // ----------------------------------------
    Render.run(render);
    Runner.run(runner, engine);

    // ----------------------------------------
    // Cleanup: stop the renderer/runner and drop listeners if this
    // page content is ever torn down without a full reload (router
    // is "off" for projects today, but this keeps the module honest).
    // ----------------------------------------
    window.addEventListener("pagehide", function cleanup() {
      Render.stop(render);
      Runner.stop(runner);
      window.removeEventListener("resize", onWindowResize);
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("mousemove", onDocumentMouseMove);
      document.removeEventListener("mouseup", onDocumentMouseUp);
      endSpawnDrag();
      Events.off(engine);
      Events.off(mouseConstraint);
      if (render.canvas && render.canvas.parentNode) {
        render.canvas.parentNode.removeChild(render.canvas);
      }
      render.canvas = null;
      render.context = null;
      render.textures = {};
      window.removeEventListener("pagehide", cleanup);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
