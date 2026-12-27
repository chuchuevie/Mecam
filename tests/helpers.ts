import { cloneConfig, type MecamConfig } from '../src/core/config';
import { Pipeline, type PipelineFrame } from '../src/core/pipeline';
import { syntheticFrame, type SynthHandOpts } from '../src/core/synthetic';
import type { FrameInput } from '../src/core/types';

export const FPS = 30;
export const DT = 1000 / FPS;

/** Build frames from a script: hands(i, t) returns the hands visible in frame i (or [] for none). */
export function script(n: number, hands: (i: number, t: number) => SynthHandOpts[], opts: { reorder?: (i: number) => boolean } = {}): FrameInput[] {
  const out: FrameInput[] = [];
  for (let i = 0; i < n; i++) {
    const t = i * DT;
    const f = syntheticFrame(i, t, hands(i, t));
    if (opts.reorder?.(i)) f.detections.reverse();
    f.detections.forEach((d, k) => (d.index = k));
    out.push(f);
  }
  return out;
}

export function run(frames: FrameInput[], cfg: MecamConfig = cloneConfig()) {
  const p = new Pipeline(cfg);
  const out: PipelineFrame[] = [];
  for (const f of frames) { const r = p.process(f); if (r) out.push(r); }
  return { p, out };
}

/** Physical side truth of the observed track nearest to a user-space x, for scoring scripted scenes. */
export function confirmedSides(fr: PipelineFrame) {
  return fr.identity.tracks.filter((t) => t.observed && t.state === 'confirmed').map((t) => ({ id: t.trackId, side: t.stablePhysicalSide, ux: t.screenPosition.x / fr.input.width }));
}

export function noDuplicateConfirmed(out: PipelineFrame[]) {
  for (const fr of out) {
    const s = confirmedSides(fr).map((c) => c.side);
    if (new Set(s).size !== s.length) return fr.input.frameId;
  }
  return -1;
}
