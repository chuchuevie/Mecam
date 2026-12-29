/**
 * Laugh effects (v0.9), drawn over everything, not part of the sticker world (they cannot be grabbed or slapped):
 *   - burst: laughing stickers shoot out of the mouth, more keep spraying out while the laugh goes on, then they fly
 *     off and fade when it ends;
 *   - orbit: laughing stickers circle around the face (left L held), spinning off when it ends.
 * Coordinates are user-space px (selfie view), like the world.
 */
export interface FxCenter { x: number; y: number; size: number }

interface Part {
  def: string; mode: 'burst' | 'orbit';
  x: number; y: number; vx: number; vy: number;
  ang: number; spin: number; scale: number; born: number;
  phase: number; // orbit angle offset
  dying: number; // time it started leaving (0 = alive)
  /** how long a burst / pop part lives (ms) */
  life?: number;
  /** v0.12 pop: fixed size in px (longest side) instead of scale x base size */
  px?: number;
  /** v0.15 easter egg: rides on a ring around the face (r = radius in face sizes; 0 = on the face) */
  ring?: { r: number; speed: number };
}

const DRAG = 2.6; // 1/s, burst particles slow down after the spray

export class LaughFx {
  parts: Part[] = [];
  private burstOn = false;
  private orbitOn = false;
  private lastSpray = 0;
  private defs: string[] = [];
  private center: FxCenter | null = null;
  private orbitAng = 0;
  private lastT = 0;
  W = 1280; H = 720;

  private burstDefs: string[] = [];
  /** orbit uses the laughing ones; the mouth stream uses every built-in sticker */
  setDefs(defs: string[], burstDefs: string[] = defs) { this.defs = defs; this.burstDefs = burstDefs.length ? burstDefs : defs; }
  get busy() { return this.parts.length > 0; }
  get orbiting() { return this.orbitOn; }

  private spray(c: FxCenter, n: number, now: number) {
    if (!this.burstDefs.length) return;
    const mx = c.x, my = c.y + c.size * 0.22; // from the mouth
    for (let i = 0; i < n; i++) {
      // mostly outward and upward, like something bursting out
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.7;
      const sp = (1100 + Math.random() * 1000) * Math.max(0.6, c.size / 220);
      this.parts.push({
        def: this.burstDefs[Math.floor(Math.random() * this.burstDefs.length)] ?? this.defs[0], mode: 'burst', x: mx, y: my,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, ang: (Math.random() - 0.5) * 0.6, spin: (Math.random() - 0.5) * 5,
        scale: (0.75 + Math.random() * 0.55) * Math.max(0.8, c.size / 200), born: now, phase: 0, dying: 0,
      });
    }
    // never let it pile up: the oldest leave first
    const live = this.parts.filter((p) => p.mode === 'burst' && !p.dying);
    for (let i = 0; i < live.length - 22; i++) live[i].dying = now;
    this.lastSpray = now;
  }

  /** v0.12: one picture pops up at (x, y), bounces in, wobbles, and fades after lifeMs */
  popAt(def: string, x: number, y: number, px: number, lifeMs: number, now: number) {
    this.parts.push({ def, mode: 'burst', x, y, vx: 0, vy: -60, ang: (Math.random() - 0.5) * 0.3, spin: (Math.random() - 0.5) * 0.6, scale: 1, born: now, phase: Math.random() * 6, dying: 0, life: lifeMs, px });
  }
  /**
   * v0.15 double-V easter egg around the face: the pictures ride a tight ring (or, with r = 0, one covers the face),
   * follow the face, and fly off after lifeMs.
   */
  ringAround(defs: string[], c: FxCenter, now: number, o: { r: number; px: number; lifeMs: number; speed?: number }) {
    if (!this.center) this.center = { ...c }; else this.follow(c);
    defs.forEach((def, i) => this.parts.push({
      def, mode: 'burst', x: c.x, y: c.y, vx: 0, vy: 0, ang: 0, spin: 0, scale: 1, born: now,
      phase: (i / Math.max(1, defs.length)) * Math.PI * 2, dying: 0, life: o.lifeMs, px: o.px, ring: { r: o.r, speed: o.speed ?? 1.6 },
    }));
  }
  startBurst(c: FxCenter, now: number) { this.center = c; this.burstOn = true; this.spray(c, 8, now); }
  stopBurst(now: number) { this.burstOn = false; for (const p of this.parts) if (p.mode === 'burst' && !p.dying) p.dying = now; }

