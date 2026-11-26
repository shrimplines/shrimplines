# Rock Converter & Polygon Editor — User Guide (Windows)

This guide walks through using the **rock-converter** project from a plain
download, on Windows 10/11 with PowerShell. It assumes you're comfortable
in a terminal but haven't used this specific tool before.

## The big picture: two tools, in order

This project is really **two separate tools** that work together:

1. **The converter** (`convert.py`) — a command-line Python script. You
   give it a folder of transparent rock PNGs; it automatically detects
   each rock's outline and writes out a simplified polygon as JSON, plus
   preview images so you can see what it did. This is fully automatic —
   no clicking, no browser.
2. **The polygon editor** (`editor\server.py` + a browser page) — a
   local web app that *reads* the JSON the converter made, draws it over
   the original photo, and lets you drag, add, or delete individual
   vertices by hand, then save your corrections back to the same JSON
   file.

**You always run the converter first.** The editor doesn't generate
polygons from scratch — it only loads and corrects whatever
`convert.py` already produced. If you skip step 6 below, the editor will
have nothing to show you.

---

## 1. Software you need installed

- **Windows 10 or 11.**
- **Python 3.9 or newer** (the project was built and tested on 3.12).
  Get it from [python.org/downloads](https://www.python.org/downloads/).
  During installation, **tick "Add python.exe to PATH"** on the first
  install screen — this saves a lot of PowerShell headaches later.
- **pip** — this is installed automatically with Python; you don't need
  to install it separately.
- **A modern web browser** (Chrome, Edge, or Firefox) to use the graphical
  editor. The editor is a web page served locally on your own machine —
  nothing is uploaded anywhere.
- **PowerShell** — already built into Windows, nothing to install.

You do **not** need Node.js, a database, or anything else to use this
tool normally. (Node is only used by one optional, developer-facing test
file under `tests\`, not by the converter or the editor themselves.)

---

## 2. First-time setup

1. Extract the project zip somewhere convenient, e.g.
   `C:\Users\<you>\rock-converter`.
2. Open PowerShell **inside that folder**. The easiest way: open File
   Explorer, navigate into the `rock-converter` folder, hold **Shift**
   and right-click an empty area, and choose **"Open PowerShell window
   here"**.
3. Confirm you're in the right place and Python is visible:

   ```powershell
   pwd
   python --version
   ```

   `pwd` should print the path ending in `...\rock-converter`. If
   `python --version` fails, see **Troubleshooting** below before going
   further.

---

## 3. Exact PowerShell commands to set up dependencies

From inside the `rock-converter` folder:

```powershell
# (Optional but recommended) create an isolated environment for this project
python -m venv venv

# Activate it — you'll need to do this every time you open a new
# PowerShell window to work on this project
.\venv\Scripts\Activate.ps1

# Install the three required packages (OpenCV, Pillow, NumPy)
pip install -r requirements.txt
```

If the venv was activated correctly, your PowerShell prompt will now
start with `(venv)`. If `requirements.txt` installs without errors,
setup is done — you won't need to repeat step 3 again (just the
`Activate.ps1` line, each time you reopen PowerShell).

If PowerShell refuses to run `Activate.ps1` with a script-execution
error, see **Troubleshooting**.

---

## 4. Where to put your rock photos

Put your transparent-background PNG files into the **`input`** folder at
the project root:

```
rock-converter\input\
```

Each file must be:
- A `.png` with an actual alpha (transparency) channel — not a photo on
  a white or colored background.
- One rock per image.

The project ships with one sample image already there,
`input\rock_01.png`, so you can try the whole workflow before adding your
own photos.

---

## 5. Running the converter

This is the automatic step — it looks at every PNG in `input\` and
produces a polygon for each one. Run:

```powershell
python convert.py --input input --output output
```

What this does, and why it's a separate step from the editor:
- It loads each image, finds the rock's silhouette from its alpha
  channel, simplifies that silhouette into a polygon (roughly 10–25
  points), and optionally computes a convex hull.
- It normalizes the polygon's coordinates and writes one JSON file per
  rock.
- It writes debug preview images so you can sanity-check the result
  *without* opening the editor.
- This step is **fully automatic and has no undo** inside itself — which
  is exactly why the editor exists as a separate tool: to let you fix the
  handful of rocks where the automatic result isn't quite right, without
  re-running or hand-editing anything else.

After it finishes, you'll have:

```
output\
  polygons\      <- one <name>.json per rock (this is what the editor edits)
  previews\      <- <name>_overlay.png and <name>_polygon_only.png, for quick visual checks
  silhouettes\   <- <name>_mask.png, the cleaned black/white silhouette mask
```

The terminal output tells you, per file, whether it succeeded (`[OK  ]`)
or failed (`[FAIL]`) and why, plus a summary line at the end. A failed
image doesn't stop the rest of the batch.

---

## 6. Starting the editor server and opening it in your browser

Once `output\polygons\` has at least one JSON file (i.e. after step 5),
start the local editor server:

```powershell
python editor\server.py --input input --output output --port 8765
```

You should see:

```
Rock polygon editor running at http://127.0.0.1:8765/
  input images:   C:\...\rock-converter\input
  polygon JSON:   C:\...\rock-converter\output\polygons
Press Ctrl+C to stop.
```

Now open your browser and go to:

```
http://localhost:8765/
```

**Leave this PowerShell window open** — it's running the server. Closing
it (or pressing **Ctrl+C** inside it) stops the editor; the browser tab
will stop working until you start the server again.

`--port 8765` is the default, so you can omit it if you like; use a
different number if 8765 is already busy on your machine (see
Troubleshooting).

---

## 7. Opening a rock in the editor

When the page loads, the first rock in your dataset is opened
automatically, and its photo appears in the large central canvas with its
polygon drawn over it.

To open a **different** rock, use the dropdown in the top-left of the
toolbar (next to the "Rock Polygon Editor" title). Each entry is labeled
like:

```
rock_01 (14v)
rock_01 (14v, edited)      <- "edited" appears once you've saved a manual edit
rock_03 (12v) — no image   <- JSON exists but its source PNG is missing from input\
```

If the dropdown is empty and the canvas says **"No rocks found. Run
convert.py first."**, go back and do step 5.

---

## 8. Selecting, dragging, adding, and deleting vertices

The polygon's vertices are drawn as small white circles on top of the
photo.

- **Select a vertex:** click directly on its white handle. The selected
  vertex turns **yellow**, and its normalized x/y coordinates appear in
  the **Selection** panel in the sidebar.
- **Move (drag) a vertex:** click and hold on a vertex, then drag it to a
  new position; release the mouse button to drop it.
- **Add a vertex:** click the **Add Vertex** button in the toolbar (it
  highlights to show it's active), then click anywhere along the
  polygon's edge where you want a new point. A vertex is inserted there,
  right between the two existing vertices on that edge, and is
  automatically selected. Click **Add Vertex** again to leave add mode.
- **Delete the selected vertex:** either click the **Delete Vertex**
  button, or press **Delete** or **Backspace** on your keyboard.
  Deleting is refused if it would leave fewer than 3 vertices — a polygon
  can't have fewer than 3 points. If you try anyway, the sidebar's
  **Message** panel shows: *"Cannot delete: a polygon needs at least 3
  vertices."*

---

## 9. Undo, redo, reset, zoom, and pan

| Action | Button | Keyboard shortcut |
|---|---|---|
| Undo | **Undo** | `Ctrl+Z` |
| Redo | **Redo** | `Ctrl+Shift+Z` |
| Reset to the original, automatically generated polygon | **Reset** | — |
| Zoom in/out | — | mouse scroll wheel, centered on your cursor |
| Pan (move the view around) | — | hold `Space` and drag with the mouse |
| Fit the photo to the window | **Fit to Viewport** | — |
| Deselect the current vertex / cancel Add Vertex mode | — | `Escape` |

`Ctrl+Y` also works as an alternative redo shortcut (not shown in the
sidebar's own shortcut list, but wired up in the code), if that's more
natural for you.

Notes:
- **Reset** asks you to confirm ("Reset to the automatically generated
  polygon? This discards your manual edits.") before discarding your
  edits. It restores the exact polygon `convert.py` originally produced
  for that rock — this is preserved separately and is never overwritten
  by your edits, even after you've saved, so Reset always works.
- **Zooming and panning never change the polygon's geometry** — they only
  change what part of the image you're looking at and how big it appears.
  Your vertex positions (and the saved coordinates) are completely
  unaffected by zoom/pan.
- The **Show convex hull** checkbox in the toolbar toggles a second,
  dashed outline (the convex hull) for comparison. It's view-only — it
  doesn't affect undo/redo history or what gets saved.

---

## 10. Saving your edits

Click the **Save** button (top-right of the toolbar) to write your
current polygon back to disk.

- While you have changes that haven't been saved yet, a red **"Unsaved
  changes"** label appears next to the Save button.
- Saved edits are written to the same file the converter created:
  ```
  output\polygons\<rock-name>.json
  ```
- Saving only ever updates that file's `vertices`, `vertex_count`,
  `manually_edited`, and `self_intersecting` fields. Everything else in
  the file — the image filename, bounding box, coordinate convention,
  and the original auto-generated polygon (`generated_vertices`) — is
  left untouched, which is exactly what makes **Reset** reliable even
  after multiple saves.
- The original PNG photo in `input\` is never modified or overwritten by
  saving.

---

## 11. Switching between rocks

Use the dropdown in the top-left of the toolbar to pick a different
rock. If the one you're currently looking at has unsaved changes, you'll
get a confirmation prompt first:

> *"You have unsaved changes to the current rock. Switch anyway and
> discard them?"*

Choose **OK** to discard your edits and switch, or **Cancel** to stay
and save first.

---

## 12. Interpreting validation warnings and errors

The sidebar has a **Polygon** panel that always shows:
- **Vertices** — the current vertex count.
- **Self-intersecting** — `yes` or `no`: whether any of the polygon's
  edges currently cross each other.
- **Manually edited** — `yes` once you've saved at least one edit for
  this rock (or if you have unsaved edits right now), `no` otherwise.

When something goes wrong, a red **Message** panel appears in the
sidebar with specific text. Here's what each one means:

| Message | What it means | What to do |
|---|---|---|
| `Cannot delete: a polygon needs at least 3 vertices.` | You tried to delete a vertex that would drop the polygon below 3 points. | Add a vertex elsewhere first, or leave this one in place. |
| `Cannot save: a polygon needs at least 3 vertices, got N` | The polygon somehow has fewer than 3 vertices when you tried to save. | Shouldn't normally happen given the delete guard above; use Reset if it does. |
| `Cannot save: polygon area (X.XXe-XX) is below the minimum (1.00e-06)` | The polygon is essentially a sliver or a line — its vertices are collinear or nearly coincident. | Move vertices apart so they enclose real area, or Reset. |
| *(confirm dialog)* "This polygon has self-intersecting edges, which can cause problems for downstream physics/geometry use. Save anyway?" | One or more edges of your edited polygon now cross each other (e.g. you dragged a vertex past a neighboring one). This is a **warning, not a hard error** — you're allowed to save it anyway. | Click **Cancel** to go back and fix the crossing before saving, or **OK** to save it as-is. If you save anyway, the file is marked `self_intersecting: true` so this is visible later. |
| `Save cancelled: polygon has self-intersecting edges.` | You clicked **Cancel** on the dialog above. | Fix the crossing edges (drag the offending vertex back) and save again. |
| `Save failed: <error text>` | The save request itself failed — usually a server/connection problem. | Check the PowerShell window running the server is still open and didn't crash; see Troubleshooting. |
| `Saved.` (green) | Your edit was saved successfully, with no self-intersection. | Nothing to do. |
| `Saved (polygon is self-intersecting).` (green) | Your edit was saved successfully, but it's recorded as self-intersecting. | Consider fixing the crossing later if the geometry matters downstream. |

A **self-intersecting** polygon is one where two of its edges cross each
other — visually, you'll usually see the red outline form an unexpected
"bowtie" or pinch where it shouldn't. The editor deliberately does *not*
auto-fix this for you (for example, by silently replacing your polygon
with its convex hull) — it only warns you and lets you decide.

---

## Troubleshooting

**`python : The term 'python' is not recognized...`**
Python isn't installed, or wasn't added to PATH. Reinstall from
[python.org](https://www.python.org/downloads/) and tick "Add python.exe
to PATH" on the installer's first screen. As a quick check, try `py
--version` instead — some Windows installs register the `py` launcher
but not a plain `python` command; if `py` works, use `py` in place of
`python` in every command in this guide.

**`.\venv\Scripts\Activate.ps1 cannot be loaded because running scripts is disabled on this system`**
PowerShell's execution policy is blocking the venv activation script.
Run this once (in the same PowerShell window), then try activating
again:
```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy RemoteSigned
```
This only changes the policy for the current PowerShell window, not your
whole system.

**`pip install -r requirements.txt` fails while installing `opencv-python`**
Make sure you're using a 64-bit Python install (the standard installer
from python.org is 64-bit by default) and that `pip` itself is up to
date: `python -m pip install --upgrade pip`, then retry.

**Converter prints `ERROR: input directory does not exist: input`**
You're running `convert.py` from the wrong folder, or the `input` folder
got renamed/moved. Run `pwd` to confirm you're inside `rock-converter`,
and `dir input` to confirm the folder and your PNGs are there.

**Editor prints `ERROR: no polygons/ directory under output; run convert.py first`**
You started the editor before running the converter (step 5), or pointed
`--output` at the wrong folder. Run step 5 first.

**Browser shows "No rocks found. Run convert.py first." even though you did run it**
Double check the editor server's own startup message — it prints the
exact `input images:` and `polygon JSON:` paths it's using. If those
don't match where your files actually are, stop the server (`Ctrl+C`)
and restart it with explicit `--input` / `--output` paths, e.g.:
```powershell
python editor\server.py --input C:\full\path\to\input --output C:\full\path\to\output
```

**Browser can't reach `http://localhost:8765/` at all**
Confirm the PowerShell window running `editor\server.py` is still open
and didn't print an error. If port 8765 is already used by something
else on your machine, start the server on a different port and use that
in the browser instead:
```powershell
python editor\server.py --input input --output output --port 8766
```
then open `http://localhost:8766/`.

**A rock shows "— no image" in the dropdown, or the canvas says "No source image available for this rock."**
The JSON file in `output\polygons\` references an image filename that
isn't present in `input\`. Confirm the original PNG is still in `input\`
with the exact filename the JSON expects (check the `"image"` field
inside the corresponding `output\polygons\<name>.json` file).

**I made edits, then accidentally closed the browser tab before saving**
Unsaved edits only exist in the browser tab's memory — closing the tab
(or the server) without clicking **Save** discards them. Reopen
`http://localhost:8765/` and redo the edit; the last *saved* state is
always what's on disk in `output\polygons\<name>.json`.

**I want to go back to the very first, automatically generated polygon after saving several edits**
Click **Reset** in the editor, then **Save**. The original is always
available via Reset, saved or not, because it's stored separately
(`generated_vertices` inside the JSON file) and is never overwritten by
your edits.
