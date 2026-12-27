import { cloneConfig } from '../src/core/config';
import { describe, expect, it } from 'vitest';
import { lerp, type SynthHandOpts, type SynthPose } from '../src/core/synthetic';
import { run as run0, script } from './helpers';

/** gesture-engine tests keep the v0.2 right-hand mapping (swipe switching, C-shape width/height, fist scale) */
const legacy = () => { const c = cloneConfig(); c.routing.leftScheme = 'pinch'; c.routing.rightSwipe = true; c.routing.cshapeMode = 'axes'; c.routing.rightScale = true; c.routing.follow = false; return c; };
const run = (f: Parameters<typeof run0>[0], c = legacy()) => run0(f, c);

const L = (o: Partial<SynthHandOpts> = {}): SynthHandOpts => ({ side: 'Left', ux: 0.3, uy: 0.55, pose: 'relaxed', ...o });
const R = (o: Partial<SynthHandOpts> = {}): SynthHandOpts => ({ side: 'Right', ux: 0.7, uy: 0.55, pose: 'relaxed', ...o });
const names = (out: ReturnType<typeof run>['out']) => out.flatMap((f) => f.events.map((e) => `${e.name}${e.detail ? ':' + e.detail : ''}`));
const clapCfg = () => { const c = legacy(); c.clap.enabled = true; return c; };
const acts = (out: ReturnType<typeof run>['out']) => out.flatMap((f) => f.actions.map((a) => a.type + (a.payload?.slot ? ':' + a.payload.slot : '')));

/** clap-like motion: separated -> together -> (bounce | stay | cross | near-miss) */
function twoHandMotion(kind: 'bounce' | 'hold' | 'cross' | 'nearmiss' | 'slowcross', reps = 1) {
  const seq: [number, number][] = [];
  for (let r = 0; r < reps; r++) {
    for (let i = 0; i < 20; i++) seq.push([0.25, 0.75]);
    const n = kind === 'slowcross' ? 60 : 6;
    const endGap = kind === 'nearmiss' ? 0.3 : kind === 'cross' || kind === 'slowcross' ? -0.4 : 0.11;
    const lEnd = 0.5 - endGap / 2, rEnd = 0.5 + endGap / 2;
    for (let i = 1; i <= n; i++) seq.push([lerp(0.25, lEnd, i / n), lerp(0.75, rEnd, i / n)]);
    if (kind === 'hold') for (let i = 0; i < 12; i++) seq.push([lEnd, rEnd]);
    if (kind === 'bounce' || kind === 'nearmiss' || kind === 'hold') for (let i = 1; i <= 6; i++) seq.push([lerp(lEnd, 0.25, i / 6), lerp(rEnd, 0.75, i / 6)]);
    for (let i = 0; i < 25; i++) seq.push(seq[seq.length - 1]);
  }
  // real claps: palms turn toward each other (edge-on to the camera). Crossings keep palms facing the camera.
  const yaw = kind === 'cross' || kind === 'slowcross' ? 0 : 1.25;
  return script(seq.length, (i) => [L({ ux: seq[i][0], pose: 'open', yaw: -yaw }), R({ ux: seq[i][1], pose: 'open', yaw })]);
}

