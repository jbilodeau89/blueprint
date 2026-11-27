import * as M from './model.js';
import * as Q from './measure.js';
import { CATALOG, CATALOG_BY_KEY, CATEGORIES, drawFurniture, isFlat, shade } from './furniture.js';
import * as Store from './storage.js';
import * as Files from './files.js';
import { formatLen, formatLenInput, formatArea, parseLen, gridLevels } from './units.js';
import { dist, sub, add, mul, norm, perp, dot, cross, lineIntersect, projectToSegment, pointInPolygon, labelPoint, polygonArea, selfIntersects, convexOverlap, deg, rad } from './geom.js';

// ---------------------------------------------------------------- state
const STORE_KEY = 'blueprint.autosave.v1';
const PREFS_KEY = 'blueprint.prefs.v1';

const prefs = Object.assign(
  { units: 'imperial', snap: true, showInside: true, showOutside: false, showDims: true, showAreas: true, showBelow: true },
  loadJSON(PREFS_KEY),
);
// A project holds floors; `doc` is always the floor being edited (its walls, rooms, furniture…).
// Every floor shares the project's settings through a hidden link, so they aren't saved twice.
let project = null;
let doc = null;
let images = {};             // imageId -> data URL (tracing images; kept out of undo history)
const imgCache = {};         // imageId -> loaded <img>
let exporting = false;       // true while drawing a PNG/PDF instead of the screen
const view = { cx: 180, cy: 120, scale: 2 }; // scale = screen px per inch

const ui = {
  tool: 'select',
  selection: null,      // {type: 'wall'|'vertex'|'room'|'opening'|'stair', id}
  hover: null,
  hoverWall: null,      // wall highlighted from the panel
  mouse: null, screen: null,
  snap: null,
  draw: null,
  drag: null,
  pan: null,
  place: null,          // door/window ghost
  tape: null,           // tape measure {a, b, live}
  splitAt: null,
  space: false, alt: false, shift: false,
};
const undoStack = [], redoStack = [];

/** Screen-pixel tolerance, roomier for fingers than for a mouse. */
const T = px => px * (ui.touch ? 2.2 : 1);
const snapOn = () => prefs.snap && !ui.alt;
const angleLock = () => ui.shift || ui.angleLock;
const phoneLayout = matchMedia('(max-width: 900px)');

function loadJSON(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }
function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } }
const savePrefs = () => saveJSON(PREFS_KEY, prefs);

let saveTimer = null, imagesDirty = false, storageOK = true;
function persist() {
  if (!project) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 300);
}
async function saveNow() {
  if (!project || !storageOK) return;
  const rec = { id: project.id, name: project.name, updated: Date.now(), project: JSON.parse(JSON.stringify(project)), view: { ...view } };
  try {
    await Store.putProject(rec);
    if (imagesDirty) { await Store.putProject({ id: 'img:' + project.id, images }); imagesDirty = false; }
    saveJSON('blueprint.last', project.id);
  } catch (err) {
    console.error(err);
    flash('Could not save in this browser (storage may be full or blocked). Export a backup file to keep your work.');
  }
}

// ---------------------------------------------------------------- projects & floors
const uidStr = p => p + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);

function newFloor(name) {
  const f = M.newDoc();
  delete f.settings; delete f.units;
  return Object.assign(f, { id: uidStr('fl'), name, ceiling: 96, background: null });
}
function newProject(name = 'My house') {
  const settings = M.newDoc().settings;
  const first = newFloor('1st floor');
  return { format: 'blueprint-project', version: 2, id: uidStr('p'), name, settings, floors: [first], activeFloor: first.id };
}
/** Give every floor its hidden link to the project settings and fill in anything missing. */
function linkProject(pj) {
  pj.settings = Object.assign(M.newDoc().settings, pj.settings || {});
  pj.floors = pj.floors.map(fl => {
    const f = M.upgradeDoc({ ...fl });
    delete f.units;
    Object.defineProperty(f, 'settings', { value: pj.settings, enumerable: false, writable: true, configurable: true });
    f.ceiling ??= 96; f.background ??= null; f.name ??= 'Floor';
    return f;
  });
  if (!pj.floors.some(f => f.id === pj.activeFloor)) pj.activeFloor = pj.floors[0].id;
  return pj;
}
function setProject(pj) {
  project = linkProject(pj);
  doc = project.floors.find(f => f.id === project.activeFloor);
}
const floorIndex = () => project.floors.findIndex(f => f.id === doc.id);

// ---------------------------------------------------------------- history
const snapshot = () => JSON.stringify(project);
function restore(json) {
  const pj = JSON.parse(json);
  setProject(pj);
  renderFloorTabs();
}
function commit(before) {
  if (before !== snapshot()) {
    undoStack.push(before);
    if (undoStack.length > 300) undoStack.shift();
    redoStack.length = 0;
  }
  afterChange();
}
function afterChange() {
  if (mode3d) refresh3D();
  validateSelection();
  persist();
  updateChrome();
  buildPanel();
  render();
}
function undo() {
  if (!undoStack.length) return;
  cancelDraw();
  redoStack.push(snapshot());
  restore(undoStack.pop());
  afterChange();
}
function redo() {
  if (!redoStack.length) return;
  cancelDraw();
  undoStack.push(snapshot());
  restore(redoStack.pop());
  afterChange();
}
function collection(type) {
  return { wall: doc.walls, vertex: doc.vertices, room: doc.rooms, opening: doc.openings, stair: doc.stairs, furniture: doc.furniture }[type];
}
function validateSelection() {
  const s = ui.selection;
  if (s && !collection(s.type)?.[s.id]) ui.selection = null;
}

// ---------------------------------------------------------------- canvas & view
const stage = document.getElementById('stage');
const canvas = document.getElementById('plan');
const screenCtx = canvas.getContext('2d');
let ctx = screenCtx;
let W = 0, H = 0, DPR = 1;

function resize() {
  const r = stage.getBoundingClientRect();
  DPR = window.devicePixelRatio || 1;
  W = r.width; H = r.height;
  canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
  render();
}
new ResizeObserver(resize).observe(stage);

const toScreen = p => ({ x: (p.x - view.cx) * view.scale + W / 2, y: (p.y - view.cy) * view.scale + H / 2 });
const toWorld = (sx, sy) => ({ x: (sx - W / 2) / view.scale + view.cx, y: (sy - H / 2) / view.scale + view.cy });

function zoomAt(factor, sx, sy) {
  const before = toWorld(sx, sy);
  view.scale = Math.min(60, Math.max(0.08, view.scale * factor));
  const after = toWorld(sx, sy);
  view.cx += before.x - after.x;
  view.cy += before.y - after.y;
  updateChrome(); persist(); render();
}

function planBounds(d = doc) {
  const pts = [...Object.values(d.vertices)];
  for (const st of Object.values(d.stairs)) pts.push(...M.stairGeom(st).corners);
  for (const f of Object.values(d.furniture)) pts.push(...M.furnGeom(f).corners);
  if (!pts.length) return null;
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

function fitView() {
  const b = planBounds();
  if (!b) { view.cx = 180; view.cy = 120; view.scale = 2; }
  else {
    const w = Math.max(b.maxX - b.minX, 60), h = Math.max(b.maxY - b.minY, 60);
    view.scale = Math.min(60, Math.max(0.08, Math.min((W - 140) / w, (H - 140) / h)));
    view.cx = (b.minX + b.maxX) / 2; view.cy = (b.minY + b.maxY) / 2;
  }
  updateChrome(); persist(); render();
}

function gridInfo() {
  const levels = gridLevels(prefs.units);
  let i = levels.findIndex(l => l * view.scale >= 12);
  if (i < 0) i = levels.length - 1;
  const minor = levels[i];
  let major = levels[i + 1] ?? minor * 10;
  if (major * view.scale < 48 && levels[i + 2]) major = levels[i + 2];
  return { minor, major };
}

// ---------------------------------------------------------------- wall geometry
/** Wall outlines with clean mitred corners, plus each wall's two face segments (both ordered a→b). */
function wallGeometry(d = doc) {
  const ends = {};
  for (const w of Object.values(d.walls)) {
    (ends[w.a] ||= []).push({ w, other: w.b });
    (ends[w.b] ||= []).push({ w, other: w.a });
  }
  const corner = {};
  for (const [vid, list] of Object.entries(ends)) {
    const v = d.vertices[vid];
    for (const e of list) {
      e.d = norm(sub(d.vertices[e.other], v));
      e.ang = Math.atan2(e.d.y, e.d.x);
      e.h = e.w.thickness / 2;
    }
    list.sort((a, b) => a.ang - b.ang);
    const n = list.length;
    for (let i = 0; i < n; i++) {
      const e = list[i];
      const nl = perp(e.d), nr = mul(nl, -1);
      let left = add(v, mul(nl, e.h)), right = add(v, mul(nr, e.h));
      if (n > 1) {
        const ccw = list[(i + 1) % n], cw = list[(i - 1 + n) % n];
        const lim = 6 * Math.max(e.h, ccw.h, cw.h);
        const Lp = lineIntersect(left, e.d, add(v, mul(perp(ccw.d), -ccw.h)), ccw.d);
        if (Lp && dist(Lp, v) < lim) left = Lp;
        const Rp = lineIntersect(right, e.d, add(v, mul(perp(cw.d), cw.h)), cw.d);
        if (Rp && dist(Rp, v) < lim) right = Rp;
      }
      corner[`${e.w.id}:${vid}`] = { left, right };
    }
  }
  const polys = {}, faces = {};
  for (const w of Object.values(d.walls)) {
    const ca = corner[`${w.id}:${w.a}`], cb = corner[`${w.id}:${w.b}`];
    polys[w.id] = [ca.left, cb.right, d.vertices[w.b], cb.left, ca.right, d.vertices[w.a]];
    faces[w.id] = { plus: [ca.left, cb.right], minus: [ca.right, cb.left] };
  }
  return { polys, faces };
}

/** Which side of a wall (+1 / -1 along its normal) faces into a room, or 0 for none. */
function roomSideOfWall(w) {
  const rooms = M.roomsUsingWall(doc, w.id);
  if (!rooms.length) return 0;
  const A = doc.vertices[w.a], B = doc.vertices[w.b];
  const c = labelPoint(M.roomPoints(doc, rooms[0]));
  const n = perp(norm(sub(B, A)));
  return dot(sub(c, mul(add(A, B), 0.5)), n) >= 0 ? 1 : -1;
}

// ---------------------------------------------------------------- snapping
/**
 * Snap a raw world point. Order: corners (wall centers, wall faces, items) > walls & faces > grid + alignment.
 * Holding Alt turns snapping off; holding Shift locks the angle to 15° steps from `from`.
 */
function snapPoint(raw, opts = {}) {
  const exclude = opts.exclude || new Set();
  const px = 1 / view.scale;
  const step = gridInfo().minor;
  const snapping = snapOn();

  if (opts.from && angleLock()) {
    const d = sub(raw, opts.from);
    let a = Math.atan2(d.y, d.x);
    a = Math.round(a / rad(15)) * rad(15);
    let len = Math.hypot(d.x, d.y);
    if (snapping) len = Math.round(len / step) * step;
    return { x: opts.from.x + Math.cos(a) * len, y: opts.from.y + Math.sin(a) * len, type: 'angle' };
  }
  if (!snapping) return { ...raw, type: 'free' };

  const { faces } = wallGeometry();
  const walls = Object.values(doc.walls).filter(w => !exclude.has(w.a) && !exclude.has(w.b));
  const faceCorners = [];
  for (const w of walls) for (const f of [faces[w.id].plus, faces[w.id].minus]) faceCorners.push(f[0], f[1]);
  let best = null, bd = T(10) * px;
  const consider = (p, type, extra) => { const d = dist(p, raw); if (d <= bd) { bd = d; best = { x: p.x, y: p.y, type, ...extra }; } };
  for (const p of opts.extra || []) consider(p, 'vertex', { pending: true });
  if (best) return best;
  // Drawing a room by its inside: wall faces matter more than wall centers.
  const centersFirst = !opts.preferFaces;
  if (centersFirst) for (const v of Object.values(doc.vertices)) if (!exclude.has(v.id)) consider(v, 'vertex', { id: v.id });
  if (best) return best;
  bd = T(8) * px;
  for (const c of faceCorners) consider(c, 'corner');
  if (best) return best;
  if (!centersFirst) { bd = T(8) * px; for (const v of Object.values(doc.vertices)) if (!exclude.has(v.id)) consider(v, 'vertex', { id: v.id }); }
  if (opts.items) {
    for (const o of Object.values(doc.openings)) {
      const g = M.openingGeom(doc, o);
      if (!g) continue;
      for (const p of [g.p1, g.p2]) for (const s of [-1, 1]) consider(add(p, mul(g.n, s * g.h)), 'corner');
    }
    for (const st of Object.values(doc.stairs)) for (const p of M.stairGeom(st).corners) consider(p, 'corner');
  }
  if (best) return best;

  const alignTo = [...Object.values(doc.vertices).filter(v => !exclude.has(v.id)), ...faceCorners, ...(opts.extra || [])];
  const tol = T(6) * px;

  if (!opts.noWall) {
    bd = T(8) * px;
    let seg = null;
    for (const w of walls) {
      const A = doc.vertices[w.a], B = doc.vertices[w.b];
      const pr = projectToSegment(raw, A, B);
      if (pr.d < bd) { bd = pr.d; best = { x: pr.x, y: pr.y, type: 'wall', wallId: w.id, t: pr.t }; seg = [A, B]; }
      for (const f of [faces[w.id].plus, faces[w.id].minus]) {
        const q = projectToSegment(raw, f[0], f[1]);
        if (q.d < bd) { bd = q.d; best = { x: q.x, y: q.y, type: 'face' }; seg = f; }
      }
    }
    if (best) {
      // slide along the wall to line up with a nearby corner
      const dir = norm(sub(seg[1], seg[0]));
      let ba = tol, pick = null;
      for (const c of alignTo) {
        const off = dot(sub(c, best), dir);
        if (Math.abs(off) < ba && dist(c, best) > 1e-6) { ba = Math.abs(off); pick = c; }
      }
      if (pick) {
        const moved = add(best, mul(dir, dot(sub(pick, best), dir)));
        const L = dist(seg[0], seg[1]);
        const t = dot(sub(moved, seg[0]), dir) / (L || 1);
        if (t >= 0 && t <= 1) {
          best.x = moved.x; best.y = moved.y;
          if (best.type === 'wall') best.t = t;
          best.guides = [{ a: pick }];
        }
      }
      return best;
    }
  }

  let x = Math.round(raw.x / step) * step, y = Math.round(raw.y / step) * step;
  const guides = [];
  let bx = tol, by = tol, gx = null, gy = null;
  for (const c of alignTo) {
    const dx = Math.abs(c.x - raw.x), dy = Math.abs(c.y - raw.y);
    if (dx < bx) { bx = dx; gx = c; }
    if (dy < by) { by = dy; gy = c; }
  }
  if (gx) x = gx.x;
  if (gy) y = gy.y;
  if (gx) guides.push({ a: gx });
  if (gy) guides.push({ a: gy });
  return { x, y, type: 'grid', guides };
}

// ---------------------------------------------------------------- hit testing
function hitTest(sx, sy) {
  const p = toWorld(sx, sy);
  const px = 1 / view.scale;
  const sel = ui.selection;
  const sp = { x: sx, y: sy };

  // handles of the selected item first
  if (sel?.type === 'opening' && doc.openings[sel.id]) {
    const g = M.openingGeom(doc, doc.openings[sel.id]);
    if (g) {
      if (dist(toScreen(g.p1), sp) < T(9)) return { type: 'opening', id: sel.id, handle: 1 };
      if (dist(toScreen(g.p2), sp) < T(9)) return { type: 'opening', id: sel.id, handle: 2 };
    }
  }
  if (sel?.type === 'stair' && doc.stairs[sel.id]) {
    if (dist(toScreen(stairRotateHandle(doc.stairs[sel.id])), sp) < T(10)) return { type: 'stair', id: sel.id, handle: 'rotate' };
  }

  if (sel?.type === 'furniture' && doc.furniture[sel.id] && !doc.furniture[sel.id].locked) {
    if (dist(toScreen(furnRotateHandle(doc.furniture[sel.id])), sp) < T(10)) return { type: 'furniture', id: sel.id, handle: 'rotate' };
  }

  const v = M.vertexNear(doc, p, T(7) * px);
  if (v) return { type: 'vertex', id: v.id };

  for (const o of Object.values(doc.openings)) {
    const g = M.openingGeom(doc, o);
    if (!g) continue;
    const along = dot(sub(p, g.A), g.d), across = dot(sub(p, g.A), g.n);
    if (Math.abs(along - g.s) <= g.width / 2 && Math.abs(across) <= Math.max(g.h, T(6) * px)) return { type: 'opening', id: o.id };
  }
  const furn = furnitureInDrawOrder();
  for (let i = furn.length - 1; i >= 0; i--) if (pointInPolygon(p, M.furnGeom(furn[i]).corners)) return { type: 'furniture', id: furn[i].id };
  for (const st of Object.values(doc.stairs)) if (pointInPolygon(p, M.stairGeom(st).corners)) return { type: 'stair', id: st.id };

  let best = null, bd = Infinity;
  for (const w of Object.values(doc.walls)) {
    const pr = projectToSegment(p, doc.vertices[w.a], doc.vertices[w.b]);
    const tol = Math.max(w.thickness / 2, T(5) * px);
    if (pr.d <= tol && pr.d < bd) { bd = pr.d; best = { type: 'wall', id: w.id }; }
  }
  if (best) return best;
  let room = null, ra = Infinity;
  for (const r of Object.values(doc.rooms)) {
    const pts = M.roomPoints(doc, r);
    if (pointInPolygon(p, pts)) {
      const a = Math.abs(polygonArea(pts));
      if (a < ra) { ra = a; room = r; }
    }
  }
  return room ? { type: 'room', id: room.id } : null;
}

/** Rugs first, then everything else, so rugs sit underneath. */
function furnitureInDrawOrder() {
  const all = Object.values(doc.furniture);
  return [...all.filter(isFlat), ...all.filter(f => !isFlat(f))];
}
function furnRotateHandle(f) {
  const g = M.furnGeom(f);
  return add(g.at(0, -f.d / 2), mul(g.v, -24 / view.scale));
}

function stairRotateHandle(st) {
  const g = M.stairGeom(st);
  return add(g.at(st.length / 2, 0), mul(g.u, 22 / view.scale));
}

// ---------------------------------------------------------------- rendering
let raf = 0;
function render() { if (!raf) raf = requestAnimationFrame(draw); }

const COLORS = {
  bg: '#fbfbfc', gridMinor: '#eef0f3', gridMajor: '#dde1e7',
  wall: '#2f3640', partition: '#5f6875', wallSel: '#2563eb', wallHover: '#4b5563',
  room: 'rgba(37, 99, 235, 0.045)', roomSel: 'rgba(37, 99, 235, 0.13)', roomHover: 'rgba(37, 99, 235, 0.08)',
  accent: '#2563eb', label: '#1f2430', muted: '#6b7280', guide: '#f97316', tape: '#e11d48',
  inside: '#475569', outside: '#0f766e', item: '#334155',
};
const ACCENT_PILL = { bg: COLORS.accent, color: '#fff', font: '600 11px system-ui, sans-serif' };

function draw() {
  raf = 0;
  if (!doc) return;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.fillStyle = exporting ? '#ffffff' : COLORS.bg;
  ctx.fillRect(0, 0, W, H);
  if (!exporting) {
    drawGrid();
    drawBackground();
    drawFloorBelow();
  }

  const sel = exporting ? null : ui.selection, hov = exporting ? null : ui.hover;
  const isSel = (t, id) => sel && sel.type === t && sel.id === id;
  const isHov = (t, id) => hov && hov.type === t && hov.id === id;
  const G = wallGeometry();

  // rooms and their floors
  for (const r of Object.values(doc.rooms)) {
    const pts = M.roomPoints(doc, r);
    if (pts.length < 3) continue;
    if (r.floor && r.floor.type !== 'none') drawFloor(r, pts);
    pathPoly(pts);
    ctx.fillStyle = isSel('room', r.id) ? COLORS.roomSel : isHov('room', r.id) ? COLORS.roomHover : (r.floor && r.floor.type !== 'none' ? 'rgba(0,0,0,0)' : COLORS.room);
    ctx.fill();
  }

  // stairs (under walls so walls stay crisp where they meet)
  for (const st of Object.values(doc.stairs)) drawStair(st, isSel('stair', st.id), isHov('stair', st.id));

  // furniture
  const clash = exporting ? new Map() : clearanceIssues();
  for (const f of furnitureInDrawOrder()) drawFurnitureItem(f, { warn: clash.has(f.id), hover: isHov('furniture', f.id) });
  if (ui.ghost && !exporting) { ctx.save(); ctx.globalAlpha = 0.65; drawFurnitureItem(ui.ghost, {}); ctx.restore(); }

  // walls, with gaps cut where doors/windows sit
  const roomWalls = new Set();
  for (const r of Object.values(doc.rooms)) M.roomWallIds(doc, r).forEach(id => roomWalls.add(id));
  const selRoomWalls = sel && sel.type === 'room' && doc.rooms[sel.id] ? new Set(M.roomWallIds(doc, doc.rooms[sel.id])) : null;
  const openings = Object.values(doc.openings).map(o => ({ o, g: M.openingGeom(doc, o) })).filter(x => x.g);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, H);
  for (const { g } of openings) {
    const e = g.h + 1 / view.scale;
    const q = [add(g.p1, mul(g.n, e)), add(g.p2, mul(g.n, e)), add(g.p2, mul(g.n, -e)), add(g.p1, mul(g.n, -e))].map(toScreen);
    ctx.moveTo(q[0].x, q[0].y); q.slice(1).forEach(s => ctx.lineTo(s.x, s.y)); ctx.closePath();
  }
  ctx.clip('evenodd');
  for (const w of Object.values(doc.walls)) {
    pathPoly(G.polys[w.id]);
    let c = roomWalls.has(w.id) ? COLORS.wall : COLORS.partition;
    if (isSel('wall', w.id) || (!exporting && ui.hoverWall === w.id)) c = COLORS.wallSel;
    else if (isHov('wall', w.id)) c = COLORS.wallHover;
    ctx.fillStyle = c;
    ctx.fill();
    if (selRoomWalls && selRoomWalls.has(w.id)) { ctx.strokeStyle = COLORS.accent; ctx.lineWidth = 1.5; ctx.stroke(); }
  }
  ctx.restore();

  for (const { o, g } of openings) drawOpening(o, g, isSel('opening', o.id) ? COLORS.accent : isHov('opening', o.id) ? '#4b5563' : COLORS.item);

  drawWallPaint();
  drawMeasurements(G, roomWalls);
  drawRoomLabels();
  if (exporting) return;

  // corners
  if (['select', 'rect', 'poly', 'wall', 'split'].includes(ui.tool) || sel?.type === 'vertex') {
    for (const v of Object.values(doc.vertices)) {
      const s = toScreen(v);
      const on = isSel('vertex', v.id), h = isHov('vertex', v.id);
      ctx.beginPath();
      ctx.arc(s.x, s.y, on || h ? 5 : 3, 0, Math.PI * 2);
      ctx.fillStyle = on ? COLORS.accent : '#fff';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = on || h ? COLORS.accent : '#8a93a0';
      ctx.stroke();
    }
  }

  // selection extras
  if (sel?.type === 'opening' && doc.openings[sel.id]) {
    const o = doc.openings[sel.id], g = M.openingGeom(doc, o);
    if (g) {
      drawOpeningDims(g, G);
      for (const p of [g.p1, g.p2]) handle(toScreen(p));
    }
  }
  if (sel?.type === 'furniture' && doc.furniture[sel.id]) {
    const f = doc.furniture[sel.id], g = M.furnGeom(f);
    ctx.save();
    pathPoly(g.corners); ctx.strokeStyle = COLORS.accent; ctx.lineWidth = 1.5; ctx.setLineDash([5, 3]); ctx.stroke(); ctx.setLineDash([]);
    if (!f.locked) {
      const a = toScreen(g.at(0, -f.d / 2)), h = toScreen(furnRotateHandle(f));
      ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(h.x, h.y); ctx.stroke();
      ctx.beginPath(); ctx.arc(h.x, h.y, 6, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 2; ctx.stroke();
    } else {
      const c = toScreen(g.corners[1]);
      pill('🔒', c.x, c.y, 0, { bg: '#fff', border: COLORS.accent });
    }
    ctx.restore();
    const lab = toScreen(g.at(0, f.d / 2));
    const off = mul(g.v, 16);
    pill(`${formatLen(f.w, prefs.units)} × ${formatLen(f.d, prefs.units)}`, lab.x + off.x, lab.y + off.y, 0, ACCENT_PILL);
  }
  if (sel?.type === 'stair' && doc.stairs[sel.id]) {
    const st = doc.stairs[sel.id];
    const a = toScreen(M.stairGeom(st).at(st.length / 2, 0)), h = toScreen(stairRotateHandle(st));
    ctx.save(); ctx.strokeStyle = COLORS.accent; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(h.x, h.y); ctx.stroke(); ctx.restore();
    ctx.beginPath(); ctx.arc(h.x, h.y, 6, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
    ctx.strokeStyle = COLORS.accent; ctx.lineWidth = 2; ctx.stroke();
  }

  drawToolPreview(G);
  drawTape();
  if (ui.loupe) drawLoupe(ui.loupe);
  updateDrawBar();
  document.getElementById('emptyHint').hidden = Object.keys(doc.vertices).length > 0 || Object.keys(doc.stairs).length > 0 || Object.keys(doc.furniture).length > 0 || !!doc.background || !!ui.draw || libraryOpen();
}

/** Magnifier above the finger so you can see exactly where a point will land. */
function drawLoupe(p) {
  const r = 54, zoom = 2;
  let cx = Math.min(W - r - 6, Math.max(r + 6, p.x)), cy = p.y - 110;
  if (cy - r < 6) cy = p.y + 110;
  const src = r / zoom;
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.closePath();
  ctx.fillStyle = COLORS.bg; ctx.fill();
  ctx.clip();
  ctx.drawImage(canvas, (p.x - src) * DPR, (p.y - src) * DPR, src * 2 * DPR, src * 2 * DPR, cx - r, cy - r, r * 2, r * 2);
  ctx.restore();
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.lineWidth = 2; ctx.strokeStyle = COLORS.accent; ctx.stroke();
  ctx.strokeStyle = COLORS.guide; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(cx - 8, cy); ctx.lineTo(cx + 8, cy); ctx.moveTo(cx, cy - 8); ctx.lineTo(cx, cy + 8); ctx.stroke();
  ctx.restore();
}

// ---------- furniture
function drawFurnitureItem(f, { warn, hover }) {
  const c = toScreen(f);
  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.rotate(f.angle);
  ctx.scale(view.scale, view.scale);
  drawFurniture(ctx, f, 1 / view.scale, { outline: warn ? COLORS.tape : hover ? '#4b5563' : null });
  if (warn) {
    ctx.beginPath(); ctx.rect(-f.w / 2, -f.d / 2, f.w, f.d);
    ctx.fillStyle = 'rgba(225,29,72,0.12)'; ctx.fill();
  }
  ctx.restore();
}

/** Door swing area as a convex polygon (hinge + arc). */
function doorSwingPoly(o, g) {
  const side = o.swingSide || 1;
  const hingeEnd = o.hingeEnd ? g.p2 : g.p1, freeEnd = o.hingeEnd ? g.p1 : g.p2;
  const H = add(hingeEnd, mul(g.n, side * g.h));
  const J = add(freeEnd, mul(g.n, side * g.h));
  const leaf = add(H, mul(g.n, side * g.width));
  const a1 = Math.atan2(leaf.y - H.y, leaf.x - H.x), a2 = Math.atan2(J.y - H.y, J.x - H.x);
  let delta = a2 - a1;
  while (delta > Math.PI) delta -= 2 * Math.PI;
  while (delta < -Math.PI) delta += 2 * Math.PI;
  const pts = [H];
  for (let i = 0; i <= 8; i++) { const a = a1 + (delta * i) / 8; pts.push({ x: H.x + Math.cos(a) * g.width, y: H.y + Math.sin(a) * g.width }); }
  return pts;
}

/** Furniture that overlaps other furniture/stairs or sits in a door's swing. Map id -> [reasons]. */
function clearanceIssues() {
  const out = new Map();
  const add1 = (id, msg) => { if (!out.has(id)) out.set(id, []); if (!out.get(id).includes(msg)) out.get(id).push(msg); };
  const items = Object.values(doc.furniture).filter(f => !isFlat(f) && !f.mount).map(f => ({ f, poly: M.furnGeom(f).corners }));
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    if (convexOverlap(items[i].poly, items[j].poly)) {
      add1(items[i].f.id, `Overlaps ${items[j].f.name}`);
      add1(items[j].f.id, `Overlaps ${items[i].f.name}`);
    }
  }
  for (const st of Object.values(doc.stairs)) {
    const sp = M.stairGeom(st).corners;
    for (const it of items) if (convexOverlap(it.poly, sp)) add1(it.f.id, 'Overlaps the stairs');
  }
  for (const o of Object.values(doc.openings)) {
    if (o.type !== 'door') continue;
    const g = M.openingGeom(doc, o);
    if (!g) continue;
    const swing = doorSwingPoly(o, g);
    for (const it of items) if (convexOverlap(it.poly, swing, 0.5)) add1(it.f.id, 'Blocks a door from opening');
  }
  return out;
}

// ---------- floors & paint
const FLOOR_PRESETS = {
  wood: [['Light oak', '#dcc19a'], ['Honey', '#c99a62'], ['Walnut', '#8a6142'], ['Gray wash', '#b3aca2'], ['Pine', '#e3c58e']],
  tile: [['White', '#f2f1ec'], ['Gray', '#c8cacc'], ['Terracotta', '#c97b5d'], ['Black & white', '#e8e6e1'], ['Sage', '#b9c4ad']],
  carpet: [['Beige', '#d9cfbb'], ['Gray', '#aeaeb0'], ['Blue', '#8396b3'], ['Green', '#8fa486'], ['Rose', '#c9a4a0']],
  stone: [['Slate', '#7b8088'], ['Travertine', '#dccdb1'], ['Marble', '#eceae5'], ['Sandstone', '#cfb38b'], ['Brick', '#a8604a']],
};
const PAINT_PRESETS = [['White', '#f6f4ef'], ['Warm white', '#efe5d3'], ['Greige', '#d0c7b9'], ['Sage', '#b8c4a9'], ['Sky', '#aebfd0'],
  ['Clay', '#d4a68b'], ['Butter', '#efdca0'], ['Navy', '#3f4f6b'], ['Charcoal', '#4a4d52']];

function drawFloor(r, pts) {
  const f = r.floor;
  ctx.save();
  pathPoly(pts);
  ctx.clip();
  ctx.fillStyle = f.color;
  ctx.fill();
  // draw the pattern in plan inches
  const c = labelPoint(pts);
  const cs = toScreen(c);
  ctx.translate(cs.x, cs.y);
  ctx.scale(view.scale, view.scale);
  ctx.rotate(rad(f.angle || 0));
  let R = 0;
  for (const p of pts) R = Math.max(R, dist(p, c));
  ctx.strokeStyle = shade(f.color, -0.28);
  ctx.lineWidth = 1 / view.scale;
  ctx.globalAlpha = 0.55;
  ctx.beginPath();
  const lines = (step, fn) => { if (step * view.scale >= 3) fn(); };
  if (f.type === 'wood') {
    const plank = 5, board = 48;
    lines(plank, () => {
      for (let y = -R, k = 0; y <= R; y += plank, k++) {
        ctx.moveTo(-R, y); ctx.lineTo(R, y);
        const off = ((k * 19) % board);
        for (let x = -R - off; x <= R; x += board) { ctx.moveTo(x, y); ctx.lineTo(x, y + plank); }
      }
    });
  } else if (f.type === 'tile') {
    const t = 12;
    lines(t, () => {
      for (let x = -R; x <= R; x += t) { ctx.moveTo(x, -R); ctx.lineTo(x, R); }
      for (let y = -R; y <= R; y += t) { ctx.moveTo(-R, y); ctx.lineTo(R, y); }
    });
    if (f.color === '#e8e6e1' && t * view.scale >= 3) { // black & white checker
      ctx.stroke(); ctx.beginPath();
      ctx.globalAlpha = 1; ctx.fillStyle = '#3b3d41';
      for (let x = -R, i = 0; x <= R; x += t, i++) for (let y = -R, j = 0; y <= R; y += t, j++) if ((i + j) % 2) ctx.fillRect(x, y, t, t);
    }
  } else if (f.type === 'stone') {
    const rowH = 16, len = 24;
    lines(rowH, () => {
      for (let y = -R, k = 0; y <= R; y += rowH, k++) {
        ctx.moveTo(-R, y); ctx.lineTo(R, y);
        for (let x = -R + (k % 2) * len / 2; x <= R; x += len) { ctx.moveTo(x, y); ctx.lineTo(x, y + rowH); }
      }
    });
  } else if (f.type === 'carpet') {
    ctx.globalAlpha = 0.18;
    lines(2, () => { for (let x = -R * 2; x <= R * 2; x += 2) { ctx.moveTo(x, -R); ctx.lineTo(x + 2 * R, R); } });
  }
  ctx.stroke();
  ctx.restore();
}

function drawWallPaint() {
  for (const r of Object.values(doc.rooms)) {
    if (!r.wallColor) continue;
    const inner = Q.roomInterior(doc, r);
    ctx.save();
    pathPoly(inner.pts);
    ctx.clip();
    pathPoly(inner.pts);
    ctx.strokeStyle = r.wallColor; ctx.lineWidth = 12;
    ctx.stroke();
    ctx.strokeStyle = shade(r.wallColor, -0.25); ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }
}

function pathPoly(pts) {
  ctx.beginPath();
  pts.forEach((p, i) => { const s = toScreen(p); i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y); });
  ctx.closePath();
}
function line(a, b) { const p = toScreen(a), q = toScreen(b); ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke(); }
function handle(s) {
  ctx.fillStyle = '#fff'; ctx.strokeStyle = COLORS.accent; ctx.lineWidth = 1.5;
  ctx.fillRect(s.x - 4, s.y - 4, 8, 8); ctx.strokeRect(s.x - 4, s.y - 4, 8, 8);
}

