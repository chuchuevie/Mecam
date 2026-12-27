/**
 * Optional calibration: 3 s LEFT hand only, then 3 s RIGHT hand only. Run the uncalibrated test FIRST.
 * Decides (a) the label convention from the RAW model labels and (b) the sign of the geometric chirality
 * evidence. A mapping is applied only if the observation is stable and consistent; otherwise the
 * calibration FAILS and the root cause still needs investigation (no blanket swap).
 */
import type { ModelLabel } from '../core/types';

export interface CalSample { rawLabel: ModelLabel | null; rawScore: number; geo: number; hands: number }

export interface CalibrationResult {
  ok: boolean;
  labelConvention: 'flip' | 'direct' | null;
  geoSign: 1 | -1 | null;
  details: {
    left: { n: number; rawLeft: number; rawRight: number; rawMissing: number; geoPos: number; geoNeg: number; multiHandFrames: number };
    right: { n: number; rawLeft: number; rawRight: number; rawMissing: number; geoPos: number; geoNeg: number; multiHandFrames: number };
  };
  messages: string[];
}

const summarize = (xs: CalSample[]) => {
  const one = xs.filter((x) => x.hands === 1);
  return {
    n: one.length,
    rawLeft: one.filter((x) => x.rawLabel === 'Left').length,
    rawRight: one.filter((x) => x.rawLabel === 'Right').length,
    rawMissing: one.filter((x) => !x.rawLabel).length,
    geoPos: one.filter((x) => x.geo > 0.08).length,
    geoNeg: one.filter((x) => x.geo < -0.08).length,
    multiHandFrames: xs.length - one.length,
  };
};

export function calibrate(leftPhase: CalSample[], rightPhase: CalSample[], minConsistency = 0.85, minFrames = 30): CalibrationResult {
  const L = summarize(leftPhase), R = summarize(rightPhase);
  const messages: string[] = [];
  const res: CalibrationResult = { ok: false, labelConvention: null, geoSign: null, details: { left: L, right: R }, messages };
  if (L.n < minFrames || R.n < minFrames) { messages.push(`too few single-hand frames (left ${L.n}, right ${R.n}; need ${minFrames} each)`); return res; }
  if (L.multiHandFrames > L.n * 0.2 || R.multiHandFrames > R.n * 0.2) messages.push('many frames with more than one hand: show only the requested hand');

  const fracL = (s: typeof L) => s.rawLeft / s.n;
  const fracR = (s: typeof L) => s.rawRight / s.n;
  // label convention
  if (fracR(L) >= minConsistency && fracL(R) >= minConsistency) res.labelConvention = 'flip';
  else if (fracL(L) >= minConsistency && fracR(R) >= minConsistency) res.labelConvention = 'direct';
  else {
    messages.push(`model labels are NOT consistent enough to calibrate: left phase raw L/R/missing = ${L.rawLeft}/${L.rawRight}/${L.rawMissing}, right phase = ${R.rawLeft}/${R.rawRight}/${R.rawMissing}. ` +
      'Do not apply a blanket swap; investigate (lighting, distance, palm/back view, model).');
  }
  // geometry sign (+ = Left by derivation)
  const gl = L.geoPos / L.n, gr = R.geoNeg / R.n;
  const glr = L.geoNeg / L.n, grr = R.geoPos / R.n;
  if (gl >= 0.7 && gr >= 0.7) res.geoSign = 1;
  else if (glr >= 0.7 && grr >= 0.7) { res.geoSign = -1; messages.push('geometric chirality sign is REVERSED relative to the derivation: check landmark z convention'); }
  else messages.push(`geometric chirality not consistent (left phase +${L.geoPos}/-${L.geoNeg}, right phase +${R.geoPos}/-${R.geoNeg}); geometry stays at its current sign`);

  res.ok = res.labelConvention !== null;
  if (res.labelConvention && res.geoSign === 1 && res.labelConvention === 'direct') messages.push('labels and geometry agree with the default configuration');
  return res;
}
