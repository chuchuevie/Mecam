/**
 * Machine-readable configuration. Every threshold here is PROVISIONAL until measured with a real camera.
 * Units: distances are in "hand sizes" (scale-normalised) unless stated, times in ms.
 */

export const APP_VERSION = '1.0.0';
export const CONFIG_SCHEMA = 11;
export const STORAGE_NS = 'mecam-claude:';

export interface IdentityConfig {
  /**
   * How MediaPipe's handedness label maps to the user's anatomical hand for an UN-MIRRORED input frame.
   *  - 'flip':   label describes the hand as if the image were mirrored (legacy MediaPipe Hands docs;
   *              what open-source-hands and hand-gesture-3d assume) -> physical = opposite(label)
   *  - 'direct': label already names the subject's anatomical hand (current Tasks Python API docs) -> physical = label
   * The docs disagree. Default 'direct' because (a) the current Tasks API reference says labels correspond to the
   * subject's hands and invert for a mirrored image, and (b) the static-image check (QA_REPORT.md) found the raw
   * label agrees with the independent geometric chirality under 'direct' and inverts on the mirrored image.
   * This is NOT a camera acceptance result: calibration / the label-vs-geometry monitor confirm it per setup.
   * Applied at exactly one boundary (normalizeLabel).
   */
  labelConvention: 'flip' | 'direct';
  /** +1: use derived chirality sign; -1: calibration found it reversed. */
  geoSign: 1 | -1;
  /** per-frame evidence weight of a fully confident model label */
  wLabel: number;
  /** per-frame evidence weight of a saturated geometric chirality score */
  wGeo: number;
  /** chirality |score| below this contributes nothing */
  geoDeadzone: number;
  /** chirality |score| at which geometric evidence saturates */
  geoSaturation: number;
  /** model handedness score below this contributes nothing */
  minLabelScore: number;
  /** evidence decay time constant (ms). Prevents infinite lock-in. */
  decayTauMs: number;
  /** evidence clamp */
  maxEvidence: number;
  /** |evidence| to confirm a side */
  enter: number;
  /** |evidence| below which a confirmed side becomes Unknown */
  exit: number;
  /** min recent agreement (0..1) of per-frame votes to confirm */
  minAgreement: number;
  /** frames window for agreement */
  agreementWindow: number;
  minConfirmFrames: number;
  /** association gate: predicted-centre distance in hand sizes */
  maxAssocDist: number;
  /** association gate: max size ratio */
  maxSizeRatio: number;
  /** cost weight of log size ratio */
  wSize: number;
  /** optional cost penalty if a confident label disagrees with a confirmed track side (default 0: motion only) */
  wLabelAssoc: number;
  /** if best and 2nd-best assignment costs differ by less than this while hands are close -> ambiguous */
  ambiguityMargin: number;
  /** "close" for ambiguity check, centre distance in hand sizes */
  closeDist: number;
  /** evidence kept after an ambiguous association */
  ambiguousKeep: number;
  /** ms an unmatched track is retained as `occluded` */
  occlusionRetentionMs: number;
  /** evidence kept when a track recovers from occlusion */
  recoveryKeep: number;
  /** a track never confirmed with fewer frames is dropped immediately when unmatched */
  minFramesToRetain: number;
  /** velocity smoothing 0..1 (EMA factor per frame) */
  velocityAlpha: number;
  /** prediction horizon cap (ms) */
  maxPredictMs: number;
  /** size ratio between two hands above which multiple people are suspected */
  multiPersonSizeRatio: number;
  /** a per-frame vote at least this strong against a confirmed side counts as a contradiction */
  contradictionVote: number;
  /** consecutive contradicting frames that drop a confirmed side to Unknown at once */
  contradictionFrames: number;
  /** evidence kept after such a contradiction */
  contradictionKeep: number;
  /** evidence decay is slowed by this factor while the view gives no evidence (edge-on / border) */
  lowViewDecaySlowdown: number;
  /** while the view gives no evidence (edge-on), hold the side completely (no decay): continuous tracking keeps identity */
  freezeWhenNoView: boolean;
  /** a track lost for at most this long and re-found at its predicted place, with no other hand nearby, keeps its side */
  shortGapMs: number;
  shortGapMaxCost: number;
  /** cost added when re-attaching an OCCLUDED track to a detection whose trusted per-frame evidence strongly says the other side */
  recoveryContradictionCost: number;
}

