// The 3D view: builds a scene from one floor of the 2D plan.
// Plan x → 3D x, plan y → 3D z, height → 3D y. Units stay in inches.
import * as THREE from '../vendor/three.module.min.js';
import { OrbitControls } from '../vendor/OrbitControls.js';
import * as M from './model.js';
import * as Q from './measure.js';
import { shade } from './furniture.js';

const WALL = '#f1eee8', CAP = '#5c6169', FLOOR = '#e6e0d4', CEIL = '#fbfaf7';
const EYE = 64, RADIUS = 9;

export class View3D {
  constructor(container) {
    this.el = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#e9edf2');
    this.camera = new THREE.PerspectiveCamera(50, 1, 2, 200000);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.screenSpacePanning = true;

    this.scene.add(new THREE.HemisphereLight('#ffffff', '#b9b2a6', 1.6));
    this.sun = new THREE.DirectionalLight('#ffffff', 1.5);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0003;
    this.sun.shadow.normalBias = 1.5;
    this.scene.add(this.sun, this.sun.target);

    this.group = new THREE.Group();
    this.scene.add(this.group);
    this.texCache = {};
    this.mode = 'orbit';
    this.walls = 'full';
    this.ceiling = false;
    this.keys = new Set();
    this.walk = { yaw: 0, pitch: 0, pos: new THREE.Vector3(), move: { f: 0, s: 0, turn: 0 } };
    this.running = false;
    this.framed = null;

    new ResizeObserver(() => this.resize()).observe(container);
    this.bindWalk();
  }

  resize() {
    const r = this.el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.renderer.setSize(r.width, r.height, false);
    this.renderer.domElement.style.width = r.width + 'px';
    this.renderer.domElement.style.height = r.height + 'px';
    this.camera.aspect = r.width / r.height;
    this.camera.updateProjectionMatrix();
  }

  show(data) {
    this.el.hidden = false;
    this.resize();
    this.build(data);
    if (this.framed !== data.floor.id) { this.frame(); this.framed = data.floor.id; }
    if (!this.running) { this.running = true; this.last = performance.now(); this.loop(); }
  }
  hide() {
    this.el.hidden = true;
    this.running = false;
    this.keys.clear();
  }