describe('clap (two-hand global)', () => {
  it('clap is OFF by default: no TOGGLE_AVATAR and nothing held', () => {
    const { out } = run(twoHandMotion('bounce'));
    expect(acts(out).filter((a) => a === 'TOGGLE_AVATAR').length).toBe(0);
    expect(out.every((f) => !f.clap.active)).toBe(true);
  });
  it('bounce clap: exactly one clap event and one TOGGLE_AVATAR', () => {
    const { out } = run(twoHandMotion('bounce'), clapCfg());
    expect(names(out).filter((n) => n.startsWith('clap')).length).toBe(1);
    expect(acts(out).filter((a) => a === 'TOGGLE_AVATAR').length).toBe(1);
  });
  it('joined palms held: one clap, not repeated while held', () => {
    const { out } = run(twoHandMotion('hold'), clapCfg());
    expect(names(out).filter((n) => n.startsWith('clap')).length).toBe(1);
  });
  it('repeated claps after separation re-arm: 3 claps -> 3 events', () => {
    const { out } = run(twoHandMotion('bounce', 3), clapCfg());
    expect(names(out).filter((n) => n.startsWith('clap')).length).toBe(3);
  });
  it('crossing (fast and slow) is not a clap', () => {
    expect(names(run(twoHandMotion('cross'), clapCfg()).out).filter((n) => n.startsWith('clap')).length).toBe(0);
    expect(names(run(twoHandMotion('slowcross'), clapCfg()).out).filter((n) => n.startsWith('clap')).length).toBe(0);
  });
  it('near miss without contact is not a clap', () => {
    expect(names(run(twoHandMotion('nearmiss'), clapCfg()).out).filter((n) => n.startsWith('clap')).length).toBe(0);
  });
  it('one hand disappears at contact (merged detection) and returns on the same side: clap', () => {
    const base = twoHandMotion('bounce');
    // drop the right hand for 4 frames around contact (frames 25..28)
    for (const f of base.slice(25, 29)) f.detections = f.detections.slice(0, 1);
    const { out } = run(base, clapCfg());
    expect(names(out).filter((n) => n.startsWith('clap')).length).toBe(1);
  });
  it('crossing with palms facing the camera where one hand hides the other at the meeting point: no clap (real false positive)', () => {
    const seq: [number, number][] = [];
    for (let i = 0; i < 20; i++) seq.push([0.25, 0.75]);
    for (let i = 1; i <= 8; i++) seq.push([lerp(0.25, 0.75, i / 8), lerp(0.75, 0.25, i / 8)]);
    for (let i = 0; i < 20; i++) seq.push([0.75, 0.25]);
    const fr = script(seq.length, (i) => [L({ ux: seq[i][0], pose: 'open' }), R({ ux: seq[i][1], pose: 'open' })]);
    for (const f of fr.slice(23, 27)) f.detections = f.detections.slice(0, 1); // one hand occluded while overlapping
    expect(names(run(fr, clapCfg()).out).filter((n) => n.startsWith('clap')).length).toBe(0);
  });
  it('very fast clap where MediaPipe loses both hands ~4.5 hand sizes apart: clap (real B04 pattern)', () => {
    const seq: [number, number][] = [];
    for (let i = 0; i < 20; i++) seq.push([0.2, 0.8]);
    for (let i = 1; i <= 3; i++) seq.push([lerp(0.2, 0.33, i / 3), lerp(0.8, 0.67, i / 3)]);
    const fr = script(seq.length + 15, (i) => (i < seq.length ? [L({ ux: seq[i][0], pose: 'open', yaw: -1.25 }), R({ ux: seq[i][1], pose: 'open', yaw: 1.25 })] : []));
    expect(names(run(fr, clapCfg()).out).filter((n) => n.startsWith('clap')).length).toBe(1);
  });
  it('one hand disappears for good during approach: no clap', () => {
    const base = twoHandMotion('bounce');
    for (const f of base.slice(23)) f.detections = f.detections.slice(0, 1);
    expect(names(run(base, clapCfg()).out).filter((n) => n.startsWith('clap')).length).toBe(0);
  });
});

function poseSeq(side: 'Left' | 'Right', poses: [SynthPose, number][], extra: Partial<SynthHandOpts> = {}) {
  const seq: SynthPose[] = [];
  for (const [p, n] of poses) for (let i = 0; i < n; i++) seq.push(p);
  return script(seq.length, (i) => [{ side, ux: side === 'Left' ? 0.3 : 0.7, uy: 0.55, pose: seq[i], ...extra }]);
}

