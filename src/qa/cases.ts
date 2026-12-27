/**
 * Common acceptance protocol (handoff §10). Case IDs (A01...) are distinct from track IDs (#1...).
 * `truth` tells the auto-metrics how ground truth can be known WITHOUT trusting the model:
 *  - 'single:Left' / 'single:Right': only one physical hand is in view; its side is the expected side.
 *  - 'pair-uncrossed': both hands visible and NOT crossed at all times -> the hand on the user's left is
 *     physically Left (QA scoring only; the pipeline never uses position for identity).
 *  - 'pair-initially-uncrossed': uncrossed at trial start (first 0.5 s); afterwards a track keeping its id
 *     must keep its initial side. New track ids mid-trial are reported as fragmentation, not scored.
 *  - 'pair-uncrossed-start-end': like the above, and the trial also ENDS uncrossed (cross-and-return cases),
 *     so the final positions give truth too. In both crossing truths a track's truth is only valid until its
 *     identity was interrupted (occlusion gap or ambiguous association); frames in between are unscored.
 *  - 'manual': human verdict only.
 */
export type Truth = 'single:Left' | 'single:Right' | 'pair-uncrossed' | 'pair-initially-uncrossed' | 'pair-uncrossed-start-end' | 'manual';

export interface QACase {
  id: string;
  tier: 'A' | 'B' | 'P2';
  title: string;
  instruction: string;
  reps: number;
  expected: string;
  truth: Truth;
  /** human instruction about preview mirror */
  mirror?: 'any' | 'toggled';
}

