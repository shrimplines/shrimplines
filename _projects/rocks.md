---
title: "Rocks"
category: experiments
project_css: rocks
project_js: rocks
uses_matter: true
---

Project page under construction!

Matter.js rigid body sim

<section class="rocks-physics" id="rocks-physics">
  <div class="rocks-physics-head">
    <h2 class="rocks-physics-title">Physics Playground</h2>
    <p class="rocks-physics-sub">Drag shapes from the tray into the world, or drag existing ones out to remove them.</p>
  </div>

  <div class="rocks-physics-body">
    <div class="rocks-palette" id="rocks-palette" aria-label="Shape tray — drag a shape into the playground below">
      <button type="button" class="rocks-palette-item" data-shape="square" aria-label="Square — drag into the playground">
        <span class="rocks-shape rocks-shape--square rocks-shape--palette-square"></span>
      </button>
      <button type="button" class="rocks-palette-item" data-shape="circle" aria-label="Circle — drag into the playground">
        <span class="rocks-shape rocks-shape--circle rocks-shape--palette-circle"></span>
      </button>
      <button type="button" class="rocks-palette-item" data-shape="triangle" aria-label="Triangle — drag into the playground">
        <span class="rocks-shape rocks-shape--triangle rocks-shape--palette-triangle"></span>
      </button>
      <button type="button" class="rocks-palette-item" data-shape="rect" aria-label="Long rectangle — drag into the playground">
        <span class="rocks-shape rocks-shape--rect rocks-shape--palette-rect"></span>
      </button>
      <button type="button" class="rocks-palette-item" data-shape="pentagon" aria-label="Pentagon — drag into the playground">
        <span class="rocks-shape rocks-shape--pentagon rocks-shape--palette-pentagon"></span>
      </button>
    </div>

    <div class="rocks-physics-stage" id="rocks-stage"></div>
  </div>

  <div class="rocks-physics-controls">
    <button type="button" class="rocks-btn" id="rocks-pause" aria-pressed="false">Pause</button>
    <button type="button" class="rocks-btn" id="rocks-reset">Reset</button>
    <label class="rocks-range-control" for="rocks-gravity">
      <span>Gravity</span>
      <input type="range" id="rocks-gravity" min="0" max="2" step="0.1" value="1">
    </label>
    <label class="rocks-range-control" for="rocks-friction">
      <span>Surface friction</span>
      <input type="range" id="rocks-friction" min="0" max="1" step="0.05" value="0.7">
    </label>
  </div>
</section>
