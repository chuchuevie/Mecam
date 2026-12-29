/**
 * Sticker world (v0.3): several stickers on screen, each with its own position, size and a little physics.
 * Pure logic (no DOM) so it can be tested with synthetic frames. Coordinates are user-space pixels
 * (selfie view: x grows to the user's right), the same space the pipeline reports hands in.
 *
 * Right hand:
 *   - pinch (MOVE_BEGIN/MOVE/MOVE_END): grabs the sticker under the pinch point; release while moving = throw
 *   - fast hand passing through a sticker (not pinching): slap -> push + jelly wobble (simple version)
 *   - FOLLOW_START/FOLLOW/FOLLOW_END: the current sticker follows the palm; closer to the camera = bigger
 *   - SCALE {phase/ratio}: C-shape overall size of the current sticker, relative to its size at the start
 * Mouse (app layer) calls add / remove / select / moveTo / resize directly.
 */
import type { Action, HandContinuous, IdentityFrame } from './types';

export interface WorldConfig {
  baseSize: number; // px of a sticker at scale 1 (longest side)
  minScale: number;
  maxScale: number;
  friction: number; // 1/s velocity decay
  restitution: number; // wall bounce
  maxSpeed: number; // px/s
  throwWindowMs: number;
  /** the last ms before MOVE_END are the fingers opening (release debounce): not part of the throw */
  throwSkipMs: number;
  throwMinSpeed: number; // hand sizes / s at release to count as a throw
  throwGain: number;
  slapSpeed: number; // hand sizes / s
  slapPush: number; // fraction of the hand velocity given to the sticker
  slapCooldownMs: number;
  /** no slap by a hand this long after it released a grab (letting go while moving is not a slap) */
  slapAfterReleaseMs: number;
  /** with a selected sticker, only that one can be slapped; with none selected, any */
  slapSelectedOnly: boolean;
  /** a pinch that starts on empty space brings the selected sticker to the fingers */
  pinchSummon: boolean;
  wobbleK: number; wobbleC: number; // angular spring
  squashK: number; squashC: number;
  followTau: number; // s, smoothing of follow
  followDepth: boolean; // closer to the camera = bigger
  /** how long after the hand left FOLLOW_END arrives (the router's followLossMs), to find the size before it left */
  followLossMsHint: number;
  grabMargin: number; // grab also counts this fraction outside the visible shape
  /** v0.11: pinching a corner handle of the selected sticker resizes it */
  cornerResize: boolean;
  /** v0.14: a held sticker follows the hand's distance: pushed toward the camera it grows, pulled back it shrinks */
  pushPull: boolean;
  /** dead zone (log of the hand-size ratio) so a steady hand does not drift the size */
  pushPullDeadZone: number;
  /** size change per change in hand size (log/log) beyond the dead zone */
  pushPullGain: number;
  /** ms after the pinch before the hand's size is taken as the starting point */
  pushPullSettleMs: number;
  /** v0.15: the hand held still this long (held sticker or palm sticker) fixes the size until it lets go */
  sizeLockMs: number;
  /** palm sticker: its long side at the start, in hand sizes */
  palmSize: number;
}

export const DEFAULT_WORLD: WorldConfig = {
  baseSize: 200, minScale: 0.2, maxScale: 12, friction: 0.55, restitution: 0.6, maxSpeed: 3500,
  throwWindowMs: 250, throwSkipMs: 35, throwMinSpeed: 2.0, throwGain: 1.6, slapSpeed: 1.2, slapPush: 0.45, slapCooldownMs: 350, slapAfterReleaseMs: 700, slapSelectedOnly: false, pinchSummon: true,
  wobbleK: 160, wobbleC: 7, squashK: 260, squashC: 9, followTau: 0.09, followDepth: true, followLossMsHint: 1000, grabMargin: 0.12, cornerResize: false,
  pushPull: true, pushPullDeadZone: 0.1, pushPullGain: 2.2, pushPullSettleMs: 250, sizeLockMs: 3000, palmSize: 2.6,
};

export interface StickerInst {
  id: number;
  defId: string;
  x: number; y: number; vx: number; vy: number;
  scale: number; sx: number; sy: number; // overall size, width and height factors
  ang: number; angV: number; // wobble angle (rad) around the pivot
  pivot: number; // -0.5 = top edge, 0.5 = bottom edge (where the wobble hinges)
  squash: number; squashV: number;
  z: number;
  /** v0.8: a pop-up (laugh) sticker disappears at this time (ms, same clock as step) */
  expires?: number;
  /** v0.16: when it was put on the stage (performance.now), for the jelly landing */
  bornT?: number;
}

export type WorldEvent = { t: number; name: 'grab' | 'drop' | 'throw' | 'slap' | 'follow-start' | 'follow-end' | 'size' | 'scatter'; id?: number; detail?: string };