describe('single-hand gestures', () => {
  it('held pinch fires pinch-start once (no per-frame repeat) and a hold, no tap', () => {
    const { out } = run(poseSeq('Left', [['relaxed', 25], ['pinch2', 30], ['relaxed', 10]]));
    const n = names(out);
    expect(n.filter((x) => x === 'pinch-start:2').length).toBe(1);
    expect(n.filter((x) => x === 'hold:2').length).toBe(1);
    expect(n.filter((x) => x.startsWith('tap')).length).toBe(0);
  });
  it('short pinch is a tap', () => {
    const n = names(run(poseSeq('Right', [['relaxed', 25], ['pinch1', 4], ['relaxed', 10]])).out);
    expect(n.filter((x) => x === 'tap:1').length).toBe(1);
    expect(n.filter((x) => x.startsWith('hold')).length).toBe(0);
  });
  it('re-trigger after release: two separate pinches -> two starts', () => {
    const n = names(run(poseSeq('Left', [['relaxed', 25], ['pinch3', 6], ['relaxed', 6], ['pinch3', 6], ['relaxed', 6]])).out);
    expect(n.filter((x) => x === 'pinch-start:3').length).toBe(2);
  });
  it('fist / point / open poses are recognized and debounced', () => {
    const n = names(run(poseSeq('Right', [['open', 20], ['fist', 10], ['point', 10], ['open', 10]])).out);
    expect(n).toContain('pose-start:open');
    expect(n).toContain('pose-start:fist');
    expect(n).toContain('pose-start:point');
    expect(n.filter((x) => x === 'pose-start:fist').length).toBe(1);
  });
  it('a fast two-finger swipe gives exactly one event; slow return gives none', () => {
    const xs: number[] = [];
    for (let i = 0; i < 25; i++) xs.push(0.3);
    for (let i = 1; i <= 6; i++) xs.push(lerp(0.3, 0.75, i / 6)); // fast to user's right
    for (let i = 0; i < 10; i++) xs.push(0.75);
    for (let i = 1; i <= 40; i++) xs.push(lerp(0.75, 0.3, i / 40)); // slow return
    const { out } = run(script(xs.length, (i) => [R({ ux: xs[i], pose: 'two' })]));
    const n = names(out).filter((x) => x.startsWith('swipe'));
    expect(n).toEqual(['swipe-right']);
    expect(acts(out).filter((a) => a === 'NEXT_STICKER').length).toBe(1);
  });
});

describe('routing (role actions only from confirmed physical sides)', () => {
  it('left pinches play sound slots; right pinch-index drags; concurrently', () => {
    const seqL: SynthPose[] = [], seqR: SynthPose[] = [];
    for (let i = 0; i < 30; i++) { seqL.push('relaxed'); seqR.push('relaxed'); }
    for (let i = 0; i < 20; i++) { seqL.push(i < 5 ? 'pinch1' : i < 10 ? 'relaxed' : i < 15 ? 'pinch4' : 'relaxed'); seqR.push('pinch1'); }
    for (let i = 0; i < 10; i++) { seqL.push('relaxed'); seqR.push('relaxed'); }
    const { out } = run(script(seqL.length, (i) => [L({ pose: seqL[i] }), R({ pose: seqR[i], ux: 0.7 - (i > 30 ? (i - 30) * 0.002 : 0) })]));
    const a = acts(out);
    expect(a).toContain('PLAY_SOUND:1');
    expect(a).toContain('PLAY_SOUND:4');
    expect(a).toContain('MOVE_BEGIN');
    expect(a.filter((x) => x === 'MOVE').length).toBeGreaterThan(10);
    expect(a).toContain('MOVE_END');
    // no cross-hand routing: sounds only from Left, moves only from Right
    for (const f of out) for (const x of f.actions) {
      if (x.type === 'PLAY_SOUND') expect(x.side).toBe('Left');
      if (x.type.startsWith('MOVE')) expect(x.side).toBe('Right');
    }
  });
  it('unknown side: gesture is suppressed with a reason, never routed', () => {
    // no labels, flat (no depth): side stays Unknown
    const { out } = run(poseSeq('Left', [['relaxed', 20], ['pinch1', 5], ['relaxed', 5]], { label: null, flatten: 1 }));
    expect(acts(out).filter((x) => x.startsWith('PLAY_SOUND')).length).toBe(0);
    const sup = out.flatMap((f) => f.suppressed);
    expect(sup.length).toBeGreaterThan(0);
    expect(sup[0].reason).toMatch(/identity-/);
  });
  it('no actions after camera stop; repeated identical frames are ignored', () => {
    const frames = poseSeq('Left', [['relaxed', 25], ['pinch1', 5], ['relaxed', 5]]);
    const { p } = run(frames.slice(0, 20));
    expect(p.process(frames[19])).toBeNull(); // same frameId again
    p.stop();
    for (const f of frames.slice(20)) expect(p.process(f)).toBeNull();
  });
  it('input/output log alignment: every output frame carries its input frameId and timestamp', () => {
    const frames = poseSeq('Right', [['relaxed', 30]]);
    const { out } = run(frames);
    out.forEach((f, i) => { expect(f.identity.frameId).toBe(frames[i].frameId); expect(f.identity.t).toBe(frames[i].t); });
  });
});

