import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { chirality, toPx } from '../src/core/geometry';
import { normalizeLabel } from '../src/core/identity';
import { lerp, syntheticDetection, type SynthHandOpts } from '../src/core/synthetic';
import { DT, confirmedSides, noDuplicateConfirmed, run, script } from './helpers';

const L = (o: Partial<SynthHandOpts> = {}): SynthHandOpts => ({ side: 'Left', ux: 0.3, uy: 0.55, pose: 'relaxed', ...o });
const R = (o: Partial<SynthHandOpts> = {}): SynthHandOpts => ({ side: 'Right', ux: 0.7, uy: 0.55, pose: 'relaxed', ...o });

function sidesOfOnlyTrack(out: ReturnType<typeof run>['out']) {
  return out.map((f) => f.identity.tracks.find((t) => t.observed)?.stablePhysicalSide ?? 'none');
}

describe('label normalization boundary', () => {
  it('flip convention inverts, direct keeps, missing stays null (never defaults Right)', () => {
    expect(normalizeLabel('Left', 'flip')).toBe('Right');
    expect(normalizeLabel('Right', 'flip')).toBe('Left');
    expect(normalizeLabel('Left', 'direct')).toBe('Left');
    expect(normalizeLabel(null, 'flip')).toBeNull();
    expect(normalizeLabel(null, 'direct')).toBeNull();
  });
});

describe('geometric chirality', () => {
  it('has opposite signs for left/right hands, for palm and back views, several rolls and poses', () => {
    for (const pose of ['relaxed', 'fist', 'point', 'cshape', 'pinch1', 'open'] as const)
      for (const back of [false, true])
        for (const roll of [-1, 0, 0.6, 1.4]) {
          const l = syntheticDetection({ side: 'Left', ux: 0.5, uy: 0.5, pose, back, roll }, 1280, 720);
          const r = syntheticDetection({ side: 'Right', ux: 0.5, uy: 0.5, pose, back, roll }, 1280, 720);
          expect(chirality(toPx(l.landmarks, 1280, 720))).toBeGreaterThan(0);
          expect(chirality(toPx(r.landmarks, 1280, 720))).toBeLessThan(0);
        }
  });
  it('mirroring the input image flips the sign', () => {
    const r = syntheticDetection({ side: 'Right', ux: 0.5, uy: 0.5, pose: 'relaxed' }, 1280, 720);
    const m = r.landmarks.map((p) => ({ x: 1 - p.x, y: p.y, z: p.z }));
    expect(chirality(toPx(m, 1280, 720))).toBeGreaterThan(0);
  });
});

describe('single hand acquisition (R01: independent of count/position)', () => {
  it('left hand alone becomes Left and never Right, even on the right of the frame', () => {
    for (const ux of [0.2, 0.5, 0.85]) {
      const { out } = run(script(60, () => [L({ ux })]));
      const s = sidesOfOnlyTrack(out);
      expect(s).not.toContain('Right');
      const first = s.indexOf('Left');
      expect(first).toBeGreaterThanOrEqual(0);
      expect(first * DT).toBeLessThan(500);
      expect(s.slice(first).every((x) => x === 'Left')).toBe(true);
    }
  });
  it('right hand alone becomes Right, also on the left of the frame', () => {
    for (const ux of [0.15, 0.5, 0.8]) {
      const s = sidesOfOnlyTrack(run(script(60, () => [R({ ux })])).out);
      expect(s).not.toContain('Left');
      expect(s.slice(20).every((x) => x === 'Right')).toBe(true);
    }
  });
  it('alternating single hands are identified independently', () => {
    const frames = script(200, (i) => (i < 45 ? [L({ ux: 0.6 })] : i < 55 ? [] : i < 100 ? [R({ ux: 0.4 })] : i < 110 ? [] : i < 155 ? [L({ ux: 0.5 })] : i < 165 ? [] : [R({ ux: 0.5 })]));
    const s = sidesOfOnlyTrack(run(frames).out);
    const seg = (a: number, b: number) => s.slice(a, b);
    expect(seg(20, 45).every((x) => x === 'Left')).toBe(true);
    expect(seg(75, 100).every((x) => x === 'Right')).toBe(true);
    expect(seg(130, 155).every((x) => x === 'Left')).toBe(true);
    expect(seg(185, 200).every((x) => x === 'Right')).toBe(true);
    expect(seg(55, 100)).not.toContain('Left');
    expect(seg(110, 155)).not.toContain('Right');
  });
  it('missing model labels never default to Right; with no depth evidence the side stays Unknown', () => {
    const s = sidesOfOnlyTrack(run(script(60, () => [L({ label: null, flatten: 1, pose: 'open' })])).out);
    expect(s.every((x) => x === 'Unknown')).toBe(true);
  });
  it('low-confidence labels: geometry alone identifies, never wrong', () => {
    const s = sidesOfOnlyTrack(run(script(60, () => [L({ score: 0.5 })])).out);
    expect(s).not.toContain('Right');
    expect(s.slice(15)).toContain('Left');
  });
});

