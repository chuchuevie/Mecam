/**
 * Trial metrics computed from recorded frames. Accuracy is computed over VISIBLE HAND-FRAMES, never
 * from event counts. Correct / Wrong / Unknown are reported separately; "accuracy incl. Unknown"
 * counts Unknown as not-correct; "accuracy among confirmed" ignores Unknown.
 */
import type { FrameRec, TrackRec } from '../diag/record';
import type { Truth } from './cases';

export interface TrialMetrics {
  truth: Truth;
  frames: number;
  durationMs: number;
  visibleHandFrames: number;
  scoredHandFrames: number;
  correct: number;
  wrong: number;
  unknown: number;
  accuracyInclUnknown: number | null;
  accuracyAmongConfirmed: number | null;
  unknownRate: number | null;
  /** unknown rate after the first 500 ms of each visible stretch ("settled" windows) */
  settledUnknownRate: number | null;
  duplicateSideFrames: number;
  identitySwitches: number;
  trackIds: number;
  fragmentation: number;
  acquisitionMs: number[];
  recoveryMs: number[];
  roleMisroutes: number;
  actionsWhileUnresolved: number;
  rawLabelAgreement: number | null;
  upstreamAgreement: number | null;
  /** confirmed hand-frames where the model label AND geometry both strongly contradicted the confirmed side (informative) */
  suspectFrames: number;
  /** visible hand-frames that could not be scored (no ground truth) */
  unscoredHandFrames: number;
  autoVerdict: 'PASS' | 'FAIL' | 'REVIEW';
  notes: string[];
}

const obsTracks = (r: FrameRec) => r.tr.filter((t) => t.obs);

function truthFor(truth: Truth, r: FrameRec, t: TrackRec, cross: (id: number, tt: number) => string | null): string | null {
  if (truth === 'pair-initially-uncrossed' || truth === 'pair-uncrossed-start-end') return cross(t.id, r.t);
  if (truth === 'single:Left') return obsTracks(r).length === 1 ? 'Left' : null;
  if (truth === 'single:Right') return obsTracks(r).length === 1 ? 'Right' : null;
  if (truth === 'pair-uncrossed') {
    const o = obsTracks(r);
    if (o.length === 1) return null; // unknown which hand is visible (e.g. during occlusion)
    if (o.length !== 2) return null;
    const other = o.find((x) => x.id !== t.id)!;
    return t.ux < other.ux ? 'Left' : 'Right';
  }
  return null;
}

export function percentile(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
}

