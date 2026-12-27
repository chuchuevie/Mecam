/** One Euro filter (Casiez, Roussel, Vogel, CHI 2012). Original implementation. t in seconds. */
export class OneEuro {
  private x: number | null = null;
  private dx = 0;
  private tPrev = 0;
  constructor(public minCutoff = 1.5, public beta = 0.02, public dCutoff = 1) {}
  private alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  filter(v: number, t: number): number {
    if (this.x === null) { this.x = v; this.tPrev = t; return v; }
    const dt = Math.max(1e-4, t - this.tPrev);
    this.tPrev = t;
    const dv = (v - this.x) / dt;
    const ad = this.alpha(this.dCutoff, dt);
    this.dx = ad * dv + (1 - ad) * this.dx;
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    const a = this.alpha(cutoff, dt);
    this.x = a * v + (1 - a) * this.x;
    return this.x;
  }
  reset() { this.x = null; this.dx = 0; }
}
