/**
 * Two-hand clap / palms-joining detector. Uses observed TRACKS (not physical sides), so a clap still
 * works while sides are Unknown.
 *
 * Real camera finding (session S20261201090909, B04): at the moment of contact MediaPipe usually loses
 * BOTH hands (the joined palms are not detected as hands) and the last visible centre distance is still
 * ~3 hand sizes. So contact is accepted either visibly (distance <= contact) or by LOSS: the hands vanish
 * while closing fast from within `lossContactDist`. A visible left-right ORDER flip means crossing -> reject.
 * One event per clap; re-arms only after the hands are seen separated again.
 *
 *  idle -> separated -> approaching -> contact (visible | by-loss) -> fire -> cooldown -> idle
 *                                         \-> reject: crossed | timeout | retreated | lost
 */
import type { ClapConfig } from './config';
import type { GestureEvent, IdentityFrame, TrackSnapshot } from './types';

export type ClapPhase = 'idle' | 'separated' | 'approaching' | 'contact' | 'cooldown';

export interface ClapDiag {
  phase: ClapPhase;
  distance: number | null; // mean-hand-size normalized
  closing: number; // hs/s, positive = approaching
  pair: [number, number] | null;
  lastReject: string;
  /** true while a two-hand global gesture may be forming: role commands should be held */
  active: boolean;
}

export class ClapDetector {
  private phase: ClapPhase = 'idle';
  private pair: [number, number] | null = null;
  private order = 0;
  private lastD: number | null = null;
  private lastT = 0;
  private closing = 0;
  private approachSince = 0;
  private contactSince = 0;
  private byLoss = false;
  private lastMid = { x: 0, y: 0 };
  private lastA = { x: 0, y: 0 };
  private lastB = { x: 0, y: 0 };
  private survivorFar = false;
  private palm = new Map<number, number[]>();
  private minD = Infinity;
  private cooldownUntil = 0;
  private suppressUntil = 0;
  private lastReject = '';
  private armed = true;
  private now = 0;
  constructor(public cfg: ClapConfig) {}

  reset() {
    this.phase = 'idle'; this.pair = null; this.lastD = null; this.armed = true; this.cooldownUntil = 0; this.suppressUntil = 0;
    this.closing = 0; this.byLoss = false; this.lastReject = '';
  }