  loop() {
    if (!this.running) return;
    requestAnimationFrame(() => this.loop());
    const now = performance.now(), dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    if (this.mode === 'walk') this.stepWalk(dt); else this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  // ------------------------------------------------------------ scene
  clear() {
    this.group.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => { if (!m.userData.keep) m.dispose(); });
    });
    this.group.clear();
  }

  build(data) {
    this.data = data;
    this.clear();
    const { floor, G } = data;
    const ceil = floor.ceiling || 96;
    const H = this.walls === 'full' ? ceil : this.walls === 'low' ? Math.min(36, ceil) : 2;
    this.wallH = H;
    const g = this.group;
    const mat = c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.92, metalness: 0 });

    // ground
    const b = this.bounds = planBounds(floor) || { minX: -120, minY: -120, maxX: 120, maxY: 120 };
    const cx = (b.minX + b.maxX) / 2, cz = (b.minY + b.maxY) / 2, R = Math.max(b.maxX - b.minX, b.maxY - b.minY, 120);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(R * 6, R * 6), mat('#dfe3e8'));
    ground.rotation.x = -Math.PI / 2; ground.position.set(cx, -0.6, cz); ground.receiveShadow = true;
    g.add(ground);

    // floors
    for (const r of Object.values(floor.rooms)) {
      const inner = Q.roomInterior(floor, r);
      if (inner.pts.length < 3) continue;
      const fl = r.floor && r.floor.type !== 'none' ? r.floor : null;
      const m = new THREE.MeshStandardMaterial({ color: fl ? '#ffffff' : FLOOR, roughness: 0.85, side: THREE.DoubleSide });
      if (fl) m.map = this.floorTexture(fl);
      const outer = M.roomPoints(floor, r);
      const mesh = flatShape(outer, m);
      mesh.position.y = 0.05;
      mesh.receiveShadow = true;
      g.add(mesh);
      if (this.ceiling && this.walls === 'full') {
        const c = flatShape(outer, new THREE.MeshStandardMaterial({ color: CEIL, roughness: 1, side: THREE.DoubleSide }));
        c.position.y = ceil;
        g.add(c);
      }
    }

    // walls with holes for doors and windows
    const wallMat = [mat(this.walls === 'full' ? WALL : CAP), mat(WALL)];
    const byWall = {};
    for (const o of Object.values(floor.openings)) (byWall[o.wall] ||= []).push(o);
    for (const w of Object.values(floor.walls)) {
      const A = floor.vertices[w.a], B = floor.vertices[w.b];
      const L = Math.hypot(B.x - A.x, B.y - A.y);
      if (L < 0.01) continue;
      const d = { x: (B.x - A.x) / L, y: (B.y - A.y) / L };
      const poly = G.polys[w.id];
      const holes = (byWall[w.id] || []).map(o => {
        const og = M.openingGeom(floor, o);
        const z0 = o.type === 'window' ? o.sill : 0;
        return { s0: og.s - og.width / 2, s1: og.s + og.width / 2, z0, z1: z0 + o.height, o, og };
      }).sort((p, q) => p.s0 - q.s0);
      let s = -Infinity;
      for (const h of holes) {
        if (h.s0 > s) this.prism(clipSlab(poly, A, d, s, h.s0), 0, H, wallMat);
        if (h.z0 > 0) this.prism(clipSlab(poly, A, d, h.s0, h.s1), 0, Math.min(h.z0, H), wallMat);
        if (h.z1 < H) this.prism(clipSlab(poly, A, d, h.s0, h.s1), Math.max(h.z1, 0), H, wallMat);
        s = Math.max(s, h.s1);
        this.addOpeningFill(h, H);
      }
      this.prism(clipSlab(poly, A, d, s, Infinity), 0, H, wallMat);
    }

    // wall paint on the inside faces of rooms
    for (const r of Object.values(floor.rooms)) {
      if (!r.wallColor) continue;
      const inner = Q.roomInterior(floor, r);
      const sign = signedArea(inner.pts) > 0 ? 1 : -1;
      const paint = new THREE.MeshStandardMaterial({ color: r.wallColor, roughness: 0.95, side: THREE.DoubleSide });
      inner.edges.forEach((e, i) => {
        const w = M.findWall(floor, r.verts[i], r.verts[(i + 1) % r.verts.length]);
        if (!w) return;
        const len = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);
        if (len < 0.5) return;
        const u = { x: (e.b.x - e.a.x) / len, y: (e.b.y - e.a.y) / len };
        const inward = { x: -u.y * sign, y: u.x * sign };
        const holes = (byWall[w.id] || []).map(o => {
          const og = M.openingGeom(floor, o);
          const t = (og.c.x - e.a.x) * u.x + (og.c.y - e.a.y) * u.y;
          const z0 = o.type === 'window' ? o.sill : 0;
          return { t0: t - og.width / 2, t1: t + og.width / 2, z0, z1: z0 + o.height };
        }).sort((p, q) => p.t0 - q.t0);
        const panel = (t0, t1, z0, z1) => {
          t0 = Math.max(0, t0); t1 = Math.min(len, t1); z1 = Math.min(z1, H);
          if (t1 - t0 < 0.1 || z1 - z0 < 0.1) return;
          const off = 0.25;
          const p0 = { x: e.a.x + u.x * t0 + inward.x * off, y: e.a.y + u.y * t0 + inward.y * off };
          const p1 = { x: e.a.x + u.x * t1 + inward.x * off, y: e.a.y + u.y * t1 + inward.y * off };
          g.add(quad(p0, p1, z0, z1, paint));
        };
        let t = 0;
        for (const h of holes) {
          if (h.t0 > t) panel(t, h.t0, 0, H);
          if (h.z0 > 0) panel(h.t0, h.t1, 0, h.z0);
          panel(h.t0, h.t1, h.z1, H);
          t = Math.max(t, h.t1);
        }
        panel(t, len, 0, H);
      });
    }

    // stairs
    for (const st of Object.values(floor.stairs)) {
      const sg = M.stairGeom(st);
      const rise = ceil / (st.steps + 1), tread = st.length / st.steps;
      const m = mat('#c9b291');
      for (let k = 0; k < st.steps; k++) {
        const box = new THREE.Mesh(new THREE.BoxGeometry(tread, rise * (k + 1), st.width), m);
        const c = sg.at(-st.length / 2 + tread * (k + 0.5), 0);
        box.position.set(c.x, (rise * (k + 1)) / 2, c.y);
        box.rotation.y = -st.angle;
        box.castShadow = box.receiveShadow = true;
        g.add(box);
      }
    }

    // furniture
    for (const f of Object.values(floor.furniture)) g.add(furniture3D(f));

    // light & shadows sized to the plan
    this.sun.position.set(cx - R * 0.6, R * 1.6 + ceil, cz + R * 0.9);
    this.sun.target.position.set(cx, 0, cz);
    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -R * 1.1; sc.right = sc.top = R * 1.1; sc.near = 10; sc.far = R * 6 + ceil * 4;
    sc.updateProjectionMatrix();
  }

  prism(pts, z0, z1, material) {
    pts = dedupe(pts);
    if (pts.length < 3 || z1 - z0 < 0.05 || Math.abs(signedArea(pts)) < 0.01) return;
    const shape = new THREE.Shape(pts.map(p => new THREE.Vector2(p.x, p.y)));
    const geo = new THREE.ExtrudeGeometry(shape, { depth: z1 - z0, bevelEnabled: false });
    const mesh = new THREE.Mesh(geo, material);
    mesh.rotation.x = Math.PI / 2;
    mesh.position.y = z1;
    mesh.castShadow = mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  addOpeningFill(h, H) {
    const { o, og } = h;
    if (o.type === 'window') {
      const z0 = h.z0, z1 = Math.min(h.z1, H);
      if (z1 <= z0) return;
      const glass = new THREE.MeshStandardMaterial({ color: '#bcd6ec', transparent: true, opacity: 0.35, roughness: 0.1, metalness: 0.1, side: THREE.DoubleSide });
      this.group.add(quad(og.p1, og.p2, z0, z1, glass));
      const sill = new THREE.Mesh(new THREE.BoxGeometry(og.width + 2, 1, og.h * 2 + 2), new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.7 }));
      sill.position.set(og.c.x, z0 - 0.5, og.c.y);
      sill.rotation.y = -Math.atan2(og.d.y, og.d.x);
      if (z0 > 0.5) this.group.add(sill);
    } else if (o.type === 'door') {
      const side = o.swingSide || 1;
      const hinge = o.hingeEnd ? og.p2 : og.p1, free = o.hingeEnd ? og.p1 : og.p2;
      const hx = hinge.x + og.n.x * side * og.h, hy = hinge.y + og.n.y * side * og.h;
      const closedDir = Math.atan2(free.y - hinge.y, free.x - hinge.x);
      const openDir = Math.atan2(og.n.y * side, og.n.x * side);
      let delta = openDir - closedDir;
      while (delta > Math.PI) delta -= 2 * Math.PI;
      while (delta < -Math.PI) delta += 2 * Math.PI;
      const a = closedDir + delta * 0.8; // mostly open
      const hgt = Math.min(o.height, this.wallH);
      const leaf = new THREE.Mesh(new THREE.BoxGeometry(og.width, hgt, 1.6), new THREE.MeshStandardMaterial({ color: '#d8c7a8', roughness: 0.7 }));
      leaf.geometry.translate(og.width / 2, hgt / 2, 0);
      leaf.position.set(hx, 0, hy);
      leaf.rotation.y = -a;
      leaf.castShadow = true;
      this.group.add(leaf);
    }
  }

  floorTexture(fl) {
    const key = `${fl.type}|${fl.color}|${fl.angle || 0}`;
    if (this.texCache[key]) return this.texCache[key];
    const N = 512, world = 48; // texture covers 48" × 48"
    const c = document.createElement('canvas'); c.width = c.height = N;
    const x = c.getContext('2d');
    const k = N / world;
    x.fillStyle = fl.color; x.fillRect(0, 0, N, N);
    x.strokeStyle = shade(fl.color, -0.3); x.lineWidth = 1.5;
    x.beginPath();
    if (fl.type === 'wood') {
      for (let r = 0; r < world / 6; r++) {
        const y = r * 6 * k;
        x.moveTo(0, y); x.lineTo(N, y);
        const j = ((r * 19) % 48) * k;
        x.moveTo(j, y); x.lineTo(j, y + 6 * k);
        x.fillStyle = shade(fl.color, ((r * 37) % 7 - 3) * 0.02);
        x.fillRect(0, y + 1, N, 6 * k - 2);
      }
    } else if (fl.type === 'tile') {
      const checker = fl.color === '#e8e6e1';
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if (checker && (i + j) % 2) { x.fillStyle = '#3b3d41'; x.fillRect(i * 12 * k, j * 12 * k, 12 * k, 12 * k); }
      for (let i = 0; i <= 4; i++) { x.moveTo(i * 12 * k, 0); x.lineTo(i * 12 * k, N); x.moveTo(0, i * 12 * k); x.lineTo(N, i * 12 * k); }
    } else if (fl.type === 'stone') {
      for (let r = 0; r < 3; r++) {
        const y = r * 16 * k;
        x.moveTo(0, y); x.lineTo(N, y);
        for (let j = (r % 2) * 12; j < 48; j += 24) { x.moveTo(j * k, y); x.lineTo(j * k, y + 16 * k); }
      }
    } else if (fl.type === 'carpet') {
      const img = x.getImageData(0, 0, N, N);
      for (let i = 0; i < img.data.length; i += 4) { const n = (Math.random() - 0.5) * 18; img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n; }
      x.putImageData(img, 0, 0);
    }
    x.stroke();
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(1 / world, 1 / world);
    t.rotation = ((fl.angle || 0) * Math.PI) / 180;
    t.anisotropy = 4;
    this.texCache[key] = t;
    return t;
  }

  // ------------------------------------------------------------ camera
  frame() {
    const b = this.bounds;
    const cx = (b.minX + b.maxX) / 2, cz = (b.minY + b.maxY) / 2;
    const R = Math.max(b.maxX - b.minX, b.maxY - b.minY, 120);
    const ceil = this.data.floor.ceiling || 96;
    this.controls.target.set(cx, ceil * 0.25, cz);
    this.camera.position.set(cx - R * 0.35, R * 0.95 + ceil, cz + R * 1.05);
    this.camera.up.set(0, 1, 0);
    this.controls.update();
  }

  setWalls(v) { this.walls = v; if (this.data) this.build(this.data); }
  setCeiling(v) { this.ceiling = v; if (this.data) this.build(this.data); }

  setMode(m) {
    if (m === this.mode) return;
    this.mode = m;
    if (m === 'walk') {
      this.controls.enabled = false;
      // stand where the orbit was looking, facing the same way
      const t = this.controls.target;
      const dir = new THREE.Vector3().subVectors(t, this.camera.position);
      this.walk.yaw = Math.atan2(-dir.x, -dir.z);
      this.walk.pitch = 0;
      this.walk.pos.set(t.x, EYE, t.z);
      const spot = this.freeSpot(t.x, t.z);
      this.walk.pos.x = spot.x; this.walk.pos.z = spot.y;
      this.camera.fov = 70; this.camera.updateProjectionMatrix();
      this.applyWalkCamera();
    } else {
      this.controls.enabled = true;
      this.camera.fov = 50; this.camera.updateProjectionMatrix();
      this.camera.rotation.order = 'XYZ';
      this.frame();
    }
  }

  applyWalkCamera() {
    this.camera.position.copy(this.walk.pos);
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.set(this.walk.pitch, this.walk.yaw, 0);
  }

  bindWalk() {
    const el = this.renderer.domElement;
    let drag = null;
    el.addEventListener('pointerdown', e => {
      if (this.mode !== 'walk') return;
      drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      const k = e.pointerType === 'mouse' ? 0.005 : 0.008;
      this.walk.yaw -= (e.clientX - drag.x) * k;
      this.walk.pitch = Math.max(-1.2, Math.min(1.2, this.walk.pitch - (e.clientY - drag.y) * k));
      drag.x = e.clientX; drag.y = e.clientY;
    });
    const end = () => (drag = null);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    window.addEventListener('keydown', e => {
      if (!this.running || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      const k = e.key.toLowerCase();
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'].includes(k)) {
        this.keys.add(k);
        if (this.mode === 'walk' && k.startsWith('arrow')) e.preventDefault();
      }
    });
    window.addEventListener('keyup', e => this.keys.delete(e.key.toLowerCase()));
    window.addEventListener('blur', () => this.keys.clear());
  }

  stepWalk(dt) {
    const K = this.keys;
    let f = this.walk.move.f, s = this.walk.move.s;
    if (K.has('w') || K.has('arrowup')) f += 1;
    if (K.has('s') || K.has('arrowdown')) f -= 1;
    if (K.has('a')) s -= 1;
    if (K.has('d')) s += 1;
    let turn = 0;
    if (K.has('arrowleft')) turn += 1;
    if (K.has('arrowright')) turn -= 1;
    this.walk.yaw += (turn + this.walk.move.turn) * dt * 1.8;
    const speed = (K.has('shift') ? 110 : 55) * dt;
    if (f || s) {
      const yaw = this.walk.yaw;
      const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
      const rx = Math.cos(yaw), rz = -Math.sin(yaw);
      const len = Math.hypot(f, s) || 1;
      const dx = ((fx * f + rx * s) / len) * speed, dz = ((fz * f + rz * s) / len) * speed;
      const p = this.walk.pos;
      if (!this.blocked(p.x + dx, p.z + dz)) { p.x += dx; p.z += dz; }
      else if (!this.blocked(p.x + dx, p.z)) p.x += dx;
      else if (!this.blocked(p.x, p.z + dz)) p.z += dz;
    }
    this.applyWalkCamera();
  }

  /** Would standing at (x, z) put you inside a wall? Doorways and openings let you through. */
  blocked(x, z) {
    if (this.walls !== 'full' || !this.data) return false;
    const floor = this.data.floor;
    for (const w of Object.values(floor.walls)) {
      const A = floor.vertices[w.a], B = floor.vertices[w.b];
      const abx = B.x - A.x, aby = B.y - A.y, L2 = abx * abx + aby * aby;
      if (!L2) continue;
      let t = ((x - A.x) * abx + (z - A.y) * aby) / L2;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(x - (A.x + abx * t), z - (A.y + aby * t));
      if (d > w.thickness / 2 + RADIUS) continue;
      const s = t * Math.sqrt(L2);
      const through = Object.values(floor.openings).some(o => {
        if (o.wall !== w.id || o.type === 'window') return false;
        const og = M.openingGeom(floor, o);
        return Math.abs(s - og.s) < og.width / 2 - 4;
      });
      if (!through) return true;
    }
    return false;
  }

  freeSpot(x, z) {
    if (!this.blocked(x, z)) return { x, y: z };
    for (const r of Object.values(this.data.floor.rooms)) {
      const inner = Q.roomInterior(this.data.floor, r);
      const c = inner.pts.reduce((a, p) => ({ x: a.x + p.x / inner.pts.length, y: a.y + p.y / inner.pts.length }), { x: 0, y: 0 });
      if (!this.blocked(c.x, c.y)) return c;
    }
    return { x, y: z };
  }
}