describe('two hands', () => {
  it('simultaneous hands get distinct correct sides; no duplicates', () => {
    const { out } = run(script(60, () => [L(), R()]));
    expect(noDuplicateConfirmed(out)).toBe(-1);
    const last = confirmedSides(out[out.length - 1]).sort((a, b) => a.ux - b.ux);
    expect(last.map((c) => c.side)).toEqual(['Left', 'Right']);
  });
  it('model reports BOTH hands as the same label: no duplicate confirmed side, the conflicting hand is not confirmed wrong', () => {
    for (const lab of ['Left', 'Right'] as const) {
      const { out } = run(script(90, () => [L({ label: lab }), R({ label: lab })]));
      expect(noDuplicateConfirmed(out)).toBe(-1);
      for (const fr of out) {
        for (const c of confirmedSides(fr)) expect(c.side).toBe(c.ux < 0.5 ? 'Left' : 'Right'); // never confirmed wrong
      }
    }
  });
  it('detection index reorder between frames does not swap identities', () => {
    const { out } = run(script(90, () => [L(), R()], { reorder: (i) => i % 3 === 0 }));
    expect(noDuplicateConfirmed(out)).toBe(-1);
    for (const fr of out.slice(20)) {
      const cs = confirmedSides(fr).sort((a, b) => a.ux - b.ux);
      expect(cs.map((c) => c.side)).toEqual(['Left', 'Right']);
    }
  });
  it('no track is assigned two detections and no detection two tracks', () => {
    const { out } = run(script(60, (i) => [L({ ux: lerp(0.3, 0.45, i / 60) }), R({ ux: lerp(0.7, 0.55, i / 60) })]));
    for (const fr of out) {
      const tids = fr.identity.assoc.map((a) => a.trackId);
      const dids = fr.identity.assoc.map((a) => a.detectionIndex);
      expect(new Set(tids).size).toBe(tids.length);
      expect(new Set(dids).size).toBe(dids.length);
    }
  });
});

/** Crossing: physical left starts on the user's left and moves right, physical right the opposite. */
function crossing(nFrames: number, back: boolean, labelSwapInOverlap = false) {
  const half = nFrames / 2;
  return script(30 + nFrames + (back ? nFrames : 0) + 30, (i) => {
    let s = 0;
    const k = i - 30;
    if (k < 0) s = 0;
    else if (k < nFrames) s = k / nFrames;
    else if (back && k < 2 * nFrames) s = 1 - (k - nFrames) / nFrames;
    else s = back ? 0 : 1;
    const lx = lerp(0.3, 0.7, s), rx = lerp(0.7, 0.3, s);
    const overlap = Math.abs(lx - rx) < 0.12;
    const swap = labelSwapInOverlap && overlap;
    void half;
    return [L({ ux: lx, uy: 0.5, label: swap ? 'Right' : undefined }), R({ ux: rx, uy: 0.6, label: swap ? 'Left' : undefined })];
  });
}

function checkNoWrongConfirmed(out: ReturnType<typeof run>['out']) {
  // map trackId -> true side from first confirmed frame (scripted scene is uncrossed at the start)
  const truth = new Map<number, string>();
  for (const fr of out.slice(0, 30)) for (const c of confirmedSides(fr)) truth.set(c.id, c.ux < 0.5 ? 'Left' : 'Right');
  let wrong = 0, switches = 0;
  for (const fr of out) {
    for (const t of fr.identity.tracks) {
      switches += 0;
      if (t.observed && t.state === 'confirmed' && truth.has(t.trackId) && truth.get(t.trackId) !== t.stablePhysicalSide) wrong++;
    }
  }
  for (const t of out[out.length - 1].identity.tracks) switches += t.switches;
  return { wrong, switches };
}

describe('crossing (A07-A09, A12)', () => {
  for (const [name, n, back] of [['slow cross', 90, false], ['slow cross+return', 90, true], ['fast cross+return', 12, true], ['fast cross', 8, false]] as const) {
    it(`${name}: no confirmed identity swap, no duplicate sides`, () => {
      const { out } = run(crossing(n, back));
      expect(noDuplicateConfirmed(out)).toBe(-1);
      const r = checkNoWrongConfirmed(out);
      expect(r.wrong).toBe(0);
      expect(r.switches).toBe(0);
      // re-acquired correctly at the end (positions are known in the script)
      const end = confirmedSides(out[out.length - 1]).sort((a, b) => a.ux - b.ux).map((c) => c.side);
      expect(end).toEqual(back ? ['Left', 'Right'] : ['Right', 'Left']);
    });
  }
  it('model swaps labels while hands overlap: still no wrong confirmed role', () => {
    const { out } = run(crossing(40, true, true));
    expect(noDuplicateConfirmed(out)).toBe(-1);
    expect(checkNoWrongConfirmed(out).wrong).toBe(0);
  });
});

