// Builds the player download package: release/out/Mecam-<version>.zip
//   app/            the built site (dist)
//   serve.mjs       zero-dependency local server on 127.0.0.1:5175
//   启动 Mecam（Mac）.command / 启动 Mecam（Windows）.bat / 使用说明.txt
// Run: npm run release   (needs `zip` on the PATH)
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ver = (fs.readFileSync(path.join(root, 'src/core/config.ts'), 'utf8').match(/APP_VERSION = '([^']+)'/) ?? [])[1] ?? '0.0.0';
const name = `Mecam-v${ver.replace(/\.0$/, "")}`; // 1.0.0 -> Mecam-v1.0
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
const zip = path.join(out, `${name}.zip`);
fs.rmSync(zip, { force: true });
execSync(`zip -q -r -X "${zip}" "${name}"`, { cwd: out });
console.log(`release: ${zip} (${(fs.statSync(zip).size / 1048576).toFixed(1)} MB)`);