// ------------------------------------------------------------ helpers
function planBounds(floor) {
  const pts = [...Object.values(floor.vertices)];
  for (const f of Object.values(floor.furniture)) pts.push(...M.furnGeom(f).corners);
  for (const st of Object.values(floor.stairs)) pts.push(...M.stairGeom(st).corners);
  if (!pts.length) return null;
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

function signedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p.x * q.y - q.x * p.y; }
  return a / 2;
}
function dedupe(pts) {
  const out = [];
  for (const p of pts) if (!out.length || Math.hypot(p.x - out[out.length - 1].x, p.y - out[out.length - 1].y) > 0.01) out.push(p);
  while (out.length > 1 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) < 0.01) out.pop();
  return out;
}

/** Keep the part of a polygon between s0 and s1, measured along direction d from point A. */
function clipSlab(poly, A, d, s0, s1) {
  const S = p => (p.x - A.x) * d.x + (p.y - A.y) * d.y;
  const clip = (pts, keep, edgeAt) => {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      const kp = keep(S(p)), kq = keep(S(q));
      if (kp) out.push(p);
      if (kp !== kq) {
        const sp = S(p), sq = S(q), t = (edgeAt - sp) / (sq - sp);
        out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      }
    }
    return out;
  };
  let pts = poly;
  if (isFinite(s0)) pts = clip(pts, v => v >= s0, s0);
  if (isFinite(s1)) pts = clip(pts, v => v <= s1, s1);
  return pts;
}