export interface GestureConfig {
  extEnter: number; // finger extension ratio to count as extended
  extExit: number;
  pinchEnter: number; // thumb-tip to fingertip / size
  pinchExit: number;
  poseDebounceMs: number;
  tapMaxMs: number;
  tapMaxMove: number; // hand sizes
  holdMs: number;
  swipeSpeed: number; // hand sizes / s
  swipeMinDist: number; // hand sizes
  swipeWindowMs: number;
  swipeRefractoryMs: number;
  swipeRearmSpeed: number; // hand sizes / s
  swipeMinOpenness: number;
  smoothingMinCutoff: number;
  smoothingBeta: number;
  /** extra pinch-enter allowance for ring and pinky (harder to reach, neighbours get close too) */
  pinchRingPinkyBonus: number;
  /** nearest fingertip must beat the 2nd nearest by this margin */
  pinchMargin: number;
  /** release must hold this long (ms) before a pinch ends (stops chatter / repeated sounds) */
  pinchReleaseMs: number;
  /** extra release allowance once a pinch has been held > 300 ms (drag does not drop while moving) */
  pinchHoldExitBonus: number;
  /** after a swipe, a swipe in the OPPOSITE direction within this window is treated as the return stroke */
  swipeReturnSuppressMs: number;
  /** the hand must rest (slow) this long after a swipe before an opposite swipe counts (absorbs the return stroke) */
  swipeReturnRestMs: number;
  /** frames a pinch must persist before it starts (filters the thumb passing a fingertip while making a fist) */
  pinchConfirmFrames: number;
  /** a swipe is ignored if the other hand moves faster than this (hand sizes / s): two-hand motion like a clap */
  swipeOtherHandMaxSpeed: number;
  /** count a fast swipe that carries the hand OUT of the frame. Off by default: on the real session it also fired when hands were simply withdrawn sideways (A06/A10/A15). */
  swipeOnExit: boolean;
  /** flexion scheme (P2): a finger counts as flexed when its extension drops from above flexArm to below flexDown within flexMaxMs */
  flexArm: number;
  flexDown: number;
  flexMaxMs: number;
  /** how many of the OTHER four fingers must stay extended during a flex (so a fist is not five flexes) */
  flexOthersMin: number;
  /** which hand shape may swipe: 'two' = index (and middle) out, ring+pinky folded (v0.1.3 default; covers V, two fingers together, L); 'open' = open palm */
  swipePose: 'two' | 'open';
  /** while the hand moves faster than pinchFastSpeed (hand sizes/s), a held pinch needs this much more opening to release */
  pinchFastSpeed: number;
  /** fingers this far apart (hand sizes) release a pinch on the spot, without the release debounce */
  pinchClearOpen: number;
  pinchFastExitBonus: number;
  /** cat paw: stroke length (hand sizes, depth counted x3) and how far it must come back to count as a turn */
  pawStroke: number;
  pawTurn: number;
  pawCooldownMs: number;
  /** a pinch closer than this fraction of its threshold confirms on the first frame */
  pinchDeepFactor: number;
}

export interface ClapConfig {
  separated: number; // centre distance in mean hand sizes
  contact: number;
  approachSpeed: number; // hand sizes / s closing speed
  holdConfirmMs: number;
  bounceFactor: number; // distance > contact*bounceFactor after contact = bounce
  windowMs: number; // max time from approach start to confirmation
  lossGraceMs: number; // a hand may vanish (merged detection) this long during contact
  cooldownMs: number;
  suppressAfterMs: number;
  stallSpeed: number; // relative speed (hs/s) below which hands count as stopped
  /** approach may start while centres are within separated * approachRangeFactor */
  approachRangeFactor: number;
  /** hands vanishing while closing fast within this distance (hand sizes) count as contact (MediaPipe drops merged hands) */
  lossContactDist: number;
  /** for very fast closing (>= fastClosing hs/s) hands may vanish from further away */
  fastClosing: number;
  fastLossContactDist: number;
  /**
   * Palms must turn toward each other (edge-on to the camera): both hands' recent palm ratio <= this.
   * Measured: real claps 0.18-0.47 just before contact; crossings 0.59-0.89 (palms stay facing the camera).
   */
  clapMaxPalmRatio: number;
  /** OFF by default since v0.1.2: two live sessions showed too many false/missed claps (see QA_REPORT §7) */
  enabled: boolean;
}

