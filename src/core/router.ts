/**
 * GestureConflictResolver + ActionRouter.
 *
 * Priority: valid two-hand global action > (mode change: none in P1) > captured continuous manipulation
 *           > single tap/swipe > (face reactions: none in P1).
 * Role (side-specific) commands are only routed from tracks that are `confirmed` with a stable physical
 * side, and never while multiple people are suspected. Unknown / ambiguous / occluded => suppressed with
 * an explicit reason (visible in the event log). Left-hand audio is NOT blocked by right-hand manipulation.
 *
 * P1 placeholder mapping (configurable later, see GESTURE_MAP.md):
 *   Left:  pinch thumb+index/middle/ring/pinky -> PLAY_SOUND slot 1..4 ; fist pose-start -> slot 5
 *   Left (flexion scheme, P2): bend index/middle/ring/pinky/thumb -> PLAY_SOUND slot 1..5
 *   Right: two-finger swipe left/right -> PREVIOUS/NEXT_STICKER ; fist held then opened -> SCALE ; pinch-index hold+move -> MOVE_BEGIN/MOVE/MOVE_END
 *          C-shape (thumb+index open, others folded) -> STRETCH_X(spread)
 *   Both:  clap -> TOGGLE_AVATAR
 *
 * v0.8 sound map (Studio): left finger piano thumb 1 / index 2 / middle 3 / ring+pinky 4; a fist on either hand 5;
 *   both hands in a V 6; (7 = open-mouth laugh, detected by the app from the face); left "L" (thumb + index out)
 *   held = slot 8 looping until the pose ends (STOP_SOUND). Right fist then open hand = SCATTER (v0.9).
 */
import type { GestureConfig, RoutingConfig } from './config';
import type { ClapDiag } from './clap';
import type { Action, GestureEvent, HandContinuous, IdentityFrame, PhysicalSide, Suppressed, TrackSnapshot } from './types';

export interface RouterOutput { actions: Action[]; suppressed: Suppressed[] }

const r0 = (v: number) => Math.round(v * 100) / 100;

export class ActionRouter {
  private moving = new Map<number, boolean>();
  /** per-track C-shape stretch: axis locked at gesture start, history used to roll back the closing fingers */
  private stretch = new Map<number, { axis: 'X' | 'Y' | 'U' | null; votes: number[]; hist: { t: number; v: number }[]; lastT: number; stillSince: number; spread0: number }>();
  constructor(public cfg: RoutingConfig, public gcfg?: GestureConfig) {}
  /** per-track uniform scale session: fist held still arms it, opening the hand sets the size, holding still locks it */
  private scale = new Map<number, { fistSince: number; armed: boolean; hist: { t: number; v: number; o: number }[]; stableSince: number; done: boolean }>();
  private follow: { trackId: number; lastSeen: number } | null = null;
  /** v0.5 size gesture: a cupped "C" hand (or thumb+index) opening and closing the thumb-to-fingers gap */
  private size = new Map<number, { active: boolean; g0: number; hist: { t: number; v: number }[]; gaps: { t: number; g: number; x: number; y: number; sp: number }[]; startT: number; cshapeSince: number; blockUntil: number; lastSeen: number; ln: number; gs: number; lastT: number; neutralSince: number; fistT: number }>();
  private sizeOf(tid: number, t: number) {
    let z = this.size.get(tid);
    if (!z) { z = { active: false, g0: 1, hist: [], gaps: [], startT: t, cshapeSince: -1, blockUntil: 0, lastSeen: t, ln: 0, gs: 1, lastT: t, neutralSince: -1, fistT: -1e9 }; this.size.set(tid, z); }
    return z;
  }
  /** set by the app: is there a sticker under this hand (user px)? Size mode only starts there. */
  sizeTargetAt?: (x: number, y: number, handSize: number) => boolean;
  /** true while the hand is resizing (and shortly after): its pinches must not grab */
  sizeBusy(tid: number | undefined, t: number) { const z = tid === undefined ? undefined : this.size.get(tid); return !!z && (z.active || t < z.blockUntil); }
  private palmSince = new Map<number, number>();
  private scaleEndT = new Map<number, number>();
  /** follow needs the hand held still with a steady gap (an opening / closing hand is resizing, not summoning) */
  private gapSteady(tid: number, t: number) {
    const z = this.size.get(tid);
    if (!z) return true;
    const q = z.gaps.filter((p) => t - p.t <= this.cfg.followArmMs);
    return !q.length || Math.max(...q.map((p) => p.g)) - Math.min(...q.map((p) => p.g)) < this.cfg.sizeGapRange * 0.7;
  }
  /** stop following (e.g. the sticker was deleted) */
  endFollow() { this.follow = null; }
  /** v0.8 state: left L pose (long laugh), the two-hand V, the right-hand wave */
  private lpose = new Map<number, { since: number; on: boolean; lastL: number }>();
  private vFired = false;
  private vOffSince = -1;
  private burst = new Map<number, { fistSince: number; fistEnd: number; lastFire: number }>();
  /** v0.10 two-hand resize: right pinch holds, left pinch distance scales */
  private two: { rightTid: number; leftTid: number; d0: number; ratio: number; prevD: number; lastLeft: number } | null = null;
  private puppetFinger = new Map<number, number>();
  private isL(h: HandContinuous) { return h.pose === 'cshape' && h.extension[2] < 0.6; }
  reset() { this.two = null; this.puppetFinger.clear(); this.lpose.clear(); this.vFired = false; this.vOffSince = -1; this.burst.clear(); this.moving.clear(); this.stretch.clear(); this.scale.clear(); this.size.clear(); this.follow = null; this.palmSince.clear(); this.scaleEndT.clear(); }

