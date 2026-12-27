/**
 * Open-mouth laugh detector (v0.8, v0.9: start AND end). Input: MediaPipe FaceLandmarker blendshapes for the
 * most prominent face. A laugh starts when the jaw is clearly open AND the mouth corners are pulled up (a smile),
 * both held for a moment. A closed-mouth smile, or an open mouth without a smile, never starts one.
 * v0.9: the laugh then lasts as long as the person keeps laughing (looser thresholds while it runs, and short
 * gaps between "ha"s are bridged), so the app can loop the laugh sound until it ends.
 * Pure logic, so it is tested with synthetic values.
 */
export interface LaughConfig {
  enabled: boolean;
  jawOpen: number; // jawOpen blendshape 0..1 to start
  smile: number; // mean of mouthSmileLeft / mouthSmileRight 0..1 to start
  holdMs: number;
  /** while laughing, these fractions of the start thresholds keep it going */
  keepFrac: number;
  /** the laugh ends after this long below the keep thresholds (bridges the gaps between "ha"s) */
  endMs: number;
  cooldownMs: number;
}

export const DEFAULT_LAUGH: LaughConfig = { enabled: true, jawOpen: 0.32, smile: 0.35, holdMs: 160, keepFrac: 0.55, endMs: 700, cooldownMs: 800 };

export interface FaceSample {
  t: number;
  present: boolean;
  jawOpen: number;
  smile: number;
  /** face centre and size in user space px (selfie view) */
  cx: number; cy: number; size: number;
}

export interface LaughState { level: number; active: boolean }
export type LaughEvent = 'start' | 'end' | null;

export class LaughDetector {
  private since = -1;
  private lowSince = -1;
  private active = false;
  private lastEnd = -1e9;
  state: LaughState = { level: 0, active: false };
  constructor(public cfg: LaughConfig = { ...DEFAULT_LAUGH }) {}
  reset() { this.since = -1; this.lowSince = -1; this.active = false; this.lastEnd = -1e9; this.state = { level: 0, active: false }; }
  get laughing() { return this.active; }

  process(s: FaceSample): LaughEvent {
    const c = this.cfg;
    const jaw = s.present ? s.jawOpen : 0, smile = s.present ? s.smile : 0;
    // 0..1 "how much of a laugh": both parts must be there, the weaker one decides
    const level = s.present ? Math.max(0, Math.min(1, Math.min(jaw / c.jawOpen, smile / c.smile))) : 0;
    let ev: LaughEvent = null;
    if (!this.active) {
      const full = jaw >= c.jawOpen && smile >= c.smile;
      if (full) { if (this.since < 0) this.since = s.t; } else this.since = -1;
      if (c.enabled && full && s.t - this.since >= c.holdMs && s.t - this.lastEnd >= c.cooldownMs) {
        this.active = true; this.lowSince = -1; ev = 'start';
      }
    } else {
      // keep going while it still looks like laughing; mouth closing between "ha"s is bridged by endMs
      const keep = jaw >= c.jawOpen * c.keepFrac && smile >= c.smile * c.keepFrac;
      if (keep) this.lowSince = -1;
      else if (this.lowSince < 0) this.lowSince = s.t;
      if (!c.enabled || (this.lowSince >= 0 && s.t - this.lowSince >= c.endMs)) {
        this.active = false; this.since = -1; this.lastEnd = s.t; ev = 'end';
      }
    }
    this.state = { level, active: this.active };
    return ev;
  }
}
