/**
 * Per-track gesture state machines. Consumes IdentityFrame snapshots (only OBSERVED tracks produce
 * gestures; occluded history never does). Emits edge events (one per intentional action) and
 * continuous per-hand state. Physical side is NOT used here: routing by side happens in the router.
 */
import type { GestureConfig } from './config';
import { OneEuro } from './oneEuro';
import type { GestureEvent, GestureName, HandContinuous, IdentityFrame, PoseName, TrackSnapshot, Vec2 } from './types';

interface Sample { t: number; x: number; y: number; ok: boolean }

interface GState {
  fx: OneEuro; fy: OneEuro;
  pose: PoseName; cand: PoseName; candSince: number;
  extended: boolean[];
  pinch: number | null; pinchSince: number; pinchStart: Vec2; holdSent: boolean;
  samples: Sample[];
  swipeArmed: boolean; swipeBlockedUntil: number; lastSwipe: string; lastSwipeT: number; releaseSince: number;
  absorbOpposite: boolean; restSince: number; swipeEndX: number; prevPd: number[] | null; pinchCandClear: boolean;
  flexArmed: boolean[]; flexUpT: number[]; flexPend: number[]; pinchCand: number; pinchCandFrames: number;
  pawAnchor: { x: number; y: number; z: number } | null; pawMax: { d: number; x: number; y: number; z: number } | null; pawUntil: number; lastPawT: number; fistSeenT: number; pawLastFwd: boolean;
  lastPos: Vec2 | null; lastT: number; speed: number;
  W: number; size: number; open: number;
}

export interface GestureFrame {
  events: GestureEvent[];
  hands: HandContinuous[];
}

export class GestureEngine {
  private st = new Map<number, GState>();
  constructor(public cfg: GestureConfig) {}
  reset() { this.st.clear(); }

  process(id: IdentityFrame): GestureFrame {
    const events: GestureEvent[] = [];
    const hands: HandContinuous[] = [];
    const seen = new Set<number>();
    const ev = (e: Omit<GestureEvent, 't' | 'frameId'>) => events.push({ ...e, t: id.t, frameId: id.frameId });

    for (const tr of id.tracks) {
      if (!tr.observed || !tr.features) continue;
      seen.add(tr.trackId);
      const s = this.state(tr.trackId);
      this.step(tr, s, id.t, ev);
      const f = tr.features;
      hands.push({
        trackId: tr.trackId,
        pose: s.pose,
        pinchFinger: s.pinch,
        pinchHeldMs: s.pinch ? id.t - s.pinchSince : 0,
        openness: f.openness,
        cSpread: f.pinchDist[0],
        userCenter: { x: s.fx.filter(f.userCenter.x, id.t / 1000), y: s.fy.filter(f.userCenter.y, id.t / 1000) },
        indexTipUser: f.indexTipUser,
        pinchPointUser: { x: (f.indexTipUser.x + f.thumbTipUser.x) / 2, y: (f.indexTipUser.y + f.thumbTipUser.y) / 2 },
        thumbIndex: { x: (f.indexTipUser.x - f.thumbTipUser.x) / f.size, y: (f.indexTipUser.y - f.thumbTipUser.y) / f.size },
        speed: s.speed,
        extension: f.extension.slice(),
        size: f.size,
        palmRatio: f.palmRatio,
        tipsUser: f.tipsUser ?? [f.thumbTipUser, f.indexTipUser],
      });
    }
    // tracks no longer observed: close any open interactions (abort, not a tap)
    for (const [tid, s] of this.st) {
      if (seen.has(tid)) continue;
      // a fast open-palm swipe that carries the hand out of the frame (common for the right hand swiping
      // to the user's right) still counts as a swipe toward that edge
      const exit = this.exitSwipe(s, id.t);
      if (exit) ev({ name: exit, trackId: tid, data: { exitedFrame: 1 } });
      if (s.pinch) ev({ name: 'pinch-end', trackId: tid, detail: String(s.pinch), data: { aborted: 1 } });
      if (s.pose !== 'none') ev({ name: 'pose-end', trackId: tid, detail: s.pose, data: { aborted: 1 } });
      this.st.delete(tid);
    }
    return { events, hands };
  }