function drawGrid() {
  const { minor, major } = gridInfo();
  const tl = toWorld(0, 0), br = toWorld(W, H);
  const lines = (step, color) => {
    ctx.beginPath();
    for (let x = Math.floor(tl.x / step) * step; x <= br.x; x += step) { const sx = Math.round((x - view.cx) * view.scale + W / 2) + 0.5; ctx.moveTo(sx, 0); ctx.lineTo(sx, H); }
    for (let y = Math.floor(tl.y / step) * step; y <= br.y; y += step) { const sy = Math.round((y - view.cy) * view.scale + H / 2) + 0.5; ctx.moveTo(0, sy); ctx.lineTo(W, sy); }
    ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.stroke();
  };
  if (minor * view.scale >= 6) lines(minor, COLORS.gridMinor);
  lines(major, COLORS.gridMajor);
}

function pill(text, x, y, angle = 0, opts = {}) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.font = opts.font || '500 11px system-ui, sans-serif';
  const w = ctx.measureText(text).width + 10;
  ctx.fillStyle = opts.bg || 'rgba(255,255,255,0.92)';
  roundRect(-w / 2, -9, w, 18, 4);
  ctx.fill();
  if (opts.border) { ctx.strokeStyle = opts.border; ctx.lineWidth = 1; ctx.stroke(); }
  ctx.fillStyle = opts.color || COLORS.muted;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, 0, 0.5);
  ctx.restore();
}
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
/** Readable angle for text running along a segment (never upside down). */
function textAngle(a, b) {
  let ang = Math.atan2(b.y - a.y, b.x - a.x);
  if (ang > Math.PI / 2 + 1e-3) ang -= Math.PI;
  if (ang < -Math.PI / 2 + 1e-3) ang += Math.PI;
  return ang;
}
/** Label a segment, nudged `offPx` screen pixels along unit normal n. */
function segLabel(a, b, n, offPx, text, opts) {
  const sa = toScreen(a), sb = toScreen(b);
  if (dist(sa, sb) < 40) return;
  pill(text, (sa.x + sb.x) / 2 + n.x * offPx, (sa.y + sb.y) / 2 + n.y * offPx, textAngle(sa, sb), opts);
}

// ---------- measurements
function drawMeasurements(G, roomWalls) {
  if (prefs.showInside) {
    for (const r of Object.values(doc.rooms)) {
      const inner = Q.roomInterior(doc, r);
      const sign = polygonArea(inner.pts) > 0 ? 1 : -1;
      for (const e of Q.mergeStraight(inner.edges)) {
        const inward = mul(perp(norm(sub(e.b, e.a))), sign);
        segLabel(e.a, e.b, inward, 11, formatLen(dist(e.a, e.b), prefs.units), { color: COLORS.inside });
      }
    }
    for (const w of Object.values(doc.walls)) {
      if (roomWalls.has(w.id)) continue;
      const A = doc.vertices[w.a], B = doc.vertices[w.b];
      segLabel(A, B, perp(norm(sub(B, A))), w.thickness / 2 * view.scale + 10, formatLen(dist(A, B), prefs.units));
    }
  }
  if (prefs.showOutside) {
    for (const run of Q.exteriorRuns(doc, G.faces)) {
      segLabel(run.a, run.b, run.out, 12, formatLen(run.length, prefs.units), { color: COLORS.outside, border: '#99d5cc' });
    }
  }
}

function drawRoomLabels() {
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const r of Object.values(doc.rooms)) {
    const pts = M.roomPoints(doc, r);
    if (pts.length < 3) continue;
    const inner = Q.roomInterior(doc, r);
    const c = toScreen(labelPoint(inner.pts));
    const lines = [{ text: r.name, font: '600 13px system-ui, sans-serif', color: COLORS.label }];
    if (prefs.showAreas) lines.push({ text: formatArea(inner.area, prefs.units), font: '12px system-ui, sans-serif', color: COLORS.muted });
    if (prefs.showDims) {
      const d = Q.roomDims(inner);
      lines.push({ text: `${formatLen(d.w, prefs.units)} × ${formatLen(d.d, prefs.units)}`, font: '12px system-ui, sans-serif', color: COLORS.muted });
    }
    let y = c.y - (lines.length - 1) * 8;
    for (const l of lines) {
      ctx.font = l.font;
      ctx.fillStyle = 'rgba(251,251,252,0.85)';
      const tw = ctx.measureText(l.text).width;
      ctx.fillRect(c.x - tw / 2 - 3, y - 7, tw + 6, 14);
      ctx.fillStyle = l.color;
      ctx.fillText(l.text, c.x, y);
      y += 16;
    }
  }
}

// ---------- doors, windows, openings
function drawOpening(o, g, color) {
  const { p1, p2, n, h, d } = g;
  ctx.save();
  ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.lineCap = 'butt';
  // jambs
  line(add(p1, mul(n, h)), add(p1, mul(n, -h)));
  line(add(p2, mul(n, h)), add(p2, mul(n, -h)));
  if (o.type === 'window') {
    const q = [add(p1, mul(n, h)), add(p2, mul(n, h)), add(p2, mul(n, -h)), add(p1, mul(n, -h))];
    pathPoly(q); ctx.fillStyle = '#fff'; ctx.fill(); ctx.stroke();
    ctx.lineWidth = 1;
    line(add(p1, mul(n, h * 0.3)), add(p2, mul(n, h * 0.3)));
    line(add(p1, mul(n, -h * 0.3)), add(p2, mul(n, -h * 0.3)));
  } else if (o.type === 'door') {
    const side = o.swingSide || 1;
    const hingeEnd = o.hingeEnd ? p2 : p1, freeEnd = o.hingeEnd ? p1 : p2;
    const H = add(hingeEnd, mul(n, side * h));
    const J = add(freeEnd, mul(n, side * h));
    const leaf = add(H, mul(n, side * g.width));
    ctx.lineWidth = 2.5;
    line(H, leaf);
    const sH = toScreen(H), r = g.width * view.scale;
    const a1 = Math.atan2(leaf.y - H.y, leaf.x - H.x), a2 = Math.atan2(J.y - H.y, J.x - H.x);
    let delta = a2 - a1;
    while (delta > Math.PI) delta -= 2 * Math.PI;
    while (delta < -Math.PI) delta += 2 * Math.PI;
    ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.arc(sH.x, sH.y, r, a1, a1 + delta, delta < 0); ctx.stroke();
    ctx.setLineDash([]);
  } else {
    ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
    line(add(p1, mul(n, h)), add(p2, mul(n, h)));
    line(add(p1, mul(n, -h)), add(p2, mul(n, -h)));
  }
  ctx.restore();
  void d;
}

/** Distances from an opening's edges to the ends of the wall face on the room side. */
function openingDims(g, G) {
  const side = roomSideOfWall(g.w) || 1;
  const face = side > 0 ? G.faces[g.w.id].plus : G.faces[g.w.id].minus;
  const left = dot(sub(g.p1, face[0]), g.d);
  const right = dot(sub(face[1], g.p2), g.d);
  return { side, face, left, right };
}
function drawOpeningDims(g, G) {
  const { side, face, left, right } = openingDims(g, G);
  const off = mul(g.n, side * (g.h + 16 / view.scale));
  ctx.save();
  ctx.strokeStyle = COLORS.guide; ctx.lineWidth = 1;
  const segs = [];
  const f0 = add(g.A, mul(g.d, dot(sub(face[0], g.A), g.d)));
  const f1 = add(g.A, mul(g.d, dot(sub(face[1], g.A), g.d)));
  if (left > 0.5) segs.push([f0, g.p1, left]);
  if (right > 0.5) segs.push([g.p2, f1, right]);
  for (const [a, b, len] of segs) {
    const A = add(a, off), B = add(b, off);
    line(A, B);
    for (const p of [A, B]) line(add(p, mul(g.n, 4 / view.scale)), add(p, mul(g.n, -4 / view.scale)));
    const sa = toScreen(A), sb = toScreen(B);
    if (dist(sa, sb) > 30) pill(formatLen(len, prefs.units), (sa.x + sb.x) / 2, (sa.y + sb.y) / 2, textAngle(sa, sb), { color: COLORS.guide, border: COLORS.guide });
  }
  ctx.restore();
}

