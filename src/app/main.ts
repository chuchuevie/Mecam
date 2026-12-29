import { APP_VERSION, DEFAULT_CONFIG, STORAGE_NS, cloneConfig, mergeConfig, type MecamConfig } from '../core/config';
import { Pipeline, type PipelineFrame } from '../core/pipeline';
import type { TrackSnapshot } from '../core/types';
import { UpstreamBaseline, type UpstreamHand } from '../core/upstreamBaseline';
import { FrameBuffer, toFrameInput, toRecord, type FrameRec } from '../diag/record';
import { calibrate, type CalSample, type CalibrationResult } from '../qa/calibration';
import { CASES } from '../qa/cases';
import { computeTrialMetrics } from '../qa/metrics';
import { QASession, type Trial, type Verdict } from '../qa/session';
import { PlaceholderAudio } from './audio';
import { HANDLE_POS, PlaceholderScene, render, type DiagMode, type StickerSource, type WorldView } from './render';
import { StickerWorld } from '../core/world';
import { applyI18n, getLang, onLangChange, setLang, t } from './i18n';
import { IMAGE_TYPES, LIMITS, PackRuntime, SLOTS, readZip, parsePackZip, decodeFrames, delBlob, emptyUserManifest, exportUserPackZip, getBlob, isAnimated, loadBuiltinPack, loadPack, newKey, putBlob, removeBackground, savePack, type PackManifest, type StickerRole } from './pack';
import '@fontsource/nunito/latin-800.css';
import { CameraManager, FaceTracker, HandTracker, MODEL_URL, TASKS_VISION_VERSION } from './tracker';
import { LaughDetector } from '../core/laugh';
import { HandPuppet, LaughFx, type PuppetHand } from './fx';
import { applyRecipe, saveRecipe, type CutOp, type CutRecipe } from './cutout';
import { Juice, dockMagnify, flipBoard, reduceMotion, shake } from './juice';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const fx = (v: number | null | undefined, d = 2) => (v === null || v === undefined || Number.isNaN(v) ? '-' : v.toFixed(d));
const sideCls = (s: string) => (s === 'Left' ? 'L' : s === 'Right' ? 'R' : 'U');

// ------------------------------------------------------------------ persistent config
function loadConfig(): MecamConfig {
  try { const s = localStorage.getItem(STORAGE_NS + 'config'); if (s) return mergeConfig(JSON.parse(s)); } catch { /* storage unavailable */ }
  return cloneConfig();
}
function saveConfig(c: MecamConfig) { try { localStorage.setItem(STORAGE_NS + 'config', JSON.stringify(c)); } catch { /* ignore */ } }
let calibrated = (() => { try { return localStorage.getItem(STORAGE_NS + 'calibrated') === '1'; } catch { return false; } })();

// ------------------------------------------------------------------ state
let cfg = loadConfig();
const pipeline = new Pipeline(cfg);
const upstream = new UpstreamBaseline();
const video = $<HTMLVideoElement>('video');
const canvas = $<HTMLCanvasElement>('canvas');
const ctx = canvas.getContext('2d')!;
const camera = new CameraManager(video);
const tracker = new HandTracker();
const audio = new PlaceholderAudio();
// v0.8 face: open-mouth laugh -> the laugh sound and flying stickers (blendshapes only, on this computer)
const face = new FaceTracker();
const laugh = new LaughDetector();
let faceOn = (() => { try { return localStorage.getItem(STORAGE_NS + 'face') !== '0'; } catch { return true; } })();
let faceState: 'off' | 'loading' | 'ready' | 'failed' = 'off';
let lastFace: { present: boolean; jawOpen: number; smile: number; cx: number; cy: number; size: number } | null = null;

const scene = new PlaceholderScene();
const pack = new PackRuntime();
let userPack: PackManifest = emptyUserManifest();
let packChain: Promise<unknown> = Promise.resolve(); // see packEdit
const stickerSource: StickerSource = {
  get count() { return pack.stickers.length; },
  image: (i) => pack.images.get(pack.stickers[i]?.id ?? ''),
  name: (i) => pack.stickers[i]?.name ?? '',
  get builtin() { return pack.base.id === 'placeholder' && !pack.user.stickers.length; },
  pairImage: (slot) => { const id = pack.soundFor(slot)?.stickerId; return id ? pack.frame(id, performance.now()) : undefined; },
} as StickerSource;
const world = new StickerWorld();
world.aspect = (defId) => pack.aspects.get(defId) ?? 1;
world.mask = (s, u, v) => pack.hitMask(s.defId, u, v);
// the size gesture only starts with the hand on a sticker
pipeline.router.sizeTargetAt = (x, y, hs) => !!world.stickerUnderHand(x, y, hs);
const laughFx = new LaughFx();
const puppet = new HandPuppet();
let puppetHand: PuppetHand | null = null;
const juice = new Juice();
let scanned = false;
const worldView: WorldView = {
  fx: laughFx, puppet, world, juice, frame: (defId, now) => pack.frame(defId, now), showSelection: true, hint: () => t('stageEmpty'), grabHint: () => t('pushHint'), lockHint: () => t('sizeLocked'),
  // the resize squares show while the mouse is over the picture, so they do not clutter hand play
  mouseHandles: () => performance.now() - lastPointer < 2500,
};
let lastPointer = -1e9;
const worldKey = () => STORAGE_NS + 'world:main';
let worldDirty = false;
let worldLoaded = false;
function saveWorld() {
  if (!worldLoaded) return; try { localStorage.setItem(worldKey(), JSON.stringify(world.toJSON())); } catch { /* ignore */ } worldDirty = false; }
setInterval(() => { if (worldDirty) saveWorld(); }, 1500);
function loadWorld() {
  world.clear();
  try { world.load(JSON.parse(localStorage.getItem(worldKey()) || localStorage.getItem(STORAGE_NS + 'world:my-pack') || 'null')); } catch { /* ignore */ }
  const ids = new Set(pack.stickers.map((s) => s.id));
  for (const s of [...world.inst]) if (!ids.has(s.defId)) world.remove(s.id);
  worldLoaded = true;
  renderLibrary();
}
function renderLibrary() {
  if (!document.body.classList.contains('lab')) { renderSheet(); return; }
  const el = $('lib');
  const item = (s: (typeof pack.stickers)[number]) => `<button class="libItem" data-add="${esc(s.id)}" title="add ${esc(s.name)}"><img src="${pack.thumbs.get(s.id) ?? ''}" alt=""><span>${esc(s.name).slice(0, 14)}${s.animated ? ' ▶' : ''}</span></button>`;
  const base = pack.stickers.filter((s) => s.fromBase), mine = pack.stickers.filter((s) => !s.fromBase);
  el.innerHTML = `<span class="libHead">Built-in</span>${base.map(item).join('')}`
    + (mine.length ? `<span class="libHead">Mine</span>${mine.map(item).join('')}` : '')
    + `<div class="libTools"><span class="mut">${world.inst.length} on screen</span><button id="btnDelSel" title="Delete / Backspace">Delete selected</button><button id="btnClearAll" class="danger">Clear all</button></div>`;
  el.querySelectorAll<HTMLButtonElement>('[data-add]').forEach((b) => (b.onclick = () => { world.W = canvas.width; world.H = canvas.height; world.add(b.dataset.add!); worldDirty = true; renderLibrary(); addLog(`[ui] sticker added (${world.inst.length} on screen)`); }));
  $('btnDelSel').onclick = () => { if (world.activeId != null) { world.remove(world.activeId); pipeline.router.endFollow(); worldDirty = true; renderLibrary(); } };
  $('btnClearAll').onclick = () => { world.clear(); pipeline.router.endFollow(); worldDirty = true; renderLibrary(); };
}
/** unlock audio (needs a click) and make sure the pack's sounds are decoded: they cannot be before the first unlock */
async function readyAudio() {
  await audio.unlock();
  if (!pack.buffers.size) await pack.decodeSounds(audio.ctx!);
  syncAudio();
}
function syncAudio() {
  audio.samples.clear();
  for (const slot of SLOTS) {
    const s = pack.soundFor(slot), b = pack.buffers.get(slot);
    if (s && b) audio.samples.set(slot, { buffer: b, rate: s.rate, gain: s.gain });
  }
  scene.count = pack.stickers.length;
  if (scene.sticker >= scene.count) scene.sticker = 0;
}
/** v0.12: built-in stickers deleted in the developer tools (hidden on this computer; the pack files stay) */
const HIDDEN_KEY = STORAGE_NS + 'hiddenBuiltin';
function hiddenBuiltin(): Set<string> { try { return new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]')); } catch { return new Set(); } }
function setHiddenBuiltin(s: Set<string>) { try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...s])); } catch { /* ignore */ } }
let builtinAll: PackManifest['stickers'] = [];
// a file is deleted only after the pack without it is saved; new files are removed again if saving fails
let deadKeys: string[] = [], freshKeys: string[] = [];
const dropBlob = (key: string) => { deadKeys.push(key); };
async function putFresh(key: string, b: Blob) { freshKeys.push(key); await putBlob(key, b); }
let packUnread = false;
async function loadActivePack() {
  // storage that cannot be read is not an empty pack: saving over it would lose everything
  packUnread = false;
  userPack = (await loadPack('my-pack').catch(() => { packUnread = true; return undefined; })) ?? emptyUserManifest();
  // older packs have fewer sound slots: add the missing ones (v0.8 has eight)
  for (const slot of SLOTS) if (!userPack.sounds.some((s) => s.slot === slot)) userPack.sounds.push({ slot, label: `slot ${slot}`, rate: 1, gain: 1 });
  userPack.sounds.sort((a, b) => a.slot - b.slot);
  saveWorld();
  const bi = await loadBuiltinPack();
  builtinAll = bi.stickers;
  const hid = hiddenBuiltin();
  bi.stickers = bi.stickers.filter((s) => !hid.has(s.id));
  await pack.load(bi, userPack, audio.ctx);
  if (audio.ctx && !pack.buffers.size) await pack.decodeSounds(audio.ctx); // audio was unlocked while the pack was loading
  syncAudio();
  loadWorld();
  if (activeTab === 'pack') renderPack();
  if (!document.body.classList.contains('lab')) renderStudioPanel();
}
const buffer = new FrameBuffer(30 * 180);
// full-session recording is ON by default (the 3-minute ring buffer silently lost most of session 2)
// (lab only: in the player app nobody can export it, so it would just eat memory for as long as the camera runs)
const isLab = () => document.body.classList.contains('lab');
let fullRecord: FrameRec[] | null = __PLAYER__ ? null : (() => { try { return localStorage.getItem(STORAGE_NS + 'fullRecord') === '0' ? null : []; } catch { return []; } })();
let showHistory = false;
const session = new QASession();
let running = false;
let starting = false;
let cameraOn = false; // picture is there, the model may still be loading
let startId = 0; // a start that was cancelled must not finish
let handModel: Promise<void> | null = null;
let inferErrors = 0;
let loopHandle = 0;
let mirror = true;
let mode: DiagMode = 'C';
let showVideo = true;
let latest: PipelineFrame | null = null;
let latestUp: UpstreamHand[] | null = null;
let fps = 0, fpsCount = 0, fpsT = performance.now(), lastInfer = 0;
let delegate = '-';
let cameraInfo: { label: string; settings: MediaTrackSettings } | null = null;
const log: string[] = [];
const conv = { agree: 0, n: 0 };
let calState: { phase: 'idle' | 'countdown-left' | 'left' | 'countdown-right' | 'right'; until: number; left: CalSample[]; right: CalSample[]; result: CalibrationResult | null } = { phase: 'idle', until: 0, left: [], right: [], result: null };
let assetManifest: unknown = null;
fetch('./asset-manifest.json').then((r) => (r.ok ? r.json() : null)).then((j) => (assetManifest = j)).catch(() => {});

$('ver').textContent = `v${APP_VERSION} · ${__BUILD_COMMIT__}`;

function showError(msg: string | null) {
  const e = $('error');
  e.style.display = msg ? 'block' : 'none';
  e.textContent = msg ?? '';
}
function addLog(s: string) { log.push(s); if (log.length > 400) log.shift(); }

// ------------------------------------------------------------------ camera lifecycle
async function start() {
  if (running || starting) return;
  showError(null);
  const id = ++startId, cancelled = () => id !== startId;
  starting = true; syncStudioState();
  $<HTMLButtonElement>('btnStart').disabled = true;
  try {
    $('status').textContent = 'unlocking audio...';
    await readyAudio();
    if (cancelled()) return;
    $('status').textContent = 'requesting camera...';
    cameraInfo = await camera.start($<HTMLSelectElement>('selCam').value || undefined);
    if (cancelled()) { if (!running && !starting) camera.stop(); return; }
    cameraOn = true; $<HTMLButtonElement>('btnStop').disabled = false; syncStudioState();
    // unplugged, or taken away by the system: say so instead of freezing on the last frame
    camera.stream?.getVideoTracks()[0]?.addEventListener('ended', () => { if (running || starting) { stop(); showError(t('errCamLost')); } });
    refreshCameras();
    $('status').textContent = 'loading hand model (local files)...';
    if (!tracker.info) await (handModel ??= (async () => {
      const info = await tracker.init($<HTMLSelectElement>('selDelegate').value as 'GPU' | 'CPU');
      delegate = info.delegate + (info.fallbackReason ? ' (GPU failed -> CPU)' : '');
      addLog(`[model] HandLandmarker ready: ${info.delegate} in ${info.initMs.toFixed(0)} ms${info.fallbackReason ? ' | GPU error: ' + info.fallbackReason : ''}`);
    })().finally(() => { handModel = null; }));
    if (cancelled()) return;
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    pipeline.reset(); upstream.reset(); laugh.reset(); inferErrors = 0;
    void initFace();
    running = true;
    // v0.16: the viewfinder corners open out; the first hands found get a light sweep
    scanned = false;
    if (!reduceMotion()) { const sg = $('stage'); sg.classList.remove('booting'); void sg.offsetWidth; sg.classList.add('booting'); setTimeout(() => sg.classList.remove('booting'), 900); }
    document.body.classList.add('running');
    $<HTMLButtonElement>('btnStop').disabled = false;
    scheduleNext();
    $('status').textContent = `running · camera "${cameraInfo.label}" ${video.videoWidth}x${video.videoHeight}`;
  } catch (e) {
    if (cancelled()) { if (!running && !starting) camera.stop(); return; }
    const err = e as DOMException;
    const name = err?.name ?? '';
    const hint = name === 'NotAllowedError' ? 'Camera permission was denied. Allow camera access for 127.0.0.1 in the browser (and macOS System Settings > Privacy > Camera), then retry.'
      : name === 'NotFoundError' ? 'No camera found.'
      : name === 'NotReadableError' ? 'The camera is in use by another app or tab. Close it or pick another camera.'
      : /fetch|404|model|wasm/i.test(String(err?.message)) ? `Model/WASM failed to load from ${MODEL_URL} / ./wasm. Run "npm run assets" (copies wasm) and check public/models.`
      : '';
    showError(isLab() ? `Start failed: ${name} ${err?.message ?? e}\n${hint}` : startErrorText(err));
    $('status').textContent = 'error';
    stop();
  } finally {
    if (!cancelled()) { $<HTMLButtonElement>('btnStart').disabled = running; starting = false; syncStudioState(); }
  }
}
/** what a player can do about it, in their language */
function startErrorText(err: DOMException): string {
  const name = err?.name ?? '', msg = String(err?.message ?? err);
  if (!window.isSecureContext) return t('errInsecure');
  if (name === 'NotAllowedError' && window.top !== window) return t('errFrame');
  if (name === 'NotAllowedError') return t('errDenied');
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return t('errNoCam');
  if (name === 'NotReadableError' || name === 'AbortError') return t('errBusy');
  if (!navigator.mediaDevices?.getUserMedia) return t('errNoApi');
  if (/fetch|404|model|wasm|import/i.test(msg)) return t('errModel');
  return t('camError', { e: `${name} ${msg}`.trim() });
}

function stop() {
  pipeline.stop(); // no actions after stop
  if (laugh.laughing) onLaughEnd();
  puppet.hide(); puppetHand = null;
  audio.stopAll(); laughFx.stopOrbit(performance.now()); laugh.reset();
  startId++; starting = false; cameraOn = false;
  running = false;
  world.release();
  document.body.classList.remove('running');
  if (loopHandle && 'cancelVideoFrameCallback' in video) (video as any).cancelVideoFrameCallback(loopHandle);
  loopHandle = 0;
  camera.stop();
  if (session.active) stopTrial();
  $<HTMLButtonElement>('btnStop').disabled = true;
  $<HTMLButtonElement>('btnStart').disabled = false;
  if ($('status').textContent !== 'error') $('status').textContent = 'stopped (camera tracks released)';
  latest = null;
  syncStudioState();
}

function scheduleNext() {
  if (!running) return;
  if ('requestVideoFrameCallback' in video) loopHandle = (video as any).requestVideoFrameCallback(onVideoFrame);
  else loopHandle = requestAnimationFrame(onVideoFrame) as unknown as number;
}

