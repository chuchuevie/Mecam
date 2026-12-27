/**
 * Offline replay of an exported Gesture Lab session through the pipeline (same code as the browser).
 * usage: npm run replay -- session.json [config.json]
 * Prints per-trial metrics for the recorded run vs the replay with the given/default config.
 */
import { readFileSync } from 'node:fs';
import { cloneConfig, mergeConfig } from '../src/core/config';
import { Pipeline } from '../src/core/pipeline';
import { toFrameInput, toRecord, type FrameRec } from '../src/diag/record';
import { CASES } from '../src/qa/cases';
import { computeTrialMetrics } from '../src/qa/metrics';

const [file, cfgFile] = process.argv.slice(2);
if (!file) { console.error('usage: npm run replay -- session.json [config.json]'); process.exit(2); }
const j = JSON.parse(readFileSync(file, 'utf8'));
const cfg = cfgFile ? mergeConfig(JSON.parse(readFileSync(cfgFile, 'utf8'))) : j.config ? mergeConfig(j.config) : cloneConfig();
const frames: FrameRec[] = j.frames ?? [];
console.log(`session ${j.session?.id} · ${frames.length} frames · recorded by ${j.meta?.appVersion} ${j.meta?.commit} · sampling ${j.sampling}`);
console.log(`replay config: labelConvention=${cfg.identity.labelConvention} geoSign=${cfg.identity.geoSign} (${cfgFile ? 'from ' + cfgFile : 'as recorded'})`);
const p = new Pipeline(cfg);
const recs: FrameRec[] = [];
let prevF = -1;
for (const r of frames) {
  if (prevF >= 0 && r.f !== prevF + 1) { p.reset(); } // gap between trial windows: start fresh
  prevF = r.f;
  const fr = p.process(toFrameInput(r));
  if (fr) recs.push(toRecord(fr));
}
const rows = [];
for (const t of j.session?.trials ?? []) {
  if (t.endFrame === null) continue;
  const truth = CASES.find((c) => c.id === t.caseId)?.truth ?? 'manual';
  const m = computeTrialMetrics(recs.filter((r) => r.f >= t.startFrame && r.f <= t.endFrame), truth, cfg.identity.labelConvention);
  const o = t.metrics;
  rows.push({ trial: `${t.caseId}#${t.trial}`, human: t.verdict, recAuto: o?.autoVerdict, recCWU: o ? `${o.correct}/${o.wrong}/${o.unknown}` : '-', replayAuto: m.autoVerdict, replayCWU: `${m.correct}/${m.wrong}/${m.unknown}`, dup: m.duplicateSideFrames, sw: m.identitySwitches, acqMs: m.acquisitionMs.map((x) => x.toFixed(0)).join('|'), rawAgree: m.rawLabelAgreement?.toFixed(2) });
}
console.table(rows);