// ---------- stairs
function drawStair(st, selected, hovered) {
  const g = M.stairGeom(st);
  const color = selected ? COLORS.accent : hovered ? '#4b5563' : COLORS.item;
  ctx.save();
  pathPoly(g.corners);
  ctx.fillStyle = selected ? 'rgba(37,99,235,0.08)' : 'rgba(255,255,255,0.85)';
  ctx.fill();
  ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.lineWidth = 1;
  const hl = st.length / 2, hw = st.width / 2;
  for (let k = 1; k < st.steps; k++) {
    const a = -hl + (st.length * k) / st.steps;
    line(g.at(a, -hw), g.at(a, hw));
  }
  // direction arrow: travelling up
  const s = toScreen(g.at(-hl + st.length * 0.06, 0)), e = toScreen(g.at(hl - st.length * 0.04, 0));
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(e.x, e.y); ctx.stroke();
  const ang = Math.atan2(e.y - s.y, e.x - s.x), ah = Math.min(10, st.width * view.scale * 0.3);
  ctx.beginPath();
  ctx.moveTo(e.x, e.y); ctx.lineTo(e.x - ah * Math.cos(ang - 0.45), e.y - ah * Math.sin(ang - 0.45));
  ctx.moveTo(e.x, e.y); ctx.lineTo(e.x - ah * Math.cos(ang + 0.45), e.y - ah * Math.sin(ang + 0.45));
  ctx.stroke();
  ctx.beginPath(); ctx.arc(s.x, s.y, 2.5, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
  if (st.width * view.scale > 26) {
    const t = toScreen(g.at(-hl + Math.min(st.length * 0.16, 24), 0));
    pill('UP', t.x, t.y, textAngle(s, e), { color, font: '600 10px system-ui, sans-serif' });
  }
  ctx.restore();
}

// ---------- tool previews
function drawToolPreview(G) {
  const d = ui.draw;
  const s = ui.snap;
  if (s && s.guides) {
    ctx.save();
    ctx.setLineDash([4, 4]); ctx.strokeStyle = COLORS.guide; ctx.lineWidth = 1;
    for (const gd of s.guides) {
      const a = toScreen(gd.a), b = toScreen(s);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    ctx.restore();
  }

  const insideMode = doc.settings.drawBy === 'inside';
  const roomBand = (pts, closed) => {
    // show where the walls will go
    const t = doc.settings.wallThickness;
    if (closed && pts.length >= 3 && Math.abs(polygonArea(pts)) > 1) {
      const outer = insideMode ? Q.offsetPolygon(pts, () => t) : Q.offsetPolygon(pts, () => t / 2);
      const inner = insideMode ? pts : Q.offsetPolygon(pts, () => -t / 2);
      ctx.beginPath();
      outer.forEach((p, i) => { const q = toScreen(p); i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y); }); ctx.closePath();
      inner.forEach((p, i) => { const q = toScreen(p); i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y); }); ctx.closePath();
      ctx.fillStyle = 'rgba(37,99,235,0.28)';
      ctx.fill('evenodd');
    }
  };

  if (d && (d.kind === 'poly' || d.kind === 'wall')) {
    const pts = d.kind === 'poly' ? d.points : (d.start ? [d.start] : []);
    if (pts.length) {
      const cur = d.cursor || pts[pts.length - 1];
      const all = [...pts, cur];
      if (d.kind === 'poly') roomBand(all, all.length >= 3);
      ctx.save();
      ctx.beginPath();
      all.forEach((p, i) => { const q = toScreen(p); i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y); });
      if (d.kind === 'wall') {
        ctx.strokeStyle = COLORS.accent; ctx.globalAlpha = 0.35; ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(2, doc.settings.partitionThickness * view.scale); ctx.stroke();
        ctx.globalAlpha = 1;
      }
      ctx.strokeStyle = COLORS.accent; ctx.lineWidth = 1.5; ctx.stroke();
      if (d.kind === 'poly' && pts.length >= 2) {
        const f = toScreen(pts[0]), c = toScreen(cur);
        ctx.setLineDash([5, 5]); ctx.globalAlpha = 0.5;
        ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(f.x, f.y); ctx.stroke();
      }
      ctx.restore();
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = toScreen(pts[i]), b = toScreen(pts[i + 1]);
        if (dist(a, b) > 40) pill(formatLen(dist(pts[i], pts[i + 1]), prefs.units), (a.x + b.x) / 2, (a.y + b.y) / 2, textAngle(a, b));
      }
      const last = pts[pts.length - 1];
      const len = dist(last, cur);
      if (len > 0.01) {
        const a = toScreen(last), c = toScreen(cur);
        const ang = (deg(Math.atan2(-(cur.y - last.y), cur.x - last.x)) + 360) % 360;
        pill(`${formatLen(len, prefs.units)}  ·  ${Math.round(ang * 10) / 10}°`, (a.x + c.x) / 2, (a.y + c.y) / 2 - 16, 0, ACCENT_PILL);
      }
      for (const p of pts) dot5(toScreen(p), '#fff', COLORS.accent);
      if (d.kind === 'poly' && pts.length >= 3 && dist(toScreen(pts[0]), toScreen(cur)) < T(10)) {
        const f = toScreen(pts[0]);
        ctx.beginPath(); ctx.arc(f.x, f.y, 9, 0, Math.PI * 2); ctx.strokeStyle = COLORS.accent; ctx.lineWidth = 2; ctx.stroke();
      }
    }
  }

  if (d && d.kind === 'rect' && d.start) {
    const a = d.start, b = d.cursor || a;
    const pts = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
    roomBand(pts, true);
    ctx.save(); pathPoly(pts); ctx.strokeStyle = COLORS.accent; ctx.lineWidth = 1.5; ctx.stroke(); ctx.restore();
    const sa = toScreen(a), sb = toScreen(b);
    const wdt = Math.abs(b.x - a.x), hgt = Math.abs(b.y - a.y);
    if (wdt > 0.01) pill(formatLen(wdt, prefs.units), (sa.x + sb.x) / 2, Math.min(sa.y, sb.y) - 16, 0, ACCENT_PILL);
    if (hgt > 0.01) pill(formatLen(hgt, prefs.units), Math.max(sa.x, sb.x) + 14, (sa.y + sb.y) / 2, -Math.PI / 2, ACCENT_PILL);
  }

  if (d && d.kind === 'stair' && d.start) {
    const st = stairFromDrag(d.start, d.cursor || d.start);
    ctx.save(); ctx.globalAlpha = 0.7; drawStair(st, true, false); ctx.restore();
    const g = M.stairGeom(st);
    const a = toScreen(g.at(-st.length / 2, st.width / 2)), b = toScreen(g.at(st.length / 2, st.width / 2));
    pill(`${formatLen(st.length, prefs.units)} · ${st.steps} steps`, (a.x + b.x) / 2, (a.y + b.y) / 2, textAngle(a, b), ACCENT_PILL);
  }

  // door / window ghost
  if (ui.place && !ui.drag) {
    const o = ui.place;
    const g = M.openingGeom(doc, o);
    if (g) {
      ctx.save(); ctx.globalAlpha = 0.85;
      const e = g.h + 1 / view.scale;
      pathPoly([add(g.p1, mul(g.n, e)), add(g.p2, mul(g.n, e)), add(g.p2, mul(g.n, -e)), add(g.p1, mul(g.n, -e))]);
      ctx.fillStyle = COLORS.bg; ctx.fill();
      drawOpening(o, g, COLORS.accent);
      ctx.restore();
      drawOpeningDims(g, G);
    }
  }

  // split preview
  if (ui.tool === 'split' && ui.splitAt) {
    const { wall, point } = ui.splitAt;
    const A = doc.vertices[wall.a], B = doc.vertices[wall.b];
    const q = toScreen(point);
    const n = norm(perp(sub(B, A)));
    const h = (wall.thickness / 2) * view.scale + 6;
    ctx.save();
    ctx.strokeStyle = COLORS.guide; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(q.x - n.x * h, q.y - n.y * h); ctx.lineTo(q.x + n.x * h, q.y + n.y * h); ctx.stroke();
    ctx.restore();
    const sa = toScreen(A), sb = toScreen(B);
    const ang = textAngle(sa, sb);
    const o = mul(n, -(h + 12));
    pill(formatLen(dist(A, point), prefs.units), (sa.x + q.x) / 2 + o.x, (sa.y + q.y) / 2 + o.y, ang, { color: COLORS.guide, border: COLORS.guide });
    pill(formatLen(dist(point, B), prefs.units), (q.x + sb.x) / 2 + o.x, (q.y + sb.y) / 2 + o.y, ang, { color: COLORS.guide, border: COLORS.guide });
  }

  // snap marker
  if (s && (ui.draw || ui.drag || ['rect', 'poly', 'wall', 'stair', 'tape'].includes(ui.tool))) {
    const q = toScreen(s);
    ctx.save();
    ctx.strokeStyle = s.type === 'grid' || s.type === 'free' ? COLORS.muted : COLORS.guide;
    ctx.lineWidth = 1.5;
    if (s.type === 'vertex' || s.type === 'corner') { ctx.beginPath(); ctx.arc(q.x, q.y, 7, 0, Math.PI * 2); ctx.stroke(); }
    else if (s.type === 'wall' || s.type === 'face') { ctx.beginPath(); ctx.moveTo(q.x, q.y - 6); ctx.lineTo(q.x + 6, q.y); ctx.lineTo(q.x, q.y + 6); ctx.lineTo(q.x - 6, q.y); ctx.closePath(); ctx.stroke(); }
    else if (!ui.drag) { ctx.beginPath(); ctx.moveTo(q.x - 5, q.y); ctx.lineTo(q.x + 5, q.y); ctx.moveTo(q.x, q.y - 5); ctx.lineTo(q.x, q.y + 5); ctx.stroke(); }
    ctx.restore();
  }
}
function dot5(q, fill, stroke) {
  ctx.beginPath(); ctx.arc(q.x, q.y, 3.5, 0, Math.PI * 2);
  ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.stroke();
}

function drawCalibration() {
  const c = ui.cal;
  if (!c) return;
  const a = toScreen(c.a), b = toScreen(c.b);
  ctx.save();
  ctx.strokeStyle = COLORS.guide; ctx.fillStyle = COLORS.guide; ctx.lineWidth = 2; ctx.setLineDash([6, 4]);
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); ctx.setLineDash([]);
  for (const p of [a, b]) {
    ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, Math.PI * 2); ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(p.x - 9, p.y); ctx.lineTo(p.x + 9, p.y); ctx.moveTo(p.x, p.y - 9); ctx.lineTo(p.x, p.y + 9); ctx.lineWidth = 1; ctx.stroke();
  }
  ctx.restore();
  if (!c.live) pill('Type the real distance', (a.x + b.x) / 2, (a.y + b.y) / 2 - 16, 0, { bg: COLORS.guide, color: '#fff', font: '600 11px system-ui, sans-serif' });
}