function onVideoFrame() {
  if (!running) return;
  // a phone that is turned swaps width and height
  if (video.videoWidth && (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight)) {
    const kx = video.videoWidth / canvas.width, ky = video.videoHeight / canvas.height;
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    for (const s of world.inst) { s.x *= kx; s.y *= ky; }
    world.release(); pipeline.reset(); upstream.reset(); worldDirty = true;
  }
  try {
    const r = tracker.detect(video);
    if (r) processFrame(r.frame, r.inferMs);
    inferErrors = 0;
  } catch (e) {
    if (++inferErrors >= 30) stop();
    showError(isLab() ? `Inference error: ${(e as Error).message}` : t('errInfer'));
  }
  if (faceOn && faceState === 'ready') {
    try {
      const f = face.detect(video);
      if (f) {
        lastFace = f;
        if (f.present) laughFx.follow({ x: f.cx, y: f.cy, size: f.size });
        const ev = laugh.process({ t: performance.now(), ...f });
        if (ev === 'start') onLaughStart(f);
        else if (ev === 'end') onLaughEnd();
      }
    } catch (e) { addLog(`[face] ${(e as Error).message}`); }
  }
  scheduleNext();
}
async function initFace() {
  if (!faceOn || faceState === 'loading' || faceState === 'ready') return;
  faceState = 'loading'; syncFaceBtn();
  try { await face.init($<HTMLSelectElement>('selDelegate').value as 'GPU' | 'CPU'); faceState = 'ready'; addLog('[face] FaceLandmarker ready'); }
  catch (e) { faceState = 'failed'; addLog(`[face] failed: ${(e as Error).message}`); toast(t('faceFail')); }
  syncFaceBtn();
}
/** v0.10 right-hand puppets: thumb .. pinky -> these stickers (else the built-in stickers in order) */
/** Which stickers play which part. A pack marks them with "role" in its manifest; stickers of your own (e.g. an
 *  imported pack) with one of these names take the part over from the built-in ones. */
const byRole = (r: StickerRole) => pack.stickers.filter((s) => s.fromBase && s.role === r);
const PUPPET_NAMES = ['捧腹大笑', '抱头大笑', '比耶吐舌', '张开双手', '指你大笑'];
const FINGER_KEYS = ['fThumb', 'fIndex', 'fMiddle', 'fRing', 'fPinky'] as const;
function puppetDefs(): string[] {
  const all = pack.stickers.filter((s) => s.fromBase);
  const used = new Set<string>();
  const out = PUPPET_NAMES.map((n) => { const s = all.find((q) => q.name === n); if (s) used.add(s.id); return s?.id ?? ''; });
  const rest = all.filter((s) => !used.has(s.id));
  return out.map((id) => id || rest.shift()?.id || '');
}
/** v0.12: a picture pops up with some sounds: fist -> 比耶吐舌 at the fist; both-hands V -> 奶鼠 between the hands.
 *  Looked up by name in the built-in set and in my stickers, so uploading an image named 奶鼠 is enough. */
const SLOT_IMAGE: Record<number, { names: string[]; role: StickerRole }> = { 5: { names: ['比耶吐舌'], role: 'fist' }, 6: { names: ['奶鼠比耶转圈', '奶鼠比耶', '奶鼠', '奶茶鼠', '鼠'], role: 'egg' } };
function defFor(p: { names: string[]; role: StickerRole }): string | undefined {
  const find = (list: typeof pack.stickers) => {
    for (const n of p.names) { const s = list.find((q) => q.name === n) ?? list.find((q) => q.name.includes(n)); if (s) return s.id; }
    return undefined;
  };
  return find(pack.stickers.filter((s) => !s.fromBase)) ?? byRole(p.role)[0]?.id ?? find(pack.stickers);
}
function popForSlot(slot: number, fr: PipelineFrame, trackId?: number) {
  const part = SLOT_IMAGE[slot]; if (!part) return;
  const def = defFor(part); if (!def) return;
  syncFxSize();
  if (slot === 6) {
    // v0.15 easter egg, at random: the 奶鼠 pictures ride a tight ring around your face, or one 奶鼠 animation
    // covers your face (around the hands when the face is not tracked)
    const hs = fr.hands.filter((h) => fr.identity.tracks.some((x) => x.trackId === h.trackId && x.observed));
    const face = lastFace?.present ? { x: lastFace.cx, y: lastFace.cy, size: lastFace.size } : null;
    let c = face;
    if (!c) {
      if (!hs.length) return;
      const cx = hs.reduce((a, h) => a + h.userCenter.x, 0) / hs.length, cy = hs.reduce((a, h) => a + h.userCenter.y, 0) / hs.length;
      const span = hs.length > 1 ? Math.hypot(hs[0].userCenter.x - hs[1].userCenter.x, hs[0].userCenter.y - hs[1].userCenter.y) : hs[0].size * 3;
      c = { x: cx, y: cy - span * 0.15, size: Math.max(160, span * 0.45) };
    }
    flipBoard($('stage'), t('eggBoard'));
    const own = pack.stickers.filter((s) => !s.fromBase && /鼠/.test(s.name));
    const mice = own.length ? own : byRole('egg').length ? byRole('egg') : pack.stickers.filter((s) => /鼠/.test(s.name));
    const list = mice.length ? mice : [pack.stickers.find((s) => s.id === def)!].filter(Boolean);
    const anim = list.filter((s) => s.animated);
    const now = performance.now();
    if (Math.random() < 0.5 || !anim.length) laughFx.ringAround(list.slice(0, 4).map((s) => s.id), c, now, { r: 1.05, px: c.size * 1.2, lifeMs: 3600 });
    else laughFx.ringAround([anim[Math.floor(Math.random() * anim.length)].id], c, now, { r: 0, px: c.size * 2.6, lifeMs: 3200 });
  } else {
    const h = fr.hands.find((q) => q.trackId === trackId); if (!h) return;
    laughFx.popAt(def, h.userCenter.x, h.userCenter.y - h.size * 0.9, h.size * 2.3, 1900, performance.now());
  }
}
/** the laughing stickers that circle the face (else any laughing / animated one); the mouth stream uses every built-in */
const LAUGH_NAMES = ['捧腹大笑', '抱头大笑', '仰头大笑', '仰头捧腹', '指你大笑', '经典捧腹'];
const laughNamed = (list: typeof pack.stickers) => LAUGH_NAMES.map((n) => list.find((s) => s.name === n)?.id).filter((x): x is string => !!x);
function laughDefs(): string[] {
  const all = pack.stickers;
  const mine = laughNamed(all.filter((s) => !s.fromBase));
  if (mine.length) return mine;
  const roled = byRole('laugh').map((s) => s.id);
  if (roled.length) return roled;
  const named = laughNamed(all);
  if (named.length) return named;
  const anim = all.filter((s) => s.animated && /笑|laugh/i.test(s.name));
  return (anim.length ? anim : all.filter((s) => s.animated).length ? all.filter((s) => s.animated) : all).map((s) => s.id);
}
function syncFxSize() { laughFx.W = canvas.width; laughFx.H = canvas.height; const own = pack.stickers.filter((s) => !s.fromBase); const skinned = laughNamed(own).length > 0; const b = (skinned ? own : pack.stickers.filter((s) => s.fromBase && s.role !== 'egg')).filter((s) => !/鼠/.test(s.name)).map((s) => s.id); laughFx.setDefs(laughDefs(), b.length ? b : laughDefs()); }
/** open-mouth laugh: the laugh loops as long as you laugh, and laughing stickers burst out of your mouth */
function onLaughStart(f: { cx: number; cy: number; size: number }) {
  const slot = 7;
  // the laugh may be over before the audio is ready: do not start a loop nobody will stop
  void readyAudio().then(() => { if (laugh.laughing) audio.play(slot, { loop: true }); });
  flashPad(slot); pushFeed(slot);
  syncFxSize(); laughFx.startBurst({ x: f.cx, y: f.cy, size: f.size }, performance.now());
  addLog('[face] LAUGH start -> slot 7 (looping)');
}
function onLaughEnd() {
  audio.stop(7, 0.4);
  laughFx.stopBurst(performance.now());
  addLog('[face] LAUGH end');
}
function syncFaceBtn() {
  const b = document.getElementById('sFace'); if (!b) return;
  b.setAttribute('aria-pressed', String(faceOn));
  $('sFaceTxt').textContent = faceOn ? (faceState === 'loading' ? t('faceLoading') : t('faceOn')) : t('faceOff');
}

function processFrame(frame: ReturnType<typeof toFrameInput>, inferMs: number, fromReplay = false) {
  const fr = pipeline.process(frame);
  if (!fr) return;
  const up = isLab() ? upstream.process(frame) : null; // a second engine, for comparison in the lab only
  latest = fr; latestUp = up; lastInfer = inferMs;
  fpsCount++;
  const now = performance.now();
  if (now - fpsT > 500) { fps = (fpsCount * 1000) / (now - fpsT); fpsCount = 0; fpsT = now; }
  if (!fromReplay && isLab()) {
    const rec = toRecord(fr, up ?? undefined, inferMs);
    buffer.push(rec);
    fullRecord?.push(rec);
  }
  for (const a of fr.actions) {
    if (a.type === 'STOP_SOUND') {
      audio.stop(Number(a.payload?.slot), 0.25);
      if (Number(a.payload?.slot) === 8) laughFx.stopOrbit(now);
      addLog(`${fr.input.t.toFixed(0)}ms f${fr.input.frameId} ACTION STOP_SOUND slot ${a.payload?.slot} (${a.cause})`);
      continue;
    }
    if (a.type === 'PUPPET') {
      const f = Number(a.payload?.finger);
      const hp = fr.hands.find((h) => h.trackId === a.trackId);
      const def = puppetDefs()[f];
      if (puppet.visible && puppet.finger === f) puppet.hide();
      else if (def && hp) { puppet.show(def, f, { x: hp.userCenter.x, y: hp.userCenter.y, size: hp.size, ext: 0 }); pushFeedText(pack.stickers.find((s) => s.id === def)?.name ?? '', t(FINGER_KEYS[f])); }
      addLog(`${fr.input.t.toFixed(0)}ms f${fr.input.frameId} ACTION PUPPET finger ${f} (${a.cause})`);
      continue;
    }
    if (a.type === 'SCATTER' && world.inst.length) toast(t('scattered', { n: world.inst.filter((s) => s.expires === undefined).length }));
    if (a.type === 'PLAY_SOUND') {
      const slot = Number(a.payload?.slot);
      flashPad(slot); pushFeed(slot);
      const res = audio.play(slot, { loop: !!a.payload?.loop });
      popForSlot(slot, fr, a.trackId);
      if (a.payload?.loop) {
        // the long laugh: laughing stickers circle around your face while the L is held (around the hand if no face)
        const hp = fr.hands.find((h) => h.trackId === a.trackId);
        const c = lastFace?.present ? { x: lastFace.cx, y: lastFace.cy, size: lastFace.size } : hp ? { x: hp.userCenter.x, y: hp.userCenter.y - hp.size, size: hp.size * 1.4 } : { x: fr.input.width / 2, y: fr.input.height * 0.4, size: 220 };
        syncFxSize(); laughFx.startOrbit(c, now);
      }
      addLog(`${fr.input.t.toFixed(0)}ms f${fr.input.frameId} ACTION ${a.type} slot ${a.payload?.slot} side=${a.side} #${a.trackId} (${a.cause}) -> ${res}`);
    } else if (a.type !== 'MOVE' && !((a.type === 'STRETCH_X' || a.type === 'STRETCH_Y' || a.type === 'SCALE') && !a.payload?.locked)) {
      addLog(`${fr.input.t.toFixed(0)}ms f${fr.input.frameId} ACTION ${a.type} side=${a.side} #${a.trackId ?? '-'} (${a.cause})`);
    }
    const hp = a.type === 'PLAY_SOUND' ? fr.hands.find((h) => h.trackId === a.trackId) : undefined;
    const tip = Number(a.payload?.tip ?? -1);
    scene.apply(a, fr.input.width, fr.input.height, now, hp ? (tip >= 0 ? hp.tipsUser[tip] : hp.userCenter) : undefined);
  }
  // the right hand the puppet hangs on
  {
    const rid = fr.identity.tracks.find((x) => x.observed && x.state === 'confirmed' && x.stablePhysicalSide === 'Right' && !fr.identity.multiPersonSuspected)?.trackId;
    const rh = fr.hands.find((h) => h.trackId === rid);
    puppetHand = rh ? { x: rh.userCenter.x, y: rh.userCenter.y, size: rh.size, ext: (rh.extension[1] + rh.extension[2] + rh.extension[3] + rh.extension[4]) / 4 } : null;
  }
  world.W = fr.input.width; world.H = fr.input.height;
  // v0.14 palm sticker: nothing on stage yet -> the first sticker in the tray comes to the palm
  const fs = fr.actions.find((a) => a.type === 'FOLLOW_START');
  if (fs && !world.inst.some((q) => q.expires === undefined)) {
    const first = firstTrayId();
    if (first) { world.add(first, Number(fs.payload?.x) || world.W / 2, Number(fs.payload?.y) || world.H / 2); worldDirty = true; }
  }
  if (!scanned && fr.hands.length) { scanned = true; juice.scan(performance.now()); }
  for (const we of world.step(now, fr.identity, fr.hands, fr.actions)) {
    if (we.name === 'slap') { const st = world.inst.find((q) => q.id === we.id); if (st) { juice.burst(st.x, st.y, performance.now()); shake($('stage')); } }
    addLog(`${fr.input.t.toFixed(0)}ms f${fr.input.frameId} STICKER ${we.name} #${we.id ?? '-'}${we.detail ? ' ' + we.detail : ''}`); worldDirty = true; }
  for (const e of fr.events) addLog(`${fr.input.t.toFixed(0)}ms f${fr.input.frameId}   event ${e.name}${e.detail ? ':' + e.detail : ''} #${e.trackId ?? 'both'}`);
  for (const s of fr.suppressed) addLog(`${fr.input.t.toFixed(0)}ms f${fr.input.frameId}   SUPPRESSED ${s.cause} #${s.trackId} reason=${s.reason}`);
  for (const t of fr.identity.tracks) if (t.reason.startsWith('switch') && t.observed) addLog(`${fr.input.t.toFixed(0)}ms f${fr.input.frameId} !! IDENTITY SWITCH #${t.trackId} -> ${t.stablePhysicalSide}`);
  // convention monitor: model label vs geometry, when both are strong
  for (const t of fr.identity.tracks) {
    if (!t.observed || !t.normalizedLabel || t.rawConfidence < 0.8 || Math.abs(t.geoScore) < 0.2) continue;
    conv.n++;
    if ((t.normalizedLabel === 'Left') === (t.geoScore > 0)) conv.agree++;
  }
  // calibration sampling
  if (calState.phase === 'left' || calState.phase === 'right') {
    const obs = fr.identity.tracks.filter((t) => t.observed);
    const s: CalSample = { hands: obs.length, rawLabel: obs[0]?.rawLabel ?? null, rawScore: obs[0]?.rawConfidence ?? 0, geo: obs[0]?.geoScore ?? 0 };
    if (obs.length) (calState.phase === 'left' ? calState.left : calState.right).push(s);
  }
}

// ------------------------------------------------------------------ render loop (decoupled from inference)
function draw() {
  world.step(performance.now(), null, [], []);
  laughFx.step(performance.now());
  puppet.step(performance.now(), running ? puppetHand : null);
  updateHud();
  render(ctx, running ? video : null, latest, latestUp, scene, { mirror, mode, showVideo, now: performance.now(), fps, inferMs: lastInfer, delegate, showHistory, studio: !document.body.classList.contains('lab'), slotName: soundName }, stickerSource, worldView);
  if (calState.phase !== 'idle') {
    const msg = calState.phase === 'countdown-left' ? `Get ready: LEFT hand only in ${Math.ceil((calState.until - performance.now()) / 1000)}`
      : calState.phase === 'left' ? `Hold ONLY your LEFT hand (${Math.ceil((calState.until - performance.now()) / 1000)}s)`
      : calState.phase === 'countdown-right' ? `Now: RIGHT hand only in ${Math.ceil((calState.until - performance.now()) / 1000)}`
      : `Hold ONLY your RIGHT hand (${Math.ceil((calState.until - performance.now()) / 1000)}s)`;
    ctx.fillStyle = 'rgba(0,0,0,.7)'; ctx.fillRect(0, canvas.height / 2 - 40, canvas.width, 70);
    ctx.fillStyle = '#fde68a'; ctx.font = 'bold 30px ui-sans-serif'; ctx.fillText(msg, 40, canvas.height / 2 + 6);
    stepCalibration();
  }
  if (session.active) {
    const c = session.caseById(session.active.caseId);
    ctx.fillStyle = 'rgba(220,38,38,.85)'; ctx.fillRect(canvas.width - 330, 8, 322, 28);
    ctx.fillStyle = '#fff'; ctx.font = 'bold 15px ui-sans-serif';
    ctx.fillText(`● REC ${c.id} trial ${session.active.trial}/${c.reps} · expect ${c.expected}`.slice(0, 44), canvas.width - 322, 27);
  }
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);