  route(id: IdentityFrame, events: GestureEvent[], hands: HandContinuous[], clap: ClapDiag, twoHandEvents: GestureEvent[]): RouterOutput {
    const actions: Action[] = [];
    const suppressed: Suppressed[] = [];
    const base = { t: id.t, frameId: id.frameId, source: 'gesture' as const };
    const byId = new Map<number, TrackSnapshot>(id.tracks.map((tr) => [tr.trackId, tr]));

    // 1. global two-hand actions
    for (const e of twoHandEvents) {
      if (e.name === 'clap') actions.push({ ...base, type: 'TOGGLE_AVATAR', side: 'Both', confidence: 1, cause: `clap:${e.detail}` });
    }

    const roleOf = (trackId: number | undefined, exited = false): { side: PhysicalSide; why?: string; conf: number } => {
      if (trackId === undefined) return { side: 'Unknown', why: 'no-track', conf: 0 };
      const tr = byId.get(trackId);
      if (!tr) return { side: 'Unknown', why: 'track-gone', conf: 0 };
      // a swipe that just carried the hand out of the frame: use the side the track held a moment ago
      if (!tr.observed && exited && tr.state === 'occluded' && tr.retainedSide !== 'Unknown' && !id.multiPersonSuspected) return { side: tr.retainedSide, conf: 0.5 };
      if (!tr.observed) return { side: 'Unknown', why: `track-${tr.state}`, conf: 0 };
      if (id.multiPersonSuspected) return { side: 'Unknown', why: 'multi-person-suspected', conf: 0 };
      if (tr.state !== 'confirmed' || tr.stablePhysicalSide === 'Unknown') return { side: 'Unknown', why: `identity-${tr.state}`, conf: 0 };
      return { side: tr.stablePhysicalSide, conf: tr.identityConfidence };
    };
    const globalHold = clap.active;

    // 2. captured continuous manipulation (right hand pinch-drag) - begins/ends on edges, continues per frame
    for (const e of events) {
      if (e.name !== 'pinch-start' && e.name !== 'pinch-end') continue;
      const r = roleOf(e.trackId);
      if (e.name === 'pinch-end' && this.moving.get(e.trackId!)) {
        this.moving.delete(e.trackId!);
        actions.push({ ...base, type: 'MOVE_END', side: r.side === 'Unknown' ? 'Right' : r.side, trackId: e.trackId, confidence: r.conf, cause: e.data?.aborted ? 'pinch-aborted' : 'pinch-end' });
      }
    }
    for (const [tid] of this.moving) {
      const r = roleOf(tid);
      if (r.side !== 'Right') {
        this.moving.delete(tid);
        actions.push({ ...base, type: 'MOVE_END', side: 'Right', trackId: tid, confidence: 0, cause: `identity-lost(${r.why ?? r.side})` });
      }
    }

    // 3. discrete role events
    for (const e of events) {
      if (e.name === 'pinch-end' || e.name === 'pose-end') continue;
      const r = roleOf(e.trackId, !!e.data?.exitedFrame);
      const label = `${e.name}${e.detail ? ':' + e.detail : ''}`;
      const mapped = this.map(e, r.side);
      if (!mapped) continue;
      if (r.side === 'Unknown') { suppressed.push({ t: id.t, frameId: id.frameId, trackId: e.trackId, cause: label, reason: r.why ?? 'unknown-side' }); continue; }
      if (globalHold) { suppressed.push({ t: id.t, frameId: id.frameId, trackId: e.trackId, cause: label, reason: 'two-hand-gesture-in-progress' }); continue; }
      if (e.name.startsWith('swipe') && this.gcfg) {
        const other = hands.find((h) => h.trackId !== e.trackId);
        if (other && other.speed > this.gcfg.swipeOtherHandMaxSpeed) {
          suppressed.push({ t: id.t, frameId: id.frameId, trackId: e.trackId, cause: label, reason: 'both-hands-moving(clap-like)' });
          continue;
        }
      }
      if (e.name === 'key-down') {
        // forming the long-laugh L or a double V folds fingers too: those are not piano keys
        const own = hands.find((h) => h.trackId === e.trackId);
        // v0.14: the other hand in a V, whichever side it was given (a V pair is symmetric)
        const rightV = hands.some((h) => h.trackId !== e.trackId && h.pose === 'two');
        // a V being formed (index + middle up, ring + pinky folding with the thumb tucked) is not a key either
        const formingV = !!own && own.extension[1] > 0.6 && own.extension[2] > 0.6 && own.extension[3] < 0.45 && own.extension[4] < 0.45 && own.extension[0] < 0.5;
        if ((own && (this.isL(own) || own.pose === 'two' || formingV)) || rightV || (e.trackId !== undefined && this.lpose.get(e.trackId)?.on)) {
          suppressed.push({ t: id.t, frameId: id.frameId, trackId: e.trackId, cause: label, reason: rightV ? 'double-v' : 'l-pose' });
          continue;
        }
        if (r.side === 'Left' && this.cfg.twoHandSize && [...this.moving.values()].some(Boolean)) {
          suppressed.push({ t: id.t, frameId: id.frameId, trackId: e.trackId, cause: label, reason: 'right-holding(two-hand-resize)' });
          continue;
        }
        if (own?.pinchFinger) { suppressed.push({ t: id.t, frameId: id.frameId, trackId: e.trackId, cause: label, reason: 'pinching' }); continue; }
      }
      if (mapped.type === 'PUPPET' && (this.moving.get(e.trackId!) || this.two)) { suppressed.push({ t: id.t, frameId: id.frameId, trackId: e.trackId, cause: label, reason: 'holding-sticker' }); continue; }
      if (mapped.type === 'MOVE_BEGIN' && this.sizeBusy(e.trackId, id.t)) { suppressed.push({ t: id.t, frameId: id.frameId, trackId: e.trackId, cause: label, reason: 'size-gesture' }); continue; }
      if (mapped.type === 'MOVE_BEGIN') this.moving.set(e.trackId!, true);
      actions.push({ ...base, type: mapped.type, side: r.side, trackId: e.trackId, confidence: r.conf, payload: mapped.payload, cause: label });
    }

    // 3b. v0.10 two-hand resize (the common XR "two-handed scale"): the right hand holds a sticker with a pinch;
    //     a left thumb-index pinch then scales it by the distance between the two pinch points, relative to the
    //     distance when the left pinch closed. Opening the left pinch keeps the size; pinch again to keep going
    //     (like re-gripping), so there is no upper limit and no "hand coming back" problem.
    if (this.cfg.twoHandSize) {
      const Rh = hands.find((h) => this.moving.get(h.trackId) && roleOf(h.trackId).side === 'Right');
      const Lh = hands.find((h) => roleOf(h.trackId).side === 'Left');
      const lp = !!Lh && Lh.pinchFinger === 1;
      const dist = () => Math.max(1, Math.hypot(Lh!.pinchPointUser.x - Rh!.pinchPointUser.x, Lh!.pinchPointUser.y - Rh!.pinchPointUser.y));
      if (this.two) {
        const tw = this.two;
        const held = !!Rh && Rh.trackId === tw.rightTid;
        if (lp && Lh!.trackId === tw.leftTid) tw.lastLeft = id.t;
        if (!held || id.t - tw.lastLeft > 120) {
          actions.push({ ...base, type: 'SCALE', side: 'Both', trackId: tw.rightTid, confidence: 1, payload: { ratio: tw.ratio, locked: 1 }, cause: held ? 'two-hand-left-release' : 'two-hand-right-release' });
          this.two = null;
        } else if (lp) {
          const d = dist();
          const raw = Math.max(0.05, Math.min(30, d / tw.d0));
          tw.ratio += (raw - tw.ratio) * 0.5;
          const dir = d > tw.prevD + 2 ? 1 : d < tw.prevD - 2 ? -1 : 0;
          tw.prevD = d;
          actions.push({ ...base, type: 'SCALE', side: 'Both', trackId: tw.rightTid, confidence: 1, payload: { ratio: tw.ratio, dir }, cause: 'two-hand' });
        }
      } else if (Rh && lp && !globalHold) {
        const d = dist();
        this.two = { rightTid: Rh.trackId, leftTid: Lh!.trackId, d0: Math.max(40, d), ratio: 1, prevD: d, lastLeft: id.t };
        actions.push({ ...base, type: 'SCALE', side: 'Both', trackId: Rh.trackId, confidence: 1, payload: { ratio: 1, phase: 'begin' }, cause: 'two-hand-begin' });
      }
    }

    // 4. continuous values
    for (const h of hands) {
      const r = roleOf(h.trackId);
      if (r.side !== 'Right') continue;
      // 4a. size gesture (uniform mode): enter on a thumb+index C held still, or on the cupped hand opening and
      //     closing its gap in place; while active, the gap sets the size relative to where it started.
      if (this.cfg.oneHandSize && this.cfg.cshapeMode === 'uniform' && !this.moving.get(h.trackId) && !globalHold) {
        const z = this.sizeOf(h.trackId, id.t);
        z.lastSeen = id.t;
        if (h.pinchFinger) z.gaps = []; // a pinch and its release are not a C gesture
        if (h.pose === 'fist') z.fistT = id.t; // a fist opening (scatter) is not a C gesture either
        z.gaps.push({ t: id.t, g: h.cSpread, x: h.userCenter.x / h.size, y: h.userCenter.y / h.size, sp: h.speed });
        while (z.gaps.length > 2 && id.t - z.gaps[0].t > 1200) z.gaps.shift();
        const recent = (ms: number) => z.gaps.filter((q) => id.t - q.t <= ms);
        const range = (q: typeof z.gaps) => (q.length ? Math.max(...q.map((p) => p.g)) - Math.min(...q.map((p) => p.g)) : 0);
        if (h.pose === 'cshape' && h.speed < this.cfg.stretchMaxHandSpeed) { if (z.cshapeSince < 0) z.cshapeSince = id.t; } else z.cshapeSince = -1;
        if (!z.active) {
          const w = recent(this.cfg.sizeWindowMs);
          const travel = w.length ? Math.hypot(w[w.length - 1].x - w[0].x, w[w.length - 1].y - w[0].y) : 9;
          // the gap closes AND opens again (one turn) with the hand kept in place, no pinch in between: a single
          // closing is just the approach to a pinch
          let turns = 0, dir = 0, hi = w.length ? w[0].g : 0, lo = hi, ext = hi;
          const th = this.cfg.sizeGapRange * 0.6;
          for (const q of w) {
            if (dir === 0) {
              hi = Math.max(hi, q.g); lo = Math.min(lo, q.g);
              if (q.g < hi - th) { dir = -1; ext = q.g; } else if (q.g > lo + th) { dir = 1; ext = q.g; }
            } else if (dir === 1) { if (q.g > ext) ext = q.g; else if (q.g < ext - th) { turns++; dir = -1; ext = q.g; } }
            else { if (q.g < ext) ext = q.g; else if (q.g > ext + th) { turns++; dir = 1; ext = q.g; } }
          }
          const calm = w.every((q) => q.sp < 2);
          // cupped C = the four fingers out together (a thumb+index "C" with the others folded no longer counts)
          const cupped = h.extension.slice(1).filter((e) => e > 0.55).length >= 3;
          const oscillating = w.length >= 5 && turns >= 1 && range(w) >= this.cfg.sizeGapRange && travel < 1 && calm && !h.pinchFinger && cupped;
          const cshapeHeld = this.cfg.sizeFromThumbIndex && z.cshapeSince >= 0 && id.t - z.cshapeSince >= this.cfg.stretchArmMs;
          // the hand must be ON a sticker (the app tells which); far from every sticker it does nothing
          const onSticker = !this.sizeTargetAt || this.sizeTargetAt(h.userCenter.x, h.userCenter.y, h.size);
          if (!h.pinchFinger && h.pose !== 'fist' && id.t >= z.blockUntil && onSticker && (oscillating || cshapeHeld) && id.t - z.fistT > this.cfg.sizeWindowMs) {
            // v0.9 joystick: the gap the hand settles at is "neutral"; wider than that grows, narrower shrinks, at a
            // speed set by how far from neutral it is. Coming back to neutral just stops (it no longer undoes the size)
            const wg = recent(this.cfg.sizeWindowMs).map((q) => q.g).sort((a, b) => a - b);
            z.active = true; z.g0 = Math.max(0.15, oscillating && wg.length ? wg[Math.floor(wg.length / 2)] : h.cSpread); z.hist = []; z.startT = id.t;
            z.ln = 0; z.gs = h.cSpread; z.lastT = id.t; z.neutralSince = -1;
            this.palmSince.delete(h.trackId);
            actions.push({ ...base, type: 'SCALE', side: 'Right', trackId: h.trackId, confidence: r.conf, payload: { ratio: 1, phase: 'begin' }, cause: oscillating ? 'gap-open-close' : 'cshape-begin' });
          }
        } else {
          const dt = Math.min(0.1, Math.max(0, (id.t - z.lastT) / 1000));
          z.lastT = id.t;
          z.gs += (h.cSpread - z.gs) * 0.45; // light smoothing of the gap
          const dev = Math.log(Math.max(0.05, z.gs) / z.g0);
          const dz = this.cfg.sizeDeadZone;
          const dir = dev > dz ? 1 : dev < -dz ? -1 : 0;
          const rate = dir === 0 ? 0 : dir * Math.min(this.cfg.sizeMaxRate, this.cfg.sizeGain * (Math.abs(dev) - dz));
          z.ln = Math.max(Math.log(0.1), Math.min(Math.log(40), z.ln + rate * dt));
          if (dir === 0) { if (z.neutralSince < 0) z.neutralSince = id.t; } else z.neutralSince = -1;
          const ratio = Math.exp(z.ln);
          const rest = z.neutralSince >= 0 && id.t - z.neutralSince >= this.cfg.sizeSteadyMs && id.t - z.startT > 800;
          const abort = !!h.pinchFinger || h.pose === 'fist' || h.speed > this.cfg.stretchMaxHandSpeed * 1.7;
          if (rest || abort) {
            // nothing to roll back any more: the size shown is the size kept
            z.active = false; z.blockUntil = id.t + 500; z.cshapeSince = -1;
            this.scaleEndT.set(h.trackId, id.t);
            actions.push({ ...base, type: 'SCALE', side: 'Right', trackId: h.trackId, confidence: r.conf, payload: { ratio, locked: 1 }, cause: rest ? 'size-rest-lock' : 'size-end-lock' });
          } else {
            z.hist.push({ t: id.t, v: ratio });
            while (z.hist.length > 2 && id.t - z.hist[0].t > 2000) z.hist.shift();
            actions.push({ ...base, type: 'SCALE', side: 'Right', trackId: h.trackId, confidence: r.conf, payload: { ratio, dir }, cause: 'size' });
            continue;
          }
        }
        if (z.active || id.t < z.blockUntil) continue;
      }
      // a pinch whose start was suppressed (e.g. identity briefly unsure right after a fast slap) still grabs
      // once the side is confirmed again
      if (!this.moving.get(h.trackId) && h.pinchFinger === 1 && h.pinchHeldMs < 1500 && !globalHold && !this.sizeBusy(h.trackId, id.t)) {
        this.moving.set(h.trackId, true);
        actions.push({ ...base, type: 'MOVE_BEGIN', side: 'Right', trackId: h.trackId, confidence: r.conf, cause: 'pinch-late' });
      }
      if (this.moving.get(h.trackId)) {
        actions.push({ ...base, type: 'MOVE', side: 'Right', trackId: h.trackId, confidence: r.conf, payload: { x: h.pinchPointUser.x, y: h.pinchPointUser.y }, cause: 'pinch-drag' });
      } else if (this.cfg.rightCShape && this.cfg.cshapeMode === 'axes' && h.pose === 'cshape' && !globalHold && !this.scale.get(h.trackId)?.armed) {
        // C-shape opened sideways controls width, opened up/down controls height. The axis is decided in the
        // first frames and then locked for the whole gesture; the value is clamped; fast hand motion is ignored.
        let st = this.stretch.get(h.trackId);
        if (!st) { st = { axis: null, votes: [], hist: [], lastT: id.t, stillSince: id.t, spread0: 0 }; this.stretch.set(h.trackId, st); }
        st.lastT = id.t;
        // arming needs a still hand; once running, only clearly fast motion is ignored
        if (h.speed > (st.axis ? this.cfg.stretchMaxHandSpeed * 2 : this.cfg.stretchMaxHandSpeed)) { st.stillSince = id.t; continue; }
        if (!st.axis && id.t - st.stillSince < this.cfg.stretchArmMs) continue;
        if (!st.axis) {
          st.votes.push(Math.abs(h.thumbIndex.y) > Math.abs(h.thumbIndex.x) * 1.2 ? 1 : 0);
          if (st.votes.length >= 3) st.axis = st.votes.reduce((a, b) => a + b, 0) >= 2 ? 'Y' : 'X';
          else continue;
        }
        const v = Math.max(this.cfg.stretchMin, Math.min(this.cfg.stretchMax, h.cSpread * this.cfg.stretchGain));
        st.hist.push({ t: id.t, v });
        while (st.hist.length > 2 && id.t - st.hist[0].t > 2000) st.hist.shift();
        actions.push({ ...base, type: st.axis === 'Y' ? 'STRETCH_Y' : 'STRETCH_X', side: 'Right', trackId: h.trackId, confidence: r.conf, payload: { value: v }, cause: st.axis === 'Y' ? 'cshape-vertical' : 'cshape-horizontal' });
      }
    }
    // uniform scale (right): fist held still -> opening the hand scales -> hold still to lock
    if (this.cfg.rightScale) {
      const seenS = new Set<number>();
      for (const h of hands) {
        const r = roleOf(h.trackId);
        if (r.side !== 'Right' || this.moving.get(h.trackId) || globalHold) continue;
        seenS.add(h.trackId);
        let sc = this.scale.get(h.trackId);
        if (!sc) { sc = { fistSince: -1, armed: false, hist: [], stableSince: id.t, done: false }; this.scale.set(h.trackId, sc); }
        if (h.pose === 'fist' && h.speed < this.cfg.stretchMaxHandSpeed) {
          if (sc.fistSince < 0) sc.fistSince = id.t;
          if (!sc.armed && id.t - sc.fistSince >= this.cfg.scaleArmMs) { sc.armed = true; sc.hist = []; sc.done = false; sc.stableSince = id.t; }
          continue;
        }
        sc.fistSince = -1;
        if (!sc.armed || sc.done) continue;
        if (h.speed > this.cfg.stretchMaxHandSpeed * 2) { sc.armed = false; continue; }
        const o = Math.max(0, Math.min(1, (h.extension[1] + h.extension[2] + h.extension[3] + h.extension[4]) / 4));
        const v = this.cfg.scaleMin + (this.cfg.scaleMax - this.cfg.scaleMin) * o;
        const prev = sc.hist[sc.hist.length - 1];
        if (!prev || Math.abs(prev.o - o) > 0.06) sc.stableSince = id.t;
        sc.hist.push({ t: id.t, v, o });
        if (sc.hist.length > 90) sc.hist.shift();
        if (id.t - sc.stableSince >= this.cfg.scaleLockMs && sc.hist.length > 3) {
          sc.done = true; sc.armed = false;
          actions.push({ ...base, type: 'SCALE', side: 'Right', trackId: h.trackId, confidence: r.conf, payload: { value: v, locked: 1 }, cause: 'scale-hold-lock' });
        } else {
          actions.push({ ...base, type: 'SCALE', side: 'Right', trackId: h.trackId, confidence: r.conf, payload: { value: v }, cause: 'fist-opening' });
        }
      }
      // hand vanished mid-gesture: keep the last value that was held still for a moment
      for (const [tid, sc] of this.scale) {
        if (seenS.has(tid)) continue;
        this.scale.delete(tid);
        if (sc.armed && sc.hist.length) {
          const cut = sc.hist[sc.hist.length - 1].t - this.cfg.stretchLockMs;
          let keep = sc.hist[0];
          for (const q of sc.hist) if (q.t <= cut) keep = q;
          actions.push({ ...base, type: 'SCALE', side: 'Right', trackId: tid, confidence: 1, payload: { value: keep.v, locked: 1 }, cause: 'scale-lost-lock' });
        }
      }
    }
    // C-shape finished (or hand gone): lock the size the hand HELD, not the size while the fingers were closing
    // the C-shape pose can flicker for a frame or two: keep the gesture alive through short gaps (not through a pinch)
    const live = new Set(hands.filter((h) => h.pose === 'cshape' || (!h.pinchFinger && id.t - (this.stretch.get(h.trackId)?.lastT ?? -1e9) <= this.cfg.cshapeGapMs)).map((h) => h.trackId));
    for (const [tid, st] of this.stretch) {
      if (live.has(tid)) continue;
      this.stretch.delete(tid);
      if (!st.axis || !st.hist.length) continue;
      const cut = st.lastT - this.cfg.stretchLockMs;
      let keep = st.hist[0];
      for (const q of st.hist) if (q.t <= cut) keep = q;
      this.scaleEndT.set(tid, id.t);
      if (st.axis === 'U') actions.push({ ...base, type: 'SCALE', side: 'Right', trackId: tid, confidence: 1, payload: { ratio: keep.v, locked: 1 }, cause: 'cshape-end-lock' });
      else actions.push({ ...base, type: st.axis === 'Y' ? 'STRETCH_Y' : 'STRETCH_X', side: 'Right', trackId: tid, confidence: 1, payload: { value: keep.v, locked: 1 }, cause: 'cshape-end-lock' });
    }

    // size gesture: hand gone while resizing -> keep the value from just before it disappeared
    for (const [tid, z] of this.size) {
      if (id.t - z.lastSeen > 300) {
        if (z.active) {
          const keep = Math.exp(z.ln);
          actions.push({ ...base, type: 'SCALE', side: 'Right', trackId: tid, confidence: 0, payload: { ratio: keep, locked: 1 }, cause: 'size-hand-gone' });
        }
        this.size.delete(tid);
      }
    }
    // 6. v0.8 extra sounds and the wave
    {
      const c = this.cfg;
      const sideOf = (h: HandContinuous) => roleOf(h.trackId).side;
      // long laugh: left L held -> loop slot 8; stops once the L is gone for a moment (or the hand leaves)
      for (const h of hands) {
        if (sideOf(h) !== 'Left') continue;
        let z = this.lpose.get(h.trackId);
        if (!z) { z = { since: -1, on: false, lastL: -1e9 }; this.lpose.set(h.trackId, z); }
        if (this.isL(h)) { if (z.since < 0) z.since = id.t; z.lastL = id.t; } else z.since = -1;
        if (!z.on && z.since >= 0 && id.t - z.since >= c.lposeArmMs && !globalHold) {
          z.on = true;
          actions.push({ ...base, type: 'PLAY_SOUND', side: 'Left', trackId: h.trackId, confidence: 1, payload: { slot: 8, loop: 1, scheme: 'l-pose' }, cause: 'l-pose-hold' });
        }
      }
      for (const [tid, z] of this.lpose) {
        const seen = hands.some((h) => h.trackId === tid);
        if (z.on && (id.t - z.lastL > c.lposeGraceMs || !seen)) {
          z.on = false;
          actions.push({ ...base, type: 'STOP_SOUND', side: 'Left', trackId: tid, confidence: 1, payload: { slot: 8 }, cause: seen ? 'l-pose-end' : 'hand-gone' });
        }
        if (!seen && !z.on) this.lpose.delete(tid);
      }
      // both hands in a V at the same time -> slot 6, once until one of them lets go
      // v0.14: any two hands in a V (no left / right needed: the sides are often still unsure while the hands rise)
      const bothV = hands.filter((h) => h.pose === 'two').length >= 2;
      if (bothV && !this.vFired && !globalHold) {
        this.vFired = true; this.vOffSince = -1;
        actions.push({ ...base, type: 'PLAY_SOUND', side: 'Both', confidence: 1, payload: { slot: 6, scheme: 'double-v' }, cause: 'double-v' });
      } else if (!bothV && this.vFired) {
        if (this.vOffSince < 0) this.vOffSince = id.t;
        if (id.t - this.vOffSince > 300) this.vFired = false;
      } else if (bothV) this.vOffSince = -1;
      // v0.9: right fist, then the hand opens (fingers spring out) -> scatter every sticker (the wave is gone: it
      // fired while slapping)
      for (const h of hands) {
        if (sideOf(h) !== 'Right') { this.burst.delete(h.trackId); continue; }
        let w = this.burst.get(h.trackId);
        if (!w) { w = { fistSince: -1, fistEnd: -1, lastFire: -1e9 }; this.burst.set(h.trackId, w); }
        if (h.pose === 'fist') { if (w.fistSince < 0) w.fistSince = id.t; w.fistEnd = id.t; continue; }
        const wasFist = w.fistSince >= 0 && w.fistEnd - w.fistSince >= c.burstFistMs;
        const open = h.extension.slice(1).filter((e) => e > 0.6).length >= 3 && !h.pinchFinger;
        if (wasFist && open && id.t - w.fistEnd <= c.burstOpenMs && id.t - w.lastFire > 800 && !this.moving.get(h.trackId) && !globalHold && !this.sizeBusy(h.trackId, id.t)) {
          w.lastFire = id.t; w.fistSince = -1;
          actions.push({ ...base, type: 'SCATTER', side: 'Right', trackId: h.trackId, confidence: r0(roleOf(h.trackId).conf), cause: 'fist-open' });
        } else if (id.t - w.fistEnd > c.burstOpenMs) w.fistSince = -1;
      }
    }
    // 5. follow the palm (right): open palm facing the camera, held still -> summon; ends when the hand is
    //    gone for followLossMs or the hand pinches (grabbing something else).
    if (this.cfg.follow) {
      // v0.14: a hand whose side is still being confirmed counts when the model calls it right and no other hand is
      // the confirmed right one (a fast or newly raised right hand is "unknown" for a few frames: it made the palm
      // sticker come late or drop off)
      const confirmedRight = hands.some((q) => roleOf(q.trackId).side === 'Right');
      const likelyRight = (tid: number) => {
        const r = roleOf(tid);
        if (r.side === 'Right') return true;
        if (r.side === 'Left' || confirmedRight || id.multiPersonSuspected) return false;
        const tr = byId.get(tid);
        return !!tr && tr.observed && tr.normalizedLabel === 'Right';
      };
      // the followed hand came back under a new track (fast motion breaks tracks): keep following it
      if (this.follow && !hands.some((q) => q.trackId === this.follow!.trackId)) {
        const again = hands.find((q) => likelyRight(q.trackId) && !this.moving.get(q.trackId));
        if (again) this.follow.trackId = again.trackId;
      }
      for (const h of hands) {
        const r = roleOf(h.trackId);
        const following = this.follow?.trackId === h.trackId;
        if (!likelyRight(h.trackId)) continue;
        if (following) {
          this.follow!.lastSeen = id.t;
          if (this.moving.get(h.trackId)) {
            actions.push({ ...base, type: 'FOLLOW_END', side: 'Right', trackId: h.trackId, confidence: r.conf, cause: 'pinch' });
            this.follow = null;
          } else {
            actions.push({ ...base, type: 'FOLLOW', side: 'Right', trackId: h.trackId, confidence: r.conf, payload: { x: h.userCenter.x, y: h.userCenter.y, size: h.size }, cause: 'palm' });
          }
          continue;
        }
        const ok = h.pose === 'open' && h.speed < this.cfg.followArmSpeed && h.palmRatio >= this.cfg.followMinPalmRatio &&
          !this.moving.get(h.trackId) && !this.stretch.has(h.trackId) && !globalHold && !this.sizeBusy(h.trackId, id.t) && this.gapSteady(h.trackId, id.t) &&
          id.t - (this.scaleEndT.get(h.trackId) ?? -1e9) > this.cfg.followAfterScaleMs;
        if (!ok) { this.palmSince.delete(h.trackId); continue; }
        const since = this.palmSince.get(h.trackId) ?? id.t;
        this.palmSince.set(h.trackId, since);
        if (id.t - since >= this.cfg.followArmMs && !this.follow) {
          this.follow = { trackId: h.trackId, lastSeen: id.t };
          this.palmSince.delete(h.trackId);
          actions.push({ ...base, type: 'FOLLOW_START', side: 'Right', trackId: h.trackId, confidence: r.conf, payload: { x: h.userCenter.x, y: h.userCenter.y, size: h.size }, cause: 'open-palm-hold' });
        }
      }
      if (this.follow && id.t - this.follow.lastSeen > this.cfg.followLossMs) {
        actions.push({ ...base, type: 'FOLLOW_END', side: 'Right', trackId: this.follow.trackId, confidence: 0, cause: 'hand-gone' });
        this.follow = null;
      }
    }
    return { actions, suppressed };
  }