export interface RoutingConfig {
  /** left-hand trigger scheme: thumb-to-finger pinch, or single-finger flexion (P2 comparison) */
  leftScheme: 'pinch' | 'flexion' | 'piano';
  /** finger piano: a fingertip must drop this far (hand sizes, relative to its knuckle) within pianoWindowMs */
  pianoPress: number;
  pianoWindowMs: number;
  pianoCooldownMs: number;
  /** thumb: how far its tip must move toward the pinky knuckle (hand sizes) */
  pianoThumbPress: number;
  /** no key while the whole hand moved more than this (hand sizes) within the window */
  pianoMaxTravel: number;
  /** v0.3: right two-finger swipe switching stickers (off: stickers are picked with the mouse) */
  rightSwipe: boolean;
  /** C-shape: 'uniform' = overall size (relative to the size when the gesture starts), 'axes' = width / height */
  cshapeMode: 'uniform' | 'axes';
  /** follow the palm: open palm facing the camera, held still this long, summons the current sticker */
  follow: boolean;
  followArmMs: number;
  followArmSpeed: number;
  followMinPalmRatio: number;
  /** no summon this long after a size gesture ended (the hand is open and still right after it) */
  followAfterScaleMs: number;
  /** following ends when the hand is gone this long */
  followLossMs: number;
  /** C-shape spread -> scale factor, then clamped to [stretchMin, stretchMax] */
  stretchGain: number;
  stretchMin: number;
  stretchMax: number;
  /** when the C-shape ends, the size rolls back to the value this long before the fingers started closing */
  stretchLockMs: number;
  /** no stretching while the hand itself moves faster than this (hand sizes / s) */
  stretchMaxHandSpeed: number;
  /** right-hand uniform scale (P2): hold a fist still, then open the hand; the size follows how far it is open; hold still to lock */
  rightScale: boolean;
  scaleMin: number;
  scaleMax: number;
  scaleArmMs: number;
  scaleLockMs: number;
  /** size gesture (uniform): the thumb-to-fingers gap must open/close by this much (hand sizes) within sizeWindowMs, hand in place */
  sizeGapRange: number;
  sizeWindowMs: number;
  /** the size locks when the gap stays this steady for sizeSteadyMs */
  sizeSteadyMs: number;
  /** v0.5 also entered size mode from a held thumb+index C; the tester wants only the cupped C (v0.6: off) */
  sizeFromThumbIndex: boolean;
  /** the C-shape gesture survives pose dropouts this long */
  cshapeGapMs: number;
  /** the C-shape must be held still this long before it starts changing the size (a quick flick never stretches) */
  stretchArmMs: number;
  /** right hand uniform/width control from C-shape */
  rightCShape: boolean;
  /** v0.8 left "L" hand (thumb + index out, the other three folded): held this long starts the long laugh,
   *  which stops this long after the pose is gone */
  lposeArmMs: number;
  lposeGraceMs: number;
  /** both hands in a V within this window -> the two-hand V sound */
  doubleVWindowMs: number;
  /** v0.9 joystick size: |ln(gap / neutral gap)| below this = hold; above it the size changes at
   *  sizeGain * (excess) per second in ln units, at most sizeMaxRate */
  sizeDeadZone: number;
  sizeGain: number;
  sizeMaxRate: number;
  /** v0.10: one-hand size gestures (cupped C / thumb-index C joystick). Off: resizing is two-handed */
  oneHandSize: boolean;
  /** v0.10 two-hand resize: while the right hand holds a sticker (pinch), a left thumb-index pinch scales it by
   *  the distance between the two pinches; letting go of the left pinch keeps the size (pinch again to go on) */
  twoHandSize: boolean;
  /** v0.10 right-hand finger puppets: bending one right finger shows its Naiwa big over the hand */
  rightPuppets: boolean;
  /** v0.9 scatter: a right fist held this long, then the hand open within burstOpenMs */
  burstFistMs: number;
  burstOpenMs: number;
}

export interface MecamConfig {
  schema: number;
  identity: IdentityConfig;
  gesture: GestureConfig;
  clap: ClapConfig;
  routing: RoutingConfig;
}

