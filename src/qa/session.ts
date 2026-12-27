import type { FrameRec } from '../diag/record';
import { CASES, type QACase } from './cases';
import { computeTrialMetrics, percentile, type TrialMetrics } from './metrics';

export type Verdict = 'PASS' | 'FAIL' | 'UNCERTAIN' | 'NOT RUN';

export interface Mark { t: number; frameId: number; note: string }

export interface Trial {
  sessionId: string;
  caseId: string;
  trial: number;
  startFrame: number;
  endFrame: number | null;
  startT: number;
  endT: number | null;
  wallStart: string;
  mirror: boolean;
  labelConvention: string;
  calibrated: boolean;
  verdict: Verdict;
  notes: string;
  marks: Mark[];
  metrics: TrialMetrics | null;
}

export class QASession {
  id = `S${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}`;
  trials: Trial[] = [];
  active: Trial | null = null;

  caseById(id: string): QACase { return CASES.find((c) => c.id === id) ?? CASES[0]; }
  count(caseId: string) { return this.trials.filter((t) => t.caseId === caseId && t.endFrame !== null).length; }

  start(caseId: string, frameId: number, t: number, ctx: { mirror: boolean; labelConvention: string; calibrated: boolean }) {
    if (this.active) return this.active;
    this.active = {
      sessionId: this.id, caseId, trial: this.count(caseId) + 1, startFrame: frameId, endFrame: null, startT: t, endT: null,
      wallStart: new Date().toISOString(), mirror: ctx.mirror, labelConvention: ctx.labelConvention, calibrated: ctx.calibrated,
      verdict: 'NOT RUN', notes: '', marks: [], metrics: null,
    };
    this.trials.push(this.active);
    return this.active;
  }

  stop(frameId: number, t: number, frames: FrameRec[], convention: 'flip' | 'direct') {
    const tr = this.active;
    if (!tr) return null;
    tr.endFrame = frameId; tr.endT = t;
    tr.metrics = computeTrialMetrics(frames, this.caseById(tr.caseId).truth, convention);
    this.active = null;
    return tr;
  }

  mark(frameId: number, t: number, note: string) {
    const tr = this.active ?? this.trials[this.trials.length - 1];
    if (tr) tr.marks.push({ t, frameId, note: note || 'failure marked' });
    return tr;
  }

  clear() { this.trials = []; this.active = null; this.id = `S${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}`; }

  csv(): string {
    const head = ['session', 'case', 'trial', 'verdict', 'autoVerdict', 'mirror', 'convention', 'calibrated', 'durationMs', 'scoredHandFrames', 'correct', 'wrong', 'unknown',
      'accInclUnknown', 'accConfirmed', 'settledUnknownRate', 'duplicateFrames', 'switches', 'trackIds', 'acqMs', 'recoveryMs', 'misroutes', 'actionsWhileUnresolved', 'rawLabelAgreement', 'upstreamAgreement', 'suspectFrames', 'unscoredFrames', 'marks', 'notes'];
    const f = (v: unknown) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rows = this.trials.map((t) => {
      const m = t.metrics;
      return [t.sessionId, t.caseId, t.trial, t.verdict === 'NOT RUN' ? 'not judged' : t.verdict, m?.autoVerdict, t.mirror, t.labelConvention, t.calibrated, m?.durationMs?.toFixed(0), m?.scoredHandFrames, m?.correct, m?.wrong, m?.unknown,
        m?.accuracyInclUnknown?.toFixed(3), m?.accuracyAmongConfirmed?.toFixed(3), m?.settledUnknownRate?.toFixed(3), m?.duplicateSideFrames, m?.identitySwitches, m?.trackIds,
        m?.acquisitionMs.map((x) => x.toFixed(0)).join('|'), m?.recoveryMs.map((x) => x.toFixed(0)).join('|'), m?.roleMisroutes, m?.actionsWhileUnresolved,
        m?.rawLabelAgreement?.toFixed(3), m?.upstreamAgreement?.toFixed(3), m?.suspectFrames, m?.unscoredHandFrames, t.marks.map((k) => `${k.frameId}:${k.note}`).join('|'), t.notes].map(f).join(',');
    });
    return [head.join(','), ...rows].join('\n');
  }

  markdown(meta: Record<string, unknown>): string {
    const lines = [`# Mecam (Claude) Gesture Lab QA session ${this.id}`, '', '```json', JSON.stringify(meta, null, 2), '```', '',
      'Human verdict is authoritative; auto verdict is a hint computed from recorded frames.', '',
      '| case | trials | human PASS | FAIL | UNCERTAIN | not judged | auto FAIL | wrong frames | unknown frames | dup frames | switches | acq median / p95 ms |', '|---|---|---|---|---|---|---|---|---|---|---|---|'];
    for (const c of CASES) {
      const ts = this.trials.filter((t) => t.caseId === c.id && t.metrics);
      if (!ts.length) continue;
      const acq = ts.flatMap((t) => t.metrics!.acquisitionMs);
      const sum = (k: keyof TrialMetrics) => ts.reduce((s, t) => s + (Number(t.metrics![k]) || 0), 0);
      lines.push(`| ${c.id} ${c.title} | ${ts.length}/${c.reps} | ${ts.filter((t) => t.verdict === 'PASS').length} | ${ts.filter((t) => t.verdict === 'FAIL').length} | ${ts.filter((t) => t.verdict === 'UNCERTAIN').length} | ${ts.filter((t) => t.verdict === 'NOT RUN').length} | ${ts.filter((t) => t.metrics!.autoVerdict === 'FAIL').length} | ${sum('wrong')} | ${sum('unknown')} | ${sum('duplicateSideFrames')} | ${sum('identitySwitches')} | ${percentile(acq, 0.5)?.toFixed(0) ?? '-'} / ${percentile(acq, 0.95)?.toFixed(0) ?? '-'} |`);
    }
    const notRun = CASES.filter((c) => !this.trials.some((t) => t.caseId === c.id && t.metrics)).map((c) => c.id);
    lines.push('', `NOT RUN cases: ${notRun.join(', ') || 'none'}`);
    return lines.join('\n');
  }
}