// ------------------------------------------------------------------ panels
function tracksTable(tracks: TrackSnapshot[]) {
  if (!tracks.length) return '<div class="mut">no tracks</div>';
  const cell = (t: TrackSnapshot) => {
    const f = t.features;
    const st = t.state === 'ambiguous' ? 'Amb' : t.state === 'confirmed' ? sideCls(t.stablePhysicalSide) : 'mut';
    return {
      'track': `<b>#${t.trackId}</b>`,
      'STABLE SIDE': `<span class="${sideCls(t.stablePhysicalSide)}" style="font-size:14px">${t.stablePhysicalSide}</span>`,
      'state': `<span class="${st}">${t.state}${t.observed ? '' : ' (history, not observed)'}</span>`,
      'identity conf': fx(t.identityConfidence),
      'raw model label': `${t.rawLabel ?? '<span class=bad>none</span>'} ${fx(t.rawConfidence)}`,
      'normalized label': t.normalizedLabel ?? '-',
      'geometry chirality (+L)': `${fx(t.geoScore)}${t.geoWorld !== null ? ' · world ' + fx(t.geoWorld) : ''}`,
      'evidence (+L) / agree': `${fx(t.evidence, 1)} / ${fx(t.agreement)}`,
      'view quality (palm ratio)': f ? `${fx(f.viewQuality)} (${fx(f.palmRatio)})${f.viewQuality < 0.2 ? ' <span class=Amb>edge-on: evidence paused</span>' : ''}${f.nearBorder ? ' <span class=Amb>at border</span>' : ''}` : '-',
      'retained side': t.retainedSide,
      'user pos px / size': `${t.screenPosition.x.toFixed(0)},${t.screenPosition.y.toFixed(0)} / ${t.size.toFixed(0)}`,
      'fingers T I M R P': f ? f.extension.map((e) => (e > 0.62 ? '▮' : e < 0.48 ? '▯' : '▪')).join(' ') : '-',
      'openness / roll': f ? `${fx(f.openness)} / ${(f.palmAngle * 57.3).toFixed(0)}°` : '-',
      'pinch dist I M R P': f ? f.pinchDist.map((d) => d.toFixed(2)).join(' ') : '-',
      'switches / frames': `${t.switches} / ${t.framesSeen}`,
      'last seen': `${(t.lastSeenAt / 1000).toFixed(2)} s`,
      'reason': esc(t.reason),
    } as Record<string, string>;
  };
  const cols = tracks.map(cell);
  const keys = Object.keys(cols[0]);
  return `<table>${keys.map((k) => `<tr><th>${k}</th>${cols.map((c) => `<td>${c[k]}</td>`).join('')}</tr>`).join('')}</table>`;
}

function panelHands() {
  const fr = latest;
  const hands = fr?.hands ?? [];
  const agree = conv.n ? conv.agree / conv.n : null;
  const warn = agree !== null && conv.n > 60 && agree < 0.4
    ? `<div class="warn">Model label and geometric chirality disagree in ${(100 - agree * 100).toFixed(0)}% of strong frames (n=${conv.n}). The label convention "${cfg.identity.labelConvention}" may be reversed for this setup, or the depth cue is unreliable. Run the uncalibrated Tier A test first, then Calibrate.</div>` : '';
  $('tab-hands').innerHTML = `
    <div class="card"><div class="big">Mode C: Mecam identity pipeline</div>
      <div class="mut">frame ${fr?.input.frameId ?? '-'} · ${fr ? fr.input.detections.length : 0} detections · pipeline ${fx(fr?.costMs, 2)} ms · association ${fr?.identity.ambiguousAssociation ? '<span class=Amb>AMBIGUOUS</span>' : 'ok'} ${fr?.identity.multiPersonSuspected ? '<span class=bad>MULTI-PERSON SUSPECTED: role commands suppressed</span>' : ''}</div>
      ${tracksTable(fr?.identity.tracks ?? [])}
      <div class="mut" style="margin-top:4px">label convention <b>${cfg.identity.labelConvention}</b> · geoSign ${cfg.identity.geoSign} · calibrated ${calibrated ? 'yes' : 'no'} · label↔geometry agreement ${agree === null ? '-' : (agree * 100).toFixed(0) + '%'} (n=${conv.n})</div>${warn}
    </div>
    <div class="card"><b>Mode A: raw MediaPipe</b> (index-aligned landmarks/handedness, no processing)
      <table><tr><th>index</th><th>categoryName</th><th>score</th><th>wrist (raw x,y)</th><th>world?</th></tr>${(fr?.input.detections ?? []).map((d) => `<tr><td>${d.index}</td><td class="${d.label ? sideCls(d.label) : 'bad'}">${d.label ?? 'MISSING'}</td><td>${fx(d.score)}</td><td>${fx(d.landmarks[0].x, 3)}, ${fx(d.landmarks[0].y, 3)}</td><td>${d.world ? 'yes' : 'no'}</td></tr>`).join('') || '<tr><td colspan=5 class=mut>-</td></tr>'}</table>
      <div class="mut">Raw label is shown as returned. Its meaning for an un-mirrored frame is NOT assumed here.</div></div>
    <div class="card"><b>Mode B: unmodified open-source-hands engine</b> (reference baseline, same frames)
      <table><tr><th>upstream id</th><th>handedness</th><th>user x</th></tr>${(latestUp ?? []).map((u) => `<tr><td>${u.id}</td><td class="${sideCls(u.handedness)}">${u.handedness}</td><td>${u.userX.toFixed(0)}</td></tr>`).join('') || '<tr><td colspan=3 class=mut>-</td></tr>'}</table></div>
    <div class="card"><b>Per-hand gesture state</b>
      <table><tr><th>track</th><th>pose</th><th>pinch</th><th>held</th><th>openness</th><th>C spread</th><th>speed hs/s</th></tr>${hands.map((h) => `<tr><td>#${h.trackId}</td><td>${h.pose}</td><td>${h.pinchFinger ?? '-'}</td><td>${h.pinchHeldMs.toFixed(0)}</td><td>${fx(h.openness)}</td><td>${fx(h.cSpread)}</td><td>${fx(h.speed, 1)}</td></tr>`).join('') || '<tr><td colspan=7 class=mut>-</td></tr>'}</table>
      <div class="mut">clap: ${fr?.clap.phase ?? '-'} · dist ${fx(fr?.clap.distance)} hs · closing ${fx(fr?.clap.closing, 1)} hs/s ${fr?.clap.lastReject ? '· last reject: ' + esc(fr.clap.lastReject) : ''} ${fr?.clap.active ? '· <b>role commands held</b>' : ''}</div></div>`;
}

let logFilter = '';
function panelEvents() {
  const el = $('tab-events');
  if (!el.dataset.init) {
    el.dataset.init = '1';
    el.innerHTML = `<div class="row"><input type="text" id="logFilter" placeholder="filter (e.g. ACTION, SUPPRESSED, SWITCH)"> <button id="btnClearLog">clear</button></div>
      <div class="mut">Mapping: Left (Pinch) thumb+index/middle/ring/pinky = slots 1-4, fist = slot 5; Left (Piano) bring fingertips down onto the 5 on-screen keys, several at once is fine. Right: open palm held still = the selected sticker follows your palm (closer = bigger); pinch on a sticker = grab, pinch on empty space = the selected sticker comes to your fingers, release while moving = throw; fast open hand through any sticker = slap; while holding a sticker, push the hand toward the camera = bigger, pull back = smaller; both hands in a V = slot 6. Mouse: click the list below the video to add, click a sticker to select, click empty space to deselect, drag to move, blue handles = width / height / size, Delete key = remove. Clap is off.</div>
      <div class="log" id="logBox"></div>`;
    $('logFilter').addEventListener('input', (e) => (logFilter = (e.target as HTMLInputElement).value));
    $('btnClearLog').onclick = () => (log.length = 0);
  }
  const lines = logFilter ? log.filter((l) => l.toLowerCase().includes(logFilter.toLowerCase())) : log;
  $('logBox').textContent = lines.slice(-200).reverse().join('\n');
}

// ------------------------------------------------------------------ guided QA
let qaCase = CASES[0].id;
function startTrial() {
  if (!running || !latest) { alert('Start the camera first.'); return; }
  session.start(qaCase, latest.input.frameId, latest.input.t, { mirror, labelConvention: cfg.identity.labelConvention, calibrated });
  renderQA(true);
}
function stopTrial() {
  const a = session.active;
  if (!a) return;
  const endF = latest?.input.frameId ?? a.startFrame;
  const frames = buffer.between(a.startFrame, endF);
  if (frames.length && frames[0].f > a.startFrame) addLog(`[qa] WARNING: ring buffer dropped frames at the start of trial ${a.caseId}#${a.trial}`);
  session.stop(endF, latest?.input.t ?? a.startT, frames, cfg.identity.labelConvention);
  renderQA(true);
}
const VERDICT_LABEL: Record<Verdict, string> = { 'NOT RUN': 'not judged', PASS: 'PASS', FAIL: 'FAIL', UNCERTAIN: 'UNCERTAIN' };

/** Short, human-readable reason for the automatic hint. */
function autoWhy(m: NonNullable<Trial['metrics']>): string {
  const r: string[] = [];
  if (m.wrong) r.push(`${m.wrong} wrong-side frames`);
  if (m.duplicateSideFrames) r.push(`${m.duplicateSideFrames} duplicate-side frames`);
  if (m.identitySwitches) r.push(`${m.identitySwitches} side switches`);
  if (m.roleMisroutes) r.push(`${m.roleMisroutes} misrouted actions`);
  if (m.actionsWhileUnresolved) r.push(`${m.actionsWhileUnresolved} actions while unresolved`);
  r.push(...m.notes);
  if (m.suspectFrames) r.push(`${m.suspectFrames} suspect frames (model+geometry disagreed with the side)`);
  if (m.unscoredHandFrames && m.truth !== 'manual') r.push(`${m.unscoredHandFrames} frames had no ground truth (not scored)`);
  return r.join('; ') || (m.autoVerdict === 'PASS' ? 'all scored frames correct' : '');
}

let markFlashUntil = 0;
function markFailure(note: string) {
  if (!latest) { alert('Start the camera first: a mark needs a live frame.'); return; }
  const tr = session.mark(latest.input.frameId, latest.input.t, note);
  if (!tr) { alert('No trial yet: start a trial first, then mark.'); return; }
  addLog(`[qa] failure marked at f${latest.input.frameId} (${tr.caseId}#${tr.trial})`);
  markFlashUntil = performance.now() + 1500;
  renderQA(true);
}

function lastFinishedTrial(): Trial | undefined {
  return [...session.trials].reverse().find((k) => k.endFrame !== null);
}

function setVerdict(t: Trial | undefined, v: Verdict) {
  if (!t) return;
  t.verdict = v;
  addLog(`[qa] ${t.caseId}#${t.trial} verdict ${v}`);
  renderQA(true);
}

