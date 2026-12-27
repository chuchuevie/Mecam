/**
 * IdentityResolver: raw detections -> tracks with a STABLE PHYSICAL (anatomical) side.
 *
 * Design rules (handoff §7):
 *  - Track identity (trackId) and physical role (stablePhysicalSide) are separate.
 *  - Association is motion/shape based (one-to-one optimal assignment with velocity prediction),
 *    NOT label based by default and never screen-position-as-identity.
 *  - Side is accumulated, decaying log-odds evidence from two independent channels:
 *      (1) the model handedness label, normalized ONCE by `labelConvention`;
 *      (2) a geometric chirality score from the 3D landmarks.
 *    Decay prevents infinite lock-in; hysteresis + agreement prevents flicker.
 *  - Missing labels contribute nothing (never defaulted to Right).
 *  - Conflicts (two tracks claiming one side, ambiguous crossing association) produce Unknown,
 *    never a forced opposite label.
 *  - Unmatched tracks become `occluded` (history only, never observed, never dispatch gestures).
 */
import type { IdentityConfig } from './config';
import { computeFeatures, clamp } from './geometry';
import type {
  FrameInput, HandFeatures, IdentityFrame, ModelLabel, PhysicalSide, RawDetection, TrackSnapshot, TrackState, Vec2,
} from './types';

interface Obs { det: RawDetection; f: HandFeatures; norm: ModelLabel | null }

interface Track {
  id: number;
  state: TrackState;
  L: number;
  stable: PhysicalSide;
  everConfirmed: boolean;
  firstSeen: number;
  lastSeen: number;
  lastUpdate: number;
  frames: number;
  fresh: number;
  recovered: boolean;
  center: Vec2;
  size: number;
  vel: Vec2;
  votes: number[];
  switches: number;
  reason: string;
  obs: Obs | null;
  geo: number;
  contra: number;
  lastVote: number;
}

export function normalizeLabel(label: ModelLabel | null, convention: IdentityConfig['labelConvention']): ModelLabel | null {
  if (!label) return null;
  if (convention === 'direct') return label;
  return label === 'Left' ? 'Right' : 'Left';
}

export class IdentityResolver {
  private tracks: Track[] = [];
  private nextId = 1;
  private lastT = 0;
  private W = 1;
  constructor(public cfg: IdentityConfig) {}

  reset() { this.tracks = []; this.nextId = 1; this.lastT = 0; }

  /** Ids of tracks currently observed. */
  get observedTracks() { return this.tracks.filter((t) => t.obs); }

