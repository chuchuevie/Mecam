# GESTURE_MAP — P2 (provisional, configurable)

Thresholds live in `src/core/config.ts` and the Config tab. These mappings are candidates under test, not final product decisions.

## Left hand: audio sampler (header switch "Left: Pinch / Piano")

| Slot | Pinch scheme | Finger piano (v0.5) |
|---|---|---|
| 1 | thumb + index | pinky taps down |
| 2 | thumb + middle | ring |
| 3 | thumb + ring | middle |
| 4 | thumb + pinky | index |
| 5 | fist | thumb |
| 6 | cat paw: a fist (either hand) pawing back and forth, one sound per forward stroke | same |

Finger piano: no keys on screen. A finger plays when its tip drops quickly relative to its own knuckle (>= 0.22 hand sizes within 300 ms) while the other fingers stay put; it plays again after coming back up, so two fingers can play together. Not while the whole hand travels or makes a fist. The v0.4 on-screen keys were too wide and are gone.

Pinch release (v0.5): fingers clearly apart (>= 0.6 hand sizes, 0.7 for a held pinch) release at once; this lets quick repeated pinches each play (they open for only ~70 ms) and lets a throw be released mid-swing.

Each slot plays the pack's file for that slot (rate / gain per slot), or its original test tone if the slot has no file, and pops the paired sticker at the left hand. Edge-triggered, 90 ms per-slot cooldown, 8 voices, master volume, mute, limiter.

Pinch rules (v0.4 adds: a pinch closed for a single frame still plays, one frame late, when it was clear and front-facing; ring/pinky threshold +0.07). Earlier (v0.1.3): only the thumb tip and the pinching fingertip need to be inside the frame (v0.1.2 also required the rest of the hand, which delayed pinches near the frame edge by up to ~1 s); a pinch is confirmed after 2 frames, or at once when it is deep and the finger was already approaching; going straight from one finger to another (ring -> pinky) switches without opening the hand; fist guard as before.

Flexion rules: a finger counts when it bends from extended (> 0.62) to curled (< 0.35) within 450 ms, stays bent one more frame, while at least two other fingers stay up and the palm or back faces the camera. The thumb needs a bigger movement (> 0.85 -> < 0.15) and all four fingers up, because its extension estimate is noisy.

## Right hand + mouse: sticker playground (v0.3)

Several stickers can be on screen. The **selected** sticker (blue dashed box) is the one size gestures and "follow" act on; clicking, grabbing or slapping a sticker selects it.

| Input | Effect |
|---|---|
| mouse: click a sticker in the list under the video | adds one to the screen (same one can be added many times) |
| mouse: click / drag a sticker | select / move |
| mouse: blue corner handles | overall size; side handles = width; top / bottom handles = height |
| Delete / Backspace, "Delete selected", "Clear all" | remove |
| right open palm facing the camera, held still 0.8 s with a steady gap | the selected sticker flies to the palm and follows it (cyan ring); closer to the camera = bigger (`world.followDepth`) |
| following: hand leaves the view (0.4 s) or pinches | following stops; the sticker stays |
| right pinch ON a sticker, move, release | grab and drag; released while moving = thrown (velocity of the 120 ms before the fingers opened), glides far (low friction) and bounces off the edges |
| right pinch on EMPTY space (v0.4) | the selected sticker flies to the fingers and is held (reaches stickers in corners) |
| right OPEN hand moving fast (≥ 1.8 hand sizes / s), not pinching, through the visible shape | slap: push + jelly wobble; with a sticker selected only that one, with none selected (click empty space) any; never within 0.7 s after releasing a grab |
| right cupped C (fingers together, thumb opposite) closing AND opening its gap once in place, or a thumb+index C held still 0.2 s | size mode: the gap sets the selected sticker's size relative to the start; holding the gap still 1 s locks it; pinch / fist / moving away ends it (rolls back 250 ms); no grab and no summon while resizing |

Separation rules: pinch only grabs; fast motion without a pinch only slaps; summoning needs an open, still palm facing the camera, and is blocked for 1.5 s after a C-shape; the C-shape must be held still first. Removed in v0.3: two-finger swipe sticker switching (the list replaces it) and fist-then-open size (`routing.rightSwipe`, `routing.rightScale`, both off). Pinch release is stricter while the hand moves fast, so a swing does not drop the sticker halfway.

Images: an "eraser" (Pack tab) removes any clicked region, e.g. white enclosed between the legs that the border cut-out cannot reach. Transparent PNG / WebP keep their shape. A still image with a white or plain-colour background is cut out on import (flood fill from the border, so the same colour inside the character stays; tolerance slider; "undo cut-out"). Busy / photo backgrounds are refused. Animated GIF / WebP / APNG play as they are (no cut-out).

## Both hands

Clap / palms joining: OFF since v0.1.2 (`clap.enabled`), to be redesigned with the avatar (P5). Unknown / ambiguous / occluded sides never route.

