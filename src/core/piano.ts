/**
 * Finger piano (v0.5 left-hand scheme): no keys on screen. Each finger is its own key, like a left hand on a
 * piano. v0.8 map: thumb 1, index 2, middle 3, ring and pinky together 4 (they move together anyway). A finger "presses" when its tip drops quickly relative to its
 * own knuckle (the finger bends / taps down) while the other fingers stay roughly where they are; it re-arms when it
 * comes back up, so several fingers can play together and a held finger does not repeat.
 * Works with the palm toward the camera (fingers up) and with the hand flat like on a keyboard.
 * The thumb signal also counts folding in (its tip gets closer to its knuckle), since a thumb press moves sideways.
 */
import type { RoutingConfig } from './config';
import type { GestureEvent, IdentityFrame } from './types';

export const FINGER_SLOT = [1, 2, 3, 4, 4]; // thumb, index, middle, ring, pinky -> slot

interface FState { hist: { t: number; v: number[]; cx: number; cy: number }[]; armed: boolean[]; ref: number[]; lastT: number[] }

export class PianoKeys {
  private st = new Map<number, FState>();
  constructor(public cfg: RoutingConfig) {}
  reset() { this.st.clear(); }

  /** per finger: how far the tip sits below its knuckle (hand sizes); for the thumb, tip-to-knuckle vector length */
  private signal(f: NonNullable<IdentityFrame['tracks'][number]['features']>): number[] | null {
    if (!f.tipsUser || !f.mcpUser) return null;
    return f.tipsUser.map((tp, k) => {
      const m = f.mcpUser![k];
      // thumb: it folds from the outside in toward the palm, so its tip gets closer to the pinky knuckle
      return k === 0 ? -Math.hypot(tp.x - f.mcpUser![4].x, tp.y - f.mcpUser![4].y) / f.size : (tp.y - m.y) / f.size;
    });
  }

  process(id: IdentityFrame): GestureEvent[] {
    const out: GestureEvent[] = [];
    const c = this.cfg;
    const seen = new Set<number>();
    for (const tr of id.tracks) {
      const f = tr.features;
      if (!tr.observed || !f) continue;
      const v = this.signal(f);
      if (!v) continue;
      seen.add(tr.trackId);
      let s = this.st.get(tr.trackId);
      if (!s) { s = { hist: [], armed: [true, true, true, true, true], ref: v.slice(), lastT: [-1e9, -1e9, -1e9, -1e9, -1e9] }; this.st.set(tr.trackId, s); }
      s.hist.push({ t: id.t, v, cx: f.userCenter.x / f.size, cy: f.userCenter.y / f.size });
      while (s.hist.length > 2 && id.t - s.hist[0].t > c.pianoWindowMs) s.hist.shift();
      const rise = v.map((x, k) => x - Math.min(...s!.hist.map((h) => h.v[k])));
      // not while the whole hand travels, and not with a fist (cat paw)
      const h0 = s.hist[0];
      const travel = Math.hypot(f.userCenter.x / f.size - h0.cx, f.userCenter.y / f.size - h0.cy);
      const fistLike = [1, 2, 3, 4].filter((j) => f.extension[j] < 0.45).length >= 3;
      if (travel > c.pianoMaxTravel || fistLike) continue;
      const top = Math.max(...rise.slice(1));
      for (let k = 0; k < 5; k++) {
        const need = k === 0 ? c.pianoThumbPress : c.pianoPress;
        if (!s.armed[k]) {
          // re-arm once the finger has come back up (close to where it started the press)
          if (v[k] <= s.ref[k] + need * 0.4) s.armed[k] = true;
          continue;
        }
        if (rise[k] < need) continue;
        // the other fingers must not all move the same way (that is the whole hand / a fist)
        const others = [1, 2, 3, 4].filter((j) => j !== k).map((j) => rise[j]).sort((a, b) => a - b);
        const med = others[Math.floor(others.length / 2)];
        if (med > need * 0.9) continue;
        // a neighbour that is dragged along moves less than the finger that presses
        if (k > 0 && rise[k] < top * 0.7) continue;
        if (id.t - s.lastT[k] < c.pianoCooldownMs) continue;
        s.armed[k] = false;
        s.ref[k] = Math.min(...s.hist.map((h) => h.v[k]));
        s.lastT[k] = id.t;
        // ring and pinky are one key: the partner finger is spent too, so the pair plays once
        if (k >= 3) { const j = k === 3 ? 4 : 3; s.armed[j] = false; s.ref[j] = Math.min(...s.hist.map((h) => h.v[j])); s.lastT[j] = id.t; }
        out.push({ t: id.t, frameId: id.frameId, name: 'key-down', trackId: tr.trackId, detail: String(FINGER_SLOT[k]), data: { tip: k } });
      }
    }
    for (const k of [...this.st.keys()]) if (!seen.has(k)) this.st.delete(k);
    return out;
  }
}
