/**
 * v0.14 cut-out touch-ups, stored as a small recipe per sticker (built-in or your own) and applied when the
 * sticker is loaded. The original file is never changed, so "reset" is always possible, and the same recipe
 * works on every frame of an animated sticker.
 *
 * Coordinates are fractions of the image (0..1), brush radius a fraction of its long side, so a recipe does not
 * depend on the size the image was decoded at.
 */
import { STORAGE_NS } from '../core/config';

export type CutOp =
  /** magic eraser: the area connected to (x, y) with a colour close to the colour clicked */
  | { k: 'wand'; x: number; y: number; tol: number; rgb: [number, number, number] }
  /** brush strokes: erase, or bring the original pixels back */
  | { k: 'erase' | 'restore'; pts: number[]; r: number };

export interface CutRecipe {
  ops: CutOp[];
  /** 0..5: trim light halo pixels and shrink the edge a little */
  fringe: number;
  /** remove loose specks left over */
  speck?: boolean;
}

const KEY = STORAGE_NS + 'cutEdits';
export function loadRecipes(): Record<string, CutRecipe> {
  try { const v = JSON.parse(localStorage.getItem(KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
/** false when the browser's storage is full and the edit could not be kept */
export function saveRecipe(id: string, r: CutRecipe | null): boolean {
  const all = loadRecipes();
  if (!r || (!r.ops.length && !r.fringe && !r.speck)) delete all[id]; else all[id] = r;
  try { localStorage.setItem(KEY, JSON.stringify(all)); return true; } catch { return false; }
}
export const isEmptyRecipe = (r?: CutRecipe | null) => !r || (!r.ops.length && !r.fringe && !r.speck);

/** Apply a recipe to `img` in place. `orig` is the untouched image (for the restore brush). */
export function applyRecipe(img: ImageData, orig: ImageData, r: CutRecipe) {
  for (const op of r.ops) {
    if (op.k === 'wand') wand(img, op);
    else brush(img, orig, op);
  }
  if (r.fringe > 0) fringe(img, r.fringe);
  if (r.speck) despeckleIslands(img);
}

function wand(img: ImageData, op: Extract<CutOp, { k: 'wand' }>) {
  const { width: w, height: h, data: d } = img;
  const x = Math.min(w - 1, Math.max(0, Math.round(op.x * (w - 1)))), y = Math.min(h - 1, Math.max(0, Math.round(op.y * (h - 1))));
  const i0 = y * w + x;
  if (d[i0 * 4 + 3] === 0) return;
  const [r, g, b] = op.rgb;
  const dist = (i: number) => Math.hypot(d[i * 4] - r, d[i * 4 + 1] - g, d[i * 4 + 2] - b);
  // on another frame of an animation the character may have moved onto that spot: only erase when the pixel
  // there still has the colour that was clicked
  if (dist(i0) > op.tol) return;
  const seen = new Uint8Array(w * h);
  const stack = [i0]; seen[i0] = 1;
  const removed: number[] = [];
  while (stack.length) {
    const i = stack.pop()!;
    removed.push(i);
    const px = i % w, py = (i / w) | 0;
    if (px > 0) visit(i - 1); if (px < w - 1) visit(i + 1); if (py > 0) visit(i - w); if (py < h - 1) visit(i + w);
  }
  function visit(j: number) { if (!seen[j] && d[j * 4 + 3] > 0 && dist(j) <= op.tol) { seen[j] = 1; stack.push(j); } }
  for (const i of removed) d[i * 4 + 3] = 0;
  // soft edge around what was erased
  for (const i of removed) {
    const px = i % w, py = (i / w) | 0;
    for (const j of [px > 0 ? i - 1 : -1, px < w - 1 ? i + 1 : -1, py > 0 ? i - w : -1, py < h - 1 ? i + w : -1]) {
      if (j < 0 || seen[j] || d[j * 4 + 3] === 0) continue;
      d[j * 4 + 3] = Math.round(d[j * 4 + 3] * Math.max(0.2, Math.min(1, dist(j) / (op.tol * 2.5))));
    }
  }
}

function brush(img: ImageData, orig: ImageData, op: Extract<CutOp, { k: 'erase' | 'restore' }>) {
  const { width: w, height: h, data: d } = img;
  const rad = Math.max(1, op.r * Math.max(w, h)), r2 = rad * rad;
  const o = orig.data;
  const dab = (cx: number, cy: number) => {
    for (let yy = Math.max(0, Math.floor(cy - rad)); yy <= Math.min(h - 1, Math.ceil(cy + rad)); yy++) {
      for (let xx = Math.max(0, Math.floor(cx - rad)); xx <= Math.min(w - 1, Math.ceil(cx + rad)); xx++) {
        if ((xx - cx) ** 2 + (yy - cy) ** 2 > r2) continue;
        const i = (yy * w + xx) * 4;
        if (op.k === 'erase') d[i + 3] = 0;
        else { d[i] = o[i]; d[i + 1] = o[i + 1]; d[i + 2] = o[i + 2]; d[i + 3] = o[i + 3]; }
      }
    }
  };
  const P = op.pts;
  for (let k = 0; k + 1 < P.length; k += 2) {
    const x1 = P[k] * (w - 1), y1 = P[k + 1] * (h - 1);
    if (k === 0) { dab(x1, y1); continue; }
    const x0 = P[k - 2] * (w - 1), y0 = P[k - 1] * (h - 1);
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / Math.max(1, rad * 0.5)));
    for (let s = 1; s <= n; s++) dab(x0 + ((x1 - x0) * s) / n, y0 + ((y1 - y0) * s) / n);
  }
}

/**
 * Halo trim. A cut-out from a light background keeps a rim of light, greyish pixels (the old background mixed
 * into the edge). Light, unsaturated pixels reachable from the transparent area within a few px are removed,
 * the edge then shrinks by (n - 1) px and gets a soft 1 px rim. Saturated colours (the yellow body, the dark
 * hands) are never touched by the first step.
 */
export function fringe(img: ImageData, n: number) {
  const { width: w, height: h, data: d } = img;
  const scale = Math.max(1, Math.max(w, h) / 640); // the strength means the same on a big picture
  const depth = Math.max(1, Math.round(4 * n * scale));
  const N = w * h;
  const alpha = (i: number) => d[i * 4 + 3];
  const light = (i: number) => { const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2]; const mx = Math.max(r, g, b), mn = Math.min(r, g, b); return mn > 180 && mx - mn < 50; };
  // BFS from transparent pixels through light pixels
  const dist = new Int32Array(N).fill(-1);
  let q: number[] = [];
  for (let i = 0; i < N; i++) if (alpha(i) <= 24) { dist[i] = 0; q.push(i); }
  for (let step = 1; step <= depth && q.length; step++) {
    const nx: number[] = [];
    for (const i of q) {
      const px = i % w, py = (i / w) | 0;
      for (const j of [px > 0 ? i - 1 : -1, px < w - 1 ? i + 1 : -1, py > 0 ? i - w : -1, py < h - 1 ? i + w : -1]) {
        if (j >= 0 && dist[j] < 0 && alpha(j) > 24 && light(j)) { dist[j] = step; nx.push(j); }
      }
    }
    q = nx;
  }
  for (let i = 0; i < N; i++) if (dist[i] > 0) d[i * 4 + 3] = 0;
  // shrink the edge by (n - 1) px (scaled), then soften the outermost px
  const shrink = Math.round((n - 1) * scale);
  for (let s = 0; s < shrink + 1; s++) {
    const edge: number[] = [];
    for (let i = 0; i < N; i++) {
      if (alpha(i) <= 24) continue;
      const px = i % w, py = (i / w) | 0;
      if ((px > 0 && alpha(i - 1) <= 24) || (px < w - 1 && alpha(i + 1) <= 24) || (py > 0 && alpha(i - w) <= 24) || (py < h - 1 && alpha(i + w) <= 24)) edge.push(i);
    }
    const last = s === shrink;
    for (const i of edge) d[i * 4 + 3] = last ? d[i * 4 + 3] >> 1 : 0;
  }
}

/** opaque islands much smaller than the main picture become transparent */
export function despeckleIslands(img: ImageData, frac = 0.03): number {
  const { width: w, height: h, data: d } = img;
  const lab = new Int32Array(w * h).fill(-1);
  const sizes: number[] = [];
  const stack: number[] = [];
  for (let i = 0; i < w * h; i++) {
    if (lab[i] >= 0 || d[i * 4 + 3] <= 24) continue;
    const id = sizes.length; let n = 0;
    lab[i] = id; stack.push(i);
    while (stack.length) {
      const p = stack.pop()!; n++;
      const x = p % w, y = (p / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const qq = yy * w + xx;
        if (lab[qq] < 0 && d[qq * 4 + 3] > 24) { lab[qq] = id; stack.push(qq); }
      }
    }
    sizes.push(n);
  }
  if (sizes.length < 2) return 0;
  const big = Math.max(...sizes);
  let removed = 0;
  for (let i = 0; i < w * h; i++) { const l = lab[i]; if (l >= 0 && sizes[l] < big * frac) { d[i * 4 + 3] = 0; removed++; } }
  return removed;
}
