// Builds the player download package: release/out/Mecam-<version>.zip
//   app/            the built site (dist)
//   serve.mjs       zero-dependency local server on 127.0.0.1:5175
//   启动 Mecam（Mac）.command / 启动 Mecam（Windows）.bat / 使用说明.txt
// Run: npm run release
import fs from 'node:fs';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ver = (fs.readFileSync(path.join(root, 'src/core/config.ts'), 'utf8').match(/APP_VERSION = '([^']+)'/) ?? [])[1] ?? '0.0.0';
const name = `Mecam-v${ver.replace(/\.0$/, "")}`; // 1.1.0 -> Mecam-v1.1
const out = path.join(root, 'release/out');
const dir = path.join(out, name);
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
if (!fs.existsSync(path.join(root, 'dist/index.html'))) throw new Error('run npm run build first');
fs.cpSync(path.join(root, 'dist'), path.join(dir, 'app'), { recursive: true, filter: (f) => !f.endsWith('.map') && !f.includes('vision_wasm_module_internal') });  // the ES-module wasm build is only used with useModule=true, which Mecam does not
const R = path.join(root, 'release');
fs.copyFileSync(path.join(R, 'serve.mjs'), path.join(dir, 'serve.mjs'));
fs.copyFileSync(path.join(R, 'start-mac.command'), path.join(dir, '启动 Mecam（Mac）.command'));
fs.chmodSync(path.join(dir, '启动 Mecam（Mac）.command'), 0o755);
fs.copyFileSync(path.join(R, 'start-windows.bat'), path.join(dir, '启动 Mecam（Windows）.bat'));
fs.copyFileSync(path.join(R, '使用说明.txt'), path.join(dir, '使用说明.txt'));
for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) if (fs.existsSync(path.join(root, f))) fs.copyFileSync(path.join(root, f), path.join(dir, f));
fs.cpSync(path.join(root, 'licenses'), path.join(dir, 'licenses'), { recursive: true });
const zip = path.join(out, `${name}.zip`);
fs.rmSync(zip, { force: true });
writeZip(zip, out, name);
console.log(`release: ${zip} (${(fs.statSync(zip).size / 1048576).toFixed(1)} MB)`);

// Written here instead of with the `zip` tool: it does not mark Chinese file names as UTF-8 (Windows then shows them
// garbled), and Windows has no `zip`. Keeps the executable bit the Mac launcher needs.
function writeZip(dest, base, top) {
  const files = fs.readdirSync(path.join(base, top), { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => path.join(d.parentPath, d.name)).sort();
  const parts = [], central = [];
  let off = 0;
  for (const f of files) {
    const nm = Buffer.from(path.relative(base, f).split(path.sep).join('/'), 'utf8');
    const data = fs.readFileSync(f), comp = deflateRawSync(data), mode = f.endsWith('.command') ? 0o100755 : 0o100644;
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8); h.writeUInt16LE(0x21, 12);
    h.writeUInt32LE(crc32(data), 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(nm.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE((3 << 8) | 20, 4); h.copy(c, 6, 4, 30); c.writeUInt32LE((mode << 16) >>> 0, 38); c.writeUInt32LE(off, 42);
    parts.push(h, nm, comp); central.push(c, nm);
    off += h.length + nm.length + comp.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  fs.writeFileSync(dest, Buffer.concat([...parts, cd, e]));
}
