/**
 * Skin packs (P2). Code and content are separate: a pack is a manifest (stickers, five sound slots, the
 * sticker paired with each sound, attribution / rights) plus local media blobs.
 *
 * - The built-in "placeholder" pack is ORIGINAL: stickers are drawn procedurally here and sounds are the
 *   synthesized test tones in audio.ts. Nothing third-party is bundled.
 * - "My pack" holds files the user picks on this computer. They are stored in this browser only
 *   (IndexedDB, database "mecam-claude"), are never uploaded, and are not part of the repository.
 *   Whether they may be published is the user's call (rights field).
 */
import { STORAGE_NS } from '../core/config';
import { joinApng } from './apng';
import { crc32 } from './crc32';
import { applyRecipe, isEmptyRecipe, loadRecipes, type CutRecipe } from './cutout';

export interface StickerDef { id: string; name: string; blobKey?: string; mime?: string; builtin?: number; /** built-in pack file (served with the app) */ url?: string; file?: string; /** comes from the built-in pack (read-only) */ fromBase?: boolean; animated?: boolean; /** original file kept when the background was removed (undo) */ origBlobKey?: string; /** v0.14 row in the sticker tray (built-in: a group id; yours: the name you gave) */ group?: string; role?: StickerRole }
export interface SoundDef { slot: number; label: string; /** v0.15 the name you gave it (built-in or yours) */ customLabel?: string; blobKey?: string; mime?: string; fileName?: string; rate: number; gain: number; stickerId?: string; url?: string; file?: string; fromBase?: boolean }
/** the part a built-in sticker plays: laughing ones circle / burst, one pops up with a fist, easter-egg ones */
export type StickerRole = 'laugh' | 'fist' | 'egg';
export type RightsStatus = 'original' | 'licensed' | 'personal-use-unverified';
export interface PackManifest {
  schema: 1;
  id: string;
  version: number;
  name: string;
  stickers: StickerDef[];
  sounds: SoundDef[];
  rights: { status: RightsStatus; source: string; notes: string };
  /** v0.14: rows of the sticker tray, in order (built-in pack: id + name; your pack: names you created) */
  groups?: { id: string; name: string }[];
}

/** a pack zip may not unpack to more than this (a tiny crafted zip can blow up to gigabytes) */
export const ZIP_MAX_BYTES = 256 * 1024 * 1024;
export const LIMITS = { imageBytes: 8 * 1024 * 1024, audioBytes: 5 * 1024 * 1024, audioWarnSec: 3, maxStickers: 80 };
export const IMAGE_TYPES = ['image/png', 'image/webp', 'image/gif', 'image/jpeg'];

/** v0.8: eight sound slots (see router.ts for the gesture of each) */
export const SLOTS = [1, 2, 3, 4, 5, 6, 7, 8];
const BUILTIN_COLORS = ['#f472b6', '#fb923c', '#facc15', '#38bdf8'];
const BUILTIN_FACES = ['smile', 'laugh', 'wow', 'smirk'] as const;

export function builtinManifest(): PackManifest {
  return {
    schema: 1, id: 'placeholder', version: 1, name: 'Built-in placeholder (original test content)',
    stickers: BUILTIN_FACES.map((f, i) => ({ id: `ph-${f}`, name: `placeholder ${f}`, builtin: i })),
    sounds: SLOTS.map((slot) => ({ slot, label: `T${slot} test tone`, rate: 1, gain: 1, stickerId: `ph-${BUILTIN_FACES[(slot - 1) % 4]}` })),
    rights: { status: 'original', source: 'generated in code (src/app/pack.ts, src/app/audio.ts)', notes: '' },
  };
}

export function emptyUserManifest(): PackManifest {
  return {
    schema: 1, id: 'my-pack', version: 1, name: 'My pack (local files)',
    stickers: [],
    sounds: SLOTS.map((slot) => ({ slot, label: `slot ${slot}`, rate: 1, gain: 1 })),
    rights: { status: 'personal-use-unverified', source: '', notes: '' },
  };
}

