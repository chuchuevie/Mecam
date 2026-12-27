/**
 * CameraManager + HandTracker (MediaPipe Tasks Vision HandLandmarker, VIDEO mode, on-device).
 * One camera stream. Inference always on the UN-MIRRORED frame. Assets are self-hosted
 * (./wasm from node_modules, ./models/hand_landmarker.task, Google's unmodified model).
 * No frames or landmarks leave the machine.
 */
import type { HandLandmarker, HandLandmarkerResult } from '@mediapipe/tasks-vision';
import type { FrameInput, ModelLabel, RawDetection } from '../core/types';

export const MODEL_URL = './models/hand_landmarker.task';
export const WASM_BASE = './wasm';
export const TASKS_VISION_VERSION = '1.1.0';

export interface TrackerInfo { delegate: 'GPU' | 'CPU'; initMs: number; fallbackReason?: string }

export class CameraManager {
  stream: MediaStream | null = null;
  constructor(public video: HTMLVideoElement) {}
  async start(deviceId?: string) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser does not expose getUserMedia (camera API). Use Chrome/Safari on http://127.0.0.1 or https.');
    this.stop();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: deviceId ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } } : { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    });
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play();
    if (!this.video.videoWidth) await new Promise((r) => this.video.addEventListener('loadedmetadata', r, { once: true }));
    const track = this.stream.getVideoTracks()[0];
    return { label: track?.label ?? '', settings: track?.getSettings() ?? {} };
  }
  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }
  static async list() {
    try { return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'); } catch { return []; }
  }
}

export class HandTracker {
  private lm: HandLandmarker | null = null;
  info: TrackerInfo | null = null;
  private lastTs = -1;
  frameId = 0;
  t0 = 0;

  async init(prefer: 'GPU' | 'CPU' = 'GPU'): Promise<TrackerInfo> {
    const t = performance.now();
    const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
    const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
    const make = (delegate: 'GPU' | 'CPU') => HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    let fallbackReason: string | undefined;
    try {
      this.lm = await make(prefer);
      this.info = { delegate: prefer, initMs: 0 };
    } catch (e) {
      if (prefer === 'CPU') throw e;
      fallbackReason = String((e as Error)?.message ?? e);
      this.lm = await make('CPU');
      this.info = { delegate: 'CPU', initMs: 0, fallbackReason };
    }
    this.info.initMs = performance.now() - t;
    this.t0 = performance.now();
    this.frameId = 0;
    this.lastTs = -1;
    return this.info;
  }

  /** Run inference on the current video frame. Returns null if no new frame could be processed. */
  detect(video: HTMLVideoElement): { frame: FrameInput; inferMs: number; raw: HandLandmarkerResult } | null {
    if (!this.lm || video.readyState < 2 || !video.videoWidth) return null;
    let ts = performance.now();
    if (ts <= this.lastTs) ts = this.lastTs + 0.01; // VIDEO mode needs strictly increasing timestamps
    this.lastTs = ts;
    const a = performance.now();
    const res = this.lm.detectForVideo(video, ts);
    const inferMs = performance.now() - a;
    const detections: RawDetection[] = [];
    const n = res.landmarks?.length ?? 0;
    for (let i = 0; i < n; i++) {
      const cat = res.handedness?.[i]?.[0];
      const name = cat?.categoryName;
      detections.push({
        index: i,
        landmarks: res.landmarks[i].map((p) => ({ x: p.x, y: p.y, z: p.z })),
        world: res.worldLandmarks?.[i]?.map((p) => ({ x: p.x, y: p.y, z: p.z })),
        label: name === 'Left' || name === 'Right' ? (name as ModelLabel) : null, // never defaulted
        score: cat?.score ?? 0,
      });
    }
    const frame: FrameInput = { frameId: ++this.frameId, t: ts - this.t0, width: video.videoWidth, height: video.videoHeight, detections };
    return { frame, inferMs, raw: res };
  }

  close() { this.lm?.close(); this.lm = null; }
}

export const FACE_MODEL_URL = './models/face_landmarker.task';

/** v0.8: FaceLandmarker (Google's unmodified model, self-hosted) for the open-mouth laugh. Blendshapes only;
 *  nothing is stored or sent. Runs on every other camera frame to keep the hands fast. */
export class FaceTracker {
  private fl: import('@mediapipe/tasks-vision').FaceLandmarker | null = null;
  private lastTs = -1;
  private n = 0;
  ready = false;
  error = '';
  async init(prefer: 'GPU' | 'CPU' = 'GPU') {
    const { FilesetResolver, FaceLandmarker } = await import('@mediapipe/tasks-vision');
    const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
    const make = (delegate: 'GPU' | 'CPU') => FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate },
      runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true,
      minFaceDetectionConfidence: 0.5, minFacePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
    });
    try { this.fl = await make(prefer); } catch { this.fl = await make('CPU'); }
    this.ready = true;
  }
  /** blendshapes of the face, with its centre/size in user space (selfie view) px; null when skipped */
  detect(video: HTMLVideoElement): { present: boolean; jawOpen: number; smile: number; cx: number; cy: number; size: number } | null {
    if (!this.fl || video.readyState < 2 || !video.videoWidth) return null;
    if ((this.n++ & 1) === 1) return null;
    let ts = performance.now();
    if (ts <= this.lastTs) ts = this.lastTs + 0.01;
    this.lastTs = ts;
    const r = this.fl.detectForVideo(video, ts);
    const lm = r.faceLandmarks?.[0];
    const bs = r.faceBlendshapes?.[0]?.categories;
    if (!lm || !bs) return { present: false, jawOpen: 0, smile: 0, cx: 0, cy: 0, size: 0 };
    const get = (n: string) => bs.find((c) => c.categoryName === n)?.score ?? 0;
    let x0 = 1, x1 = 0, y0 = 1, y1 = 0;
    for (const p of lm) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
    const W = video.videoWidth, H = video.videoHeight;
    return { present: true, jawOpen: get('jawOpen'), smile: (get('mouthSmileLeft') + get('mouthSmileRight')) / 2, cx: W - ((x0 + x1) / 2) * W, cy: ((y0 + y1) / 2) * H, size: Math.max((x1 - x0) * W, (y1 - y0) * H) };
  }
  close() { this.fl?.close(); this.fl = null; this.ready = false; }
}