  process(id: IdentityFrame): { events: GestureEvent[]; diag: ClapDiag } {
    const c = this.cfg;
    const t = id.t;
    this.now = t;
    const events: GestureEvent[] = [];
    const obs = id.tracks.filter((tr) => tr.observed && tr.features);
    for (const o of obs) {
      const h = this.palm.get(o.trackId) ?? [];
      h.push(o.features!.palmRatio);
      if (h.length > 4) h.shift();
      this.palm.set(o.trackId, h);
    }
    if (this.palm.size > 8) for (const k of [...this.palm.keys()].slice(0, this.palm.size - 8)) this.palm.delete(k);
    const reject = (why: string) => { this.lastReject = why; this.phase = 'idle'; this.pair = null; this.lastD = null; this.byLoss = false; };

    if (this.phase === 'cooldown' && t >= this.cooldownUntil) this.phase = 'idle';

    // ---------- contact by loss: waiting for the hands to come back (or not)
    if (this.phase === 'contact' && this.byLoss) {
      if (obs.length === 2) {
        const [a, b] = this.orderedPair(obs);
        const ord = Math.sign(this.signed(a, b));
        if (ord !== 0 && this.order !== 0 && ord !== this.order && this.dist(a, b) > c.contact * 1.5) reject('crossed(after-loss)');
        else this.fire(events, id, 'contact-by-loss');
      } else if (obs.length === 1) {
        // a single detection where the two hands met = joined palms; elsewhere = the other hand just left
        const f = obs[0].features!;
        // merged palms are detected near the meeting point; a hand that simply stayed is near its own last place
        const toMid = Math.hypot(f.center.x - this.lastMid.x, f.center.y - this.lastMid.y);
        const toOwn = Math.min(Math.hypot(f.center.x - this.lastA.x, f.center.y - this.lastA.y), Math.hypot(f.center.x - this.lastB.x, f.center.y - this.lastB.y));
        if (toOwn < toMid) this.survivorFar = true;
        if (!this.survivorFar && t - this.contactSince >= 60) this.fire(events, id, 'contact-by-loss(merged)');
        else if (t - this.contactSince > c.lossGraceMs) reject('one-hand-left');
      } else if (obs.length === 0 && t - this.contactSince >= 400) {
        this.fire(events, id, 'contact-by-loss(hidden)');
      }
      return { events, diag: this.diag() };
    }

    // ---------- pair selection
    let a: TrackSnapshot | undefined, b: TrackSnapshot | undefined;
    if (this.pair) {
      a = obs.find((o) => o.trackId === this.pair![0]);
      b = obs.find((o) => o.trackId === this.pair![1]);
    }
    if ((!a || !b) && obs.length === 2 && (this.phase === 'idle' || this.phase === 'separated' || this.phase === 'cooldown')) {
      [a, b] = obs;
      this.pair = [a.trackId, b.trackId];
      this.lastD = null;
    }

    // ---------- a hand vanished
    if (!a || !b) {
      const lossDist = this.closing >= c.fastClosing ? c.fastLossContactDist : c.lossContactDist;
      const wasClosingFast = this.lastD !== null && this.lastD < lossDist && this.closing >= c.approachSpeed && this.palmsFacing();
      if ((this.phase === 'approaching' || this.phase === 'contact' || this.phase === 'separated') && wasClosingFast && this.armed) {
        this.phase = 'contact';
        this.byLoss = true;
        this.survivorFar = false;
        this.contactSince = t;
        if (!this.order) this.order = -1;
        return { events, diag: this.diag() };
      }
      if (this.phase === 'approaching' || this.phase === 'contact') reject('lost-hand');
      else if (this.phase !== 'cooldown') { this.phase = 'idle'; this.pair = null; }
      this.lastD = null;
      return { events, diag: this.diag() };
    }

    const d = this.dist(a, b);
    this.lastMid = { x: (a.features!.center.x + b.features!.center.x) / 2, y: (a.features!.center.y + b.features!.center.y) / 2 };
    this.lastA = a.features!.center; this.lastB = b.features!.center;
    if (this.lastD !== null && t > this.lastT) {
      const inst = (this.lastD - d) / ((t - this.lastT) / 1000);
      this.closing = this.closing * 0.4 + inst * 0.6;
    } else this.closing = 0;
    this.lastD = d; this.lastT = t;
    const ord = Math.sign(this.signed(a, b));

    if (d > c.separated) this.armed = true;
    if (this.phase === 'cooldown') return { events, diag: this.diag(d) };
    if (this.phase === 'idle' && this.armed && d > c.separated) this.phase = 'separated';
    if (this.phase === 'separated') {
      if (this.closing >= c.approachSpeed && d < Math.max(c.separated * c.approachRangeFactor, c.fastLossContactDist + 0.5)) {
        this.phase = 'approaching'; this.approachSince = t; this.order = ord; this.minD = d;
      }
    }
    if (this.phase === 'approaching') {
      this.minD = Math.min(this.minD, d);
      if (ord !== 0 && ord !== this.order && d > c.contact * 0.5) reject('crossed(before-contact)');
      else if (d <= c.contact) {
        if (this.palmsFacing()) { this.phase = 'contact'; this.byLoss = false; this.contactSince = t; }
        else reject('palms-not-facing(crossing?)');
      }
      else if (this.closing < 0 && d > this.minD + 0.5) reject('retreated-without-contact');
      else if (t - this.approachSince > c.windowMs) reject('timeout(no-contact)');
    }
    if (this.phase === 'contact') {
      this.minD = Math.min(this.minD, d);
      const relSpeed = Math.abs(this.closing);
      if (ord !== 0 && ord !== this.order && d > c.contact * 0.6) reject('crossed(through-contact)');
      else if (d > c.contact * c.bounceFactor) this.fire(events, id, 'bounce');
      else if (t - this.contactSince >= c.holdConfirmMs && relSpeed < c.stallSpeed) this.fire(events, id, 'joined-hold');
      else if (t - this.approachSince > c.windowMs + c.holdConfirmMs) reject('timeout(contact)');
    }
    return { events, diag: this.diag(d) };
  }

  /** palms turned toward each other (edge-on to the camera) for both hands of the pair, from recent frames */
  private palmsFacing(): boolean {
    if (!this.pair) return false;
    const m = this.pair.map((id) => Math.min(...(this.palm.get(id) ?? [Infinity])));
    return m.every((v) => v <= this.cfg.clapMaxPalmRatio);
  }

  private orderedPair(obs: TrackSnapshot[]): [TrackSnapshot, TrackSnapshot] {
    if (this.pair) {
      const a = obs.find((o) => o.trackId === this.pair![0]);
      const b = obs.find((o) => o.trackId === this.pair![1]);
      if (a && b) return [a, b];
    }
    return [obs[0], obs[1]];
  }

  private dist(a: TrackSnapshot, b: TrackSnapshot) {
    const fa = a.features!, fb = b.features!;
    return Math.hypot(fa.center.x - fb.center.x, fa.center.y - fb.center.y) / ((fa.size + fb.size) / 2);
  }

  private signed(a: TrackSnapshot, b: TrackSnapshot) {
    return a.features!.userCenter.x - b.features!.userCenter.x;
  }

  private fire(events: GestureEvent[], id: IdentityFrame, how: string) {
    events.push({ name: 'clap', t: id.t, frameId: id.frameId, detail: how, data: { latencyMs: id.t - this.contactSince } });
    this.phase = 'cooldown';
    this.cooldownUntil = id.t + this.cfg.cooldownMs;
    this.suppressUntil = id.t + this.cfg.suppressAfterMs;
    this.armed = false;
    this.byLoss = false;
    this.lastReject = '';
    this.pair = null;
    this.lastD = null;
  }

  private diag(d: number | null = this.lastD): ClapDiag {
    const active = this.phase === 'approaching' || this.phase === 'contact' || this.now < this.suppressUntil;
    return { phase: this.phase, distance: d, closing: this.closing, pair: this.pair, lastReject: this.lastReject, active };
  }
}