/** Original procedural sticker: a rounded blob with a simple face (no third-party art). */
function drawBuiltin(i: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = BUILTIN_COLORS[i % 4];
  g.beginPath(); g.ellipse(128, 136, 110, 100, 0, 0, Math.PI * 2); g.fill();
  g.lineWidth = 6; g.strokeStyle = 'rgba(0,0,0,.35)'; g.stroke();
  g.fillStyle = '#111'; g.strokeStyle = '#111'; g.lineWidth = 8; g.lineCap = 'round';
  const face = BUILTIN_FACES[i % 4];
  const eye = (x: number, closed: boolean) => { if (closed) { g.beginPath(); g.arc(x, 112, 14, Math.PI * 1.1, Math.PI * 1.9); g.stroke(); } else { g.beginPath(); g.arc(x, 112, 11, 0, Math.PI * 2); g.fill(); } };
  eye(88, face === 'laugh'); eye(168, face === 'laugh' || face === 'smirk');
  g.beginPath();
  if (face === 'smile') g.arc(128, 150, 40, 0.15 * Math.PI, 0.85 * Math.PI);
  if (face === 'laugh') { g.arc(128, 150, 46, 0, Math.PI); g.closePath(); g.fill(); }
  if (face === 'wow') { g.ellipse(128, 172, 18, 24, 0, 0, Math.PI * 2); }
  if (face === 'smirk') { g.moveTo(98, 170); g.quadraticCurveTo(140, 178, 170, 150); }
  g.stroke();
  return c;
}

// ------------------------------------------------------------------ IndexedDB (local only)
const DB = 'mecam-claude';
function openDb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('blobs'); r.result.createObjectStore('packs'); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx<T>(store: 'blobs' | 'packs', mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => { res(req.result); db.close(); };
    t.onerror = () => { rej(t.error); db.close(); };
    t.onabort = () => { rej(t.error ?? new DOMException('storage aborted', 'AbortError')); db.close(); }; // e.g. disk full at commit: no error event
  });
}
export const putBlob = (key: string, b: Blob) => tx('blobs', 'readwrite', (s) => s.put(b, key));
export const getBlob = (key: string) => tx<Blob | undefined>('blobs', 'readonly', (s) => s.get(key));
export const delBlob = (key: string) => tx('blobs', 'readwrite', (s) => s.delete(key));
export const savePack = (m: PackManifest) => tx('packs', 'readwrite', (s) => s.put(JSON.parse(JSON.stringify(m)), m.id));
export const loadPack = (id: string) => tx<PackManifest | undefined>('packs', 'readonly', (s) => s.get(id));

export const activePackId = {
  get(): string { try { return localStorage.getItem(STORAGE_NS + 'activePack') || 'placeholder'; } catch { return 'placeholder'; } },
  set(id: string) { try { localStorage.setItem(STORAGE_NS + 'activePack', id); } catch { /* ignore */ } },
};

export const newKey = () => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// ------------------------------------------------------------------ runtime (decoded media)
type Drawable = CanvasImageSource & { width: number; height: number };
interface Anim { frames: { img: Drawable; end: number }[]; total: number }
const MASK = 64;
/** stickers are drawn every frame: keep them at most this many px on the long side (big photos made the app lag) */
const DRAW_MAX = 640;
/** decoded frames of one animation may take this much memory; a longer one is decoded smaller */
const ANIM_BYTES = 96 * 1024 * 1024;
const animSide = (n: number, w: number, h: number) => { const k = Math.min(1, DRAW_MAX / Math.max(w, h)); return Math.max(w, h) * k * Math.min(1, Math.sqrt(ANIM_BYTES / (n * w * k * h * k * 4))); };
/**
 * Crop away fully transparent margins, so a sticker's box (selection, grabbing, slapping) is only as big as the
 * picture you can see. Cut-out images keep their original canvas size, which can be mostly empty.
 */
function trimAlpha(img: Drawable): Drawable {
  const w = img.width, h = img.height;
  if (!w || !h) return img;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 24) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return img;
  const pad = 2;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
  if (x0 === 0 && y0 === 0 && x1 === w - 1 && y1 === h - 1) return img;
  const o = document.createElement('canvas'); o.width = x1 - x0 + 1; o.height = y1 - y0 + 1;
  o.getContext('2d')!.drawImage(c, x0, y0, o.width, o.height, 0, 0, o.width, o.height);
  return o;
}

/**
 * Remove loose specks: opaque islands that are tiny next to the main picture (left-over background bits, JPEG
 * noise). Islands smaller than `frac` of the biggest one, and than 0.4% of the image, become transparent.
 */
export function despeckle(img: ImageData, frac = 0.02): number {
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
        const q = yy * w + xx;
        if (lab[q] < 0 && d[q * 4 + 3] > 24) { lab[q] = id; stack.push(q); }
      }
    }
    sizes.push(n);
  }
  if (sizes.length < 2) return 0;
  const big = Math.max(...sizes);
  const limit = Math.min(big * frac, w * h * 0.004) ;
  let removed = 0;
  for (let i = 0; i < w * h; i++) {
    const l = lab[i];
    if (l >= 0 && sizes[l] < Math.max(limit, 1) && sizes[l] !== big) { d[i * 4 + 3] = 0; removed++; }
  }
  return removed;
}

