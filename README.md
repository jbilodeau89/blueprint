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

## On a phone or tablet

Everything works by touch:

- Tools sit in a strip along the bottom (swipe it sideways for more). The properties of whatever you select slide up from the bottom; tap the bar at the top of that sheet to shrink it, or × to close it. The ⚙ button at the top right opens plan settings and totals.
- **One finger** moves the view; **two fingers** pan and pinch-zoom.
- **Tap** something to select it, then drag it to move it. Things only move once selected, so you can't drag a room by accident.
- When placing corners, doors, windows or a split, **slide your finger to aim** (a magnifier shows exactly where it will land) and **lift to place**.
- While drawing, buttons along the bottom let you type an exact length or size, step back a corner, lock to 15° angles, turn snapping on or off, cancel, and finish.

## Running it

Plain website, no build step. With [Node.js](https://nodejs.org): `npm start`, then open http://localhost:8080. Or upload the folder to any static host (Vercel, Netlify, GitHub Pages).