function renderQA(force = false) {
  const el = $('tab-qa');
  if (!force && el.dataset.init && document.activeElement && el.contains(document.activeElement)) return;
  el.dataset.init = '1';
  const c = session.caseById(qaCase);
  const done = session.count(c.id);
  const opts = CASES.map((k) => `<option value="${k.id}" ${k.id === qaCase ? 'selected' : ''}>${k.id} · ${k.title} (${session.count(k.id)}/${k.reps})</option>`).join('');
  const cur = session.active ?? lastFinishedTrial();
  const curM = cur?.metrics;
  const trials = [...session.trials].reverse().slice(0, 80).map((t, ix) => {
    const m = t.metrics;
    const idx = session.trials.length - 1 - ix;
    return `<tr><td>${t.caseId}#${t.trial}</td><td title="${m ? esc(autoWhy(m)) : ''}">${t.endFrame === null ? '<b class=bad>REC</b>' : ''}${m ? `<span class="${m.autoVerdict === 'PASS' ? 'ok' : m.autoVerdict === 'FAIL' ? 'bad' : 'Amb'}">${m.autoVerdict}</span>` : ''}</td>
      <td>${m ? `${m.correct}/${m.wrong}/${m.unknown}` : '-'}</td><td>${m ? m.duplicateSideFrames + '/' + m.identitySwitches : '-'}</td><td>${m ? m.acquisitionMs.map((x) => x.toFixed(0)).join(',') || '-' : '-'}</td>
      <td><select data-verdict="${idx}">${(['NOT RUN', 'PASS', 'FAIL', 'UNCERTAIN'] as Verdict[]).map((v) => `<option value="${v}" ${t.verdict === v ? 'selected' : ''}>${VERDICT_LABEL[v]}</option>`).join('')}</select></td>
      <td><input type="text" data-notes="${idx}" value="${esc(t.notes)}" style="width:120px"></td><td>${t.marks.length}</td>
      <td class="mut" style="max-width:220px;font-size:11px">${m ? esc(autoWhy(m)) : ''}</td></tr>`;
  }).join('');
  el.innerHTML = `
    <div class="card">
      <div class="row"><select id="selCase">${opts}</select></div>
      <div class="big">${c.id}: ${esc(c.title)} <span class="pill">${done}/${c.reps}</span> <span class="pill">tier ${c.tier}</span></div>
      <div style="margin:6px 0">${esc(c.instruction)}</div>
      <div>Expected: <b>${esc(c.expected)}</b> ${c.mirror === 'toggled' ? `<span class="warn">toggle preview mirror first (now ${mirror ? 'ON' : 'OFF'})</span>` : ''}</div>
      ${c.tier === 'B' ? '<div class="warn">Tier B: only after Tier A passes, or if you explicitly want gesture testing now.</div>' : ''}
      ${(c.id === 'B04' || c.id === 'B05') && !cfg.clap.enabled ? '<div class="warn">Clap is OFF in this build (too many false/missed claps in sessions 1–2). Skip B04/B05, or turn on Config → clap → enabled to test it.</div>' : ''}
      <div class="row">
        <button class="primary" id="btnTrialStart" ${session.active ? 'disabled' : ''}>Start trial ${done + 1}</button>
        <button id="btnTrialStop" ${session.active ? '' : 'disabled'}>Stop trial</button>
        <button class="danger" id="btnMark">Mark failure now</button>
        <input type="text" id="markNote" placeholder="note attached to the failure mark only">
      </div>
      ${performance.now() < markFlashUntil ? `<div class="warn">✓ failure mark saved (${(cur?.marks.length ?? 0)} on ${cur?.caseId}#${cur?.trial})</div>` : ''}
      <div class="mut">Keyboard: <b>Space</b> start/stop · <b>F</b> mark failure · <b>P</b>/<b>X</b>/<b>U</b> judge last trial · <b>N</b> next case · <b>Esc</b> leave a text box so keys work again.</div>
    </div>
    ${cur ? `<div class="card" style="border-color:#3b82f6">
      <div class="big">${session.active ? 'Recording' : 'Last trial'}: ${cur.caseId}#${cur.trial} ${curM ? `<span class="${curM.autoVerdict === 'PASS' ? 'ok' : curM.autoVerdict === 'FAIL' ? 'bad' : 'Amb'}">auto ${curM.autoVerdict}</span>` : ''} · your verdict: <b>${VERDICT_LABEL[cur.verdict]}</b></div>
      ${curM ? `<div class="mut" style="margin:4px 0">auto reason: ${esc(autoWhy(curM))}</div>` : ''}
      <div class="row">
        <button id="vPass" style="background:#14532d">✓ PASS (P)</button>
        <button id="vFail" style="background:#7f1d1d">✗ FAIL (X)</button>
        <button id="vUnc">? UNCERTAIN (U)</button>
      </div>
      <textarea id="curNotes" rows="2" style="width:100%" placeholder="notes for ${cur.caseId}#${cur.trial} (saved as you type)">${esc(cur.notes)}</textarea>
    </div>` : ''}
    <div class="card"><b>Trials</b> <span class="mut">auto = hint computed from frames; your verdict decides. C/W/U = correct / wrong / unknown hand-frames; dup/sw = duplicate-side frames / side switches.</span>
      <table><tr><th>trial</th><th>auto</th><th>C/W/U</th><th>dup/sw</th><th>acq ms</th><th>your verdict</th><th>notes</th><th>marks</th><th>why (auto)</th></tr>${trials || '<tr><td colspan=9 class=mut>none yet</td></tr>'}</table>
      <div class="row">
        <label class="ck"><input type="checkbox" id="ckFull" ${fullRecord ? 'checked' : ''}> full-session diagnostic recording (every frame, replayable)</label>
      </div>
      <div class="row"><button id="btnExportJson">Export session JSON (replayable)</button><button id="btnExportCsv">Export CSV</button><button id="btnExportMd">Export Markdown</button><button class="danger" id="btnClearSession">Clear session</button></div>
      <div class="mut">Ring buffer: ${buffer.frames.length} frames held (${buffer.dropped} dropped). Exports contain landmarks + decisions, no camera images. Saved locally only.</div>
    </div>`;
  $('selCase').onchange = (e) => { qaCase = (e.target as HTMLSelectElement).value; (e.target as HTMLSelectElement).blur(); renderQA(true); };
  $('btnTrialStart').onclick = (e) => { (e.target as HTMLElement).blur(); startTrial(); };
  $('btnTrialStop').onclick = (e) => { (e.target as HTMLElement).blur(); stopTrial(); };
  $('btnMark').onclick = () => markFailure($<HTMLInputElement>('markNote').value);
  const vp = document.getElementById('vPass'), vf = document.getElementById('vFail'), vu = document.getElementById('vUnc');
  if (vp) vp.onclick = () => setVerdict(cur, 'PASS');
  if (vf) vf.onclick = () => setVerdict(cur, 'FAIL');
  if (vu) vu.onclick = () => setVerdict(cur, 'UNCERTAIN');
  const cn = document.getElementById('curNotes') as HTMLTextAreaElement | null;
  if (cn && cur) cn.oninput = () => { cur.notes = cn.value; };
  el.querySelectorAll<HTMLSelectElement>('select[data-verdict]').forEach((s) => (s.onchange = () => { session.trials[Number(s.dataset.verdict)].verdict = s.value as Verdict; s.blur(); }));
  el.querySelectorAll<HTMLInputElement>('input[data-notes]').forEach((s) => (s.oninput = () => { session.trials[Number(s.dataset.notes)].notes = s.value; }));
  $<HTMLInputElement>('ckFull').onchange = (e) => { const on = (e.target as HTMLInputElement).checked; fullRecord = on ? [] : null; try { localStorage.setItem(STORAGE_NS + 'fullRecord', on ? '1' : '0'); } catch { /* ignore */ } };
  $('btnExportJson').onclick = exportJson;
  $('btnExportCsv').onclick = () => download(`mecam-claude-qa-${session.id}.csv`, session.csv(), 'text/csv');
  $('btnExportMd').onclick = () => download(`mecam-claude-qa-${session.id}.md`, session.markdown(meta()), 'text/markdown');
  $('btnClearSession').onclick = () => { if (confirm('Clear all trials of this session? Export first if needed.')) { session.clear(); buffer.clear(); fullRecord = fullRecord ? [] : null; renderQA(true); } };
}

function meta() {
  return {
    app: 'mecam-claude', appVersion: APP_VERSION, commit: __BUILD_COMMIT__, buildTime: __BUILD_TIME__,
    tasksVision: TASKS_VISION_VERSION, model: MODEL_URL, assetManifest, delegate,
    browser: navigator.userAgent, platform: (navigator as any).userAgentData?.platform ?? navigator.platform,
    camera: cameraInfo ? { label: cameraInfo.label, width: cameraInfo.settings.width, height: cameraInfo.settings.height, frameRate: cameraInfo.settings.frameRate } : null,
    inputMirrored: false, previewMirror: mirror, labelConvention: cfg.identity.labelConvention, geoSign: cfg.identity.geoSign, calibrated,
    source: 'camera', exportedAt: new Date().toISOString(),
  };
}

function exportJson() {
  let frames: FrameRec[];
  let sampling: string;
  if (fullRecord) { frames = fullRecord; sampling = 'full-session'; }
  else {
    const keep = new Set<number>();
    for (const t of session.trials) for (const r of buffer.between(t.startFrame - 30, (t.endFrame ?? t.startFrame) + 30)) keep.add(r.f);
    frames = buffer.frames.filter((r) => keep.has(r.f));
    sampling = 'trial-windows±30 frames from ring buffer';
  }
  const body = { schema: 'mecam-claude-diagnostics/1', meta: meta(), config: cfg, sampling, bufferDropped: buffer.dropped, session: { id: session.id, trials: session.trials }, frames };
  download(`mecam-claude-session-${session.id}.json`, JSON.stringify(body), 'application/json');
}

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ------------------------------------------------------------------ calibration
function stepCalibration() {
  const now = performance.now();
  if (now < calState.until) return;
  if (calState.phase === 'countdown-left') { calState.phase = 'left'; calState.until = now + 3000; calState.left = []; }
  else if (calState.phase === 'left') { calState.phase = 'countdown-right'; calState.until = now + 2500; }
  else if (calState.phase === 'countdown-right') { calState.phase = 'right'; calState.until = now + 3000; calState.right = []; }
  else if (calState.phase === 'right') {
    calState.phase = 'idle';
    calState.result = calibrate(calState.left, calState.right);
    addLog(`[calibration] ${JSON.stringify(calState.result)}`);
    renderCal();
  }
}
function renderCal() {
  const r = calState.result;
  $('tab-cal').innerHTML = `<div class="card"><div class="big">Optional calibration</div>
    <p>Run the <b>uncalibrated</b> Tier A cases first. Calibration records 3 s of LEFT hand only, then 3 s of RIGHT hand only, and checks whether the model's raw labels and the geometric chirality are <i>consistent</i>. A mapping is applied only at the single normalization boundary, and only if it is stable. An inconsistent result means the root cause still needs investigation.</p>
    <div class="row"><button class="primary" id="btnCal" ${running ? '' : 'disabled'}>Start calibration</button><button id="btnCalReset">Reset to defaults (direct, geo +1)</button></div>
    <div>Current: labelConvention <b>${cfg.identity.labelConvention}</b>, geoSign <b>${cfg.identity.geoSign}</b>, calibrated <b>${calibrated ? 'yes' : 'no'}</b></div></div>
    ${r ? `<div class="card"><div class="big ${r.ok ? 'ok' : 'bad'}">${r.ok ? 'Calibration consistent' : 'Calibration FAILED'}</div>
      <pre class="log">${esc(JSON.stringify(r, null, 2))}</pre>
      <div class="row"><button id="btnCalApply" ${r.ok ? '' : 'disabled'}>Apply & save</button></div></div>` : ''}`;
  $('btnCal').onclick = () => { calState = { phase: 'countdown-left', until: performance.now() + 2500, left: [], right: [], result: null }; renderCal(); };
  $('btnCalReset').onclick = () => { cfg.identity.labelConvention = DEFAULT_CONFIG.identity.labelConvention; cfg.identity.geoSign = DEFAULT_CONFIG.identity.geoSign; calibrated = false; persistCal(); applyConfig(); renderCal(); };
  const ap = document.getElementById('btnCalApply');
  if (ap && r) ap.onclick = () => { if (r.labelConvention) cfg.identity.labelConvention = r.labelConvention; if (r.geoSign) cfg.identity.geoSign = r.geoSign; calibrated = true; persistCal(); applyConfig(); renderCal(); };
}
function persistCal() { try { localStorage.setItem(STORAGE_NS + 'calibrated', calibrated ? '1' : '0'); } catch { /* ignore */ } }

// ------------------------------------------------------------------ config editor
function applyConfig() {
  pipeline.setConfig(cfg);
  saveConfig(cfg);
  conv.agree = 0; conv.n = 0;
}
function renderCfg() {
  const sec = (name: 'identity' | 'gesture' | 'clap' | 'routing') => {
    const o = cfg[name] as unknown as Record<string, unknown>;
    return `<div class="card"><b>${name}</b><div class="cfg-grid">${Object.entries(o).map(([k, v]) => {
      if (typeof v === 'number') return `<label for="c-${name}-${k}">${k}</label><input id="c-${name}-${k}" data-sec="${name}" data-key="${k}" type="number" step="any" value="${v}">`;
      if (typeof v === 'boolean') return `<label>${k}</label><select data-sec="${name}" data-key="${k}" data-bool="1"><option ${v ? 'selected' : ''}>true</option><option ${!v ? 'selected' : ''}>false</option></select>`;
      if (k === 'labelConvention') return `<label>${k}</label><select data-sec="${name}" data-key="${k}"><option ${v === 'flip' ? 'selected' : ''}>flip</option><option ${v === 'direct' ? 'selected' : ''}>direct</option></select>`;
      return `<label>${k}</label><input data-sec="${name}" data-key="${k}" type="text" value="${esc(v)}" disabled>`;
    }).join('')}</div></div>`;
  };
  $('tab-cfg').innerHTML = `<div class="mut">All thresholds are provisional until measured with a real camera. Changes apply immediately and are saved locally (namespace "${STORAGE_NS}"). Tuning on holdout test data invalidates a fair comparison: record which config each trial used (exports include it).</div>
    <div class="row"><button id="btnCfgDefault">Reset defaults</button><button id="btnCfgExport">Export config</button><label class="ck">Import <input type="file" id="fileCfg" accept=".json"></label></div>
    ${sec('identity')}${sec('gesture')}${sec('clap')}${sec('routing')}`;
  $('tab-cfg').querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-sec]').forEach((el) => (el.onchange = () => {
    const s = cfg[el.dataset.sec as 'identity'] as unknown as Record<string, unknown>;
    const k = el.dataset.key!;
    if (el.dataset.bool) s[k] = el.value === 'true';
    else if (typeof s[k] === 'number') { const n = Number(el.value); if (Number.isFinite(n)) s[k] = k === 'geoSign' ? (n < 0 ? -1 : 1) : n; }
    else s[k] = el.value;
    applyConfig();
  }));
  $('btnCfgDefault').onclick = () => { cfg = cloneConfig(); calibrated = false; persistCal(); applyConfig(); renderCfg(); };
  $('btnCfgExport').onclick = () => download('mecam-claude-config.json', JSON.stringify({ appVersion: APP_VERSION, ...cfg }, null, 2), 'application/json');
  $<HTMLInputElement>('fileCfg').onchange = async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0]; if (!f) return;
    cfg = mergeConfig(JSON.parse(await f.text())); applyConfig(); renderCfg();
  };
}

// ------------------------------------------------------------------ replay
let replay: { frames: FrameRec[]; meta: any; trials: any[] } | null = null;
let replayPlaying = false;
function renderReplay(summary = '') {
  $('tab-replay').innerHTML = `<div class="card"><div class="big">Replay recorded raw detections</div>
    <p class="mut">Feeds the exact recorded MediaPipe outputs through the CURRENT pipeline config (deterministic). This evaluates identity/gesture logic on the same inputs; it is not a model-level test and not a new camera test.</p>
    <div class="row"><input type="file" id="fileReplay" accept=".json"><button id="btnReplayRun" ${replay ? '' : 'disabled'}>Evaluate</button><button id="btnReplayPlay" ${replay && !running ? '' : 'disabled'}>Play visually</button></div>
    ${replay ? `<div class="mut">${replay.frames.length} frames · recorded with ${esc(replay.meta?.commit)} convention ${esc(replay.meta?.labelConvention)} · ${replay.trials.length} trials</div>` : ''}
    <pre class="log">${esc(summary)}</pre></div>`;
  $<HTMLInputElement>('fileReplay').onchange = async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0]; if (!f) return;
    const j = JSON.parse(await f.text());
    replay = { frames: j.frames ?? [], meta: j.meta, trials: j.session?.trials ?? [] };
    renderReplay();
  };
  const run = document.getElementById('btnReplayRun');
  if (run) run.onclick = () => renderReplay(evaluateReplay());
  const play = document.getElementById('btnReplayPlay');
  if (play) play.onclick = playReplay;
}
function evaluateReplay(): string {
  if (!replay) return '';
  const p = new Pipeline(cloneConfig(cfg));
  const recs: FrameRec[] = [];
  for (const r of replay.frames) { const fr = p.process(toFrameInput(r)); if (fr) recs.push(toRecord(fr)); }
  const lines = [`replayed ${recs.length} frames with current config`];
  const sw = recs.reduce((m, r) => Math.max(m, ...r.tr.map((t) => t.sw), 0), 0);
  lines.push(`max per-track switches: ${sw}`);
  for (const t of replay.trials) {
    if (t.endFrame === null) continue;
    const frames = recs.filter((r) => r.f >= t.startFrame && r.f <= t.endFrame);
    const truth = CASES.find((c) => c.id === t.caseId)?.truth ?? 'manual';
    const m = computeTrialMetrics(frames, truth, cfg.identity.labelConvention);
    const old = t.metrics;
    lines.push(`${t.caseId}#${t.trial} human=${t.verdict} | replay auto=${m.autoVerdict} C/W/U=${m.correct}/${m.wrong}/${m.unknown} dup=${m.duplicateSideFrames} sw=${m.identitySwitches} | recorded auto=${old?.autoVerdict ?? '-'} C/W/U=${old ? `${old.correct}/${old.wrong}/${old.unknown}` : '-'}`);
  }
  return lines.join('\n');
}
async function playReplay() {
  if (!replay || running) return;
  replayPlaying = true;
  pipeline.reset(); upstream.reset(); scene.reset();
  canvas.width = replay.frames[0]?.w ?? 1280; canvas.height = replay.frames[0]?.h ?? 720;
  const t0 = performance.now(), r0 = replay.frames[0]?.t ?? 0;
  for (const r of replay.frames) {
    if (!replayPlaying) break;
    const wait = r.t - r0 - (performance.now() - t0);
    if (wait > 0) await new Promise((res) => setTimeout(res, wait));
    processFrame(toFrameInput(r), r.inferMs ?? 0, true);
  }
  replayPlaying = false;
  pipeline.reset();
}