  private map(e: GestureEvent, side: PhysicalSide): { type: Action['type']; payload?: Record<string, number | string> } | null {
    // map by the side the event WOULD route to; when side is Unknown we still report it as suppressed
    const candidates = side === 'Unknown' ? ['Left', 'Right'] : [side];
    for (const s of candidates) {
      // v0.8: a fist on either hand (any scheme) plays slot 5; the cat paw has no sound of its own any more
      if (e.name === 'pose-start' && e.detail === 'fist' && (s === 'Left' || s === 'Right')) return { type: 'PLAY_SOUND', payload: { slot: 5, scheme: 'fist' } };
      if (s === 'Left') {
        if (this.cfg.leftScheme === 'piano') {
          if (e.name === 'key-down') return { type: 'PLAY_SOUND', payload: { slot: Number(e.detail), scheme: 'piano', tip: Number(e.data?.tip ?? -1) } };
          continue;
        }
        if (this.cfg.leftScheme === 'flexion') {
          if (e.name === 'flex-start') return { type: 'PLAY_SOUND', payload: { slot: Number(e.detail), scheme: 'flexion' } };
          continue;
        }
        if (e.name === 'pinch-start') return { type: 'PLAY_SOUND', payload: { slot: Number(e.detail), scheme: 'pinch' } };
      } else {
        if (e.name === 'swipe-left' && this.cfg.rightSwipe) return { type: 'PREVIOUS_STICKER' };
        if (e.name === 'swipe-right' && this.cfg.rightSwipe) return { type: 'NEXT_STICKER' };
        if (e.name === 'pinch-start' && e.detail === '1') return { type: 'MOVE_BEGIN' };
        if (e.name === 'key-down' && this.cfg.rightPuppets) return { type: 'PUPPET', payload: { finger: Number(e.data?.tip ?? -1) } };
      }
    }
    return null;
  }
}
