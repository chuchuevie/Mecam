/**
 * Mecam pipeline (Mode C): FrameInput -> IdentityResolver -> GestureEngine + ClapDetector -> ActionRouter.
 * Pure and deterministic given the same frames + config, so live camera, recorded replay and synthetic
 * tests all run exactly the same code.
 */
import { ClapDetector, type ClapDiag } from './clap';
import { cloneConfig, type MecamConfig } from './config';
import { GestureEngine } from './gestures';
import { IdentityResolver } from './identity';
import { PianoKeys } from './piano';
import { ActionRouter } from './router';
import type { Action, FrameInput, GestureEvent, HandContinuous, IdentityFrame, Suppressed } from './types';

export interface PipelineFrame {
  input: FrameInput;
  identity: IdentityFrame;
  events: GestureEvent[];
  hands: HandContinuous[];
  clap: ClapDiag;
  actions: Action[];
  suppressed: Suppressed[];
  /** ms spent in the pipeline (excludes inference) */
  costMs: number;
}

export class Pipeline {
  identity: IdentityResolver;
  gestures: GestureEngine;
  clap: ClapDetector;
  router: ActionRouter;
  piano: PianoKeys;
  private stopped = false;
  private lastFrameId = -1;

  constructor(public config: MecamConfig = cloneConfig()) {
    this.identity = new IdentityResolver(config.identity);
    this.gestures = new GestureEngine(config.gesture);
    this.clap = new ClapDetector(config.clap);
    this.router = new ActionRouter(config.routing, config.gesture);
    this.piano = new PianoKeys(config.routing);
  }

  setConfig(c: MecamConfig) {
    this.config = c;
    this.identity.cfg = c.identity;
    this.gestures.cfg = c.gesture;
    this.clap.cfg = c.clap;
    this.router.cfg = c.routing;
    this.router.gcfg = c.gesture;
    this.piano.cfg = c.routing;
  }

  reset() {
    this.identity.reset(); this.gestures.reset(); this.clap.reset(); this.router.reset(); this.piano.reset();
    this.stopped = false; this.lastFrameId = -1;
  }

  /** After stop(), process() returns null: no actions can be emitted after the camera stops. */
  stop() { this.stopped = true; }

  process(input: FrameInput): PipelineFrame | null {
    if (this.stopped) return null;
    if (input.frameId === this.lastFrameId) return null; // repeated same frame: ignore
    this.lastFrameId = input.frameId;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const identity = this.identity.process(input);
    const g = this.gestures.process(identity);
    if (this.config.routing.leftScheme === 'piano') g.events.push(...this.piano.process(identity));
    const cl = this.config.clap.enabled
      ? this.clap.process(identity)
      : { events: [], diag: { phase: 'idle' as const, distance: null, closing: 0, pair: null, lastReject: 'clap disabled (config clap.enabled)', active: false } };
    const r = this.router.route(identity, g.events, g.hands, cl.diag, cl.events);
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      input, identity, events: [...g.events, ...cl.events], hands: g.hands, clap: cl.diag,
      actions: r.actions, suppressed: r.suppressed, costMs: t1 - t0,
    };
  }
}
