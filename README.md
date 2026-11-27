# Blueprint

A free floor plan and room design app that runs entirely in your browser. No login, no server, no paid services. Your plan is saved in your browser.

## Drawing rooms (Phase 1)

- **Room (R):** drag out a rectangle, or click one corner and type a size like `12' x 10'`.
- **Shape (P):** click each corner for rooms with walls at any angle. Type a length and press Enter to place a corner exactly; add `@angle` for direction (`9'4"@75`).
- **Wall (W):** standalone walls such as half walls and partitions.
- **Split (S):** divide a wall in two, then drag the new corner.
- **Select (V):** drag corners to reshape, drag walls to push them in or out, drag inside a room to move it. Connected walls stay connected.
- Type exact lengths and angles in the right panel. Accepts `12'6"`, `12 6`, `6 1/2"`, `3.5m`, `350cm`. Switch ft·in / metric at the top.
- Snaps to the grid, corners, and walls. Hold **Alt** to turn snapping off, **Shift** to lock to 15° angles.
- Undo / redo: Ctrl+Z / Ctrl+Shift+Z. Pan with Space+drag or the middle mouse button; scroll to zoom.

## Doors, windows, measurements (Phase 2)

- **Inside measurements by default.** The corners you click and the sizes you type for a room are its inside, wall-to-wall measurements; walls are built outward. (Switch to "Center of walls" in the Plan panel if you prefer.) To put a room next to another, start it on the neighbour's outside wall face. It snaps there and the two rooms share the wall.
- **Door (D), Window (N), Opening (O):** click a wall to add one. Drag it along the wall or onto another wall; drag the square handles to resize. The panel sets width, height, sill height and the exact gap to each corner. Doors show their swing and can flip in/out and hinge side.
- **Stairs (T):** drag in the direction you walk up, or click for a standard straight run. Set width, length and number of steps; drag the round handle to turn it, or flip up/down.
- **Measurements:** inside wall lengths, outside wall lengths (joined into straight runs across the house), room dimensions and room areas, each switchable in the Plan panel. Total square footage is shown for the floor and the whole house.
- **Tape measure (M):** click two points. Snaps to corners, wall faces, doors, windows and stairs.

## Furniture and design (Phase 3)

- **Furniture (L):** a library of simple top-down pieces in seven categories (living, bedroom, kitchen, bath, dining, office, outdoor), each at a realistic size. Includes old-house favourites like an upright and grand piano, clawfoot tub and wood stove. Search by name.
- On a computer, drag a piece onto the plan or click it to drop it in the middle. On a phone, tap it.
- Pieces snap flush against walls (and into corners) when lined up with them. Drag the round handle to turn a piece in 15° steps (hold Alt for any angle), or use `[` `]`. Arrow keys nudge (Shift for a foot).
- The panel sets name, width, depth, height, rotation and color, and has **Lock**, **Duplicate** (Ctrl+D) and **Delete**.
- **Custom pieces:** “Make a custom piece” in the library with name, width, depth, height and color. They're saved in this browser's library for any project.
- **Clearance warnings:** pieces that overlap each other or the stairs, or sit in a door's swing, are outlined in red, listed in the panel, and counted at the top of the plan. Rugs and wall cabinets don't count.
- **Floors:** wood, tile, carpet or stone per room, with preset looks and a color picker. Wood, tile and stone patterns can be turned 90°.
- **Wall color:** pick a paint color per room; it shows as a band along the room's inside walls.

## Floors, tracing, saving and export (Phase 4)

- **Floors:** tabs across the top of the plan. **+** adds a floor above or a basement below. Rename a floor, set its ceiling height, reorder or delete it in the floor settings (the panel when nothing is selected). The floor below shows faintly underneath so stairs and walls line up (can be turned off). Totals show this floor and the whole house.
- **Trace over a drawing:** in the floor settings, upload a photo or PDF (choose the page for multi-page PDFs). **Set scale**: click two points a known distance apart on the image and type that distance. **Move image** slides it into place; opacity, rotation, show/hide and remove are there too. Each floor has its own image.
- **Projects:** the project name at the top left opens the project menu: rename, your projects, new, duplicate. Everything saves automatically in this browser (IndexedDB). **Save a backup file** downloads the whole project (all floors and tracing images) as a `.blueprint.json` file; **Open a backup file** brings it back, on any device.
- **Export:** PNG of the current floor, or a Letter-size PDF of this floor or every floor. PDFs print at a true architectural scale (½″, ⅜″, ¼″, 3/16″, ⅛″… = 1′, or 1:50 / 1:100 in metric) whenever the plan fits on the page, with a title block, the floor's square footage and a scale bar. Measurements and labels follow what's switched on under "Show on plan". No watermark.

PDF reading and making use the bundled open-source libraries PDF.js and jsPDF (in `vendor/`, with their licenses). Nothing is uploaded anywhere.

## 3D view (Phase 5)

- The **3D** button in the toolbar turns the floor you're on into a 3D model: walls rise to the floor's ceiling height (set in the floor settings), doors and windows are cut in at their real heights and sill heights (doors stand mostly open, windows have glass), furniture appears as simple shapes at each piece's height (wall cabinets hang at their mounting height), stairs climb to the ceiling, and floor and wall colors carry over.
- **Look around:** drag to orbit, right-drag (or Shift-drag) to move, scroll or pinch to zoom.
- **Walk through:** W A S D or the arrow keys to walk (left/right arrows turn), drag to look, Shift to go faster, Esc to stop. On a phone, on-screen arrows walk and turn and dragging looks around. Walls stop you; doorways and openings let you through.
- **Dollhouse:** “Cut away” lowers the walls to 3′, “No walls” hides them. The ceiling can be switched on.
- Built with the bundled open-source Three.js (MIT).

## On a phone or tablet

Everything works by touch:

- Tools sit in a strip along the bottom (swipe it sideways for more). The properties of whatever you select slide up from the bottom; tap the bar at the top of that sheet to shrink it, or × to close it. The ⚙ button at the top right opens plan settings and totals.
- **One finger** moves the view; **two fingers** pan and pinch-zoom.
- **Tap** something to select it, then drag it to move it. Things only move once selected, so you can't drag a room by accident.
- When placing corners, doors, windows or a split, **slide your finger to aim** (a magnifier shows exactly where it will land) and **lift to place**.
- While drawing, buttons along the bottom let you type an exact length or size, step back a corner, lock to 15° angles, turn snapping on or off, cancel, and finish.

## Running it

Plain website, no build step. With [Node.js](https://nodejs.org): `npm start`, then open http://localhost:8080. Or upload the folder to any static host (Vercel, Netlify, GitHub Pages).