/** pixels of a drawable (for cut-out touch-ups) */
function pixels(img: Drawable): { c: HTMLCanvasElement; g: CanvasRenderingContext2D; im: ImageData } {
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  return { c, g, im: g.getImageData(0, 0, c.width, c.height) };
}
/** v0.14: a drawable with a cut-out recipe applied (a new canvas; the input is left alone) */
export function withRecipe(img: Drawable, r: CutRecipe): HTMLCanvasElement {
  const { c, g, im } = pixels(img);
  const orig = new ImageData(new Uint8ClampedArray(im.data), im.width, im.height);
  applyRecipe(im, orig, r);
  g.putImageData(im, 0, 0);
  return c;
}
/** v0.14: decode a sticker file the way the stage does (same size), every frame of an animation */
export async function decodeFrames(b: Blob, animated: boolean, maxFrames = 300): Promise<{ frames: Drawable[]; durs: number[] }> {
  const ID = (globalThis as unknown as { ImageDecoder?: new (o: { data: ReadableStream | ArrayBuffer; type: string }) => { tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null }; completed: Promise<void>; decode: (o: { frameIndex: number }) => Promise<{ image: VideoFrame }> } }).ImageDecoder;
  if (animated && ID) {
    try {
      const dec = new ID({ data: await b.arrayBuffer(), type: b.type || 'image/gif' });
      await dec.tracks.ready; await dec.completed.catch(() => {});
      const n = Math.min(maxFrames, dec.tracks.selectedTrack?.frameCount ?? 0);
      const frames: Drawable[] = [], durs: number[] = [];
      for (let i = 0; i < n; i++) {
        const { image } = await dec.decode({ frameIndex: i });
        frames.push(await displayBitmap(image as unknown as ImageBitmapSource, animSide(n, image.displayWidth, image.displayHeight)));
        durs.push(Math.max(20, (image.duration ?? 100000) / 1000));
        image.close();
      }
      if (frames.length) return { frames, durs };
    } catch { /* fall back to the first frame */ }
  }
  const bmp = await createImageBitmap(b);
  return { frames: [await displayBitmap(bmp)], durs: [100] };
}

async function displayBitmap(src: ImageBitmapSource, side = DRAW_MAX): Promise<ImageBitmap> {
  const d = src as unknown as { width?: number; height?: number; displayWidth?: number; displayHeight?: number };
  const w = d.displayWidth ?? d.width ?? DRAW_MAX, h = d.displayHeight ?? d.height ?? DRAW_MAX;
  const k = Math.min(1, side / Math.max(w, h));
  return k < 1 ? createImageBitmap(src, { resizeWidth: Math.round(w * k), resizeHeight: Math.round(h * k), resizeQuality: 'high' }) : createImageBitmap(src);
}

/** Animated? GIF with >1 image, WebP with an ANIM chunk, PNG with an acTL chunk (APNG). */
export async function isAnimated(b: Blob): Promise<boolean> {
  const u = new Uint8Array(await b.slice(0, Math.min(b.size, 4 * 1024 * 1024)).arrayBuffer());
  const asc = (i: number, s: string) => [...s].every((ch, k) => u[i + k] === ch.charCodeAt(0));
  if (asc(0, 'GIF8')) { let n = 0; for (let i = 0; i < u.length - 1; i++) if (u[i] === 0x21 && u[i + 1] === 0xf9 && ++n > 1) return true; return false; }
  if (asc(0, 'RIFF') && asc(8, 'WEBP')) { for (let i = 12; i < Math.min(u.length - 4, 4096); i++) if (asc(i, 'ANIM')) return true; return false; }
  if (u[0] === 0x89 && asc(1, 'PNG')) { for (let i = 8; i < Math.min(u.length - 4, 1 << 20); i++) if (asc(i, 'acTL')) return true; if (asc(8, 'IDAT')) return false; }
  return false;
}

/**
 * Remove a white / solid background: flood-fill from the image border through pixels close to the border
 * colour, so the same colour INSIDE the character (eyes, highlights) is kept. Edges get a soft alpha.
 * Refuses when the border is not one colour (a photo or busy background) or already transparent.
 */