export const DEFAULT_CONFIG: MecamConfig = {
  schema: CONFIG_SCHEMA,
  identity: {
    labelConvention: 'direct',
    geoSign: 1,
    wLabel: 1.0,
    wGeo: 0.8,
    geoDeadzone: 0.08,
    geoSaturation: 0.5,
    minLabelScore: 0.55,
    decayTauMs: 1500,
    maxEvidence: 8,
    enter: 3,
    exit: 1.2,
    minAgreement: 0.7,
    agreementWindow: 10,
    minConfirmFrames: 4,
    maxAssocDist: 2.2,
    maxSizeRatio: 1.9,
    wSize: 0.6,
    wLabelAssoc: 0,
    ambiguityMargin: 0.35,
    closeDist: 1.1,
    ambiguousKeep: 0.3,
    occlusionRetentionMs: 600,
    recoveryKeep: 0.6,
    minFramesToRetain: 3,
    velocityAlpha: 0.5,
    maxPredictMs: 120,
    multiPersonSizeRatio: 2.4,
    contradictionVote: 0.6,
    contradictionFrames: 2,
    contradictionKeep: 0.3,
    lowViewDecaySlowdown: 4,
    freezeWhenNoView: true,
    shortGapMs: 300,
    shortGapMaxCost: 1.0,
    recoveryContradictionCost: 1.5,
  },
  gesture: {
    extEnter: 0.62,
    extExit: 0.48,
    pinchEnter: 0.28,
    pinchExit: 0.42,
    poseDebounceMs: 60,
    tapMaxMs: 280,
    tapMaxMove: 0.5,
    holdMs: 450,
    swipeSpeed: 4,
    swipeMinDist: 1.1,
    swipeWindowMs: 280,
    swipeRefractoryMs: 550,
    swipeRearmSpeed: 1.2,
    swipeMinOpenness: 0.45,
    smoothingMinCutoff: 1.5,
    smoothingBeta: 0.02,
    pinchRingPinkyBonus: 0.07,
    pinchMargin: 0.04,
    pinchReleaseMs: 100,
    pinchHoldExitBonus: 0.2,
    swipeReturnSuppressMs: 2500,
    swipeReturnRestMs: 99999,
    pinchConfirmFrames: 2,
    swipeOtherHandMaxSpeed: 3,
    swipeOnExit: false,
    swipePose: 'two',
    flexArm: 0.62,
    flexDown: 0.35,
    flexMaxMs: 450,
    flexOthersMin: 2,
    pinchDeepFactor: 0.6,
    pawStroke: 0.4,
    pawTurn: 0.18,
    pawCooldownMs: 350,
    pinchFastSpeed: 2.5,
    pinchFastExitBonus: 0,
    pinchClearOpen: 0.6,
  },
  clap: {
    separated: 2.2,
    contact: 1.0,
    approachSpeed: 3,
    holdConfirmMs: 140,
    bounceFactor: 1.4,
    windowMs: 900,
    lossGraceMs: 700,
    cooldownMs: 700,
    suppressAfterMs: 600,
    stallSpeed: 1.5,
    approachRangeFactor: 2.2,
    lossContactDist: 3.6,
    fastClosing: 9,
    fastLossContactDist: 5.2,
    clapMaxPalmRatio: 0.55,
    enabled: false,
  },
  routing: { leftScheme: 'piano', pianoPress: 0.14, pianoWindowMs: 400, pianoCooldownMs: 120, pianoThumbPress: 0.14, pianoMaxTravel: 0.35, rightCShape: true, stretchGain: 1.6, stretchMin: 0.4, stretchMax: 2.5, stretchLockMs: 250, stretchMaxHandSpeed: 1.5, stretchArmMs: 350, cshapeGapMs: 250, sizeGapRange: 0.38, sizeWindowMs: 1200, sizeSteadyMs: 1500, sizeFromThumbIndex: true, rightSwipe: false, cshapeMode: 'uniform', follow: true, followArmMs: 300, followArmSpeed: 1.0, followMinPalmRatio: 0.45, followAfterScaleMs: 800, followLossMs: 1000, rightScale: false, scaleMin: 0.4, scaleMax: 3, scaleArmMs: 350, scaleLockMs: 700, lposeArmMs: 250, lposeGraceMs: 250, doubleVWindowMs: 400, burstFistMs: 150, burstOpenMs: 450, sizeDeadZone: 0.14, sizeGain: 2.6, sizeMaxRate: 1.6, oneHandSize: false, twoHandSize: false, rightPuppets: false },
};

export function cloneConfig(c: MecamConfig = DEFAULT_CONFIG): MecamConfig {
  return JSON.parse(JSON.stringify(c));
}

/** Merge a partial (e.g. imported / saved) config over defaults, ignoring unknown keys. */
export function mergeConfig(partial: unknown): MecamConfig {
  const out = cloneConfig();
  if (!partial || typeof partial !== 'object') return out;
  const p = partial as Record<string, Record<string, unknown>>;
  // a config saved by an older build: keep only the calibration result, take every threshold from the new defaults
  if ((partial as { schema?: unknown }).schema !== CONFIG_SCHEMA) {
    const id = p.identity ?? {};
    if (id.labelConvention === 'direct' || id.labelConvention === 'flip') out.identity.labelConvention = id.labelConvention;
    if (id.geoSign === 1 || id.geoSign === -1) out.identity.geoSign = id.geoSign;
    const ro = p.routing ?? {};
    if (ro.leftScheme === 'piano' || ro.leftScheme === 'pinch') out.routing.leftScheme = ro.leftScheme;
    // v0.8: the sound map is built around the finger piano, so every older config starts on piano
    return out;
  }
  for (const section of ['identity', 'gesture', 'clap', 'routing'] as const) {
    const src = p[section];
    if (!src || typeof src !== 'object') continue;
    const dst = out[section] as unknown as Record<string, unknown>;
    for (const k of Object.keys(dst)) {
      if (k in src && typeof src[k] === typeof dst[k]) dst[k] = src[k];
    }
  }
  return out;
}
