import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { lerp, type SynthHandOpts, type SynthPose } from '../src/core/synthetic';
import { StickerWorld, type WorldEvent } from '../src/core/world';
import { run, script } from './helpers';

const R = (o: Partial<SynthHandOpts> = {}): SynthHandOpts => ({ side: 'Right', ux: 0.7, uy: 0.55, pose: 'relaxed', ...o });

/** run the pipeline and a world on the same frames (canvas 1280x720, the synthetic frame size) */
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
const evn = (ev: WorldEvent[]) => ev.map((e) => e.name);

describe('sticker world (v0.3)', () => {
  it('router: no sticker switching by swipe, C-shape = relative overall size, no fist scale', () => {
    const c = cloneConfig();
    expect(c.routing.rightSwipe).toBe(false);
    expect(c.routing.cshapeMode).toBe('uniform');
    expect(c.routing.rightScale).toBe(false);
  });

  it('pinch on a sticker grabs it, it follows the pinch point, a still release just drops it', () => {
    const n = 90;
    const xs = (i: number) => (i < 30 ? 0.5 : i < 60 ? lerp(0.5, 0.7, (i - 30) / 30) : 0.7);
    const fr = script(n, (i) => [R({ ux: xs(i), uy: 0.5, pose: i < 20 ? 'relaxed' : i < 75 ? 'pinch1' : 'open' })]);
    const c0 = cloneConfig(); c0.routing.follow = false;
    const { w, ev } = sim(fr, (w) => { w.add('a', 1280 * 0.5, 720 * 0.5).scale = 2.5; }, c0);
    // place the sticker where the pinch will start: use the first pinch point
    expect(evn(ev)).toContain('grab');
    expect(evn(ev)).toContain('drop');
    expect(evn(ev)).not.toContain('throw');
    expect(w.inst[0].x).toBeGreaterThan(1280 * 0.6);
  });

  it('releasing a pinch while moving throws the sticker (keeps moving after release)', () => {
    const n = 80;
    const xs = (i: number) => (i < 30 ? 0.2 : lerp(0.2, 0.5, Math.min(1, (i - 30) / 12)));
    const fr = script(n, (i) => [R({ ux: xs(i), uy: 0.5, pose: i < 20 ? 'relaxed' : i < 40 ? 'pinch1' : 'open' })]);
    const c0 = cloneConfig(); c0.routing.follow = false;
    const r2 = sim(fr, (w) => { w.add('a', 1280 * 0.2, 720 * 0.5).scale = 1.5; }, c0);
    expect(evn(r2.ev)).toContain('throw');
    const ti = r2.ev.find((e) => e.name === 'throw')!.t;
    const after = r2.out.findIndex((f) => f.input.t >= ti);
    expect(r2.trace[after + 5].x).toBeGreaterThan(r2.trace[after].x + 10);
  });

  it('a fast open hand through a sticker slaps it (wobble + push); a slow pass does not', () => {
    const mk = (frames: number) => {
      const seq: number[] = [];
      for (let i = 0; i < 25; i++) seq.push(0.25);
      for (let i = 1; i <= frames; i++) seq.push(lerp(0.25, 0.85, i / frames));
      for (let i = 0; i < 20; i++) seq.push(0.85);
      return script(seq.length, (i) => [R({ ux: seq[i], uy: 0.5, pose: 'open' })]);
    };
    const nf = cloneConfig(); nf.routing.follow = false; // the still open palm before the swing would summon it
    const fast = sim(mk(6), (w) => { w.add('a', 1280 * 0.55, 720 * 0.45); }, nf);
    expect(evn(fast.ev)).toContain('slap');
    const slow = sim(mk(120), (w) => { w.add('a', 1280 * 0.55, 720 * 0.45); }, nf);
    expect(evn(slow.ev)).not.toContain('slap');
  });

  it('a slap that misses the visible shape (transparent area) does nothing', () => {
    const seq: number[] = [];
    for (let i = 0; i < 25; i++) seq.push(0.25);
    for (let i = 1; i <= 6; i++) seq.push(lerp(0.25, 0.85, i / 6));
    for (let i = 0; i < 20; i++) seq.push(0.85);
    const fr = script(seq.length, (i) => [R({ ux: seq[i], uy: 0.5, pose: 'open' })]);
    const r = sim(fr, (w) => { w.mask = () => false; w.add('a', 1280 * 0.55, 720 * 0.45); });
    expect(evn(r.ev)).not.toContain('slap');
  });

  it('open palm held still summons the current sticker; it follows the palm; leaving the frame ends it', () => {
    const n = 170;
    const xs = (i: number) => (i < 60 ? 0.7 : lerp(0.7, 0.4, Math.min(1, (i - 60) / 40)));
    const fr = script(n, (i) => (i < 125 ? [R({ ux: xs(i), uy: 0.5, pose: 'open' })] : []));
    const fc = cloneConfig(); expect(fc.routing.follow).toBe(true); // v0.14: on again (the palm sticker)
    const r = sim(fr, (w) => { w.add('a', 200, 200); }, fc);
    expect(evn(r.ev)).toContain('follow-start');
    expect(evn(r.ev)).toContain('follow-end');
    const i110 = r.trace[110];
    expect(Math.abs(i110.x - 1280 * 0.4)).toBeLessThan(80);
  });

  it('a moving open hand does not summon (only a palm held still does)', () => {
    const fr = script(90, (i) => [R({ ux: 0.2 + 0.6 * Math.abs(Math.sin(i / 6)), pose: 'open' })]);
    const r = sim(fr, (w) => { w.add('a', 1280 * 0.7, 720 * 0.55); });
    expect(evn(r.ev)).not.toContain('follow-start');
  });

  it('v0.9 joystick size: wider than neutral keeps growing (past 4x), back to neutral just stops, narrower shrinks', () => {
    const sp: number[] = [];
    const add = (v: number, n: number) => { for (let i = 0; i < n; i++) sp.push(v); };
    add(0.4, 40); // C held still on the sticker: enters, this gap is neutral
    add(1.6, 45); // wide: grows
    add(0.4, 20); // back to neutral: stays
    add(0.1, 20); // narrow: shrinks
    const fr = script(sp.length, (i) => [R({ pose: 'cshape', spread: sp[i] })]);
    // the synthetic hand barely changes its gap, so widen the response for the test
    const c = cloneConfig(); c.routing.oneHandSize = true; c.routing.sizeDeadZone = 0.03; c.routing.sizeGain = 8;
    const r = sim(fr, (w) => { w.add('a', 1280 * 0.7, 720 * 0.55); }, c);
    const at = (i: number) => r.trace[i].scale;
    expect(at(39)).toBeCloseTo(1, 2);
    expect(at(84)).toBeGreaterThan(4);
    expect(Math.abs(at(104) - at(88)) / at(88)).toBeLessThan(0.08);
    expect(at(124)).toBeLessThan(at(104) * 0.9);
    // the same gesture far away from the sticker does nothing
    const far = sim(fr, (w) => { w.add('a', 150, 120); }, c);
    expect(far.w.inst[0].scale).toBe(1);
  });

  it('thrown stickers bounce off the screen edge and stay inside', () => {
    const w = new StickerWorld();
    w.W = 1000; w.H = 600;
    const s = w.add('a', 500, 300);
    s.vx = 3000;
    for (let t = 0; t < 2000; t += 33) w.step(t, null, [], []);
    expect(s.x).toBeLessThanOrEqual(1000);
    expect(s.x).toBeGreaterThanOrEqual(0);
    expect(Math.abs(s.ang)).toBeLessThan(0.7);
  });
});

