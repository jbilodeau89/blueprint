// Furniture catalog and top-down drawings.
// Every drawing works in the item's own inches: x runs along its width (-w/2..w/2),
// y along its depth (-d/2 = back, the side that usually goes against a wall; +d/2 = front).

export const CATEGORIES = [
  { key: 'living', name: 'Living' },
  { key: 'bedroom', name: 'Bedroom' },
  { key: 'kitchen', name: 'Kitchen' },
  { key: 'bath', name: 'Bath' },
  { key: 'dining', name: 'Dining' },
  { key: 'office', name: 'Office' },
  { key: 'outdoor', name: 'Outdoor' },
];

const FABRIC = '#c9d0da', WOOD = '#d9c4a3', DARKWOOD = '#a7835d', LINEN = '#ece6da', WHITE = '#ffffff',
  STEEL = '#e2e5e9', GREEN = '#c9d6bf', BLACK = '#4a4d52', RUG = '#e4d8c6';

// [key, name, category, width, depth, height, shape, color, extra]
const RAW = [
  ['sofa', 'Sofa', 'living', 84, 36, 34, 'sofa', FABRIC],
  ['sectional', 'Sectional sofa', 'living', 108, 84, 34, 'sectional', FABRIC],
  ['loveseat', 'Loveseat', 'living', 60, 35, 34, 'sofa', FABRIC],
  ['armchair', 'Armchair', 'living', 33, 34, 36, 'sofa', FABRIC],
  ['recliner', 'Recliner', 'living', 36, 38, 40, 'sofa', FABRIC],
  ['coffee', 'Coffee table', 'living', 48, 24, 18, 'table', WOOD],
  ['side', 'Side table', 'living', 20, 20, 24, 'table', WOOD],
  ['tvstand', 'TV stand', 'living', 60, 18, 24, 'cabinet', DARKWOOD],
  ['tv', 'TV (wall)', 'living', 55, 4, 32, 'tv', BLACK],
  ['bookcase', 'Bookcase', 'living', 36, 12, 72, 'shelf', DARKWOOD],
  ['upright', 'Upright piano', 'living', 58, 25, 50, 'piano', BLACK],
  ['grand', 'Grand piano', 'living', 60, 70, 40, 'grand', BLACK],
  ['woodstove', 'Wood stove', 'living', 26, 24, 32, 'woodstove', BLACK],
  ['lamp', 'Floor lamp', 'living', 16, 16, 64, 'lamp', LINEN],
  ['plant', 'Plant', 'living', 18, 18, 36, 'plant', GREEN],
  ['rug58', "Rug 5' × 8'", 'living', 96, 60, 0.5, 'rug', RUG],
  ['rug812', "Rug 8' × 10'", 'living', 120, 96, 0.5, 'rug', RUG],

  ['twin', 'Twin bed', 'bedroom', 39, 75, 24, 'bed', LINEN, { pillows: 1 }],
  ['full', 'Full bed', 'bedroom', 54, 75, 24, 'bed', LINEN, { pillows: 2 }],
  ['queen', 'Queen bed', 'bedroom', 60, 80, 24, 'bed', LINEN, { pillows: 2 }],
  ['king', 'King bed', 'bedroom', 76, 80, 24, 'bed', LINEN, { pillows: 2 }],
  ['crib', 'Crib', 'bedroom', 30, 54, 36, 'crib', WOOD],
  ['nightstand', 'Nightstand', 'bedroom', 22, 18, 26, 'cabinet', WOOD],
  ['dresser', 'Dresser', 'bedroom', 60, 20, 32, 'dresser', WOOD],
  ['chest', 'Tall chest', 'bedroom', 36, 20, 50, 'dresser', WOOD],
  ['wardrobe', 'Wardrobe', 'bedroom', 40, 24, 72, 'wardrobe', DARKWOOD],

  ['base24', 'Base cabinet 24"', 'kitchen', 24, 24, 36, 'counter', WOOD],
  ['base36', 'Base cabinet 36"', 'kitchen', 36, 24, 36, 'counter', WOOD],
  ['ksink', 'Sink cabinet', 'kitchen', 36, 24, 36, 'ksink', WOOD],
  ['range', 'Range / stove', 'kitchen', 30, 26, 36, 'range', STEEL],
  ['fridge', 'Refrigerator', 'kitchen', 36, 30, 70, 'fridge', STEEL],
  ['dishwasher', 'Dishwasher', 'kitchen', 24, 24, 34, 'dishwasher', STEEL],
  ['island', 'Kitchen island', 'kitchen', 72, 36, 36, 'island', WOOD],
  ['upper', 'Wall cabinet', 'kitchen', 30, 12, 30, 'cabinet', WOOD, { mount: 54 }],

  ['toilet', 'Toilet', 'bath', 20, 28, 30, 'toilet', WHITE],
  ['tub', 'Bathtub', 'bath', 60, 30, 20, 'tub', WHITE],
  ['clawfoot', 'Clawfoot tub', 'bath', 66, 30, 24, 'clawfoot', WHITE],
  ['shower', 'Shower 36"', 'bath', 36, 36, 80, 'shower', WHITE],
  ['vanity', 'Vanity', 'bath', 36, 21, 34, 'vanity', WOOD],
  ['pedestal', 'Pedestal sink', 'bath', 22, 18, 34, 'pedestal', WHITE],
  ['washer', 'Washer', 'bath', 27, 30, 39, 'washer', WHITE],
  ['dryer', 'Dryer', 'bath', 27, 30, 39, 'washer', WHITE],

  ['dine4', 'Dining table (4)', 'dining', 48, 36, 30, 'table', WOOD],
  ['dine6', 'Dining table (6)', 'dining', 72, 40, 30, 'table', WOOD],
  ['dine8', 'Dining table (8)', 'dining', 96, 42, 30, 'table', WOOD],
  ['round', 'Round table', 'dining', 48, 48, 30, 'roundtable', WOOD],
  ['chair', 'Dining chair', 'dining', 18, 20, 36, 'chair', WOOD],
  ['buffet', 'Buffet / sideboard', 'dining', 60, 18, 34, 'dresser', DARKWOOD],
  ['hutch', 'China hutch', 'dining', 48, 18, 78, 'wardrobe', DARKWOOD],

  ['desk', 'Desk', 'office', 60, 30, 30, 'desk', WOOD],
  ['ldesk', 'L-shaped desk', 'office', 60, 60, 30, 'ldesk', WOOD],
  ['ochair', 'Office chair', 'office', 26, 26, 40, 'ochair', BLACK],
  ['filing', 'File cabinet', 'office', 15, 28, 28, 'dresser', STEEL],
  ['oshelf', 'Bookshelf', 'office', 30, 12, 72, 'shelf', DARKWOOD],

  ['patiotable', 'Patio table', 'outdoor', 42, 42, 29, 'roundtable', '#d7d2c8'],
  ['patiochair', 'Patio chair', 'outdoor', 24, 26, 34, 'chair', '#d7d2c8'],
  ['lounger', 'Lounge chair', 'outdoor', 28, 76, 14, 'lounger', '#d7d2c8'],
  ['grill', 'Grill', 'outdoor', 50, 24, 45, 'grill', BLACK],
  ['bench', 'Bench', 'outdoor', 48, 18, 18, 'bench', WOOD],
  ['planter', 'Planter', 'outdoor', 24, 24, 24, 'plant', GREEN],
  ['firepit', 'Fire pit', 'outdoor', 36, 36, 14, 'firepit', '#b8aa98'],
];

