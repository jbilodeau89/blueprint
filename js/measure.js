// Measurements derived from the plan: inside faces, outside faces, room areas and dimensions.
import * as M from './model.js';
import { dist, sub, add, mul, norm, perp, dot, cross, lineIntersect, polygonArea } from './geom.js';

const PARALLEL = 0.0087; // ~0.5°

/** Offset a closed polygon. `amountFor(i)` gives the offset of edge i; positive = outward. */
export function offsetPolygon(pts, amountFor) {
  const n = pts.length;
  const sign = polygonArea(pts) > 0 ? 1 : -1; // >0: interior is to the left of each edge
  const lines = pts.map((A, i) => {
    const B = pts[(i + 1) % n];
    const d = norm(sub(B, A));
    const out = mul(perp(d), -sign);
    return { p: add(A, mul(out, amountFor(i))), d, A, out, k: amountFor(i) };
  });
  return pts.map((P, i) => {
    const prev = lines[(i - 1 + n) % n], cur = lines[i];
    const X = Math.abs(cross(prev.d, cur.d)) < PARALLEL ? null : lineIntersect(prev.p, prev.d, cur.p, cur.d);
    if (!X || dist(X, P) > 8 * Math.max(Math.abs(prev.k), Math.abs(cur.k), 1)) return add(P, mul(cur.out, cur.k));
    return X;
  });
}

/** The inside outline of a room (wall faces), one edge per room edge. */
export function roomInterior(doc, room) {
  const pts = M.roomPoints(doc, room);
  const n = pts.length;
  const half = i => {
    const w = M.findWall(doc, room.verts[i], room.verts[(i + 1) % n]);
    return w ? w.thickness / 2 : 0;
  };
  const inner = offsetPolygon(pts, i => -half(i));
  const edges = inner.map((a, i) => ({ i, a, b: inner[(i + 1) % n] }));
  return { pts: inner, edges, area: Math.abs(polygonArea(inner)) };
}

/** Join consecutive edges that run in a straight line (e.g. a wall split where a partition meets it). */
export function mergeStraight(edges, closed = true) {
  if (edges.length < 2) return edges.map(e => ({ ...e }));
  const same = (e, f) => {
    const d1 = norm(sub(e.b, e.a)), d2 = norm(sub(f.b, f.a));
    return Math.abs(cross(d1, d2)) < PARALLEL && dot(d1, d2) > 0 && dist(e.b, f.a) < 0.5;
  };
  const out = [];
  let start = 0;
  if (closed) {
    // begin at an edge that does not continue the previous one, so runs are not cut in half
    const k = edges.findIndex((e, i) => !same(edges[(i - 1 + edges.length) % edges.length], e));
    if (k < 0) return [{ ...edges[0], b: edges[0].a }];
    start = k;
  }
  for (let j = 0; j < edges.length; j++) {
    const e = edges[(start + j) % edges.length];
    const last = out[out.length - 1];
    if (last && same(last, e)) last.b = e.b;
    else out.push({ ...e });
  }
  return out;
}

/** Room size along its main direction (longest inside wall): {w, d}. */
export function roomDims(interior) {
  const runs = mergeStraight(interior.edges);
  let best = runs[0];
  for (const r of runs) if (dist(r.a, r.b) > dist(best.a, best.b)) best = r;
  const u = norm(sub(best.b, best.a)), v = perp(u);
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
  for (const p of interior.pts) {
    const a = dot(p, u), b = dot(p, v);
    a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b);
  }
  return { w: a1 - a0, d: b1 - b0, u };
}

/**
 * Outside lengths: walls that belong to exactly one room, joined into straight runs across the house,
 * measured along their outer face. `faces` comes from the wall drawing (face segments per wall).
 */
export function exteriorRuns(doc, faces) {
  const owner = {};
  for (const r of Object.values(doc.rooms)) {
    const pts = M.roomPoints(doc, r);
    const sign = polygonArea(pts) > 0 ? 1 : -1;
    const n = r.verts.length;
    for (let i = 0; i < n; i++) {
      const w = M.findWall(doc, r.verts[i], r.verts[(i + 1) % n]);
      if (!w) continue;
      (owner[w.id] ||= []).push({ r, outward: mul(perp(norm(sub(pts[(i + 1) % n], pts[i]))), -sign) });
    }
  }
  const ext = [];
  for (const w of Object.values(doc.walls)) {
    const o = owner[w.id];
    if (!o || o.length !== 1) continue;
    const A = doc.vertices[w.a], B = doc.vertices[w.b];
    const wn = perp(norm(sub(B, A)));
    const face = dot(wn, o[0].outward) > 0 ? faces[w.id].plus : faces[w.id].minus;
    ext.push({ w, out: o[0].outward, d: norm(sub(B, A)), face });
  }
  // group straight neighbours
  const parent = ext.map((_, i) => i);
  const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const byVertex = {};
  ext.forEach((e, i) => { (byVertex[e.w.a] ||= []).push(i); (byVertex[e.w.b] ||= []).push(i); });
  for (const list of Object.values(byVertex)) {
    for (let x = 0; x < list.length; x++) for (let y = x + 1; y < list.length; y++) {
      const e = ext[list[x]], f = ext[list[y]];
      if (Math.abs(cross(e.d, f.d)) < PARALLEL && dot(e.out, f.out) > 0) parent[find(list[x])] = find(list[y]);
    }
  }
  const groups = {};
  ext.forEach((e, i) => (groups[find(i)] ||= []).push(e));
  return Object.values(groups).map(g => {
    const u = g[0].d;
    let lo = Infinity, hi = -Infinity, pLo, pHi;
    for (const e of g) for (const p of e.face) {
      const t = dot(p, u);
      if (t < lo) { lo = t; pLo = p; }
      if (t > hi) { hi = t; pHi = p; }
    }
    return { a: pLo, b: pHi, out: g[0].out, length: hi - lo };
  });
}

export function totalArea(doc) {
  let sum = 0;
  for (const r of Object.values(doc.rooms)) sum += roomInterior(doc, r).area;
  return sum;
}

/** Inside length of edge i of a room. */
export function insideEdgeLength(doc, room, i) {
  const e = roomInterior(doc, room).edges[i];
  return dist(e.a, e.b);
}
