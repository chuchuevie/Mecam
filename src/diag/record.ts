/**
 * Diagnostic recording: compact per-frame records with the RAW detections (enough for exact replay)
 * plus what each layer decided. Local only, never uploaded. No camera pixels are stored.
 */
import type { PipelineFrame } from '../core/pipeline';
import type { FrameInput, ModelLabel, RawDetection } from '../core/types';
import type { UpstreamHand } from '../core/upstreamBaseline';

export interface DetRec { i: number; l: ModelLabel | null; s: number; lm: number[]; wl?: number[] }
export interface TrackRec {
  id: number; st: string; sd: string; rs: string; L: number; raw: ModelLabel | null; rc: number; nl: ModelLabel | null;
  g: number; gw: number | null; ux: number; uy: number; obs: boolean; di: number | null; rsn: string; sw: number; ic: number;
}
export interface FrameRec {
  f: number; t: number; w: number; h: number;
  det: DetRec[];
  tr: TrackRec[];
  ev: string[];
  act: { type: string; side: string; tid?: number; p?: Record<string, number | string>; cause: string }[];
  sup: { tid?: number; cause: string; reason: string }[];
  clap: string;
  up?: { id: number; h: string; ux: number }[];
  inferMs?: number;
  amb?: boolean;
  multi?: boolean;
}

const r5 = (v: number) => Math.round(v * 1e5) / 1e5;
const flat = (pts: { x: number; y: number; z: number }[]) => pts.flatMap((p) => [r5(p.x), r5(p.y), r5(p.z)]);
const unflat = (a: number[]) => { const out = []; for (let i = 0; i < a.length; i += 3) out.push({ x: a[i], y: a[i + 1], z: a[i + 2] }); return out; };

export function toRecord(fr: PipelineFrame, up?: UpstreamHand[], inferMs?: number): FrameRec {
  const i = fr.input;
  return {
    f: i.frameId, t: Math.round(i.t * 10) / 10, w: i.width, h: i.height,
    det: i.detections.map((d) => ({ i: d.index, l: d.label, s: r5(d.score), lm: flat(d.landmarks), wl: d.world ? flat(d.world) : undefined })),
    tr: fr.identity.tracks.map((t) => ({
      id: t.trackId, st: t.state, sd: t.stablePhysicalSide, rs: t.retainedSide, L: Math.round(t.evidence * 100) / 100,
      raw: t.rawLabel, rc: r5(t.rawConfidence), nl: t.normalizedLabel, g: Math.round(t.geoScore * 1000) / 1000,
      gw: t.geoWorld === null ? null : Math.round(t.geoWorld * 1000) / 1000,
      ux: Math.round(t.screenPosition.x), uy: Math.round(t.screenPosition.y), obs: t.observed, di: t.detectionIndex,
      rsn: t.reason, sw: t.switches, ic: Math.round(t.identityConfidence * 100) / 100,
    })),
    ev: fr.events.map((e) => `${e.name}${e.detail ? ':' + e.detail : ''}${e.trackId !== undefined ? '#' + e.trackId : ''}`),
    act: fr.actions.filter((a) => a.type !== 'MOVE' && a.type !== 'STRETCH_X' && a.type !== 'STRETCH_Y').map((a) => ({ type: a.type, side: a.side, tid: a.trackId, p: a.payload, cause: a.cause })),
    sup: fr.suppressed.map((s) => ({ tid: s.trackId, cause: s.cause, reason: s.reason })),
    clap: fr.clap.phase + (fr.clap.lastReject ? `|${fr.clap.lastReject}` : ''),
    up: up?.map((u) => ({ id: u.id, h: u.handedness, ux: Math.round(u.userX) })),
    inferMs: inferMs !== undefined ? Math.round(inferMs * 10) / 10 : undefined,
    amb: fr.identity.ambiguousAssociation || undefined,
    multi: fr.identity.multiPersonSuspected || undefined,
  };
}

export function toFrameInput(r: FrameRec): FrameInput {
  const detections: RawDetection[] = r.det.map((d) => ({ index: d.i, label: d.l, score: d.s, landmarks: unflat(d.lm), world: d.wl ? unflat(d.wl) : undefined }));
  return { frameId: r.f, t: r.t, width: r.w, height: r.h, detections };
}

/** Bounded ring buffer of frame records; tracks how many were dropped. */
export class FrameBuffer {
  frames: FrameRec[] = [];
  dropped = 0;
  constructor(public capacity = 30 * 180) {}
  push(r: FrameRec) {
    this.frames.push(r);
    if (this.frames.length > this.capacity) { this.frames.shift(); this.dropped++; }
  }
  between(f0: number, f1: number) { return this.frames.filter((r) => r.f >= f0 && r.f <= f1); }
  clear() { this.frames = []; this.dropped = 0; }
}