function drawTape() {
  drawCalibration();
  const t = ui.tape;
  if (!t) return;
  const a = toScreen(t.a), b = toScreen(t.b);
  ctx.save();
  ctx.strokeStyle = COLORS.tape; ctx.fillStyle = COLORS.tape; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  const n = norm(perp(sub(b, a)));
  for (const p of [a, b]) {
    ctx.beginPath(); ctx.moveTo(p.x + n.x * 7, p.y + n.y * 7); ctx.lineTo(p.x - n.x * 7, p.y - n.y * 7); ctx.stroke();
    ctx.beginPath(); ctx.arc(p.x, p.y, 3, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
  const len = dist(t.a, t.b);
  if (len > 0.01) {
    const off = mul(n, -14);
    pill(formatLen(len, prefs.units), (a.x + b.x) / 2 + off.x, (a.y + b.y) / 2 + off.y, textAngle(a, b),
      { bg: COLORS.tape, color: '#fff', font: '600 12px system-ui, sans-serif' });
  }
}

// ---------------------------------------------------------------- tools
const HINTS = {
  select: 'Click to select. Drag a corner to reshape, drag a wall to push it in or out (Shift: move freely). Delete removes.',
  pan: 'Drag to move around the plan. Scroll to zoom.',
  rect: 'Drag out a room, or click two corners. After the first click you can type a size like 12\' x 10\' and press Enter.',
  poly: 'Click each corner. Type a length + Enter for an exact wall (add @45 for an angle). Click the first corner or press Enter to close. Backspace removes the last corner.',
  wall: 'Click to start, click to end. Type a length + Enter for an exact length. Ends when you connect to another wall; Esc stops.',
  split: 'Click a wall where you want to divide it into two walls. You can then drag the new corner to bend it.',
  door: 'Click a wall to add a door. Drag it along the wall to position it; flip its swing in the panel. Esc when done.',
  window: 'Click a wall to add a window. Drag it along the wall to position it. Esc when done.',
  opening: 'Click a wall to add an opening (a doorway with no door). Esc when done.',
  stair: 'Drag in the direction you walk up to draw a staircase, or click to drop a standard one.',
  calibrate: 'Set scale: click a point on the tracing image, then a second point a known distance away. Then type the real distance.',
  bgmove: 'Drag to slide the tracing image into place. Press Esc or “Done moving” when it lines up.',
  tape: 'Click two points to measure between them. It snaps to corners, wall faces, doors, windows and stairs. Esc clears.',
};
const TOUCH_HINTS = {
  select: 'Tap something to select it, then drag it to move. One finger moves the view; pinch to zoom.',
  pan: 'Drag to move around. Pinch to zoom.',
  rect: 'Drag out a room with one finger, or tap two corners. “Size…” lets you type exact measurements.',
  poly: 'Slide to aim, lift to place each corner. Tap the first corner or “Finish” to close the room.',
  wall: 'Slide to aim, lift to place each end. Tap “Done” to stop.',
  split: 'Slide along a wall and lift where you want to split it.',
  door: 'Slide along a wall and lift to place the door.',
  window: 'Slide along a wall and lift to place the window.',
  opening: 'Slide along a wall and lift to place the opening.',
  stair: 'Drag in the direction you walk up, or tap to drop a standard staircase.',
  tape: 'Drag from one point to another, or tap two points.',
};
const insideMode = () => doc.settings.drawBy === 'inside';
const DRAW_TOOLS = ['rect', 'poly', 'wall', 'split', 'door', 'window', 'opening', 'stair', 'tape', 'calibrate'];

function setTool(t) {
  cancelDraw();
  ui.tool = t;
  ui.splitAt = null; ui.place = null; ui.snap = null;
  if (t !== 'tape') ui.tape = null;
  if (t !== 'calibrate') ui.cal = null;
  if (!ui.selection && doc && panel) buildPanel();
  document.querySelectorAll('.tool[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
  updateCursor();
  updateChrome();
  updateDrawBar();
  if (phoneLayout.matches && t !== 'select') { closeSheet(); showTip(TOUCH_HINTS[t] || HINTS[t]); }
  else document.getElementById('tip').classList.remove('show');
  render();
}

function cancelDraw() {
  ui.draw = null;
  hideLenInput();
  updateDrawBar();
}

function updateCursor() {
  let c = 'default';
  if (ui.pan || (ui.space && !ui.drag)) c = ui.pan ? 'grabbing' : 'grab';
  else if (ui.tool === 'pan') c = 'grab';
  else if (ui.tool === 'bgmove') c = 'move';
  else if (DRAW_TOOLS.includes(ui.tool)) c = 'crosshair';
  else if (ui.hover?.handle === 'rotate') c = 'grab';
  else if (ui.hover?.handle) c = 'ew-resize';
  else if (ui.hover && ui.hover.type !== 'room') c = 'move';
  else if (ui.hover) c = 'pointer';
  canvas.style.cursor = c;
}

/** Commit a polygon room. Points are the inside of the walls (or wall centers, per the plan setting). */
function finishPoly(points) {
  let pts = points.filter((p, i) => dist(p, points[(i + 1) % points.length]) > 0.05);
  if (pts.length >= 3 && selfIntersects(pts)) { flash('That shape crosses over itself. Keep going or press Backspace to remove corners.'); return; }
  if (pts.length < 3 || Math.abs(polygonArea(pts)) < 1) { cancelDraw(); render(); return; }
  if (doc.settings.drawBy === 'inside') pts = Q.offsetPolygon(pts, () => doc.settings.wallThickness / 2);
  const before = snapshot();
  const ids = pts.map(p => M.resolvePoint(doc, p));
  if (new Set(ids).size !== ids.length) { restore(before); cancelDraw(); render(); return; }
  const rid = M.addRoom(doc, ids);
  cancelDraw();
  ui.selection = { type: 'room', id: rid };
  commit(before);
}

function addWallSegment(p) {
  const d = ui.draw;
  if (dist(p, d.start) < 0.05) { cancelDraw(); render(); return; }
  const before = snapshot();
  const endExisting = !!(M.vertexNear(doc, p, 0.25) || M.wallNear(doc, p, 0.25));
  const a = d.startVid && doc.vertices[d.startVid] ? d.startVid : M.resolvePoint(doc, d.start);
  const b = M.resolvePoint(doc, p);
  const wid = M.addWallPath(doc, a, b, doc.settings.partitionThickness).pop();
  commit(before);
  if (endExisting) { ui.selection = wid ? { type: 'wall', id: wid } : null; cancelDraw(); buildPanel(); }
  else { d.start = { x: p.x, y: p.y }; d.startVid = b; }
  render();
}

function finishRect(a, b) {
  if (Math.abs(b.x - a.x) < 1 || Math.abs(b.y - a.y) < 1) { cancelDraw(); render(); return; }
  finishPoly([a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]);
}

function stairFromDrag(a, b) {
  const len = dist(a, b);
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, width: 36, length: len, steps: Math.max(2, Math.round(len / 10)), angle };
}

/** Door/window ghost on the wall under the cursor. */
function placementAt(raw, type, width) {
  const near = M.wallNear(doc, raw, Math.max(T(16) / view.scale, 6));
  if (!near) return null;
  const w = near.wall;
  const L = M.wallLength(doc, w);
  let along = near.t * L;
  if (snapOn()) {
    const step = gridInfo().minor;
    along = Math.round(along / step) * step;
    if (Math.abs(near.t * L - L / 2) < T(10) / view.scale) along = L / 2;
  }
  const def = M.OPENING_DEFAULTS[type];
  const swingSide = roomSideOfWall(w) || 1;
  return { id: '_ghost', type, wall: w.id, offset: along, ...def, width: width ?? def.width, hingeEnd: false, swingSide };
}

// ---------------------------------------------------------------- pointer input
// Mouse: hover shows previews, a click acts.
// Touch: one finger aims (with a magnifier) and lifting the finger acts; two fingers pan and zoom.
const touches = new Map();
let pinch = null;
const AIM_TOOLS = ['poly', 'wall', 'split', 'door', 'window', 'opening', 'calibrate'];

canvas.addEventListener('contextmenu', e => e.preventDefault());

/** What a click (mouse) or a lifted finger (touch) does with the current tool. */
function toolClick(raw, sx, sy) {
  const tool = ui.tool;
  if (tool === 'calibrate') {
    if (!doc.background) { flash('Upload a tracing image first.'); return; }
    const p = { ...raw };
    if (!ui.cal || !ui.cal.live) { ui.cal = { a: p, b: p, live: true }; hideLenInput(); }
    else if (dist(toScreen(ui.cal.a), toScreen(p)) > T(6)) {
      ui.cal.b = p; ui.cal.live = false;
      showLenInput('', 'calibrate');
    }
    render();
    return;
  }
  if (tool === 'split') {
    if (ui.splitAt) {
      const before = snapshot();
      const vid = M.splitWall(doc, ui.splitAt.wall.id, ui.splitAt.t);
      ui.selection = { type: 'vertex', id: vid };
      ui.splitAt = null;
      commit(before);
    }
    return;
  }
  if (['door', 'window', 'opening'].includes(tool)) {
    const g = placementAt(raw, tool);
    if (!g) { flash('Doors and windows go on a wall. Tap or click on a wall.'); return; }
    const before = snapshot();
    const { id, type, wall, offset, ...props } = g;
    const oid = M.addOpening(doc, type, wall, offset, props);
    ui.selection = { type: 'opening', id: oid };
    ui.place = null;
    commit(before);
    return;
  }
  if (tool === 'rect') {
    const s = snapPoint(raw, { preferFaces: insideMode(), extra: ui.draw ? [ui.draw.start] : [] });
    if (!ui.draw) ui.draw = { kind: 'rect', start: { x: s.x, y: s.y }, cursor: { x: s.x, y: s.y }, downAt: { sx, sy } };
    else finishRect(ui.draw.start, { x: s.x, y: s.y });
    render();
    return;
  }
  if (tool === 'poly') {
    const pts = ui.draw?.points || [];
    const s = snapPoint(raw, { from: pts[pts.length - 1], extra: pts, preferFaces: insideMode() });
    const p = { x: s.x, y: s.y };
    if (!ui.draw) { ui.draw = { kind: 'poly', points: [p], cursor: p }; render(); updateDrawBar(); return; }
    if (pts.length >= 3 && dist(toScreen(pts[0]), toScreen(p)) < T(10)) { finishPoly(pts); return; }
    if (dist(toScreen(pts[pts.length - 1]), toScreen(p)) < T(4)) { if (pts.length >= 3) finishPoly(pts); return; } // double-click
    pts.push(p);
    render(); updateDrawBar();
    return;
  }
  if (tool === 'wall') {
    const s = snapPoint(raw, { from: ui.draw?.start });
    const p = { x: s.x, y: s.y };
    if (!ui.draw) { ui.draw = { kind: 'wall', start: p, cursor: p, startVid: s.type === 'vertex' ? s.id : null }; render(); updateDrawBar(); return; }
    if (dist(toScreen(ui.draw.start), toScreen(p)) < T(4)) { cancelDraw(); render(); return; } // double-click ends
    addWallSegment(p);
  }
}

canvas.addEventListener('pointerdown', e => {
  if (document.activeElement !== lenInput) canvas.focus();
  const sx = e.offsetX, sy = e.offsetY;
  ui.alt = e.altKey; ui.shift = e.shiftKey;
  const isTouch = e.pointerType === 'touch' || e.pointerType === 'pen';
  ui.touch = isTouch;
  canvas.setPointerCapture(e.pointerId);

  if (isTouch) {
    touches.set(e.pointerId, { x: sx, y: sy });
    if (touches.size === 2) {
      // second finger: abandon whatever one finger was doing and pinch instead
      if (ui.drag) { if (ui.drag.moved) restore(ui.drag.before); ui.drag = null; }
      if (ui.draw?.kind === 'stair' || (ui.draw?.kind === 'rect' && ui.draw.downAt)) cancelDraw();
      ui.aim = null; ui.pan = null; ui.loupe = null;
      const [p, q] = [...touches.values()];
      pinch = { d: dist(p, q), mid: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 } };
      render();
      return;
    }
    if (touches.size > 2) return;
  }

  if (!isTouch && (e.button === 1 || e.button === 2 || (e.button === 0 && (ui.space || ui.tool === 'pan')))) {
    e.preventDefault();
    ui.pan = { sx, sy, cx: view.cx, cy: view.cy };
    updateCursor();
    return;
  }
  if (!isTouch && e.button !== 0) return;
  const raw = toWorld(sx, sy);
  ui.mouse = raw; ui.screen = { x: sx, y: sy };
  const tool = ui.tool;

  if (tool === 'pan') { ui.pan = { sx, sy, cx: view.cx, cy: view.cy }; return; }
  if (tool === 'bgmove') {
    const bg = doc.background;
    if (bg) ui.drag = { hit: { type: 'background' }, start: raw, sx, sy, moved: false, before: snapshot(), orig: { x: bg.x, y: bg.y } };
    return;
  }

  if (tool === 'select') {
    const hit = hitTest(sx, sy);
    hideLenInput();
    const sel = ui.selection;
    const alreadySelected = hit && sel && sel.type === hit.type && sel.id === hit.id;
    if (hit && (!isTouch || alreadySelected || hit.handle)) {
      ui.selection = { type: hit.type, id: hit.id };
      startDrag(hit, raw, sx, sy);
      if (isTouch) openSheet();
    } else if (isTouch) {
      // One finger moves the view. A tap (no movement) selects what's under it, or clears the selection.
      // Things only move once they're selected, so panning never drags a room by accident.
      ui.pan = { sx, sy, cx: view.cx, cy: view.cy, tap: hit || 'clear' };
      render();
      return;
    } else {
      ui.selection = null;
    }
    buildPanel();
    render();
    return;
  }

  if (isTouch && (AIM_TOOLS.includes(tool) || (tool === 'rect' && ui.draw) || (tool === 'tape' && ui.tape?.live))) {
    ui.aim = { sx, sy };
    hoverUpdate(sx, sy, raw);
    return;
  }

  if (tool === 'stair') {
    const s = snapPoint(raw, { noWall: true });
    ui.draw = { kind: 'stair', start: { x: s.x, y: s.y }, cursor: { x: s.x, y: s.y }, downAt: { sx, sy } };
    render();
    return;
  }
  if (tool === 'tape') {
    const s = snapPoint(raw, { items: true, from: ui.tape?.live ? ui.tape.a : null });
    const p = { x: s.x, y: s.y };
    if (!ui.tape || !ui.tape.live) ui.tape = { a: p, b: p, live: true, downAt: { sx, sy } };
    else { ui.tape.b = p; ui.tape.live = false; }
    render();
    return;
  }
  toolClick(raw, sx, sy);
});

function startDrag(hit, raw, sx, sy) {
  const drag = { hit, start: raw, sx, sy, moved: false, before: snapshot() };
  if (hit.type === 'vertex') drag.offset = sub(doc.vertices[hit.id], raw);
  else if (hit.type === 'wall') {
    const w = doc.walls[hit.id];
    drag.orig = { a: { ...doc.vertices[w.a] }, b: { ...doc.vertices[w.b] } };
  } else if (hit.type === 'room') {
    drag.orig = Object.fromEntries(doc.rooms[hit.id].verts.map(id => [id, { ...doc.vertices[id] }]));
  } else if (hit.type === 'opening') {
    const o = doc.openings[hit.id], g = M.openingGeom(doc, o);
    drag.grab = dot(sub(raw, g.A), g.d) - g.s;
    drag.orig = { ...o, s: g.s, width: g.width };
  } else if (hit.type === 'stair') {
    drag.orig = { ...doc.stairs[hit.id] };
  } else if (hit.type === 'furniture') {
    if (doc.furniture[hit.id].locked) return; // locked pieces can be selected but not moved
    drag.orig = { ...doc.furniture[hit.id] };
  }
  ui.drag = drag;
}

canvas.addEventListener('pointermove', e => {
  const sx = e.offsetX, sy = e.offsetY;
  ui.alt = e.altKey; ui.shift = e.shiftKey;
  const isTouch = e.pointerType === 'touch' || e.pointerType === 'pen';

  if (isTouch) {
    if (!touches.has(e.pointerId)) return;
    const prev = touches.get(e.pointerId);
    touches.set(e.pointerId, { x: sx, y: sy });
    if (touches.size >= 2) {
      if (!pinch) return;
      const [p, q] = [...touches.values()];
      const d = dist(p, q), mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      view.cx -= (mid.x - pinch.mid.x) / view.scale; view.cy -= (mid.y - pinch.mid.y) / view.scale;
      zoomAt(d / pinch.d, mid.x, mid.y);
      pinch = { d, mid };
      return;
    }
    void prev;
  }

  const raw = toWorld(sx, sy);
  ui.mouse = raw; ui.screen = { x: sx, y: sy };
  updateCoords(raw);

  if (ui.pan) {
    if (Math.hypot(sx - ui.pan.sx, sy - ui.pan.sy) > (ui.touch ? 10 : 4)) ui.pan.moved = true;
    if (!ui.pan.moved) return;
    view.cx = ui.pan.cx - (sx - ui.pan.sx) / view.scale;
    view.cy = ui.pan.cy - (sy - ui.pan.sy) / view.scale;
    persist(); render();
    return;
  }
  if (ui.drag) { dragMove(raw, sx, sy); updateLoupe(); return; }
  if (isTouch && !ui.aim && !ui.draw && !ui.tape?.live) return; // finger resting with nothing to do
  hoverUpdate(sx, sy, raw);
  updateLoupe();
});

/** On touch, show a magnifier above the finger while placing something precisely. */
function updateLoupe() {
  const precise = ui.aim || ui.draw?.downAt || (ui.tape?.live && ui.tape.downAt) ||
    (ui.drag && ui.drag.moved && (ui.drag.hit.type === 'vertex' || ui.drag.hit.handle));
  ui.loupe = ui.touch && precise && ui.screen ? { ...ui.screen } : null;
}

function hoverUpdate(sx, sy, raw) {
  const tool = ui.tool;
  ui.snap = null;
  if (tool === 'select') {
    const h = hitTest(sx, sy);
    if (JSON.stringify(h) !== JSON.stringify(ui.hover)) { ui.hover = h; render(); }
    updateCursor();
    return;
  }
  if (tool === 'calibrate') {
    if (ui.cal?.live) { ui.cal.b = angleLock() ? snapPoint(raw, { from: ui.cal.a }) : { ...raw }; }
    render();
    return;
  }
  if (tool === 'split') {
    const w = M.wallNear(doc, raw, Math.max(T(12) / view.scale, 1));
    if (w) {
      const A = doc.vertices[w.wall.a], B = doc.vertices[w.wall.b];
      const L = dist(A, B);
      let along = w.t * L;
      if (snapOn()) {
        const step = gridInfo().minor;
        along = Math.round(along / step) * step;
        if (Math.abs(along - L / 2) < T(8) / view.scale) along = L / 2;
      }
      const t = Math.min(0.98, Math.max(0.02, along / L));
      ui.splitAt = { wall: w.wall, t, point: { x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t } };
    } else ui.splitAt = null;
    render();
    return;
  }
  if (['door', 'window', 'opening'].includes(tool)) {
    ui.place = placementAt(raw, tool);
    render();
    return;
  }
  if (tool === 'stair') {
    ui.snap = snapPoint(raw, { noWall: true, from: ui.draw?.start });
    if (ui.draw) ui.draw.cursor = { x: ui.snap.x, y: ui.snap.y };
  } else if (tool === 'tape') {
    ui.snap = snapPoint(raw, { items: true, from: ui.tape?.live ? ui.tape.a : null });
    if (ui.tape?.live) ui.tape.b = { x: ui.snap.x, y: ui.snap.y };
  } else if (tool === 'rect') {
    ui.snap = snapPoint(raw, { extra: ui.draw ? [ui.draw.start] : [], preferFaces: insideMode() });
    if (ui.draw) ui.draw.cursor = { x: ui.snap.x, y: ui.snap.y };
  } else if (tool === 'poly') {
    const pts = ui.draw?.points || [];
    ui.snap = snapPoint(raw, { from: pts[pts.length - 1], extra: pts, preferFaces: insideMode() });
    if (ui.draw) ui.draw.cursor = { x: ui.snap.x, y: ui.snap.y };
  } else if (tool === 'wall') {
    ui.snap = snapPoint(raw, { from: ui.draw?.start, extra: ui.draw ? [ui.draw.start] : [] });
    if (ui.draw) ui.draw.cursor = { x: ui.snap.x, y: ui.snap.y };
  }
  positionLenInput();
  render();
}

function dragMove(raw, sx, sy) {
  const d = ui.drag;
  if (!d.moved && Math.hypot(sx - d.sx, sy - d.sy) < (ui.touch ? 10 : 3)) return;
  d.moved = true;
  const step = gridInfo().minor;
  const snapping = snapOn();
  const snapLen = v => (snapping ? Math.round(v / step) * step : v);
  const { hit } = d;

  if (hit.type === 'background') {
    const bg = doc.background;
    if (bg) { bg.x = d.orig.x + raw.x - d.start.x; bg.y = d.orig.y + raw.y - d.start.y; }
    render();
    return;
  }
  if (hit.type === 'vertex') {
    const s = snapPoint(add(raw, d.offset), { exclude: new Set([hit.id]) });
    ui.snap = s;
    Object.assign(doc.vertices[hit.id], { x: s.x, y: s.y });
  } else if (hit.type === 'wall') {
    const w = doc.walls[hit.id];
    const { a, b } = d.orig;
    let delta;
    if (angleLock()) {
      delta = sub(raw, d.start);
      delta = { x: snapLen(delta.x), y: snapLen(delta.y) };
    } else {
      const n = norm(perp(sub(b, a)));
      delta = mul(n, snapLen(dot(sub(raw, d.start), n)));
    }
    Object.assign(doc.vertices[w.a], add(a, delta));
    Object.assign(doc.vertices[w.b], add(b, delta));
    ui.snap = null;
  } else if (hit.type === 'room') {
    let delta = sub(raw, d.start);
    delta = { x: snapLen(delta.x), y: snapLen(delta.y) };
    for (const [id, o] of Object.entries(d.orig)) Object.assign(doc.vertices[id], add(o, delta));
  } else if (hit.type === 'opening') {
    const o = doc.openings[hit.id];
    if (hit.handle) {
      const g = M.openingGeom(doc, o);
      const fixed = hit.handle === 1 ? d.orig.s + d.orig.width / 2 : d.orig.s - d.orig.width / 2;
      let along = dot(sub(raw, g.A), g.d);
      along = snapping ? Math.round(along) : along;
      let width = Math.max(12, Math.abs(fixed - along));
      width = Math.min(width, g.L);
      o.width = width;
      o.offset = hit.handle === 1 ? fixed - width / 2 : fixed + width / 2;
    } else {
      const near = M.wallNear(doc, raw, Math.max(T(30) / view.scale, 12));
      if (near) {
        const w = near.wall;
        const L = M.wallLength(doc, w);
        const along = near.t * L - (w.id === d.orig.wall ? d.grab : 0);
        if (w.id !== o.wall) o.swingSide = roomSideOfWall(w) || 1;
        o.wall = w.id;
        o.offset = Math.max(o.width / 2, Math.min(L - o.width / 2, snapLen(along)));
      }
    }
  } else if (hit.type === 'stair') {
    const st = doc.stairs[hit.id];
    if (hit.handle === 'rotate') {
      let a = Math.atan2(raw.y - st.y, raw.x - st.x);
      if (snapping) a = Math.round(a / rad(15)) * rad(15);
      st.angle = a;
    } else {
      const delta = sub(raw, d.start);
      st.x = d.orig.x + snapLen(delta.x);
      st.y = d.orig.y + snapLen(delta.y);
    }
  } else if (hit.type === 'furniture') {
    const f = doc.furniture[hit.id];
    if (hit.handle === 'rotate') {
      // the handle sits behind the piece; point the back of the piece towards the pointer
      let a = Math.atan2(raw.x - f.x, -(raw.y - f.y));
      if (snapping) a = Math.round(a / rad(15)) * rad(15);
      f.angle = a;
    } else {
      const delta = sub(raw, d.start);
      const p = snapFurniture(f, { x: d.orig.x + delta.x, y: d.orig.y + delta.y });
      f.x = p.x; f.y = p.y;
    }
  }
  render();
}

/**
 * Where a piece of furniture should land: flush against a nearby wall face when it's lined up with one
 * (up to two walls, for corners), otherwise on the grid.
 */
function snapFurniture(f, c) {
  if (!snapOn()) return c;
  const tol = T(12) / view.scale;
  const u = { x: Math.cos(f.angle), y: Math.sin(f.angle) }, v = { x: -u.y, y: u.x };
  const { faces } = wallGeometry();
  const segs = [];
  for (const fc of Object.values(faces)) segs.push(fc.plus, fc.minus);
  let p = { ...c };
  const used = [];
  for (let pass = 0; pass < 2; pass++) {
    let best = null, bg = tol;
    for (const [a, b] of segs) {
      const L = dist(a, b);
      if (L < 1) continue;
      const dir = norm(sub(b, a)), n = perp(dir);
      const al = Math.abs(dot(u, dir));
      if (!(al > 0.996 || al < 0.087)) continue;               // only when squared up with the wall
      if (used.some(m => Math.abs(dot(m, n)) > 0.5)) continue;   // second pass: a different direction
      const e = Math.abs(dot(u, n)) * f.w / 2 + Math.abs(dot(v, n)) * f.d / 2;
      const along = Math.abs(dot(u, dir)) * f.w / 2 + Math.abs(dot(v, dir)) * f.d / 2;
      const t = dot(sub(p, a), dir);
      if (t < -along || t > L + along) continue;
      const sdist = dot(sub(p, a), n);
      const gap = Math.abs(sdist) - e;
      if (Math.abs(gap) < bg) { bg = Math.abs(gap); best = { n, shift: mul(n, -Math.sign(sdist || 1) * gap) }; }
    }
    if (!best) break;
    p = add(p, best.shift);
    used.push(best.n);
  }
  if (!used.length) {
    const step = gridInfo().minor;
    p = { x: Math.round(p.x / step) * step, y: Math.round(p.y / step) * step };
  }
  return p;
}

function endPointer(e) {
  const isTouch = e.pointerType === 'touch' || e.pointerType === 'pen';
  if (isTouch) {
    const had = touches.has(e.pointerId);
    touches.delete(e.pointerId);
    if (pinch) { if (touches.size < 2) pinch = null; return; } // finishing a pinch never edits
    if (!had || touches.size > 0) return;
  }
  ui.loupe = null;
  const sx = e.offsetX, sy = e.offsetY;

  if (ui.pan) {
    const tap = ui.pan.tap;
    if (tap && !ui.pan.moved) {
      if (tap === 'clear') { ui.selection = null; closeSheet(); }
      else { ui.selection = { type: tap.type, id: tap.id }; openSheet(); }
      buildPanel(); render();
    }
    ui.pan = null; updateCursor(); return;
  }

  if (ui.aim) {
    ui.aim = null;
    if (e.type === 'pointercancel') { render(); return; }
    toolClick(toWorld(sx, sy), sx, sy);
    if (isTouch) { ui.place = null; ui.splitAt = null; ui.snap = null; }
    render();
    return;
  }

  if (ui.drag) {
    const d = ui.drag;
    ui.drag = null;
    if (d.moved && d.hit.type === 'vertex' && ui.snap) {
      const s = ui.snap;
      if (s.type === 'vertex' && s.id && doc.vertices[s.id]) {
        M.mergeVertex(doc, d.hit.id, s.id);
        ui.selection = { type: 'vertex', id: s.id };
      } else if (s.type === 'wall' && doc.walls[s.wallId]) {
        const nv = M.splitWall(doc, s.wallId, s.t);
        M.mergeVertex(doc, d.hit.id, nv);
        ui.selection = { type: 'vertex', id: nv };
      }
    }
    ui.snap = null;
    commit(d.before);
    return;
  }

  const moved = downAt => Math.hypot(sx - downAt.sx, sy - downAt.sy);

  if (ui.draw && ui.draw.kind === 'stair') {
    const d = ui.draw;
    const before = snapshot();
    const props = moved(d.downAt) > T(8) && dist(d.start, d.cursor) >= 24
      ? stairFromDrag(d.start, d.cursor)
      : { x: d.start.x, y: d.start.y };
    const sid = M.addStair(doc, props);
    cancelDraw();
    ui.selection = { type: 'stair', id: sid };
    commit(before);
    setTool('select');
    openSheet(); buildPanel();
    return;
  }

  if (ui.tape?.live && ui.tape.downAt) {
    if (moved(ui.tape.downAt) > T(6)) ui.tape.live = false;
    ui.tape.downAt = null;
    render();
  }

  // rectangle: drag-release finishes; a click/tap starts click-click mode
  if (ui.draw && ui.draw.kind === 'rect' && ui.draw.downAt) {
    const m = moved(ui.draw.downAt);
    ui.draw.downAt = null;
    if (m > T(6)) finishRect(ui.draw.start, ui.draw.cursor);
    else { render(); updateDrawBar(); }
  }
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

canvas.addEventListener('pointerleave', e => {
  if (e.pointerType !== 'mouse') return;
  if (ui.hover) { ui.hover = null; render(); }
  if (ui.splitAt || ui.place) { ui.splitAt = null; ui.place = null; render(); }
});

canvas.addEventListener('wheel', e => {
  e.preventDefault();
  if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomAt(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), e.offsetX, e.offsetY);
  } else {
    view.cx += e.deltaX / view.scale;
    persist(); render();
  }
}, { passive: false });

// ---------------------------------------------------------------- typed lengths while drawing
const lenInput = document.getElementById('lenInput');

function drawingAcceptsLength() {
  const d = ui.draw;
  if (ui.tool === 'calibrate' && ui.cal && !ui.cal.live) return true;
  return d && ((d.kind === 'poly' && d.points.length) || (d.kind === 'wall' && d.start) || (d.kind === 'rect' && d.start));
}
function showLenInput(initial, kind = ui.draw?.kind) {
  lenInput.hidden = false;
  lenInput.value = initial;
  lenInput.placeholder = kind === 'calibrate' ? (prefs.units === 'metric' ? 'Real distance, e.g. 3.6 m' : 'Real distance, e.g. 12\' 6"') : kind === 'rect' ? (prefs.units === 'metric' ? '4 x 3.5' : "12' x 10'") : (prefs.units === 'metric' ? '3.5  or  3.5@45' : "10' 6\"  or  10'@45");
  lenInput.classList.remove('bad');
  positionLenInput();
  lenInput.focus();
  lenInput.setSelectionRange(initial.length, initial.length);
}
function hideLenInput() { lenInput.hidden = true; if (document.activeElement === lenInput) canvas.focus(); }
function positionLenInput() {
  if (lenInput.hidden || !ui.screen) return;
  lenInput.style.left = Math.min(W - 160, ui.screen.x + 16) + 'px';
  lenInput.style.top = Math.min(H - 40, ui.screen.y + 16) + 'px';
}
function badInput(el) { el.classList.remove('bad'); void el.offsetWidth; el.classList.add('bad'); }

lenInput.addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key === 'Escape') { hideLenInput(); return; }
  if (e.key !== 'Enter') return;
  e.preventDefault();
  if (ui.tool === 'calibrate' && ui.cal && !ui.cal.live) {
    const v = parseLen(lenInput.value, prefs.units);
    if (!v || v <= 0) { badInput(lenInput); return; }
    hideLenInput();
    applyCalibration(v);
    return;
  }
  const d = ui.draw;
  if (!d) { hideLenInput(); return; }
  const text = lenInput.value.trim();

  if (d.kind === 'rect') {
    const parts = text.split(/\s*(?:x|×|\*|,|by)\s*/i).filter(Boolean);
    const wv = parseLen(parts[0], prefs.units);
    const hv = parts[1] != null ? parseLen(parts[1], prefs.units) : wv;
    if (!wv || !hv || wv <= 0 || hv <= 0) { badInput(lenInput); return; }
    const cur = d.cursor || d.start;
    const sxn = cur.x >= d.start.x ? 1 : -1, syn = cur.y >= d.start.y ? 1 : -1;
    hideLenInput();
    finishRect(d.start, { x: d.start.x + sxn * wv, y: d.start.y + syn * hv });
    return;
  }

  const [lenPart, angPart] = text.split(/\s*[@<]\s*/);
  const len = parseLen(lenPart, prefs.units);
  if (!len || len <= 0) { badInput(lenInput); return; }
  const last = d.kind === 'poly' ? d.points[d.points.length - 1] : d.start;
  let dir;
  if (angPart != null && angPart !== '') {
    const a = parseFloat(angPart);
    if (isNaN(a)) { badInput(lenInput); return; }
    dir = { x: Math.cos(rad(a)), y: -Math.sin(rad(a)) };
  } else {
    const cur = d.cursor || last;
    dir = dist(cur, last) > 1e-6 ? norm(sub(cur, last)) : { x: 1, y: 0 };
  }
  const p = add(last, mul(dir, len));
  hideLenInput();
  if (d.kind === 'poly') {
    if (d.points.length >= 3 && dist(p, d.points[0]) < 1) { finishPoly(d.points); return; }
    d.points.push(p);
    d.cursor = add(p, mul(dir, 0.001));
    render();
  } else addWallSegment(p);
});

