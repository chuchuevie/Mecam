/**
 * Core data types for the Mecam (Claude) pipeline.
 *
 * COORDINATE SPACES (see ARCHITECTURE.md §Coordinate spaces):
 *  - raw:   MediaPipe normalized landmarks of the UN-MIRRORED camera frame. x,y in 0..1, z relative depth
 *           (smaller = closer to camera, same scale as x). Inference ALWAYS runs on the un-mirrored frame.
 *  - px:    raw * (W, H, W). Isotropic pixel space used for all geometry and distances.
 *  - user:  selfie / user-perspective space: ux = W - px.x. "User moved hand to their left" = ux decreases.
 *           Gesture directions (swipe left/right) are defined here, so they never depend on preview mirroring.
 *  - view:  what the preview canvas shows: equal to `user` when previewMirror=true, equal to `px` otherwise.
 *           ONLY the renderer uses view space. Preview mirroring never touches identity or gestures.
 */

export type PhysicalSide = 'Left' | 'Right' | 'Unknown';
export type ModelLabel = 'Left' | 'Right';

export interface Vec3 { x: number; y: number; z: number }
export interface Vec2 { x: number; y: number }

/** One hand detection exactly as MediaPipe returned it (index-aligned across landmarks/world/handedness). */
export interface RawDetection {
  /** Index in the MediaPipe result arrays for this frame. */
  index: number;
  landmarks: Vec3[];
  world?: Vec3[];
  /** categoryName of handedness[index][0]; null if missing (never defaulted). */
  label: ModelLabel | null;
  /** score of handedness[index][0]; 0 if missing. */
  score: number;
}

export interface FrameInput {
  frameId: number;
  /** Monotonic ms relative to session start. */
  t: number;
  width: number;
  height: number;
  detections: RawDetection[];
}

export type TrackState = 'candidate' | 'confirmed' | 'ambiguous' | 'occluded' | 'lost';

export interface HandFeatures {
  /** palm centre in px space */
  center: Vec2;
  /** palm centre in user (selfie) space, px */
  userCenter: Vec2;
  /** hand size in px (wrist→middle MCP + index MCP→pinky MCP mix) */
  size: number;
  /** per-finger extension 0..1: thumb, index, middle, ring, pinky */
  extension: [number, number, number, number, number];
  extended: [boolean, boolean, boolean, boolean, boolean];
  /** 0..1 */
  openness: number;
  /** thumb-tip to fingertip distance / size for index, middle, ring, pinky */
  pinchDist: [number, number, number, number];
  /** palm roll angle in user space, radians (0 = fingers up) */
  palmAngle: number;
  /** index fingertip in user space px */
  indexTipUser: Vec2;
  /** thumb tip in user space px */
  thumbTipUser: Vec2;
  /** chirality evidence from image-space landmarks: >0 Left, <0 Right (sign convention configurable). Normalized ~ -1..1 */
  chirality: number;
  /** same computed on world landmarks if present (diagnostic only) */
  chiralityWorld: number | null;
  /** 2D palm width / palm length. ~0.55-0.8 facing camera (palm or back); < ~0.4 = edge-on (thumb or pinky side to camera) */
  palmRatio: number;
  /** some landmarks within 2% of the frame border (hand partly out of view) */
  nearBorder: boolean;
  /** thumb, index, middle, ring, pinky tips inside the frame (pinch gating only needs the two tips involved) */
  tipsInFrame?: [boolean, boolean, boolean, boolean, boolean];
  /** user-space px of thumb, index, middle, ring, pinky tips */
  tipsUser?: Vec2[];
  /** user-space px of the thumb, index, middle, ring, pinky knuckles (MCP) */
  mcpUser?: Vec2[];
  /** 0..1 how much the view supports handedness evidence (from palmRatio and nearBorder) */
  viewQuality: number;
}