export async function removeBackground(b: Blob, tolerance: number): Promise<{ blob?: Blob; reason?: string }> {
  const bmp = await createImageBitmap(b);
  const k = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0, w, h);
  const im = g.getImageData(0, 0, w, h); const d = im.data;
  const border: number[] = [];
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) border.push(y * w, y * w + w - 1);
  let transparent = 0;
  const cols: [number, number, number][] = [];
  for (const i of border) { if (d[i * 4 + 3] < 200) transparent++; else cols.push([d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]); }
  if (transparent > border.length * 0.5) return { reason: 'already transparent' };
  // background colour = median of the border, and most of the border must be close to it
  const med = [0, 1, 2].map((ch) => cols.map((q) => q[ch]).sort((a, b2) => a - b2)[cols.length >> 1]);
  const dist = (i: number) => Math.hypot(d[i * 4] - med[0], d[i * 4 + 1] - med[1], d[i * 4 + 2] - med[2]);
  const close = border.filter((i) => dist(i) <= tolerance).length;
  if (close < border.length * 0.6) return { reason: 'the background is not one plain colour' };
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  for (const i of border) if (!seen[i] && dist(i) <= tolerance) { seen[i] = 1; stack.push(i); }
  while (stack.length) {
    const i = stack.pop()!;
    d[i * 4 + 3] = 0;
    const x = i % w, y = (i / w) | 0;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
      if (j >= 0 && !seen[j] && dist(j) <= tolerance) { seen[j] = 1; stack.push(j); }
    }
  }
  let kept = 0;
  for (let i = 0; i < w * h; i++) if (!seen[i]) kept++;
  if (kept < w * h * 0.03) return { reason: 'the whole image is one colour' };
  // soften the edge: opaque pixels touching the removed area get partial alpha by colour distance
  for (let i = 0; i < w * h; i++) {
    if (seen[i]) continue;
    const x = i % w, y = (i / w) | 0;
    const nb = (x > 0 && seen[i - 1]) || (x < w - 1 && seen[i + 1]) || (y > 0 && seen[i - w]) || (y < h - 1 && seen[i + w]);
    if (!nb) continue;
    const a = Math.min(1, dist(i) / (tolerance * 2.5));
    d[i * 4 + 3] = Math.round(d[i * 4 + 3] * Math.max(0.15, a));
  }
  despeckle(im);
  g.putImageData(im, 0, 0);
  const out = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/png'));
  return out ? { blob: out } : { reason: 'could not encode PNG' };
}

function thumbOf(draw: Drawable): string {
  const dw = draw.width, dh = draw.height;
  const k = Math.min(1, 192 / Math.max(dw, dh));
  const tc = document.createElement('canvas'); tc.width = Math.max(1, Math.round(dw * k)); tc.height = Math.max(1, Math.round(dh * k));
  tc.getContext('2d')!.drawImage(draw, 0, 0, tc.width, tc.height);
  return tc.toDataURL();
}