// ---------------------------------------------------------------- keyboard
const isTyping = e => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
const TOOL_KEYS = { v: 'select', h: 'pan', r: 'rect', p: 'poly', w: 'wall', s: 'split', d: 'door', n: 'window', o: 'opening', t: 'stair', m: 'tape' };

window.addEventListener('keydown', e => {
  if (e.key === 'Alt') { e.preventDefault(); ui.alt = true; refreshSnapPreview(); updateChrome(); }
  if (e.key === 'Shift') { ui.shift = true; refreshSnapPreview(); }
  if (isTyping(e)) return;
  if (mode3d) {
    if (e.key === 'Escape') { if (view3d.mode === 'walk') set3DMode('orbit'); else close3D(); }
    return; // the 3D view handles its own keys
  }
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();

  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); redo(); return; }
  if (mod && k === 'd') { e.preventDefault(); duplicateSelection(); return; }
  if (mod) return;

  if (e.key === ' ') { e.preventDefault(); if (!ui.space) { ui.space = true; updateCursor(); } return; }

  if (drawingAcceptsLength() && /^[0-9.]$/.test(e.key)) { e.preventDefault(); showLenInput(e.key); return; }

  if (e.key === 'Escape' && libraryOpen()) { closeLibrary(); return; }
  if (k === 'l') { libraryOpen() ? closeLibrary() : openLibrary(); return; }
  const selItem = ui.selection?.type === 'furniture' ? doc.furniture[ui.selection.id] : ui.selection?.type === 'stair' ? doc.stairs[ui.selection.id] : null;
  if (selItem && (e.key === '[' || e.key === ']')) {
    edit(() => (selItem.angle = rad(Math.round((deg(selItem.angle) + (e.key === ']' ? 15 : -15)) / 15) * 15)));
    return;
  }
  if (selItem && !selItem.locked && e.key.startsWith('Arrow')) {
    e.preventDefault();
    const stepIn = e.shiftKey ? 12 : 1;
    const dx = e.key === 'ArrowLeft' ? -stepIn : e.key === 'ArrowRight' ? stepIn : 0;
    const dy = e.key === 'ArrowUp' ? -stepIn : e.key === 'ArrowDown' ? stepIn : 0;
    edit(() => { selItem.x += dx; selItem.y += dy; });
    return;
  }
  if (e.key === 'Escape') {
    if (ui.draw) cancelDraw();
    else if (ui.tape) ui.tape = null;
    else if (ui.tool !== 'select' && ui.tool !== 'pan') setTool('select');
    else { ui.selection = null; buildPanel(); }
    render(); return;
  }
  if (e.key === 'Enter') {
    if (ui.draw?.kind === 'poly' && ui.draw.points.length >= 3) finishPoly(ui.draw.points);
    else if (ui.draw?.kind === 'wall') { cancelDraw(); render(); }
    return;
  }
  if (e.key === 'Backspace' && ui.draw?.kind === 'poly') {
    e.preventDefault();
    ui.draw.points.pop();
    if (!ui.draw.points.length) cancelDraw();
    render(); return;
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && ui.selection) { e.preventDefault(); deleteSelection(); return; }
  if (TOOL_KEYS[k]) { setTool(TOOL_KEYS[k]); return; }
  if (k === 'f') { fitView(); return; }
  if (e.key === '+' || e.key === '=') { zoomAt(1.25, W / 2, H / 2); return; }
  if (e.key === '-' || e.key === '_') { zoomAt(0.8, W / 2, H / 2); return; }
});
window.addEventListener('keyup', e => {
  if (e.key === 'Alt') { ui.alt = false; refreshSnapPreview(); updateChrome(); }
  if (e.key === 'Shift') { ui.shift = false; refreshSnapPreview(); }
  if (e.key === ' ') { ui.space = false; updateCursor(); }
});
window.addEventListener('blur', () => { ui.alt = ui.shift = ui.space = false; updateChrome(); });

function refreshSnapPreview() {
  if (!ui.mouse || !ui.screen || ui.pan) return;
  if (ui.drag) dragMove(ui.mouse, ui.screen.x, ui.screen.y);
  else hoverUpdate(ui.screen.x, ui.screen.y, ui.mouse);
}

function deleteSelection() {
  const s = ui.selection;
  if (!s) return;
  const before = snapshot();
  if (s.type === 'wall') M.deleteWall(doc, s.id);
  else if (s.type === 'vertex') M.deleteVertex(doc, s.id);
  else if (s.type === 'room') M.deleteRoom(doc, s.id);
  else if (s.type === 'opening') delete doc.openings[s.id];
  else if (s.type === 'stair') delete doc.stairs[s.id];
  else if (s.type === 'furniture') delete doc.furniture[s.id];
  ui.selection = null;
  commit(before);
}

// ---------------------------------------------------------------- chrome (top & status bars)
/**
 * Run fn on a tap or click. On touch screens it fires when the finger lifts (unless it moved, e.g. scrolling
 * the tool strip), so a press is never lost if the browser skips the click event.
 */
function onTap(el, fn) {
  let down = null, handledAt = 0;
  el.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse') down = { x: e.clientX, y: e.clientY, id: e.pointerId }; });
  el.addEventListener('pointerup', e => {
    if (!down || e.pointerId !== down.id) return;
    if (el.disabled) { down = null; return; }
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved < 10) { handledAt = Date.now(); fn(e); }
  });
  el.addEventListener('pointercancel', () => (down = null));
  el.addEventListener('click', e => { if (el.disabled || Date.now() - handledAt < 800) return; fn(e); });
}

const undoBtn = document.getElementById('undoBtn'), redoBtn = document.getElementById('redoBtn');
onTap(undoBtn, undo); onTap(redoBtn, redo);
onTap(document.getElementById('zoomIn'), () => zoomAt(1.25, W / 2, H / 2));
onTap(document.getElementById('zoomOut'), () => zoomAt(0.8, W / 2, H / 2));
onTap(document.getElementById('zoomLabel'), fitView);
document.querySelectorAll('.tool[data-tool]').forEach(b => onTap(b, () => setTool(b.dataset.tool)));
document.querySelectorAll('[data-units]').forEach(b => onTap(b, () => {
  prefs.units = b.dataset.units; savePrefs();
  updateChrome(); buildPanel(); render();
}));

function updateChrome() {
  undoBtn.disabled = !undoStack.length;
  redoBtn.disabled = !redoStack.length;
  document.getElementById('zoomLabel').textContent = Math.round(view.scale / 2 * 100) + '%';
  document.querySelectorAll('[data-units]').forEach(b => b.classList.toggle('on', b.dataset.units === prefs.units));
  if (!flashTimer) document.getElementById('hint').textContent = HINTS[ui.tool];
  const snapEl = document.getElementById('snapState');
  snapEl.innerHTML = !prefs.snap ? 'Snapping <b>off</b>' : ui.alt ? 'Snapping <b>paused</b> (Alt)' : 'Snapping <b>on</b> · hold <kbd>Alt</kbd> to turn off';
  const total = Q.totalArea(doc);
  const tot = document.getElementById('totals');
  tot.hidden = !Object.keys(doc.rooms).length;
  const issues = clearanceIssues().size;
  tot.hidden = !Object.keys(doc.rooms).length && !issues;
  tot.hidden = false;
  tot.innerHTML = `<span>${esc(doc.name)} <b>${formatArea(total, prefs.units)}</b></span><span>Whole house <b>${formatArea(houseArea(), prefs.units)}</b></span>` +
    (issues ? `<span class="warn">⚠ ${issues} piece${issues === 1 ? '' : 's'} in the way</span>` : '');
}
let flashTimer = null;
function flash(msg, ok = false) {
  if (phoneLayout.matches) showTip(msg, !ok);
  const el = document.getElementById('hint');
  el.textContent = msg; el.classList.toggle('flash', !ok);
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flashTimer = null; el.classList.remove('flash'); updateChrome(); }, 3500);
}
function updateCoords(p) {
  const f = v => formatLen(v, prefs.units);
  document.getElementById('coords').textContent = `x ${f(p.x)}   y ${f(p.y)}`;
}

// ---------------------------------------------------------------- properties panel
const panel = document.getElementById('panel');
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const L = v => formatLen(v, prefs.units);
const LI = v => formatLenInput(v, prefs.units);

/** Bind a length input: on Enter/blur, parse and call apply(inches). */
function bindLen(el, apply, { min = 0.01 } = {}) {
  if (!el) return;
  const go = () => {
    const v = parseLen(el.value, prefs.units);
    if (v == null || v < min) { badInput(el); return; }
    el.classList.remove('bad');
    apply(v);
  };
  el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); el.blur(); } if (e.key === 'Escape') buildPanel(); });
  el.addEventListener('change', go);
}
function bindNum(el, apply) {
  if (!el) return;
  const go = () => {
    const v = parseFloat(el.value);
    if (isNaN(v)) { badInput(el); return; }
    apply(v);
  };
  el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); el.blur(); } if (e.key === 'Escape') buildPanel(); });
  el.addEventListener('change', go);
}
const edit = fn => { const b = snapshot(); fn(); commit(b); };

function visualAngle(a, b) { return (deg(Math.atan2(-(b.y - a.y), b.x - a.x)) + 360) % 360; }

/** Set a wall's center-line length, keeping one end (or the middle) fixed. */
function setWallLength(w, newLen, anchor, fromVid) {
  let A = doc.vertices[w.a], B = doc.vertices[w.b];
  if (fromVid && fromVid === w.b) [A, B] = [B, A];
  const dir = norm(sub(B, A));
  if (anchor === 'end') Object.assign(A, sub(B, mul(dir, newLen)));
  else if (anchor === 'center') {
    const m = mul(add(A, B), 0.5);
    Object.assign(A, sub(m, mul(dir, newLen / 2)));
    Object.assign(B, add(m, mul(dir, newLen / 2)));
  } else Object.assign(B, add(A, mul(dir, newLen)));
}

/** Set the inside length of a room's edge i. Corners move, so repeat until the inside face is right. */
function setInsideLength(room, i, target, anchor = 'start') {
  const w = M.findWall(doc, room.verts[i], room.verts[(i + 1) % room.verts.length]);
  if (!w) return;
  for (let k = 0; k < 8; k++) {
    const cur = Q.insideEdgeLength(doc, room, i);
    const diff = target - cur;
    if (Math.abs(diff) < 0.005) break;
    setWallLength(w, M.wallLength(doc, w) + diff, anchor, room.verts[i]);
  }
}

/** Edge index of a wall within a room's loop. */
function edgeIndex(room, w) {
  const n = room.verts.length;
  for (let i = 0; i < n; i++) {
    const p = room.verts[i], q = room.verts[(i + 1) % n];
    if ((p === w.a && q === w.b) || (p === w.b && q === w.a)) return i;
  }
  return -1;
}

let lengthAnchor = 'start';

function buildPanel() {
  if (mode3d) { panel3D(); return; }
  const s = ui.selection;
  const item = s && collection(s.type)?.[s.id];
  if (!item) panelPlan();
  else ({ wall: panelWall, vertex: panelVertex, room: panelRoom, opening: panelOpening, stair: panelStair, furniture: panelFurniture })[s.type](item);
  panel.insertAdjacentHTML('afterbegin', '<button class="sheet-grab" id="sheetGrab" aria-label="Shrink or expand"></button><button class="sheet-close" id="sheetClose" aria-label="Close">×</button>');
  onTap(panel.querySelector('#sheetGrab'), () => panel.classList.toggle('mini'));
  onTap(panel.querySelector('#sheetClose'), () => { ui.selection = null; closeSheet(); buildPanel(); render(); });
}

// On phones the properties panel is a sheet that slides up from the bottom.
function openSheet() {
  if (!phoneLayout.matches) return;
  panel.classList.add('open');
  panel.classList.remove('mini');
  requestAnimationFrame(() => requestAnimationFrame(keepSelectionVisible));
}
function closeSheet() { panel.classList.remove('open', 'mini'); }

/** Slide the plan so the selected item isn't hidden under the sheet. */
function keepSelectionVisible() {
  const s = ui.selection;
  if (!s || !panel.classList.contains('open')) return;
  let pts = [];
  if (s.type === 'vertex' && doc.vertices[s.id]) pts = [doc.vertices[s.id]];
  else if (s.type === 'wall' && doc.walls[s.id]) pts = [doc.vertices[doc.walls[s.id].a], doc.vertices[doc.walls[s.id].b]];
  else if (s.type === 'room' && doc.rooms[s.id]) pts = M.roomPoints(doc, doc.rooms[s.id]);
  else if (s.type === 'opening' && doc.openings[s.id]) { const g = M.openingGeom(doc, doc.openings[s.id]); if (g) pts = [g.p1, g.p2]; }
  else if (s.type === 'stair' && doc.stairs[s.id]) pts = M.stairGeom(doc.stairs[s.id]).corners;
  else if (s.type === 'furniture' && doc.furniture[s.id]) pts = M.furnGeom(doc.furniture[s.id]).corners;
  if (!pts.length) return;
  const sheetTop = (panel.classList.contains('mini') ? panel.offsetTop + panel.offsetHeight - 64 : panel.offsetTop) - canvas.getBoundingClientRect().top; // layout position, ignores the slide-in animation
  const visibleBottom = Math.max(80, sheetTop - 16);
  const ys = pts.map(p => toScreen(p).y);
  const lo = Math.min(...ys), hi = Math.max(...ys);
  let shift = 0;
  if (hi - lo > visibleBottom - 70) shift = lo - 70;           // tall item: show its top part
  else if (hi > visibleBottom) shift = hi - visibleBottom;     // push it up above the sheet
  else if (lo < 60) shift = lo - 60;
  if (!shift) return;
  const from = view.cy, to = view.cy + shift / view.scale, t0 = performance.now();
  const step = now => {
    const k = Math.min(1, (now - t0) / 220);
    view.cy = from + (to - from) * (1 - Math.pow(1 - k, 3));
    render();
    if (k < 1) requestAnimationFrame(step); else persist();
  };
  requestAnimationFrame(step);
}
onTap(document.getElementById('planBtn'), () => {
  if (panel.classList.contains('open') && !ui.selection) { closeSheet(); return; }
  ui.selection = null; buildPanel(); openSheet(); render();
});

// ---------------------------------------------------------------- touch drawing bar & tips
const drawBar = document.getElementById('drawBar');
let drawBarKey = '';
function updateDrawBar() {
  const t = ui.tool, d = ui.draw;
  const show = (phoneLayout.matches || ui.touch) && !['select', 'pan'].includes(t);
  const key = [show, t, !!d, d?.points?.length, d?.start && 1, prefs.snap, ui.angleLock, !!ui.tape].join('|');
  if (key === drawBarKey) return;
  drawBarKey = key;
  drawBar.hidden = !show;
  if (!show) return;
  const btn = (act, label, o = {}) => `<button data-act="${act}" class="${o.on ? 'on' : ''} ${o.primary ? 'primary' : ''}" ${o.disabled ? 'disabled' : ''}>${label}</button>`;
  let h = '';
  if (t === 'rect') h += btn('type', 'Size…', { disabled: !d });
  if (t === 'poly' || t === 'wall') h += btn('type', 'Length…', { disabled: !d });
  if (t === 'poly') h += btn('back', 'Back', { disabled: !d });
  if (t === 'tape' && ui.tape) h += btn('clear', 'Clear');
  if (['poly', 'rect', 'wall', 'stair', 'tape'].includes(t)) h += btn('angle', '15°', { on: ui.angleLock });
  h += btn('snap', 'Snap', { on: prefs.snap });
  if (d) h += btn('cancel', '✕');
  h += btn('exit', t === 'poly' && d ? 'Finish' : 'Done', { primary: true, disabled: t === 'poly' && d && d.points.length < 3 });
  drawBar.innerHTML = h;
}
onTap(drawBar, e => {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  const d = ui.draw;
  switch (b.dataset.act) {
    case 'type': if (d) showLenInput(''); else if (ui.cal && !ui.cal.live) showLenInput('', 'calibrate'); break;
    case 'back': if (d?.kind === 'poly') { d.points.pop(); if (!d.points.length) cancelDraw(); } break;
    case 'clear': ui.tape = null; break;
    case 'angle': ui.angleLock = !ui.angleLock; break;
    case 'snap': prefs.snap = !prefs.snap; savePrefs(); updateChrome(); break;
    case 'cancel': cancelDraw(); break;
    case 'exit':
      if (d?.kind === 'poly' && d.points.length >= 3) { finishPoly(d.points); break; }
      cancelDraw(); setTool('select'); break;
  }
  render();
});

let tipTimer = null;
function showTip(msg, warn = false) {
  const el = document.getElementById('tip');
  el.textContent = msg;
  el.classList.toggle('warn', warn);
  el.classList.add('show');
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => el.classList.remove('show'), warn ? 3500 : 4000);
}

const toggle = (id, label, on) => `<label class="toggle">${label} <input id="${id}" type="checkbox" ${on ? 'checked' : ''}></label>`;

function panelPlan() {
  const rooms = Object.values(doc.rooms).length, walls = Object.values(doc.walls).length;
  const total = Q.totalArea(doc);
  const fi = floorIndex(), nf = project.floors.length;
  panel.innerHTML = `
    <h2>${esc(doc.name)}</h2>
    <p class="sub">${rooms} room${rooms === 1 ? '' : 's'} · ${walls} wall${walls === 1 ? '' : 's'}. Select something to edit it.</p>
    <div class="field"><label>This floor</label><span class="readout">${formatArea(total, prefs.units)}</span></div>
    <div class="field"><label>Whole house</label><span class="readout">${formatArea(houseArea(), prefs.units)}</span></div>
    <p class="note">Floor area is measured inside the walls.</p>
    <div class="btn-row phone-only-flex"><button class="btn" id="pFit">Fit plan to screen</button></div>
    <h3>Floor</h3>
    <div class="field"><label for="flName">Name</label><input id="flName" type="text" value="${esc(doc.name)}"></div>
    <div class="field"><label for="flCeil">Ceiling height</label><input id="flCeil" type="text" value="${esc(LI(doc.ceiling))}"></div>
    <div class="btn-row">
      <button class="btn" id="flDown" ${fi === 0 ? 'disabled' : ''} title="Move this floor lower in the list">Move down</button>
      <button class="btn" id="flUp" ${fi === nf - 1 ? 'disabled' : ''} title="Move this floor higher in the list">Move up</button>
      <button class="btn danger" id="flDel" ${nf < 2 ? 'disabled' : ''}>Delete floor</button>
    </div>
    ${fi > 0 ? toggle('pBelow', `Show ${esc(project.floors[fi - 1].name)} faintly underneath`, prefs.showBelow) : ''}
    ${panelBackground()}
    <h3>Show on plan</h3>
    ${toggle('pIn', 'Inside wall lengths', prefs.showInside)}
    ${toggle('pOut', 'Outside wall lengths', prefs.showOutside)}
    ${toggle('pDims', 'Room dimensions', prefs.showDims)}
    ${toggle('pArea', 'Room areas', prefs.showAreas)}
    <h3>Drawing</h3>
    <div class="field"><label for="pDrawBy">Rooms trace</label>
      <select id="pDrawBy">
        <option value="inside">Inside of walls</option>
        <option value="center">Center of walls</option>
      </select></div>
    <p class="note">“Inside of walls” means the corners you click, and the sizes you type, are the room's inside measurements. Walls are built outward.</p>
    <div class="field"><label for="pWall">Room walls</label><input id="pWall" type="text" value="${esc(LI(doc.settings.wallThickness))}"></div>
    <div class="field"><label for="pPart">Standalone</label><input id="pPart" type="text" value="${esc(LI(doc.settings.partitionThickness))}"></div>
    ${toggle('pSnap', 'Snap to grid &amp; walls', prefs.snap)}
    <h3 class="keys-h">Shortcuts</h3>
    <ul class="keys">
      <li>Select / Pan <span><kbd>V</kbd> <kbd>H</kbd></span></li>
      <li>Room / Shape / Wall <span><kbd>R</kbd> <kbd>P</kbd> <kbd>W</kbd></span></li>
      <li>Split wall <kbd>S</kbd></li>
      <li>Door / Window / Opening <span><kbd>D</kbd> <kbd>N</kbd> <kbd>O</kbd></span></li>
      <li>Stairs / Tape measure <span><kbd>T</kbd> <kbd>M</kbd></span></li>
      <li>Furniture library <kbd>L</kbd></li>
      <li>Turn selected 15° <span><kbd>[</kbd> <kbd>]</kbd></span></li>
      <li>Nudge selected <span><kbd>←↑→↓</kbd></span></li>
      <li>Duplicate <kbd>Ctrl D</kbd></li>
      <li>Turn off snapping (hold) <kbd>Alt</kbd></li>
      <li>Lock to 15° angles (hold) <kbd>Shift</kbd></li>
      <li>Pan (hold + drag) <kbd>Space</kbd></li>
      <li>Undo / Redo <span><kbd>Ctrl Z</kbd> <kbd>Ctrl ⇧ Z</kbd></span></li>
      <li>Delete selected <kbd>Del</kbd></li>
      <li>Fit plan to screen <kbd>F</kbd></li>
    </ul>
    <p class="note keys-h">While drawing, just start typing a length (like <b>12'6"</b> or <b>3.8m</b>) and press Enter.</p>`;
  const pref = (id, key) => { const el = panel.querySelector('#' + id); if (el) el.onchange = e => { prefs[key] = e.target.checked; savePrefs(); updateChrome(); render(); }; };
  pref('pBelow', 'showBelow');
  onTap(panel.querySelector('#pFit'), () => { fitView(); closeSheet(); });
  const flName = panel.querySelector('#flName');
  const applyFl = () => { const v = flName.value.trim(); if (v && v !== doc.name) { edit(() => (doc.name = v)); renderFloorTabs(); } };
  flName.addEventListener('keydown', e => { if (e.key === 'Enter') { applyFl(); flName.blur(); } });
  flName.addEventListener('change', applyFl);
  bindLen(panel.querySelector('#flCeil'), v => edit(() => (doc.ceiling = v)));
  onTap(panel.querySelector('#flDown'), () => moveFloor(-1));
  onTap(panel.querySelector('#flUp'), () => moveFloor(1));
  onTap(panel.querySelector('#flDel'), deleteFloor);
  bindBackgroundPanel();
  pref('pIn', 'showInside'); pref('pOut', 'showOutside'); pref('pDims', 'showDims'); pref('pArea', 'showAreas'); pref('pSnap', 'snap');
  const drawBy = panel.querySelector('#pDrawBy');
  drawBy.value = doc.settings.drawBy;
  drawBy.onchange = () => edit(() => (doc.settings.drawBy = drawBy.value));
  bindLen(panel.querySelector('#pWall'), v => edit(() => (doc.settings.wallThickness = v)));
  bindLen(panel.querySelector('#pPart'), v => edit(() => (doc.settings.partitionThickness = v)));
}