## Studio vs Lab (v0.5)

Studio (default) is the app for users: camera, left scheme, mute / volume, the sticker list under the video and the "Stickers & Sounds" panel (built-in stickers, my stickers, six sound slots). Lab (header button, or `?lab`) adds every test and diagnostic tool. A pack zip downloaded in Lab and placed in the app folder becomes the built-in set on the next launch (`public/packs/default`, not committed).

## v0.8 Studio sound map (2026-12-18, tester's choice)

| Slot | Gesture | Built-in sound |
|---|---|---|
| 1 | left thumb folds in (piano) | 嘎嘎迪拉虾 |
| 2 | left index taps | 干巴爹 |
| 3 | left middle taps | 嘎啾塞 |
| 4 | left ring + pinky (one key) | 安迪 |
| 5 | a fist, either hand | 低沉喵 |
| 6 | V with both hands at once | 奶鼠 |
| 7 | open-mouth laugh (FaceLandmarker blendshapes jawOpen + mouthSmile; a closed smile does not count) | 奶蛙大笑 5 s + laughing Naiwa pops up by the face |
| 8 | left "L" (thumb + index out, middle/ring/pinky folded) held | 奶蛙长笑, loops while held, stops when the pose ends |

Every sound stops with a fade after 3 s (slot 7: 5 s); a new trigger of the same slot restarts it instead of stacking.
Right hand: an open hand sweeping through pushes every sticker it touches (paddle); waving it side to side (2+ direction changes) scatters all stickers. The cat paw no longer has a sound of its own.

## v0.9 changes (2026-12-18, tester feedback on v0.8)

- Slot 7 (open-mouth laugh) now loops for as long as the laugh lasts (start/end with hysteresis, gaps between "ha"s bridged ~0.7 s). Laughing Naiwa GIFs (捧腹大笑, 抱头大笑, 凝视后爆笑, 笑到飞起) burst out of the mouth and keep spraying while laughing. The built-in pack uses the long laugh file for slot 7 too.
- Slot 8 (left L held): the same GIFs circle around the face (around the hand if no face) and fly off when the L ends.
- Right hand: slapping works on any sticker (threshold 1.2 hand/s); the palm wave scatter is removed; a right fist that springs open scatters all stickers (the fist still plays slot 5).
- Size: joystick control. The gap when size mode starts is neutral; wider keeps growing, narrower keeps shrinking (rate grows with the distance from neutral, dead zone 0.14 in ln units), back to neutral holds, 1.5 s at neutral finishes. Max scale 12. Thumb+index C held still on a sticker enters again (as well as the cupped C open/close); a fist in the last 1.2 s blocks entry (fist-open is scatter).
- Low meow slowed to ~1.8 s (same pitch); a deeper variant is offered on the listening page.

## v0.10 changes (2026-12-19)

- Resize is two-handed (the usual XR "two-hand scale", e.g. Unity XRI two-handed scaling, visionOS magnify): the right hand holds a sticker with a pinch; a left thumb-index pinch scales it by the distance between the two pinch points relative to when the left pinch closed. Opening the left pinch keeps the size; pinching again continues (re-grip), so there is no upper limit (cap 12x). Left piano keys are muted while the right hand holds a sticker. One-hand size gestures are off by default (`oneHandSize`).
- Right-hand finger puppets: with the right hand still, bending one finger shows that finger's Naiwa big over the hand (thumb 捧腹大笑, index 抱头大笑, middle 凝视后爆笑, ring 笑到飞起, pinky 指你大笑); the same finger again hides it. It hangs on spring physics (lag, overshoot, tilt, jelly squash from the fingers). The open-palm follow summon is off by default because it competed with this.
- Laugh effects are about twice as big.

## v0.11 changes (2026-12-19)