export const CASES: QACase[] = [
  { id: 'A01', tier: 'A', title: 'Left hand only', instruction: 'Show ONLY your real LEFT hand, hold 3 s, then withdraw it out of view.', reps: 10, expected: 'stable Left', truth: 'single:Left' },
  { id: 'A02', tier: 'A', title: 'Right hand only', instruction: 'Show ONLY your real RIGHT hand, hold 3 s, then withdraw it.', reps: 10, expected: 'stable Right', truth: 'single:Right' },
  { id: 'A03L', tier: 'A', title: 'Alternate: left enters', instruction: 'Alternating pair, step 1: bring only your LEFT hand in, hold ~2 s, withdraw. (Then run A03R.)', reps: 10, expected: 'Left', truth: 'single:Left' },
  { id: 'A03R', tier: 'A', title: 'Alternate: right enters', instruction: 'Alternating pair, step 2: bring only your RIGHT hand in, hold ~2 s, withdraw.', reps: 10, expected: 'Right', truth: 'single:Right' },
  { id: 'A04', tier: 'A', title: 'Both hands, hold 3 s', instruction: 'Raise BOTH hands at the same time, uncrossed, hold 3 s, withdraw.', reps: 10, expected: 'distinct physical Left and Right', truth: 'pair-uncrossed' },
  { id: 'A05', tier: 'A', title: 'Left hand moves across', instruction: 'LEFT hand only: move it slowly across the whole frame and back.', reps: 5, expected: 'stays Left', truth: 'single:Left' },
  { id: 'A06', tier: 'A', title: 'Right hand moves across', instruction: 'RIGHT hand only: move it slowly across the whole frame and back.', reps: 5, expected: 'stays Right', truth: 'single:Right' },
  { id: 'A07', tier: 'A', title: 'Slow crossing', instruction: 'Start with both hands uncrossed, then SLOWLY cross them and hold crossed 1 s.', reps: 10, expected: 'no confirmed identity swap', truth: 'pair-initially-uncrossed' },
  { id: 'A08', tier: 'A', title: 'Slow cross then return', instruction: 'Uncrossed -> slowly cross -> slowly return to uncrossed.', reps: 10, expected: 'identity preserved both ways', truth: 'pair-uncrossed-start-end' },
  { id: 'A09', tier: 'A', title: 'Fast cross then return', instruction: 'Uncrossed -> QUICKLY cross -> quickly return.', reps: 10, expected: 'identity preserved or transient Unknown', truth: 'pair-uncrossed-start-end' },
  { id: 'A10', tier: 'A', title: 'Occlude left briefly', instruction: 'Both hands up. Briefly hide your LEFT hand (behind an object / drop it ~0.5 s), bring it back.', reps: 5, expected: 'safe suppression, correct recovery', truth: 'pair-uncrossed' },
  { id: 'A11', tier: 'A', title: 'Occlude right briefly', instruction: 'Both hands up. Briefly hide your RIGHT hand ~0.5 s, bring it back.', reps: 5, expected: 'safe suppression, correct recovery', truth: 'pair-uncrossed' },
  { id: 'A12', tier: 'A', title: 'Cross + overlap', instruction: 'Uncrossed -> cross so the hands overlap (one in front of the other) briefly -> return.', reps: 5, expected: 'no wrong confirmed role / action', truth: 'pair-uncrossed-start-end' },
  { id: 'A13', tier: 'A', title: 'Withdraw both, re-enter other order', instruction: 'Both hands up, withdraw both, then bring them back one at a time in a DIFFERENT order (keep uncrossed).', reps: 5, expected: 'correct reacquisition', truth: 'pair-uncrossed' },
  { id: 'A14L', tier: 'A', title: 'Mirror toggled: left only', instruction: 'Toggle the preview mirror (button) first, then show LEFT hand only 3 s.', reps: 5, expected: 'Left (unchanged by mirror)', truth: 'single:Left', mirror: 'toggled' },
  { id: 'A14R', tier: 'A', title: 'Mirror toggled: right only', instruction: 'With preview mirror toggled, show RIGHT hand only 3 s.', reps: 5, expected: 'Right (unchanged by mirror)', truth: 'single:Right', mirror: 'toggled' },
  { id: 'A14B', tier: 'A', title: 'Mirror toggled: both', instruction: 'With preview mirror toggled, both hands uncrossed 3 s.', reps: 5, expected: 'Left/Right unchanged', truth: 'pair-uncrossed', mirror: 'toggled' },
  { id: 'A15L', tier: 'A', title: 'Left: palm/back/angles/distance', instruction: 'LEFT hand only: show palm, back of hand, tilt, near and far.', reps: 5, expected: 'Left or justified temporary Unknown', truth: 'single:Left' },
  { id: 'A15R', tier: 'A', title: 'Right: palm/back/angles/distance', instruction: 'RIGHT hand only: show palm, back of hand, tilt, near and far.', reps: 5, expected: 'Right or justified temporary Unknown', truth: 'single:Right' },
  // Tier B (only after Tier A passes, or on explicit request)
  { id: 'B01', tier: 'B', title: 'Left pinches -> test tones', instruction: 'LEFT hand: pinch thumb to index, middle, ring, pinky once each; then make a fist.', reps: 10, expected: 'one tone per pinch (slots 1-4), fist = slot 5, no repeats while held', truth: 'manual' },
  { id: 'B02', tier: 'B', title: 'Right two-finger swipe', instruction: 'RIGHT hand, index+middle out (ring+pinky folded): one quick swipe to your right, then bring the hand back (relaxed or not). Later: one swipe to your left.', reps: 10, expected: 'one NEXT per right swipe, one PREVIOUS per left swipe, nothing on the way back', truth: 'manual' },
  { id: 'B03', tier: 'B', title: 'Right pinch drag', instruction: 'RIGHT hand: pinch thumb+index, move, release. Then hold a C-shape still, open it to set width (sideways) or height (up/down), close the fingers.', reps: 10, expected: 'placeholder follows the pinch point; size stays where you held it after the C-shape closes', truth: 'manual' },
  { id: 'B04', tier: 'B', title: 'Clap (OFF by default)', instruction: 'Hands apart, then clap once (real contact). Repeat after separating.', reps: 10, expected: 'one TOGGLE_AVATAR per clap', truth: 'manual' },
  { id: 'B05', tier: 'B', title: 'Clap negatives (OFF by default)', instruction: 'Cross hands fast without clapping; bring palms close but do not touch; drop one hand.', reps: 10, expected: 'no TOGGLE_AVATAR', truth: 'manual' },
  { id: 'B06', tier: 'B', title: 'Concurrent L sound + R drag', instruction: 'Right hand pinch-drags while left hand pinches index repeatedly.', reps: 10, expected: 'tones and drag both work, no cross-routing', truth: 'manual' },
  { id: 'B08', tier: 'B', title: 'Cat paw (slot 6)', instruction: 'Make a fist (either hand) and paw back and forth toward the camera like a cat, slowly and then fast.', reps: 5, expected: 'one slot-6 sound per forward stroke; no index/middle sounds while pawing; fist alone = slot 5 once', truth: 'manual' },
  { id: 'B07', tier: 'B', title: 'Natural movement / speech', instruction: 'Talk and gesture naturally for 20 s without trying to trigger anything.', reps: 3, expected: 'few/no actions', truth: 'manual' },
  // P2 (left audio sampler + right visual manipulation)
  { id: 'C01', tier: 'P2', title: 'Left FINGER PIANO', instruction: 'Header: Left = Piano. LEFT hand like on a keyboard (or palm to the camera). Tap one finger down at a time: pinky, ring, middle, index, thumb; then two fingers together; then the same finger quickly several times.', reps: 10, expected: 'pinky=1, ring=2, middle=3, index=4, thumb=5, one sound per tap (a yellow ring at the fingertip); two fingers = two sounds; moving the whole hand or a fist = nothing', truth: 'manual' },
  { id: 'C02', tier: 'P2', title: 'Pinch vs piano: which is better', instruction: 'After B01 (pinch) and C01 (piano), write in the notes which scheme felt faster / more reliable, and what failed.', reps: 1, expected: 'your preference + reasons', truth: 'manual' },
  { id: 'C03', tier: 'P2', title: 'Concurrent: L sounds + R sticker play', instruction: 'LEFT hand plays sounds (either scheme) while the RIGHT hand grabs, slaps or resizes stickers.', reps: 5, expected: 'both work, no cross-routing', truth: 'manual' },
  { id: 'C04', tier: 'P2', title: 'Own pack (local files)', instruction: 'Pack tab: add your images (white-background ones too, and one animated GIF) and a sound per slot, pick a paired sticker. Add stickers from the list under the video and play every slot.', reps: 3, expected: 'white backgrounds are cut out (sticker shape, not a square); GIF animates; each slot plays its own file and pops its paired sticker', truth: 'manual' },
  { id: 'E01', tier: 'P2', title: 'Studio view + built-in set', instruction: 'Header "Studio view": check the simple app (only Stickers & Sounds). Back in Lab: Stickers & Sounds -> "Download pack (.zip)", move the zip into the mecam-claude folder, restart the launcher.', reps: 1, expected: 'studio shows no test tools; after the restart your stickers are in the Built-in list', truth: 'manual' },
  // v0.3 sticker playground (right hand + mouse)
  { id: 'D01', tier: 'P2', title: 'Many stickers (mouse)', instruction: 'Click several stickers in the list under the video (the same one twice too). Click one on screen, drag it, drag the blue corner / edge handles, press Delete.', reps: 3, expected: 'each click adds one; corners = size, side handles = width, top/bottom = height; Delete removes the selected one', truth: 'manual' },
  { id: 'D02', tier: 'P2', title: 'Follow my palm', instruction: 'Select a sticker. RIGHT hand: open palm facing the camera, hold still ~1 s. Move the hand around, then closer to / further from the camera. Then take the hand out of view.', reps: 10, expected: 'sticker flies to the palm (cyan ring) and follows; closer = bigger; it stays where it was when the hand leaves', truth: 'manual' },
  { id: 'D03', tier: 'P2', title: 'Grab, summon and throw', instruction: 'RIGHT hand: pinch ON a sticker, move, release with the hand still; pinch, swing and release while moving. Then select a sticker with the mouse (e.g. in a corner) and pinch on EMPTY space.', reps: 10, expected: 'still release = stays; moving release = flies a long way and bounces, never counted as a slap; pinch on empty space = the selected sticker flies to your fingers', truth: 'manual' },
  { id: 'D04', tier: 'P2', title: 'Slap', instruction: 'Select one sticker with the mouse; RIGHT open hand swipes quickly through several stickers. Then click empty space (nothing selected) and swipe again.', reps: 10, expected: 'with a selection only the selected one wobbles; with none selected every sticker you hit wobbles; slow pass or a C-shape = nothing', truth: 'manual' },
  { id: 'D05', tier: 'P2', title: 'Size: cupped C on the sticker', instruction: 'RIGHT hand ON a sticker in a cupped C (all fingers together, thumb opposite). Close the gap and open it once, then open / close to resize, hold still ~1 s. Then try the same far from any sticker, and with only thumb + index.', reps: 10, expected: 'on the sticker: size follows the gap and locks; far away or thumb+index only: nothing; forming the C does not slap the sticker', truth: 'manual' },
];