function anchorSelect() {
  return `<div class="field"><label for="wAnchor">Keep fixed</label>
      <select id="wAnchor"><option value="start">Start corner</option><option value="end">End corner</option><option value="center">Middle</option></select></div>`;
}
function bindAnchor() {
  const sel = panel.querySelector('#wAnchor');
  sel.value = lengthAnchor;
  sel.onchange = () => (lengthAnchor = sel.value);
}

function panelWall(w) {
  const A = doc.vertices[w.a], B = doc.vertices[w.b];
  const rooms = M.roomsUsingWall(doc, w.id);
  const G = wallGeometry();
  const inside = rooms.map(r => ({ r, i: edgeIndex(r, w) })).filter(x => x.i >= 0).map(x => ({ ...x, len: Q.insideEdgeLength(doc, x.r, x.i) }));
  let outside = null;
  if (rooms.length === 1) {
    const side = roomSideOfWall(w);
    const f = side > 0 ? G.faces[w.id].minus : G.faces[w.id].plus;
    outside = dist(f[0], f[1]);
  }
  const first = inside[0];
  panel.innerHTML = `
    <h2>${rooms.length ? 'Wall' : 'Standalone wall'}</h2>
    <p class="sub">${rooms.length ? 'Part of ' + rooms.map(r => esc(r.name)).join(' and ') : 'Not part of a room (half wall, partition…)'}</p>
    <div class="field"><label for="wLen">${first ? 'Inside length' : 'Length'}</label><input id="wLen" type="text" value="${esc(LI(first ? first.len : dist(A, B)))}"></div>
    ${anchorSelect()}
    ${inside.slice(1).map(x => `<div class="field"><label>Inside, ${esc(x.r.name)}</label><span class="readout">${L(x.len)}</span></div>`).join('')}
    ${first && inside.length === 1 ? '' : ''}
    ${outside != null ? `<div class="field"><label>Outside</label><span class="readout">${L(outside)}</span></div>` : ''}
    <div class="field"><label>Center line</label><span class="readout">${L(dist(A, B))}</span></div>
    <div class="field"><label for="wAng">Angle</label><input id="wAng" type="text" value="${Math.round(visualAngle(A, B) * 100) / 100}°"></div>
    <div class="field"><label for="wThick">Thickness</label><input id="wThick" type="text" value="${esc(LI(w.thickness))}"></div>
    ${first ? `<p class="note">Inside length is measured along the face inside ${esc(first.r.name)}, the way you'd measure with a tape.</p>` : ''}
    <div class="btn-row">
      <button class="btn" id="wDoor">Add door</button>
      <button class="btn" id="wWin">Add window</button>
      <button class="btn" id="wSplit">Split in half</button>
      <button class="btn danger" id="wDel">Delete</button>
    </div>`;
  bindAnchor();
  bindLen(panel.querySelector('#wLen'), v => edit(() => {
    if (first) {
      const anchor = lengthAnchor;
      // anchor names refer to the wall's own start/end; translate to the room's direction
      const fromVid = first.r.verts[first.i];
      const roomAnchor = anchor === 'center' ? 'center' : (fromVid === w.a) === (anchor === 'start') ? 'start' : 'end';
      setInsideLength(first.r, first.i, v, roomAnchor);
    } else setWallLength(w, v, lengthAnchor);
  }));
  const ang = panel.querySelector('#wAng');
  bindNum(ang, a => edit(() => {
    const len = dist(A, B);
    const dir = { x: Math.cos(rad(a)), y: -Math.sin(rad(a)) };
    if (lengthAnchor === 'end') Object.assign(A, sub(B, mul(dir, len)));
    else if (lengthAnchor === 'center') { const m = mul(add(A, B), 0.5); Object.assign(A, sub(m, mul(dir, len / 2))); Object.assign(B, add(m, mul(dir, len / 2))); }
    else Object.assign(B, add(A, mul(dir, len)));
  }));
  bindLen(panel.querySelector('#wThick'), v => edit(() => (w.thickness = v)));
  const addOn = type => edit(() => {
    const L0 = dist(A, B);
    const oid = M.addOpening(doc, type, w.id, L0 / 2, { swingSide: roomSideOfWall(w) || 1 });
    ui.selection = { type: 'opening', id: oid };
  });
  panel.querySelector('#wDoor').onclick = () => addOn('door');
  panel.querySelector('#wWin').onclick = () => addOn('window');
  panel.querySelector('#wSplit').onclick = () => edit(() => { const vid = M.splitWall(doc, w.id, 0.5); ui.selection = { type: 'vertex', id: vid }; });
  panel.querySelector('#wDel').onclick = deleteSelection;
}

function panelVertex(v) {
  const walls = M.wallsAt(doc, v.id);
  let angleInfo = '';
  if (walls.length === 2) {
    const [p, q] = walls.map(w => doc.vertices[w.a === v.id ? w.b : w.a]);
    const a1 = Math.atan2(p.y - v.y, p.x - v.x), a2 = Math.atan2(q.y - v.y, q.x - v.x);
    let d = Math.abs(deg(a1 - a2)) % 360;
    if (d > 180) d = 360 - d;
    angleInfo = `<div class="field"><label>Corner angle</label><span class="readout">${Math.round(d * 10) / 10}°</span></div>`;
  }
  panel.innerHTML = `
    <h2>Corner</h2>
    <p class="sub">${walls.length} wall${walls.length === 1 ? '' : 's'} meet here. Drag it to reshape; drop it on another corner or wall to join them.</p>
    <div class="field"><label for="vX">X</label><input id="vX" type="text" value="${esc(LI(v.x))}"></div>
    <div class="field"><label for="vY">Y</label><input id="vY" type="text" value="${esc(LI(v.y))}"></div>
    ${angleInfo}
    <div class="btn-row"><button class="btn danger" id="vDel">Delete corner</button></div>
    <p class="note">Deleting a corner joins the walls on either side into one straight wall.</p>`;
  bindLen(panel.querySelector('#vX'), x => edit(() => (v.x = x)), { min: -1e9 });
  bindLen(panel.querySelector('#vY'), y => edit(() => (v.y = y)), { min: -1e9 });
  panel.querySelector('#vDel').onclick = deleteSelection;
}

const DIRS = ['E', 'NE', 'N', 'NW', 'W', 'SW', 'S', 'SE'];
function panelRoom(r) {
  const inner = Q.roomInterior(doc, r);
  const dims = Q.roomDims(inner);
  let perim = 0;
  const rows = r.verts.map((vid, i) => {
    const nid = r.verts[(i + 1) % r.verts.length];
    const A = doc.vertices[vid], B = doc.vertices[nid];
    const w = M.findWall(doc, vid, nid);
    const e = inner.edges[i];
    const len = dist(e.a, e.b);
    perim += len;
    const dir = DIRS[Math.round(visualAngle(A, B) / 45) % 8];
    return `<div class="wall-row" data-wid="${w ? w.id : ''}" data-i="${i}">
      <span class="num">${i + 1}</span><span class="dir">${dir} wall</span>
      <input type="text" value="${esc(LI(len))}" aria-label="Wall ${i + 1} inside length"></div>`;
  }).join('');
  const thick = M.roomWallIds(doc, r).map(id => doc.walls[id].thickness);
  const sameThick = thick.every(t => Math.abs(t - thick[0]) < 1e-6);
  panel.innerHTML = `
    <h2>Room</h2>
    <p class="sub">Drag inside the room to move it.</p>
    <div class="field"><label for="rName">Name</label><input id="rName" type="text" value="${esc(r.name)}"></div>
    <div class="field"><label>Floor area</label><span class="readout">${formatArea(inner.area, prefs.units)}</span></div>
    <div class="field"><label>Size</label><span class="readout">${L(dims.w)} × ${L(dims.d)}</span></div>
    <div class="field"><label>Perimeter</label><span class="readout">${L(perim)}</span></div>
    <div class="field"><label for="rThick">Wall thickness</label><input id="rThick" type="text" value="${sameThick ? esc(LI(thick[0])) : ''}" placeholder="mixed"></div>
    <h3>Floor</h3>
    <div class="field"><label for="rFloor">Material</label>
      <select id="rFloor"><option value="none">None</option><option value="wood">Wood</option><option value="tile">Tile</option><option value="carpet">Carpet</option><option value="stone">Stone</option></select></div>
    ${r.floor && r.floor.type !== 'none' ? swatchRow('rFloorColor', FLOOR_PRESETS[r.floor.type], r.floor.color) : ''}
    ${r.floor && ['wood', 'tile', 'stone'].includes(r.floor.type) ? '<div class="btn-row"><button class="btn" id="rFloorTurn">Turn pattern 90°</button></div>' : ''}
    <h3>Wall color</h3>
    ${swatchRow('rPaint', PAINT_PRESETS, r.wallColor, true)}
    <h3>Inside wall lengths</h3>
    ${rows}
    <p class="note">Going around the room in order: changing a length keeps the wall's first corner in place and moves the next one.</p>
    <div class="btn-row"><button class="btn danger" id="rDel">Delete room</button></div>`;
  const name = panel.querySelector('#rName');
  const applyName = () => { if (name.value.trim() && name.value !== r.name) edit(() => (r.name = name.value.trim())); };
  name.addEventListener('keydown', e => { if (e.key === 'Enter') { applyName(); name.blur(); } });
  name.addEventListener('change', applyName);
  bindLen(panel.querySelector('#rThick'), v => edit(() => M.roomWallIds(doc, r).forEach(id => (doc.walls[id].thickness = v))));
  panel.querySelectorAll('.wall-row').forEach(row => {
    const wid = row.dataset.wid, i = +row.dataset.i;
    row.onmouseenter = () => { ui.hoverWall = wid; render(); };
    row.onmouseleave = () => { ui.hoverWall = null; render(); };
    bindLen(row.querySelector('input'), v => { if (doc.walls[wid]) edit(() => setInsideLength(r, i, v)); });
  });
  const floorSel = panel.querySelector('#rFloor');
  floorSel.value = r.floor?.type || 'none';
  floorSel.onchange = () => edit(() => {
    const t = floorSel.value;
    r.floor = t === 'none' ? { type: 'none' } : { type: t, color: FLOOR_PRESETS[t][0][1], angle: r.floor?.angle || 0 };
  });
  bindSwatches('rFloorColor', c => edit(() => (r.floor.color = c)));
  const turn = panel.querySelector('#rFloorTurn');
  if (turn) onTap(turn, () => edit(() => (r.floor.angle = ((r.floor.angle || 0) + 90) % 180)));
  bindSwatches('rPaint', c => edit(() => (r.wallColor = c || null)));
  panel.querySelector('#rDel').onclick = deleteSelection;
}

/** A row of color swatches plus a custom color picker. */
function swatchRow(id, presets, current, allowNone = false) {
  const cur = (current || '').toLowerCase();
  return `<div class="swatches" id="${id}">
    ${allowNone ? `<button class="swatch none ${!current ? 'on' : ''}" data-c="" title="None"></button>` : ''}
    ${presets.map(([name, c]) => `<button class="swatch ${cur === c ? 'on' : ''}" data-c="${c}" title="${esc(name)}" style="background:${c}"></button>`).join('')}
    <label class="swatch custom ${current && !presets.some(p => p[1] === cur) ? 'on' : ''}" title="Pick any color" style="${current && !presets.some(p => p[1] === cur) ? `background:${current}` : ''}">
      <input type="color" value="${current || '#cccccc'}"></label>
  </div>`;
}
function bindSwatches(id, apply) {
  const el = panel.querySelector('#' + id);
  if (!el) return;
  el.querySelectorAll('button.swatch').forEach(b => onTap(b, () => apply(b.dataset.c)));
  const pick = el.querySelector('input[type=color]');
  pick.addEventListener('change', () => apply(pick.value));
}

const FURN_COLORS = [['Light gray', '#c9d0da'], ['Linen', '#ece6da'], ['Charcoal', '#5a5e66'], ['Navy', '#3f5273'], ['Sage', '#a9b99b'],
  ['Rust', '#b86b4b'], ['Mustard', '#d4a84a'], ['Light wood', '#d9c4a3'], ['Dark wood', '#8a6142'], ['White', '#ffffff'], ['Black', '#3c3f44']];

function panelFurniture(f) {
  const issues = clearanceIssues().get(f.id) || [];
  const rot = Math.round((((deg(f.angle) % 360) + 360) % 360) * 10) / 10;
  panel.innerHTML = `
    <h2>${esc(f.name)}</h2>
    <p class="sub">${f.locked ? 'Locked in place. Unlock to move it.' : 'Drag to move. It snaps flush against walls. Drag the round handle to turn it.'}</p>
    ${issues.length ? `<div class="warnbox">${issues.map(i => `<div>⚠ ${esc(i)}</div>`).join('')}</div>` : ''}
    <div class="field"><label for="fName">Name</label><input id="fName" type="text" value="${esc(f.name)}"></div>
    <div class="field"><label for="fW">Width</label><input id="fW" type="text" value="${esc(LI(f.w))}"></div>
    <div class="field"><label for="fD">Depth</label><input id="fD" type="text" value="${esc(LI(f.d))}"></div>
    <div class="field"><label for="fH">Height</label><input id="fH" type="text" value="${esc(LI(f.h))}"></div>
    ${f.mount ? `<div class="field"><label for="fM">Hangs at</label><input id="fM" type="text" value="${esc(LI(f.mount))}"></div>` : ''}
    <div class="field"><label for="fA">Rotation</label><input id="fA" type="text" value="${rot}°"></div>
    <div class="btn-row"><button class="btn" id="fL">⟲ 15°</button><button class="btn" id="fR">⟳ 15°</button><button class="btn" id="f90">Turn 90°</button></div>
    <h3>Color</h3>
    ${swatchRow('fColor', FURN_COLORS, f.color)}
    <div class="btn-row">
      <button class="btn" id="fLock">${f.locked ? 'Unlock' : 'Lock'}</button>
      <button class="btn" id="fDup">Duplicate</button>
      <button class="btn danger" id="fDel">Delete</button>
    </div>`;
  const name = panel.querySelector('#fName');
  const applyName = () => { if (name.value.trim() && name.value !== f.name) edit(() => (f.name = name.value.trim())); };
  name.addEventListener('keydown', e => { if (e.key === 'Enter') { applyName(); name.blur(); } });
  name.addEventListener('change', applyName);
  bindLen(panel.querySelector('#fW'), v => edit(() => (f.w = v)));
  bindLen(panel.querySelector('#fD'), v => edit(() => (f.d = v)));
  bindLen(panel.querySelector('#fH'), v => edit(() => (f.h = v)));
  bindLen(panel.querySelector('#fM'), v => edit(() => (f.mount = v)), { min: 0 });
  bindNum(panel.querySelector('#fA'), a => edit(() => (f.angle = rad(a))));
  const turnBy = d => edit(() => (f.angle = rad(Math.round((deg(f.angle) + d) / 15) * 15)));
  onTap(panel.querySelector('#fL'), () => turnBy(-15));
  onTap(panel.querySelector('#fR'), () => turnBy(15));
  onTap(panel.querySelector('#f90'), () => turnBy(90));
  bindSwatches('fColor', c => edit(() => (f.color = c)));
  onTap(panel.querySelector('#fLock'), () => edit(() => (f.locked = !f.locked)));
  onTap(panel.querySelector('#fDup'), duplicateSelection);
  onTap(panel.querySelector('#fDel'), deleteSelection);
}

function duplicateSelection() {
  const s = ui.selection;
  if (!s) return;
  if (s.type === 'furniture' && doc.furniture[s.id]) {
    const f = doc.furniture[s.id];
    const b = snapshot();
    const { id, ...rest } = f;
    const nid = M.addFurniture(doc, { key: f.kind }, f.x + 12, f.y + 12, { ...rest, x: f.x + 12, y: f.y + 12, locked: false });
    ui.selection = { type: 'furniture', id: nid };
    commit(b);
  } else if (s.type === 'stair' && doc.stairs[s.id]) {
    const b = snapshot();
    const { id, ...rest } = doc.stairs[s.id];
    const nid = M.addStair(doc, { ...rest, x: rest.x + 24, y: rest.y + 24 });
    ui.selection = { type: 'stair', id: nid };
    commit(b);
  }
}

// ---------------------------------------------------------------- furniture library drawer
const CUSTOM_KEY = 'blueprint.custom.v1';
const library = document.getElementById('library');
const libGrid = document.getElementById('libGrid');
const libForm = document.getElementById('libForm');
let libCat = 'living', libQuery = '';
const customDefs = () => (loadJSON(CUSTOM_KEY) || []);
const libraryOpen = () => !library.hidden;

function openLibrary() {
  library.hidden = false;
  document.getElementById('libBtn').classList.add('on');
  if (phoneLayout.matches) closeSheet();
  renderLibrary();
  render();
}
function closeLibrary() {
  library.hidden = true;
  libForm.hidden = true;
  document.getElementById('libBtn').classList.remove('on');
  render();
}
onTap(document.getElementById('libBtn'), () => (libraryOpen() ? closeLibrary() : openLibrary()));
onTap(document.getElementById('libClose'), closeLibrary);
document.getElementById('libSearch').addEventListener('input', e => { libQuery = e.target.value.trim().toLowerCase(); renderLibrary(); });

function renderLibrary() {
  const cats = [...CATEGORIES, { key: 'custom', name: 'Custom' }];
  const catEl = document.getElementById('libCats');
  catEl.innerHTML = cats.map(c => `<button class="chip ${c.key === libCat && !libQuery ? 'on' : ''}" data-cat="${c.key}">${c.name}</button>`).join('');
  catEl.querySelectorAll('.chip').forEach(b => onTap(b, () => { libCat = b.dataset.cat; libQuery = ''; document.getElementById('libSearch').value = ''; renderLibrary(); }));
  const all = [...CATALOG, ...customDefs()];
  const list = libQuery
    ? all.filter(d => d.name.toLowerCase().includes(libQuery) || (CATEGORIES.find(c => c.key === d.category)?.name || '').toLowerCase().includes(libQuery))
    : all.filter(d => d.category === libCat);
  libGrid.innerHTML = list.length ? list.map(d => `
    <div class="lib-item" data-key="${esc(d.key)}" title="${esc(d.name)}">
      <canvas width="112" height="72"></canvas>
      <span class="lib-name">${esc(d.name)}</span>
      <span class="lib-size">${formatLen(d.w, prefs.units)} × ${formatLen(d.d, prefs.units)}</span>
      ${d.category === 'custom' ? '<button class="lib-del" title="Remove from library" aria-label="Remove">×</button>' : ''}
    </div>`).join('')
    : `<p class="note" style="grid-column: 1 / -1">${libCat === 'custom' && !libQuery ? 'No custom pieces yet. Make one below.' : 'Nothing matches.'}</p>`;
  libGrid.querySelectorAll('.lib-item').forEach(el => {
    const def = all.find(d => d.key === el.dataset.key);
    drawThumb(el.querySelector('canvas'), def);
    bindLibraryItem(el, def);
    const del = el.querySelector('.lib-del');
    if (del) onTap(del, e => {
      e.stopPropagation?.();
      saveJSON(CUSTOM_KEY, customDefs().filter(c => c.key !== def.key));
      renderLibrary();
    });
  });
}

function drawThumb(cv, def) {
  const dpr = window.devicePixelRatio || 1;
  const Wt = 112, Ht = 72;
  cv.width = Wt * dpr; cv.height = Ht * dpr;
  cv.style.width = Wt + 'px'; cv.style.height = Ht + 'px';
  const c = cv.getContext('2d');
  c.scale(dpr, dpr);
  const k = Math.min((Wt - 16) / def.w, (Ht - 14) / def.d, 2.2);
  c.translate(Wt / 2, Ht / 2);
  c.scale(k, k);
  drawFurniture(c, def, 1 / k);
}

/** Desktop: drag a library item onto the plan, or click it to drop it in the middle. Phone: tap to add. */
let libDrag = null;
function bindLibraryItem(el, def) {
  el.addEventListener('pointerdown', e => {
    if (e.target.closest('.lib-del')) return;
    libDrag = { def, x: e.clientX, y: e.clientY, id: e.pointerId, started: false, mouse: e.pointerType === 'mouse' };
    if (libDrag.mouse) e.preventDefault();
  });
}
window.addEventListener('pointermove', e => {
  if (!libDrag || e.pointerId !== libDrag.id) return;
  if (!libDrag.started && Math.hypot(e.clientX - libDrag.x, e.clientY - libDrag.y) > 6) {
    if (!libDrag.mouse) { libDrag = null; return; } // a finger moving in the drawer is scrolling it
    libDrag.started = true;
    document.body.classList.add('dragging-furniture');
  }
  if (!libDrag.started) return;
  const r = canvas.getBoundingClientRect();
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  const over = sx >= 0 && sy >= 0 && sx <= r.width && sy <= r.height && !library.contains(document.elementFromPoint(e.clientX, e.clientY));
  if (over) {
    const g = { ...libDrag.def, id: '_ghost', angle: 0, x: 0, y: 0 };
    const p = snapFurniture(g, toWorld(sx, sy));
    ui.ghost = { ...g, ...p };
  } else ui.ghost = null;
  render();
});
window.addEventListener('pointerup', e => {
  if (!libDrag || e.pointerId !== libDrag.id) return;
  const { def, started } = libDrag;
  libDrag = null;
  document.body.classList.remove('dragging-furniture');
  if (started) {
    if (ui.ghost) placeFurniture(def, ui.ghost);
    ui.ghost = null; render();
    return;
  }
  // a plain click / tap: drop it in the middle of what you can see
  const c = toWorld(W / 2, H / 2);
  placeFurniture(def, snapFurniture({ ...def, angle: 0 }, c));
  if (phoneLayout.matches) closeLibrary();
});
window.addEventListener('pointercancel', () => { libDrag = null; ui.ghost = null; document.body.classList.remove('dragging-furniture'); render(); });

function placeFurniture(def, p) {
  const b = snapshot();
  const id = M.addFurniture(doc, def, p.x, p.y);
  if (ui.tool !== 'select') setTool('select');
  ui.selection = { type: 'furniture', id };
  commit(b);
  openSheet();
}

// custom pieces
onTap(document.getElementById('libCustom'), () => {
  libForm.hidden = false;
  libForm.querySelector('#cName').value = '';
  libForm.querySelector('#cW').value = prefs.units === 'metric' ? '0.9 m' : "3'";
  libForm.querySelector('#cD').value = prefs.units === 'metric' ? '0.6 m' : "2'";
  libForm.querySelector('#cH').value = prefs.units === 'metric' ? '0.75 m' : "2' 6\"";
  libForm.querySelector('#cName').focus();
});
onTap(document.getElementById('cCancel'), () => (libForm.hidden = true));
libForm.addEventListener('submit', e => {
  e.preventDefault();
  const name = libForm.querySelector('#cName').value.trim();
  const vals = ['#cW', '#cD', '#cH'].map(id => parseLen(libForm.querySelector(id).value, prefs.units));
  let ok = true;
  ['#cW', '#cD', '#cH'].forEach((id, i) => { if (!vals[i] || vals[i] <= 0) { badInput(libForm.querySelector(id)); ok = false; } });
  if (!name) { badInput(libForm.querySelector('#cName')); ok = false; }
  if (!ok) return;
  const def = { key: 'c' + Date.now().toString(36), name, category: 'custom', w: vals[0], d: vals[1], h: vals[2], shape: 'box', color: libForm.querySelector('#cColor').value };
  saveJSON(CUSTOM_KEY, [...customDefs(), def]);
  libForm.hidden = true;
  libCat = 'custom'; libQuery = ''; document.getElementById('libSearch').value = '';
  renderLibrary();
});

const OPENING_NAMES = { door: 'Door', window: 'Window', opening: 'Opening' };
function panelOpening(o) {
  const g = M.openingGeom(doc, o);
  const dims = openingDims(g, wallGeometry());
  panel.innerHTML = `
    <h2>${OPENING_NAMES[o.type]}</h2>
    <p class="sub">Drag it along the wall, or onto another wall. Drag the square handles to resize.</p>
    <div class="field"><label for="oType">Type</label>
      <select id="oType"><option value="door">Door</option><option value="window">Window</option><option value="opening">Opening (no door)</option></select></div>
    <div class="field"><label for="oW">Width</label><input id="oW" type="text" value="${esc(LI(g.width))}"></div>
    <div class="field"><label for="oH">Height</label><input id="oH" type="text" value="${esc(LI(o.height))}"></div>
    ${o.type === 'window' ? `<div class="field"><label for="oSill">Sill height</label><input id="oSill" type="text" value="${esc(LI(o.sill))}"></div>` : ''}
    <h3>Position</h3>
    <div class="field"><label for="oLeft">Gap, one side</label><input id="oLeft" type="text" value="${esc(LI(Math.max(0, dims.left)))}"></div>
    <div class="field"><label for="oRight">Gap, other side</label><input id="oRight" type="text" value="${esc(LI(Math.max(0, dims.right)))}"></div>
    <p class="note">Measured from the inside corners of the wall to the edge of the ${o.type}. The orange lines on the plan show which is which.</p>
    ${o.type === 'door' ? `<div class="btn-row"><button class="btn" id="oSwing">Flip in / out</button><button class="btn" id="oHinge">Flip hinge side</button></div>` : ''}
    <div class="btn-row"><button class="btn" id="oCenter">Center on wall</button><button class="btn danger" id="oDel">Delete</button></div>`;
  const type = panel.querySelector('#oType');
  type.value = o.type;
  type.onchange = () => edit(() => {
    const keepWidth = o.width;
    Object.assign(o, M.OPENING_DEFAULTS[type.value], { type: type.value, width: keepWidth });
  });
  bindLen(panel.querySelector('#oW'), v => edit(() => (o.width = Math.min(v, g.L))));
  bindLen(panel.querySelector('#oH'), v => edit(() => (o.height = v)));
  bindLen(panel.querySelector('#oSill'), v => edit(() => (o.sill = v)), { min: 0 });
  bindLen(panel.querySelector('#oLeft'), v => edit(() => (o.offset = g.s + (v - dims.left))), { min: 0 });
  bindLen(panel.querySelector('#oRight'), v => edit(() => (o.offset = g.s - (v - dims.right))), { min: 0 });
  if (o.type === 'door') {
    panel.querySelector('#oSwing').onclick = () => edit(() => (o.swingSide = -(o.swingSide || 1)));
    panel.querySelector('#oHinge').onclick = () => edit(() => (o.hingeEnd = !o.hingeEnd));
  }
  panel.querySelector('#oCenter').onclick = () => edit(() => (o.offset = dot(sub(mul(add(dims.face[0], dims.face[1]), 0.5), g.A), g.d)));
  panel.querySelector('#oDel').onclick = deleteSelection;
}

function panelStair(st) {
  const angle = (deg(-st.angle) + 360) % 360;
  panel.innerHTML = `
    <h2>Stairs</h2>
    <p class="sub">Straight run. The arrow points up. Drag to move; drag the round handle to turn it.</p>
    <div class="field"><label for="sW">Width</label><input id="sW" type="text" value="${esc(LI(st.width))}"></div>
    <div class="field"><label for="sL">Length</label><input id="sL" type="text" value="${esc(LI(st.length))}"></div>
    <div class="field"><label for="sN">Steps</label><input id="sN" type="number" min="2" max="40" value="${st.steps}"></div>
    <div class="field"><label>Tread depth</label><span class="readout">${L(st.length / st.steps)}</span></div>
    <div class="field"><label for="sA">Direction</label><input id="sA" type="text" value="${Math.round(angle * 10) / 10}°"></div>
    <div class="btn-row"><button class="btn" id="sFlip">Flip up / down</button><button class="btn danger" id="sDel">Delete</button></div>`;
  bindLen(panel.querySelector('#sW'), v => edit(() => (st.width = v)));
  bindLen(panel.querySelector('#sL'), v => edit(() => (st.length = v)));
  bindNum(panel.querySelector('#sN'), v => edit(() => (st.steps = Math.max(2, Math.min(40, Math.round(v))))));
  bindNum(panel.querySelector('#sA'), a => edit(() => (st.angle = -rad(a))));
  panel.querySelector('#sFlip').onclick = () => edit(() => (st.angle += Math.PI));
  panel.querySelector('#sDel').onclick = deleteSelection;
}

// ---------------------------------------------------------------- floors
const houseArea = () => project.floors.reduce((s, f) => s + Q.totalArea(f), 0);
const ORD = ['1st', '2nd', '3rd', '4th', '5th', '6th'];

function switchFloor(id) {
  if (!project.floors.some(f => f.id === id) || id === doc.id) return;
  cancelDraw();
  ui.selection = null; ui.hover = null; ui.tape = null;
  project.activeFloor = id;
  doc = project.floors.find(f => f.id === id);
  renderFloorTabs();
  afterChange();
}

function addFloor(where) {
  const b = snapshot();
  const fl = project.floors;
  let name;
  if (where === 'below') name = fl.some(f => /basement/i.test(f.name)) ? 'Lower level' : 'Basement';
  else {
    const above = fl.filter(f => !/basement|lower|cellar/i.test(f.name)).length;
    name = fl.some(f => /attic/i.test(f.name)) ? `${ORD[above] || above + 1 + 'th'} floor` : (above >= 2 ? 'Attic' : `${ORD[above] || above + 1 + 'th'} floor`);
  }
  const f = newFloor(name);
  Object.defineProperty(f, 'settings', { value: project.settings, enumerable: false, writable: true, configurable: true });
  if (where === 'below') fl.unshift(f); else fl.push(f);
  project.activeFloor = f.id;
  doc = f;
  ui.selection = null;
  commit(b);
  renderFloorTabs();
  if (phoneLayout.matches) openSheet();
  flash(`Added “${name}”. You can rename it in the floor settings.`, true);
}

function deleteFloor() {
  if (project.floors.length < 2) { flash('A plan needs at least one floor.'); return; }
  const empty = !Object.keys(doc.walls).length && !Object.keys(doc.furniture).length && !Object.keys(doc.stairs).length;
  if (!empty && !confirm(`Delete “${doc.name}” and everything on it? (You can undo this.)`)) return;
  const b = snapshot();
  const i = floorIndex();
  project.floors.splice(i, 1);
  doc = project.floors[Math.max(0, i - 1)];
  project.activeFloor = doc.id;
  ui.selection = null;
  commit(b);
  renderFloorTabs();
}

function moveFloor(dir) {
  const i = floorIndex(), j = i + dir;
  if (j < 0 || j >= project.floors.length) return;
  const b = snapshot();
  const fl = project.floors;
  [fl[i], fl[j]] = [fl[j], fl[i]];
  commit(b);
  renderFloorTabs();
}

const floorTabs = document.getElementById('floorTabs');
function renderFloorTabs() {
  if (!project) return;
  // highest floor on the left reads like a building section… but people expect basement first. Keep bottom → top.
  floorTabs.innerHTML = project.floors.map(f => `<button class="ftab ${f.id === doc.id ? 'on' : ''}" data-id="${f.id}" title="${esc(f.name)}">${esc(f.name)}</button>`).join('') +
    `<button class="ftab add" id="addFloorBtn" title="Add a floor" aria-label="Add a floor">+</button>`;
  floorTabs.querySelectorAll('.ftab[data-id]').forEach(b => onTap(b, () => {
    if (b.dataset.id === doc.id) { ui.selection = null; buildPanel(); openSheet(); render(); }
    else switchFloor(b.dataset.id);
  }));
  onTap(document.getElementById('addFloorBtn'), e => openMenu(e.currentTarget || document.getElementById('addFloorBtn'), [
    { label: 'Add a floor above', act: () => addFloor('above') },
    { label: 'Add a basement below', act: () => addFloor('below') },
  ]));
}

/** Show the floor below faintly, to line up stairs and walls. */
function drawFloorBelow() {
  if (!prefs.showBelow) return;
  const i = floorIndex();
  if (i <= 0) return;
  const below = project.floors[i - 1];
  if (!Object.keys(below.walls).length) return;
  const G = wallGeometry(below);
  ctx.save();
  ctx.fillStyle = 'rgba(100,116,139,0.22)';
  for (const w of Object.values(below.walls)) { pathPoly(G.polys[w.id]); ctx.fill(); }
  ctx.strokeStyle = 'rgba(100,116,139,0.35)'; ctx.setLineDash([4, 4]); ctx.lineWidth = 1;
  for (const st of Object.values(below.stairs)) { pathPoly(M.stairGeom(st).corners); ctx.stroke(); }
  ctx.restore();
}

// ---------------------------------------------------------------- tracing image (background)
function bgImage(bg) {
  if (!bg || !images[bg.imageId]) return null;
  let img = imgCache[bg.imageId];
  if (!img) {
    img = imgCache[bg.imageId] = new Image();
    img.onload = () => render();
    img.src = images[bg.imageId];
  }
  return img.complete && img.naturalWidth ? img : null;
}
function drawBackground() {
  const bg = doc.background;
  if (!bg || !bg.visible) return;
  const img = bgImage(bg);
  if (!img) return;
  const o = toScreen(bg);
  ctx.save();
  ctx.globalAlpha = bg.opacity;
  ctx.translate(o.x, o.y);
  ctx.rotate(bg.angle || 0);
  ctx.scale(view.scale * bg.scale, view.scale * bg.scale);
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

let pdfSession = null; // the last PDF opened, so another page can be picked without re-uploading
const bgFile = document.getElementById('bgFile');
bgFile.addEventListener('change', async () => {
  const file = bgFile.files[0];
  bgFile.value = '';
  if (!file) return;
  try {
    flash('Reading the file…', true);
    let out;
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
      const pdf = await Files.openPdf(file);
      pdfSession = { pdf, name: file.name, floorId: doc.id };
      out = await pdf.render(1);
      out.page = 1; out.pages = pdf.pages;
    } else {
      pdfSession = null;
      out = await Files.readImageFile(file);
    }
    setBackgroundImage(out, file.name);
  } catch (err) {
    console.error(err);
    flash('Sorry, that file could not be opened. Try a JPG, PNG or PDF.');
  }
});

function setBackgroundImage(out, name) {
  const id = uidStr('img');
  images[id] = out.src;
  imagesDirty = true;
  const b = snapshot();
  const old = doc.background;
  // first time: fit the image to most of the screen; replacing a page keeps the old position and scale
  const sc = old && old.width ? old.scale * (old.width / out.width) : (W * 0.8 / view.scale) / out.width;
  const pos = old ? { x: old.x, y: old.y } : toWorld(W / 2 - (out.width * sc * view.scale) / 2, H / 2 - (out.height * sc * view.scale) / 2);
  doc.background = {
    imageId: id, name, width: out.width, height: out.height, page: out.page || null, pages: out.pages || null,
    x: pos.x, y: pos.y, scale: sc, angle: old?.angle || 0, opacity: old?.opacity ?? 0.5, visible: true,
  };
  pruneImages();
  commit(b);
  flash(old ? 'Image replaced.' : 'Image added. Next, use “Set scale” so its measurements match real life.', true);
}

/** Forget images no floor uses any more (they're only kept while undo might need them in this session). */
function pruneImages() {
  const used = new Set(project.floors.map(f => f.background?.imageId).filter(Boolean));
  for (const s of [...undoStack, ...redoStack]) for (const m of s.matchAll(/"imageId":"([^"]+)"/g)) used.add(m[1]);
  for (const id of Object.keys(images)) if (!used.has(id)) { delete images[id]; delete imgCache[id]; imagesDirty = true; }
}

function panelBackground() {
  const bg = doc.background;
  if (!bg) {
    return `<h3>Trace over a drawing</h3>
      <p class="note">Upload a photo or PDF of an existing floor plan, set its scale, then draw on top of it.</p>
      <div class="btn-row"><button class="btn" id="bgUpload">Upload photo or PDF…</button></div>`;
  }
  const pageSel = bg.pages > 1 && pdfSession && pdfSession.floorId === doc.id
    ? `<div class="field"><label for="bgPage">PDF page</label><select id="bgPage">${Array.from({ length: bg.pages }, (_, i) => `<option value="${i + 1}" ${bg.page === i + 1 ? 'selected' : ''}>Page ${i + 1} of ${bg.pages}</option>`).join('')}</select></div>`
    : (bg.pages > 1 ? `<p class="note">Page ${bg.page} of ${bg.pages}. Upload the PDF again to pick another page.</p>` : '');
  return `<h3>Tracing image</h3>
    <p class="note" style="margin:0 0 8px">${esc(bg.name || 'Image')}</p>
    ${pageSel}
    ${toggle('bgShow', 'Show image', bg.visible)}
    <div class="field"><label for="bgOp">Opacity</label><input id="bgOp" type="range" min="0.1" max="1" step="0.05" value="${bg.opacity}"></div>
    <div class="field"><label for="bgRot">Rotation</label><input id="bgRot" type="text" value="${Math.round(deg(bg.angle || 0) * 10) / 10}°"></div>
    <div class="btn-row">
      <button class="btn ${ui.tool === 'calibrate' ? 'primary' : ''}" id="bgScale">Set scale</button>
      <button class="btn ${ui.tool === 'bgmove' ? 'primary' : ''}" id="bgMove">${ui.tool === 'bgmove' ? 'Done moving' : 'Move image'}</button>
    </div>
    <div class="btn-row"><button class="btn" id="bgUpload">Replace…</button><button class="btn danger" id="bgRemove">Remove image</button></div>
    <p class="note">Set scale: click two points on the image a known distance apart (like both ends of a wall with a written dimension), then type that distance.</p>`;
}
function bindBackgroundPanel() {
  const up = panel.querySelector('#bgUpload');
  if (up) onTap(up, () => bgFile.click());
  const bg = doc.background;
  if (!bg) return;
  panel.querySelector('#bgShow').onchange = e => edit(() => (bg.visible = e.target.checked));
  const op = panel.querySelector('#bgOp');
  op.oninput = () => { bg.opacity = +op.value; render(); };
  op.onchange = () => { persist(); };
  bindNum(panel.querySelector('#bgRot'), a => edit(() => {
    // turn around the image's middle
    const c = bgCenter(bg);
    bg.angle = rad(a);
    const c2 = bgCenter(bg);
    bg.x += c.x - c2.x; bg.y += c.y - c2.y;
  }));
  onTap(panel.querySelector('#bgScale'), () => setTool(ui.tool === 'calibrate' ? 'select' : 'calibrate'));
  onTap(panel.querySelector('#bgMove'), () => setTool(ui.tool === 'bgmove' ? 'select' : 'bgmove'));
  onTap(panel.querySelector('#bgRemove'), () => edit(() => { doc.background = null; }));
  const page = panel.querySelector('#bgPage');
  if (page) page.onchange = async () => {
    const out = await pdfSession.pdf.render(+page.value);
    out.page = +page.value; out.pages = pdfSession.pdf.pages;
    setBackgroundImage(out, pdfSession.name);
  };
}
function bgCenter(bg) {
  const u = { x: Math.cos(bg.angle || 0), y: Math.sin(bg.angle || 0) }, v = perp(u);
  const k = bg.scale;
  return add(bg, add(mul(u, bg.width * k / 2), mul(v, bg.height * k / 2)));
}

/** After two points are marked and the real distance typed, rescale the image around the first point. */
function applyCalibration(realLen) {
  const bg = doc.background, cal = ui.cal;
  if (!bg || !cal) return;
  const d0 = dist(cal.a, cal.b);
  if (d0 < 0.01) return;
  const k = realLen / d0;
  edit(() => {
    bg.scale *= k;
    bg.x = cal.a.x - k * (cal.a.x - bg.x);
    bg.y = cal.a.y - k * (cal.a.y - bg.y);
  });
  ui.cal = null;
  setTool('select');
  flash('Scale set. Lengths you draw over the image now match real life.', true);
}

// ---------------------------------------------------------------- menus
const menuEl = document.getElementById('menu');
function openMenu(anchor, items) {
  menuEl.innerHTML = items.map((it, i) => it.sep ? '<hr>' : `<button data-i="${i}" class="${it.danger ? 'danger' : ''}" ${it.disabled ? 'disabled' : ''}>${esc(it.label)}${it.hint ? `<small>${esc(it.hint)}</small>` : ''}</button>`).join('');
  menuEl.hidden = false;
  const r = anchor.getBoundingClientRect();
  const mw = menuEl.offsetWidth;
  menuEl.style.left = Math.max(8, Math.min(innerWidth - mw - 8, r.left)) + 'px';
  menuEl.style.top = (r.bottom + 6) + 'px';
  menuEl.querySelectorAll('button[data-i]').forEach(b => onTap(b, () => { closeMenu(); items[+b.dataset.i].act(); }));
}
function closeMenu() { menuEl.hidden = true; }
document.addEventListener('pointerdown', e => {
  if (!menuEl.hidden && !menuEl.contains(e.target) && !e.target.closest('#projBtn, #exportBtn, #addFloorBtn')) closeMenu();
}, true);

// ---------------------------------------------------------------- projects
const projBtn = document.getElementById('projBtn');
function updateProjectName() { projBtn.querySelector('span').textContent = project.name; document.title = `${project.name} · Blueprint`; }

onTap(projBtn, () => openMenu(projBtn, [
  { label: 'Rename project…', act: renameProject },
  { label: 'Your projects…', act: showProjects },
  { label: 'New project', act: () => createProject() },
  { label: 'Duplicate this project', act: duplicateProject },
  { sep: true },
  { label: 'Save a backup file', hint: 'Download this project to keep or move', act: exportProjectFile },
  { label: 'Open a backup file…', act: () => document.getElementById('importFile').click() },
]));

function renameProject() {
  const n = prompt('Project name', project.name);
  if (n && n.trim()) { project.name = n.trim(); updateProjectName(); persist(); }
}

async function openProjectRecord(rec, imgRec) {
  undoStack.length = 0; redoStack.length = 0;
  setProject(rec.project);
  images = (imgRec && imgRec.images) || {};
  for (const k of Object.keys(imgCache)) delete imgCache[k];
  imagesDirty = false;
  pdfSession = null;
  ui.selection = null; ui.tape = null; cancelDraw();
  updateProjectName();
  renderFloorTabs();
  if (rec.view) Object.assign(view, rec.view); else fitView();
  afterChange();
}
async function openProject(id) {
  await saveNow();
  const rec = await Store.getProject(id);
  if (!rec) return;
  const imgRec = await Store.getProject('img:' + id);
  await openProjectRecord(rec, imgRec);
}
async function createProject(pj = newProject('Untitled plan'), imgs = {}) {
  await saveNow();
  undoStack.length = 0; redoStack.length = 0;
  setProject(pj);
  images = imgs; imagesDirty = true;
  for (const k of Object.keys(imgCache)) delete imgCache[k];
  ui.selection = null; cancelDraw();
  updateProjectName(); renderFloorTabs();
  fitView();
  afterChange();
  await saveNow();
}
function duplicateProject() {
  const copy = JSON.parse(JSON.stringify(project));
  copy.id = uidStr('p'); copy.name = project.name + ' (copy)';
  createProject(copy, { ...images });
}

const projDialog = document.getElementById('projDialog');
async function showProjects() {
  await saveNow();
  const list = await Store.listProjects().catch(() => []);
  const fmt = t => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const body = projDialog.querySelector('.dlg-body');
  body.innerHTML = list.filter(p => !String(p.id).startsWith('img:')).map(p => `
    <div class="proj-row ${p.id === project.id ? 'current' : ''}" data-id="${p.id}">
      <div><strong>${esc(p.name)}</strong><small>${p.id === project.id ? 'Open now · ' : ''}Saved ${fmt(p.updated)}</small></div>
      <div class="proj-acts">
        ${p.id === project.id ? '' : '<button class="btn" data-act="open">Open</button>'}
        <button class="btn danger" data-act="delete" title="Delete">Delete</button>
      </div>
    </div>`).join('') || '<p class="note">No saved projects yet.</p>';
  body.querySelectorAll('.proj-row').forEach(row => {
    const id = row.dataset.id;
    row.querySelectorAll('button').forEach(b => onTap(b, async () => {
      if (b.dataset.act === 'open') { projDialog.close(); await openProject(id); }
      if (b.dataset.act === 'delete') {
        const name = row.querySelector('strong').textContent;
        if (!confirm(`Delete “${name}” for good? This can't be undone. (Save a backup file first if you might want it.)`)) return;
        await Store.deleteProject(id); await Store.deleteProject('img:' + id);
        if (id === project.id) {
          const rest = (await Store.listProjects()).filter(p => !String(p.id).startsWith('img:'));
          if (rest.length) await openProject(rest[0].id); else await createProject(newProject('My house'));
        }
        showProjects();
      }
    }));
  });
  if (!projDialog.open) projDialog.showModal();
}
onTap(document.getElementById('projNew'), async () => { projDialog.close(); await createProject(); });
onTap(document.getElementById('projClose'), () => projDialog.close());
onTap(document.getElementById('projImport'), () => document.getElementById('importFile').click());

