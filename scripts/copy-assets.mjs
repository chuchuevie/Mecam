// Copies MediaPipe's WASM runtime from node_modules into public/wasm (self-hosted, no CDN) and writes
// public/asset-manifest.json with sha256 of the model and runtime files for diagnostics/versioning.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const dst = join(root, 'public/wasm');
const model = join(root, 'public/models/hand_landmarker.task');
if (!existsSync(src)) { console.error('Missing node_modules/@mediapipe/tasks-vision/wasm. Run `npm install` first.'); process.exit(1); }
if (!existsSync(model)) { console.error('Missing public/models/hand_landmarker.task (it is part of the repository; restore it with git).'); process.exit(1); }
mkdirSync(dst, { recursive: true });
for (const f of readdirSync(src)) cpSync(join(src, f), join(dst, f));
// licence texts travel with every copy of the built site
rmSync(join(root, 'public/licenses'), { recursive: true, force: true });
mkdirSync(join(root, 'public/licenses'), { recursive: true });
for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) cpSync(join(root, f), join(root, 'public/licenses', f));
cpSync(join(root, 'licenses'), join(root, 'public/licenses'), { recursive: true });
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const pkg = JSON.parse(readFileSync(join(root, 'node_modules/@mediapipe/tasks-vision/package.json'), 'utf8'));
const manifest = {
  tasksVision: pkg.version,
  model: { file: 'models/hand_landmarker.task', sha256: sha(model), bytes: readFileSync(model).length },
  faceModel: existsSync(join(root, 'public/models/face_landmarker.task')) ? { file: 'models/face_landmarker.task', sha256: sha(join(root, 'public/models/face_landmarker.task')) } : null,
  wasm: Object.fromEntries(readdirSync(dst).map((f) => [f, sha(join(dst, f))])),
};
writeFileSync(join(root, 'public/asset-manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`assets ready: wasm ${readdirSync(dst).length} files, model sha256 ${manifest.model.sha256.slice(0, 12)}...`);
