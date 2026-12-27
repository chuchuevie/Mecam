import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { Pipeline } from '../src/core/pipeline';
import { UpstreamBaseline } from '../src/core/upstreamBaseline';
import { toFrameInput, toRecord, type FrameRec } from '../src/diag/record';
import { calibrate, type CalSample } from '../src/qa/calibration';
import { computeTrialMetrics } from '../src/qa/metrics';
import { QASession } from '../src/qa/session';
import { run, script } from './helpers';

const left = () => script(45, () => [{ side: 'Left', ux: 0.4, uy: 0.5, pose: 'relaxed' }]);

describe('diagnostic records and replay', () => {
  it('record -> replay through a fresh pipeline reproduces identical decisions (deterministic)', () => {
    const frames = script(90, (i) => [{ side: 'Left', ux: 0.3 + i * 0.003, uy: 0.5, pose: i % 30 < 5 ? 'pinch1' : 'relaxed' }, { side: 'Right', ux: 0.7, uy: 0.5, pose: 'relaxed' }]);
    const { out } = run(frames);
    const recs = out.map((f) => toRecord(f));
    const json = JSON.parse(JSON.stringify(recs)) as FrameRec[];
    const p2 = new Pipeline(cloneConfig());
    const replayed = json.map((r) => toRecord(p2.process(toFrameInput(r))!));
    expect(replayed.map((r) => r.tr.map((t) => `${t.id}${t.sd}${t.st}`).join())).toEqual(recs.map((r) => r.tr.map((t) => `${t.id}${t.sd}${t.st}`).join()));
    expect(replayed.map((r) => r.act.map((a) => a.type).join())).toEqual(recs.map((r) => r.act.map((a) => a.type).join()));
  });
  it('mode B upstream baseline runs on the same frames', () => {
    const up = new UpstreamBaseline();
    const res = left().map((f) => up.process(f));
    expect(res[res.length - 1].length).toBe(1);
    expect(['Left', 'Right']).toContain(res[res.length - 1][0].handedness);
  });
});

describe('trial metrics', () => {
  it('clean single-left trial -> PASS with acquisition latency recorded', () => {
    const recs = run(left()).out.map((f) => toRecord(f));
    const m = computeTrialMetrics(recs, 'single:Left');
    expect(m.wrong).toBe(0);
    expect(m.correct).toBeGreaterThan(30);
    expect(m.acquisitionMs.length).toBe(1);
    expect(m.autoVerdict).toBe('PASS');
  });
  it('the same frames scored against the wrong expectation -> FAIL', () => {
    const recs = run(left()).out.map((f) => toRecord(f));
    expect(computeTrialMetrics(recs, 'single:Right').autoVerdict).toBe('FAIL');
  });
  it('only Unknown (suppression) is not a pass', () => {
    const frames = script(45, () => [{ side: 'Left', ux: 0.4, uy: 0.5, pose: 'open', label: null, flatten: 1 }]);
    const m = computeTrialMetrics(run(frames).out.map((f) => toRecord(f)), 'single:Left');
    expect(m.correct).toBe(0);
    expect(m.autoVerdict).toBe('FAIL');
  });
  it('session exports CSV and Markdown with NOT RUN cases listed', () => {
    const s = new QASession();
    s.start('A01', 0, 0, { mirror: true, labelConvention: 'direct', calibrated: false });
    s.stop(44, 1500, run(left()).out.map((f) => toRecord(f)), 'direct');
    s.trials[0].verdict = 'PASS';
    expect(s.csv().split('\n').length).toBe(2);
    const md = s.markdown({});
    expect(md).toContain('A01');
    expect(md).toContain('NOT RUN cases: A02');
  });
});

describe('calibration', () => {
  const mk = (n: number, label: 'Left' | 'Right' | null, geo: number): CalSample[] => Array.from({ length: n }, () => ({ rawLabel: label, rawScore: 0.95, geo, hands: 1 }));
  it('direct convention detected', () => {
    const r = calibrate(mk(60, 'Left', 0.3), mk(60, 'Right', -0.3));
    expect(r.ok).toBe(true); expect(r.labelConvention).toBe('direct'); expect(r.geoSign).toBe(1);
  });
  it('flip convention detected', () => {
    const r = calibrate(mk(60, 'Right', 0.3), mk(60, 'Left', -0.3));
    expect(r.labelConvention).toBe('flip');
  });
  it('unstable labels -> calibration fails, no blanket swap', () => {
    const r = calibrate([...mk(30, 'Right', 0.3), ...mk(30, 'Left', 0.3)], mk(60, 'Right', -0.3));
    expect(r.ok).toBe(false); expect(r.labelConvention).toBeNull();
  });
  it('model says Right for both hands (a known failure mode) -> fails', () => {
    expect(calibrate(mk(60, 'Right', 0.3), mk(60, 'Right', -0.3)).ok).toBe(false);
  });
  it('reversed geometry is reported', () => {
    expect(calibrate(mk(60, 'Left', -0.3), mk(60, 'Right', 0.3)).geoSign).toBe(-1);
  });
  it('too few frames -> fails', () => { expect(calibrate(mk(5, 'Left', 0.3), mk(5, 'Right', -0.3)).ok).toBe(false); });
});

describe('crossing metrics ground truth', () => {
  it('trial started before the hands are raised still gets crossing truth (regression: A07 0/0/0 FAIL)', () => {
    const frames = script(150, (i) => {
      if (i < 30) return []; // trial running, no hands yet
      const k = Math.min(1, Math.max(0, (i - 60) / 60));
      return [{ side: 'Left', ux: 0.3 + 0.4 * k, uy: 0.5, pose: 'relaxed' }, { side: 'Right', ux: 0.7 - 0.4 * k, uy: 0.6, pose: 'relaxed' }];
    });
    const m = computeTrialMetrics(run(frames).out.map((f) => toRecord(f)), 'pair-initially-uncrossed');
    expect(m.scoredHandFrames).toBeGreaterThan(100);
    expect(m.wrong).toBe(0);
    expect(m.autoVerdict).not.toBe('FAIL');
  });
  it('no two-hand frames at all -> REVIEW, not FAIL', () => {
    const m = computeTrialMetrics(run(script(30, () => [])).out.map((f) => toRecord(f)), 'pair-initially-uncrossed');
    expect(m.autoVerdict).toBe('REVIEW');
  });
});
