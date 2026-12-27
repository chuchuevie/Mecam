import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { lerp, type SynthHandOpts, type SynthPose } from '../src/core/synthetic';
import { StickerWorld, type WorldEvent } from '../src/core/world';
import { run, script } from './helpers';

const R = (o: Partial<SynthHandOpts> = {}): SynthHandOpts => ({ side: 'Right', ux: 0.7, uy: 0.55, pose: 'relaxed', ...o });
const L = (o: Partial<SynthHandOpts> = {}): SynthHandOpts => ({ side: 'Left', ux: 0.3, uy: 0.55, pose: 'relaxed', ...o });

function sim(frames: ReturnType<typeof script>, setup: (w: StickerWorld) => void, cfg = cloneConfig()) {
  const { out } = run(frames, cfg);
  const w = new StickerWorld();
  w.W = frames[0].width; w.H = frames[0].height;
  setup(w);
  const ev: WorldEvent[] = [];
  const trace: { x: number; y: number; scale: number }[] = [];
  for (const fr of out) {
    ev.push(...w.step(fr.input.t, fr.identity, fr.hands, fr.actions));
    const s = w.inst[0];
    if (s) trace.push({ x: s.x, y: s.y, scale: s.scale });
  }
  return { w, ev, out, trace };
}

describe('v0.14 session S20261222104504 fixes', () => {
  it('a V with the thumb tucked over the ring finger is a V, not a ring pinch', () => {
    const r = run(script(30, () => [R({ pose: 'two_tuck' })]));
    const last = r.out[r.out.length - 1].hands[0];
    expect(last.pose).toBe('two');
    expect(last.pinchFinger).toBeFalsy();
    expect(r.out.flatMap((f) => f.events).some((e) => e.name === 'pinch-start')).toBe(false);
  });

  it('both hands in a (tucked) V play the 奶鼠 slot 6 once, even while their sides are still unsure', () => {
    const seq: [SynthPose, number][] = [['relaxed', 15], ['two_tuck', 25], ['relaxed', 15], ['two_tuck', 25]];
    const poses: SynthPose[] = seq.flatMap(([p, k]) => Array(k).fill(p));
    // the left hand reports no label at all (side stays unknown)
    const fr = script(poses.length, (i) => [L({ pose: poses[i], label: null }), R({ pose: poses[i] })]);
    const r = run(fr);
    const v = r.out.flatMap((f) => f.actions).filter((a) => a.type === 'PLAY_SOUND' && a.payload?.slot === 6);
    expect(v.length).toBe(2);
    // and no piano notes from the fingers folding into the V
    expect(r.out.flatMap((f) => f.actions).filter((a) => a.type === 'PLAY_SOUND' && a.payload?.scheme === 'piano').length).toBe(0);
  });

  it('right-hand finger presses no longer pop puppets by default', () => {
    const seq: SynthPose[] = [];
    const add = (p: SynthPose, k: number) => { for (let i = 0; i < k; i++) seq.push(p); };
    add('open', 25);
    for (const p of ['flex5', 'flex2', 'flex3'] as SynthPose[]) { add(p, 6); add('open', 12); }
    const r = run(script(seq.length, (i) => [R({ pose: seq[i] })]));
    expect(r.out.flatMap((f) => f.actions).filter((a) => a.type === 'PUPPET').length).toBe(0);
  });

  it('an open right palm held still brings the selected sticker to the palm within half a second', () => {
    const fr = script(40, () => [R({ ux: 0.7, uy: 0.5, pose: 'open' })]);
    const r = sim(fr, (w) => { w.add('a', 200, 200); });
    const st = r.ev.find((e) => e.name === 'follow-start');
    expect(st).toBeDefined();
    expect(st!.t).toBeLessThan(500 + 33 * 6); // arm 300 ms + identity confirmation frames
    expect(Math.abs(r.trace[39].x - 1280 * 0.7)).toBeLessThan(60);
  });

  it('push / pull: a held sticker grows when the hand comes closer, shrinks when it goes back, and keeps its size', () => {
    const size = (i: number) => (i < 40 ? 0.16 : i < 70 ? lerp(0.16, 0.24, (i - 40) / 30) : i < 90 ? 0.24 : i < 120 ? lerp(0.24, 0.13, (i - 90) / 30) : 0.13);
    const fr = script(150, (i) => [R({ ux: 0.6, uy: 0.55, size: size(i), pose: i < 20 ? 'relaxed' : i < 140 ? 'pinch1' : 'open' })]);
    const c = cloneConfig(); c.routing.follow = false;
    const probe = run(script(25, () => [R({ ux: 0.6, uy: 0.55, pose: 'pinch1' })]), c);
    const p = probe.out[probe.out.length - 1].hands[0].pinchPointUser;
    const r = sim(fr, (w) => { w.add('a', p.x, p.y); }, c);
    expect(r.ev.some((e) => e.name === 'grab')).toBe(true);
    const at = (i: number) => r.trace[i].scale;
    expect(at(35)).toBeCloseTo(1, 1);
    expect(at(88)).toBeGreaterThan(1.5); // 1.5x bigger hand -> about 2x
    expect(at(135)).toBeLessThan(at(88) * 0.6);
    expect(Math.abs(at(149) - at(139)) / at(139)).toBeLessThan(0.05); // letting go keeps it
  });

  it('a hand steady in size does not drift the size while it drags the sticker around', () => {
    const ux = (i: number) => (i < 30 ? 0.5 : lerp(0.5, 0.75, Math.min(1, (i - 30) / 50)));
    const fr = script(100, (i) => [R({ ux: ux(i), uy: 0.55, pose: i < 20 ? 'relaxed' : 'pinch1' })]);
    const c = cloneConfig(); c.routing.follow = false;
    const probe = run(script(25, () => [R({ ux: 0.5, uy: 0.55, pose: 'pinch1' })]), c);
    const p = probe.out[probe.out.length - 1].hands[0].pinchPointUser;
    const r = sim(fr, (w) => { w.add('a', p.x, p.y); }, c);
    expect(r.trace[99].scale).toBeCloseTo(1, 2);
    expect(r.trace[99].x).toBeGreaterThan(p.x + 200);
  });

  it('a slap still lands when the hand vanishes in the frame right after the hit (motion blur at full swing)', () => {
    const seq: (number | null)[] = [];
    for (let i = 0; i < 25; i++) seq.push(0.25);
    for (let i = 1; i <= 4; i++) seq.push(lerp(0.25, 0.6, i / 4));
    for (let i = 0; i < 10; i++) seq.push(null);
    const fr = script(seq.length, (i) => (seq[i] === null ? [] : [R({ ux: seq[i]!, uy: 0.5, pose: 'open' })]));
    const c = cloneConfig(); c.routing.follow = false;
    const r = sim(fr, (w) => { w.add('a', 1280 * 0.55, 720 * 0.45); }, c);
    expect(r.ev.map((e) => e.name)).toContain('slap');
  });
});

