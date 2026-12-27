import type { HandFeatures, Vec2, Vec3 } from './types';

export const LM = {
  WRIST: 0, THUMB_CMC: 1, THUMB_MCP: 2, THUMB_IP: 3, THUMB_TIP: 4,
  INDEX_MCP: 5, INDEX_PIP: 6, INDEX_DIP: 7, INDEX_TIP: 8,
  MIDDLE_MCP: 9, MIDDLE_PIP: 10, MIDDLE_DIP: 11, MIDDLE_TIP: 12,
  RING_MCP: 13, RING_PIP: 14, RING_DIP: 15, RING_TIP: 16,
  PINKY_MCP: 17, PINKY_PIP: 18, PINKY_DIP: 19, PINKY_TIP: 20,
} as const;

export const HAND_CONNECTIONS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];

export const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const scale = (a: Vec3, s: number): Vec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
export const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
export const len = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
export const dist = (a: Vec3, b: Vec3) => len(sub(a, b));
export const dist2 = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const clamp01 = (v: number) => clamp(v, 0, 1);

/** raw normalized landmarks -> isotropic pixel space (z uses the x scale, per MediaPipe docs). */
export function toPx(lms: Vec3[], W: number, H: number): Vec3[] {
  return lms.map((p) => ({ x: p.x * W, y: p.y * H, z: p.z * W }));
}

export function handSize(P: Vec3[]): number {
  const length = dist(P[LM.WRIST], P[LM.MIDDLE_MCP]);
  const width = dist(P[LM.INDEX_MCP], P[LM.PINKY_MCP]) * 1.25;
  return Math.max(1e-6, (length + width) / 2);
}

/**
 * Geometric chirality (pseudoscalar) of a hand from its 3D landmarks, in an UN-MIRRORED right-handed
 * camera frame (x right, y down, z away from camera).
 *
 *   n = (pinkyMCP - indexMCP) x (middleMCP - wrist)      (palm normal, orientation depends on chirality)
 *   s = mean over fingertips/thumb-IP of  n̂ · (tip - palmOrigin) / size
 *
 * Fingers and thumb sit/curl on the PALM side of the palm plane. Derivation (ARCHITECTURE.md):
 * a RIGHT hand gives s < 0, a LEFT hand s > 0, for any rotation (palm or back to camera).
 * Returned value is positive for Left. This is independent of MediaPipe's handedness label and of
 * preview mirroring, but relies on the model's relative depth (z) estimate, which is weak for a flat,
 * fully open hand (|s| ~ 0 -> no evidence). Mirroring the input image flips the sign.
 */
export function chirality(P: Vec3[], size?: number): number {
  const sz = size ?? handSize(P);
  const across = sub(P[LM.PINKY_MCP], P[LM.INDEX_MCP]);
  const up = sub(P[LM.MIDDLE_MCP], P[LM.WRIST]);
  const n = cross(across, up);
  const nl = len(n);
  if (nl < 1e-9) return 0;
  const nh = scale(n, 1 / nl);
  const origin = scale(add(add(P[LM.WRIST], P[LM.INDEX_MCP]), P[LM.PINKY_MCP]), 1 / 3);
  const pts = [LM.THUMB_IP, LM.THUMB_TIP, LM.INDEX_TIP, LM.MIDDLE_TIP, LM.RING_TIP, LM.PINKY_TIP, LM.INDEX_PIP, LM.MIDDLE_PIP];
  let s = 0;
  for (const i of pts) s += dot(nh, sub(P[i], origin));
  return s / pts.length / sz;
}

const FINGERS: [number, number, number, number][] = [
  [LM.INDEX_MCP, LM.INDEX_PIP, LM.INDEX_DIP, LM.INDEX_TIP],
  [LM.MIDDLE_MCP, LM.MIDDLE_PIP, LM.MIDDLE_DIP, LM.MIDDLE_TIP],
  [LM.RING_MCP, LM.RING_PIP, LM.RING_DIP, LM.RING_TIP],
  [LM.PINKY_MCP, LM.PINKY_PIP, LM.PINKY_DIP, LM.PINKY_TIP],
];

/** 0..1 straightness of a finger: wrist→tip distance relative to the wrist→mcp→pip→dip→tip chain. */
function fingerExtension(P: Vec3[], f: [number, number, number, number]): number {
  const w = P[LM.WRIST];
  const chain = dist(w, P[f[0]]) + dist(P[f[0]], P[f[1]]) + dist(P[f[1]], P[f[2]]) + dist(P[f[2]], P[f[3]]);
  const ratio = dist(w, P[f[3]]) / Math.max(1e-6, chain);
  return clamp01((ratio - 0.6) / (0.95 - 0.6));
}