/** (sticker, u, v) with u,v in -0.5..0.5 across the sticker box -> is there something visible there */
export type HitMask = (inst: StickerInst, u: number, v: number) => boolean;

/** v0.15 "held still for a while = keep this size": an anchor that moves with the hand until it rests */
interface StillLock { x: number; y: number; s: number; since: number; locked: boolean }
function stillStep(l: StillLock | undefined, x: number, y: number, size: number, t: number, ms: number): StillLock {
  if (!l) return { x, y, s: size, since: t, locked: false };
  if (l.locked) return l;
  if (Math.hypot(x - l.x, y - l.y) > size * 0.45 || Math.abs(Math.log(size / l.s)) > 0.08) { l.x = x; l.y = y; l.s = size; l.since = t; }
  else if (t - l.since >= ms) l.locked = true;
  return l;
}

export class StickerWorld {
  inst: StickerInst[] = [];
  activeId: number | null = null;
  cfg: WorldConfig;
  W = 1280; H = 720;
  private nextId = 1;
  private zTop = 1;
  private grabs = new Map<number, { id: number; ox: number; oy: number; hist: { t: number; x: number; y: number }[]; size: number; fly: boolean; rs?: { d0: number; scale0: number; prev: number }; pp?: { size0: number; scale0: number; hs: number; prev: number; win: number[]; t0: number }; lk?: StillLock }>();
  private releasedAt = new Map<number, number>();
  private twoHand = new Set<number>();
  private follow: { trackId: number; id: number; size0: number; scale0: number; win?: number[]; hs?: number; hist?: { t: number; v: number }[]; lk?: StillLock } | null = null;
  private scale0 = new Map<number, number>();
  /** size gesture target per hand: the sticker under the hand when the gesture began (null = none, ignore) */
  private sizeTarget = new Map<number, number | null>();
  /** a hit waits one frame: a hand that stops right on the sticker (forming a C) is not a slap */
  private pendingSlap = new Map<number, { t: number; id: number; hvx: number; hvy: number; hs: number; u: number; v: number }[]>();
  private lastSlap = new Map<number, number>();
  private prevPts = new Map<number, { t: number; pts: { x: number; y: number }[] }>();
  private lastT = 0;
  /** v0.9: last size-gesture frame, for the on-screen +/- feedback */
  sizeFb: { id: number; dir: number; t: number; locked: boolean } | null = null;
  /** v0.8 scatter: stickers glide to new places */
  private tweens = new Map<number, { x0: number; y0: number; x1: number; y1: number; t0: number; dur: number }>();
  aspect: (defId: string) => number = () => 1; // width / height of the image
  mask: HitMask = () => true;

  constructor(cfg: Partial<WorldConfig> = {}) { this.cfg = { ...DEFAULT_WORLD, ...cfg }; }

  // ---------------------------------------------------------------- geometry
  box(s: StickerInst): { w: number; h: number } {
    const ar = this.aspect(s.defId) || 1;
    const b = this.cfg.baseSize * s.scale;
    const w0 = ar >= 1 ? b : b * ar, h0 = ar >= 1 ? b / ar : b;
    return { w: w0 * s.sx * (1 + s.squash), h: h0 * s.sy * (1 - s.squash) };
  }
  /** point in user px -> u,v in the sticker box (-0.5..0.5), undoing the wobble rotation around its pivot */
  local(s: StickerInst, x: number, y: number): { u: number; v: number } {
    const { w, h } = this.box(s);
    const py = s.y + s.pivot * h; // pivot point
    const c = Math.cos(-s.ang), sn = Math.sin(-s.ang);
    const dx = x - s.x, dy = y - py;
    const rx = dx * c - dy * sn, ry = dx * sn + dy * c + (py - s.y);
    return { u: rx / w, v: ry / h };
  }
  hit(s: StickerInst, x: number, y: number, margin = 0): boolean {
    const { u, v } = this.local(s, x, y);
    if (Math.abs(u) > 0.5 + margin || Math.abs(v) > 0.5 + margin) return false;
    if (margin > 0 && (Math.abs(u) > 0.5 || Math.abs(v) > 0.5)) return this.nearMask(s, u, v);
    return this.mask(s, u, v) || (margin > 0 && this.nearMask(s, u, v));
  }
  private nearMask(s: StickerInst, u: number, v: number): boolean {
    const m = this.cfg.grabMargin;
    for (const [du, dv] of [[m, 0], [-m, 0], [0, m], [0, -m]]) {
      const uu = u + du, vv = v + dv;
      if (Math.abs(uu) <= 0.5 && Math.abs(vv) <= 0.5 && this.mask(s, uu, vv)) return true;
    }
    return false;
  }
  topAt(x: number, y: number, margin = 0): StickerInst | undefined {
    return [...this.inst].sort((a, b) => b.z - a.z).find((s) => this.hit(s, x, y, margin));
  }
  /** the sticker a hand is on: its centre over the visible shape, or within half a hand size of the sticker box */
  stickerUnderHand(x: number, y: number, handSize: number): StickerInst | undefined {
    const direct = this.topAt(x, y, this.cfg.grabMargin);
    if (direct) return direct;
    return [...this.inst].sort((a, b) => b.z - a.z).find((s) => { const { w, h } = this.box(s); return Math.abs(x - s.x) <= w / 2 + handSize && Math.abs(y - s.y) <= h / 2 + handSize; });
  }
  get active(): StickerInst | undefined { return this.inst.find((s) => s.id === this.activeId); }
  /** v0.11 one-hand resize: the selected sticker's four corner handles (kept inside the frame so a huge sticker
   *  still has handles to grab) */
  cornerHandles(s: StickerInst, inset = 24): { x: number; y: number }[] {
    const { w, h } = this.box(s);
    return [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => ({ x: Math.max(inset, Math.min(this.W - inset, s.x + (a * w) / 2)), y: Math.max(inset, Math.min(this.H - inset, s.y + (b * h) / 2)) }));
  }