export const CATALOG = RAW.map(([key, name, category, w, d, h, shape, color, extra]) => ({ key, name, category, w, d, h, shape, color, ...(extra || {}) }));
export const CATALOG_BY_KEY = Object.fromEntries(CATALOG.map(c => [c.key, c]));

/** Furniture you can walk on or set things on top of (doesn't count as overlapping). */
export const isFlat = item => item.shape === 'rug';

// ---------------------------------------------------------------- colors
export function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const f = v => Math.max(0, Math.min(255, Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt)));
  r = f(r); g = f(g); b = f(b);
  return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}

// ---------------------------------------------------------------- drawing
/**
 * Draw an item at the origin in its own inches. ctx must already be translated, rotated and scaled.
 * `px` is the size of one screen pixel in inches (for line widths).
 */
export function drawFurniture(ctx, item, px, opts = {}) {
  const { w, d } = item;
  const base = item.color || '#d0d4da';
  const line = opts.stroke || shade(base, -0.45);
  const S = {
    ctx, px, w, d, base, line,
    fill: c => { ctx.fillStyle = c; ctx.fill(); },
    stroke: (wd = 1) => { ctx.lineWidth = wd * px; ctx.strokeStyle = line; ctx.stroke(); },
  };
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  (SHAPES[item.shape] || SHAPES.box)(S, item);
  if (opts.outline) {
    ctx.beginPath(); rr(ctx, -w / 2, -d / 2, w, d, 0);
    ctx.lineWidth = 2 * px; ctx.strokeStyle = opts.outline; ctx.setLineDash([5 * px, 3 * px]); ctx.stroke(); ctx.setLineDash([]);
  }
}