function exportProjectFile() {
  const data = { format: 'blueprint-project', version: 2, exported: new Date().toISOString(), project: JSON.parse(JSON.stringify(project)), images: {} };
  for (const f of project.floors) if (f.background && images[f.background.imageId]) data.images[f.background.imageId] = images[f.background.imageId];
  Files.download(`${Files.safeName(project.name)}.blueprint.json`, new Blob([JSON.stringify(data)], { type: 'application/json' }));
}
document.getElementById('importFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    let pj;
    if (data.format === 'blueprint-project' && data.project?.floors) pj = data.project;
    else if (data.doc?.vertices || data.vertices) { // an early single-floor save
      const d = data.doc || data;
      pj = newProject(file.name.replace(/\.blueprint\.json$|\.json$/i, ''));
      Object.assign(pj.floors[0], { vertices: d.vertices, walls: d.walls, rooms: d.rooms, openings: d.openings || {}, stairs: d.stairs || {}, furniture: d.furniture || {}, nextId: d.nextId });
      if (d.settings) pj.settings = d.settings;
    } else throw new Error('not a Blueprint file');
    pj.id = uidStr('p');
    if (projDialog.open) projDialog.close();
    await createProject(pj, data.images || {});
    flash(`Opened “${pj.name}” from the backup file.`, true);
  } catch (err) {
    console.error(err);
    flash('That file isn\'t a Blueprint backup.');
  }
});

