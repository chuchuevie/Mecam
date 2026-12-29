/** Joins PNG frames of the same size (as a canvas encodes them) into one animated PNG that loops forever. */
import { crc32 } from './crc32';

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length), v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function read(png: Uint8Array): { ihdr: Uint8Array; idat: Uint8Array[] } {
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let ihdr: Uint8Array | undefined; const idat: Uint8Array[] = [];
  for (let p = 8; p + 12 <= png.length;) {
    const n = v.getUint32(p), type = String.fromCharCode(...png.subarray(p + 4, p + 8)), data = png.subarray(p + 8, p + 8 + n);
    if (type === 'IHDR') ihdr = data;
    if (type === 'IDAT') idat.push(data);
    p += 12 + n;
  }
  if (!ihdr || !idat.length) throw new Error('not a PNG');
  return { ihdr, idat };
}

export function joinApng(pngs: Uint8Array[], durMs: number[]): Uint8Array<ArrayBuffer> {
  const frames = pngs.map(read), first = frames[0].ihdr;
  if (frames.some((f) => f.ihdr.some((b, i) => b !== first[i]))) throw new Error('frames differ in format');
  const out: Uint8Array[] = [new Uint8Array(SIG), chunk('IHDR', first)];
  const actl = new DataView(new ArrayBuffer(8)); actl.setUint32(0, frames.length);
  out.push(chunk('acTL', new Uint8Array(actl.buffer)));
  let seq = 0;
  frames.forEach((f, k) => {
    const c = new DataView(new ArrayBuffer(26));
    c.setUint32(0, seq++);
    for (let i = 0; i < 8; i++) c.setUint8(4 + i, first[i]); // width, height; offset stays 0
    c.setUint16(20, Math.min(65535, Math.max(1, Math.round(durMs[k])))); c.setUint16(22, 1000);
    out.push(chunk('fcTL', new Uint8Array(c.buffer)));
    for (const d of f.idat) {
      if (k === 0) { out.push(chunk('IDAT', d)); continue; }
      const fd = new Uint8Array(4 + d.length); new DataView(fd.buffer).setUint32(0, seq++); fd.set(d, 4);
      out.push(chunk('fdAT', fd));
    }
  });
  out.push(chunk('IEND', new Uint8Array(0)));
  const all = new Uint8Array(out.reduce((a, b) => a + b.length, 0)); let o = 0;
  for (const q of out) { all.set(q, o); o += q.length; }
  return all;
}
