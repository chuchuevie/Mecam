import { describe, expect, it } from 'vitest';
import { LaughDetector, type LaughEvent } from '../src/core/laugh';

const S = (t: number, jawOpen: number, smile: number, present = true) => ({ t, present, jawOpen, smile, cx: 600, cy: 300, size: 200 });

describe('open-mouth laugh (v0.9: start and end)', () => {
  it('a closed smile or an open neutral mouth never starts a laugh', () => {
    const d = new LaughDetector();
    const ev: LaughEvent[] = [];
    for (let t = 0; t < 1500; t += 33) ev.push(d.process(S(t, 0.05, 0.8)));
    for (let t = 1500; t < 3000; t += 33) ev.push(d.process(S(t, 0.6, 0.05)));
    expect(ev.filter(Boolean)).toEqual([]);
  });
  it('a laugh lasts while it goes on (gaps between "ha"s bridged) and ends after the mouth stays closed', () => {
    const d = new LaughDetector();
    const ev: { t: number; e: LaughEvent }[] = [];
    const seg = (a: number, b: number, j: number, s: number, present = true) => { for (let t = a; t < b; t += 33) { const e = d.process(S(t, j, s, present)); if (e) ev.push({ t, e }); } };
    seg(0, 1000, 0.6, 0.7);
    seg(1000, 1300, 0.1, 0.5); // short gap between ha-ha-ha
    seg(1300, 2500, 0.45, 0.6);
    seg(2500, 2700, 0, 0, false); // face lost for a moment
    seg(2700, 3500, 0.5, 0.6);
    seg(3500, 5000, 0.05, 0.1); // stops laughing
    expect(ev.map((x) => x.e)).toEqual(['start', 'end']);
    expect(ev[1].t).toBeGreaterThan(3500 + 600);
    expect(ev[1].t).toBeLessThan(3500 + 900);
  });
  it('the next laugh can start again after it ended', () => {
    const d = new LaughDetector();
    const ev: LaughEvent[] = [];
    const seg = (a: number, b: number, j: number, s: number) => { for (let t = a; t < b; t += 33) ev.push(d.process(S(t, j, s))); };
    seg(0, 800, 0.6, 0.7); seg(800, 2000, 0.05, 0.1); seg(2000, 2800, 0.6, 0.7);
    expect(ev.filter(Boolean)).toEqual(['start', 'end', 'start']);
  });
});