export class PackRuntime {
  /** 64x64 alpha masks for hit tests (first frame), and image aspect ratios */
  masks = new Map<string, Uint8Array>();
  aspects = new Map<string, number>();
  anims = new Map<string, Anim>();
  private animHost: HTMLElement | null = null;
  frame(id: string, now: number): Drawable | undefined {
    const a = this.anims.get(id);
    if (a && a.frames.length) {
      const t = now % a.total;
      for (const f of a.frames) if (t < f.end) return f.img;
      return a.frames[a.frames.length - 1].img;
    }
    return this.images.get(id);
  }
  hitMask(id: string, u: number, v: number): boolean {
    const m = this.masks.get(id);
    if (!m) return true;
    const x = Math.min(MASK - 1, Math.max(0, Math.floor((u + 0.5) * MASK))), y = Math.min(MASK - 1, Math.max(0, Math.floor((v + 0.5) * MASK)));
    return m[y * MASK + x] === 1;
  }
  private makeMask(id: string, img: Drawable) {
    const c = document.createElement('canvas'); c.width = MASK; c.height = MASK;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, 0, 0, MASK, MASK);
    const d = g.getImageData(0, 0, MASK, MASK).data;
    const m = new Uint8Array(MASK * MASK);
    let n = 0;
    for (let i = 0; i < MASK * MASK; i++) if (d[i * 4 + 3] > 40) { m[i] = 1; n++; }
    if (n > 0) this.masks.set(id, m);
    this.aspects.set(id, img.width / Math.max(1, img.height));
  }
  private async decodeAnim(id: string, b: Blob, recipe?: CutRecipe): Promise<boolean> {
    const ID = (globalThis as unknown as { ImageDecoder?: new (o: { data: ReadableStream | ArrayBuffer; type: string }) => { tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null }; completed: Promise<void>; decode: (o: { frameIndex: number }) => Promise<{ image: VideoFrame }> } }).ImageDecoder;
    if (!ID) return false;
    try {
      const dec = new ID({ data: await b.arrayBuffer(), type: b.type || 'image/gif' });
      await dec.tracks.ready;
      await dec.completed.catch(() => {});
      const n = Math.min(300, dec.tracks.selectedTrack?.frameCount ?? 0);
      const frames: Anim['frames'] = [];
      let t = 0;
      for (let i = 0; i < n; i++) {
        const { image } = await dec.decode({ frameIndex: i });
        const bmp = await displayBitmap(image as unknown as ImageBitmapSource, animSide(n, image.displayWidth, image.displayHeight));
        t += Math.max(20, (image.duration ?? 100000) / 1000);
        image.close();
        frames.push({ img: recipe ? withRecipe(bmp, recipe) : bmp, end: t });
      }
      if (!frames.length) return false;
      this.anims.set(id, { frames, total: t });
      this.images.set(id, frames[0].img);
      this.makeMask(id, frames[0].img);
      if (recipe) this.thumbs.set(id, thumbOf(frames[0].img));
      return true;
    } catch { return false; }
  }

  /** v0.14 cut-out touch-ups per sticker id */
  recipes: Record<string, CutRecipe> = {};
  base: PackManifest = builtinManifest();
  user: PackManifest = emptyUserManifest();
  /** kept for older call sites: the user's pack */
  get manifest(): PackManifest { return this.user; }
  images = new Map<string, CanvasImageSource & { width: number; height: number }>();
  thumbs = new Map<string, string>(); // object URLs for the UI
  buffers = new Map<number, AudioBuffer>();
  durations = new Map<number, number>();
  errors: string[] = [];
  private urls: string[] = [];

  /** All stickers: the built-in ones first (read-only), then the user's own uploads. */
  get stickers(): StickerDef[] { return [...this.base.stickers.map((s) => ({ ...s, fromBase: true })), ...this.user.stickers]; }
  /** Effective sound for a slot: the user's file if set, else the built-in pack's, else the test tone. */
  soundFor(slot: number): SoundDef | undefined {
    const u = this.user.sounds.find((s) => s.slot === slot), b = this.base.sounds.find((s) => s.slot === slot);
    if (u?.blobKey) return u;
    if (b && (b.url || b.blobKey)) return { ...b, fromBase: true, stickerId: u?.stickerId ?? b.stickerId, label: b.label };
    return u ?? b;
  }

  async load(base: PackManifest, user: PackManifest, ctx: BaseAudioContext | null) {
    this.base = base;
    this.user = user;
    for (const u of this.urls) URL.revokeObjectURL(u);
    this.urls = []; this.images.clear(); this.thumbs.clear(); this.buffers.clear(); this.durations.clear(); this.errors = [];
    this.masks.clear(); this.aspects.clear(); this.anims.clear();
    if (this.animHost) { this.animHost.remove(); this.animHost = null; }
    this.recipes = loadRecipes();
    for (const s of this.stickers) {
      if (s.builtin !== undefined) {
        const c = drawBuiltin(s.builtin);
        const cut = c;
        this.images.set(s.id, cut);
        this.thumbs.set(s.id, c.toDataURL());
        this.makeMask(s.id, cut);
        continue;
      }
      try {
        const b = s.url ? await fetch(s.url).then((r) => (r.ok ? r.blob() : undefined)) : s.blobKey ? await getBlob(s.blobKey) : undefined;
        if (!b) { this.errors.push(`sticker "${s.name}": file missing`); continue; }
        const url = URL.createObjectURL(b); this.urls.push(url);
        this.thumbs.set(s.id, url);
        const recipe = isEmptyRecipe(this.recipes[s.id]) ? undefined : this.recipes[s.id];
        if (s.animated && (await this.decodeAnim(s.id, b, recipe))) continue;
        const img = new Image();
        img.src = url;
        await img.decode();
        // no ImageDecoder and touched up: show the edited first frame, never the unedited animation
        const moving = s.animated && !recipe;
        if (moving) {
          // no ImageDecoder in this browser: an <img> kept in the page keeps animating, and drawImage takes its current frame
          if (!this.animHost) { this.animHost = document.createElement('div'); this.animHost.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;overflow:hidden;opacity:0.01;pointer-events:none'; document.body.appendChild(this.animHost); }
          this.animHost.appendChild(img);
        }
        let still: Drawable = moving ? img : await displayBitmap(img).catch(() => img);
        if (recipe) still = withRecipe(still, recipe);
        const draw: Drawable = moving ? img : trimAlpha(still);
        this.images.set(s.id, draw);
        this.makeMask(s.id, draw);
        if (!moving) {
          // thumbnail from the trimmed image so the tile shows the sticker, not its empty margins
          this.thumbs.set(s.id, thumbOf(draw));
        }
      } catch (e) { this.errors.push(`sticker "${s.name}": ${(e as Error).message}`); }
    }
    if (ctx) await this.decodeSounds(ctx);
  }

  async decodeSounds(ctx: BaseAudioContext) {
    this.buffers.clear(); this.durations.clear();
    for (const slot of SLOTS) {
      const s = this.soundFor(slot);
      if (!s || !(s.blobKey || s.url)) continue;
      try {
        const b = s.url ? await fetch(s.url).then((r) => (r.ok ? r.blob() : undefined)) : await getBlob(s.blobKey!);
        if (!b) { this.errors.push(`slot ${s.slot}: file missing`); continue; }
        const buf = await ctx.decodeAudioData(await b.arrayBuffer());
        this.buffers.set(s.slot, buf);
        this.durations.set(s.slot, buf.duration);
      } catch (e) { this.errors.push(`slot ${s.slot}: cannot decode audio (${(e as Error).message})`); }
    }
  }
}