describe('v0.15', () => {
  it('a held sticker: after the hand rests 3 s the size is fixed; pushing then no longer changes it', () => {
    // pinch at frame 20, rest until ~frame 130 (3.6 s), then push toward the camera
    const size = (i: number) => (i < 130 ? 0.16 : i < 160 ? lerp(0.16, 0.24, (i - 130) / 30) : 0.24);
    const fr = script(180, (i) => [R({ ux: 0.6, uy: 0.55, size: size(i), pose: i < 20 ? 'relaxed' : 'pinch1' })]);
    const c = cloneConfig(); c.routing.follow = false;
    const probe = run(script(25, () => [R({ ux: 0.6, uy: 0.55, pose: 'pinch1' })]), c);
    const p = probe.out[probe.out.length - 1].hands[0].pinchPointUser;
    const r = sim(fr, (w) => { w.add('a', p.x, p.y); }, c);
    expect(r.w.sizeLocked(r.w.inst[0].id)).toBe(true);
    expect(r.trace[179].scale).toBeCloseTo(1, 2);
  });

  it('the palm sticker starts at a size set by the hand, grows when the hand comes closer, and is fixed after resting 3 s', () => {
    const size = (i: number) => (i < 30 ? 0.16 : i < 50 ? lerp(0.16, 0.22, (i - 30) / 20) : 0.22);
    const fr = script(200, (i) => [R({ ux: 0.7, uy: 0.5, size: size(i), pose: 'open' })]);
    const r = sim(fr, (w) => { w.add('a', 200, 200).scale = 0.3; });
    const s0 = r.trace[25].scale;
    expect(s0).toBeGreaterThan(1); // 2.6 hand sizes, not the tiny 0.3 it had
    expect(r.trace[60].scale).toBeGreaterThan(s0 * 1.2);
    expect(r.w.sizeLocked(r.w.inst[0].id)).toBe(true);
  });
});