- One-hand resize with the right hand: the selected sticker shows four yellow corner dots (kept inside the frame). Pinching a dot (near it and off the sticker's visible shape) and pulling away from the centre grows the sticker, pushing in shrinks it, letting go keeps the size; pinch again to go further. This is the corner-handle resize of desktop / visionOS windows. Two-hand resize stays available.
- Built-in pack: 10 more cut-out stills (IMG_4066–4075, watermark removed); the GIFs 凝视后爆笑 and 笑到飞起 removed.
- Mouth laugh effect: a steady stream (every ~170 ms) of random built-in Naiwas (stills and GIFs), each living ~2 s; up to 22 at once.
- Right-hand puppets: middle = 比耶吐舌, ring = 张开双手 (replacing the removed GIFs).

## v0.14 changes (2026-12-22, session S20261222104504)

- Both-hands V (slot 6, 奶鼠): the session showed no V was ever recognised on the right hand. A V made with the thumb tucked over the folded ring finger was read as a thumb–ring pinch, and a pinch blocks every pose. Such a "pinch" (index + middle out, ring + pinky folded) is now a V. The pair no longer needs left/right to be confirmed (any two hands in a V), and folding fingers into a V does not play piano keys. Replayed on the session: 3 double-V triggers (was 0). The double V pops 奶鼠比耶转圈.
- Right-hand palm sticker replaces the finger puppets (finger presses fired by accident while pinching or slapping, toggling puppets on and off). Open right palm held still ~0.3 s: the selected sticker (or the first one in the tray when the stage is empty) comes to the palm and follows it, closer = bigger (median + smoothed hand size, small dead zone). It stays until the hand is gone for 1 s (the size from before the hand left is kept); a pinch takes it off the palm. A hand whose side is still being confirmed counts when the model calls it right and no other hand is the confirmed right one; the follow carries over when a fast move breaks the track.
- Resize with the right hand (push / pull): while a sticker is held with a pinch, moving the hand toward the camera grows it and away shrinks it (hand-size ratio after a 250 ms settle, median of 5 frames, dead zone 10 %, gain 2.2). Letting go keeps the size; re-grip to go further. A hint under the held sticker says so. Corner dots are off (`cornerResize`). The two-hand resize still works and takes over while the left pinch is closed.
- Slaps: in the session a third of fast right-hand frames had an unconfirmed side (fast motion breaks the track), and slaps need the right hand. A slapping hand may now be an unconfirmed one the model calls right; a new track takes over the motion of the right hand that vanished next to it; a hit whose hand vanishes in the next frame (motion blur) still counts.
- Sticker tray in rows: 奶蛙动图 / 奶蛙静图 / 奶鼠 (manifest `groups`, sticker `group`); your own stickers get groups you name in the editor. Order: 捧腹大笑 first, 侧身捧肚 first of the stills.
- Sticker editor for every sticker, built-in or yours, still or animated: magic eraser, erase and restore brushes, edge trim (去白边 0–5), speck removal, dark / light / grid preview. Edits are a recipe kept in this browser (`mecam-claude:cutEdits`) and applied on load (every frame for animations), so the file is never changed and "reset all" always works.
- Built-in pack: 奶鼠比耶 (still), 奶鼠比耶转圈, 奶鼠摇摆跳舞 (animated WebP with alpha). All Naiwa stills re-trimmed (light halo and floor shadow removed). Sound labels 1, 2, 5 shown as 奶蛙叫声 1/2/3.
- Config schema 10 (older saved configs keep only the calibration and the left-hand scheme).

## v0.15 changes (2026-12-22, tester feedback on v0.14)

- Size lock: while a sticker is held (push / pull) or rides on the palm, a hand that rests 3 s (moves less than 0.45 hand sizes, hand size within 8 %) fixes the size until the pinch opens / the palm sticker is put down. A green ring and "大小已固定" show when it locks.
- Palm sticker starts at 2.6 hand sizes (it used to keep its old size, so a small one stayed too small); closer = bigger with gain 1.5.
- Two-hand resize off by default (`twoHandSize`).
- Double V (slot 6) is an easter egg: at random, the 奶鼠 pictures ride a tight ring around the face (1.05 face sizes, each 1.2 face sizes big), or one 奶鼠 animation covers the face; ~3.5 s, then they fly off. Not described in "how to play" or on the pad ("彩蛋：你能找到吗？").
- Sounds: any pad can be renamed (built-in or your own; empty = original name). Slot 5 shows 喵.
- Tray: the 奶蛙 GIFs and the three 奶鼠 share one row. Editor: Save / Cancel sit at the top of the panel (they were pushed below the screen on a laptop). 猫猫趴: the white patch around the right lens removed.
- New logo (smiling face in a viewfinder), also the page icon. "How to play" starts with "随便玩" and hints at easter eggs.
- L pose (slot 8) accepts a half-curled middle finger.
- The sound panel folds away to the right edge (a "声音" tab brings it back); the camera picture then takes the whole width (capped to the screen height). Remembered per browser.
- Player build (`npm run build:player`, used by GitHub Pages and `npm run release`): the developer tools (Lab) are not reachable, `?lab` included. The developer launcher keeps the full build.

## v0.16 motion (2026-12-23)

Motion answers what the hands or the pointer did (src/app/juice.ts); with the system's reduced-motion setting only short fades remain.
- Sound: three rings go out like a sound wave from the finger that played it; the pad springs.
- Stickers land like jelly (grow in with one soft overshoot and a shadow); a slap throws out little stars and shakes the stage.
- Easter egg (double V): a split-flap board flips in 彩蛋！ — the one big moment.
- Sticker tray: tiles near the pointer grow (dock magnify).
- Camera start: the viewfinder corners open out; the first hands found get one light sweep.
- Sound panel folds and unfolds with a spring; the size-lock ring draws itself round and closes in; the logo blinks on hover.