describe('occlusion and loss (A10, A11, A13)', () => {
  it('short occlusion: retained as occluded history, no observed ghost, recovers same side', () => {
    const { out } = run(script(90, (i) => (i >= 40 && i < 46 ? [R()] : [L(), R()])));
    const mid = out[43];
    const occ = mid.identity.tracks.filter((t) => t.state === 'occluded');
    expect(occ.length).toBe(1);
    expect(occ[0].observed).toBe(false);
    expect(occ[0].stablePhysicalSide).toBe('Unknown'); // history only, not routable
    expect(occ[0].retainedSide).toBe('Left');
    const end = confirmedSides(out[70]).sort((a, b) => a.ux - b.ux).map((c) => c.side);
    expect(end).toEqual(['Left', 'Right']);
    const leftTrackIds = new Set(out.slice(20).flatMap((f) => confirmedSides(f).filter((c) => c.side === 'Left').map((c) => c.id)));
    expect(leftTrackIds.size).toBe(1); // same track recovered
  });
  it('long loss: track dropped, re-entry reacquired (new id acceptable) with correct side', () => {
    const { out } = run(script(140, (i) => (i >= 40 && i < 80 ? [R()] : [L({ ux: i >= 80 ? 0.4 : 0.3 }), R()])));
    expect(out[75].identity.tracks.some((t) => t.retainedSide === 'Left' && t.state !== 'lost')).toBe(false);
    const end = confirmedSides(out[130]).sort((a, b) => a.ux - b.ux).map((c) => c.side);
    expect(end).toEqual(['Left', 'Right']);
    expect(noDuplicateConfirmed(out)).toBe(-1);
  });
  it('both disappear and re-enter in a different order', () => {
    const { out } = run(script(160, (i) => (i < 40 ? [L(), R()] : i < 80 ? [] : i < 95 ? [R()] : [R(), L()])));
    const end = confirmedSides(out[155]).sort((a, b) => a.ux - b.ux).map((c) => c.side);
    expect(end).toEqual(['Left', 'Right']);
    expect(noDuplicateConfirmed(out)).toBe(-1);
  });
});

describe('temporal label errors', () => {
  it('transient wrong label (3 frames) does not change a confirmed side', () => {
    // with strong geometry the side does not even flicker
    const s0 = sidesOfOnlyTrack(run(script(80, (i) => [L({ label: i >= 40 && i < 43 ? 'Right' : undefined })])).out);
    expect(s0.slice(20).every((x) => x === 'Left')).toBe(true);
    // with weak depth the contradiction gate may show Unknown briefly, but never Right, and recovers within 1 s
    const s = sidesOfOnlyTrack(run(script(80, (i) => [L({ label: i >= 40 && i < 43 ? 'Right' : undefined, flatten: 0.6, score: 0.99 })])).out);
    expect(s.slice(20)).not.toContain('Right');
    expect(s.slice(40 + 30).every((x) => x === 'Left')).toBe(true);
  });
  it('no infinite lock-in: sustained consistent opposite evidence eventually switches (bounded latency)', () => {
    // no depth evidence, label flips permanently at frame 40
    const { out } = run(script(140, (i) => [L({ flatten: 1, pose: 'open', label: i >= 40 ? 'Right' : 'Left' })]));
    const s = sidesOfOnlyTrack(out);
    expect(s[39]).toBe('Left');
    const sw = s.indexOf('Right', 40);
    expect(sw).toBeGreaterThan(40);
    expect((sw - 40) * DT).toBeLessThan(1500);
  });
  it('the convention is applied exactly once: flip convention + mirrored-style labels gives the same result', () => {
    const cfg = cloneConfig();
    cfg.identity.labelConvention = 'flip';
    const s = sidesOfOnlyTrack(run(script(60, () => [L({ label: 'Right' })]), cfg).out);
    expect(s.slice(20).every((x) => x === 'Left')).toBe(true);
  });
  it('multi-person suspicion (very different hand sizes) flags and is reported', () => {
    const { out } = run(script(40, () => [L({ size: 0.25 }), R({ size: 0.07 })]));
    expect(out[30].identity.multiPersonSuspected).toBe(true);
  });
});

describe('hard crossing: dropout + jitter + label swap during overlap', () => {
  it('no wrong confirmed role and no duplicate sides', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
    for (const n of [10, 20, 45]) {
      const frames = script(30 + 2 * n + 40, (i) => {
        const k = i - 30;
        const s = k < 0 ? 0 : k < n ? k / n : k < 2 * n ? 1 - (k - n) / n : 0;
        const lx = lerp(0.3, 0.7, s) + rnd() * 0.02, rx = lerp(0.7, 0.3, s) + rnd() * 0.02;
        const overlap = Math.abs(lx - rx) < 0.14;
        const hands: SynthHandOpts[] = [L({ ux: lx, uy: 0.52, label: overlap ? 'Right' : undefined }), R({ ux: rx, uy: 0.56, label: overlap ? 'Left' : undefined, back: overlap })];
        return overlap && i % 2 === 0 ? [hands[0]] : hands; // the far hand flickers out
      });
      const { out } = run(frames);
      expect(noDuplicateConfirmed(out)).toBe(-1);
      expect(checkNoWrongConfirmed(out).wrong).toBe(0);
      const end = confirmedSides(out[out.length - 1]).sort((a, b) => a.ux - b.ux).map((c) => c.side);
      expect(end).toEqual(['Left', 'Right']);
    }
  });
});