// ------------------------------------------------------------------ pack (P2)
const SLOT_HINT: Record<number, string> = { 1: 'pinch: thumb+index · piano: pinky', 2: 'pinch: thumb+middle · piano: ring', 3: 'pinch: thumb+ring · piano: middle', 4: 'pinch: thumb+pinky · piano: index', 5: 'pinch: fist · piano: thumb', 6: 'cat paw: fist moving back and forth (either hand)' };
let packMsg = '';
const bgOpts = (() => { try { return { auto: true, tol: 40, ...JSON.parse(localStorage.getItem(STORAGE_NS + 'bgOpts') || '{}') } as { auto: boolean; tol: number }; } catch { return { auto: true, tol: 40 }; } })();
const saveBgOpts = () => { try { localStorage.setItem(STORAGE_NS + 'bgOpts', JSON.stringify(bgOpts)); } catch { /* ignore */ } };
async function saveUserPack(reload = true) {
  if (packUnread) throw new Error('storage could not be read');
  userPack.version++;
  await savePack(userPack);
  freshKeys = [];
  for (const k of deadKeys.splice(0)) await delBlob(k).catch(() => {});
  if (reload) await loadActivePack();
  renderPack();
  if (!document.body.classList.contains('lab')) renderStudioPanel();
}
function renderPack() {
  const u = userPack;
  const lab = document.body.classList.contains('lab');
  const hid = hiddenBuiltin();
  const baseThumbs = builtinAll.map((s) => `<figure style="${hid.has(s.id) ? 'opacity:.35' : ''}"><img src="${pack.thumbs.get(s.id) ?? s.url ?? ''}" alt=""><div>${esc(s.name).slice(0, 16)}${s.animated ? ' ▶' : ''}</div>
      ${hid.has(s.id) ? `<button data-unhide="${esc(s.id)}">恢复 restore</button>` : `<button data-hide="${esc(s.id)}" class="danger" title="delete this built-in sticker on this computer">删除 delete</button>`}</figure>`).join('');
  const stickers = u.stickers.map((s, i) => `<figure><img data-thumb="${esc(s.id)}" alt=""><div>${i + 1}. ${esc(s.name).slice(0, 18)}${s.animated ? ' ▶' : ''}</div>
      <button data-up="${i}" title="move up">↑</button><button data-dn="${i}" title="move down">↓</button><button data-rm="${i}" class="danger" title="remove">✕</button>
      ${s.animated ? '<div class="mut">animated</div>' : (s.origBlobKey ? `<button data-undo="${i}" title="put the original image back">undo cut-out</button>` : `<button data-cut="${i}" title="remove a white / plain background">remove bg 去白底</button>`) + `<button data-erase="${i}" title="click areas to make them transparent, e.g. white between the legs">eraser 擦除</button>`}</figure>`).join('');
  const opts = (sel?: string) => `<option value="">(none)</option>` + pack.stickers.map((s) => `<option value="${esc(s.id)}" ${s.id === sel ? 'selected' : ''}>${s.fromBase ? '★ ' : ''}${esc(s.name).slice(0, 24)}</option>`).join('');
  const rows = u.sounds.map((s) => {
    const dur = pack.durations.get(s.slot);
    const eff = pack.soundFor(s.slot);
    const src = s.blobKey ? esc(s.fileName ?? 'my file').slice(0, 26) : eff?.fromBase && eff.url ? `built-in: ${esc(eff.label).slice(0, 20)}` : 'test tone (no file)';
    return `<tr><td><b>${s.slot}</b><div class="mut">${SLOT_HINT[s.slot] ?? ''}</div></td>
      <td><input type="text" data-lab="${s.slot}" value="${esc(s.label)}" style="width:110px"><div class="mut">${src}${dur ? ` · ${dur.toFixed(2)} s${dur > LIMITS.audioWarnSec ? ' <span class=Amb>long</span>' : ''}` : ''}</div></td>
      <td><input type="file" accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac" data-snd="${s.slot}" style="width:150px"><br><button data-play="${s.slot}">▶ test</button> <button data-clr="${s.slot}">clear</button></td>
      <td>rate <input type="number" step="0.05" min="0.5" max="2" data-rate="${s.slot}" value="${s.rate}" style="width:58px"><br>gain <input type="number" step="0.1" min="0" max="1.5" data-gain="${s.slot}" value="${s.gain}" style="width:58px"></td>
      <td><select data-pair="${s.slot}">${opts(s.stickerId ?? eff?.stickerId)}</select></td></tr>`;
  }).join('');
  $('tab-pack').innerHTML = `<div class="card"><div class="big">Built-in stickers</div>
    <div class="thumbs">${baseThumbs}</div>
    <div class="mut">${pack.base.id === 'placeholder' ? 'Original placeholder stickers. Your own built-in set: see "Make my uploads the built-in set" below.' : '删除只在这台电脑上生效，随时可以恢复。Delete hides a built-in sticker on this computer; restore brings it back.'} My stickers below have their own ✕.</div>
    ${packMsg ? `<div class="warn">${esc(packMsg)}</div>` : ''}${pack.errors.length ? `<div class="warn">${pack.errors.map(esc).join('<br>')}</div>` : ''}</div>
  <div class="card"><div class="big">My stickers (your own uploads) <button id="btnClearMine" class="danger" style="float:right">Remove all my stickers</button></div>
    <div class="row"><input type="file" id="inImg" multiple accept="${IMAGE_TYPES.join(',')}"> <span class="mut">PNG / WebP / GIF / JPEG, ≤ ${LIMITS.imageBytes >> 20} MB each. Animated GIF / WebP / PNG play as they are.</span></div>
    <div class="row"><label class="ck"><input type="checkbox" id="ckAutoBg" ${bgOpts.auto ? 'checked' : ''}> remove a white / plain background on import (自动去白底)</label>
      tolerance <input type="range" id="rgTol" min="8" max="120" value="${bgOpts.tol}" style="width:120px"> <span class="mut" id="tolVal">${bgOpts.tol}</span>
      <span class="mut">raise it if a halo stays, lower it if parts of the character disappear; then "undo cut-out" + "remove bg" again</span></div>
    <div class="thumbs">${stickers || '<span class="mut">no images yet</span>'}</div></div>
  <div class="card"><div class="big">Sounds and the sticker that pops with each</div>
    <div class="mut">Each row is one sound "slot". Choose an audio file for a slot to replace its sound; the sticker on the right pops up at the hand when it plays. A slot without your file uses the built-in sound (or a test tone).</div>
    <table><tr><th>slot</th><th>label</th><th>file</th><th>rate / gain</th><th>pops sticker</th></tr>${rows}</table>
    <div class="mut">Short clips (0.3–2 s) work best. Audio ≤ ${LIMITS.audioBytes >> 20} MB. Changes are saved at once.</div></div>
  ${lab ? `<div class="card"><div class="big">Make my uploads the built-in set (lab)</div>
    <div class="mut">Downloads everything in "My stickers" and "Sounds" (after cut-out / erasing) as one .zip. Put the zip into the project folder and restart with the launcher: it becomes the built-in set of that local copy only. The repository's own pack (public/packs/default) is not touched.</div>
    <button id="btnZip" class="primary">Download pack (.zip)</button></div>` : ''}
  <div class="card labOnly"><div class="big">Rights (for your own record)</div>
    <div class="row">status <select id="selRights"><option value="original">original / made by me</option><option value="licensed">licensed (I have permission)</option><option value="personal-use-unverified">unverified: personal local use only, do not publish</option></select></div>
    <div class="row">source <input type="text" id="inSrc" value="${esc(u.rights.source)}" style="flex:1"></div>
    <div class="row">notes <input type="text" id="inNotes" value="${esc(u.rights.notes)}" style="flex:1"></div>
    <button id="btnExpPack">Export manifest (JSON, no media)</button></div>`;
  const el = $('tab-pack');
  // thumbnails
  (async () => {
    const rt = pack;
    for (const img of el.querySelectorAll<HTMLImageElement>('img[data-thumb]')) {
      const id = img.dataset.thumb!;
      const url = rt?.thumbs.get(id);
      if (url) { img.src = url; continue; }
      const s = u.stickers.find((x) => x.id === id);
      const b = s?.blobKey ? await getBlob(s.blobKey) : undefined;
      if (b) img.src = URL.createObjectURL(b);
    }
  })();
  $<HTMLSelectElement>('selRights').value = u.rights.status;
  // delete / restore a built-in sticker (on this computer)
  el.querySelectorAll<HTMLButtonElement>('[data-hide]').forEach((b) => (b.onclick = async () => {
    const id = b.dataset.hide!, h = hiddenBuiltin(); h.add(id); setHiddenBuiltin(h);
    for (let k = world.inst.length - 1; k >= 0; k--) if (world.inst[k].defId === id) world.remove(world.inst[k].id);
    worldDirty = true; packMsg = `Deleted built-in sticker: ${builtinAll.find((s) => s.id === id)?.name ?? id}`;
    await loadActivePack(); renderSheet();
  }));
  el.querySelectorAll<HTMLButtonElement>('[data-unhide]').forEach((b) => (b.onclick = async () => {
    const h = hiddenBuiltin(); h.delete(b.dataset.unhide!); setHiddenBuiltin(h); packMsg = ''; await loadActivePack(); renderSheet();
  }));
  const cm = $('btnClearMine');
  cm.onclick = async () => {
    if (cm.dataset.sure !== '1') { cm.dataset.sure = '1'; cm.textContent = 'Click again to remove them all'; setTimeout(() => { cm.dataset.sure = ''; cm.textContent = 'Remove all my stickers'; }, 3000); return; }
    for (const s of u.stickers) { if (s.blobKey) dropBlob(s.blobKey); if (s.origBlobKey) dropBlob(s.origBlobKey); }
    const gone = new Set(u.stickers.map((s) => s.id));
    u.stickers = [];
    for (const so of u.sounds) if (so.stickerId && gone.has(so.stickerId)) so.stickerId = undefined;
    packMsg = 'My stickers removed (sounds kept).';
    await saveUserPack();
  };
  const zb = document.getElementById('btnZip');
  if (zb) zb.onclick = async () => { zb.textContent = 'packing…'; const { zip: z } = await exportUserPackZip(userPack); const a = document.createElement('a'); a.href = URL.createObjectURL(z); a.download = `mecam-pack-${new Date().toISOString().slice(0, 10)}.zip`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); zb.textContent = 'Download pack (.zip)'; packMsg = 'Pack downloaded: move it into the project folder and restart the launcher.'; renderPack(); };
  $<HTMLInputElement>('inImg').onchange = async (e) => {
    const files = Array.from((e.target as HTMLInputElement).files ?? []);
    const bad: string[] = [];
    let added = 0, cut = 0;
    for (const f of files) {
      if (!IMAGE_TYPES.includes(f.type)) { bad.push(`${f.name}: not PNG/WebP/GIF/JPEG`); continue; }
      if (f.size > LIMITS.imageBytes) { bad.push(`${f.name}: larger than ${LIMITS.imageBytes >> 20} MB`); continue; }
      if (u.stickers.length >= LIMITS.maxStickers) { bad.push(`${f.name}: max ${LIMITS.maxStickers} stickers`); continue; }
      const key = newKey();
      await putFresh(key, f);
      const def: (typeof u.stickers)[number] = { id: 's' + key, name: f.name.replace(/\.[^.]+$/, ''), blobKey: key, mime: f.type, animated: await isAnimated(f) };
      // animated images go in as they are; still images lose a plain white / solid background if asked
      if (!def.animated && bgOpts.auto) {
        const r = await removeBackground(f, bgOpts.tol).catch(() => ({ reason: 'failed' } as { blob?: Blob; reason?: string }));
        if (r.blob) { const k2 = newKey(); await putFresh(k2, r.blob); def.origBlobKey = key; def.blobKey = k2; def.mime = 'image/png'; cut++; }
      }
      u.stickers.push(def);
      added++;
    }
    packMsg = `${added} image(s) added${cut ? `, background removed on ${cut}` : ''}.` + (bad.length ? ' Skipped: ' + bad.join('; ') : '');
    await saveUserPack(false);
    await loadActivePack();
  };
  $<HTMLInputElement>('ckAutoBg').onchange = (e) => { bgOpts.auto = (e.target as HTMLInputElement).checked; saveBgOpts(); };
  $<HTMLInputElement>('rgTol').oninput = (e) => { bgOpts.tol = Number((e.target as HTMLInputElement).value); $('tolVal').textContent = String(bgOpts.tol); saveBgOpts(); };
  el.querySelectorAll<HTMLButtonElement>('[data-cut]').forEach((b) => (b.onclick = async () => {
    const s = u.stickers[Number(b.dataset.cut)];
    const src = s?.blobKey ? await getBlob(s.blobKey) : undefined;
    if (!s || !src) return;
    b.disabled = true; b.textContent = 'working…';
    const r = await removeBackground(src, bgOpts.tol).catch((er) => ({ reason: (er as Error).message } as { blob?: Blob; reason?: string }));
    if (!r.blob) { packMsg = `${s.name}: not removed (${r.reason})`; renderPack(); return; }
    const k2 = newKey(); await putFresh(k2, r.blob);
    s.origBlobKey = s.blobKey; s.blobKey = k2; s.mime = 'image/png';
    packMsg = `${s.name}: background removed`;
    await saveUserPack(false); await loadActivePack();
  }));
  el.querySelectorAll<HTMLButtonElement>('[data-erase]').forEach((b) => (b.onclick = () => openEraser(u.stickers[Number(b.dataset.erase)])));
  el.querySelectorAll<HTMLButtonElement>('[data-undo]').forEach((b) => (b.onclick = async () => {
    const s = u.stickers[Number(b.dataset.undo)];
    if (!s?.origBlobKey) return;
    if (s.blobKey) dropBlob(s.blobKey);
    s.blobKey = s.origBlobKey; s.origBlobKey = undefined; s.mime = undefined;
    packMsg = `${s.name}: original restored`;
    await saveUserPack(false); await loadActivePack();
  }));
  const move = async (i: number, d: number) => { const j = i + d; if (j < 0 || j >= u.stickers.length) return; [u.stickers[i], u.stickers[j]] = [u.stickers[j], u.stickers[i]]; await saveUserPack(); };
  el.querySelectorAll<HTMLButtonElement>('[data-up]').forEach((b) => (b.onclick = () => move(Number(b.dataset.up), -1)));
  el.querySelectorAll<HTMLButtonElement>('[data-dn]').forEach((b) => (b.onclick = () => move(Number(b.dataset.dn), 1)));
  el.querySelectorAll<HTMLButtonElement>('[data-rm]').forEach((b) => (b.onclick = async () => {
    const [s] = u.stickers.splice(Number(b.dataset.rm), 1);
    if (s?.blobKey) dropBlob(s.blobKey);
    if (s?.origBlobKey) dropBlob(s.origBlobKey);
    for (const so of u.sounds) if (so.stickerId === s?.id) so.stickerId = undefined;
    await saveUserPack();
  }));
  const snd = (slot: number) => u.sounds.find((s) => s.slot === slot)!;
  el.querySelectorAll<HTMLInputElement>('[data-snd]').forEach((inp) => (inp.onchange = async () => {
    const f = inp.files?.[0]; const slot = Number(inp.dataset.snd);
    if (!f) return;
    if (!(f.type.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|aac|webm)$/i.test(f.name))) { packMsg = `${f.name}: not an audio file`; renderPack(); return; }
    if (f.size > LIMITS.audioBytes) { packMsg = `${f.name}: larger than ${LIMITS.audioBytes >> 20} MB`; renderPack(); return; }
    await audio.unlock();
    try { await audio.ctx!.decodeAudioData(await f.arrayBuffer()); } catch { packMsg = `${f.name}: this browser cannot decode it (try WAV or MP3)`; renderPack(); return; }
    const s = snd(slot);
    if (s.blobKey) dropBlob(s.blobKey);
    s.blobKey = newKey(); s.mime = f.type; s.fileName = f.name;
    if (!s.stickerId && u.stickers[slot - 1]) s.stickerId = u.stickers[slot - 1].id;
    if (/^slot \d$/.test(s.label)) s.label = f.name.replace(/\.[^.]+$/, '').slice(0, 24);
    await putFresh(s.blobKey, f);
    packMsg = `slot ${slot}: ${f.name} saved.`;
    await saveUserPack();
  }));
  el.querySelectorAll<HTMLButtonElement>('[data-clr]').forEach((b) => (b.onclick = async () => { const s = snd(Number(b.dataset.clr)); if (s.blobKey) dropBlob(s.blobKey); s.blobKey = undefined; s.fileName = undefined; await saveUserPack(); }));
  el.querySelectorAll<HTMLButtonElement>('[data-play]').forEach((b) => (b.onclick = async () => { await audio.unlock(); const slot = Number(b.dataset.play); const r = audio.play(slot); scene.apply({ type: 'PLAY_SOUND', t: 0, frameId: 0, source: 'gesture', side: 'Left', confidence: 1, payload: { slot }, cause: 'test-button' } as never, canvas.width, canvas.height, performance.now(), { x: canvas.width * 0.25, y: canvas.height * 0.6 }); addLog(`[pack] test slot ${slot} -> ${r}`); }));
  el.querySelectorAll<HTMLInputElement>('[data-lab]').forEach((i) => (i.onchange = () => { snd(Number(i.dataset.lab)).label = i.value.slice(0, 40); void saveUserPack(false); }));
  el.querySelectorAll<HTMLInputElement>('[data-rate]').forEach((i) => (i.onchange = () => { snd(Number(i.dataset.rate)).rate = Math.max(0.5, Math.min(2, Number(i.value) || 1)); void saveUserPack(); }));
  el.querySelectorAll<HTMLInputElement>('[data-gain]').forEach((i) => (i.onchange = () => { snd(Number(i.dataset.gain)).gain = Math.max(0, Math.min(1.5, Number(i.value) || 1)); void saveUserPack(); }));
  el.querySelectorAll<HTMLSelectElement>('[data-pair]').forEach((sel) => (sel.onchange = () => { snd(Number(sel.dataset.pair)).stickerId = sel.value || undefined; void saveUserPack(false); }));
  $<HTMLSelectElement>('selRights').onchange = (e) => { u.rights.status = (e.target as HTMLSelectElement).value as PackManifest['rights']['status']; void saveUserPack(false); };
  $<HTMLInputElement>('inSrc').onchange = (e) => { u.rights.source = (e.target as HTMLInputElement).value; void saveUserPack(false); };
  $<HTMLInputElement>('inNotes').onchange = (e) => { u.rights.notes = (e.target as HTMLInputElement).value; void saveUserPack(false); };
  $('btnExpPack').onclick = () => download(`mecam-pack-${u.id}-v${u.version}.json`, JSON.stringify(u, null, 2), 'application/json');
}

const deleteSticker = (s: PackManifest['stickers'][number]) => packEdit(() => deleteStickerNow(s.id));
async function deleteStickerNow(id: string) {
  const i = userPack.stickers.findIndex((q) => q.id === id), s = userPack.stickers[i];
  if (!s) return;
  userPack.stickers.splice(i, 1);
  for (let k = world.inst.length - 1; k >= 0; k--) if (world.inst[k].defId === s.id) world.remove(world.inst[k].id);
  if (s.blobKey) dropBlob(s.blobKey);
  if (s.origBlobKey) dropBlob(s.origBlobKey);
  for (const so of userPack.sounds) if (so.stickerId === s.id) so.stickerId = undefined;
  worldDirty = true;
  await saveUserPack();
  saveRecipe(s.id, null);
}
/**
 * v0.14 sticker editor, for built-in stickers and your own, stills and animations. Touch-ups are kept as a small
 * recipe (src/app/cutout.ts) applied when the sticker loads, so the original file is never changed and "Reset all"
 * always works. Animations get the magic eraser and the edge trim on every frame (a brush would hit the character
 * in frames where it moved).
 */