describe('swipe that leaves the frame', () => {
  it('right hand swiping to the user\'s right and out of the frame still gives NEXT_STICKER once', () => {
    const xs: number[] = [];
    for (let i = 0; i < 25; i++) xs.push(0.78);
    for (let i = 1; i <= 4; i++) xs.push(lerp(0.78, 0.97, i / 4));
    const fr = script(xs.length + 15, (i) => (i < xs.length ? [R({ ux: xs[i], pose: 'two' })] : []));
    const cfg = legacy();
    cfg.gesture.swipeOnExit = true;
    const { out } = run(fr, cfg);
    expect(acts(out).filter((a) => a === 'NEXT_STICKER').length).toBe(1);
  });
});

describe('session-2 regressions', () => {
  it('B06: left pinches are not blocked while the right hand drags toward it (clap off by default)', () => {
    const seqL: SynthPose[] = [], xs: number[] = [];
    for (let i = 0; i < 30; i++) { seqL.push('relaxed'); xs.push(0.75); }
    for (let i = 0; i < 40; i++) { seqL.push(i % 10 < 4 ? 'pinch1' : 'relaxed'); xs.push(0.75 - i * 0.008); }
    const { out } = run(script(seqL.length, (i) => [L({ pose: seqL[i] }), R({ pose: i >= 30 ? 'pinch1' : 'relaxed', ux: xs[i] })]));
    expect(acts(out).filter((a) => a === 'PLAY_SOUND:1').length).toBe(4);
    expect(out.flatMap((f) => f.suppressed).filter((x) => x.reason.includes('two-hand')).length).toBe(0);
  });
  it('B01: making a fist does not play the index-pinch sound first', () => {
    const { out } = run(poseSeq('Left', [['open', 25], ['relaxed', 2], ['fist', 15], ['open', 10]]));
    const a = acts(out).filter((x) => x.startsWith('PLAY_SOUND'));
    expect(a).not.toContain('PLAY_SOUND:1');
    expect(a).toContain('PLAY_SOUND:5');
  });
  it('B02: two-finger swipe right then quick return gives one NEXT and no PREVIOUS', () => {
    const xs: number[] = [];
    for (let i = 0; i < 25; i++) xs.push(0.4);
    for (let i = 1; i <= 5; i++) xs.push(lerp(0.4, 0.75, i / 5));
    for (let i = 1; i <= 5; i++) xs.push(lerp(0.75, 0.4, i / 5)); // fast return, no rest
    for (let i = 0; i < 20; i++) xs.push(0.4);
    const { out } = run(script(xs.length, (i) => [R({ ux: xs[i], pose: 'two' })]));
    expect(acts(out).filter((a) => a === 'NEXT_STICKER').length).toBe(1);
    expect(acts(out).filter((a) => a === 'PREVIOUS_STICKER').length).toBe(0);
  });
  it('B02 v0.1.3: swipe right, pause 1.5 s, return with the same shape is still absorbed', () => {
    const xs: number[] = [];
    for (let i = 0; i < 25; i++) xs.push(0.4);
    for (let i = 1; i <= 5; i++) xs.push(lerp(0.4, 0.75, i / 5));
    for (let i = 0; i < 45; i++) xs.push(0.75); // pause ~1.5 s
    for (let i = 1; i <= 5; i++) xs.push(lerp(0.75, 0.4, i / 5));
    for (let i = 0; i < 20; i++) xs.push(0.4);
    const { out } = run(script(xs.length, (i) => [R({ ux: xs[i], pose: 'two' })]));
    expect(acts(out).filter((a) => a === 'NEXT_STICKER' || a === 'PREVIOUS_STICKER')).toEqual(['NEXT_STICKER']);
  });
  it('B02 v0.1.3: return with relaxed fingers, then a two-finger swipe left gives NEXT then PREVIOUS', () => {
    const xs: number[] = [], ps: SynthPose[] = [];
    const add = (x: number, p: SynthPose) => { xs.push(x); ps.push(p); };
    for (let i = 0; i < 25; i++) add(0.4, 'two');
    for (let i = 1; i <= 5; i++) add(lerp(0.4, 0.75, i / 5), 'two');
    for (let i = 0; i < 10; i++) add(0.75, 'relaxed');
    for (let i = 1; i <= 15; i++) add(lerp(0.75, 0.4, i / 15), 'relaxed'); // goes back relaxed
    for (let i = 0; i < 15; i++) add(0.4, 'two');
    for (let i = 1; i <= 5; i++) add(lerp(0.4, 0.05 + 0.1, i / 5), 'two');
    for (let i = 0; i < 15; i++) add(0.15, 'two');
    const { out } = run(script(xs.length, (i) => [R({ ux: xs[i], pose: ps[i] })]));
    expect(acts(out).filter((a) => a === 'NEXT_STICKER' || a === 'PREVIOUS_STICKER')).toEqual(['NEXT_STICKER', 'PREVIOUS_STICKER']);
  });
  it('B02 v0.1.3: an open-palm sweep (e.g. dropping the hand) does not swipe', () => {
    const xs: number[] = [];
    for (let i = 0; i < 25; i++) xs.push(0.4);
    for (let i = 1; i <= 5; i++) xs.push(lerp(0.4, 0.75, i / 5));
    for (let i = 0; i < 20; i++) xs.push(0.75);
    const { out } = run(script(xs.length, (i) => [R({ ux: xs[i], pose: 'open' })]));
    expect(acts(out).filter((a) => a === 'NEXT_STICKER' || a === 'PREVIOUS_STICKER')).toEqual([]);
  });
  it('A15: a long edge-on view keeps the confirmed side (no drift to Unknown or the other side)', () => {
    const { out } = run(script(200, (i) => [L({ yaw: i < 30 ? 0 : 1.35, label: i < 30 ? undefined : 'Right', score: 0.7 })]));
    const sides = out.map((f) => f.identity.tracks.find((t) => t.observed)?.stablePhysicalSide);
    expect(sides.slice(30)).not.toContain('Right');
    expect(sides[199]).toBe('Left');
  });
  it('B03: a right hand re-found after a 2-frame dropout in a side view keeps its side (drag not blocked)', () => {
    const fr = script(80, (i) => (i >= 40 && i < 42 ? [] : [R({ yaw: i >= 35 ? 1.3 : 0 })]));
    const { out } = run(fr);
    expect(out[45].identity.tracks.find((t) => t.observed)?.stablePhysicalSide).toBe('Right');
  });
});