  process(frame: FrameInput): IdentityFrame {
    const c = this.cfg;
    const t = frame.t;
    const notes: string[] = [];
    if (t < this.lastT) notes.push('non-monotonic-time');
    this.lastT = t;
    this.W = frame.width;

    const obs: Obs[] = frame.detections
      .filter((d) => d.landmarks && d.landmarks.length === 21)
      .map((det) => ({
        det,
        f: computeFeatures(det.landmarks, det.world, { width: frame.width, height: frame.height, extEnter: 0.62, extExit: 0.48 }),
        norm: normalizeLabel(det.label, c.labelConvention),
      }));
    if (frame.detections.length !== obs.length) notes.push('dropped-invalid-detection');

    const live = this.tracks.filter((tr) => tr.state !== 'lost');
    for (const tr of live) tr.obs = null;

    // ---------------- association (optimal one-to-one, brute force; n,m tiny)
    const cost = (tr: Track, o: Obs): number => {
      const dt = Math.min(t - tr.lastSeen, tr.state === 'occluded' ? c.maxPredictMs * 2 : c.maxPredictMs);
      const px = tr.center.x + tr.vel.x * dt;
      const py = tr.center.y + tr.vel.y * dt;
      const s = Math.max(tr.size, o.f.size);
      const d = Math.hypot(o.f.center.x - px, o.f.center.y - py) / s;
      const ratio = Math.max(tr.size, o.f.size) / Math.max(1e-6, Math.min(tr.size, o.f.size));
      const gate = tr.state === 'occluded' ? c.maxAssocDist * 1.3 : c.maxAssocDist;
      if (d > gate || ratio > c.maxSizeRatio) return Infinity;
      let k = d + c.wSize * Math.log(ratio);
      if (c.wLabelAssoc > 0 && o.norm && tr.stable !== 'Unknown' && o.norm !== tr.stable && o.det.score >= c.minLabelScore) k += c.wLabelAssoc;
      // after an occlusion (e.g. both hands lost mid-crossing) motion prediction is unreliable: if this detection's
      // trusted evidence (good view, label AND geometry agree) clearly says the other side, prefer another pairing
      if (tr.state === 'occluded' && tr.stable !== 'Unknown' && o.f.viewQuality >= 0.8 && o.norm && o.det.score >= 0.8) {
        const geoSide = o.f.chirality * c.geoSign > 0.12 ? 'Left' : o.f.chirality * c.geoSign < -0.12 ? 'Right' : null;
        if (geoSide === o.norm && o.norm !== tr.stable) k += c.recoveryContradictionCost;
      }
      return k;
    };
    const C = live.map((tr) => obs.map((o) => cost(tr, o)));
    const unmatched = c.maxAssocDist; // penalty for leaving an observation or track unmatched
    let best = { total: Infinity, pairs: [] as [number, number][] };
    let second = { total: Infinity, pairs: [] as [number, number][] };
    const used = new Array(live.length).fill(false);
    const rec = (oi: number, total: number, pairs: [number, number][]) => {
      if (oi === obs.length) {
        const unTracks = live.length - pairs.length;
        const tot = total + unTracks * unmatched * 0.5;
        if (tot < best.total) { second = best; best = { total: tot, pairs: [...pairs] }; }
        else if (tot < second.total) second = { total: tot, pairs: [...pairs] };
        return;
      }
      rec(oi + 1, total + unmatched, pairs); // obs unmatched
      for (let ti = 0; ti < live.length; ti++) {
        if (used[ti] || !Number.isFinite(C[ti][oi])) continue;
        used[ti] = true; pairs.push([ti, oi]);
        rec(oi + 1, total + C[ti][oi], pairs);
        pairs.pop(); used[ti] = false;
      }
    };
    rec(0, 0, []);

    // ambiguity: a different assignment of the same observations is almost as good while hands are close
    let ambiguous = false;
    if (best.pairs.length >= 2 && obs.length >= 2) {
      const o0 = obs[0].f, o1 = obs[1].f;
      const close = Math.hypot(o0.center.x - o1.center.x, o0.center.y - o1.center.y) / Math.max(o0.size, o1.size) < c.closeDist;
      const swapped = second.pairs.length === best.pairs.length && second.pairs.some(([ti, oi]) => !best.pairs.some(([a, b]) => a === ti && b === oi));
      if (close && swapped && second.total - best.total < c.ambiguityMargin) ambiguous = true;
    }

    const assoc: IdentityFrame['assoc'] = [];
    const matchedObs = new Set<number>();
    for (const [ti, oi] of best.pairs) {
      const tr = live[ti];
      matchedObs.add(oi);
      assoc.push({ trackId: tr.id, detectionIndex: obs[oi].det.index, cost: C[ti][oi] });
      const wasOccluded = tr.state === 'occluded';
      const gap = t - tr.lastSeen;
      const retained = tr.stable;
      this.observe(tr, obs[oi], t);
      // a brief dropout re-found where the hand was predicted, with no other hand nearby: same hand, keep its side
      const others = obs.filter((_, k) => k !== oi);
      const alone = others.every((o) => Math.hypot(o.f.center.x - obs[oi].f.center.x, o.f.center.y - obs[oi].f.center.y) / Math.max(o.f.size, obs[oi].f.size) > 2.5);
      if (wasOccluded && retained !== 'Unknown' && gap <= c.shortGapMs && C[ti][oi] <= c.shortGapMaxCost && alone && !ambiguous) {
        tr.reason = 'restored-after-short-gap';
      } else if (wasOccluded) {
        tr.L *= c.recoveryKeep;
        tr.stable = 'Unknown';
        tr.recovered = true;
        // judge the recovered hand on fresh evidence only (old votes may belong to the other hand)
        tr.votes = tr.votes.slice(-1);
        tr.fresh = 1;
        tr.reason = 'recovering-from-occlusion';
      }
      if (ambiguous) {
        tr.L *= c.ambiguousKeep;
        if (tr.stable !== 'Unknown') tr.reason = 'ambiguous-association(close hands)';
        tr.stable = 'Unknown';
        tr.fresh = 0;
        tr.votes.length = 0;
      }
    }
    for (let oi = 0; oi < obs.length; oi++) {
      if (matchedObs.has(oi)) continue;
      const tr: Track = {
        id: this.nextId++, state: 'candidate', L: 0, stable: 'Unknown', everConfirmed: false,
        firstSeen: t, lastSeen: t, lastUpdate: t, frames: 0, fresh: 0, recovered: false,
        center: obs[oi].f.center, size: obs[oi].f.size, vel: { x: 0, y: 0 }, votes: [], switches: 0,
        reason: 'new-track', obs: null, geo: 0, contra: 0, lastVote: 0,
      };
      this.observe(tr, obs[oi], t);
      this.tracks.push(tr);
      assoc.push({ trackId: tr.id, detectionIndex: obs[oi].det.index, cost: NaN });
    }

    // ---------------- side decisions for observed tracks
    const observed = this.tracks.filter((tr) => tr.obs);
    for (const tr of observed) this.decide(tr, observed);

    // duplicates: never two observed tracks with the same confirmed side
    for (const side of ['Left', 'Right'] as const) {
      const holders = observed.filter((tr) => tr.stable === side);
      if (holders.length < 2) continue;
      holders.sort((a, b) => Math.abs(b.L) - Math.abs(a.L));
      const strong = holders[0];
      for (const h of holders.slice(1)) {
        h.stable = 'Unknown';
        h.reason = `duplicate-side-conflict(${side} held by #${strong.id})`;
      }
      if (Math.abs(strong.L) - Math.abs(holders[1].L) < 1) {
        strong.stable = 'Unknown';
        strong.reason = `duplicate-side-conflict(evidence too close to #${holders[1].id})`;
      }
    }
    // an observed confirmed side supersedes an occluded history track with the same side
    for (const tr of this.tracks) {
      if (tr.obs || tr.state !== 'occluded' || tr.stable === 'Unknown') continue;
      const other = observed.find((o) => o.stable === tr.stable);
      if (other) { tr.state = 'lost'; tr.reason = `superseded-by-#${other.id}`; }
    }

    // ---------------- unmatched tracks: occlusion / loss
    for (const tr of live) {
      if (tr.obs || tr.state === 'lost') continue;
      if (tr.state !== 'occluded') {
        if (!tr.everConfirmed && tr.frames < c.minFramesToRetain) { tr.state = 'lost'; tr.reason = 'dropped-short-candidate'; continue; }
        tr.state = 'occluded';
        tr.reason = 'unmatched->occluded';
      }
      if (t - tr.lastSeen > c.occlusionRetentionMs) { tr.state = 'lost'; tr.reason = 'occlusion-timeout'; }
    }

    // states for observed
    for (const tr of observed) {
      if (tr.stable !== 'Unknown') tr.state = 'confirmed';
      else if (!tr.everConfirmed && tr.frames < c.minConfirmFrames * 3 && !tr.reason.startsWith('duplicate') && !ambiguous) tr.state = 'candidate';
      else tr.state = 'ambiguous';
    }

    let multi = obs.length > 2;
    if (observed.length === 2) {
      const r = Math.max(observed[0].size, observed[1].size) / Math.min(observed[0].size, observed[1].size);
      if (r > c.multiPersonSizeRatio) multi = true;
    }
    if (multi) notes.push('multi-person-suspected');

    const snaps = this.tracks.map((tr) => this.snapshot(tr));
    this.tracks = this.tracks.filter((tr) => tr.state !== 'lost');
    return { frameId: frame.frameId, t, tracks: snaps, assoc, ambiguousAssociation: ambiguous, multiPersonSuspected: multi, notes };
  }