  // ---------------------------------------------------------------- editing (mouse / UI)
  add(defId: string, x?: number, y?: number): StickerInst {
    const n = this.inst.length;
    const s: StickerInst = {
      id: this.nextId++, defId,
      x: x ?? this.W * (0.3 + 0.4 * ((n * 0.37) % 1)), y: y ?? this.H * (0.3 + 0.3 * ((n * 0.61) % 1)),
      vx: 0, vy: 0, scale: 1, sx: 1, sy: 1, ang: 0, angV: 0, pivot: 0.5, squash: 0, squashV: 0, z: this.zTop++,
    };
    this.inst.push(s);
    this.activeId = s.id;
    s.squashV = 2.5; // little pop when it appears
    s.bornT = typeof performance !== 'undefined' ? performance.now() : 0;
    return s;
  }
  remove(id: number) {
    this.inst = this.inst.filter((s) => s.id !== id);
    if (this.activeId === id) this.activeId = this.inst.length ? this.inst[this.inst.length - 1].id : null;
    if (this.follow?.id === id) this.follow = null;
    for (const [k, g] of this.grabs) if (g.id === id) this.grabs.delete(k);
  }
  /** v0.8: a sticker that pops up at (x, y) and goes away by itself after ttlMs (not selected, not saved) */
  pop(defId: string, x: number, y: number, ttlMs: number, now: number, scale = 1): StickerInst {
    const keep = this.activeId;
    const s = this.add(defId, x, y);
    s.scale = this.clampScale(scale); s.squashV = 4; s.expires = now + ttlMs;
    this.activeId = keep;
    return s;
  }
  /** v0.8 (palm wave): every sticker glides to a new random place, spread over the whole frame */
  scatter(now: number, rnd: () => number = Math.random) {
    const list = this.inst.filter((s) => !s.expires && !this.isGrabbed(s.id) && this.follow?.id !== s.id);
    if (!list.length) return 0;
    // one cell per sticker on a loose grid, shuffled, with jitter: spread out and in a new order
    const cols = Math.ceil(Math.sqrt(list.length * (this.W / this.H))), rows = Math.ceil(list.length / cols);
    const cells = Array.from({ length: cols * rows }, (_, i) => i);
    for (let i = cells.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [cells[i], cells[j]] = [cells[j], cells[i]]; }
    list.forEach((s, i) => {
      const c = cells[i], cx = (c % cols + 0.2 + 0.6 * rnd()) / cols, cy = (Math.floor(c / cols) + 0.2 + 0.6 * rnd()) / rows;
      const { w, h } = this.box(s);
      const x1 = Math.max(w / 2, Math.min(this.W - w / 2, cx * this.W)), y1 = Math.max(h / 2, Math.min(this.H - h / 2, cy * this.H));
      this.tweens.set(s.id, { x0: s.x, y0: s.y, x1, y1, t0: now, dur: 450 + 250 * rnd() });
      s.vx = s.vy = 0; s.angV += (rnd() - 0.5) * 10; s.squashV += 2;
    });
    return list.length;
  }
  clear() { this.inst = []; this.activeId = null; this.follow = null; this.grabs.clear(); }
  /** the camera stopped: no hand holds anything any more (stickers stay where they are) */
  release() { this.follow = null; this.grabs.clear(); this.twoHand.clear(); this.sizeTarget.clear(); this.pendingSlap.clear(); this.prevPts.clear(); this.sizeFb = null; }
  select(id: number | null) { this.activeId = id; const s = this.active; if (s) s.z = this.zTop++; }
  isFollowing(id: number) { return this.follow?.id === id; }
  /** v0.15: the held / palm sticker's size is fixed (the hand rested) */
  sizeLocked(id: number) { for (const g of this.grabs.values()) if (g.id === id && g.lk?.locked) return true; return this.follow?.id === id && !!this.follow.lk?.locked; }
  isGrabbed(id: number) { for (const g of this.grabs.values()) if (g.id === id) return true; return false; }
  clampScale(v: number) { return Math.max(this.cfg.minScale, Math.min(this.cfg.maxScale, v)); }