async function openCutEditor(id: string) {
  const def = pack.stickers.find((q) => q.id === id);
  if (!def) return;
  const mine = userPack.stickers.find((q) => q.id === id);
  const src = def.url ? await fetch(def.url).then((r) => (r.ok ? r.blob() : undefined)).catch(() => undefined) : def.blobKey ? await getBlob(def.blobKey) : undefined;
  if (!src) { toast(t('cutFail', { r: 'file missing' })); return; }
  const animated = !!def.animated;
  const { frames } = await decodeFrames(src, animated, 120);
  const W = frames[0].width, H = frames[0].height;
  const work = document.createElement('canvas'); work.width = W; work.height = H;
  const wg = work.getContext('2d', { willReadFrequently: true })!;
  const origOf = (k: number) => { wg.clearRect(0, 0, W, H); wg.drawImage(frames[k], 0, 0); return wg.getImageData(0, 0, W, H); };
  const old = pack.recipes[id];
  const rec: CutRecipe = old ? JSON.parse(JSON.stringify(old)) : { ops: [], fringe: 0 };
  const history: string[] = [];
  let frameK = 0, orig = origOf(0), mode: 'wand' | 'erase' | 'restore' = 'wand';
  let bgMode: 'dark' | 'light' | 'check' = 'dark';
  const groupsMine = [...new Set([...(userPack.groups ?? []).map((g) => g.name), ...userPack.stickers.map((q) => q.group).filter((g): g is string => !!g)])];
  const ov = document.createElement('div');
  ov.className = 'edOv';
  ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', t('editSticker'));
  ov.innerHTML = `<div class="card eraserCard">
    <div class="edCanvasWrap"><canvas id="erCv" class="bg-dark"></canvas>
      ${animated && frames.length > 1 ? `<label class="rng frameRng"><span id="erFrameN">${t('frameN', { n: 1 })}</span><input type="range" id="erFrame" min="0" max="${frames.length - 1}" value="0"></label>` : ''}</div>
    <div class="edSide">
      <h3>${t('editSticker')}</h3><div class="nm">${esc(def.name)}</div>
      <div class="foot"><button id="erCancel">${t('eraserCancel')}</button><button id="erSave" class="milkBtn">${t('eraserSave')}</button></div>
      <span class="seg" id="erMode"><button data-em="wand" class="on">${t('wand')}</button>${animated ? '' : `<button data-em="erase">${t('brush')}</button><button data-em="restore">${t('restoreBrush')}</button>`}</span>
      <p class="hint" id="erHint">${t('wandHint')}</p>
      <label class="rng" id="erTolBox">${t('eraserTol')}<input type="range" id="erTol" min="8" max="120" value="${bgOpts.tol}"></label>
      <label class="rng" id="erBrushBox" hidden>${t('brushSize')}<input type="range" id="erBrush" min="2" max="60" value="12"></label>
      <label class="rng">${t('fringe')} <span class="val" id="erFringeV">${rec.fringe}</span><input type="range" id="erFringe" min="0" max="5" step="1" value="${rec.fringe}"></label>
      <p class="hint">${animated ? t('animNote') : t('fringeHint')}</p>
      <div class="stack"><button id="erSpeck" aria-pressed="${!!rec.speck}">${t('despeckle')}</button><button id="erUndo">${t('eraserUndo')}</button><button id="erReset">${t('resetCut')}</button></div>
      <span class="seg small" id="erBg" aria-label="${t('previewBg')}"><button data-bg="dark" class="on">${t('bgDark')}</button><button data-bg="light">${t('bgLight')}</button><button data-bg="check">${t('bgCheck')}</button></span>
      ${mine ? `<label class="rng">${t('group')}<select id="erGroup"><option value="">${t('ungrouped')}</option>${groupsMine.map((g) => `<option${mine.group === g ? ' selected' : ''}>${esc(g)}</option>`).join('')}<option value="__new">${t('newGroup')}</option></select></label>
        <input id="erGroupNew" type="text" placeholder="${t('newGroupName')}" hidden maxlength="20">` : `<p class="hint">${t('builtinNote')}</p>`}
      ${mine?.origBlobKey ? `<button id="erOrig" class="plain">${t('undoUpload')}</button>` : ''}
      <div class="msg" id="erMsg" role="status"></div>
      <span class="grow"></span>
      <button id="erDel" class="plain danger">${mine ? t('deleteSticker') : t('hideBuiltin')}</button>
    </div></div>`;
  document.body.appendChild(ov);
  const q = <T extends HTMLElement>(sel: string) => ov.querySelector<T>(sel)!;
  const close = () => { ov.remove(); window.removeEventListener('keydown', onKey); };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); if ((e.metaKey || e.ctrlKey) && e.key === 'z') { e.preventDefault(); doUndo(); } };
  window.addEventListener('keydown', onKey);
  ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
  const cv = q<HTMLCanvasElement>('#erCv');
  cv.width = W; cv.height = H;
  const cg = cv.getContext('2d')!;
  let shown: ImageData = orig;
  const paint = () => {
    const im = new ImageData(new Uint8ClampedArray(orig.data), W, H);
    applyRecipe(im, orig, rec);
    shown = im;
    cg.clearRect(0, 0, W, H); cg.putImageData(im, 0, 0);
  };
  paint();
  const snap = () => { history.push(JSON.stringify(rec)); if (history.length > 40) history.shift(); };
  const doUndo = () => { const p = history.pop(); if (!p) return; Object.assign(rec, JSON.parse(p)); syncCtl(); paint(); };
  const syncCtl = () => { q<HTMLInputElement>('#erFringe').value = String(rec.fringe); q('#erFringeV').textContent = String(rec.fringe); q('#erSpeck').setAttribute('aria-pressed', String(!!rec.speck)); };
  ov.querySelectorAll<HTMLButtonElement>('#erMode button').forEach((b) => (b.onclick = () => {
    mode = b.dataset.em as typeof mode;
    ov.querySelectorAll('#erMode button').forEach((x) => x.classList.toggle('on', x === b));
    q('#erTolBox').hidden = mode !== 'wand';
    q('#erBrushBox').hidden = mode === 'wand';
    q('#erHint').textContent = t(mode === 'wand' ? 'wandHint' : mode === 'erase' ? 'brushHint' : 'restoreHint');
  }));
  ov.querySelectorAll<HTMLButtonElement>('#erBg button').forEach((b) => (b.onclick = () => {
    bgMode = b.dataset.bg as typeof bgMode;
    ov.querySelectorAll('#erBg button').forEach((x) => x.classList.toggle('on', x === b));
    cv.className = 'bg-' + bgMode;
  }));
  const fr = ov.querySelector<HTMLInputElement>('#erFrame');
  if (fr) fr.oninput = () => { frameK = Number(fr.value); orig = origOf(frameK); q('#erFrameN').textContent = t('frameN', { n: frameK + 1 }); paint(); };
  const fringeIn = q<HTMLInputElement>('#erFringe');
  fringeIn.onpointerdown = () => snap();
  fringeIn.onkeydown = () => snap();
  fringeIn.oninput = () => { rec.fringe = Number(fringeIn.value); q('#erFringeV').textContent = String(rec.fringe); paint(); };
  const at = (e: PointerEvent) => { const r = cv.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) }; };
  let stroke: Extract<CutOp, { k: 'erase' | 'restore' }> | null = null;
  cv.onpointerdown = (e) => {
    const p = at(e);
    if (mode === 'wand') {
      const px = Math.round(p.x * (W - 1)), py = Math.round(p.y * (H - 1)), i = (py * W + px) * 4;
      if (shown.data[i + 3] === 0) return; // already clear there
      snap();
      rec.ops.push({ k: 'wand', x: +p.x.toFixed(4), y: +p.y.toFixed(4), tol: Number(q<HTMLInputElement>('#erTol').value), rgb: [shown.data[i], shown.data[i + 1], shown.data[i + 2]] });
      paint(); return;
    }
    snap();
    stroke = { k: mode, pts: [+p.x.toFixed(4), +p.y.toFixed(4)], r: +(Number(q<HTMLInputElement>('#erBrush').value) / 640).toFixed(4) };
    rec.ops.push(stroke);
    cv.setPointerCapture(e.pointerId); paint();
  };
  cv.onpointermove = (e) => { if (!stroke) return; const p = at(e); stroke.pts.push(+p.x.toFixed(4), +p.y.toFixed(4)); paint(); };
  cv.onpointerup = cv.onpointercancel = () => { stroke = null; };
  q<HTMLButtonElement>('#erSpeck').onclick = () => { snap(); rec.speck = !rec.speck; syncCtl(); paint(); };
  q<HTMLButtonElement>('#erUndo').onclick = doUndo;
  q<HTMLButtonElement>('#erReset').onclick = () => { snap(); rec.ops = []; rec.fringe = 0; rec.speck = false; syncCtl(); paint(); };
  q<HTMLButtonElement>('#erCancel').onclick = close;
  const gsel = ov.querySelector<HTMLSelectElement>('#erGroup'), gnew = ov.querySelector<HTMLInputElement>('#erGroupNew');
  if (gsel && gnew) gsel.onchange = () => { gnew.hidden = gsel.value !== '__new'; if (!gnew.hidden) gnew.focus(); };
  const orig0 = ov.querySelector<HTMLButtonElement>('#erOrig');
  if (orig0 && mine) orig0.onclick = () => packEdit(async () => {
    const mine = userPack.stickers.find((q) => q.id === id);
    if (!mine?.origBlobKey) return;
    if (mine.blobKey) dropBlob(mine.blobKey);
    mine.blobKey = mine.origBlobKey; mine.origBlobKey = undefined; mine.mime = undefined;
    close(); await saveUserPack(false); await loadActivePack(); renderSheet(); toast(t('undoCut'));
  });
  q<HTMLButtonElement>('#erDel').onclick = async () => {
    close();
    if (mine) { await deleteSticker(mine); toast(t('del')); return; }
    const h = hiddenBuiltin(); h.add(id); setHiddenBuiltin(h);
    for (let k = world.inst.length - 1; k >= 0; k--) if (world.inst[k].defId === id) world.remove(world.inst[k].id);
    worldDirty = true; await loadActivePack(); renderSheet();
  };
  q<HTMLButtonElement>('#erSave').onclick = () => packEdit(async () => {
    const mine = userPack.stickers.find((q) => q.id === id);
    if (!saveRecipe(id, rec)) toast(t('storageFull'));
    if (mine && gsel) {
      let g = gsel.value === '__new' ? (gnew?.value.trim() ?? '') : gsel.value;
      if (g === '__new') g = '';
      mine.group = g || undefined;
      if (g && !(userPack.groups ?? []).some((x) => x.name === g)) userPack.groups = [...(userPack.groups ?? []), { id: g, name: g }];
      await saveUserPack(false);
    }
    close();
    await loadActivePack(); renderSheet();
    toast(t('cutSaved', { n: def.name }));
  });
  q<HTMLButtonElement>('#erSave').focus();
}
async function openEraser(s: PackManifest['stickers'][number] | undefined) { if (s) await openCutEditor(s.id); }

function setScheme(s: 'pinch' | 'flexion' | 'piano') {
  cfg.routing.leftScheme = s; saveConfig(cfg); pipeline.setConfig(cfg);
  $('segScheme').querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.classList.toggle('on', b.dataset.scheme === s));
  addLog(`[ui] left-hand scheme: ${s}`);
}
$('segScheme').querySelectorAll<HTMLButtonElement>('button').forEach((b) => (b.onclick = () => setScheme(b.dataset.scheme as 'pinch' | 'piano')));
$('segScheme').querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.classList.toggle('on', b.dataset.scheme === cfg.routing.leftScheme));
$('btnResetObj').onclick = () => { const s = world.active; if (s) { s.scale = 1; s.sx = 1; s.sy = 1; s.vx = s.vy = 0; worldDirty = true; } addLog('[ui] selected sticker size reset'); };

// ------------------------------------------------------------------ mouse on the stage: select, move, resize
{
  let drag: { mode: 'move' | 'corner' | 'x' | 'y'; id: number; ox: number; oy: number; d0: number; v0: number } | null = null;
  const toUser = (e: { clientX: number; clientY: number }) => {
    const r = canvas.getBoundingClientRect();
    const vx = ((e.clientX - r.left) / r.width) * canvas.width, vy = ((e.clientY - r.top) / r.height) * canvas.height;
    const k = world.W / canvas.width, ky = world.H / canvas.height;
    return { x: (mirror ? vx : canvas.width - vx) * k, y: vy * ky, px: (6 * canvas.width) / r.width };
  };
  // touch: dragging a sticker must not scroll the page; a touch next to the stickers still scrolls it
  canvas.addEventListener('touchstart', (e) => {
    const q = e.touches[0]; if (!q || e.touches.length > 1) return;
    const p = toUser(q);
    if (world.topAt(p.x, p.y)) e.preventDefault();
  }, { passive: false });
  canvas.addEventListener('pointerdown', (e) => {
    lastPointer = performance.now();
    const p = toUser(e);
    const a = world.active;
    if (a) {
      const { w, h } = world.box(a);
      for (let i = 0; i < HANDLE_POS.length; i++) {
        const [hx, hy] = HANDLE_POS[i];
        // handles are drawn in view space; user-space x is mirrored when the preview is not mirrored, symmetric anyway
        if (Math.abs(p.x - (a.x + hx * w)) <= p.px * 2 && Math.abs(p.y - (a.y + hy * h)) <= p.px * 2) {
          const mode = i < 4 ? 'corner' : i < 6 ? 'x' : 'y';
          const d0 = mode === 'corner' ? Math.hypot(p.x - a.x, p.y - a.y) : mode === 'x' ? Math.abs(p.x - a.x) : Math.abs(p.y - a.y);
          drag = { mode, id: a.id, ox: 0, oy: 0, d0: Math.max(4, d0), v0: mode === 'corner' ? a.scale : mode === 'x' ? a.sx : a.sy };
          canvas.setPointerCapture(e.pointerId);
          return;
        }
      }
    }
    const s = world.topAt(p.x, p.y);
    world.select(s?.id ?? null);
    if (s) { drag = { mode: 'move', id: s.id, ox: s.x - p.x, oy: s.y - p.y, d0: 1, v0: 1 }; s.vx = s.vy = 0; canvas.setPointerCapture(e.pointerId); }
  });
  canvas.addEventListener('pointermove', (e) => {
    lastPointer = performance.now();
    canvas.style.cursor = 'default';
    if (!drag) return;
    const s = world.inst.find((q) => q.id === drag!.id);
    if (!s) { drag = null; return; }
    const p = toUser(e);
    if (drag.mode === 'move') { s.x = p.x + drag.ox; s.y = p.y + drag.oy; s.vx = s.vy = 0; }
    else if (drag.mode === 'corner') s.scale = world.clampScale(drag.v0 * Math.hypot(p.x - s.x, p.y - s.y) / drag.d0);
    else if (drag.mode === 'x') s.sx = Math.max(0.3, Math.min(3, drag.v0 * Math.abs(p.x - s.x) / drag.d0));
    else s.sy = Math.max(0.3, Math.min(3, drag.v0 * Math.abs(p.y - s.y) / drag.d0));
    worldDirty = true;
  });
  const end = () => { drag = null; };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  window.addEventListener('keydown', (e) => {
    const tag = (document.activeElement as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && world.activeId != null) { world.remove(world.activeId); pipeline.router.endFollow(); worldDirty = true; renderLibrary(); e.preventDefault(); }
  });
}
packChain = loadActivePack().catch((e) => addLog(`[pack] load failed: ${(e as Error).message}`));

// ------------------------------------------------------------------ about
$('tab-about').innerHTML = `<div class="card"><div class="big">About this build</div>
  <p>Mecam Gesture Lab v${APP_VERSION}: the test and diagnostic tools behind the Mecam camera.</p>
  <ul><li>Inference: MediaPipe Tasks Vision ${TASKS_VISION_VERSION} HandLandmarker, on-device, self-hosted model and WASM. No uploads.</li>
  <li>Input is never mirrored; the "Mirror preview" button changes the display only.</li>
  <li>Identity: motion-based one-to-one association + decaying evidence from (1) model label, normalized once, and (2) 3D geometric chirality. Unknown instead of guesses.</li>
  <li>Built-in stickers and sounds: see packs/default/SOURCES.txt for where they come from. Your own images/sounds (Pack tab) stay in this browser only and are never uploaded or committed.</li>
  <li>Storage namespace: <code>${STORAGE_NS}</code> (browser storage of this address only).</li></ul></div>`;

// ------------------------------------------------------------------ wiring
async function refreshCameras() {
  const sel = $<HTMLSelectElement>('selCam');
  const cur = sel.value;
  const cams = await CameraManager.list();
  sel.innerHTML = `<option value="" data-i18n="defaultCam">${t('defaultCam')}</option>` + cams.map((c, i) => `<option value="${c.deviceId}">${esc(c.label || 'camera ' + (i + 1))}</option>`).join('');
  sel.value = cur;
}
$('btnStart').onclick = start;
$('selCam').onchange = () => { if (running || starting) { stop(); void start(); } };
$('btnStop').onclick = stop;
$('btnMirror').onclick = () => { mirror = !mirror; $('btnMirror').textContent = `Mirror preview: ${mirror ? 'ON' : 'OFF'}`; addLog(`[ui] preview mirror ${mirror ? 'ON' : 'OFF'} (display only)`); };
$('segMode').querySelectorAll<HTMLButtonElement>('button').forEach((b) => (b.onclick = () => {
  mode = b.dataset.mode as DiagMode;
  $('segMode').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
}));
$<HTMLInputElement>('ckVideo').onchange = (e) => (showVideo = (e.target as HTMLInputElement).checked);
$<HTMLInputElement>('ckHist').onchange = (e) => (showHistory = (e.target as HTMLInputElement).checked);
$<HTMLInputElement>('ckMute').onchange = (e) => { audio.muted = (e.target as HTMLInputElement).checked; audio.applyVolume(); };
$<HTMLInputElement>('rngVol').oninput = (e) => { audio.volume = Number((e.target as HTMLInputElement).value); audio.applyVolume(); };
$('selDelegate').onchange = () => { tracker.close(); tracker.info = null; if (running) { stop(); start(); } };
let activeTab = 'hands';
function selectTab(name: string) { $('tabs').querySelector<HTMLButtonElement>(`button[data-tab="${name}"]`)?.click(); }
// Studio (default, the simple app for users) vs Lab (all test / diagnostic tools): ?lab in the URL or the header button
function setUiMode(lab: boolean) {
  document.body.classList.toggle('lab', lab);
  document.body.classList.toggle('studio', !lab);
  try { localStorage.setItem(STORAGE_NS + 'uiMode', lab ? 'lab' : 'studio'); } catch { /* ignore */ }
  $('btnMode').textContent = lab ? t('backToStudio') : t('lab');
  document.querySelector('header h1')!.textContent = lab ? 'Mecam Gesture Lab' : 'Mecam';
  if (!lab) renderStudioPanel();
  renderLibrary();
  if (!lab && activeTab !== 'pack') selectTab('pack');
  if (activeTab === 'pack') renderPack();
}
$('btnMode').onclick = () => setUiMode(!document.body.classList.contains('lab'));
$('tabs').querySelectorAll<HTMLButtonElement>('button').forEach((b) => (b.onclick = () => {
  activeTab = b.dataset.tab!;
  $('tabs').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.id === 'tab-' + activeTab));
  if (activeTab === 'qa') renderQA(true);
  if (activeTab === 'cal') renderCal();
  if (activeTab === 'pack') renderPack();
  if (activeTab === 'cfg') renderCfg();
  if (activeTab === 'replay') renderReplay();
}));
document.addEventListener('keydown', (e) => {
  if (!isLab()) return; // QA shortcuts (Space, F, P, X, U, N) belong to the lab; in the player app Space must press buttons
  const tag = (e.target as HTMLElement).tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    if (e.key === 'Escape') (e.target as HTMLElement).blur();
    return;
  }
  if (e.code === 'Space') { e.preventDefault(); session.active ? stopTrial() : startTrial(); }
  if (e.key === 'f' || e.key === 'F') markFailure('key F');
  const v = ({ p: 'PASS', x: 'FAIL', u: 'UNCERTAIN' } as Record<string, Verdict>)[e.key.toLowerCase()];
  if (v) setVerdict(lastFinishedTrial(), v);
  if (e.key === 'n' || e.key === 'N') { const i = CASES.findIndex((c) => c.id === qaCase); qaCase = CASES[(i + 1) % CASES.length].id; renderQA(true); }
});
window.addEventListener('pagehide', () => { if (running || starting) stop(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (laugh.laughing) onLaughEnd(); laugh.reset(); audio.stopAll(); return; }
  if (!running) return;
  if (camera.stream?.getVideoTracks()[0]?.readyState !== 'live') { stop(); showError(t('errCamLost')); }
  else if (video.paused) void video.play().catch(() => {});
});
window.addEventListener('beforeunload', (e) => { if (session.trials.length) { e.preventDefault(); } });
setInterval(() => {
  if (activeTab === 'hands') panelHands();
  if (activeTab === 'events') panelEvents();
  if (activeTab === 'qa' && session.active) renderQA();
}, 150);
panelHands();
refreshCameras();
// expose minimal hooks for automated browser checks (no data leaves the page)
(window as any).__mecam = { puppetTest: (f: number) => { const h = { x: canvas.width * 0.62, y: canvas.height * 0.55, size: 150, ext: 1 }; puppet.show(puppetDefs()[f], f, h); puppetHand = h; }, face: () => ({ faceState, lastFace, level: laugh.state }), fxTest: (mode: 'burst' | 'orbit' | 'stop') => { const c = { x: canvas.width / 2, y: canvas.height * 0.42, size: 220 }; syncFxSize(); if (mode === 'burst') { laughFx.follow(c); laughFx.startBurst(c, performance.now()); } else if (mode === 'orbit') { laughFx.follow(c); laughFx.startOrbit(c, performance.now()); } else { laughFx.stopBurst(performance.now()); laughFx.stopOrbit(performance.now()); } }, get running() { return running; }, snapshot: () => latest?.identity.tracks.map((t) => ({ id: t.trackId, state: t.state, side: t.stablePhysicalSide, raw: t.rawLabel, geo: t.geoScore, observed: t.observed })) ?? [], frame: () => latest?.input.frameId ?? 0, get tracker() { return tracker.info; }, initModel: (d: 'GPU' | 'CPU') => tracker.init(d), version: APP_VERSION, world, pack, commit: __BUILD_COMMIT__, juiceTest: (k: 'slap' | 'egg' | 'scan') => { const st = world.inst[0]; if (k === 'slap' && st) { juice.burst(st.x, st.y, performance.now()); shake($('stage')); } if (k === 'egg') flipBoard($('stage'), t('eggBoard')); if (k === 'scan') juice.scan(performance.now()); } };