/** Magic eraser: make the region connected to (x, y) with a colour close to that pixel transparent. */
export function floodErase(img: ImageData, x: number, y: number, tolerance: number): number {
  const { width: w, height: h, data: d } = img;
  const i0 = (y * w + x) * 4;
  if (d[i0 + 3] === 0) return 0;
  const r = d[i0], g = d[i0 + 1], b = d[i0 + 2];
  const close = (i: number) => d[i * 4 + 3] > 0 && Math.hypot(d[i * 4] - r, d[i * 4 + 1] - g, d[i * 4 + 2] - b) <= tolerance;
  const seen = new Uint8Array(w * h);
  const stack = [y * w + x];
  seen[y * w + x] = 1;
  let n = 0;
  const removed: number[] = [];
  while (stack.length) {
    const i = stack.pop()!;
    removed.push(i); n++;
    const px = i % w, py = (i / w) | 0;
    for (const j of [px > 0 ? i - 1 : -1, px < w - 1 ? i + 1 : -1, py > 0 ? i - w : -1, py < h - 1 ? i + w : -1]) {
      if (j >= 0 && !seen[j] && close(j)) { seen[j] = 1; stack.push(j); }
    }
  }
  for (const i of removed) d[i * 4 + 3] = 0;
  // soft edge around the erased region
  for (const i of removed) {
    const px = i % w, py = (i / w) | 0;
    for (const j of [px > 0 ? i - 1 : -1, px < w - 1 ? i + 1 : -1, py > 0 ? i - w : -1, py < h - 1 ? i + w : -1]) {
      if (j < 0 || seen[j] || d[j * 4 + 3] === 0) continue;
      const dist = Math.hypot(d[j * 4] - r, d[j * 4 + 1] - g, d[j * 4 + 2] - b);
      d[j * 4 + 3] = Math.round(d[j * 4 + 3] * Math.max(0.2, Math.min(1, dist / (tolerance * 2.5))));
    }
  }
  return n;
}

/** The built-in pack served with the app (public/packs/default), or the original placeholder content. */
export async function loadBuiltinPack(): Promise<PackManifest> {
  try {
    const r = await fetch('packs/default/manifest.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error('none');
    const m = (await r.json()) as PackManifest;
    const root = 'packs/default/';
    m.stickers = (m.stickers ?? []).filter((s) => s.file).map((s) => ({ id: 'bi-' + s.id, name: s.name, url: root + s.file, animated: s.animated, mime: s.mime, group: s.group, role: s.role }));
    const sounds = (m.sounds ?? []).filter((s) => s.slot >= 1 && s.slot <= SLOTS.length);
    m.sounds = SLOTS.map((slot) => {
      const s = sounds.find((q) => q.slot === slot);
      return s ? { slot, label: s.label, url: s.file ? root + s.file : undefined, rate: s.rate ?? 1, gain: s.gain ?? 1, stickerId: s.stickerId ? 'bi-' + s.stickerId : undefined } : { slot, label: `slot ${slot}`, rate: 1, gain: 1 };
    });
    m.id = 'builtin';
    if (!m.stickers.length) throw new Error('empty');
    return m;
  } catch { return builtinManifest(); }
}

// ---------------------------------------------------------------- zip (store only) for exporting a pack
export function makeZip(files: { name: string; data: Uint8Array }[]): Blob {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = []; const central: Uint8Array[] = [];
  let off = 0;
  for (const f of files) {
    const nm = enc.encode(f.name); const crc = crc32(f.data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint32(14, crc, true); h.setUint32(18, f.data.length, true); h.setUint32(22, f.data.length, true); h.setUint16(26, nm.length, true);
    parts.push(new Uint8Array(h.buffer), nm, f.data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true); c.setUint32(20, f.data.length, true); c.setUint32(24, f.data.length, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), nm);
    off += 30 + nm.length + f.data.length;
  }
  const csize = central.reduce((a, b) => a + b.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)] as BlobPart[], { type: 'application/zip' });
}