  startOrbit(c: FxCenter, now: number) {
    this.center = c; this.orbitOn = true;
    const n = Math.max(4, Math.min(6, this.defs.length + 2));
    for (let i = 0; i < n; i++) {
      this.parts.push({ def: this.defs[i % this.defs.length] ?? '', mode: 'orbit', x: c.x, y: c.y, vx: 0, vy: 0, ang: 0, spin: 0, scale: 0.95 * Math.max(0.8, c.size / 200), born: now, phase: (i / n) * Math.PI * 2, dying: 0 });
    }
  }
  stopOrbit(now: number) {
    this.orbitOn = false;
    for (const p of this.parts) if (p.mode === 'orbit' && !p.dying) {
      // fling them outward along the circle
      const dx = p.x - (this.center?.x ?? p.x), dy = p.y - (this.center?.y ?? p.y), d = Math.hypot(dx, dy) || 1;
      p.vx = (dx / d) * 1400; p.vy = (dy / d) * 1400; p.dying = now; p.mode = 'burst';
    }
  }

  /** the face (or hand) the effect is around; smoothed so the ring does not jitter */
  follow(c: FxCenter | null) {
    if (!c) return;
    if (!this.center) { this.center = { ...c }; return; }
    const k = 0.35;
    this.center.x += (c.x - this.center.x) * k; this.center.y += (c.y - this.center.y) * k; this.center.size += (c.size - this.center.size) * k;
  }

  step(now: number) {
    const dt = this.lastT ? Math.min(0.05, Math.max(0, (now - this.lastT) / 1000)) : 0;
    this.lastT = now;
    // a steady stream out of the mouth while the laugh goes on
    if (this.burstOn && this.center && now - this.lastSpray > 170) this.spray(this.center, 1 + (Math.random() < 0.35 ? 1 : 0), now);
    for (const p of this.parts) if (p.mode === 'burst' && !p.dying && now - p.born > (p.life ?? 2000)) p.dying = now;
    this.orbitAng += dt * 1.9;
    const c = this.center;
    for (const p of this.parts) {
      if (p.ring && c && !p.dying) {
        const a = ((now - p.born) / 1000) * p.ring.speed + p.phase;
        const k = Math.min(1, (now - p.born) / 350);
        const r = p.ring.r * c.size;
        p.x = c.x + Math.cos(a) * r * k; p.y = c.y + Math.sin(a) * r * k;
        p.ang = p.ring.r ? Math.sin(a * 2) * 0.2 : Math.sin((now - p.born) / 260) * 0.08;
        p.vx = -Math.sin(a) * r * p.ring.speed; p.vy = Math.cos(a) * r * p.ring.speed; // the speed it flies off with
        if (!p.ring.r) { p.vx = (Math.random() - 0.5) * 300; p.vy = -500; }
      } else if (p.mode === 'orbit' && c) {
        const r = c.size * 1.45 + 80;
        const a = this.orbitAng + p.phase;
        // ease in from the face to the ring
        const k = Math.min(1, (now - p.born) / 400);
        p.x = c.x + Math.cos(a) * r * k; p.y = c.y + Math.sin(a) * r * 0.85 * k;
        p.ang = Math.sin(a * 2) * 0.25;
      } else {
        p.x += p.vx * dt; p.y += p.vy * dt;
        const damp = Math.exp(-DRAG * dt);
        p.vx *= damp; p.vy *= damp;
        p.ang += p.spin * dt;
        // gentle float once they have slowed down
        if (!p.dying) p.y += Math.sin((now - p.born) / 300 + p.phase) * 8 * dt;
      }
    }
    this.parts = this.parts.filter((p) => !(p.dying && now - p.dying > 700) && p.x > -400 && p.x < this.W + 400 && p.y > -400 && p.y < this.H + 400);
  }

