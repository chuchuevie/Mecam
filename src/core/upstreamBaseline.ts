/**
 * Diagnostic Mode B: the UNMODIFIED public open-source-hands engine (vendored, MIT) fed with the same raw
 * detections. Reproduces upstream conventions exactly, including its own tracker's choices
 * (missing handedness category -> 'Right', label flip for an un-mirrored frame). Reference only:
 * nothing in Mecam's routing depends on it.
 */
import { GestureEngine as UpstreamEngine } from '../vendor/open-source-hands/engine';
import { fromMediaPipe } from '../vendor/open-source-hands/mediapipe';
import type { RawHand } from '../vendor/open-source-hands/tracker';
import type { FrameInput } from './types';

export interface UpstreamHand { id: number; handedness: 'Left' | 'Right'; userX: number; userY: number }

export class UpstreamBaseline {
  private engine = new UpstreamEngine();
  reset() { this.engine.reset(); }
  process(frame: FrameInput): UpstreamHand[] {
    const raw: RawHand[] = frame.detections.map((d) => ({
      landmarks: d.landmarks,
      world: d.world,
      label: d.label === 'Left' ? 'Left' : 'Right', // upstream tracker.ts behaviour
      score: d.label ? d.score : 0.5,
    }));
    const inputs = fromMediaPipe(raw, frame.width / frame.height);
    const out = this.engine.update(inputs, frame.t);
    return out.hands.map((h) => ({ id: h.id, handedness: h.handedness, userX: h.features.center.x * frame.width, userY: h.features.center.y * frame.height }));
  }
}