  // ---------------------------------------------------------------- per frame
  step(t: number, id: IdentityFrame | null, hands: HandContinuous[], actions: Action[]): WorldEvent[] {
    const out: WorldEvent[] = [];
    const dt = this.lastT ? Math.min(0.1, Math.max(0, (t - this.lastT) / 1000)) : 0;
    this.lastT = t;
    const right = new Set<number>();
    if (id && !id.multiPersonSuspected) {
      for (const tr of id.tracks) if (tr.observed && tr.state === 'confirmed' && tr.stablePhysicalSide === 'Right') right.add(tr.trackId);
      // v0.14: a fast slap often breaks the track, and the new one is "unknown" for a few frames; it still slaps
      // when the model calls it right and no other hand is the confirmed right one
      if (!right.size) for (const tr of id.tracks) if (tr.observed && tr.stablePhysicalSide !== 'Left' && tr.normalizedLabel === 'Right') right.add(tr.trackId);
    }
    const handOf = (tid?: number) => hands.find((h) => h.trackId === tid);

    // pop-ups that ran out, glides in progress
    if (this.inst.some((s) => s.expires !== undefined && t >= s.expires)) this.inst = this.inst.filter((s) => s.expires === undefined || t < s.expires);
    for (const [sid, tw] of this.tweens) {
      const s = this.inst.find((q) => q.id === sid);
      if (!s || this.isGrabbed(sid)) { this.tweens.delete(sid); continue; }
      const k = Math.min(1, (t - tw.t0) / tw.dur), e = 1 - (1 - k) ** 3;
      s.x = tw.x0 + (tw.x1 - tw.x0) * e; s.y = tw.y0 + (tw.y1 - tw.y0) * e;
      if (k >= 1) this.tweens.delete(sid);
    }
    for (const a of actions) {
      switch (a.type) {
        case 'SCATTER': { const n = this.scatter(t); if (n) out.push({ t, name: 'scatter', detail: `${n} stickers` }); break; }
        case 'MOVE_BEGIN': {
          const h = handOf(a.trackId);
          if (!h) break;
          const p = h.pinchPointUser;
          // pinching a corner handle of the selected sticker = resize it (drag away from its centre to grow)
          const act = this.active;
          if (act && this.cfg.cornerResize) {
            // near a corner dot, and not on the sticker's visible shape (there a pinch moves it)
            const R = Math.max(36, h.size * 0.3);
            if (this.cornerHandles(act).some((c) => Math.hypot(c.x - p.x, c.y - p.y) <= R) && !this.hit(act, p.x, p.y)) {
              const d0 = Math.max(24, Math.hypot(p.x - act.x, p.y - act.y));
              this.grabs.set(a.trackId!, { id: act.id, ox: 0, oy: 0, hist: [{ t, x: p.x, y: p.y }], size: h.size, fly: false, rs: { d0, scale0: act.scale, prev: d0 } });
              act.vx = act.vy = 0;
              out.push({ t, name: 'grab', id: act.id, detail: 'corner resize' });
              break;
            }
          }
          let s = this.topAt(p.x, p.y, this.cfg.grabMargin);
          let fly = false;
          // pinching empty space: the selected sticker comes to the fingers (also reaches stickers stuck in corners)
          if (!s && this.cfg.pinchSummon && this.active) { s = this.active; fly = true; }
          if (!s) break;
          if (this.follow?.id === s.id) { this.follow = null; out.push({ t, name: 'follow-end', id: s.id, detail: 'grabbed' }); }
          this.grabs.set(a.trackId!, { id: s.id, ox: fly ? 0 : s.x - p.x, oy: fly ? 0 : s.y - p.y, hist: [{ t, x: p.x, y: p.y }], size: h.size, fly });
          s.vx = s.vy = 0;
          this.select(s.id);
          out.push({ t, name: 'grab', id: s.id, detail: fly ? 'summoned to the pinch' : undefined });
          break;
        }
        case 'MOVE': {
          const g = this.grabs.get(a.trackId!);
          const s = g && this.inst.find((q) => q.id === g.id);
          if (!g || !s || !a.payload) break;
          const x = Number(a.payload.x), y = Number(a.payload.y);
          if (g.rs) {
            // the pinch's distance from the centre, relative to where the corner was grabbed, sets the size
            const d = Math.hypot(x - s.x, y - s.y);
            s.scale = this.clampScale(g.rs.scale0 * Math.max(0.05, d / g.rs.d0));
            this.sizeFb = { id: s.id, dir: d > g.rs.prev + 1.5 ? 1 : d < g.rs.prev - 1.5 ? -1 : 0, t, locked: false };
            g.rs.prev = d;
            break;
          }
          if (g.fly) {
            // fly smoothly to the fingers, then stick
            const k = dt > 0 ? 1 - Math.exp(-dt / 0.07) : 1;
            s.x += (x - s.x) * k; s.y += (y - s.y) * k;
            if (Math.hypot(x - s.x, y - s.y) < 8) g.fly = false;
          } else { s.x = x + g.ox; s.y = y + g.oy; }
          g.hist.push({ t, x, y });
          while (g.hist.length > 2 && t - g.hist[0].t > 400) g.hist.shift();
          const h = handOf(a.trackId); if (h) g.size = h.size;
          if (h) {
            const wasLocked = !!g.lk?.locked;
            g.lk = stillStep(g.lk, h.userCenter.x, h.userCenter.y, h.size, t, this.cfg.sizeLockMs);
            if (g.lk.locked && !wasLocked) this.sizeFb = { id: s.id, dir: 0, t, locked: true };
          }
          if (h && this.cfg.pushPull && !this.twoHand.has(a.trackId!) && !g.lk?.locked) {
            // closer to the camera = the hand looks bigger: the sticker grows with it (smoothed, with a dead zone)
            if (!g.pp) g.pp = { size0: h.size, scale0: s.scale, hs: h.size, prev: s.scale, win: [], t0: t };
            const pp = g.pp;
            // median of the last 5 frames (one-frame landmark jumps), then smoothing
            pp.win.push(h.size); if (pp.win.length > 5) pp.win.shift();
            const med = [...pp.win].sort((a, b) => a - b)[pp.win.length >> 1];
            pp.hs += (med - pp.hs) * 0.3;
            // the first moments of a pinch change the hand's shape: measure from where it settled
            if (t - pp.t0 < this.cfg.pushPullSettleMs) { pp.size0 = pp.hs; break; }
            const lr = Math.log(pp.hs / pp.size0), dz = this.cfg.pushPullDeadZone;
            const eff = Math.sign(lr) * Math.max(0, Math.abs(lr) - dz);
            const ns = this.clampScale(pp.scale0 * Math.exp(this.cfg.pushPullGain * eff));
            if (Math.abs(ns - pp.prev) > 1e-3) {
              s.scale = ns;
              this.sizeFb = { id: s.id, dir: ns > pp.prev ? 1 : -1, t, locked: false };
              pp.prev = ns;
            }
          }
          break;
        }
        case 'MOVE_END': {
          const g = this.grabs.get(a.trackId!);
          this.grabs.delete(a.trackId!);
          this.twoHand.delete(a.trackId!);
          this.releasedAt.set(a.trackId!, t);
          const s = g && this.inst.find((q) => q.id === g.id);
          if (!g || !s) break;
          if (g.rs) { this.sizeFb = { id: s.id, dir: 0, t, locked: true }; out.push({ t, name: 'size', id: s.id, detail: s.scale.toFixed(2) }); break; }
          // velocity of the pinch point over the last throwWindowMs before the release
          // the swing speed = the fastest stretch of the last throwWindowMs (a slow camera gives few, uneven samples;
          // the hand also slows a little while the fingers open)
          const tEnd = g.hist[g.hist.length - 1].t - this.cfg.throwSkipMs;
          const pts = g.hist.filter((q) => q.t <= tEnd && q.t >= tEnd - this.cfg.throwWindowMs);
          let vx = 0, vy = 0, best = 0;
          for (let i = 1; i < pts.length; i++) {
            const a0 = pts[Math.max(0, i - 2)], a1 = pts[i];
            const dtS = (a1.t - a0.t) / 1000;
            if (dtS < 0.02) continue;
            const sx = (a1.x - a0.x) / dtS, sy = (a1.y - a0.y) / dtS;
            if (Math.hypot(sx, sy) > best) { best = Math.hypot(sx, sy); vx = sx; vy = sy; }
          }
          const sp = Math.hypot(vx, vy);
          if (sp / Math.max(1, g.size) >= this.cfg.throwMinSpeed) {
            const k = this.cfg.throwGain * Math.min(1, this.cfg.maxSpeed / Math.max(1, sp * this.cfg.throwGain));
            s.vx = vx * k; s.vy = vy * k;
            s.squashV += 1.5;
            out.push({ t, name: 'throw', id: s.id, detail: `${Math.round(sp)}px/s` });
          } else out.push({ t, name: 'drop', id: s.id });
          break;
        }
        case 'FOLLOW_START': {
          // the selected sticker (never a laugh pop-up, which is about to vanish)
          const keep = this.inst.filter((q) => q.expires === undefined);
          const act = this.active;
          const s = act && act.expires === undefined ? act : keep[keep.length - 1];
          if (!s || !a.payload) break;
          for (const [k, g] of this.grabs) if (g.id === s.id) this.grabs.delete(k);
          const hs0 = Number(a.payload.size) || 1;
          // v0.15: the palm sticker starts at a size set by the hand (it used to keep whatever size it had, so a
          // small one stayed too small to grow)
          s.scale = this.clampScale((this.cfg.palmSize * hs0) / this.cfg.baseSize);
          this.follow = { trackId: a.trackId!, id: s.id, size0: hs0, scale0: s.scale };
          this.select(s.id);
          s.squashV += 2;
          out.push({ t, name: 'follow-start', id: s.id });
          break;
        }
        case 'FOLLOW': {
          const f = this.follow;
          const s = f && this.inst.find((q) => q.id === f.id);
          if (!f || !s || !a.payload) break;
          f.trackId = a.trackId!; // the router re-binds the palm when the hand's track changed
          const tx = Number(a.payload.x), ty = Number(a.payload.y);
          const k = dt > 0 ? 1 - Math.exp(-dt / this.cfg.followTau) : 1;
          const nx = s.x + (tx - s.x) * k, ny = s.y + (ty - s.y) * k;
          if (dt > 0) { s.vx = (nx - s.x) / dt; s.vy = (ny - s.y) / dt; }
          s.x = nx; s.y = ny;
          const wasL = !!f.lk?.locked;
          f.lk = stillStep(f.lk, tx, ty, Number(a.payload.size) || f.size0, t, this.cfg.sizeLockMs);
          if (f.lk.locked && !wasL) this.sizeFb = { id: s.id, dir: 0, t, locked: true };
          if (this.cfg.followDepth && !f.lk.locked) {
            // v0.14: median of 5 frames + smoothing + a small dead zone: a turning or moving hand changes its
            // apparent size too, and the palm sticker used to pump and drift
            const hsz = Number(a.payload.size) || f.size0;
            f.win = [...(f.win ?? []), hsz].slice(-5);
            const med = [...f.win].sort((p, q) => p - q)[f.win.length >> 1];
            f.hs = (f.hs ?? med) + (med - (f.hs ?? med)) * 0.3;
            const lr = Math.log(f.hs / f.size0), eff = Math.sign(lr) * Math.max(0, Math.abs(lr) - 0.05);
            s.scale = this.clampScale(f.scale0 * Math.exp(1.5 * eff));
            f.hist = [...(f.hist ?? []), { t, v: s.scale }].filter((q) => t - q.t < 1500);
          }
          break;
        }
        case 'FOLLOW_END': {
          if (this.follow) {
            out.push({ t, name: 'follow-end', id: this.follow.id, detail: a.cause });
            const s = this.inst.find((q) => q.id === this.follow!.id);
            if (s) {
              s.vx *= 0.3; s.vy *= 0.3;
              // the hand leaving the picture looks small for its last frames: keep the size from before that
              const h0 = a.cause === 'hand-gone' && !this.follow.lk?.locked ? (this.follow.hist ?? []).filter((q) => q.t <= t - 400 - this.cfg.followLossMsHint) : [];
              if (h0.length) s.scale = h0[h0.length - 1].v;
            }
          }
          this.follow = null;
          break;
        }
        case 'SCALE': {
          if (!a.payload) break;
          if (a.side === 'Both' && a.trackId !== undefined) {
            if (a.payload.locked) this.twoHand.delete(a.trackId); else this.twoHand.add(a.trackId);
            const g = this.grabs.get(a.trackId); if (g) g.pp = undefined;
          }
          if (a.payload.value !== undefined && a.payload.ratio === undefined) { const s0 = this.active; if (s0) s0.scale = this.clampScale(Number(a.payload.value)); break; }
          if (a.payload.phase === 'begin') {
            // the size gesture works on the sticker the hand is on, never on one far away
            // two-hand resize: the sticker the right hand is holding
            const held = this.grabs.get(a.trackId!);
            const h = handOf(a.trackId);
            const hit = held ? this.inst.find((q) => q.id === held.id) : h ? this.stickerUnderHand(h.userCenter.x, h.userCenter.y, h.size) : undefined;
            this.sizeTarget.set(a.trackId!, hit?.id ?? null);
            if (hit) this.select(hit.id);
          }
          const tid = this.sizeTarget.get(a.trackId!);
          const s = tid == null ? undefined : this.inst.find((q) => q.id === tid);
          if (a.payload.locked) this.sizeTarget.delete(a.trackId!);
          if (!s) break;
          if (a.payload.phase === 'begin' || !this.scale0.has(a.trackId!)) this.scale0.set(a.trackId!, s.scale);
          s.scale = this.clampScale(this.scale0.get(a.trackId!)! * Number(a.payload.ratio));
          this.sizeFb = { id: s.id, dir: Number(a.payload.dir ?? 0), t, locked: !!a.payload.locked };
          if (a.payload.locked) { this.scale0.delete(a.trackId!); out.push({ t, name: 'size', id: s.id, detail: s.scale.toFixed(2) }); }
          break;
        }
        case 'STRETCH_X': { const s = this.active; if (s && a.payload) s.sx = Number(a.payload.value); break; }
        case 'STRETCH_Y': { const s = this.active; if (s && a.payload) s.sy = Number(a.payload.value); break; }
        default: break;
      }
    }

    // slap: a fast right hand (not pinching) whose palm or fingertips swept through a sticker since last frame
    // (a physics-only step, id === null, leaves the hand history alone)
    const seenNow = new Set(hands.map((h) => h.trackId));
    for (const h of id ? hands : []) {
      if (!right.has(h.trackId)) { this.prevPts.delete(h.trackId); continue; }
      const pts = [h.userCenter, ...h.tipsUser.slice(1)];
      let prev = this.prevPts.get(h.trackId);
      if (!prev) {
        // the same hand under a new track: take over the motion (and a hit waiting for confirmation) of a right
        // hand that vanished a moment ago close by
        let best: number | null = null, bd = Infinity;
        for (const [tid, p] of this.prevPts) {
          if (seenNow.has(tid) || t - p.t > 150) continue;
          const d = Math.hypot(p.pts[0].x - h.userCenter.x, p.pts[0].y - h.userCenter.y);
          if (d < bd && d < h.size * 6) { bd = d; best = tid; }
        }
        if (best !== null) {
          prev = this.prevPts.get(best)!;
          this.prevPts.delete(best);
          const pend0 = this.pendingSlap.get(best);
          if (pend0) { this.pendingSlap.delete(best); this.pendingSlap.set(h.trackId, pend0); }
          const rel = this.releasedAt.get(best); if (rel !== undefined) this.releasedAt.set(h.trackId, rel);
        }
      }
      this.prevPts.set(h.trackId, { t, pts });
      // confirm or drop last frame's hit: still moving = slap, stopped on the sticker (e.g. forming a C) = nothing
      const pend = this.pendingSlap.get(h.trackId);
      if (pend) {
        this.pendingSlap.delete(h.trackId);
        const pdt0 = prev ? (t - prev.t) / 1000 : 0;
        const nowSpeed = prev && pdt0 > 0 ? Math.hypot(h.userCenter.x - prev.pts[0].x, h.userCenter.y - prev.pts[0].y) / pdt0 / Math.max(1, h.size) : 0;
        for (const p of pend) {
          const s = this.inst.find((q) => q.id === p.id);
          if (s && nowSpeed >= this.cfg.slapSpeed * 0.6 && !this.sizeTarget.has(h.trackId)) this.applySlap(s, p, t, out);
        }
      }
      if (!prev || t - prev.t > 150 || h.pinchFinger || this.grabs.has(h.trackId) || this.sizeTarget.has(h.trackId)) continue;
      if (t - (this.releasedAt.get(h.trackId) ?? -1e9) < this.cfg.slapAfterReleaseMs) continue;
      // only an open hand slaps (a C-shape or a half-closed hand moving is not a slap)
      if (h.extension.slice(1).filter((e) => e > 0.55).length < 3) continue;
      const pdt = (t - prev.t) / 1000;
      if (pdt <= 0) continue;
      const hvx = (h.userCenter.x - prev.pts[0].x) / pdt, hvy = (h.userCenter.y - prev.pts[0].y) / pdt;
      const hs = Math.hypot(hvx, hvy) / Math.max(1, h.size);
      if (hs < this.cfg.slapSpeed) continue;
      const targets = this.cfg.slapSelectedOnly && this.active ? [this.active] : [...this.inst].sort((a, b) => b.z - a.z);
      for (const s of targets) {
        if (this.follow?.id === s.id && this.follow.trackId === h.trackId) continue; // the hand it sits on
        if (this.isGrabbed(s.id) || t - (this.lastSlap.get(s.id) ?? -1e9) < this.cfg.slapCooldownMs) continue;
        let hitAt: { u: number; v: number } | null = null;
        for (let k = 0; k < pts.length && !hitAt; k++) {
          const a0 = prev.pts[Math.min(k, prev.pts.length - 1)], a1 = pts[k];
          for (let j = 0; j <= 6; j++) {
            const x = a0.x + (a1.x - a0.x) * (j / 6), y = a0.y + (a1.y - a0.y) * (j / 6);
            if (this.hit(s, x, y)) { hitAt = this.local(s, x, y); break; }
          }
        }
        if (!hitAt) continue;
        if (s.expires !== undefined) continue; // laugh pop-ups are not pushed around
        this.lastSlap.set(s.id, t);
        // v0.8 paddle: the open hand pushes every sticker it sweeps through, not only the first
        const list = this.pendingSlap.get(h.trackId) ?? [];
        list.push({ t, id: s.id, hvx, hvy, hs, u: hitAt.u, v: hitAt.v });
        this.pendingSlap.set(h.trackId, list);
      }
    }

    // a hit whose hand vanished right after (motion blur at full swing) still counts: the hand did not stop on it
    for (const [tid, list] of id ? this.pendingSlap : []) {
      if (seenNow.has(tid)) continue;
      this.pendingSlap.delete(tid);
      for (const p of list) {
        const s = this.inst.find((q) => q.id === p.id);
        if (s && t - p.t <= 250) this.applySlap(s, p, t, out);
      }
    }
    if (id) for (const [tid, p] of this.prevPts) if (!seenNow.has(tid) && t - p.t > 300) this.prevPts.delete(tid);

    // physics
    if (dt > 0) {
      const c = this.cfg;
      for (const s of this.inst) {
        const held = this.isGrabbed(s.id) || this.follow?.id === s.id;
        if (!held) {
          s.x += s.vx * dt; s.y += s.vy * dt;
          const damp = Math.exp(-c.friction * dt);
          s.vx *= damp; s.vy *= damp;
          if (Math.hypot(s.vx, s.vy) < 5) s.vx = s.vy = 0;
          const { w, h } = this.box(s);
          const hw = Math.min(w / 2, this.W / 2), hh = Math.min(h / 2, this.H / 2);
          if (s.x < hw) { s.x = hw; if (s.vx < 0) { s.vx = -s.vx * c.restitution; s.squashV += Math.min(3, Math.abs(s.vx) / 800); } }
          if (s.x > this.W - hw) { s.x = this.W - hw; if (s.vx > 0) { s.vx = -s.vx * c.restitution; s.squashV += Math.min(3, Math.abs(s.vx) / 800); } }
          if (s.y < hh) { s.y = hh; if (s.vy < 0) s.vy = -s.vy * c.restitution; }
          if (s.y > this.H - hh) { s.y = this.H - hh; if (s.vy > 0) { s.vy = -s.vy * c.restitution; s.squashV -= Math.min(3, Math.abs(s.vy) / 800); } }
        }
        // jelly springs (semi-implicit Euler, sub-stepped for stability)
        const n = Math.max(1, Math.ceil(dt / 0.008));
        const h1 = dt / n;
        for (let i = 0; i < n; i++) {
          s.angV += (-c.wobbleK * s.ang - c.wobbleC * s.angV) * h1; s.ang += s.angV * h1;
          s.squashV += (-c.squashK * s.squash - c.squashC * s.squashV) * h1; s.squash += s.squashV * h1;
        }
        s.ang = Math.max(-0.7, Math.min(0.7, s.ang));
        s.squash = Math.max(-0.35, Math.min(0.35, s.squash));
      }
    }
    return out;
  }