describe('session-3 regressions (v0.1.3)', () => {
  it('B01: switching ring -> pinky directly plays both sounds without opening the hand', () => {
    const { out } = run(script(60, (i) => [L({ pose: i < 20 ? 'relaxed' : i < 38 ? 'pinch3' : 'pinch4' })]));
    const a = acts(out).filter((x) => x.startsWith('PLAY_SOUND'));
    expect(a).toEqual(['PLAY_SOUND:3', 'PLAY_SOUND:4']);
  });
  it('B03: when the C-shape closes, the size rolls back to the value that was held (locked)', () => {
    const sp: number[] = [];
    for (let i = 0; i < 30; i++) sp.push(0.3);
    for (let i = 1; i <= 10; i++) sp.push(lerp(0.3, 0.9, i / 10));
    for (let i = 0; i < 20; i++) sp.push(0.9); // hold the chosen size
    for (let i = 1; i <= 4; i++) sp.push(lerp(0.9, 0.2, i / 4)); // fingers close
    const fr = script(sp.length + 20, (i) => [R({ pose: i < sp.length ? 'cshape' : 'fist', spread: sp[Math.min(i, sp.length - 1)] })]);
    const { out } = run(fr);
    const st = out.flatMap((f) => f.actions).filter((a) => a.type === 'STRETCH_X' || a.type === 'STRETCH_Y');
    expect(st.length).toBeGreaterThan(5);
    const held = st.filter((a) => a.cause !== 'cshape-end-lock').map((a) => Number(a.payload!.value));
    const peak = Math.max(...held);
    const last = st[st.length - 1];
    expect(last.cause).toBe('cshape-end-lock');
    expect(Number(last.payload!.value)).toBeGreaterThan(peak * 0.9);
    // all values within the configured limits, one axis only
    expect(new Set(st.map((a) => a.type)).size).toBe(1);
    for (const a of st) { expect(Number(a.payload!.value)).toBeGreaterThanOrEqual(0.4); expect(Number(a.payload!.value)).toBeLessThanOrEqual(2.5); }
  });
  it('B02/B03: a two-finger swipe never changes the size', () => {
    const xs: number[] = [];
    for (let i = 0; i < 25; i++) xs.push(0.4);
    for (let i = 1; i <= 5; i++) xs.push(lerp(0.4, 0.75, i / 5));
    for (let i = 0; i < 20; i++) xs.push(0.75);
    const { out } = run(script(xs.length, (i) => [R({ ux: xs[i], pose: 'two' })]));
    expect(acts(out).filter((a) => a.startsWith('STRETCH'))).toEqual([]);
  });
});