  private observe(tr: Track, o: Obs, t: number) {
    const c = this.cfg;
    const dtSeen = t - tr.lastSeen;
    if (tr.frames > 0 && dtSeen > 0 && tr.state !== 'occluded') {
      const vx = (o.f.center.x - tr.center.x) / dtSeen;
      const vy = (o.f.center.y - tr.center.y) / dtSeen;
      tr.vel = { x: c.velocityAlpha * vx + (1 - c.velocityAlpha) * tr.vel.x, y: c.velocityAlpha * vy + (1 - c.velocityAlpha) * tr.vel.y };
    } else if (tr.state === 'occluded') {
      tr.vel = { x: 0, y: 0 };
    }
    tr.center = o.f.center;
    tr.size = tr.frames === 0 ? o.f.size : tr.size * 0.6 + o.f.size * 0.4;
    // evidence, weighted by how much this view can be trusted (edge-on / partly out of frame -> little or none)
    const q = o.f.viewQuality;
    const dt = Math.max(0, t - tr.lastUpdate);
    if (!(q < 0.2 && c.freezeWhenNoView)) {
      const tau = q < 0.2 ? c.decayTauMs * c.lowViewDecaySlowdown : c.decayTauMs;
      tr.L *= Math.exp(-dt / tau);
    }
    let lab = 0;
    if (o.norm && o.det.score >= c.minLabelScore) {
      lab = ((o.det.score - c.minLabelScore) / (1 - c.minLabelScore)) * c.wLabel * (o.norm === 'Left' ? 1 : -1);
    }
    const g = o.f.chirality * c.geoSign;
    tr.geo = g;
    let geo = 0;
    if (Math.abs(g) > c.geoDeadzone) {
      geo = c.wGeo * clamp((Math.abs(g) - c.geoDeadzone) / Math.max(1e-6, c.geoSaturation - c.geoDeadzone), 0, 1) * Math.sign(g);
    }
    const vote = (lab + geo) * q;
    tr.lastVote = vote;
    tr.L = clamp(tr.L + vote, -c.maxEvidence, c.maxEvidence);
    if (q >= 0.2) {
      tr.votes.push(Math.abs(vote) < 0.05 ? 0 : Math.sign(vote));
      if (tr.votes.length > c.agreementWindow) tr.votes.shift();
      tr.fresh++;
    }
    // contradiction: a confirmed side strongly contradicted by this frame's trusted evidence
    const against = tr.stable === 'Left' ? -vote : tr.stable === 'Right' ? vote : 0;
    // only well-seen frames may contradict (transitional / edge-on views are unreliable for BOTH channels)
    if (q >= 0.8) tr.contra = against >= c.contradictionVote ? tr.contra + 1 : 0;
    tr.obs = o;
    tr.lastSeen = t;
    tr.lastUpdate = t;
    tr.frames++;
  }