  private applySlap(s: StickerInst, p: { hvx: number; hvy: number; hs: number; u: number; v: number }, t: number, out: WorldEvent[]) {
    s.vx += p.hvx * this.cfg.slapPush; s.vy += p.hvy * this.cfg.slapPush;
    const sp = Math.hypot(s.vx, s.vy);
    if (sp > this.cfg.maxSpeed) { s.vx *= this.cfg.maxSpeed / sp; s.vy *= this.cfg.maxSpeed / sp; }
    // hinge on the far edge from where it was hit: a hit on the lower half swings it from the top
    s.pivot = p.v > 0 ? -0.5 : 0.5;
    const dir = Math.sign(p.hvx || 1) * (p.v > 0 ? 1 : -1);
    s.angV += dir * Math.min(9, 2 + p.hs * 0.9);
    s.squashV += Math.min(6, 1 + p.hs * 0.6);
    out.push({ t, name: 'slap', id: s.id, detail: `${p.hs.toFixed(1)} hand/s` });
  }

  // ---------------------------------------------------------------- persistence
  toJSON() { return { inst: this.inst.filter((s) => s.expires === undefined).map((s) => ({ ...s, vx: 0, vy: 0, ang: 0, angV: 0, squash: 0, squashV: 0 })), activeId: this.activeId }; }
  load(j: { inst?: StickerInst[]; activeId?: number | null } | null) {
    if (!j?.inst) return;
    this.inst = j.inst.filter((s) => typeof s.x === 'number' && typeof s.defId === 'string');
    this.nextId = Math.max(1, ...this.inst.map((s) => s.id + 1));
    this.zTop = Math.max(1, ...this.inst.map((s) => s.z + 1));
    this.activeId = j.activeId ?? null;
  }
}