describe('P2: left flexion scheme and right uniform scale', () => {
  const flexCfg = () => { const c = legacy(); c.routing.leftScheme = 'flexion'; return c; };
  it('flexion scheme: bending one finger at a time plays its slot once', () => {
    const seq: SynthPose[] = [];
    const add = (p: SynthPose, n: number) => { for (let i = 0; i < n; i++) seq.push(p); };
    add('open', 25);
    for (const p of ['flex1', 'flex2', 'flex3', 'flex4', 'flex5'] as SynthPose[]) { add(p, 8); add('open', 10); }
    const { out } = run(script(seq.length, (i) => [L({ pose: seq[i] })]), flexCfg());
    const a = acts(out).filter((x) => x.startsWith('PLAY_SOUND'));
    expect(a).toEqual(['PLAY_SOUND:1', 'PLAY_SOUND:2', 'PLAY_SOUND:3', 'PLAY_SOUND:4', 'PLAY_SOUND:5']);
  });
  it('flexion scheme: closing a fist is not five flexes; pinches do not play in flexion mode', () => {
    const { out } = run(poseSeq('Left', [['open', 25], ['fist', 15], ['open', 15], ['pinch1', 10], ['open', 10]]), flexCfg());
    expect(acts(out).filter((x) => x.startsWith('PLAY_SOUND')).length).toBeLessThanOrEqual(1);
  });
  it('pinch scheme ignores flexion events', () => {
    const { out } = run(poseSeq('Left', [['open', 25], ['flex2', 8], ['open', 10], ['flex3', 8], ['open', 10]]));
    expect(acts(out).filter((x) => x.startsWith('PLAY_SOUND'))).toEqual([]);
  });
  it('right uniform scale: fist held, half open, hold still -> one locked SCALE; later moves do not change it', () => {
    const fr = script(120, (i) => [R({ pose: i < 30 ? 'fist' : i < 34 ? 'relaxed' : 'half', ux: i < 90 ? 0.7 : 0.7 - (i - 90) * 0.002 })]);
    const { out } = run(fr);
    const sc = out.flatMap((f) => f.actions).filter((a) => a.type === 'SCALE');
    expect(sc.length).toBeGreaterThan(3);
    const locked = sc.filter((a) => a.payload?.locked);
    expect(locked.length).toBe(1);
    expect(sc[sc.length - 1]).toBe(locked[0]);
    const v = Number(locked[0].payload!.value);
    expect(v).toBeGreaterThan(0.4);
    expect(v).toBeLessThan(3);
  });
  it('right uniform scale does not trigger without holding the fist first', () => {
    const { out } = run(poseSeq('Right', [['open', 30], ['half', 30], ['open', 30]]));
    expect(out.flatMap((f) => f.actions).filter((a) => a.type === 'SCALE')).toEqual([]);
  });
});