export function computeTrialMetrics(frames: FrameRec[], truth: Truth, rawConvention: 'flip' | 'direct' = 'direct'): TrialMetrics {
  const notes: string[] = [];
  const m: TrialMetrics = {
    truth, frames: frames.length, durationMs: frames.length ? frames[frames.length - 1].t - frames[0].t : 0,
    visibleHandFrames: 0, scoredHandFrames: 0, correct: 0, wrong: 0, unknown: 0,
    accuracyInclUnknown: null, accuracyAmongConfirmed: null, unknownRate: null, settledUnknownRate: null,
    duplicateSideFrames: 0, identitySwitches: 0, trackIds: 0, fragmentation: 0, acquisitionMs: [], recoveryMs: [],
    roleMisroutes: 0, actionsWhileUnresolved: 0, rawLabelAgreement: null, upstreamAgreement: null, suspectFrames: 0, unscoredHandFrames: 0, autoVerdict: 'REVIEW', notes,
  };
  if (!frames.length) { notes.push('no frames'); return m; }

  // crossing truths: positions are trustworthy only while the hands are uncrossed (trial start, and for
  // cross-and-return cases the trial end). A track keeps that truth only until its identity was interrupted
  // (occlusion gap or ambiguous association), because after an interruption the id may sit on the other hand.
  const crossing = truth === 'pair-initially-uncrossed' || truth === 'pair-uncrossed-start-end';
  const startTruth = new Map<number, { side: string; until: number }>();
  const endTruth = new Map<number, { side: string; from: number }>();
  if (crossing) {
    const breaks = new Map<number, number[]>();
    const seen = new Map<number, boolean>();
    for (const r of frames) {
      for (const t of r.tr) {
        if (t.st === 'lost') continue;
        const wasSeen = seen.get(t.id);
        if (!t.obs && wasSeen) (breaks.get(t.id) ?? breaks.set(t.id, []).get(t.id)!).push(r.t);
        if (t.obs && r.amb) (breaks.get(t.id) ?? breaks.set(t.id, []).get(t.id)!).push(r.t);
        seen.set(t.id, t.obs);
      }
    }
    const vote = (list: FrameRec[]) => {
      const votes = new Map<number, number>();
      for (const r of list) {
        const o = obsTracks(r);
        if (o.length !== 2) continue;
        const [a, b] = [...o].sort((x, y) => x.ux - y.ux);
        votes.set(a.id, (votes.get(a.id) ?? 0) + 1);
        votes.set(b.id, (votes.get(b.id) ?? 0) - 1);
      }
      return votes;
    };
    const first = frames.find((r) => obsTracks(r).length === 2);
    if (first) {
      const win = frames.filter((r) => r.t >= first.t && r.t - first.t <= 500);
      const winEnd = win[win.length - 1].t;
      for (const [id, v] of vote(win)) {
        if (v === 0) continue;
        const br = (breaks.get(id) ?? []).find((x) => x > winEnd);
        startTruth.set(id, { side: v > 0 ? 'Left' : 'Right', until: br ?? Infinity });
      }
    }
    if (truth === 'pair-uncrossed-start-end') {
      const last = [...frames].reverse().find((r) => obsTracks(r).length === 2);
      if (last) {
        const win = frames.filter((r) => r.t <= last.t && last.t - r.t <= 500);
        const winStart = win[0].t;
        for (const [id, v] of vote(win)) {
          if (v === 0) continue;
          const brs = (breaks.get(id) ?? []).filter((x) => x < winStart);
          endTruth.set(id, { side: v > 0 ? 'Left' : 'Right', from: brs.length ? brs[brs.length - 1] : -Infinity });
        }
      }
    }
    if (!startTruth.size && !endTruth.size) notes.push('no two-hand frames found: crossing truth unavailable');
  }
  const cross = (id: number, tt: number): string | null => {
    const s = startTruth.get(id);
    if (s && tt < s.until) return s.side;
    const e = endTruth.get(id);
    if (e && tt > e.from) return e.side;
    return null;
  };

  const ids = new Set<number>();
  const lastSide = new Map<number, string>();
  let rawAgree = 0, rawN = 0, upAgree = 0, upN = 0;
  let settledUnknown = 0, settledN = 0;
  // visible-stretch timing per track
  const visibleSince = new Map<number, number>();
  const acquired = new Set<number>();
  const prevObserved = new Map<number, boolean>();
  const occludedAt = new Map<number, number>();
  const notCorrectSince = new Map<number, number>();
  const unscoredInStretch = new Set<number>();

  for (const r of frames) {
    const o = obsTracks(r);
    const conf = o.filter((t) => t.st === 'confirmed').map((t) => t.sd);
    if (new Set(conf).size !== conf.length) m.duplicateSideFrames++;
    for (const t of r.tr) {
      ids.add(t.id);
      if (!t.obs) {
        if (prevObserved.get(t.id)) occludedAt.set(t.id, r.t);
        prevObserved.set(t.id, false);
        continue;
      }
      if (!prevObserved.get(t.id)) { visibleSince.set(t.id, r.t); unscoredInStretch.delete(t.id); }
      prevObserved.set(t.id, true);
      m.visibleHandFrames++;
      // switches: a track's confirmed side changes between Left and Right
      if (t.st === 'confirmed') {
        const prev = lastSide.get(t.id);
        if (prev && prev !== t.sd) m.identitySwitches++;
        lastSide.set(t.id, t.sd);
      }
      if (t.st === 'confirmed' && t.raw && t.rc >= 0.8 && Math.abs(t.g) >= 0.15) {
        const rawPhys = rawConvention === 'flip' ? (t.raw === 'Left' ? 'Right' : 'Left') : t.raw;
        const geoSide = t.g > 0 ? 'Left' : 'Right';
        if (rawPhys === geoSide && rawPhys !== t.sd) m.suspectFrames++;
      }
      const want = truthFor(truth, r, t, cross);
      if (!want) { m.unscoredHandFrames++; unscoredInStretch.add(t.id); continue; }
      m.scoredHandFrames++;
      // if this visible stretch began with frames that could not be scored (e.g. only one hand in a pair case),
      // acquisition is measured from the first scorable frame, not from when the hand appeared
      if (unscoredInStretch.has(t.id)) { visibleSince.set(t.id, r.t); unscoredInStretch.delete(t.id); }
      const got = t.st === 'confirmed' ? t.sd : 'Unknown';
      if (got === 'Unknown') m.unknown++;
      else if (got === want) m.correct++;
      else m.wrong++;
      const since = visibleSince.get(t.id) ?? r.t;
      if (r.t - since > 500) { settledN++; if (got === 'Unknown') settledUnknown++; }
      // acquisition: first correct frame of a visible stretch, measured from when the hand became visible.
      // recovery: after the side was lost (Unknown/wrong) or the hand was occluded, measured from that moment.
      if (got === want && !acquired.has(t.id)) {
        acquired.add(t.id);
        const occ = occludedAt.get(t.id);
        const lostAt = notCorrectSince.get(t.id);
        if (lostAt !== undefined) m.recoveryMs.push(r.t - lostAt);
        else if (occ !== undefined && occ >= frames[0].t) m.recoveryMs.push(r.t - since);
        else m.acquisitionMs.push(r.t - since);
        notCorrectSince.delete(t.id);
      }
      if (got !== want && acquired.has(t.id)) { acquired.delete(t.id); occludedAt.delete(t.id); notCorrectSince.set(t.id, r.t); }
      if (t.raw) {
        const rawPhys = rawConvention === 'flip' ? (t.raw === 'Left' ? 'Right' : 'Left') : t.raw;
        rawN++; if (rawPhys === want) rawAgree++;
      }
    }
    if (r.up && (truth === 'single:Left' || truth === 'single:Right') && r.up.length === 1) {
      upN++; if (r.up[0].h === truth.slice(7)) upAgree++;
    }
    for (const a of r.act) {
      if (a.side === 'Both' || a.tid === undefined || a.type === 'MOVE_END') continue;
      const t = r.tr.find((x) => x.id === a.tid);
      if (!t || t.st !== 'confirmed') { m.actionsWhileUnresolved++; continue; }
      const want = truthFor(truth, r, t, cross);
      if (want && want !== a.side && a.type !== 'MOVE_END') m.roleMisroutes++;
    }
  }
  m.trackIds = ids.size;
  const expectedTracks = truth.startsWith('single') ? 1 : 2;
  m.fragmentation = Math.max(0, ids.size - expectedTracks);
  if (m.scoredHandFrames) {
    m.accuracyInclUnknown = m.correct / m.scoredHandFrames;
    m.unknownRate = m.unknown / m.scoredHandFrames;
  }
  if (m.correct + m.wrong) m.accuracyAmongConfirmed = m.correct / (m.correct + m.wrong);
  if (settledN) m.settledUnknownRate = settledUnknown / settledN;
  if (rawN) m.rawLabelAgreement = rawAgree / rawN;
  if (upN) m.upstreamAgreement = upAgree / upN;

  // automatic hint only; the human verdict is authoritative
  if (truth === 'manual') m.autoVerdict = 'REVIEW';
  else if (m.wrong > 0 || m.duplicateSideFrames > 0 || m.roleMisroutes > 0 || m.actionsWhileUnresolved > 0) m.autoVerdict = 'FAIL';
  else if (m.identitySwitches > 0 && crossing) { m.autoVerdict = 'REVIEW'; notes.push(`track ids swapped while the hands overlapped and were corrected ${m.identitySwitches}x (no wrong side on scored frames); check the video/marks`); }
  else if (m.identitySwitches > 0) m.autoVerdict = 'FAIL';
  else if (m.scoredHandFrames === 0) { m.autoVerdict = 'REVIEW'; notes.push('no frames with known ground truth: judge manually'); }
  else if (m.correct === 0) { m.autoVerdict = 'FAIL'; notes.push('never correctly identified (suppression alone is not a pass)'); }
  else if ((m.settledUnknownRate ?? 0) > 0.05) { m.autoVerdict = 'REVIEW'; notes.push('settled Unknown rate > 5%'); }
  else if (m.acquisitionMs.some((x) => x > 500) || m.recoveryMs.some((x) => x > 500)) { m.autoVerdict = 'REVIEW'; notes.push('acquisition/recovery > 500 ms'); }
  else m.autoVerdict = 'PASS';
  return m;
}
