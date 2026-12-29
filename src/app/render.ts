/**
 * CanvasCompositor: video + diagnostics overlay + placeholder scene on ONE canvas (future recording
 * captures exactly this). Preview mirroring is applied ONLY here, when converting user space -> view.
 */
import { HAND_CONNECTIONS } from '../core/geometry';
import type { StickerWorld } from '../core/world';
import type { HandPuppet, LaughFx } from './fx';
import { jelly, reduceMotion, type Juice } from './juice';
import type { PipelineFrame } from '../core/pipeline';
import type { Action, PhysicalSide } from '../core/types';
import type { UpstreamHand } from '../core/upstreamBaseline';

export type DiagMode = 'A' | 'B' | 'C';

export const COLORS = { Left: '#3b82f6', Right: '#22c55e', Unknown: '#9ca3af', ambiguous: '#eab308', occluded: '#a78bfa' };

export interface StickerSource { count: number; image(i: number): (CanvasImageSource & { width: number; height: number }) | undefined; name(i: number): string; builtin: boolean; pairImage(slot: number): (CanvasImageSource & { width: number; height: number }) | undefined }

/** Companion-mode object: one sticker with separate selection, position, width, height and uniform scale. */
export class PlaceholderScene {
  sticker = 0;
  count = 4;
  x = 0.5; y = 0.35; // user space normalized
  scaleX = 1;
  scaleY = 1;
  scale = 1;
  avatar = false;
  pulses: { t: number; slot: number; x: number; y: number }[] = [];
  moving = false;
  apply(a: Action, W: number, H: number, now: number, handPos?: { x: number; y: number }) {
    const n = Math.max(1, this.count);
    switch (a.type) {
      case 'NEXT_STICKER': this.sticker = (this.sticker + 1) % n; break;
      case 'PREVIOUS_STICKER': this.sticker = (this.sticker + n - 1) % n; break;
      case 'MOVE_BEGIN': this.moving = true; break;
      case 'MOVE_END': this.moving = false; break;
      case 'MOVE': if (a.payload) { this.x = Number(a.payload.x) / W; this.y = Number(a.payload.y) / H; } break;
      case 'STRETCH_X': if (a.payload) this.scaleX = Number(a.payload.value); break;
      case 'STRETCH_Y': if (a.payload) this.scaleY = Number(a.payload.value); break;
      case 'SCALE': if (a.payload) this.scale = Number(a.payload.value); break;
      case 'TOGGLE_AVATAR': this.avatar = !this.avatar; break;
      case 'PLAY_SOUND': this.pulses.push({ t: now, slot: Number(a.payload?.slot ?? 0), x: handPos ? handPos.x / W : -1, y: handPos ? handPos.y / H : -1 }); break;
      default: break;
    }
  }
  resetTransform() { this.x = 0.5; this.y = 0.35; this.scaleX = 1; this.scaleY = 1; this.scale = 1; }
  reset() { this.sticker = 0; this.resetTransform(); this.avatar = false; this.pulses = []; this.moving = false; }
}

export interface RenderOpts { mirror: boolean; mode: DiagMode; showVideo: boolean; now: number; fps: number; inferMs: number; delegate: string; showHistory: boolean; /** simple user view: no skeletons, labels or HUD */ studio?: boolean; /** v0.8: name of the sound in a slot, shown where it was played */ slotName?: (slot: number) => string }

/** selection handles, as fractions of the box from its centre: 4 corners (overall size), 4 edges (width / height) */
export const HANDLE_POS: [number, number][] = [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5], [-0.5, 0], [0.5, 0], [0, -0.5], [0, 0.5]];
export interface WorldView { fx?: LaughFx; puppet?: HandPuppet; world: StickerWorld; frame: (defId: string, now: number) => (CanvasImageSource & { width: number; height: number }) | undefined; showSelection: boolean; hint?: () => string; /** v0.14: shown under a held sticker (push / pull to resize) */ grabHint?: () => string; /** v0.15: shown when a size got fixed by resting the hand */ lockHint?: () => string; /** v0.16 hit sparks, scan line */ juice?: Juice; /** v1.1: show the mouse resize squares */ mouseHandles?: () => boolean }

