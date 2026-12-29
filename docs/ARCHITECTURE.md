# Architecture

## Pipeline

```
CameraManager (1 stream, un-mirrored) ─► HandTracker (MediaPipe HandLandmarker, VIDEO, numHands 2, GPU→CPU fallback)
   │  FrameInput {frameId, t (monotonic ms), W, H, detections[index-aligned landmarks/world/label|null/score]}
   ▼
IdentityResolver ──► GestureEngine (per track) ──┐
   │            └──► ClapDetector (track pairs) ─┤
   │                                             ▼
   └──────────────────────────────► ActionRouter / ConflictResolver ─► Actions ─► StickerWorld / audio
                                                                         │
FrameRec recorder (ring buffer / full session) ◄─────────────────────────┘     CanvasCompositor (preview, mirror here only)
UpstreamBaseline (Mode B, vendored kit, same frames) ── diagnostics only
```

`src/core` is framework-free and deterministic: the browser, the CLI replay (`npm run replay`) and the unit tests run the same code on the same `FrameInput`s. The UI is plain TypeScript + DOM; panels refresh at ~7 Hz, never per inference frame. Inference runs on `requestVideoFrameCallback`; drawing runs on its own `requestAnimationFrame` loop.

## Coordinate spaces

| Space | Definition | Used by |
|---|---|---|
| raw | MediaPipe normalized landmarks of the **un-mirrored** frame (x,y ∈ 0..1, z relative depth, smaller = closer) | model I/O, recordings |
| px | raw × (W, H, W): isotropic pixels | all geometry, distances, chirality |
| user | `ux = W − px.x` (selfie perspective) | gesture directions (swipe left = user's left), positions in actions |
| view | user if preview mirror ON, px if OFF | **renderer only** |

Preview mirroring is a render transform. It never touches inference input, identity or gestures.

## Identity

Per track: `rawHandedness, rawConfidence, normalizedHandedness, stablePhysicalSide, retainedSide, identityConfidence, evidence, state ∈ {candidate, confirmed, ambiguous, occluded, lost}, trackId, screenPosition, lastSeenAt, reason, switches`.

1. **Association** (`identity.ts`): exhaustive optimal one-to-one assignment (n ≤ 4 tracks × 2 detections) on cost = distance to the velocity-predicted centre in hand sizes + `wSize·|ln size ratio|`, gated (`maxAssocDist`, `maxSizeRatio`). Labels are **not** used for association by default (`wLabelAssoc = 0`), so a model label error cannot cause a track swap. If the swapped assignment is within `ambiguityMargin` while hands are close, both tracks become Unknown and their evidence is cut to `ambiguousKeep`: during crossings we prefer transient uncertainty to a confident swap.
2. **Evidence**: signed log-odds `L` (+ = Left), decayed with `exp(−dt/decayTauMs)` (no infinite lock-in), clamped to ±`maxEvidence`. Per frame it adds
   - label term: `wLabel · (score − minLabelScore)/(1 − minLabelScore) · sign(normalized label)`; missing label ⇒ 0;
   - geometry term: `wGeo · saturate(|g|)` · sign(g), `g = chirality × geoSign`.
3. **Decision**: Unknown → side when `|L| ≥ enter`, recent vote agreement ≥ `minAgreement`, and ≥ `minConfirmFrames` fresh frames (2 after an occlusion). Side → Unknown when evidence toward it falls below `exit`. Side → other side only with sustained opposite evidence (logged as a switch).
4. **Uniqueness without forcing**: a side already held by a stronger observed track blocks confirmation (`blocked(...)`). If two observed tracks end up with the same side, the weaker becomes Unknown (both if their evidence is within 1). The other label is never assigned to satisfy uniqueness.
5. **Occlusion**: unmatched confirmed tracks become `occluded` history for `occlusionRetentionMs`, with `stablePhysicalSide = Unknown` (not routable) and `retainedSide` for display. A recovered track keeps `recoveryKeep` of its evidence and must re-confirm from fresh frames. An observed track confirming the same side supersedes the history track. Unconfirmed tracks with < `minFramesToRetain` frames are dropped (no phantom tracks).
6. **Multi-person**: hand size ratio > `multiPersonSizeRatio` ⇒ flag; the router suppresses all role commands.
7. **Normalization boundary**: `normalizeLabel()` is the only place the label convention (`direct` | `flip`) is applied. Calibration changes only this flag and `geoSign`.

### Geometric chirality (independent evidence)

In the un-mirrored, right-handed camera frame (x right, y down, z away), with `n = (pinkyMCP − indexMCP) × (middleMCP − wrist)` and `s = mean n̂·(tip − palmOrigin)/size` over thumb IP/tip, fingertips and index/middle PIPs: fingers and thumb sit on the palm side of the palm plane, so a right hand gives `s < 0`, a left hand `s > 0`, for any rotation including palm vs back view (derivation: a right palm facing the camera has the thumb at larger raw x, so `n = (−1,0,0)×(0,−1,0) = (0,0,1)` while the palm side is −z). It is a pseudoscalar, so mirroring the input flips it. Limits: relies on the model's relative depth; a flat, fully open hand gives `|s|` near 0 (deadzone ⇒ no evidence). Verified on synthetic hands (all poses, rolls, palm/back) and on one real photo with the real model.

## Gestures (`gestures.ts`), clap (`clap.ts`), routing (`router.ts`)

- Only observed tracks produce gestures. When a track stops being observed, open interactions end with `aborted` (no tap, no sound).
- Pinch: thumb tip to the nearest fingertip `< pinchEnter` (with margin to the second nearest, finger not curled), release `> pinchExit`. Edge events only; `tap` if short and still, `hold` once.
- Poses: open / fist / point / C-shape from per-finger extension with hysteresis and `poseDebounceMs`.
- Swipe: open palm, displacement ≥ `swipeMinDist` hand sizes at ≥ `swipeSpeed` within `swipeWindowMs`, dominant axis; one event then refractory until slow again.
- Clap: track-pair state machine `separated → approaching (closing speed) → contact → confirm by bounce or joined-hold`. The left-right **order** of the two tracks in user space must not flip (a flip means crossing → reject). A hand vanishing at contact (merged detection) is tolerated for `lossGraceMs`. One event per clap; re-arms only after separation; while approaching/contact (+`suppressAfterMs`) per-hand role commands are held.
- Router priority: two-hand global > captured manipulation (right pinch-drag) > discrete tap/swipe/pose. Role commands require a confirmed physical side, else they are logged as `SUPPRESSED reason=identity-...`. Left-hand sounds are not blocked by right-hand manipulation.

## Diagnostics

`FrameRec` per frame: raw detections (landmarks/world rounded to 1e-5, label, score, index), every track's raw/normalized/stable/retained side, evidence, geometry, state, reason; events, actions, suppressions, clap phase, Mode B output, inference time. Ring buffer (3 min) or full-session recording. Export JSON (replayable), CSV, Markdown. Replay in the browser or CLI with any config.

## Stickers, face and packs

- `src/core/world.ts`: sticker physics and hand interaction (grab, throw, slap, palm follow, push / pull resize). Pure logic.
- `src/core/laugh.ts`: open-mouth laugh from FaceLandmarker blendshapes. `src/app/fx.ts`: the flying and circling stickers.
- `src/app/pack.ts`: the built-in pack (`public/packs/default`), the player's own stickers (IndexedDB), pack zip import / export.
- A pack is `manifest.json` + `stickers/` + `sounds/`. `role` on a sticker gives it a part: `laugh` (bursts from the mouth, circles the face), `fist` (pops up with a fist), `egg` (easter egg).
- `art/make_pack.py` draws and synthesises the built-in pack.