  private agreement(tr: Track, side: 'Left' | 'Right'): number {
    if (!tr.votes.length) return 0;
    const s = side === 'Left' ? 1 : -1;
    return tr.votes.filter((v) => v === s).length / tr.votes.length;
  }

  private decide(tr: Track, observed: Track[]) {
    const c = this.cfg;
    if (tr.stable !== 'Unknown' && tr.contra >= c.contradictionFrames) {
      tr.L *= c.contradictionKeep;
      tr.stable = 'Unknown';
      tr.reason = 'contradiction(label+geometry disagree with side)';
      tr.contra = 0;
      tr.fresh = 0;
      tr.votes.length = 0;
      return;
    }
    const leading: 'Left' | 'Right' = tr.L >= 0 ? 'Left' : 'Right';
    const strength = Math.abs(tr.L);
    const ag = this.agreement(tr, leading);
    const needFresh = tr.recovered ? 2 : c.minConfirmFrames;
    const canConfirm = strength >= c.enter && ag >= c.minAgreement && tr.fresh >= needFresh;
    const heldBy = observed.find((o) => o !== tr && o.stable === leading && Math.abs(o.L) >= strength);
    if (tr.stable === 'Unknown') {
      if (canConfirm) {
        if (heldBy) { tr.reason = `blocked(${leading} held by #${heldBy.id})`; return; }
        tr.stable = leading;
        tr.everConfirmed = true;
        tr.recovered = false;
        tr.reason = 'confirmed:evidence';
      } else if (tr.reason === 'confirmed:evidence' || tr.reason === 'new-track') {
        tr.reason = 'accumulating-evidence';
      }
      return;
    }
    if (leading !== tr.stable && canConfirm) {
      tr.stable = leading;
      tr.switches++;
      tr.reason = 'switch:sustained-opposite-evidence';
      return;
    }
    const toward = tr.stable === 'Left' ? tr.L : -tr.L;
    if (toward < c.exit) { tr.stable = 'Unknown'; tr.reason = 'evidence-weak'; }
  }

  private snapshot(tr: Track): TrackSnapshot {
    const o = tr.obs;
    return {
      trackId: tr.id,
      state: tr.state,
      observed: !!o,
      detectionIndex: o ? o.det.index : null,
      rawLabel: o ? o.det.label : null,
      rawConfidence: o ? o.det.score : 0,
      normalizedLabel: o ? o.norm : null,
      stablePhysicalSide: tr.state === 'confirmed' ? tr.stable : 'Unknown',
      retainedSide: tr.stable,
      identityConfidence: tr.state === 'confirmed' ? Math.min(1, Math.abs(tr.L) / this.cfg.maxEvidence) : 0,
      evidence: tr.L,
      agreement: this.agreement(tr, tr.L >= 0 ? 'Left' : 'Right'),
      geoScore: tr.geo,
      geoWorld: o ? o.f.chiralityWorld : null,
      screenPosition: { x: this.W - tr.center.x, y: tr.center.y },
      size: tr.size,
      velocity: tr.vel,
      firstSeenAt: tr.firstSeen,
      lastSeenAt: tr.lastSeen,
      framesSeen: tr.frames,
      reason: tr.reason,
      switches: tr.switches,
      features: o ? o.f : null,
    };
  }
}