  /** alpha / pop-in scale of a part at time now */
  look(p: Part, now: number) {
    const age = now - p.born;
    const pop = age < 220 ? 0.4 + 0.6 * (1 - (1 - age / 220) ** 3) * 1.12 : 1;
    const alpha = p.dying ? Math.max(0, 1 - (now - p.dying) / 700) : 1;
    return { alpha, k: pop };
  }
}

/**
 * v0.10 right-hand finger puppet: one big sticker over the right hand. It hangs on the hand with springs, so it
 * lags, overshoots and wobbles: moving the hand sideways swings it, moving it toward / away from the camera makes
 * it bounce bigger / smaller, and the fingers opening or closing together squash it like jelly.
 */
export interface PuppetHand { x: number; y: number; size: number; ext: number }

export class HandPuppet {
  def: string | null = null;
  finger = -1;
  x = 0; y = 0; vx = 0; vy = 0;
  s = 0; vs = 0; // size (px, longest side)
  ang = 0; va = 0;
  sq = 0; vsq = 0; // squash: + wider / - taller
  private leaving = false;
  private lastT = 0;
  private lastExt = -1;
  private lostAt = 0;
  get visible() { return !!this.def; }

  show(def: string, finger: number, h: PuppetHand) {
    if (!this.def) { this.x = h.x; this.y = h.y; this.vx = this.vy = 0; this.s = 0; this.vs = 0; }
    this.def = def; this.finger = finger; this.leaving = false;
    this.vs += 900; this.vsq += 6; this.va += (Math.random() - 0.5) * 4; // pop in with a bounce
  }
  hide() { if (this.def) this.leaving = true; }

  step(now: number, h: PuppetHand | null) {
    const dt = this.lastT ? Math.min(0.04, Math.max(0, (now - this.lastT) / 1000)) : 0;
    this.lastT = now;
    if (!this.def || dt === 0) return;
    if (!h) { if (!this.lostAt) this.lostAt = now; if (now - this.lostAt > 600) this.leaving = true; } else this.lostAt = 0;
    const tx = h ? h.x : this.x, ty = h ? h.y - h.size * 0.15 : this.y;
    const ts = this.leaving ? 0 : h ? h.size * 2.6 : this.s;
    // underdamped springs = the bounce
    const K = 170, D = 11, KS = 140, DS = 9, KA = 120, DA = 7, KQ = 260, DQ = 8;
    const ax = K * (tx - this.x) - D * this.vx, ay = K * (ty - this.y) - D * this.vy;
    this.vx += ax * dt; this.vy += ay * dt; this.x += this.vx * dt; this.y += this.vy * dt;
    this.vs += (KS * (ts - this.s) - DS * this.vs) * dt; this.s += this.vs * dt;
    // sideways speed tilts it, sudden stops shake it
    this.va += (KA * (-this.vx * 0.0006 - this.ang) - DA * this.va) * dt; this.ang += this.va * dt;
    this.vsq += (-KQ * this.sq - DQ * this.vsq) * dt; this.sq += this.vsq * dt;
    this.vsq += (Math.abs(ax) - Math.abs(ay)) * 0.000012;
    // the other fingers opening / closing together: jelly squash
    if (h) { if (this.lastExt >= 0) this.vsq += ((h.ext - this.lastExt) / dt) * 0.35; this.lastExt = h.ext; }
    this.ang = Math.max(-0.6, Math.min(0.6, this.ang)); this.sq = Math.max(-0.35, Math.min(0.35, this.sq));
    if (this.leaving && this.s < 8) { this.def = null; this.finger = -1; this.s = 0; this.lastExt = -1; }
  }
}