  private exitSwipe(s: GState, t: number): GestureName | null {
    const c = this.cfg;
    if (!c.swipeOnExit || !s.lastPos || !s.swipeArmed || s.pinch || s.open < c.swipeMinOpenness || s.samples.length < 2) return null;
    if (t - s.lastT > 150) return null;
    const a = s.samples[0], b = s.samples[s.samples.length - 1];
    const dtS = Math.max(0.03, (b.t - a.t) / 1000);
    const dx = (b.x - a.x) / s.size;
    const speed = Math.abs(dx) / dtS;
    const nearLeft = b.x < 1.3 * s.size, nearRight = b.x > s.W - 1.3 * s.size;
    if (speed < c.swipeSpeed * 0.8 || Math.abs(dx) < c.swipeMinDist * 0.5) return null;
    if (dx > 0 && nearRight) return 'swipe-right';
    if (dx < 0 && nearLeft) return 'swipe-left';
    return null;
  }

  private state(id: number): GState {
    let s = this.st.get(id);
    if (!s) {
      const c = this.cfg;
      s = {
        fx: new OneEuro(c.smoothingMinCutoff, c.smoothingBeta), fy: new OneEuro(c.smoothingMinCutoff, c.smoothingBeta),
        pose: 'none', cand: 'none', candSince: 0, extended: [false, false, false, false, false],
        pinch: null, pinchSince: 0, pinchStart: { x: 0, y: 0 }, holdSent: false,
        samples: [], swipeArmed: true, swipeBlockedUntil: 0, lastSwipe: '', lastSwipeT: -1e9, releaseSince: 0,
        absorbOpposite: false, restSince: 0, swipeEndX: 0, prevPd: null, pinchCandClear: false,
        flexArmed: [false, false, false, false, false], flexUpT: [0, 0, 0, 0, 0], flexPend: [0, 0, 0, 0, 0],
        pawAnchor: null, pawMax: null, pawUntil: 0, lastPawT: -1e9, fistSeenT: -1e9, pawLastFwd: false, pinchCand: 0, pinchCandFrames: 0, lastPos: null, lastT: 0, speed: 0, W: 0, size: 1, open: 0,
      };
      this.st.set(id, s);
    }
    return s;
  }

