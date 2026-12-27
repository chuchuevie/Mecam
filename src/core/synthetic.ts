/**
 * Synthetic hand generator for AUTOMATED TESTS ONLY. Produces MediaPipe-shaped raw detections
 * (un-mirrored camera frame) for a physically left or right hand, with pose, palm/back facing, roll,
 * position and size. Synthetic data proves code consistency, NEVER camera accuracy.
 *
 * Local hand frame: wrist at origin, fingers toward -y, thumb toward +x for a RIGHT hand whose palm faces
 * the camera (-z). A LEFT hand is the mirror image (x -> -x). Fingers curl toward the palm side (-z).
 */
import type { FrameInput, ModelLabel, RawDetection, Vec3 } from './types';

export type SynthPose = 'open' | 'fist' | 'point' | 'cshape' | 'pinch1' | 'pinch2' | 'pinch3' | 'pinch4' | 'relaxed' | 'two' | 'flex1' | 'flex2' | 'flex3' | 'flex4' | 'flex5' | 'half' | 'two_down' | 'two_tuck';

export interface SynthHandOpts {
  side: 'Left' | 'Right';
  /** centre in USER (selfie) space normalized 0..1 */
  ux: number;
  uy: number;
  /** hand size as fraction of frame width */
  size?: number;
  pose?: SynthPose;
  /** show back of hand to camera */
  back?: boolean;
  /** roll in radians */
  roll?: number;
  /** yaw about the vertical axis in radians (±π/2 = edge-on, palm facing sideways, as when clapping) */
  yaw?: number;
  /** model label to report (simulates model output incl. errors). Default: the true side ('direct' convention). */
  label?: ModelLabel | null;
  score?: number;
  /** C-shape spread 0..1 */
  spread?: number;
  /** extra z noise / flattening to emulate weak depth: 0 = full depth, 1 = flat */
  flatten?: number;
}

type V = Vec3;
const v = (x: number, y: number, z: number): V => ({ x, y, z });

function chain(base: V, dir0: V, lens: number[], curl: number, curlAxisToPalm: (d: V, a: number) => V): V[] {
  const pts: V[] = [base];
  let p = base;
  let angle = 0;
  for (let i = 0; i < lens.length; i++) {
    angle += curl * (i === 0 ? 0.9 : 1.25);
    const d = curlAxisToPalm(dir0, angle);
    p = v(p.x + d.x * lens[i], p.y + d.y * lens[i], p.z + d.z * lens[i]);
    pts.push(p);
  }
  return pts;
}

/** rotate a finger direction toward palm (-z) by angle around local x axis */
const curlFinger = (d: V, a: number): V => {
  const c = Math.cos(a), s = Math.sin(a);
  return v(d.x, d.y * c, -Math.abs(d.y) * s + d.z * c);
};

