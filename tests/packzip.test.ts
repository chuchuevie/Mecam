import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { existsSync, readFileSync } from 'node:fs';
import { ZIP_MAX_BYTES, makeZip, parsePackZip, readZip } from '../src/app/pack';
import { APP_VERSION } from '../src/core/config';

/** a minimal deflated zip, like Finder / Windows "compress" makes (crc left 0: the reader does not check it) */
function deflatedZip(files: { name: string; data: Uint8Array }[]): ArrayBuffer {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let off = 0;
  for (const f of files) {
    const name = Buffer.from(f.name), comp = deflateRawSync(f.data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(f.data.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(f.data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(lh, name, comp); central.push(ch, name);
    off += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  const all = Buffer.concat([...parts, cd, end]);
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.length);
}

describe('v0.13 sticker pack zips', () => {
  const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
  const mp3 = new Uint8Array([73, 68, 51, 9, 9, 9]);
  const manifest = { schema: 1, id: 'x', version: 1, name: 'p', stickers: [{ id: 'a', name: '奶鼠', file: 'stickers/a.png' }], sounds: [{ slot: 6, label: '吱', file: 'sounds/s6.mp3', rate: 1, gain: 0.8 }] };
  it('reads back what export writes (stored entries)', async () => {
    const z = makeZip([{ name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(manifest)) }, { name: 'stickers/a.png', data: png }, { name: 'sounds/s6.mp3', data: mp3 }]);
    const p = parsePackZip(await readZip(await z.arrayBuffer()));
    expect(p.stickers.map((s) => s.name)).toEqual(['奶鼠']);
    expect([...p.stickers[0].data]).toEqual([...png]);
    expect(p.sounds[0]).toMatchObject({ slot: 6, label: '吱', gain: 0.8, mime: 'audio/mpeg' });
  });
  it('reads a deflated zip of a folder, and a zip of bare images without a manifest', async () => {
    const z = deflatedZip([{ name: 'MyPack/manifest.json', data: new TextEncoder().encode(JSON.stringify(manifest)) }, { name: 'MyPack/stickers/a.png', data: png }, { name: 'MyPack/sounds/s6.mp3', data: mp3 }, { name: '__MACOSX/MyPack/._a.png', data: png }]);
    const p = parsePackZip(await readZip(z));
    expect(p.stickers.length).toBe(1);
    expect(p.sounds.length).toBe(1);
    const bare = parsePackZip(await readZip(deflatedZip([{ name: 'pics/猫猫.png', data: png }, { name: 'pics/readme.txt', data: png }])));
    expect(bare.stickers.map((s) => s.name)).toEqual(['猫猫']);
  });
});

describe('v1.1 packs from other people', () => {
  const file = new Uint8Array([1, 2, 3]);
  const parse = (m: unknown) => parsePackZip(new Map([['manifest.json', new TextEncoder().encode(JSON.stringify(m))], ['stickers/a.png', file], ['stickers/x.svg', file], ['sounds/a.wav', file]]));
  it('cleans up a malformed manifest', () => {
    const p = parse({ groups: 3, stickers: [null, { file: 'stickers/a.png' }, { file: 'stickers/x.svg', name: 'x' }, { file: 7 }], sounds: [{ slot: 1.5, file: 'sounds/a.wav' }, { slot: 2, file: 'sounds/a.wav', rate: 'fast', gain: 99 }] });
    expect(p.stickers.map((s) => s.name)).toEqual(['a']);
    expect(p.sounds).toHaveLength(1);
    expect(p.sounds[0]).toMatchObject({ slot: 2, rate: 1, gain: 1.5, label: 'slot 2' });
  });
  it('refuses a zip that unpacks to far more than a pack', async () => {
    const big = new Uint8Array(ZIP_MAX_BYTES + 1);
    await expect(readZip(deflatedZip([{ name: 'a.png', data: big }]))).rejects.toThrow('too large');
  });
});
describe('v1.1 release metadata', () => {
  it('package.json and the app show the same version', () => {
    expect(JSON.parse(readFileSync('package.json', 'utf8')).version).toBe(APP_VERSION);
  });
  it('the built-in pack is complete and marked original', () => {
    const m = JSON.parse(readFileSync('public/packs/default/manifest.json', 'utf8'));
    for (const f of [...m.stickers, ...m.sounds]) expect(existsSync('public/packs/default/' + f.file), f.file).toBe(true);
    expect(m.sounds.map((s: { slot: number }) => s.slot)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    for (const r of ['laugh', 'fist', 'egg']) expect(m.stickers.some((s: { role?: string }) => s.role === r)).toBe(true);
    expect(m.rights.status).toBe('original');
  });
});