// ================================================================== Studio (the app users get)
let sheetTab: 'builtin' | 'mine' = 'builtin';

function toast(msg: string) {
  let el = document.getElementById('toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout((el as HTMLElement & { _t?: number })._t);
  (el as HTMLElement & { _t?: number })._t = window.setTimeout(() => el!.classList.remove('on'), 2200);
}
const padTimers = new Map<number, number>();
function flashPad(slot: number) {
  const p = document.querySelector(`.pad[data-slot="${slot}"]`);
  if (!p) return;
  p.classList.add('hit');
  p.classList.remove('bounce'); void (p as HTMLElement).offsetWidth; p.classList.add('bounce');
  clearTimeout(padTimers.get(slot));
  // lit long enough to see, then the colour drains back (CSS transition)
  padTimers.set(slot, window.setTimeout(() => p.classList.remove('hit'), 600));
}
/** what just played, top right of the picture */
function soundName(slot: number) { const s = pack.soundFor(slot); const l = s?.label ?? ''; return !l || /^(slot|T)\s?\d/i.test(l) ? `${t('testTone')} ${slot}` : l; }
function pushFeed(slot: number) {
  const scheme = cfg.routing.leftScheme === 'piano' ? 'piano' : 'pinch';
  pushFeedText(soundName(slot), t(PAD_GESTURE[scheme][slot]));
}
function pushFeedText(name: string, how: string) {
  const ol = document.getElementById('hudFeed'); if (!ol) return;
  const li = document.createElement('li');
  li.innerHTML = `<b>${esc(name)}</b><span>${esc(how)}</span>`;
  ol.prepend(li);
  [...ol.children].forEach((c, i) => { c.classList.toggle('old', i > 0); if (i > 2) c.remove(); });
  setTimeout(() => li.remove(), 2600);
}
/** live read-out on the picture: which hands are tracked, the face, the laugh level, fps */
let hudKey = '';
function updateHud() {
  if (!document.body.classList.contains('studio')) return;
  const tr = latest?.identity.tracks.filter((x) => x.observed && x.state === 'confirmed') ?? [];
  const L = running && tr.some((x) => x.stablePhysicalSide === 'Left'), R = running && tr.some((x) => x.stablePhysicalSide === 'Right');
  const F = running && faceOn && !!lastFace?.present;
  const lv = F ? laugh.state.level : 0;
  const key = `${L}${R}${F}${Math.round(lv * 20)}${Math.round(fps)}${faceOn}`;
  if (key === hudKey) return;
  hudKey = key;
  $('hudL').classList.toggle('on', L); $('hudR').classList.toggle('on', R); $('hudF').classList.toggle('on', F);
  $('hudMeter').style.display = faceOn ? '' : 'none';
  $('hudLaughBar').style.width = `${Math.round(lv * 100)}%`;
  $('hudMeter').classList.toggle('hot', lv >= 0.999);
  $('hudFps').textContent = running && fps ? `${Math.round(fps)} fps` : '';
}
function addToStage(defId: string, btn?: HTMLElement) {
  world.W = canvas.width; world.H = canvas.height;
  world.add(defId);
  worldDirty = true;
  if (btn) { btn.classList.remove('pop'); void btn.offsetWidth; btn.classList.add('pop'); }
  const c = document.querySelector('#lib .count');
  if (c) c.textContent = t('onStage', { n: world.inst.length });
}
/** pack edits run one after another: two at once (a zip and an image dropped together) overwrote each other's changes */
function packEdit(fn: () => Promise<void>): Promise<void> {
  const run = packChain.then(fn).catch(async (e) => {
    addLog(`[pack] ${(e as Error)?.message ?? e}`);
    toast(t((e as DOMException)?.name === 'QuotaExceededError' ? 'storageFull' : 'saveFailed'));
    deadKeys = [];
    for (const k of freshKeys.splice(0)) await delBlob(k).catch(() => {});
    await loadActivePack().catch(() => {}); renderSheet(); // back to what is really saved
  });
  packChain = run;
  return run;
}
const importImages = (files: File[]) => packEdit(() => importImagesNow(files));
const importPack = (f: File) => packEdit(() => importPackNow(f));
const setSoundFile = (slot: number, f: File) => packEdit(() => setSoundFileNow(slot, f));
async function importImagesNow(files: File[]) {
  const u = userPack;
  let added = 0, cut = 0;
  const bad: string[] = [];
  for (const f of files) {
    if (!IMAGE_TYPES.includes(f.type)) { bad.push(t('notImage', { f: f.name })); continue; }
    if (f.size > LIMITS.imageBytes) { bad.push(t('tooBig', { f: f.name, m: LIMITS.imageBytes >> 20 })); continue; }
    if (u.stickers.length >= LIMITS.maxStickers) { bad.push(t('trayFull', { n: LIMITS.maxStickers })); break; }
    const key = newKey();
    await putFresh(key, f);
    const def: (typeof u.stickers)[number] = { id: 's' + key, name: f.name.replace(/\.[^.]+$/, ''), blobKey: key, mime: f.type, animated: await isAnimated(f) };
    if (!def.animated && bgOpts.auto) {
      const r = await removeBackground(f, bgOpts.tol).catch(() => ({ reason: 'failed' } as { blob?: Blob; reason?: string }));
      if (r.blob) { const k2 = newKey(); await putFresh(k2, r.blob); def.origBlobKey = key; def.blobKey = k2; def.mime = 'image/png'; cut++; }
    }
    u.stickers.push(def);
    added++;
  }
  await saveUserPack(false);
  await loadActivePack();
  sheetTab = 'mine';
  renderSheet();
  toast(t('added', { n: added }) + (bad.length ? ` · ${bad.join(', ')}` : ''));
  void cut;
}
/** v0.13: a whole sticker pack (.zip: what "export" writes, the built-in pack format, or just a zip of images) */
async function importPackNow(f: File) {
  let p: ReturnType<typeof parsePackZip>;
  try { p = parsePackZip(await readZip(await f.arrayBuffer())); } catch { toast(t('badZip')); return; }
  if (!p.stickers.length && !p.sounds.length) { toast(t('badZip')); return; }
  const u = userPack, ids = new Map<string, string>();
  let s = 0, a = 0;
  for (const st of p.stickers) {
    if (u.stickers.length >= LIMITS.maxStickers) break;
    const blob = new Blob([st.data as Uint8Array<ArrayBuffer>], { type: st.mime });
    if (blob.size > LIMITS.imageBytes) continue;
    const key = newKey(); await putFresh(key, blob);
    u.stickers.push({ id: 's' + key, name: st.name, blobKey: key, mime: st.mime, animated: st.animated ?? await isAnimated(new File([blob], st.name, { type: st.mime })), group: st.group });
    if (st.id) ids.set(st.id, 's' + key);
    if (st.group && !(u.groups ?? []).some((g) => g.name === st.group)) u.groups = [...(u.groups ?? []), { id: st.group, name: st.group }];
    s++;
  }
  for (const so of p.sounds) {
    const blob = new Blob([so.data as Uint8Array<ArrayBuffer>], { type: so.mime });
    if (blob.size > LIMITS.audioBytes) continue;
    const cur = u.sounds.find((q) => q.slot === so.slot)!;
    if (cur.blobKey) dropBlob(cur.blobKey);
    const key = newKey(); await putFresh(key, blob);
    Object.assign(cur, { blobKey: key, mime: so.mime, fileName: so.fileName, label: so.label, customLabel: undefined, rate: so.rate, gain: so.gain, stickerId: (so.stickerId && ids.get(so.stickerId)) || cur.stickerId });
    a++;
  }
  await saveUserPack(false); await loadActivePack();
  sheetTab = 'mine'; renderSheet(); renderStudioPanel();
  toast(t('imported', { s, a }));
}
async function exportMine() {
  const { zip: blob, failed, still } = await exportUserPackZip(userPack);
  const d = new Date(), f = `mecam-my-stickers-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.zip`;
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = f; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast([t('exported', { f }), still.length ? t('exportStill', { n: still.join('、') }) : '', failed.length ? t('exportFailed', { n: failed.join('、') }) : ''].filter(Boolean).join(' · '));
}
async function setSoundFileNow(slot: number, f: File) {
  if (!(f.type.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|aac|webm)$/i.test(f.name))) { toast(t('notAudio', { f: f.name })); return; }
  if (f.size > LIMITS.audioBytes) { toast(t('tooBig', { f: f.name, m: LIMITS.audioBytes >> 20 })); return; }
  await audio.unlock();
  try { await audio.ctx!.decodeAudioData(await f.arrayBuffer()); } catch { toast(t('cantDecode', { f: f.name })); return; }
  const s = userPack.sounds.find((q) => q.slot === slot)!;
  if (s.blobKey) dropBlob(s.blobKey);
  s.blobKey = newKey(); s.mime = f.type; s.fileName = f.name;
  s.label = f.name.replace(/\.[^.]+$/, '').slice(0, 24);
  await putFresh(s.blobKey, f);
  await saveUserPack();
  renderStudioPanel();
  toast(t('soundSaved', { n: slot }));
}
function playSlot(slot: number) {
  void readyAudio().then(() => {
    audio.play(slot);
    flashPad(slot); pushFeed(slot);
    scene.apply({ type: 'PLAY_SOUND', t: 0, frameId: 0, source: 'gesture', side: 'Left', confidence: 1, payload: { slot }, cause: 'test-button' } as never, canvas.width, canvas.height, performance.now(), { x: canvas.width * 0.25, y: canvas.height * 0.6 });
  });
}

const IC = {"play": "<svg viewBox=\"0 0 24 24\"><path d=\"M7 5l12 7-12 7z\"/></svg>", "up": "<svg viewBox=\"0 0 24 24\"><path d=\"M12 16V4M7 9l5-5 5 5M5 20h14\"/></svg>", "reset": "<svg viewBox=\"0 0 24 24\"><path d=\"M3 12a9 9 0 1 0 3-6.7L3 8\"/><path d=\"M3 3v5h5\"/></svg>", "cam": "<svg viewBox=\"0 0 24 24\"><rect x=\"3\" y=\"6\" width=\"13\" height=\"12\" rx=\"2\"/><path d=\"M16 10l5-3v10l-5-3\"/></svg>", "stop": "<svg viewBox=\"0 0 24 24\"><rect x=\"6\" y=\"6\" width=\"12\" height=\"12\" rx=\"2\"/></svg>", "vol": "<svg viewBox=\"0 0 24 24\"><path d=\"M4 10v4h4l5 4V6L8 10z\"/><path d=\"M16.5 9a4 4 0 0 1 0 6\"/></svg>", "help": "<svg viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5v.01\"/></svg>", "hand": "<svg viewBox=\"0 0 24 24\"><path d=\"M8 13V5.5a1.5 1.5 0 0 1 3 0V11m0-6.5a1.5 1.5 0 0 1 3 0V11m0-4.5a1.5 1.5 0 0 1 3 0V14a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.7L3 15a1.5 1.5 0 0 1 2.4-1.8L8 16\"/></svg>", "pen": "<svg viewBox=\"0 0 24 24\"><path d=\"M4 20h4L19 9l-4-4L4 16z\"/><path d=\"M13.5 6.5l4 4\"/></svg>", "x": "<svg viewBox=\"0 0 24 24\"><path d=\"M6 6l12 12M18 6L6 18\"/></svg>", "plus": "<svg viewBox=\"0 0 24 24\"><path d=\"M12 5v14M5 12h14\"/></svg>", "swap": "<svg viewBox=\"0 0 24 24\"><path d=\"M4 9h13l-3-3M20 15H7l3 3\"/></svg>", "size": "<svg viewBox=\"0 0 24 24\"><path d=\"M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7\"/></svg>"} as Record<string, string>;
/** v0.14 sticker rows: built-in ones by the pack's groups , yours by the groups you give them */
function sheetRows(tab: 'builtin' | 'mine'): { name: string; items: (typeof pack.stickers)[number][]; ungrouped?: boolean }[] {
  if (tab === 'builtin') {
    const base = pack.stickers.filter((s) => s.fromBase);
    const gs = pack.base.groups ?? [];
    const rows: { name: string; items: (typeof pack.stickers)[number][]; ungrouped?: boolean }[] = gs.map((g) => ({ name: g.name, items: base.filter((s) => s.group === g.id) }));
    const rest = base.filter((s) => !gs.some((g) => g.id === s.group));
    if (rest.length) rows.push({ name: gs.length ? t('ungrouped') : '', items: rest });
    return rows.filter((r) => r.items.length);
  }
  const mine = pack.stickers.filter((s) => !s.fromBase);
  const names = [...new Set([...(userPack.groups ?? []).map((g) => g.name), ...mine.map((s) => s.group).filter((g): g is string => !!g)])];
  const rows: { name: string; items: (typeof pack.stickers)[number][]; ungrouped?: boolean }[] = names.map((n) => ({ name: n, items: mine.filter((s) => s.group === n) })).filter((r) => r.items.length);
  rows.push({ name: rows.length ? t('ungrouped') : '', items: mine.filter((s) => !s.group || !names.includes(s.group)), ungrouped: true });
  return rows;
}
/** the sticker the palm calls when nothing is on stage: the first one in the tray */
function firstTrayId(): string | undefined { return laughNamed(pack.stickers.filter((s) => !s.fromBase))[0] ?? sheetRows('builtin')[0]?.items[0]?.id ?? pack.stickers.find((s) => !s.fromBase)?.id; }
function renderSheet() {
  const el = $('lib');
  const base = pack.stickers.filter((s) => s.fromBase), mine = pack.stickers.filter((s) => !s.fromBase);
  const item = (s: (typeof pack.stickers)[number]) => `<div class="stkWrap"><button class="stk" data-add="${esc(s.id)}" title="${esc(s.name)}" aria-label="${esc(s.name)}">
      <img src="${pack.thumbs.get(s.id) ?? ''}" alt="" draggable="false">${s.animated ? `<span class="badge">${t('animated')}</span>` : ''}</button>
      <button class="stkEdit ico" data-edit="${esc(s.id)}" title="${t('edit')}" aria-label="${t('edit')} ${esc(s.name)}">${IC.pen}</button>
      ${s.fromBase ? `<button class="stkEdit ico left" data-hide="${esc(s.id)}" title="${t('delBuiltin')}" aria-label="${t('delBuiltin')}: ${esc(s.name)}">${IC.x}</button>` : ''}</div>`;
  const add = `<label class="addTile" title="${t('addTile')}">${IC.plus}<span>${t('addTile')}</span><input type="file" id="inImg2" multiple accept="${IMAGE_TYPES.join(',')}" aria-label="${t('addTile')}"></label>`;
  const rows = sheetRows(sheetTab);
  const body = rows.map((r) => `<div class="grpRow">${r.name ? `<h4>${esc(r.name)} <span class="n">${r.items.length}</span></h4>` : ''}<div class="sheet">${r.items.map(item).join('')}${r.ungrouped ? add : ''}${r.ungrouped && !mine.length ? `<p class="sheetEmpty">${t('mineEmpty')}</p>` : ''}</div></div>`).join('');
  el.innerHTML = `<div class="sheetBar">
      <h3>${t('stickers')}</h3>
      <span class="seg" role="tablist"><button role="tab" data-sheet="builtin" class="${sheetTab === 'builtin' ? 'on' : ''}" aria-selected="${sheetTab === 'builtin'}">${t('sheetBuiltin')}</button><button role="tab" data-sheet="mine" class="${sheetTab === 'mine' ? 'on' : ''}" aria-selected="${sheetTab === 'mine'}">${t('sheetMine')}${mine.length ? ` ${mine.length}` : ''}</button></span>
      <span class="grow"></span>
      ${sheetTab === 'builtin' && hiddenBuiltin().size ? `<button class="plain" id="btnUnhide">${t('restoreHidden', { n: hiddenBuiltin().size })}</button>` : ''}
      ${sheetTab === 'mine' ? `<label class="plain uploadBtn ico" title="${t('importPack')}"><button type="button" tabindex="-1" class="plain">${t('importPack')}</button><input type="file" id="inPackZip" accept=".zip,application/zip"></label>${mine.length || userPack.sounds.some((q) => q.blobKey) ? `<button class="plain" id="btnExportMine">${t('exportMine')}</button>` : ''}` : ''}
      <span class="count">${t('onStage', { n: world.inst.length })}</span>
      <button class="plain" id="btnDelSel2">${t('removeSelected')}</button>
      <button class="plain" id="btnClear2">${t('clearStage')}</button>
    </div>
    <div class="grpRows" id="grpRows">${body}${sheetTab === 'builtin' && !base.length ? `<p class="sheetEmpty">—</p>` : ''}</div>`;
  el.querySelectorAll<HTMLButtonElement>('[data-sheet]').forEach((b) => (b.onclick = () => { sheetTab = b.dataset.sheet as 'builtin' | 'mine'; renderSheet(); }));
  el.querySelectorAll<HTMLButtonElement>('[data-add]').forEach((b) => (b.onclick = () => addToStage(b.dataset.add!, b)));
  el.querySelectorAll<HTMLButtonElement>('[data-edit]').forEach((b) => (b.onclick = () => void openCutEditor(b.dataset.edit!)));
  const gr = el.querySelector<HTMLElement>('#grpRows'); if (gr) dockMagnify(gr);
  el.querySelectorAll<HTMLButtonElement>('[data-hide]').forEach((b) => (b.onclick = async () => {
    const id = b.dataset.hide!, h = hiddenBuiltin(); h.add(id); setHiddenBuiltin(h);
    for (let k = world.inst.length - 1; k >= 0; k--) if (world.inst[k].defId === id) world.remove(world.inst[k].id);
    worldDirty = true; await packEdit(async () => { await loadActivePack(); renderSheet(); });
  }));
  const ub = document.getElementById('btnUnhide');
  if (ub) ub.onclick = async () => { setHiddenBuiltin(new Set()); await packEdit(async () => { await loadActivePack(); renderSheet(); }); };
  const pz = document.getElementById('inPackZip') as HTMLInputElement | null;
  if (pz) pz.onchange = () => { const f = pz.files?.[0]; if (f) void importPack(f); };
  const xb = document.getElementById('btnExportMine');
  if (xb) xb.onclick = () => void exportMine().catch((e) => { addLog(`[pack] export: ${(e as Error).message}`); toast(t('saveFailed')); });
  const inp = document.getElementById('inImg2') as HTMLInputElement | null;
  if (inp) inp.onchange = (e) => { const fs = Array.from((e.target as HTMLInputElement).files ?? []); if (fs.length) void importImages(fs); };
  $('btnDelSel2').onclick = () => { if (world.activeId != null) { world.remove(world.activeId); pipeline.router.endFollow(); worldDirty = true; renderSheet(); } };
  $('btnClear2').onclick = () => { world.clear(); pipeline.router.endFollow(); worldDirty = true; renderSheet(); };
}
// drop images anywhere on the page (stage or tray) to add them as stickers
{
  let depth = 0;
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  window.addEventListener('dragenter', (e) => { if (!hasFiles(e) || !document.body.classList.contains('studio')) return; depth++; if (!(e.target as HTMLElement).closest?.('.pad')) document.body.classList.add('dropping'); });
  window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) document.body.classList.remove('dropping'); });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    depth = 0; document.body.classList.remove('dropping');
    if (!hasFiles(e) || !document.body.classList.contains('studio')) return;
    e.preventDefault();
    if ((e.target as HTMLElement).closest?.('.pad')) return; // pads handle their own audio drops
    const all = Array.from(e.dataTransfer!.files);
    for (const z of all.filter((f) => /\.zip$/i.test(f.name))) void importPack(z);
    const imgs = all.filter((f) => f.type.startsWith('image/'));
    if (imgs.length) void importImages(imgs);
  });
}