const encode = (c: HTMLCanvasElement, type: string) => new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('could not encode image'))), type, 0.92));
/**
 * The file to share for a sticker: touch-ups are drawn into the pixels (the stored file still has what was erased),
 * and stills are encoded afresh, which leaves out photo metadata such as the place it was taken.
 * null: it cannot be written small enough to be imported again.
 */
export async function shareableImage(b: Blob, animated: boolean, r?: CutRecipe): Promise<{ blob: Blob; animated: boolean } | null> {
  const recipe = isEmptyRecipe(r) ? undefined : r;
  if (!recipe) {
    if (animated) return { blob: b, animated };
    const bmp = await createImageBitmap(b);
    const type = b.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    for (const side of [2048, 1024, DRAW_MAX]) {
      const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
      c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
      const out = await encode(c, type);
      if (out.size <= LIMITS.imageBytes) return { blob: out, animated: false };
    }
    return null;
  }
  const { frames, durs } = await decodeFrames(b, animated);
  const done = frames.map((f) => withRecipe(f, recipe));
  if (done.length === 1) return { blob: await encode(done[0], 'image/png'), animated: false };
  for (const k of [1, 0.6, 0.35]) {
    const pngs: Uint8Array[] = [];
    for (const f of done) {
      let c = f;
      if (k < 1) { c = document.createElement('canvas'); c.width = Math.max(1, Math.round(f.width * k)); c.height = Math.max(1, Math.round(f.height * k)); c.getContext('2d')!.drawImage(f, 0, 0, c.width, c.height); }
      pngs.push(new Uint8Array(await (await encode(c, 'image/png')).arrayBuffer()));
    }
    const out = joinApng(pngs, durs);
    if (out.length <= LIMITS.imageBytes) return { blob: new Blob([out], { type: 'image/png' }), animated: true };
  }
  return null;
}

/** Everything in "My uploads" (images after cut-out / erasing, sounds, pairings) as a pack zip that can become the built-in set.
 *  `failed`: stickers that could not be written, `still`: animations of which only the first frame could be. */
export async function exportUserPackZip(u: PackManifest): Promise<{ zip: Blob; failed: string[]; still: string[] }> {
  const recipes = loadRecipes(), failed: string[] = [], still: string[] = [];
  const ext = (mime?: string, name?: string) => (mime?.split('/')[1]?.replace('jpeg', 'jpg').replace('mpeg', 'mp3').replace('x-wav', 'wav') || name?.split('.').pop() || 'bin');
  const files: { name: string; data: Uint8Array }[] = [];
  const out: PackManifest = { ...u, id: 'default', stickers: [], sounds: [] };
  for (const s of u.stickers) {
    const src = s.blobKey ? await getBlob(s.blobKey) : undefined;
    const img = src && await shareableImage(src, !!s.animated, recipes[s.id]).catch(() => null);
    if (!img) { failed.push(s.name); continue; } // never fall back to the unedited file
    if (s.animated && !img.animated) still.push(s.name);
    const b = img.blob;
    const file = `stickers/${s.id}.${ext(b.type || s.mime)}`;
    files.push({ name: file, data: new Uint8Array(await b.arrayBuffer()) });
    out.stickers.push({ id: s.id, name: s.name, file, animated: img.animated, mime: b.type, group: s.group });
  }
  for (const s of u.sounds) {
    const b = s.blobKey ? await getBlob(s.blobKey) : undefined;
    const file = b ? `sounds/slot${s.slot}.${ext(b.type || s.mime, s.fileName)}` : undefined;
    if (b && file) files.push({ name: file, data: new Uint8Array(await b.arrayBuffer()) });
    out.sounds.push({ slot: s.slot, label: s.customLabel || s.label, file, rate: s.rate, gain: s.gain, stickerId: s.stickerId });
  }
  files.unshift({ name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(out, null, 2)) });
  return { zip: makeZip(files), failed, still };
}

/** inflate, giving up as soon as the output passes `max` (the sizes written in a zip cannot be trusted) */
async function inflate(raw: Uint8Array<ArrayBuffer>, max: number): Promise<Uint8Array> {
  const rd = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const parts: Uint8Array[] = []; let n = 0;
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    n += value.length;
    if (n > max) { await rd.cancel(); throw new Error('zip too large'); }
    parts.push(value);
  }
  const out = new Uint8Array(n); let o = 0;
  for (const q of parts) { out.set(q, o); o += q.length; }
  return out;
}