function flatShape(pts, material) {
  const shape = new THREE.Shape(pts.map(p => new THREE.Vector2(p.x, p.y)));
  const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), material);
  mesh.rotation.x = Math.PI / 2;
  return mesh;
}

function quad(p0, p1, z0, z1, material) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([
    p0.x, z0, p0.y, p1.x, z0, p1.y, p1.x, z1, p1.y,
    p0.x, z0, p0.y, p1.x, z1, p1.y, p0.x, z1, p0.y,
  ], 3));
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, material);
  m.receiveShadow = true;
  return m;
}

const ROUND = new Set(['roundtable', 'lamp', 'plant', 'firepit', 'pedestal', 'ochair']);

/** Simple 3D stand-ins: boxes (or cylinders for round things) using each piece's size and height. */
function furniture3D(f) {
  const grp = new THREE.Group();
  const mat = c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.8 });
  const base = f.color || '#cfd4da';
  const h = Math.max(f.h || 1, 0.5);
  const add = (geo, color, x, y, z) => {
    const m = new THREE.Mesh(geo, mat(color));
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    grp.add(m);
  };
  if (ROUND.has(f.shape)) {
    add(new THREE.CylinderGeometry(f.w / 2, f.w / 2, h, 32), base, 0, h / 2, 0);
    grp.children[0].scale.z = f.d / f.w;
  } else if (f.shape === 'sofa' || f.shape === 'chair') {
    const seat = h * 0.5, back = Math.min(f.d * 0.25, 10), arm = f.shape === 'sofa' ? Math.min(f.w * 0.12, 8) : 0;
    add(new THREE.BoxGeometry(f.w, seat, f.d), base, 0, seat / 2, 0);
    add(new THREE.BoxGeometry(f.w, h, back), shade(base, -0.08), 0, h / 2, -f.d / 2 + back / 2);
    if (arm) for (const sx of [-1, 1]) add(new THREE.BoxGeometry(arm, h * 0.68, f.d), shade(base, -0.08), sx * (f.w / 2 - arm / 2), (h * 0.68) / 2, 0);
  } else if (f.shape === 'bed') {
    add(new THREE.BoxGeometry(f.w, h * 0.85, f.d), base, 0, (h * 0.85) / 2, 0);
    add(new THREE.BoxGeometry(f.w, h * 1.6, 3), '#8a6142', 0, (h * 1.6) / 2, -f.d / 2 + 1.5);
    add(new THREE.BoxGeometry(f.w - 8, 5, 12), '#ffffff', 0, h * 0.85 + 2.5, -f.d / 2 + 11);
  } else if (['table', 'desk', 'island'].includes(f.shape) && h > 20) {
    add(new THREE.BoxGeometry(f.w, 1.5, f.d), base, 0, h - 0.75, 0);
    const lg = 2;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(new THREE.BoxGeometry(lg, h - 1.5, lg), shade(base, -0.2), sx * (f.w / 2 - 3), (h - 1.5) / 2, sz * (f.d / 2 - 3));
  } else {
    add(new THREE.BoxGeometry(f.w, h, f.d), base, 0, h / 2, 0);
  }
  grp.position.set(f.x, f.mount || 0, f.y);
  grp.rotation.y = -f.angle;
  return grp;
}