describe('session-4 fixes (v0.4)', () => {
  const L = (o: Partial<SynthHandOpts> = {}): SynthHandOpts => ({ side: 'Left', ux: 0.25, uy: 0.55, pose: 'relaxed', ...o });
  const acts = (out: { actions: { type: string; payload?: Record<string, unknown> }[] }[]) => out.flatMap((f) => f.actions.map((a) => a.type + (a.payload?.slot ? ':' + a.payload.slot : '')));

  it('a pinch closed for a single frame still plays (quick pinch)', () => {
    const seq: SynthPose[] = [...Array(25).fill('open'), 'pinch1', ...Array(15).fill('open'), 'pinch2', ...Array(15).fill('open')];
    const pc = cloneConfig(); pc.routing.leftScheme = 'pinch';
    const { out } = run(script(seq.length, (i) => [L({ pose: seq[i] })]), pc);
    expect(acts(out).filter((a) => a.startsWith('PLAY_SOUND'))).toEqual(['PLAY_SOUND:1', 'PLAY_SOUND:2']);
  });

  it('finger piano (v0.8 map): thumb 1, index 2, middle 3, ring 4, pinky 4; a fist plays slot 5 (the fist sound), no keys', () => {
    const c = cloneConfig(); c.routing.leftScheme = 'piano';
    const seq: SynthPose[] = [];
    const add = (p: SynthPose, n: number) => { for (let i = 0; i < n; i++) seq.push(p); };
    add('open', 25);
    for (const p of ['flex1', 'flex2', 'flex3', 'flex4', 'flex5'] as SynthPose[]) { add(p, 6); add('open', 10); }
    add('fist', 10); add('open', 10);
    const { out } = run(script(seq.length, (i) => [L({ pose: seq[i] })]), c);
    const snd = acts(out).filter((a) => a.startsWith('PLAY_SOUND'));
    expect(snd).toEqual(['PLAY_SOUND:2', 'PLAY_SOUND:3', 'PLAY_SOUND:4', 'PLAY_SOUND:4', 'PLAY_SOUND:1', 'PLAY_SOUND:5']);
  });
  it('finger piano: two fingers together play two keys; holding a bent finger does not repeat', () => {
    const c = cloneConfig(); c.routing.leftScheme = 'piano';
    const seq: SynthPose[] = [...Array(25).fill('open'), ...Array(30).fill('two_down'), ...Array(10).fill('open')];
    const { out } = run(script(seq.length, (i) => [L({ pose: seq[i] })]), c);
    expect(acts(out).filter((a) => a.startsWith('PLAY_SOUND')).sort()).toEqual(['PLAY_SOUND:3', 'PLAY_SOUND:4']);
  });
  it('pinching empty space brings the selected sticker to the fingers', () => {
    const c = cloneConfig(); c.routing.follow = false;
    const fr = script(60, (i) => [R({ ux: 0.7, uy: 0.5, pose: i < 20 ? 'relaxed' : 'pinch1' })]);
    const r = sim(fr, (w) => { w.add('a', 100, 100); }, c);
    expect(r.ev.find((e) => e.name === 'grab')?.detail).toContain('summoned');
    expect(r.w.inst[0].x).toBeGreaterThan(1280 * 0.55);
  });

  it('letting go while moving is not a slap; a moving C-shape is not a slap', () => {
    const c = cloneConfig(); c.routing.follow = false;
    const xs = (i: number) => (i < 30 ? 0.3 : lerp(0.3, 0.8, Math.min(1, (i - 30) / 10)));
    const fr = script(70, (i) => [R({ ux: xs(i), uy: 0.5, pose: i < 20 ? 'relaxed' : i < 36 ? 'pinch1' : 'open' })]);
    const r = sim(fr, (w) => { w.add('b', 1280 * 0.75, 720 * 0.45); w.add('a', 1280 * 0.3, 720 * 0.5); }, c);
    expect(r.ev.map((e) => e.name)).not.toContain('slap');
    const seq: number[] = [];
    for (let i = 0; i < 25; i++) seq.push(0.25);
    for (let i = 1; i <= 6; i++) seq.push(lerp(0.25, 0.85, i / 6));
    const r2 = sim(script(seq.length, (i) => [R({ ux: seq[i], uy: 0.5, pose: 'cshape' })]), (w) => { w.add('a', 1280 * 0.55, 720 * 0.45); }, c);
    expect(r2.ev.map((e) => e.name)).not.toContain('slap');
  });

  it('v0.8 paddle: an open hand sweeping through pushes every sticker it touches, selected or not', () => {
    const seq: number[] = [];
    for (let i = 0; i < 25; i++) seq.push(0.2);
    for (let i = 1; i <= 6; i++) seq.push(lerp(0.2, 0.9, i / 6));
    for (let i = 0; i < 10; i++) seq.push(0.9);
    const fr = script(seq.length, (i) => [R({ ux: seq[i], uy: 0.5, pose: 'open' })]);
    const nf = cloneConfig(); nf.routing.follow = false;
    const sel = sim(fr, (w) => { const a = w.add('a', 1280 * 0.45, 720 * 0.45); w.add('b', 1280 * 0.7, 720 * 0.45); w.select(a.id); }, nf);
    expect(new Set(sel.ev.filter((e) => e.name === 'slap').map((e) => e.id)).size).toBe(2);
    const none = sim(fr, (w) => { w.add('a', 1280 * 0.45, 720 * 0.45); w.add('b', 1280 * 0.7, 720 * 0.45); w.select(null); }, nf);
    expect(new Set(none.ev.filter((e) => e.name === 'slap').map((e) => e.id)).size).toBe(2);
  });
});