function rr(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function box(S, x, y, w, h, r, fill, lw = 1) {
  S.ctx.beginPath(); rr(S.ctx, x, y, w, h, r); S.fill(fill ?? S.base); S.stroke(lw);
}
function ell(S, cx, cy, rx, ry, fill, lw = 1) {
  S.ctx.beginPath(); S.ctx.ellipse(cx, cy, Math.max(rx, 0.1), Math.max(ry, 0.1), 0, 0, Math.PI * 2);
  if (fill !== null) S.fill(fill ?? S.base);
  S.stroke(lw);
}
function ln(S, x1, y1, x2, y2, lw = 1) {
  S.ctx.beginPath(); S.ctx.moveTo(x1, y1); S.ctx.lineTo(x2, y2); S.stroke(lw);
}

const SHAPES = {
  box(S, item) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 2);
    if (item.name && w / S.px > 50 && d / S.px > 16) {
      const c = S.ctx;
      c.save();
      c.scale(S.px, S.px);
      c.fillStyle = S.line; c.font = '500 11px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      let t = item.name;
      while (t.length > 3 && c.measureText(t).width > w / S.px - 8) t = t.slice(0, -2) + '…';
      c.fillText(t, 0, 0);
      c.restore();
    }
  },
  sofa(S) {
    const { w, d } = S;
    const back = Math.min(d * 0.28, 10), arm = Math.min(w * 0.14, 8);
    box(S, -w / 2, -d / 2, w, d, 4);
    box(S, -w / 2, -d / 2, w, back, 3, shade(S.base, -0.08));
    box(S, -w / 2, -d / 2, arm, d, 3, shade(S.base, -0.08));
    box(S, w / 2 - arm, -d / 2, arm, d, 3, shade(S.base, -0.08));
    const seatW = w - arm * 2, n = Math.max(1, Math.round(seatW / 28));
    for (let i = 1; i < n; i++) ln(S, -w / 2 + arm + (seatW * i) / n, -d / 2 + back, -w / 2 + arm + (seatW * i) / n, d / 2 - 2);
  },
  sectional(S) {
    const { w, d } = S;
    const back = 10, arm = 8, seatD = 36;
    const c = S.ctx;
    c.beginPath();
    c.moveTo(-w / 2, -d / 2); c.lineTo(w / 2, -d / 2); c.lineTo(w / 2, -d / 2 + seatD);
    c.lineTo(-w / 2 + seatD, -d / 2 + seatD); c.lineTo(-w / 2 + seatD, d / 2); c.lineTo(-w / 2, d / 2); c.closePath();
    S.fill(S.base); S.stroke();
    box(S, -w / 2, -d / 2, w, back, 3, shade(S.base, -0.08));
    box(S, -w / 2, -d / 2, back, d, 3, shade(S.base, -0.08));
    box(S, w / 2 - arm, -d / 2, arm, seatD, 3, shade(S.base, -0.08));
    box(S, -w / 2, d / 2 - arm, seatD, arm, 3, shade(S.base, -0.08));
    ln(S, -w / 2 + seatD, -d / 2 + back, -w / 2 + seatD, -d / 2 + seatD);
    ln(S, (-w / 2 + seatD + w / 2 - arm) / 2, -d / 2 + back, (-w / 2 + seatD + w / 2 - arm) / 2, -d / 2 + seatD);
  },
  table(S) { box(S, -S.w / 2, -S.d / 2, S.w, S.d, 2); box(S, -S.w / 2 + 2, -S.d / 2 + 2, S.w - 4, S.d - 4, 1, null); },
  roundtable(S) { ell(S, 0, 0, S.w / 2, S.d / 2); ell(S, 0, 0, S.w / 2 - 2, S.d / 2 - 2, null); },
  chair(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2 + 3, w, d - 3, 3);
    box(S, -w / 2, -d / 2, w, 4, 2, shade(S.base, -0.15));
  },
  cabinet(S) { box(S, -S.w / 2, -S.d / 2, S.w, S.d, 1); ln(S, -S.w / 2 + 1, S.d / 2 - 2, S.w / 2 - 1, S.d / 2 - 2); },
  tv(S) { box(S, -S.w / 2, -S.d / 2, S.w, S.d, 1); },
  shelf(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 1);
    const n = Math.max(2, Math.round(w / 6));
    for (let i = 1; i < n; i++) ln(S, -w / 2 + (w * i) / n, -d / 2 + 1.5, -w / 2 + (w * i) / n, d / 2 - 1.5, 0.6);
  },
  piano(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d * 0.62, 1);
    box(S, -w / 2 + 2, -d / 2 + d * 0.62, w - 4, d * 0.38, 1, WHITE);
    const keys = Math.round((w - 4) / 1.9);
    for (let i = 1; i < keys; i++) ln(S, -w / 2 + 2 + ((w - 4) * i) / keys, -d / 2 + d * 0.62, -w / 2 + 2 + ((w - 4) * i) / keys, d / 2, 0.4);
  },
  grand(S) {
    const { w, d } = S;
    const c = S.ctx, kb = 7;
    c.beginPath();
    c.moveTo(-w / 2, d / 2 - kb);
    c.lineTo(-w / 2, -d / 2 + 6);
    c.quadraticCurveTo(-w / 2, -d / 2, -w / 2 + 6, -d / 2);
    c.bezierCurveTo(-w / 2 + w * 0.35, -d / 2, -w / 2 + w * 0.2, -d / 2 + d * 0.55, w / 2, -d / 2 + d * 0.62);
    c.lineTo(w / 2, d / 2 - kb);
    c.closePath();
    S.fill(S.base); S.stroke();
    box(S, -w / 2 + 1, d / 2 - kb, w - 2, kb, 1, WHITE);
    const keys = Math.round((w - 2) / 1.9);
    for (let i = 1; i < keys; i++) ln(S, -w / 2 + 1 + ((w - 2) * i) / keys, d / 2 - kb, -w / 2 + 1 + ((w - 2) * i) / keys, d / 2, 0.4);
    box(S, -w * 0.18, d / 2 + 2, w * 0.36, 10, 2, S.base); // bench
  },
  woodstove(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 3);
    box(S, -w / 2 + 3, -d / 2 + 3, w - 6, d - 6, 2, shade(S.base, 0.12));
    ell(S, 0, -d / 2 + 7, 3.5, 3.5, shade(S.base, -0.2));
    ln(S, -w / 4, d / 2 - 5, w / 4, d / 2 - 5);
  },
  lamp(S) { ell(S, 0, 0, S.w / 2, S.d / 2, LINEN); ell(S, 0, 0, S.w / 5, S.d / 5, shade(LINEN, -0.25)); },
  plant(S) {
    const { w, d } = S;
    ell(S, 0, 0, w / 2, d / 2, shade(S.base, 0.15));
    const c = S.ctx;
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      c.beginPath(); c.ellipse(Math.cos(a) * w * 0.22, Math.sin(a) * d * 0.22, w * 0.2, d * 0.09, a, 0, Math.PI * 2);
      S.fill(S.base); S.stroke(0.7);
    }
  },
  rug(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 1, S.base, 0.8);
    S.ctx.save(); S.ctx.setLineDash([3, 2]);
    box(S, -w / 2 + 4, -d / 2 + 4, w - 8, d - 8, 1, null, 0.8);
    S.ctx.restore();
  },
  bed(S, item) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 2);
    box(S, -w / 2, -d / 2, w, 3, 1, shade(DARKWOOD, 0)); // headboard
    const n = item.pillows || (w > 45 ? 2 : 1), pw = (w - 8 - (n - 1) * 3) / n;
    for (let i = 0; i < n; i++) box(S, -w / 2 + 4 + i * (pw + 3), -d / 2 + 5, pw, 12, 4, WHITE);
    box(S, -w / 2 + 1, -d / 2 + d * 0.3, w - 2, d * 0.7 - 1, 2, shade(S.base, -0.1));
    ln(S, -w / 2 + 1, -d / 2 + d * 0.3 + 5, w / 2 - 1, -d / 2 + d * 0.3 + 5);
  },
  crib(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 1);
    box(S, -w / 2 + 2, -d / 2 + 2, w - 4, d - 4, 1, LINEN);
    for (let y = -d / 2 + 6; y < d / 2 - 2; y += 4) { ln(S, -w / 2, y, -w / 2 + 2, y, 0.5); ln(S, w / 2 - 2, y, w / 2, y, 0.5); }
  },
  dresser(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 1);
    ln(S, -w / 2 + 1, d / 2 - 2, w / 2 - 1, d / 2 - 2);
    const n = Math.max(1, Math.round(w / 20));
    for (let i = 1; i < n; i++) ln(S, -w / 2 + (w * i) / n, d / 2 - 2, -w / 2 + (w * i) / n, d / 2, 0.8);
  },
  wardrobe(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 1);
    ln(S, 0, -d / 2 + 2, 0, d / 2);
    ln(S, -w / 2 + 1, d / 2 - 2, w / 2 - 1, d / 2 - 2);
    ln(S, -w / 2 + 3, -d / 2 + d * 0.3, w / 2 - 3, -d / 2 + d * 0.3, 0.6); // hanging rod
  },
  counter(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 0.5, shade('#e9e6e0', 0));
    ln(S, -w / 2, d / 2 - 1.5, w / 2, d / 2 - 1.5, 0.8);
  },
  ksink(S) {
    const { w, d } = S;
    SHAPES.counter(S);
    box(S, -w / 2 + 3, -d / 2 + 4, w - 6, d - 9, 3, WHITE);
    if (w >= 30) ln(S, 0, -d / 2 + 4, 0, d / 2 - 5);
    ell(S, 0, -d / 2 + 2.5, 1.2, 1.2, STEEL, 0.7);
  },
  range(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 1);
    box(S, -w / 2, -d / 2, w, 4, 0.5, shade(S.base, -0.12));
    const r = Math.min(w, d) * 0.15;
    for (const [x, y] of [[-w / 4, -d / 2 + d * 0.38], [w / 4, -d / 2 + d * 0.38], [-w / 4, d / 2 - d * 0.28], [w / 4, d / 2 - d * 0.28]]) {
      ell(S, x, y, r, r, shade(S.base, -0.08)); ell(S, x, y, r * 0.45, r * 0.45, null, 0.6);
    }
  },
  fridge(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 1.5);
    ln(S, -w / 2 + 1, d / 2 - 3, w / 2 - 1, d / 2 - 3);
    ln(S, 0, d / 2 - 3, 0, d / 2);
  },
  dishwasher(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 1);
    ln(S, -w / 2 + 1, d / 2 - 3, w / 2 - 1, d / 2 - 3);
    ln(S, -w / 2 + 4, d / 2 - 1.5, w / 2 - 4, d / 2 - 1.5, 1.5);
  },
  island(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 1, '#e9e6e0');
    box(S, -w / 2 + 1.5, -d / 2 + 1.5, w - 3, d - 13, 0.5, S.base, 0.7);
  },
  toilet(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, 8, 2);
    ell(S, 0, -d / 2 + 8 + (d - 8) / 2 - 1, w * 0.4, (d - 8) / 2);
    ell(S, 0, -d / 2 + 8 + (d - 8) / 2, w * 0.27, (d - 8) / 2 - 4, shade(S.base, -0.04), 0.7);
  },
  tub(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 2);
    box(S, -w / 2 + 3, -d / 2 + 3, w - 6, d - 6, Math.min(d, w) * 0.3, shade(S.base, -0.04));
    ell(S, -w / 2 + 7, 0, 1.2, 1.2, STEEL, 0.7);
  },
  clawfoot(S) {
    const { w, d } = S;
    for (const [x, y] of [[-w / 2 + 6, -d / 2 + 2], [w / 2 - 6, -d / 2 + 2], [-w / 2 + 6, d / 2 - 2], [w / 2 - 6, d / 2 - 2]]) ell(S, x, y, 1.6, 1.6, DARKWOOD, 0.7);
    box(S, -w / 2, -d / 2, w, d, d / 2);
    box(S, -w / 2 + 3, -d / 2 + 3, w - 6, d - 6, d / 2 - 3, shade(S.base, -0.04));
    ell(S, -w / 2 + 9, 0, 1.2, 1.2, STEEL, 0.7);
  },
  shower(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 1);
    box(S, -w / 2 + 2, -d / 2 + 2, w - 4, d - 4, 1, shade(S.base, -0.04), 0.7);
    ln(S, -w / 2 + 2, -d / 2 + 2, w / 2 - 2, d / 2 - 2, 0.5); ln(S, w / 2 - 2, -d / 2 + 2, -w / 2 + 2, d / 2 - 2, 0.5);
    ell(S, 0, 0, 1.6, 1.6, STEEL, 0.7);
  },
  vanity(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 1);
    box(S, -w / 2 + 1, -d / 2 + 1, w - 2, d - 3, 0.5, '#efede8', 0.6);
    ell(S, 0, 1, Math.min(w * 0.3, 9), d * 0.28, WHITE);
  },
  pedestal(S) { ell(S, 0, 0, S.w / 2, S.d / 2); ell(S, 0, 1.5, S.w * 0.33, S.d * 0.28, shade(S.base, -0.04), 0.7); },
  washer(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 2);
    box(S, -w / 2, -d / 2, w, 5, 1, shade(S.base, -0.08));
    ell(S, 0, 3, w * 0.32, w * 0.32, shade(S.base, -0.04));
  },
  desk(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 1);
    box(S, w / 2 - 16, -d / 2 + 1.5, 14.5, d - 3, 0.5, null, 0.6);
  },
  ldesk(S) {
    const { w, d } = S;
    const c = S.ctx, k = 24;
    c.beginPath();
    c.moveTo(-w / 2, -d / 2); c.lineTo(w / 2, -d / 2); c.lineTo(w / 2, -d / 2 + k);
    c.lineTo(-w / 2 + k, -d / 2 + k); c.lineTo(-w / 2 + k, d / 2); c.lineTo(-w / 2, d / 2); c.closePath();
    S.fill(S.base); S.stroke();
  },
  ochair(S) {
    const { w, d } = S;
    ell(S, 0, 2, w * 0.4, d * 0.38);
    const c = S.ctx;
    c.beginPath(); c.ellipse(0, -d / 2 + 5, w * 0.42, 4.5, 0, 0, Math.PI * 2); S.fill(shade(S.base, 0.12)); S.stroke();
  },
  lounger(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 3);
    box(S, -w / 2, -d / 2, w, d * 0.32, 3, shade(S.base, -0.08));
    for (let y = -d / 2 + d * 0.32 + 6; y < d / 2 - 2; y += 6) ln(S, -w / 2 + 2, y, w / 2 - 2, y, 0.5);
  },
  grill(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 2);
    box(S, -w * 0.3, -d / 2 + 2, w * 0.6, d - 4, d / 2 - 2, shade(S.base, 0.15));
    for (let x = -w * 0.24; x <= w * 0.24; x += 3) ln(S, x, -d / 2 + 5, x, d / 2 - 5, 0.5);
  },
  bench(S) {
    const { w, d } = S;
    box(S, -w / 2, -d / 2, w, d, 1);
    for (let i = 1; i < 4; i++) ln(S, -w / 2 + 1, -d / 2 + (d * i) / 4, w / 2 - 1, -d / 2 + (d * i) / 4, 0.6);
  },
  firepit(S) {
    ell(S, 0, 0, S.w / 2, S.d / 2);
    ell(S, 0, 0, S.w / 2 - 4, S.d / 2 - 4, '#6b5e52');
    ell(S, 0, 0, S.w * 0.12, S.d * 0.12, '#e0893f', 0.6);
  },
};
