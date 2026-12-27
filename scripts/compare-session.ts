/**
 * Replay a recorded session through the CURRENT pipeline and summarise per case:
 * wrong-confirmed frames, unknown frames, switches, suspect frames, claps/swipes/pinches/sounds.
 * usage: npx tsx scripts/compare-session.ts session.json [--json out.json]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { cloneConfig } from '../src/core/config';
import { Pipeline } from '../src/core/pipeline';
import { toFrameInput, toRecord, type FrameRec } from '../src/diag/record';
import { CASES } from '../src/qa/cases';
import { computeTrialMetrics } from '../src/qa/metrics';

const file = process.argv[2];
const j = JSON.parse(readFileSync(file, 'utf8'));
const frames: FrameRec[] = j.frames;
const p = new Pipeline(cloneConfig());
const recs = new Map<number, FrameRec>();
let prev = -1;
for (const r of frames) {
  if (prev >= 0 && r.f !== prev + 1) p.reset();
  prev = r.f;
  const fr = p.process(toFrameInput(r));
  if (fr) recs.set(r.f, toRecord(fr));
}
const out: Record<string, unknown>[] = [];
for (const t of j.session.trials) {
  if (t.endFrame === null) continue;
  const fs: FrameRec[] = [];
  for (let f = t.startFrame; f <= t.endFrame; f++) { const r = recs.get(f); if (r) fs.push(r); }
  const truth = CASES.find((c) => c.id === t.caseId)?.truth ?? 'manual';
  const m = computeTrialMetrics(fs, truth, 'direct');
  const ev = fs.flatMap((r) => r.ev);
  const act = fs.flatMap((r) => r.act.map((a) => a.type + (a.p?.slot ? a.p.slot : '')));
  const count = (xs: string[], pre: string) => xs.filter((x) => x.startsWith(pre)).length;
  out.push({
    trial: `${t.caseId}#${t.trial}`, auto: m.autoVerdict, C: m.correct, W: m.wrong, U: m.unknown, unscored: m.unscoredHandFrames, sw: m.identitySwitches, suspect: m.suspectFrames,
    acq: m.acquisitionMs.map((x) => x.toFixed(0)).join('|'), rec: m.recoveryMs.map((x) => x.toFixed(0)).join('|'),
    clap: count(ev, 'clap'), swL: count(ev, 'swipe-left'), swR: count(ev, 'swipe-right'), PREV: count(act, 'PREVIOUS'), NEXT: count(act, 'NEXT'),
    sounds: act.filter((a) => a.startsWith('PLAY_SOUND')).map((a) => a.slice(10)).join(''), avatar: count(act, 'TOGGLE_AVATAR'), moveBegin: count(act, 'MOVE_BEGIN'),
  });
}
if (process.argv[3] === '--json') writeFileSync(process.argv[4], JSON.stringify(out, null, 1));
else console.table(out);