  private step(tr: TrackSnapshot, s: GState, t: number, ev: (e: Omit<GestureEvent, 't' | 'frameId'>) => void) {
    const c = this.cfg;
    const f = tr.features!;
    const size = f.size;
    s.W = f.userCenter.x + f.center.x;
    s.size = size;
    s.open = f.openness;
    // extension hysteresis
    s.extended = f.extension.map((e, i) => (s.extended[i] ? e > c.extExit : e > c.extEnter));
    const [th, ix, md, rg, pk] = s.extended;

    // speed (hand sizes / s)
    const pos = f.userCenter;
    if (s.lastPos && t > s.lastT) {
      const inst = Math.hypot(pos.x - s.lastPos.x, pos.y - s.lastPos.y) / size / ((t - s.lastT) / 1000);
      s.speed = s.speed * 0.5 + inst * 0.5;
    }
    s.lastPos = pos; s.lastT = t;

    // ---- pinch (thumb tip to a fingertip). Per-finger thresholds (ring/pinky are harder to reach),
    // release must persist pinchReleaseMs (no chatter), and a held pinch gets extra release room (drag).
    const enterFor = (i: number) => c.pinchEnter + (i >= 2 ? c.pinchRingPinkyBonus : 0);
    if (s.pinch) {
      const i = s.pinch - 1;
      const held = t - s.pinchSince;
      const exit = c.pinchExit + (i >= 2 ? c.pinchRingPinkyBonus : 0) + (held > 300 ? c.pinchHoldExitBonus : 0) +
        // a fast-moving hand blurs: the fingers must open clearly before a held pinch counts as released
        (s.speed > c.pinchFastSpeed ? c.pinchFastExitBonus : 0);
      const d = f.pinchDist[i];
      // switching straight to another finger (e.g. ring -> pinky) without opening the hand first
      let sw = -1;
      f.pinchDist.forEach((dj, j) => { if (j !== i && dj < enterFor(j) && d > enterFor(i) + c.pinchMargin && (sw < 0 || dj < f.pinchDist[sw])) sw = j; });
      const tifS = f.tipsInFrame;
      if (sw >= 0 && (!tifS || (tifS[0] && tifS[sw + 1]))) {
        ev({ name: 'pinch-end', trackId: tr.trackId, detail: String(s.pinch), data: { heldMs: held, switched: 1 } });
        s.pinch = sw + 1; s.pinchSince = t; s.pinchStart = pos; s.holdSent = false; s.releaseSince = 0;
        ev({ name: 'pinch-start', trackId: tr.trackId, detail: String(s.pinch), data: { switched: 1 } });
      } else if (d > c.pinchClearOpen + (held > 300 ? 0.1 : 0)) {
        // clearly open: release now (quick repeated pinches open for only ~70 ms; a throw is let go mid-swing)
        s.releaseSince = t - c.pinchReleaseMs;
      } else if (d > exit) {
        if (!s.releaseSince) s.releaseSince = t;
      } else s.releaseSince = 0;
      if (s.releaseSince && t - s.releaseSince >= c.pinchReleaseMs) {
        const heldTotal = s.releaseSince - s.pinchSince;
        const moved = Math.hypot(pos.x - s.pinchStart.x, pos.y - s.pinchStart.y) / size;
        ev({ name: 'pinch-end', trackId: tr.trackId, detail: String(s.pinch), data: { heldMs: heldTotal } });
        if (heldTotal <= c.tapMaxMs && moved <= c.tapMaxMove) ev({ name: 'tap', trackId: tr.trackId, detail: String(s.pinch), data: { heldMs: heldTotal } });
        s.pinch = null;
        s.releaseSince = 0;
      } else if (!s.holdSent && held >= c.holdMs) {
        s.holdSent = true;
        ev({ name: 'hold', trackId: tr.trackId, detail: String(s.pinch) });
      }
    } else {
      // nearest fingertip to the thumb tip (raw distance), with its own threshold (ring/pinky a bit looser)
      let bi = -1, bd = Infinity, second = Infinity;
      f.pinchDist.forEach((d, i) => { if (d < bd) { second = bd; bd = d; bi = i; } else if (d < second) second = d; });
      // fist guard: a real pinch keeps at least one of the OTHER fingers extended (OK / pinch shape);
      // while closing a fist the thumb sweeps past the index tip with every other finger curling
      const othersExtended = [1, 2, 3, 4].filter((k) => k !== bi + 1 && f.extension[k] > 0.5).length;
      // side views overlap fingertips in the image: ring/pinky need a more open view than index/middle
      const tif = f.tipsInFrame;
      const viewOk = (tif ? tif[0] && tif[bi + 1] : !f.nearBorder) && f.palmRatio >= (bi >= 2 ? 0.35 : 0.2);
      // ... or the pinching finger itself stays straight (session 1 pinches were made with the other fingers curled)
      const notFist = othersExtended >= 1 || f.extension[bi + 1] >= 0.6;
      // v0.14: a V sign (index + middle up) with the thumb tucked over the folded ring / pinky is a V, not a pinch
      const vSign = bi >= 2 && f.extension[1] > 0.6 && f.extension[2] > 0.6 && f.extension[3] < 0.4 && f.extension[4] < 0.4;
      const ok = bi >= 0 && bd < enterFor(bi) && second - bd > c.pinchMargin && notFist && !vSign && viewOk && t >= s.pawUntil;
      // a very quick pinch can be closed for a single frame only (15 fps camera): if last frame's candidate was a
      // clear, front-facing pinch and it is already open again, it still counts (one frame late)
      let quick = -1;
      if (!(ok && s.pinchCand === bi + 1) && s.pinchCand && s.pinchCandFrames === 1 && s.pinchCandClear) quick = s.pinchCand - 1;
      if (ok && s.pinchCand === bi + 1) s.pinchCandFrames++;
      else { s.pinchCand = ok ? bi + 1 : 0; s.pinchCandFrames = ok ? 1 : 0; }
      s.pinchCandClear = ok && bd < enterFor(bi) * 0.8 && f.palmRatio >= 0.45 && second - bd > 0.1;
      // a deep pinch confirms at once if the finger was already approaching, or the hand faces the camera and the
      // pinch is unambiguous (a one-frame landmark jump in a side view is not a pinch)
      const deep = bd < enterFor(bi) * c.pinchDeepFactor && ((!!s.prevPd && s.prevPd[bi] < 0.6) || (f.palmRatio >= 0.5 && second - bd > 0.15));
      if (quick >= 0) {
        s.pinchCand = 0; s.pinchCandFrames = 0; s.pinchCandClear = false;
        ev({ name: 'pinch-start', trackId: tr.trackId, detail: String(quick + 1), data: { quick: 1 } });
        ev({ name: 'pinch-end', trackId: tr.trackId, detail: String(quick + 1), data: { heldMs: 0, quick: 1 } });
        ev({ name: 'tap', trackId: tr.trackId, detail: String(quick + 1), data: { heldMs: 0 } });
      } else if (ok && (s.pinchCandFrames >= c.pinchConfirmFrames || deep)) {
        s.pinch = bi + 1;
        s.pinchSince = t;
        s.pinchStart = pos;
        s.holdSent = false;
        s.releaseSince = 0;
        s.pinchCand = 0; s.pinchCandFrames = 0;
        ev({ name: 'pinch-start', trackId: tr.trackId, detail: String(s.pinch) });
      }
    }

    s.prevPd = f.pinchDist.slice();

    // ---- flexion (P2 left-hand scheme): one finger bends quickly while the others stay up.
    // detail: 1=index 2=middle 3=ring 4=pinky 5=thumb (same slot numbers as the pinch scheme + fist)
    {
      const e = f.extension;
      // the thumb's extension estimate is noisy: it needs a bigger, cleaner movement
      const arm = (k: number) => (k === 0 ? 0.85 : c.flexArm);
      const down = (k: number) => (k === 0 ? 0.15 : c.flexDown);
      const facing = f.palmRatio >= 0.45 && !f.nearBorder;
      for (let k = 0; k < 5; k++) {
        const others = [1, 2, 3, 4].filter((j) => j !== k && e[j] > c.flexArm).length;
        const need = k === 0 ? 4 : c.flexOthersMin;
        if (s.flexPend[k]) {
          // confirm on the next frame: still bent, others still up
          if (e[k] <= down(k) + 0.05 && others >= need && facing) ev({ name: 'flex-start', trackId: tr.trackId, detail: String(k === 0 ? 5 : k) });
          s.flexPend[k] = 0;
          continue;
        }
        if (e[k] > arm(k)) { s.flexArmed[k] = true; s.flexUpT[k] = t; continue; }
        if (!s.flexArmed[k] || e[k] > down(k)) continue;
        s.flexArmed[k] = false;
        if (t - s.flexUpT[k] <= c.flexMaxMs && others >= need && facing) s.flexPend[k] = t;
      }
    }

    // ---- cat paw (v0.5): a fist (thumb may stick out) moving back and forth. One 'paw' event per forward stroke
    // (towards the camera = the hand looks bigger, or downwards), at the turning point.
    // a real fist must have been seen first (pose 'fist' within the last second); then one finger may flicker open
    if (s.pose === 'fist') s.fistSeenT = t;
    const folded = [1, 2, 3, 4].filter((k) => f.extension[k] < 0.45).length;
    const pawLike = !s.pinch && t - s.fistSeenT < 1000 && (folded === 4 || (folded === 3 && Math.max(...f.extension.slice(1)) < 0.85));
    if (pawLike) {
      const z = Math.log(Math.max(1, f.size));
      const cur = { x: pos.x / size, y: pos.y / size, z };
      if (!s.pawAnchor) s.pawAnchor = cur;
      const a = s.pawAnchor;
      const d = Math.hypot(cur.x - a.x, cur.y - a.y, (cur.z - a.z) * 3);
      if (!s.pawMax || d > s.pawMax.d) s.pawMax = { d, ...cur };
      const m = s.pawMax;
      if (m.d >= c.pawStroke && d < m.d - c.pawTurn) {
        // turning point reached: forward if the hand grew (toward the camera) or went down
        const fwd = (m.z - a.z) * 3 + (m.y - a.y) * 0.5;
        // strokes must alternate (forward, back, forward ...): a shaky or very fast forward stroke cannot count twice
        if (fwd > 0 && !s.pawLastFwd && t - s.lastPawT >= c.pawCooldownMs) { ev({ name: 'paw', trackId: tr.trackId }); s.lastPawT = t; }
        s.pawLastFwd = fwd > 0;
        s.pawAnchor = { x: m.x, y: m.y, z: m.z };
        s.pawMax = null;
        s.pawUntil = t + 600;
      } else if (m.d >= c.pawStroke) s.pawUntil = t + 600;
    } else { s.pawAnchor = null; s.pawMax = null; }

    // ---- pose (debounced, mutually exclusive with pinch)
    let want: PoseName = 'none';
    if (!s.pinch && t < s.pawUntil && pawLike) want = 'fist'; // no pose flicker (and no repeated fist sound) while pawing
    else if (!s.pinch || (s.pinch >= 3 && ix && md && !rg && !pk)) {
      const nFing = [ix, md, rg, pk].filter(Boolean).length;
      if (nFing >= 4) want = 'open';
      else if (nFing === 0 && f.extension[0] < 0.6) want = 'fist';
      else if (ix && !rg && !pk && th) want = 'cshape'; // thumb + index (middle either way): the size gesture
      else if (ix && !md && !rg && !pk) want = 'point';
      else if (ix && md && !rg && !pk) want = 'two';
    }
    if (want !== s.cand) { s.cand = want; s.candSince = t; }
    if (s.cand !== s.pose && t - s.candSince >= c.poseDebounceMs) {
      if (s.pose !== 'none') ev({ name: 'pose-end', trackId: tr.trackId, detail: s.pose });
      s.pose = s.cand;
      if (s.pose !== 'none') ev({ name: 'pose-start', trackId: tr.trackId, detail: s.pose });
    }

    // ---- swipe (user space, open palm, one event per swipe)
    const swipeShape = c.swipePose === 'two' ? (ix && !rg && !pk) : f.openness >= c.swipeMinOpenness;
    s.samples.push({ t, x: pos.x, y: pos.y, ok: swipeShape });
    while (s.samples.length && t - s.samples[0].t > c.swipeWindowMs) s.samples.shift();
    if (!s.swipeArmed && t >= s.swipeBlockedUntil && s.speed < c.swipeRearmSpeed) s.swipeArmed = true;
    if (s.absorbOpposite) {
      if (s.speed < c.swipeRearmSpeed) { if (!s.restSince) s.restSince = t; } else s.restSince = 0;
      // the hand already went back without the swipe shape (fingers relaxed): the return is done
      const back = s.lastSwipe === 'swipe-right' ? s.swipeEndX - pos.x : s.lastSwipe === 'swipe-left' ? pos.x - s.swipeEndX : 0;
      const returnedQuietly = back > c.swipeMinDist * 0.8 * size && !swipeShape;
      if ((s.restSince && t - s.restSince >= c.swipeReturnRestMs) || t - s.lastSwipeT > c.swipeReturnSuppressMs || returnedQuietly) s.absorbOpposite = false;
    }
    const shapeShare = s.samples.filter((q) => q.ok).length / Math.max(1, s.samples.length);
    if (s.swipeArmed && s.samples.length >= 3 && swipeShape && shapeShare >= 0.7 && !s.pinch) {
      const a = s.samples[0], b = s.samples[s.samples.length - 1];
      const dtS = (b.t - a.t) / 1000;
      const dx = (b.x - a.x) / size, dy = (b.y - a.y) / size;
      if (dtS > 0.04) {
        const horiz = Math.abs(dx) >= c.swipeMinDist && Math.abs(dx) / dtS >= c.swipeSpeed && Math.abs(dx) > 1.5 * Math.abs(dy);
        const vert = Math.abs(dy) >= c.swipeMinDist && Math.abs(dy) / dtS >= c.swipeSpeed && Math.abs(dy) > 1.5 * Math.abs(dx);
        if (horiz || vert) {
          const name = horiz ? (dx < 0 ? 'swipe-left' : 'swipe-right') : (dy < 0 ? 'swipe-up' : 'swipe-down');
          const opposite: Record<string, string> = { 'swipe-left': 'swipe-right', 'swipe-right': 'swipe-left', 'swipe-up': 'swipe-down', 'swipe-down': 'swipe-up' };
          // the hand coming back after a swipe is not a new swipe: absorb one opposite stroke unless the hand
          // rested (slow) for swipeReturnRestMs in between, within swipeReturnSuppressMs
          const isReturn = s.absorbOpposite && s.lastSwipe === opposite[name] && t - s.lastSwipeT < c.swipeReturnSuppressMs;
          if (!isReturn) {
            ev({ name, trackId: tr.trackId, data: { dist: horiz ? dx : dy, speed: (horiz ? Math.abs(dx) : Math.abs(dy)) / dtS } });
            s.lastSwipe = name;
            s.lastSwipeT = t;
            s.absorbOpposite = true;
            s.restSince = 0;
            s.swipeEndX = pos.x;
          } else {
            s.absorbOpposite = false;
          }
          s.swipeArmed = false;
          s.swipeBlockedUntil = t + c.swipeRefractoryMs;
          s.samples = [];
        }
      }
    }
  }
}
