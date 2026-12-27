/**
 * v0.16 motion feedback ("juice"): small, quick answers to what the hands do. Canvas parts are drawn by render.ts
 * on the stage; DOM parts (shake, flip board, scan line, dock magnify) live here too. Everything checks the
 * system's reduced-motion setting: then only short fades remain.
 */
export const reduceMotion = (): boolean => {
  try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

interface Spark { a: number; v: number; r: number; spin: number; c: string }
interface Burst { x: number; y: number; t: number; sparks: Spark[] }

/** spring from 0 to 1 with one soft overshoot (jelly landing); t in ms */
export function jelly(tMs: number): number {
  const t = tMs / 1000;
  return 1 - Math.exp(-9 * t) * Math.cos(14 * t);
}

export class Juice {
  bursts: Burst[] = [];
  /** user-space point + size of the sticker whose size just got fixed (drawn as a ring closing in) */
  scanT = -1;

  /** a hit: little stars fly out of (x, y) (user space) */
  burst(x: number, y: number, now: number, n = 11) {
    const cols = ['#F5C842', '#FFF4C2', '#EEEFE9', '#F59E7A'];
    const sparks: Spark[] = [];
    for (let i = 0; i < n; i++) sparks.push({ a: (i / n) * Math.PI * 2 + Math.random() * 0.5, v: 380 + Math.random() * 520, r: 9 + Math.random() * 10, spin: (Math.random() - 0.5) * 8, c: cols[i % cols.length] });
    this.bursts.push({ x, y, t: now, sparks });
    if (this.bursts.length > 12) this.bursts.shift();
  }

  /** the first hands found after the camera started: one light sweep top to bottom */
  scan(now: number) { if (!reduceMotion()) this.scanT = now; }

  /** draw on the stage canvas; map turns user space into canvas px, k = canvas px per user px */
  draw(ctx: CanvasRenderingContext2D, now: number, map: (x: number, y: number) => [number, number], k: number) {
    const W = ctx.canvas.width, H = ctx.canvas.height;
    const rm = reduceMotion();
    this.bursts = this.bursts.filter((b) => now - b.t < 700);
    for (const b of this.bursts) {
      const t = (now - b.t) / 1000, p = t / 0.7;
      const [cx, cy] = map(b.x, b.y);
      ctx.save();
      // a quick flash ring
      ctx.globalAlpha = Math.max(0, 1 - p * 2.2);
      ctx.strokeStyle = '#FFF4C2'; ctx.lineWidth = 10 * (1 - p);
      ctx.beginPath(); ctx.arc(cx, cy, (20 + 160 * Math.min(1, p * 2)) * k, 0, Math.PI * 2); ctx.stroke();
      if (!rm) {
        for (const s of b.sparks) {
          const d = (s.v * (1 - Math.exp(-4 * t))) / 4; // decelerating
          const x = cx + Math.cos(s.a) * d * k, y = cy + Math.sin(s.a) * d * k + 120 * t * t * k;
          ctx.globalAlpha = Math.max(0, 1 - p * p);
          ctx.fillStyle = s.c;
          star(ctx, x, y, s.r * k * (1 - p * 0.5), s.spin * t);
        }
      }
      ctx.restore();
    }
    if (this.scanT >= 0) {
      const p = (now - this.scanT) / 900;
      if (p >= 1) this.scanT = -1;
      else {
        const y = H * (p * 1.15 - 0.075);
        const g = ctx.createLinearGradient(0, y - 70, 0, y + 6);
        g.addColorStop(0, 'rgba(245,200,66,0)'); g.addColorStop(0.85, 'rgba(245,200,66,.16)'); g.addColorStop(1, 'rgba(255,244,194,.75)');
        ctx.fillStyle = g; ctx.fillRect(0, y - 70, W, 76);
      }
    }
  }
}

function star(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, rot: number) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(rot);
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const rr = i % 2 ? r * 0.38 : r, a = (i / 8) * Math.PI * 2;
    if (i) ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); else ctx.moveTo(rr, 0);
  }
  ctx.closePath(); ctx.fill(); ctx.restore();
}

/** a short shake of the stage (a hit) */
export function shake(el: HTMLElement) {
  if (reduceMotion()) return;
  el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake');
  setTimeout(() => el.classList.remove('shake'), 220);
}

/** the one big moment: a split-flap board flips the letters in, holds, flips them out */
export function flipBoard(host: HTMLElement, text: string, holdMs = 1500) {
  host.querySelector('.flipBoard')?.remove();
  const b = document.createElement('div');
  b.className = 'flipBoard' + (reduceMotion() ? ' still' : '');
  b.setAttribute('role', 'status');
  b.innerHTML = [...text].map((ch, i) => `<span style="--i:${i}">${ch === ' ' ? '&nbsp;' : ch}</span>`).join('');
  host.appendChild(b);
  const n = [...text].length;
  setTimeout(() => b.classList.add('out'), 420 + n * 70 + holdMs);
  setTimeout(() => b.remove(), 900 + n * 140 + holdMs);
}

/**
 * Dock magnify for the sticker tray: tiles near the pointer grow (the closer, the bigger) and settle back when it
 * leaves. Attach once per render of the tray.
 */
export function dockMagnify(root: HTMLElement, sel = '.stkWrap', max = 0.34, reach = 140) {
  if (reduceMotion() || !matchMedia('(hover: hover)').matches) return;
  let raf = 0, px = 0, py = 0;
  // rest positions, measured without the magnification (a grown tile must not move its own target)
  let rest: { el: HTMLElement; x: number; y: number; h: number }[] | null = null;
  const measure = () => {
    const els = [...root.querySelectorAll<HTMLElement>(sel)];
    for (const el of els) el.style.transform = '';
    rest = els.map((el) => { const r = el.getBoundingClientRect(); return { el, x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; });
  };
  const apply = () => {
    raf = 0;
    if (!rest) measure();
    for (const t of rest!) {
      const d = Math.hypot(px - t.x, py - t.y);
      const f = Math.max(0, 1 - d / reach);
      const s = 1 + max * f * f;
      t.el.style.transform = s > 1.001 ? `translateY(${(-(s - 1) * t.h * 0.35).toFixed(1)}px) scale(${s.toFixed(3)})` : '';
      t.el.style.zIndex = s > 1.05 ? String(Math.round(s * 10)) : '';
    }
  };
  root.addEventListener('pointermove', (e) => { px = e.clientX; py = e.clientY; if (!raf) raf = requestAnimationFrame(apply); });
  window.addEventListener('scroll', () => { rest = null; }, { passive: true });
  window.addEventListener('resize', () => { rest = null; });
  root.addEventListener('pointerleave', () => { rest = null; for (const el of root.querySelectorAll<HTMLElement>(sel)) { el.style.transform = ''; el.style.zIndex = ''; } });
}
