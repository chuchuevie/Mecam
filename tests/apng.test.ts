import { describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { joinApng } from '../src/app/apng';
import { crc32 } from '../src/app/crc32';

const chunk = (type: string, data: Uint8Array) => {
  const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); b.set(data, 8);
  b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b;
};
const png = (v: number, w = 1) => {
  const h = Buffer.alloc(13); h.writeUInt32BE(w, 0); h.writeUInt32BE(1, 4); h[8] = 8; h[9] = 6;
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', h), chunk('IDAT', deflateSync(Buffer.from([0, ...Array(w * 4).fill(v)]))), chunk('IEND', new Uint8Array(0))]));
};
const types = (b: Uint8Array) => { const v = Buffer.from(b), out: string[] = []; for (let p = 8; p < v.length;) { const n = v.readUInt32BE(p); expect(v.readUInt32BE(p + 8 + n)).toBe(crc32(v.subarray(p + 4, p + 8 + n))); out.push(v.toString('latin1', p + 4, p + 8)); p += 12 + n; } return out; };

describe('joinApng', () => {
  it('writes every frame in order, with valid checksums', () => {
    expect(types(joinApng([png(1), png(2), png(3)], [40, 50, 60]))).toEqual(['IHDR', 'acTL', 'fcTL', 'IDAT', 'fcTL', 'fdAT', 'fcTL', 'fdAT', 'IEND']);
  });
  it('refuses frames of different sizes', () => { expect(() => joinApng([png(1), png(2, 2)], [40, 40])).toThrow(); });
});