/** v0.13: read a .zip (stored or deflated entries, e.g. one made here or by Finder / Windows "compress") */
export async function readZip(buf: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const v = new DataView(buf), u8 = new Uint8Array(buf), out = new Map<string, Uint8Array>();
  // end of central directory
  let e = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) if (v.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('not a zip file');
  const n = v.getUint16(e + 10, true);
  let p = v.getUint32(e + 16, true);
  const dec = new TextDecoder();
  let total = 0;
  for (let k = 0; k < n; k++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error('broken zip');
    const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
    const nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), lho = v.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nl));
    p += 46 + nl + xl + cl;
    if (name.endsWith('/') || name.startsWith('__MACOSX/') || name.split('/').pop()!.startsWith('.')) continue;
    const start = lho + 30 + v.getUint16(lho + 26, true) + v.getUint16(lho + 28, true);
    const raw = u8.subarray(start, start + csize);
    let data: Uint8Array;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = await inflate(raw as Uint8Array<ArrayBuffer>, ZIP_MAX_BYTES - total);
    else continue;
    total += data.length;
    if (total > ZIP_MAX_BYTES) throw new Error('zip too large');
    out.set(name, data);
  }
  return out;
}

/** v0.13: a sticker pack zip (manifest.json + files, the format "export" writes and the built-in pack uses); a folder
 *  prefix inside the zip (zipping a folder) is fine. Images without a manifest are taken as stickers too. */
export function parsePackZip(files: Map<string, Uint8Array>): { stickers: { id?: string; name: string; data: Uint8Array; mime: string; animated?: boolean; group?: string }[]; sounds: { slot: number; label: string; data: Uint8Array; mime: string; fileName: string; rate: number; gain: number; stickerId?: string }[] } {
  const mf = [...files.keys()].find((k) => k === 'manifest.json' || k.endsWith('/manifest.json'));
  const root = mf ? mf.slice(0, mf.length - 'manifest.json'.length) : '';
  const mimeOf = (f: string) => { const x = f.split('.').pop()!.toLowerCase(); return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac' } as Record<string, string>)[x] ?? 'application/octet-stream'; };
  const res: ReturnType<typeof parsePackZip> = { stickers: [], sounds: [] };
  if (mf) {
    // a shared pack is somebody else's file: take nothing from it on trust (a sticker without a name used to
    // break every camera frame, a text "rate" broke the sound)
    const m = JSON.parse(new TextDecoder().decode(files.get(mf)!)) as PackManifest;
    const arr = <T,>(x: T[] | undefined): T[] => (Array.isArray(x) ? x.filter((q) => q && typeof q === 'object') : []);
    const str = (x: unknown, d: string, max = 60) => (typeof x === 'string' && x.trim() ? x.slice(0, max) : d);
    const num = (x: unknown, lo: number, hi: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : 1);
    const base = (f: string) => f.split('/').pop()!;
    m.groups = arr(m.groups).filter((g) => typeof g.name === 'string');
    m.stickers = arr(m.stickers).filter((s) => typeof s.file === 'string' && /^image\/(png|jpeg|gif|webp)$/.test(mimeOf(s.file)))
      .map((s) => ({ ...s, name: str(s.name, base(s.file!).replace(/\.[^.]+$/, '')), mime: mimeOf(s.file!), animated: typeof s.animated === 'boolean' ? s.animated : undefined, group: typeof s.group === 'string' ? s.group.slice(0, 20) : undefined }));
    m.sounds = arr(m.sounds).filter((s) => typeof s.file === 'string' && Number.isInteger(s.slot))
      .map((s) => ({ ...s, label: str(s.label, `slot ${s.slot}`, 40), mime: mimeOf(s.file!), rate: num(s.rate, 0.5, 2), gain: num(s.gain, 0, 1.5) }));
    for (const s of m.stickers ?? []) { const d = s.file && files.get(root + s.file); if (d) res.stickers.push({ id: typeof s.id === 'string' ? s.id : undefined, name: s.name, data: d, mime: s.mime || mimeOf(s.file!), animated: s.animated, group: s.group && m.groups?.find((g) => g.id === s.group)?.name || s.group }); }
    for (const s of m.sounds ?? []) { const d = s.file && files.get(root + s.file); if (d && s.slot >= 1 && s.slot <= SLOTS.length) res.sounds.push({ slot: s.slot, label: s.label, data: d, mime: s.mime || mimeOf(s.file!), fileName: s.file!.split('/').pop()!, rate: s.rate ?? 1, gain: s.gain ?? 1, stickerId: typeof s.stickerId === 'string' ? s.stickerId : undefined }); }
  } else {
    for (const [k, d] of files) if (/\.(png|jpe?g|gif|webp)$/i.test(k)) res.stickers.push({ name: k.split('/').pop()!.replace(/\.[^.]+$/, ''), data: d, mime: mimeOf(k) });
  }
  return res;
}