function thumbExtension(P: Vec3[], size: number): number {
  const d = dist(P[LM.THUMB_TIP], P[LM.PINKY_MCP]) / size;
  return clamp01((d - 0.75) / (1.25 - 0.75));
}

export interface FeatureOpts { width: number; height: number; extEnter: number; prevExtended?: boolean[]; extExit: number }

/**
 * View quality for handedness evidence, measured on real camera data (session S20261201090909, single-hand
 * trials): with palmRatio < 0.4 BOTH the model label and the geometric chirality were wrong in 27-57% of
 * frames; with 0.5-0.9 under 3%. So edge-on views contribute nothing, transitional views count partly.
 */
export function viewQualityOf(palmRatio: number, nearBorder: boolean): number {
  let q: number;
  if (palmRatio < 0.42) q = 0;
  else if (palmRatio < 0.55) q = (palmRatio - 0.42) / 0.13;
  else if (palmRatio <= 0.88) q = 1;
  else if (palmRatio < 1.0) q = 1 - ((palmRatio - 0.88) / 0.12) * 0.6;
  else q = 0.4;
  if (nearBorder) q *= 0.5;
  return q;
}

export function computeFeatures(rawLms: Vec3[], world: Vec3[] | undefined, o: FeatureOpts): HandFeatures {
  const P = toPx(rawLms, o.width, o.height);
  const size = handSize(P);
  const ids = [LM.WRIST, LM.INDEX_MCP, LM.MIDDLE_MCP, LM.RING_MCP, LM.PINKY_MCP];
  let cx = 0, cy = 0;
  for (const i of ids) { cx += P[i].x; cy += P[i].y; }
  cx /= ids.length; cy /= ids.length;
  const ext: [number, number, number, number, number] = [
    thumbExtension(P, size),
    ...FINGERS.map((f) => fingerExtension(P, f)),
  ] as [number, number, number, number, number];
  const extended = ext.map((e, i) => {
    const was = o.prevExtended?.[i] ?? false;
    return was ? e > o.extExit : e > o.extEnter;
  }) as [boolean, boolean, boolean, boolean, boolean];
  const openness = (ext[0] * 0.5 + ext[1] + ext[2] + ext[3] + ext[4]) / 4.5;
  const tips = [LM.INDEX_TIP, LM.MIDDLE_TIP, LM.RING_TIP, LM.PINKY_TIP];
  const pinchDist = tips.map((t) => dist(P[LM.THUMB_TIP], P[t]) / size) as [number, number, number, number];
  const up = sub(P[LM.MIDDLE_MCP], P[LM.WRIST]);
  const palmAngle = Math.atan2(-up.x, -up.y); // user space: mirrored x
  let chiW: number | null = null;
  if (world && world.length === 21) chiW = chirality(world);
  const palmRatio = Math.hypot(P[LM.INDEX_MCP].x - P[LM.PINKY_MCP].x, P[LM.INDEX_MCP].y - P[LM.PINKY_MCP].y) /
    Math.max(1e-6, Math.hypot(P[LM.WRIST].x - P[LM.MIDDLE_MCP].x, P[LM.WRIST].y - P[LM.MIDDLE_MCP].y));
  const inF = (p: { x: number; y: number }) => p.x >= 0.01 && p.x <= 0.99 && p.y >= 0.01 && p.y <= 0.99;
  const tipsInFrame = [LM.THUMB_TIP, LM.INDEX_TIP, LM.MIDDLE_TIP, LM.RING_TIP, LM.PINKY_TIP].map((i) => inF(rawLms[i])) as [boolean, boolean, boolean, boolean, boolean];
  const nearBorder = rawLms.some((p) => p.x < 0.02 || p.x > 0.98 || p.y < 0.02 || p.y > 0.98);
  return {
    center: { x: cx, y: cy },
    userCenter: { x: o.width - cx, y: cy },
    size,
    extension: ext,
    extended,
    openness,
    pinchDist,
    palmAngle,
    indexTipUser: { x: o.width - P[LM.INDEX_TIP].x, y: P[LM.INDEX_TIP].y },
    thumbTipUser: { x: o.width - P[LM.THUMB_TIP].x, y: P[LM.THUMB_TIP].y },
    mcpUser: [LM.THUMB_MCP, LM.INDEX_MCP, LM.MIDDLE_MCP, LM.RING_MCP, LM.PINKY_MCP].map((i) => ({ x: o.width - P[i].x, y: P[i].y })),
    tipsUser: [LM.THUMB_TIP, LM.INDEX_TIP, LM.MIDDLE_TIP, LM.RING_TIP, LM.PINKY_TIP].map((i) => ({ x: o.width - P[i].x, y: P[i].y })),
    chirality: chirality(P, size),
    chiralityWorld: chiW,
    palmRatio,
    nearBorder,
    tipsInFrame,
    viewQuality: viewQualityOf(palmRatio, nearBorder),
  };
}