export function render(ctx: CanvasRenderingContext2D, video: HTMLVideoElement | null, fr: PipelineFrame | null, up: UpstreamHand[] | null, scene: PlaceholderScene, o: RenderOpts, pack?: StickerSource, wv?: WorldView) {
  const W = ctx.canvas.width, H = ctx.canvas.height;
  ctx.save();
  ctx.fillStyle = '#111';
  ctx.fillRect(0, 0, W, H);
  if (video && o.showVideo && video.videoWidth) {
    ctx.save();
    if (o.mirror) { ctx.translate(W, 0); ctx.scale(-1, 1); }
    ctx.drawImage(video, 0, 0, W, H);
    ctx.restore();
  }
  // raw px x -> view x
  const vx = (pxX: number) => (o.mirror ? W - pxX : pxX);
  // user-space x -> view x
  const ux2v = (ux: number) => (o.mirror ? ux : W - ux);

  if (fr && !o.studio) {
    const sx = W / fr.input.width, sy = H / fr.input.height;
    // skeletons per detection
    for (const d of fr.input.detections) {
      const tr = fr.identity.tracks.find((t) => t.detectionIndex === d.index && t.observed);
      let color = COLORS.Unknown, label = '';
      if (o.mode === 'A') {
        color = d.label ? (d.label === 'Left' ? COLORS.Left : COLORS.Right) : COLORS.Unknown;
        label = `A raw: ${d.label ?? 'none'} ${d.score.toFixed(2)} [i${d.index}]`;
      } else if (o.mode === 'B') {
        const cx = (1 - d.landmarks.reduce((s, p) => s + p.x, 0) / 21) * fr.input.width;
        const u = up?.reduce<UpstreamHand | null>((b, h) => (!b || Math.abs(h.userX - cx) < Math.abs(b.userX - cx) ? h : b), null);
        color = u ? (u.handedness === 'Left' ? COLORS.Left : COLORS.Right) : COLORS.Unknown;
        label = `B upstream: ${u ? u.handedness + ' #' + u.id : '-'}`;
      } else if (tr) {
        const side = tr.stablePhysicalSide as PhysicalSide;
        color = tr.state === 'ambiguous' ? COLORS.ambiguous : COLORS[side];
        label = `${side === 'Unknown' ? 'UNKNOWN' : side.toUpperCase()} #${tr.trackId} ${tr.state} ${(tr.identityConfidence * 100).toFixed(0)}%`;
      }
      ctx.lineWidth = 3;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      const P = d.landmarks.map((p) => ({ x: vx(p.x * fr.input.width) * sx, y: p.y * fr.input.height * sy }));
      ctx.beginPath();
      for (const [a, b] of HAND_CONNECTIONS) { ctx.moveTo(P[a].x, P[a].y); ctx.lineTo(P[b].x, P[b].y); }
      ctx.stroke();
      for (const p of P) { ctx.beginPath(); ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2); ctx.fill(); }
      const top = P.reduce((m, p) => (p.y < m.y ? p : m), P[0]);
      ctx.font = 'bold 16px ui-sans-serif, system-ui';
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(0,0,0,.65)';
      ctx.fillRect(top.x - tw / 2 - 6, top.y - 34, tw + 12, 24);
      ctx.fillStyle = color;
      ctx.fillText(label, top.x - tw / 2, top.y - 16);
    }
    // occluded history: dashed ring at last position, clearly NOT an observation
    if (o.mode === 'C' && o.showHistory) {
      for (const t of fr.identity.tracks) {
        if (t.observed || t.state === 'lost') continue;
        const x = ux2v(t.screenPosition.x) * sx, y = t.screenPosition.y * sy;
        ctx.setLineDash([6, 6]);
        ctx.strokeStyle = COLORS.occluded;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, (t.size * sx) / 2, 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = COLORS.occluded;
        ctx.font = '14px ui-sans-serif, system-ui';
        ctx.fillText(`#${t.trackId} occluded (was ${t.retainedSide}) - history only`, x - 90, y);
      }
    }
  }

  // stickers (v0.3): every sticker in the world, back to front, with its wobble; selection handles on the current one
  if (wv) {
    const wd = wv.world;
    const k = W / Math.max(1, wd.W), ky = H / Math.max(1, wd.H);
    const sorted = [...wd.inst].sort((p, q) => p.z - q.z);
    for (const st of sorted) {
      const { w: bw, h: bh } = wd.box(st);
      const w = bw * k, h = bh * ky;
      const cx = ux2v(st.x * k), cy = st.y * ky;
      const piv = st.pivot * h;
      // a rotation in user space appears mirrored when the preview is not mirrored
      const ang = o.mirror ? st.ang : -st.ang;
      ctx.save();
      ctx.translate(cx, cy + piv);
      ctx.rotate(ang);
      // v0.16 jelly landing: grows in with one soft overshoot, a shadow under it while it lands
      const age = st.bornT !== undefined ? o.now - st.bornT : 1e9;
      if (age < 650 && !reduceMotion()) {
        const m = Math.max(0.05, 0.25 + 0.75 * jelly(age));
        ctx.translate(0, -piv); ctx.scale(m, m); ctx.translate(0, piv);
        ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 28 * (1 - age / 650); ctx.shadowOffsetY = 10 * (1 - age / 650);
      }
      const img = wv.frame(st.defId, o.now);
      if (img && img.width) ctx.drawImage(img, -w / 2, -piv - h / 2, w, h);
      else { ctx.globalAlpha = 0.6; ctx.fillStyle = '#64748b'; ctx.fillRect(-w / 2, -piv - h / 2, w, h); ctx.globalAlpha = 1; }
      ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
      if (wd.isFollowing(st.id)) { ctx.strokeStyle = 'rgba(34,211,238,.9)'; ctx.lineWidth = 4; ctx.beginPath(); ctx.ellipse(0, -piv, w * 0.6, h * 0.6, 0, 0, Math.PI * 2); ctx.stroke(); }
      if (wd.isGrabbed(st.id)) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.setLineDash([8, 6]); ctx.strokeRect(-w / 2 - 4, -piv - h / 2 - 4, w + 8, h + 8); ctx.setLineDash([]); }
      ctx.restore();
    }
    // v0.9 size gesture feedback: a ring around the sticker, + growing / - shrinking / = holding, and its size
    const fb = wd.sizeFb;
    const fs = fb && !fb.locked && o.now - fb.t < 300 ? wd.inst.find((q) => q.id === fb.id) : undefined;
    if (fb && fs) {
      const { w: bw, h: bh } = wd.box(fs);
      const cx = ux2v(fs.x * k), cy = fs.y * ky, rr = Math.max(bw * k, bh * ky) * 0.56;
      ctx.strokeStyle = fb.dir ? '#F5C842' : 'rgba(238,239,233,.85)'; ctx.lineWidth = 4; ctx.setLineDash(fb.dir ? [] : [10, 8]);
      ctx.beginPath(); ctx.arc(cx, cy, rr, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
      const label = `${fb.dir > 0 ? '+' : fb.dir < 0 ? '−' : '='}  ${Math.round(fs.scale * 100)}%`;
      ctx.font = '700 24px -apple-system, "PingFang SC", system-ui, sans-serif'; ctx.textAlign = 'center';
      const tw = ctx.measureText(label).width, ty = Math.max(30, cy - rr - 16);
      ctx.fillStyle = 'rgba(20,21,23,.8)'; ctx.beginPath(); ctx.roundRect(cx - tw / 2 - 14, ty - 26, tw + 28, 36, 10); ctx.fill();
      ctx.fillStyle = fb.dir ? '#F5C842' : '#EEEFE9'; ctx.fillText(label, cx, ty); ctx.textAlign = 'left';
    }
    // v0.15: the size just got fixed (the hand rested 3 s)
    const lk = fb && fb.locked && o.now - fb.t < 1600 ? wd.inst.find((q) => q.id === fb.id) : undefined;
    if (lk && wv.lockHint) {
      const { w: bw, h: bh } = wd.box(lk);
      const cx = ux2v(lk.x * k), cy = lk.y * ky, rr0 = Math.max(bw * k, bh * ky) * 0.56;
      // v0.16: the ring draws itself round and closes in on the sticker
      const lp = Math.min(1, (o.now - fb!.t) / 420), ease = 1 - (1 - lp) ** 3;
      const rr = rr0 * (1.3 - 0.3 * ease);
      ctx.strokeStyle = '#8FD694'; ctx.lineWidth = 4 + 3 * (1 - ease); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(cx, cy, rr, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ease); ctx.stroke(); ctx.lineCap = 'butt';
      const label = `✓ ${wv.lockHint()}  ${Math.round(lk.scale * 100)}%`;
      ctx.font = '700 22px -apple-system, "PingFang SC", system-ui, sans-serif'; ctx.textAlign = 'center';
      const tw = ctx.measureText(label).width, ty = Math.max(30, cy - rr - 16);
      ctx.fillStyle = 'rgba(20,21,23,.82)'; ctx.beginPath(); ctx.roundRect(cx - tw / 2 - 14, ty - 26, tw + 28, 36, 10); ctx.fill();
      ctx.fillStyle = '#8FD694'; ctx.fillText(label, cx, ty); ctx.textAlign = 'left';
    }
    // v0.14: a held sticker says how to resize it (until the size starts changing)
    if (wv.grabHint && !fs && !lk) {
      const held = wd.inst.find((q) => wd.isGrabbed(q.id));
      if (held) {
        const { h: bh } = wd.box(held);
        const label = wd.sizeLocked(held.id) && wv.lockHint ? wv.lockHint() : wv.grabHint();
        ctx.font = '600 17px -apple-system, "PingFang SC", system-ui, sans-serif'; ctx.textAlign = 'center';
        const tw = ctx.measureText(label).width, cx = ux2v(held.x * k), ty = Math.min(H - 14, held.y * ky + (bh * ky) / 2 + 30);
        ctx.fillStyle = 'rgba(20,21,23,.72)'; ctx.beginPath(); ctx.roundRect(cx - tw / 2 - 12, ty - 21, tw + 24, 30, 9); ctx.fill();
        ctx.fillStyle = '#EEEFE9'; ctx.fillText(label, cx, ty); ctx.textAlign = 'left';
      }
    }
    wv.juice?.draw(ctx, o.now, (x, y) => [ux2v(x * k), y * ky], k);
    // v0.9 laugh effects: on top of the stickers
    if (wv.fx?.busy) {
      for (const p of wv.fx.parts) {
        const img = wv.frame(p.def, o.now);
        if (!img || !img.width) continue;
        const { alpha, k: pk } = wv.fx.look(p, o.now);
        const b = (p.px ?? wd.cfg.baseSize * p.scale) * pk;
        const ar = img.width / Math.max(1, img.height);
        const w = (ar >= 1 ? b : b * ar) * k, h = (ar >= 1 ? b / ar : b) * ky;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(ux2v(p.x * k), p.y * ky);
        ctx.rotate(o.mirror ? p.ang : -p.ang);
        ctx.drawImage(img, -w / 2, -h / 2, w, h);
        ctx.restore();
      }
    }
    // v0.10 right-hand puppet: drawn last, over the hand
    const pp = wv.puppet;
    if (pp?.def && pp.s > 2) {
      const img = wv.frame(pp.def, o.now);
      if (img && img.width) {
        const ar = img.width / Math.max(1, img.height);
        const w0 = (ar >= 1 ? pp.s : pp.s * ar) * k, h0 = (ar >= 1 ? pp.s / ar : pp.s) * ky;
        ctx.save();
        ctx.translate(ux2v(pp.x * k), pp.y * ky + h0 / 2); // hinge at the bottom (the wrist), like a puppet
        ctx.rotate(o.mirror ? pp.ang : -pp.ang);
        ctx.scale(1 + pp.sq, 1 - pp.sq);
        ctx.drawImage(img, -w0 / 2, -h0, w0, h0);
        ctx.restore();
      }
    }
    const act = wd.active;
    if (act && wv.showSelection) {
      const { w: bw, h: bh } = wd.box(act);
      const w = bw * k, h = bh * ky, cx = ux2v(act.x * k), cy = act.y * ky;
      ctx.strokeStyle = 'rgba(238,239,233,.85)'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]);
      ctx.strokeRect(cx - w / 2, cy - h / 2, w, h); ctx.setLineDash([]);
      if (o.studio) {
        // v0.11: four big corner handles to pinch (kept inside the frame); pinch one and pull out / in to resize
        // (v0.14: off by default, the size follows the held sticker's distance instead)
        for (const c of wd.cfg.cornerResize ? wd.cornerHandles(act) : []) {
          const hx = ux2v(c.x * k), hy = c.y * ky;
          ctx.fillStyle = 'rgba(20,21,23,.55)'; ctx.beginPath(); ctx.arc(hx, hy, 20, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = '#F5C842'; ctx.beginPath(); ctx.arc(hx, hy, 11, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = '#18191A'; ctx.beginPath(); ctx.arc(hx, hy, 4, 0, Math.PI * 2); ctx.fill();
        }
      }
      if (!o.studio || wv.mouseHandles?.()) {
        ctx.fillStyle = '#F5C842';
        for (const [hx, hy] of HANDLE_POS) ctx.fillRect(cx + hx * w - 6, cy + hy * h - 6, 12, 12);
      }
    }
    if (!wd.inst.length && video) {
      const msg = wv.hint ? wv.hint() : 'Click a sticker in the list below to add it';
      ctx.font = '600 20px -apple-system, "PingFang SC", system-ui, sans-serif'; ctx.textAlign = 'center';
      const tw = ctx.measureText(msg).width;
      ctx.fillStyle = 'rgba(18,20,25,.72)'; ctx.beginPath(); ctx.roundRect(W / 2 - tw / 2 - 20, H - 150, tw + 40, 42, 12); ctx.fill();
      ctx.fillStyle = '#ECEEF2';
      ctx.fillText(msg, W / 2, H - 122);
      ctx.textAlign = 'left';
    }
  }
  if (scene.avatar) {
    ctx.strokeStyle = '#f0abfc'; ctx.lineWidth = 8;
    ctx.beginPath(); ctx.arc(W / 2, H * 0.28, H * 0.16, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#f0abfc'; ctx.font = 'bold 18px ui-sans-serif, system-ui';
    ctx.fillText('AVATAR ON (placeholder, no face tracking in P1)', W / 2 - 200, H * 0.28 + H * 0.16 + 28);
  }
  // sound feedback: the sticker paired with the slot pops up at the left hand (else a ring, bottom-left)
  scene.pulses = scene.pulses.filter((p) => o.now - p.t < 900);
  for (const p of scene.pulses) {
    const k = (o.now - p.t) / 900;
    const pim = pack?.pairImage(p.slot);
    if (pim && p.x >= 0) {
      const s0 = 110 * (0.6 + 0.5 * Math.min(1, k * 3));
      const ar = pim.width / Math.max(1, pim.height);
      const pw = ar >= 1 ? s0 : s0 * ar, ph = ar >= 1 ? s0 / ar : s0;
      const cx = ux2v(p.x * W), cy = p.y * H - 90 - k * 60;
      ctx.globalAlpha = 1 - k * k;
      ctx.drawImage(pim, cx - pw / 2, cy - ph / 2, pw, ph);
      ctx.globalAlpha = 1;
      continue;
    }
    if (p.x >= 0) {
      // at the finger / hand that played it: a yellow ring and the sound's name rising from it
      const cx = ux2v(p.x * W), cy = p.y * H, a = 1 - k;
      // v0.16: three rings going out like a sound wave from the finger that played it
      for (let i = 0; i < 3; i++) {
        const q = k * 1.25 - i * 0.16;
        if (q <= 0 || q >= 1) continue;
        const e = 1 - (1 - q) ** 2;
        ctx.strokeStyle = `rgba(245,200,66,${(1 - q) * (1 - i * 0.22)})`; ctx.lineWidth = 6 * (1 - q) + 1.5;
        ctx.beginPath(); ctx.arc(cx, cy, 14 + e * (70 - i * 8), 0, Math.PI * 2); ctx.stroke();
      }
      ctx.fillStyle = `rgba(245,200,66,${a * 0.9})`;
      ctx.beginPath(); ctx.arc(cx, cy, 7 * (1 - k * 0.6), 0, Math.PI * 2); ctx.fill();
      const name = o.slotName?.(p.slot);
      if (name) {
        ctx.font = '700 22px -apple-system, "PingFang SC", system-ui, sans-serif'; ctx.textAlign = 'center';
        const ty = cy - 46 - k * 40, tw = ctx.measureText(name).width;
        ctx.globalAlpha = Math.min(1, a * 1.6);
        ctx.fillStyle = 'rgba(20,21,23,.78)'; ctx.beginPath(); ctx.roundRect(cx - tw / 2 - 12, ty - 22, tw + 24, 32, 9); ctx.fill();
        ctx.fillStyle = '#F5C842'; ctx.fillText(name, cx, ty + 1);
        ctx.globalAlpha = 1; ctx.textAlign = 'left';
      }
      continue;
    }
    if (o.studio) continue; // laugh / button: the pad and the read-out show it
    ctx.strokeStyle = `rgba(59,130,246,${1 - k})`;
    ctx.lineWidth = 6;
    ctx.beginPath(); ctx.arc(70 + (p.slot - 1) * 46, H - 60, 14 + k * 30, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#93c5fd'; ctx.font = 'bold 14px ui-sans-serif';
    ctx.fillText(`S${p.slot}`, 62 + (p.slot - 1) * 46, H - 55);
  }
  // HUD
  if (o.studio) { ctx.restore(); return; }
  ctx.fillStyle = 'rgba(0,0,0,.6)';
  ctx.fillRect(8, 8, 430, 28);
  ctx.fillStyle = '#e5e7eb';
  ctx.font = '14px ui-monospace, monospace';
  ctx.fillText(`mode ${o.mode}  fps ${o.fps.toFixed(1)}  infer ${o.inferMs.toFixed(1)}ms  ${o.delegate}  mirror ${o.mirror ? 'ON' : 'OFF'}`, 16, 27);
  ctx.restore();
}