export function localRightHand(pose: SynthPose = 'open', spread = 0.6): V[] {
  const curls: Record<SynthPose, [number, number, number, number, number]> = {
    open: [0, 0.05, 0.05, 0.05, 0.05],
    relaxed: [0.2, 0.25, 0.28, 0.3, 0.32],
    fist: [0.9, 1.15, 1.15, 1.15, 1.15],
    point: [0.8, 0.05, 1.15, 1.15, 1.15],
    cshape: [0.1, 0.25, 1.15, 1.15, 1.15],
    two: [0.8, 0.05, 0.05, 1.15, 1.15],
    flex1: [0, 1.15, 0.05, 0.05, 0.05],
    flex2: [0, 0.05, 1.15, 0.05, 0.05],
    flex3: [0, 0.05, 0.05, 1.15, 0.05],
    flex4: [0, 0.05, 0.05, 0.05, 1.15],
    flex5: [1.6, 0.05, 0.05, 0.05, 0.05],
    half: [0.4, 0.55, 0.55, 0.55, 0.55],
    two_down: [0, 0.05, 1.15, 1.15, 0.05],
    /** a V sign with the thumb tucked over the folded ring finger (how most people make it) */
    two_tuck: [0.8, 0.05, 0.05, 1.15, 1.15],
    pinch1: [0.3, 0.45, 0.1, 0.1, 0.1],
    pinch2: [0.3, 0.1, 0.5, 0.1, 0.1],
    pinch3: [0.3, 0.1, 0.1, 0.55, 0.1],
    pinch4: [0.3, 0.1, 0.1, 0.1, 0.6],
  };
  const c = curls[pose];
  const P: V[] = new Array(21);
  P[0] = v(0, 0, 0);
  const mcp = [v(0.36, -0.92, -0.02), v(0.1, -1.0, 0), v(-0.13, -0.95, 0), v(-0.34, -0.84, 0.01)];
  const lens = [[0.42, 0.26, 0.2], [0.47, 0.29, 0.22], [0.44, 0.27, 0.21], [0.34, 0.21, 0.18]];
  const splay = [0.08, 0.0, -0.06, -0.14];
  for (let f = 0; f < 4; f++) {
    const d0 = v(splay[f], -1, 0);
    const n = Math.hypot(d0.x, d0.y);
    const pts = chain(mcp[f], v(d0.x / n, d0.y / n, 0), lens[f], c[f + 1], curlFinger);
    for (let j = 0; j < 4; j++) P[5 + f * 4 + j] = pts[j];
  }
  // thumb: CMC sits on the palm side
  const cmc = v(0.22, -0.22, -0.16);
  P[1] = cmc;
  const ab = pose === 'cshape' ? 0.4 + spread * 0.6 : 1;
  let dir = v(0.75 * ab + 0.2, -0.62, -0.3);
  const tl = [0.33, 0.29, 0.24];
  let p = cmc;
  const th: V[] = [];
  for (let i = 0; i < 3; i++) {
    const a = c[0] * (i + 1) * 0.55;
    // thumb curls across the palm: toward -x and -z
    const d = v(dir.x * Math.cos(a) - Math.sin(a) * 0.9, dir.y, dir.z - Math.sin(a) * 0.5);
    const nl = Math.hypot(d.x, d.y, d.z);
    p = v(p.x + (d.x / nl) * tl[i], p.y + (d.y / nl) * tl[i], p.z + (d.z / nl) * tl[i]);
    th.push(p);
  }
  P[2] = th[0]; P[3] = th[1]; P[4] = th[2];
  if (pose.startsWith('pinch') || pose === 'two_tuck') {
    const f = pose === 'two_tuck' ? 2 : Number(pose.slice(5)) - 1;
    const tip = P[8 + f * 4];
    // bend thumb so its tip meets the fingertip (slightly palmward)
    const target = v(tip.x, tip.y, tip.z - 0.03);
    P[4] = target;
    P[3] = v((P[2].x + target.x) / 2, (P[2].y + target.y) / 2, (P[2].z + target.z) / 2 - 0.04);
  }
  void dir; dir = v(0, 0, 0);
  return P;
}

export function syntheticDetection(o: SynthHandOpts, W: number, H: number, index = 0): RawDetection {
  const local = localRightHand(o.pose ?? 'relaxed', o.spread ?? 0.6);
  const mirrorLocal = o.side === 'Left';
  const size = (o.size ?? 0.16) * W; // px
  const roll = o.roll ?? 0;
  const back = !!o.back;
  const flatten = o.flatten ?? 0;
  // raw (un-mirrored) centre in px: user x is mirrored
  const cx = (1 - o.ux) * W;
  const cy = o.uy * H;
  const out: Vec3[] = local.map((p) => {
    let x = mirrorLocal ? -p.x : p.x;
    let y = p.y;
    let z = p.z;
    // centre the palm near the origin (palm centre ~ (0,-0.55))
    y += 0.55;
    if (back) { x = -x; z = -z; } // 180° yaw about vertical axis
    if (o.yaw) { const cy0 = Math.cos(o.yaw), sy0 = Math.sin(o.yaw); const nx = x * cy0 + z * sy0; z = -x * sy0 + z * cy0; x = nx; }
    const xr = x * Math.cos(roll) - y * Math.sin(roll);
    const yr = x * Math.sin(roll) + y * Math.cos(roll);
    z *= 1 - flatten;
    return { x: (cx + xr * size) / W, y: (cy + yr * size) / H, z: (z * size) / W };
  });
  const wz = out[0].z;
  for (const p of out) p.z -= wz;
  const label: ModelLabel | null = o.label !== undefined ? o.label : o.side;
  return { index, landmarks: out, label, score: o.score ?? (label ? 0.95 : 0) };
}

export function syntheticFrame(frameId: number, t: number, hands: SynthHandOpts[], W = 1280, H = 720): FrameInput {
  return { frameId, t, width: W, height: H, detections: hands.map((h, i) => syntheticDetection(h, W, H, i)) };
}

/** Linear interpolation helper for scripted trajectories. */
export const lerp = (a: number, b: number, s: number) => a + (b - a) * s;