const PAD_GESTURE: Record<'pinch' | 'piano', Record<number, Parameters<typeof t>[0]>> = {
  pinch: { 1: 'gThumbIndex', 2: 'gThumbMiddle', 3: 'gThumbRing', 4: 'gThumbPinky', 5: 'gFistAny', 6: 'gDoubleV', 7: 'gLaughFace', 8: 'gLPose' },
  piano: { 1: 'gThumbIn', 2: 'gIndex', 3: 'gMiddle', 4: 'gRingPinky', 5: 'gFistAny', 6: 'gDoubleV', 7: 'gLaughFace', 8: 'gLPose' },
};
function renderHow() {
  const scheme = cfg.routing.leftScheme === 'piano' ? 'piano' : 'pinch';
  $('howBox').innerHTML = `<button class="plain close" id="howClose">${t('close')}</button>
    <h2 id="howH">${t('howTitle')}</h2><p class="howFree">${t('howFree')}</p><p>${t('howIntro')}</p>
    <h4>${t('howLeft')}</h4><ul><li>${t(scheme === 'piano' ? 'howLeftPiano' : 'howLeftPinch')}</li><li>${t('howPaw')}</li></ul>
    <h4>${t('howLaughH')}</h4><ul><li>${t('howLaugh')}</li></ul>
    <h4>${t('howRight')}</h4><ul><li>${t('howPuppet')}</li><li>${t('howGrab')}</li><li>${t('howCorner')}</li>${cfg.routing.twoHandSize ? `<li>${t('howTwoSize')}</li>` : ''}<li>${t('howSlap')}</li><li>${t('howWave')}</li></ul>
    <h4>${t('howMouseH')}</h4><ul><li>${t('howMouse')}</li></ul>
    <p class="howEgg">${t('howEgg')}</p>`;
  $('howClose').onclick = closeHow;
}
function openHow() { renderHow(); $('howModal').hidden = false; ($('howClose') as HTMLButtonElement).focus(); try { localStorage.setItem(STORAGE_NS + 'howSeen', '1'); } catch { /* ignore */ } }
function closeHow() { $('howModal').hidden = true; }
$('howModal').addEventListener('click', (e) => { if (e.target === $('howModal')) closeHow(); });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('howModal').hidden) closeHow(); });

/** v0.15: fold the sound panel away so the camera picture can be big */
function setSoundsHidden(on: boolean) {
  const aside = document.querySelector<HTMLElement>('main > aside');
  if (aside && !reduceMotion()) {
    if (on) {
      // slide out to the right first, then hand the width to the camera picture
      aside.classList.add('foldOut');
      setTimeout(() => { aside.classList.remove('foldOut'); document.body.classList.add('soundsHidden'); }, 200);
      try { localStorage.setItem(STORAGE_NS + 'soundsHidden', '1'); } catch { /* ignore */ }
      $('soundTab').focus();
      return;
    }
    aside.classList.remove('foldIn'); void aside.offsetWidth; aside.classList.add('foldIn');
    setTimeout(() => aside.classList.remove('foldIn'), 520);
  }
  document.body.classList.toggle('soundsHidden', on);
  try { localStorage.setItem(STORAGE_NS + 'soundsHidden', on ? '1' : '0'); } catch { /* ignore */ }
  if (!on) ($('btnFold') as HTMLButtonElement | null)?.focus(); else $('soundTab').focus();
}
$('soundTab').onclick = () => setSoundsHidden(false);
try { if (localStorage.getItem(STORAGE_NS + 'soundsHidden') === '1') document.body.classList.add('soundsHidden'); } catch { /* ignore */ }
function renderStudioPanel() {
  const el = $('studioPanel');
  el.classList.add('rail');
  const scheme = cfg.routing.leftScheme === 'piano' ? 'piano' : 'pinch';
  const pad = (slot: number) => {
    const u = userPack.sounds.find((q) => q.slot === slot);
    const eff = pack.soundFor(slot);
    const mine = !!u?.blobKey;
    const src = u?.customLabel ? esc(u.customLabel) : mine ? esc(u!.label) : eff?.fromBase && eff.url ? esc(eff.label) : `${t('testTone')} ${slot}`;
    return `<div class="pad${mine ? ' mine' : ''}" data-slot="${slot}">
        <button class="hitArea" data-pplay="${slot}" aria-label="${t('play')} ${slot}: ${t(PAD_GESTURE[scheme][slot])}">
          <span class="n">${slot}</span>
          <span><span class="g">${src}</span><span class="src">${t(PAD_GESTURE[scheme][slot])}</span></span></button>
        <span class="corner"><button class="ico" data-prename="${slot}" title="${t('renameSound')}" aria-label="${t('renameSound')} ${slot}">${IC.pen}</button>${mine ? `<button class="ico" data-prestore="${slot}" title="${t('restore')}" aria-label="${t('restore')} ${slot}">${IC.reset}</button>` : ''}
          <label class="uploadBtn" title="${t('change')}"><button tabindex="-1" type="button" class="ico">${IC.swap}</button><input type="file" data-psnd="${slot}" accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac" aria-label="${t('change')} ${slot}"></label></span>
        <span class="led"></span>
      </div>`;
  };
  const pads = `<h4>${t('padGroupPiano')}</h4>${[1, 2, 3, 4].map(pad).join('')}<h4>${t('padGroupMore')}</h4>${[5, 6].map(pad).join('')}<h4>${t('padGroupFace')}</h4>${[7, 8].map(pad).join('')}`;
  el.innerHTML = `<div class="head"><h3>${t('sounds')}</h3><span class="grow"></span><button class="plain ico foldBtn" id="btnFold" title="${t('foldSounds')}" aria-label="${t('foldSounds')}"><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button><span class="seg" aria-label="${t('leftHand')}"><button data-ps="pinch" class="${scheme === 'pinch' ? 'on' : ''}">${t('pinch')}</button><button data-ps="piano" class="${scheme === 'piano' ? 'on' : ''}">${t('piano')}</button></span></div>
    <div class="board">${pads}</div><p class="note">${t('padsNote')}</p>
    ${cfg.routing.rightPuppets ? `<div class="puppets"><h4>${t('puppetsH')}</h4><div class="prow">${puppetDefs().map((id, f) => `<div class="pp"><img src="${pack.thumbs.get(id) ?? ''}" alt=""><span>${t(FINGER_KEYS[f]).replace(/^右手|^Right /, '')}</span></div>`).join('')}</div><p class="note">${t('puppetsNote')}</p></div>` : ''}`;
  el.querySelectorAll<HTMLButtonElement>('[data-ps]').forEach((b) => (b.onclick = () => { setScheme(b.dataset.ps as 'pinch' | 'piano'); renderStudioPanel(); }));
  $('btnFold').onclick = () => setSoundsHidden(true);
  el.querySelectorAll<HTMLButtonElement>('[data-pplay]').forEach((b) => (b.onclick = () => playSlot(Number(b.dataset.pplay))));
  // v0.15: give any sound (built-in or yours) your own name; an empty name goes back to the original
  el.querySelectorAll<HTMLButtonElement>('[data-prename]').forEach((b) => (b.onclick = (ev) => {
    ev.stopPropagation();
    const slot = Number(b.dataset.prename);
    const pad = b.closest('.pad')!, g = pad.querySelector<HTMLElement>('.g')!;
    const inp = document.createElement('input');
    inp.className = 'padName'; inp.maxLength = 16; inp.value = g.textContent ?? ''; inp.setAttribute('aria-label', t('renameSound'));
    pad.appendChild(inp); inp.focus(); inp.select();
    let done = false;
    const finish = async (save: boolean) => {
      if (done) return; done = true;
      if (save) await packEdit(async () => { const u = userPack.sounds.find((x) => x.slot === slot)!; const v = inp.value.trim(); u.customLabel = v && v !== pack.base.sounds.find((x) => x.slot === slot)?.label ? v : undefined; await saveUserPack(false); });
      renderStudioPanel();
    };
    inp.onkeydown = (e) => { if (e.key === 'Enter') void finish(true); if (e.key === 'Escape') void finish(false); e.stopPropagation(); };
    inp.onblur = () => void finish(true);
  }));
  el.querySelectorAll<HTMLInputElement>('[data-psnd]').forEach((i) => (i.onchange = () => { const f = i.files?.[0]; if (f) void setSoundFile(Number(i.dataset.psnd), f); }));
  el.querySelectorAll<HTMLElement>('.pad').forEach((p) => {
    p.addEventListener('dragover', (e) => { e.preventDefault(); p.classList.add('dropOver'); });
    p.addEventListener('dragleave', () => p.classList.remove('dropOver'));
    p.addEventListener('drop', (e) => { e.preventDefault(); p.classList.remove('dropOver'); const f = e.dataTransfer?.files?.[0]; if (f) void setSoundFile(Number(p.dataset.slot), f); });
  });
  el.querySelectorAll<HTMLButtonElement>('[data-prestore]').forEach((b) => (b.onclick = () => packEdit(async () => {
    const s = userPack.sounds.find((q) => q.slot === Number(b.dataset.prestore))!;
    if (s.blobKey) dropBlob(s.blobKey);
    s.blobKey = undefined; s.fileName = undefined; s.label = `slot ${s.slot}`;
    await saveUserPack(); renderStudioPanel();
  })));
}
// control capsule on the stage mirrors the (hidden) lab controls
$('btnHelp').onclick = openHow;
$('sLab').onclick = () => { if (!__PLAYER__) setUiMode(true); };
$('sGo').onclick = () => (running || cameraOn ? $('btnStop') : $('btnStart')).click();
$('sReset').onclick = () => $('btnResetObj').click();
$('sFace').onclick = () => {
  faceOn = !faceOn;
  try { localStorage.setItem(STORAGE_NS + 'face', faceOn ? '1' : '0'); } catch { /* ignore */ }
  if (!faceOn) { if (laugh.laughing) onLaughEnd(); laugh.reset(); lastFace = null; } else if (running) void initFace();
  syncFaceBtn();
};
syncFaceBtn();
$<HTMLSelectElement>('sCam').onchange = (e) => { const v = (e.target as HTMLSelectElement).value; const l = $<HTMLSelectElement>('selCam'); l.value = v; l.dispatchEvent(new Event('change')); };
$('sMute').onclick = () => { const m = $<HTMLInputElement>('ckMute'); m.checked = !m.checked; m.dispatchEvent(new Event('change')); $('sMute').style.opacity = m.checked ? '.45' : '1'; };
$<HTMLInputElement>('sVol').oninput = (e) => { const r = $<HTMLInputElement>('rngVol'); r.value = (e.target as HTMLInputElement).value; r.dispatchEvent(new Event('input')); };
function syncStudioState() {
  const go = $('sGo');
  $<HTMLButtonElement>('sGo').disabled = starting && !cameraOn;
  document.title = isLab() ? 'Mecam Gesture Lab' : t('docTitle');
  go.innerHTML = starting && !cameraOn ? `${IC.cam}<span>${t('stateStarting')}</span>` : running || cameraOn ? `${IC.stop}<span>${t('stop')}</span>` : `${IC.cam}<span>${t('start')}</span>`;
  $('stateTxt').textContent = starting ? t(cameraOn ? 'loading' : 'stateAsking') : running ? t('stateLive') : t('stateIdle');
  const l = $<HTMLSelectElement>('selCam'), sc = $<HTMLSelectElement>('sCam');
  sc.innerHTML = l.innerHTML; sc.value = l.value;
}
setInterval(() => { if (document.body.classList.contains('studio')) { const want = starting ? 'starting' : running ? 'live' : 'idle'; if ($('sGo').dataset.st !== want) { $('sGo').dataset.st = want; syncStudioState(); } } }, 250);
document.querySelectorAll<HTMLButtonElement>('.langSeg button').forEach((b) => (b.onclick = () => setLang(b.dataset.lang as 'zh' | 'en')));
function syncLangButtons() { document.querySelectorAll<HTMLButtonElement>('.langSeg button').forEach((b) => { b.classList.toggle('on', b.dataset.lang === getLang()); b.setAttribute('aria-pressed', String(b.dataset.lang === getLang())); }); }
onLangChange(() => { syncLangButtons(); syncFaceBtn(); renderLibrary(); renderStudioPanel(); syncStudioState(); if (!$('howModal').hidden) renderHow(); $('btnMode').textContent = document.body.classList.contains('lab') ? t('backToStudio') : t('lab'); });
applyI18n();
syncLangButtons();

{
  let lab = false;
  try { lab = new URLSearchParams(location.search).has('lab') || localStorage.getItem(STORAGE_NS + 'uiMode') === 'lab'; } catch { /* ignore */ }
  // v0.15 player build: no developer tools at all
  if (__PLAYER__) { lab = false; document.getElementById('sLab')?.remove(); }
  setUiMode(lab);
  syncStudioState();
  try { if (!lab && localStorage.getItem(STORAGE_NS + 'howSeen') !== '1') openHow(); } catch { /* ignore */ }
}
