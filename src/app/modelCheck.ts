import { chirality, toPx } from '../core/geometry';
import { MODEL_URL, WASM_BASE } from './tracker';

const out = document.getElementById('out')!;
const c1 = document.getElementById('c1') as HTMLCanvasElement;
const c2 = document.getElementById('c2') as HTMLCanvasElement;

async function run(img: HTMLImageElement) {
  out.textContent = 'loading model...';
  const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
  const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
  const delegate = (document.getElementById('cpu') as HTMLInputElement).checked ? 'CPU' : 'GPU';
  let lm;
  let used = delegate;
  try { lm = await HandLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath: MODEL_URL, delegate }, runningMode: 'IMAGE', numHands: 2 }); }
  catch { used = 'CPU'; lm = await HandLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath: MODEL_URL, delegate: 'CPU' }, runningMode: 'IMAGE', numHands: 2 }); }
  const W = img.naturalWidth, H = img.naturalHeight;
  for (const c of [c1, c2]) { c.width = W; c.height = H; }
  const g1 = c1.getContext('2d')!, g2 = c2.getContext('2d')!;
  g1.drawImage(img, 0, 0);
  g2.translate(W, 0); g2.scale(-1, 1); g2.drawImage(img, 0, 0); g2.setTransform(1, 0, 0, 1, 0, 0);
  const result: Record<string, unknown> = { delegate: used, width: W, height: H };
  for (const [name, c] of [['original', c1], ['mirrored', c2]] as const) {
    const r = lm.detect(c);
    result[name] = r.landmarks.map((l, i) => ({
      index: i,
      label: r.handedness[i]?.[0]?.categoryName ?? null,
      score: r.handedness[i]?.[0]?.score ?? null,
      chirality: Number(chirality(toPx(l.map((p) => ({ x: p.x, y: p.y, z: p.z })), W, H)).toFixed(4)),
      chiralityWorld: r.worldLandmarks[i] ? Number(chirality(r.worldLandmarks[i].map((p) => ({ x: p.x, y: p.y, z: p.z }))).toFixed(4)) : null,
    }));
  }
  lm.close();
  out.textContent = JSON.stringify(result, null, 2);
  (window as any).__modelCheck = result;
}

document.getElementById('file')!.addEventListener('change', (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  const img = new Image();
  img.onload = () => run(img).catch((err) => { out.textContent = 'ERROR ' + err; (window as any).__modelCheck = { error: String(err) }; });
  img.src = URL.createObjectURL(f);
});
