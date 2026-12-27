import { describe, expect, it } from 'vitest';
import { applyRecipe, fringe } from '../src/app/cutout';

/** a 100x100 image: transparent outside, a yellow disc (r 30) with a 2 px light grey halo around it */
function disc(): ImageData {
  const w = 100, h = 100, d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, r = Math.hypot(x - 50, y - 50);
    if (r <= 30) { d[i] = 245; d[i + 1] = 200; d[i + 2] = 60; d[i + 3] = 255; }
    else if (r <= 32) { d[i] = 235; d[i + 1] = 232; d[i + 2] = 228; d[i + 3] = 255; }
  }
  return { width: w, height: h, data: d, colorSpace: 'srgb' } as ImageData;
}
const copy = (im: ImageData) => ({ width: im.width, height: im.height, data: new Uint8ClampedArray(im.data), colorSpace: 'srgb' } as ImageData);
const a = (im: ImageData, x: number, y: number) => im.data[(y * im.width + x) * 4 + 3];

describe('v0.14 cut-out touch-ups', () => {
  it('halo trim removes the light rim but keeps the yellow body', () => {
    const im = disc();
    expect(a(im, 50 + 31, 50)).toBe(255); // halo there before
    fringe(im, 1);
    expect(a(im, 50 + 31, 50)).toBe(0);
    expect(a(im, 50, 50)).toBe(255);
    expect(a(im, 50 + 25, 50)).toBe(255);
  });

  it('magic eraser only erases the colour clicked (and skips a frame where that spot has another colour)', () => {
    const im = disc(), o = copy(im);
    // clicking the halo erases the halo ring
    applyRecipe(im, o, { ops: [{ k: 'wand', x: 81 / 99, y: 50 / 99, tol: 30, rgb: [235, 232, 228] }], fringe: 0 });
    expect(a(im, 81, 50)).toBe(0);
    expect(a(im, 19, 50)).toBe(0); // the whole ring is connected
    expect(a(im, 50, 50)).toBe(255);
    // the same click on a frame where the body covers that spot does nothing
    const im2 = disc(), o2 = copy(im2);
    applyRecipe(im2, o2, { ops: [{ k: 'wand', x: 50 / 99, y: 50 / 99, tol: 30, rgb: [235, 232, 228] }], fringe: 0 });
    expect(a(im2, 50, 50)).toBe(255);
  });

  it('erase brush clears a stroke, restore brush brings the original back', () => {
    const im = disc(), o = copy(im);
    applyRecipe(im, o, { ops: [{ k: 'erase', pts: [0.3, 0.5, 0.7, 0.5], r: 0.03 }], fringe: 0 });
    expect(a(im, 50, 50)).toBe(0);
    applyRecipe(im, o, { ops: [{ k: 'restore', pts: [0.5, 0.5], r: 0.05 }], fringe: 0 });
    expect(a(im, 50, 50)).toBe(255);
    expect(a(im, 35, 50)).toBe(0);
  });
});