describe('session-5 fixes (v0.5)', () => {
  const L = (o: Partial<SynthHandOpts> = {}): SynthHandOpts => ({ side: 'Left', ux: 0.25, uy: 0.55, pose: 'relaxed', ...o });
  const acts = (out: { actions: { type: string; payload?: Record<string, unknown> }[] }[]) => out.flatMap((f) => f.actions.map((a) => a.type + (a.payload?.slot ? ':' + a.payload.slot : '')));
  it('quick repeated pinches (fingers open for only ~2 frames) each play', () => {
    const seq: SynthPose[] = [...Array(25).fill('open')];
    for (let k = 0; k < 6; k++) seq.push('pinch1', 'pinch1', 'pinch1', 'open', 'open');
    seq.push(...Array(10).fill('open'));
    const pc = cloneConfig(); pc.routing.leftScheme = 'pinch';
    const { out } = run(script(seq.length, (i) => [L({ pose: seq[i] })]), pc);
    expect(acts(out).filter((a) => a === 'PLAY_SOUND:1').length).toBe(6);
  });
  it('cat paw (v0.8): a pawing fist only plays the fist sound once (slot 5), nothing else', () => {
    const n = 25 + 4 * 24;
    const fr = script(n, (i) => {
      const k = i < 25 ? 0 : Math.sin(((i - 25) / 24) * Math.PI * 2);
      return [L({ pose: 'fist', uy: 0.55 + 0.06 * k, size: 0.2 * (1 + 0.15 * k) })];
    });
    const { out } = run(fr);
    const a = acts(out).filter((x) => x.startsWith('PLAY_SOUND'));
    expect(a.length).toBeLessThanOrEqual(1);
    expect(a.every((x) => x === 'PLAY_SOUND:5')).toBe(true);
  });
});