export interface TrackSnapshot {
  trackId: number;
  state: TrackState;
  /** observed this frame (false for occluded/lost history) */
  observed: boolean;
  detectionIndex: number | null;
  rawLabel: ModelLabel | null;
  rawConfidence: number;
  normalizedLabel: ModelLabel | null;
  stablePhysicalSide: PhysicalSide;
  /** side remembered by the track (also for occluded history); NOT a live observation */
  retainedSide: PhysicalSide;
  /** 0..1 */
  identityConfidence: number;
  /** signed log-odds evidence, + = Left */
  evidence: number;
  /** recent fraction of frames whose fused per-frame vote agreed with stable side (or with leading side) */
  agreement: number;
  geoScore: number;
  geoWorld: number | null;
  screenPosition: Vec2; // user space px
  size: number;
  velocity: Vec2; // px/ms (px space)
  firstSeenAt: number;
  lastSeenAt: number;
  framesSeen: number;
  reason: string;
  switches: number;
  features: HandFeatures | null;
}

export interface IdentityFrame {
  frameId: number;
  t: number;
  tracks: TrackSnapshot[];
  /** association diagnostics */
  assoc: { trackId: number; detectionIndex: number; cost: number }[];
  ambiguousAssociation: boolean;
  multiPersonSuspected: boolean;
  notes: string[];
}

export type GestureName =
  | 'pose-start' | 'pose-end'
  | 'pinch-start' | 'pinch-end'
  | 'tap' | 'hold'
  | 'swipe-left' | 'swipe-right' | 'swipe-up' | 'swipe-down'
  | 'flex-start'
  | 'key-down'
  | 'paw'
  | 'clap';

export type PoseName = 'open' | 'fist' | 'point' | 'cshape' | 'two' | 'none';

export interface GestureEvent {
  name: GestureName;
  t: number;
  frameId: number;
  /** undefined for two-hand events */
  trackId?: number;
  /** pose name for pose-start/end, finger for pinch */
  detail?: string;
  data?: Record<string, number | string>;
}

export interface HandContinuous {
  trackId: number;
  pose: PoseName;
  pinchFinger: number | null; // 1..4 (index..pinky) currently pinched
  pinchHeldMs: number;
  openness: number;
  cSpread: number; // thumb-index spread / size, only meaningful in cshape
  userCenter: Vec2;
  indexTipUser: Vec2;
  /** midpoint of thumb tip and index tip (where a pinch grabs), user space px */
  pinchPointUser: Vec2;
  /** thumb->index vector in hand sizes (user space), for C-shape width vs height */
  thumbIndex: Vec2;
  speed: number; // hand sizes per second
  /** per-finger extension 0..1: thumb, index, middle, ring, pinky (for flexion scheme / uniform scale) */
  extension: number[];
  /** hand size in px (wrist..middle MCP based) */
  size: number;
  /** 2D palm width / length: low = edge-on, ~0.6-0.9 = palm or back facing the camera */
  palmRatio: number;
  /** fingertips (thumb..pinky), user space px */
  tipsUser: Vec2[];
}

export type ActionType =
  | 'PLAY_SOUND' | 'NEXT_STICKER' | 'PREVIOUS_STICKER' | 'SCALE' | 'STRETCH_X' | 'STRETCH_Y'
  | 'MOVE_BEGIN' | 'MOVE' | 'MOVE_END' | 'FOLLOW_START' | 'FOLLOW' | 'FOLLOW_END' | 'SPAWN' | 'BURST' | 'TOGGLE_AVATAR' | 'TOGGLE_FACE_SYNC' | 'STOP_SOUND' | 'SCATTER' | 'PUPPET';

export interface Action {
  type: ActionType;
  t: number;
  frameId: number;
  source: 'gesture' | 'mouse' | 'keyboard' | 'replay';
  side: PhysicalSide | 'Both';
  trackId?: number;
  confidence: number;
  payload?: Record<string, number | string>;
  /** gesture that caused it */
  cause: string;
}

export interface Suppressed {
  t: number;
  frameId: number;
  trackId?: number;
  cause: string;
  reason: string;
}
