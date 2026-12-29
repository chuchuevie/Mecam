/**
 * Placeholder audio for end-to-end routing tests. All sounds are ORIGINAL synthesized test tones
 * (no third-party or Meme audio). Web Audio: one shared output bus -> master gain -> limiter ->
 * destination, plus a MediaStreamDestination tap reserved for future recording (P6).
 */
export const SOUND_SLOTS = [
  { slot: 1, label: 'T1 pluck (test tone)' },
  { slot: 2, label: 'T2 blip (test tone)' },
  { slot: 3, label: 'T3 noise burst (test tone)' },
  { slot: 4, label: 'T4 chirp (test tone)' },
  { slot: 5, label: 'T5 two-note (test tone)' },
  { slot: 6, label: 'T6 cat-paw glide (test tone)' },
  { slot: 7, label: 'T7 laugh (test tone)' },
  { slot: 8, label: 'T8 long laugh (test tone)' },
];
export const NSLOTS = 8;
/** v0.8: every sound stops (with a short fade) after this many seconds; the face laugh runs a little longer */
export const MAX_SEC: Record<number, number> = { 7: 5 };
export const DEFAULT_MAX_SEC = 3;

export class PlaceholderAudio {
  ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private bus: GainNode | null = null;
  recordTap: MediaStreamAudioDestinationNode | null = null;
  muted = false;
  volume = 0.6;
  cooldownMs = 90;
  maxVoices = 8;
  private last = new Map<number, number>();
  private voices = 0;
  /** v0.8: one voice per slot; a new trigger restarts it (so long sounds never pile up and block others) */
  private live = new Map<number, { src: AudioScheduledSourceNode; g: GainNode }>();
  /** fade out and stop whatever the slot is playing */
  stop(slot: number, fade = 0.12) {
    const v = this.live.get(slot), ctx = this.ctx;
    if (!v || !ctx) return;
    this.live.delete(slot);
    const t = ctx.currentTime;
    try { v.g.gain.cancelScheduledValues(t); v.g.gain.setValueAtTime(v.g.gain.value, t); v.g.gain.linearRampToValueAtTime(0, t + fade); v.src.stop(t + fade + 0.02); } catch { /* already stopped */ }
  }
  stopAll(fade = 0.12) { for (const slot of [...this.live.keys()]) this.stop(slot, fade); }
  isPlaying(slot: number) { return this.live.has(slot); }

  /** Must be called from a user gesture (Start button) to unlock audio. */
  async unlock() {
    if (!this.ctx) {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -6; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.08;
      this.master = ctx.createGain();
      this.bus = ctx.createGain();
      this.bus.connect(this.master);
      this.master.connect(limiter);
      limiter.connect(ctx.destination);
      this.recordTap = ctx.createMediaStreamDestination();
      limiter.connect(this.recordTap);
      this.ctx = ctx;
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
    this.applyVolume();
    return this.ctx.state;
  }

  applyVolume() { if (this.master) this.master.gain.value = this.muted ? 0 : this.volume; }

  /** P2: decoded pack samples per slot; a slot without one falls back to its test tone */
  samples = new Map<number, { buffer: AudioBuffer; rate: number; gain: number }>();

  play(slot: number, opts: { loop?: boolean } = {}): string {
    const ctx = this.ctx, bus = this.bus;
    if (!ctx || !bus) return 'audio-locked';
    const now = performance.now();
    if (now - (this.last.get(slot) ?? -1e9) < this.cooldownMs) return 'cooldown';
    if (opts.loop && this.live.has(slot)) return 'already-looping';
    this.stop(slot, 0.03); // retrigger = restart, never a pile-up
    this.last.set(slot, now);
    const smp = this.samples.get(slot);
    if (smp) {
      const src = ctx.createBufferSource();
      src.buffer = smp.buffer;
      src.playbackRate.value = smp.rate;
      src.loop = !!opts.loop;
      const g = ctx.createGain();
      g.gain.value = smp.gain;
      src.connect(g); g.connect(bus);
      this.voices++;
      const v = { src, g };
      this.live.set(slot, v);
      src.onended = () => { this.voices--; g.disconnect(); if (this.live.get(slot) === v) this.live.delete(slot); };
      src.start();
      if (!opts.loop) {
        // long files are cut at MAX_SEC with a fade; a looping slot plays until stop() (safety cap 60 s)
        const max = MAX_SEC[slot] ?? DEFAULT_MAX_SEC;
        if (smp.buffer.duration / smp.rate > max) {
          const t = ctx.currentTime;
          g.gain.setValueAtTime(smp.gain, t + max - 0.35); g.gain.linearRampToValueAtTime(0, t + max); src.stop(t + max + 0.02);
        }
      } else src.stop(ctx.currentTime + 60);
      return opts.loop ? 'looping-sample' : 'played-sample';
    }
    const t = ctx.currentTime;
    const g = ctx.createGain();
    g.connect(bus);
    this.voices++;
    const end = (d: number) => setTimeout(() => { this.voices--; g.disconnect(); }, d * 1000 + 50);
    const env = (peak: number, a: number, d: number) => { g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + d); };
    if (slot === 3) {
      const len = Math.floor(ctx.sampleRate * 0.25);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = ctx.createBufferSource(); src.buffer = buf;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.8;
      src.connect(f); f.connect(g); env(0.7, 0.003, 0.24); src.start(t); src.stop(t + 0.3); end(0.3);
      return 'played';
    }
    const o = ctx.createOscillator();
    o.connect(g);
    if (slot === 1) { o.type = 'triangle'; o.frequency.setValueAtTime(660, t); env(0.6, 0.004, 0.35); }
    if (slot === 2) { o.type = 'square'; o.frequency.setValueAtTime(990, t); env(0.25, 0.002, 0.12); }
    if (slot === 4) { o.type = 'sawtooth'; o.frequency.setValueAtTime(300, t); o.frequency.exponentialRampToValueAtTime(1500, t + 0.25); env(0.25, 0.01, 0.28); }
    if (slot === 5) { o.type = 'sine'; o.frequency.setValueAtTime(523, t); o.frequency.setValueAtTime(784, t + 0.12); env(0.6, 0.005, 0.34); }
    if (slot === 7 || slot === 8) { o.type = 'square'; for (let i = 0; i < 4; i++) { o.frequency.setValueAtTime(420 - i * 30, t + i * 0.1); } env(0.3, 0.005, 0.42); }
    if (slot === 6) { o.type = 'triangle'; o.frequency.setValueAtTime(560, t); o.frequency.linearRampToValueAtTime(820, t + 0.12); o.frequency.exponentialRampToValueAtTime(480, t + 0.38); env(0.5, 0.02, 0.36); }
    o.start(t); o.stop(t + 0.45); end(0.45);
    return 'played';
  }

  close() { this.ctx?.close(); this.ctx = null; }
}