describe('session-6 fixes (v0.6)', () => {
  it('a hand that rushes onto a sticker and stops there (e.g. to make a C) does not slap it', () => {
    const seq: number[] = [];
    for (let i = 0; i < 25; i++) seq.push(0.25);
    for (let i = 1; i <= 4; i++) seq.push(lerp(0.25, 0.55, i / 4));
    for (let i = 0; i < 20; i++) seq.push(0.55);
    const r = sim(script(seq.length, (i) => [R({ ux: seq[i], uy: 0.5, pose: 'open' })]), (w) => { w.add('a', 1280 * 0.62, 720 * 0.45); });
    expect(evn(r.ev)).not.toContain('slap');
  });
});

describe('v0.8 gestures and stickers', () => {
  const L = (o: Partial<SynthHandOpts> = {}): SynthHandOpts => ({ side: 'Left', ux: 0.25, uy: 0.55, pose: 'relaxed', ...o });
  const acts = (out: { actions: { type: string; payload?: Record<string, unknown> }[] }[]) => out.flatMap((f) => f.actions.map((a) => a.type + (a.payload?.slot ? ':' + a.payload.slot : '')));
  it('a fist on the RIGHT hand also plays the fist sound (slot 5)', () => {
    const seq: SynthPose[] = [...Array(25).fill('open'), ...Array(15).fill('fist'), ...Array(10).fill('open')];
    const { out } = run(script(seq.length, (i) => [R({ pose: seq[i] })]));
    expect(acts(out).filter((a) => a.startsWith('PLAY_SOUND'))).toEqual(['PLAY_SOUND:5']);
  });
  it('both hands in a V plays slot 6 once (one V alone does not), and the left V plays no piano keys', () => {
    const seq = (i: number) => (i < 25 ? 'open' : 'two') as SynthPose;
    const both = run(script(70, (i) => [L({ pose: seq(i) }), R({ pose: i < 35 ? 'open' : seq(i) })]));
    const a = acts(both.out).filter((x) => x.startsWith('PLAY_SOUND'));
    expect(a.filter((x) => x === 'PLAY_SOUND:6').length).toBe(1);
    const one = run(script(70, (i) => [R({ pose: seq(i) })]));
    expect(acts(one.out).filter((x) => x === 'PLAY_SOUND:6')).toEqual([]);
  });
  it('left L held loops slot 8 and stops it when the L is dropped; the right L does nothing', () => {
    const seq: SynthPose[] = [...Array(25).fill('open'), ...Array(40).fill('cshape'), ...Array(25).fill('open')];
    const { out } = run(script(seq.length, (i) => [L({ pose: seq[i] })]));
    const a = acts(out).filter((x) => x.startsWith('PLAY_SOUND') || x.startsWith('STOP_SOUND'));
    expect(a).toEqual(['PLAY_SOUND:8', 'STOP_SOUND:8']);
    const loop = out.flatMap((f) => f.actions).find((x) => x.type === 'PLAY_SOUND');
    expect(loop?.payload?.loop).toBe(1);
    const r = run(script(seq.length, (i) => [R({ pose: seq[i] })]));
    expect(acts(r.out).filter((x) => x.endsWith(':8'))).toEqual([]);
  });
  it('v0.9: a right fist that opens scatters the stickers (spread out); slapping does not', () => {
    const seq: SynthPose[] = [...Array(25).fill('open'), ...Array(12).fill('fist'), ...Array(25).fill('open')];
    const c = cloneConfig(); c.routing.follow = false;
    const r = sim(script(seq.length, (i) => [R({ ux: 0.6, uy: 0.3, pose: seq[i] })]), (w) => { for (let k = 0; k < 5; k++) w.add('a', 100 + k * 30, 600); }, c);
    expect(r.out.flatMap((f) => f.actions).filter((a) => a.type === 'SCATTER').length).toBe(1);
    const xs = r.w.inst.map((s) => s.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(400);
    const wave = (i: number) => (i < 25 ? 0.6 : 0.6 + 0.12 * Math.sin(((i - 25) / 10) * Math.PI * 2));
    const r2 = sim(script(60, (i) => [R({ ux: wave(i), uy: 0.3, pose: 'open' })]), (w) => { w.add('a', 100, 600); }, c);
    expect(r2.out.flatMap((f) => f.actions).filter((a) => a.type === 'SCATTER').length).toBe(0);
  });
  it('a pop-up sticker goes away by itself and is not saved', () => {
    const w = new StickerWorld();
    w.add('keep', 100, 100);
    w.pop('laugh', 500, 300, 5000, 1000);
    expect(w.inst.length).toBe(2);
    expect(w.toJSON().inst.length).toBe(1);
    w.step(4000, null, [], []);
    expect(w.inst.length).toBe(2);
    w.step(6100, null, [], []);
    expect(w.inst.map((s) => s.defId)).toEqual(['keep']);
  });
});

describe('v0.10 two-hand resize and right-hand puppets', () => {
  const L = (o: Partial<SynthHandOpts> = {}): SynthHandOpts => ({ side: 'Left', ux: 0.3, uy: 0.5, pose: 'relaxed', ...o });
  it('right pinch holds, left pinch + spreading the hands scales; re-pinching goes on (no upper limit)', () => {
    const n = 200;
    // right holds the sticker from frame 20; left pinches 40..90 while moving away, opens, comes back, pinches 120..180 moving away again
    const lx = (i: number) => (i < 40 ? 0.45 : i < 90 ? lerp(0.45, 0.1, (i - 40) / 50) : i < 120 ? lerp(0.1, 0.45, (i - 90) / 30) : i < 180 ? lerp(0.45, 0.1, (i - 120) / 60) : 0.1);
    const lp = (i: number): SynthPose => ((i >= 40 && i < 90) || (i >= 120 && i < 180) ? 'pinch1' : 'open');
    const fr = script(n, (i) => [L({ ux: lx(i), pose: lp(i) }), R({ ux: 0.6, uy: 0.5, pose: i < 20 ? 'open' : 'pinch1' })]);
    const c = cloneConfig(); c.routing.twoHandSize = true; c.routing.follow = false; // both off by default since v0.15
    const r = sim(fr, (w) => { w.add('a', 1280 * 0.6, 720 * 0.5); }, c);
    const at = (i: number) => r.trace[i].scale;
    expect(at(38)).toBeCloseTo(1, 2);
    expect(at(95)).toBeGreaterThan(1.8);
    // coming back with the left pinch open does not shrink it
    expect(Math.abs(at(118) - at(95)) / at(95)).toBeLessThan(0.03);
    expect(at(185)).toBeGreaterThan(Math.min(11.9, at(118) * 1.5)); // keeps growing (up to the 12x cap)
    // and the left hand played no piano keys meanwhile
    expect(r.out.flatMap((f) => f.actions).filter((a) => a.type === 'PLAY_SOUND' && a.side === 'Left').length).toBe(0);
  });
  it('bending one right finger asks for that finger\'s puppet (thumb 0 .. pinky 4)', () => {
    const seq: SynthPose[] = [];
    const add = (p: SynthPose, k: number) => { for (let i = 0; i < k; i++) seq.push(p); };
    add('open', 25);
    for (const p of ['flex5', 'flex2'] as SynthPose[]) { add(p, 6); add('open', 12); }
    const pc = cloneConfig(); pc.routing.rightPuppets = true; pc.routing.follow = false; // off by default since v0.14
    const r = run(script(seq.length, (i) => [R({ pose: seq[i] })]), pc);
    const pp = r.out.flatMap((f) => f.actions).filter((a) => a.type === 'PUPPET').map((a) => a.payload?.finger);
    expect(pp).toEqual([0, 2]);
  });
});

describe('v0.11 one-hand corner resize', () => {
  it('pinching a corner dot of the selected sticker and pulling outward grows it; letting go keeps the size', () => {
    // sticker centred at the pinch start minus a corner offset, so the pinch lands on its bottom-right corner
    const n = 90;
    const ux = (i: number) => (i < 30 ? 0.6 : i < 60 ? lerp(0.6, 0.8, (i - 30) / 30) : 0.8);
    const fr = script(n, (i) => [R({ ux: ux(i), uy: 0.55, pose: i < 20 ? 'open' : i < 70 ? 'pinch1' : 'open' })]);
    const c = cloneConfig(); c.routing.follow = false;
    const probe = run(script(25, () => [R({ ux: 0.6, uy: 0.55, pose: 'pinch1' })]), c);
    const p = probe.out[probe.out.length - 1].hands[0].pinchPointUser;
    // a cut-out sticker: its corners are transparent
    const r = sim(fr, (w) => { w.cfg.cornerResize = true; w.cfg.pushPull = false; w.mask = (_s, u, v) => Math.abs(u) < 0.3 && Math.abs(v) < 0.3; const s = w.add('a', p.x - 100, p.y - 100); w.select(s.id); }, c);
    const s = r.w.inst[0];
    expect(r.ev.find((e) => e.name === 'grab')?.detail).toBe('corner resize');
    expect(s.scale).toBeGreaterThan(1.6);
    // it did not move: resizing is around its centre
    expect(Math.abs(s.x - (p.x - 100))).toBeLessThan(2);
  });
});