// ---------------------------------------------------------------- export (PNG / PDF)
onTap(document.getElementById('exportBtn'), () => openMenu(document.getElementById('exportBtn'), [
  { label: 'PNG image of this floor', act: () => exportPNG() },
  { label: 'PDF of this floor', hint: 'Letter, printed to scale when it fits', act: () => exportPDF([doc]) },
  { label: 'PDF of every floor', disabled: project.floors.length < 2, act: () => exportPDF(project.floors) },
]));

/**
 * Draw a floor into a fresh canvas. `cssScale` is drawing pixels per inch before `k` (the sharpness factor:
 * text and lines are k times larger in pixels, like a high-resolution screen).
 */
function renderFloorCanvas(floor, b, cssScale, k, wCss, hCss) {
  const cv = document.createElement('canvas');
  cv.width = Math.round(wCss * k); cv.height = Math.round(hCss * k);
  const saved = { ctx, W, H, DPR, view: { ...view }, doc, tape: ui.tape };
  ctx = cv.getContext('2d'); W = wCss; H = hCss; DPR = k;
  view.scale = cssScale; view.cx = (b.minX + b.maxX) / 2; view.cy = (b.minY + b.maxY) / 2;
  doc = floor; ui.tape = null; exporting = true;
  try { draw(); } finally {
    exporting = false;
    ctx = saved.ctx; W = saved.W; H = saved.H; DPR = saved.DPR; Object.assign(view, saved.view); doc = saved.doc; ui.tape = saved.tape;
    render();
  }
  return cv;
}

function exportBounds(floor) {
  const b = planBounds(floor);
  if (!b) return null;
  const m = 24 + (prefs.showOutside ? 18 : 6);
  return { minX: b.minX - m, minY: b.minY - m, maxX: b.maxX + m, maxY: b.maxY + m };
}

/** A tidy scale-bar length for a drawing scale: returns {inches, label, segments}. */
function scaleBar(pxPerInch, maxPx) {
  const opts = prefs.units === 'metric'
    ? [[0.5, '0.5 m'], [1, '1 m'], [2, '2 m'], [5, '5 m'], [10, '10 m'], [20, '20 m']].map(([m, l]) => [m * 39.3700787, l, 5])
    : [[24, "2'"], [60, "5'"], [120, "10'"], [240, "20'"], [600, "50'"]].map(([i, l]) => [i, l, i >= 120 ? 5 : 4]);
  let pick = opts[0];
  for (const o of opts) if (o[0] * pxPerInch <= maxPx) pick = o;
  return { inches: pick[0], label: pick[1], segments: pick[2] };
}

function exportPNG() {
  const b = exportBounds(doc);
  if (!b) { flash('Draw something on this floor first.'); return; }
  const w = b.maxX - b.minX, h = b.maxY - b.minY;
  const cssScale = Math.min(1600 / w, 1200 / h, 8);
  const k = 2;
  const plan = renderFloorCanvas(doc, b, cssScale, k, w * cssScale, h * cssScale);
  // header with name + totals, footer with scale bar
  const head = 64, foot = 56;
  const out = document.createElement('canvas');
  out.width = plan.width; out.height = plan.height + (head + foot) * k;
  const c = out.getContext('2d');
  c.fillStyle = '#fff'; c.fillRect(0, 0, out.width, out.height);
  c.drawImage(plan, 0, head * k);
  c.scale(k, k);
  const Wc = out.width / k;
  c.fillStyle = '#1f2430'; c.font = '600 20px system-ui, sans-serif'; c.textBaseline = 'alphabetic';
  c.fillText(project.name, 24, 32);
  c.fillStyle = '#6b7280'; c.font = '14px system-ui, sans-serif';
  c.fillText(`${doc.name} · ${formatArea(Q.totalArea(doc), prefs.units)}` + (project.floors.length > 1 ? ` · whole house ${formatArea(houseArea(), prefs.units)}` : ''), 24, 52);
  c.textAlign = 'right';
  c.fillText(new Date().toLocaleDateString(), Wc - 24, 32);
  c.textAlign = 'left';
  const y0 = head + plan.height / k + 20;
  drawScaleBarCanvas(c, 24, y0, cssScale, Math.max(200, Wc * 0.3));
  out.toBlob(blob => Files.download(`${Files.safeName(project.name)} - ${Files.safeName(doc.name)}.png`, blob), 'image/png');
}

function drawScaleBarCanvas(c, x, y, pxPerInch, maxPx) {
  const sb = scaleBar(pxPerInch, maxPx);
  const len = sb.inches * pxPerInch, seg = len / sb.segments;
  c.strokeStyle = '#1f2430'; c.lineWidth = 1;
  for (let i = 0; i < sb.segments; i++) {
    c.fillStyle = i % 2 ? '#fff' : '#1f2430';
    c.fillRect(x + i * seg, y, seg, 6); c.strokeRect(x + i * seg, y, seg, 6);
  }
  c.fillStyle = '#1f2430'; c.font = '12px system-ui, sans-serif';
  c.fillText('0', x - 3, y + 22);
  c.textAlign = 'center'; c.fillText(sb.label, x + len, y + 22); c.textAlign = 'left';
}

const ARCH_SCALES = [
  [0.5 / 12, '1/2" = 1\'-0"'], [0.375 / 12, '3/8" = 1\'-0"'], [0.25 / 12, '1/4" = 1\'-0"'], [0.1875 / 12, '3/16" = 1\'-0"'],
  [0.125 / 12, '1/8" = 1\'-0"'], [0.09375 / 12, '3/32" = 1\'-0"'], [0.0625 / 12, '1/16" = 1\'-0"'], [0.03125 / 12, '1/32" = 1\'-0"'],
];
const METRIC_SCALES = [20, 25, 50, 75, 100, 125, 200, 250, 500].map(n => [1 / n, `1:${n}`]);

async function exportPDF(floors) {
  const todo = floors.filter(f => planBounds(f));
  if (!todo.length) { flash('Draw something first.'); return; }
  flash('Making the PDF…', true);
  let JsPDF;
  try { JsPDF = await Files.jsPDF(); } catch { flash('The PDF maker could not load. Check your connection and try again.'); return; }
  const pdf = new JsPDF({ orientation: 'landscape', unit: 'in', format: 'letter' });
  const PW = 11, PH = 8.5, M0 = 0.5, TB = 0.75;
  const areaW = PW - 2 * M0, areaH = PH - 2 * M0 - TB;
  const DPI = 200;
  todo.forEach((floor, idx) => {
    if (idx) pdf.addPage();
    const b = exportBounds(floor);
    const w = b.maxX - b.minX, h = b.maxY - b.minY;
    const scales = prefs.units === 'metric' ? METRIC_SCALES : ARCH_SCALES;
    let f = null, label = 'Not to scale (fit to page)';
    for (const [s, l] of scales) if (w * s <= areaW && h * s <= areaH) { f = s; label = 'Scale ' + l; break; }
    if (!f) f = Math.min(areaW / w, areaH / h);
    // paper inches per plan inch = f. Draw at 96 "css px" per paper inch, sharpened to the print resolution.
    const cssScale = f * 96, k = DPI / 96;
    const wIn = w * f, hIn = h * f;
    const cv = renderFloorCanvas(floor, b, cssScale, k, wIn * 96, hIn * 96);
    const x = M0 + (areaW - wIn) / 2, y = M0 + (areaH - hIn) / 2;
    pdf.addImage(cv.toDataURL('image/png'), 'PNG', x, y, wIn, hIn, undefined, 'FAST');
    // title block
    const ty = PH - M0 - TB;
    pdf.setDrawColor(200); pdf.setLineWidth(0.01); pdf.line(M0, ty + 0.08, PW - M0, ty + 0.08);
    pdf.setTextColor(31, 36, 48); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(14);
    pdf.text(project.name, M0, ty + 0.38);
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(10); pdf.setTextColor(90);
    const areaTxt = `${floor.name}: ${formatArea(Q.totalArea(floor), prefs.units)}` + (project.floors.length > 1 ? `   ·   Whole house: ${formatArea(houseArea(), prefs.units)}` : '');
    pdf.text(areaTxt.replace('²', '2'), M0, ty + 0.6);
    pdf.text(label, PW - M0, ty + 0.38, { align: 'right' });
    pdf.text(new Date().toLocaleDateString() + (todo.length > 1 ? `   ·   Page ${idx + 1} of ${todo.length}` : ''), PW - M0, ty + 0.6, { align: 'right' });
    // scale bar (true to the printed scale)
    const sb = scaleBar(f, 2.2);
    const len = sb.inches * f, seg = len / sb.segments, bx = PW / 2 - len / 2, by = ty + 0.3;
    pdf.setDrawColor(31, 36, 48); pdf.setLineWidth(0.008);
    for (let i = 0; i < sb.segments; i++) {
      if (i % 2) pdf.setFillColor(255, 255, 255); else pdf.setFillColor(31, 36, 48);
      pdf.rect(bx + i * seg, by, seg, 0.07, 'FD');
    }
    pdf.setFontSize(8); pdf.setTextColor(31, 36, 48);
    pdf.text('0', bx, by + 0.22, { align: 'center' });
    pdf.text(sb.label, bx + len, by + 0.22, { align: 'center' });
  });
  const name = floors.length > 1 ? Files.safeName(project.name) : `${Files.safeName(project.name)} - ${Files.safeName(floors[0].name)}`;
  pdf.save(`${name}.pdf`);
}

// ---------------------------------------------------------------- 3D view
let view3d = null, mode3d = false, hint3dTimer = null;
const v3el = document.getElementById('view3d');
const data3d = () => ({ floor: doc, G: wallGeometry(doc) });
function refresh3D() { if (mode3d && view3d) view3d.show(data3d()); }

async function open3D() {
  if (!view3d) {
    try {
      flash('Building the 3D view…', true);
      const mod = await import('./view3d.js');
      view3d = new mod.View3D(v3el);
    } catch (err) {
      console.error(err);
      flash('The 3D view could not start in this browser.');
      return;
    }
  }
  cancelDraw();
  if (ui.tool !== 'select') setTool('select');
  if (libraryOpen()) closeLibrary();
  closeSheet();
  ui.selection = null;
  mode3d = true;
  document.body.classList.add('mode-3d');
  const b = document.getElementById('view3dBtn');
  b.classList.add('on'); b.querySelector('span').textContent = '2D plan';
  view3d.show(data3d());
  document.getElementById('tip').classList.remove('show');
  update3DBar();
  show3DHint();
  buildPanel();
  document.getElementById('hint').textContent = 'You are in the 3D view. Changes are made in the 2D plan.';
}
function close3D() {
  if (!mode3d) return;
  mode3d = false;
  view3d.hide();
  document.body.classList.remove('mode-3d');
  const b = document.getElementById('view3dBtn');
  b.classList.remove('on'); b.querySelector('span').textContent = '3D';
  updateChrome(); buildPanel(); render();
}
onTap(document.getElementById('view3dBtn'), () => (mode3d ? close3D() : open3D()));

const touchish = () => ui.touch || phoneLayout.matches || matchMedia('(pointer: coarse)').matches;
function set3DMode(m) {
  view3d.setMode(m);
  update3DBar();
  show3DHint();
}
function update3DBar() {
  const bar = document.getElementById('bar3d');
  bar.querySelectorAll('.seg3d[data-group=mode] button').forEach(b => b.classList.toggle('on', b.dataset.v === view3d.mode));
  bar.querySelectorAll('.seg3d[data-group=walls] button').forEach(b => b.classList.toggle('on', b.dataset.v === view3d.walls));
  document.getElementById('ceil3d').classList.toggle('on', view3d.ceiling);
  document.getElementById('dpad').hidden = !(view3d.mode === 'walk' && touchish());
}
function show3DHint() {
  const el = document.getElementById('hint3d');
  const walk = view3d.mode === 'walk';
  el.textContent = touchish()
    ? (walk ? 'Use the arrows to walk and turn. Drag to look around.' : 'Drag to turn the view. Pinch to zoom, two fingers to move.')
    : (walk ? 'Walk with W A S D or the arrow keys. Drag to look around. Hold Shift to go faster. Esc stops walking.'
      : 'Drag to turn the view. Right-drag (or Shift-drag) to move. Scroll to zoom.');
  clearTimeout(hint3dTimer);
  hint3dTimer = setTimeout(() => (el.textContent = ''), 7000);
}
document.querySelectorAll('#bar3d .seg3d button').forEach(b => onTap(b, () => {
  const group = b.parentElement.dataset.group;
  if (group === 'mode') set3DMode(b.dataset.v);
  else { view3d.setWalls(b.dataset.v); update3DBar(); }
}));
onTap(document.getElementById('ceil3d'), () => { view3d.setCeiling(!view3d.ceiling); update3DBar(); });
onTap(document.getElementById('reset3d'), () => { if (view3d.mode === 'walk') set3DMode('orbit'); else view3d.frame(); });
document.querySelectorAll('#dpad button').forEach(b => {
  const set = on => {
    const m = view3d.walk.move, k = b.dataset.m;
    if (k === 'f') m.f = on ? 1 : 0;
    if (k === 'b') m.f = on ? -1 : 0;
    if (k === 'l') m.turn = on ? 1 : 0;
    if (k === 'r') m.turn = on ? -1 : 0;
  };
  b.addEventListener('pointerdown', e => { e.preventDefault(); b.setPointerCapture(e.pointerId); set(true); });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, () => set(false));
  b.addEventListener('contextmenu', e => e.preventDefault());
});

function panel3D() {
  panel.innerHTML = `
    <h2>3D view · ${esc(doc.name)}</h2>
    <p class="sub">Built from your plan: walls rise to this floor's ceiling height (${L(doc.ceiling)}), with doors and windows cut in. Furniture uses each piece's height.</p>
    <h3>Getting around</h3>
    <ul class="keys">
      <li>Turn the view <span>drag</span></li>
      <li>Move the view <span>right-drag</span></li>
      <li>Zoom <span>scroll</span></li>
      <li>Walk <span><kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> / arrows</span></li>
      <li>Look around while walking <span>drag</span></li>
      <li>Stop walking / back to 2D <kbd>Esc</kbd></li>
    </ul>
    <p class="note">Use the bar at the bottom to switch between looking around and walking through, cut the walls away for a dollhouse view, or add the ceiling.</p>
    <p class="note">To change ceiling height, floors, colors or furniture, go back to the 2D plan. The 3D view updates to match.</p>
    <div class="btn-row"><button class="btn primary" id="back2d">Back to 2D plan</button></div>`;
  onTap(panel.querySelector('#back2d'), close3D);
}

// ---------------------------------------------------------------- start
canvas.tabIndex = 0;

async function boot() {
  storageOK = await Store.storageAvailable();
  let rec = null, imgRec = null;
  if (storageOK) {
    try {
      const last = loadJSON('blueprint.last');
      if (last) rec = await Store.getProject(last);
      if (!rec) {
        const list = (await Store.listProjects()).filter(p => !String(p.id).startsWith('img:'));
        if (list.length) rec = await Store.getProject(list[0].id);
      }
      if (rec) imgRec = await Store.getProject('img:' + rec.id);
    } catch (err) { console.error(err); }
  }
  if (!rec) {
    // first visit, or a plan saved by an earlier version of Blueprint
    const pj = newProject('My house');
    const old = loadJSON(STORE_KEY);
    if (old && old.doc && old.doc.vertices) {
      const d = old.doc;
      Object.assign(pj.floors[0], { vertices: d.vertices, walls: d.walls, rooms: d.rooms, openings: d.openings || {}, stairs: d.stairs || {}, furniture: d.furniture || {}, nextId: d.nextId });
      if (d.settings) pj.settings = d.settings;
      rec = { project: pj, view: old.view };
    } else rec = { project: pj };
  }
  await openProjectRecord(rec, imgRec);
  if (!storageOK) flash('This browser is blocking storage, so work won\'t be saved automatically. Use “Save a backup file”.');
  setTool('select');
  resize();
  if (!rec.view) fitView();
  saveNow();
}
boot();
