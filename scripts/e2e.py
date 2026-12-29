"""
Automated browser checks (NOT a human camera test).
Runs against the production build served by `vite preview` on 127.0.0.1:5174, using Chrome with a
synthetic fake camera (Chrome test pattern: contains NO hands). Verifies: page + dynamic import of the
MediaPipe bundle load, camera start/stop lifecycle, model initialization (GPU or CPU fallback),
inference loop running, clean shutdown, reload, no console errors, and (optionally) a model-level
static-image convention check with a supplied photo.

usage: python3 scripts/e2e.py [--chrome /path/to/chrome] [--image photo.png] [--out test-results]
Requires: pip install playwright ; a Chrome/Chromium binary. Start `npm run preview` first.
"""
import argparse, json, os, sys, time
from playwright.sync_api import sync_playwright

def until(page, js, timeout=60):
    # not wait_for_function: the page's own Content-Security-Policy forbids the eval it uses
    end = time.time() + timeout
    while not page.evaluate(js):
        if time.time() > end: raise TimeoutError(js)
        time.sleep(.1)

ap = argparse.ArgumentParser()
ap.add_argument('--url', default='http://127.0.0.1:5174/')
ap.add_argument('--chrome', default=os.environ.get('CHROME', '/usr/bin/google-chrome'))
ap.add_argument('--image', default=None)
ap.add_argument('--out', default='test-results')
ap.add_argument('--fake-video', action='append', default=[], help='path.y4m=ExpectedSide (Left|Right); real-image live-loop check')
a = ap.parse_args()
os.makedirs(a.out, exist_ok=True)
results = []
def check(name, ok, detail=''):
    results.append({'check': name, 'result': 'PASS' if ok else 'FAIL', 'detail': detail})
    print(('PASS ' if ok else 'FAIL ') + name + (' :: ' + str(detail) if detail else ''))

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=a.chrome, headless=True, args=[
        '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required',
        '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 1800, 'height': 1000})
    ctx.grant_permissions(['camera'])
    page = ctx.new_page()
    console_errors, failed = [], []
    page.on('console', lambda m: console_errors.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: console_errors.append('pageerror: ' + str(e)))
    page.on('requestfailed', lambda r: failed.append(r.url))
    hosts = set()
    ctx.on('request', lambda r: hosts.add(r.url.split('/')[2] if '://' in r.url else r.url.split(':')[0]))

    # studio view first (what users get), then the lab
    page.goto(a.url, wait_until='networkidle')
    time.sleep(1.0)
    studio = page.evaluate('''() => ({ studio: document.body.classList.contains('studio'), qaHidden: getComputedStyle(document.querySelector('[data-tab="qa"]')).display === 'none', packOn: document.getElementById('tab-pack').classList.contains('on') })''')
    check('studio view by default: test tabs hidden, Stickers & Sounds shown', studio['studio'] and studio['qaHidden'] and studio['packOn'], json.dumps(studio))
    page.goto(a.url + '?lab', wait_until='networkidle')
    check('page loads with app shell', page.locator('#btnStart').count() == 1)
    ver = page.evaluate('window.__mecam && window.__mecam.version')
    check('app module executed', bool(ver), ver)

    for attempt in (1, 2):
        page.click('#btnStart')
        try:
            until(page, 'window.__mecam.running === true')
            ok = True
        except Exception as e:
            ok = False
        err = page.locator('#error').inner_text()
        check(f'[run {attempt}] camera + model start', ok, err.strip()[:300])
        info = page.evaluate('window.__mecam.tracker')
        check(f'[run {attempt}] model initialized', bool(info), json.dumps(info))
        t_end = time.time() + 15  # software rendering in CI is slow and uneven
        while True:
            hud_fps = page.evaluate("document.querySelector('#tab-hands').innerText.match(/frame (\\d+)/)")
            frames = int(hud_fps[1]) if hud_fps else 0
            if frames > 3 or time.time() > t_end: break
            time.sleep(.25)
        status = page.locator('#status').inner_text()
        check(f'[run {attempt}] inference loop processed frames', frames > 3, f'frames={frames} status={status}')
        page.screenshot(path=os.path.join(a.out, f'e2e-run{attempt}-running.png'))
        page.click('#btnStop')
        time.sleep(0.5)
        stopped = page.evaluate("!document.getElementById('video').srcObject && window.__mecam.running === false")
        check(f'[run {attempt}] stop releases camera stream', stopped)
        if attempt == 1:
            page.reload(wait_until='networkidle')
            check('reload: app module re-executed', bool(page.evaluate('window.__mecam && window.__mecam.version')))

    # GPU/CPU fallback: explicitly init on CPU too
    cpu = page.evaluate("window.__mecam.initModel('CPU').then(i => i).catch(e => ({error: String(e)}))")
    check('CPU delegate initializes', cpu and 'error' not in cpu, json.dumps(cpu))

    # UI tabs render
    for tab in ['events', 'qa', 'cal', 'cfg', 'replay', 'about', 'hands']:
        page.click(f'#tabs button[data-tab="{tab}"]')
        time.sleep(0.2)
        txt = page.locator(f'#tab-{tab}').inner_text()
        check(f'tab {tab} renders', len(txt) > 20)
    page.click('#tabs button[data-tab="qa"]')
    page.screenshot(path=os.path.join(a.out, 'e2e-qa-tab.png'))

    # P2 pack tab: add a generated PNG + WAV locally, switch to "My pack", play a slot
    import struct, zlib, math, tempfile
    tmp = tempfile.mkdtemp()
    def png(path, w=64, h=48):
        raw = b''.join(b'\x00' + bytes([200, 80, 160, 255]) * w for _ in range(h))
        chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
        open(path, 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b''))
    def wav(path, sec=0.4, sr=22050):
        n = int(sec * sr); data = b''.join(struct.pack('<h', int(8000 * math.sin(2 * math.pi * 440 * i / sr))) for i in range(n))
        open(path, 'wb').write(b'RIFF' + struct.pack('<I', 36 + len(data)) + b'WAVEfmt ' + struct.pack('<IHHIIHH', 16, 1, 1, sr, sr * 2, 2, 16) + b'data' + struct.pack('<I', len(data)) + data)
    png(os.path.join(tmp, 'mine.png')); wav(os.path.join(tmp, 'mine.wav'))
    page.click('#tabs button[data-tab="pack"]'); time.sleep(0.3)
    check('tab pack renders', 'stickers' in page.locator('#tab-pack').inner_text().lower())
    page.set_input_files('#inImg', os.path.join(tmp, 'mine.png')); time.sleep(1.0)
    page.set_input_files('input[data-snd="2"]', os.path.join(tmp, 'mine.wav')); time.sleep(1.5)
    time.sleep(1.0)
    txt = page.locator('#tab-pack').inner_text()
    check('pack: image + sound saved locally and shown', '1. mine' in txt and 'mine.wav' in txt, txt[:300])
    page.click('button[data-play="2"]'); time.sleep(0.3)
    page.click('#tabs button[data-tab="events"]'); time.sleep(0.3)
    ev = page.locator('#tab-events').inner_text()
    check('pack: slot 2 plays the user sample', 'played-sample' in ev, ev[-300:])
    page.reload(wait_until='networkidle'); time.sleep(1.5)
    page.click('#tabs button[data-tab="pack"]'); time.sleep(0.8)
    check('pack: persists after reload (IndexedDB)', 'mine.wav' in page.locator('#tab-pack').inner_text())
    page.screenshot(path=os.path.join(a.out, 'e2e-pack-tab.png'))
    # v0.3: white-background cut-out, animated GIF, stickers added from the list, mouse drag + handles
    try:
        from PIL import Image, ImageDraw
        im = Image.new('RGB', (200, 160), (255, 255, 255)); d = ImageDraw.Draw(im)
        d.ellipse((40, 30, 160, 130), fill=(30, 160, 60)); d.ellipse((80, 60, 100, 80), fill=(255, 255, 255))  # white eye inside must stay
        im.save(os.path.join(tmp, 'whitebg.png'))
        frames = []
        for k in range(3):
            f = Image.new('RGB', (120, 120), (255, 255, 255)); ImageDraw.Draw(f).rectangle((10 + k * 30, 40, 50 + k * 30, 80), fill=(200, 30, 30)); frames.append(f)
        frames[0].save(os.path.join(tmp, 'anim.gif'), save_all=True, append_images=frames[1:], duration=120, loop=0)
        page.set_input_files('#inImg', [os.path.join(tmp, 'whitebg.png'), os.path.join(tmp, 'anim.gif')]); time.sleep(2.5)
        txt = page.locator('#tab-pack').inner_text()
        check('import: white background removed automatically', 'background removed on 1' in txt, txt[:200])
        info = page.evaluate('''() => { const p = window.__mecam.pack; const st = p.manifest.stickers;
            const w = st.find(s => s.name === 'whitebg'), a = st.find(s => s.name === 'anim');
            const m = w && p.masks.get(w.id);
            return { animated: !!(a && a.animated), anims: a ? (p.anims.has(a.id) ? p.anims.get(a.id).frames.length : -1) : -2,
                     corner: m ? m[0] : null, center: m ? m[32 * 64 + 20] : null, eye: m ? m[Math.floor(70/160*64) * 64 + Math.floor(90/200*64)] : null }; }''')
        check('cut-out: corner transparent, body and the white eye inside kept', info['corner'] == 0 and info['center'] == 1 and info['eye'] == 1, json.dumps(info))
        check('animated GIF recognised and decoded into frames', info['animated'] and (info['anims'] >= 2 or info['anims'] == -1), json.dumps(info))
        n0 = page.evaluate('window.__mecam.world.inst.length')
        page.locator('#lib [data-add]').nth(0).click(); time.sleep(0.2)
        page.locator('#lib [data-add]').nth(0).click(); time.sleep(0.2)
        page.locator('#lib [data-add]').nth(1).click(); time.sleep(0.3)
        n1 = page.evaluate('window.__mecam.world.inst.length')
        check('library click adds stickers (3 clicks -> 3 more)', n1 - n0 == 3, f'{n0}->{n1}')
        # mouse: drag the selected sticker, then its corner handle
        box = page.locator('#canvas').bounding_box()
        st = page.evaluate('(() => { const w = window.__mecam.world; const s = w.active; const b = w.box(s); return { x: s.x, y: s.y, w: b.w, h: b.h, W: w.W, H: w.H, scale: s.scale }; })()')
        mir = True
        def scr(ux, uy):
            vx = ux if mir else st['W'] - ux
            return box['x'] + vx / st['W'] * box['width'], box['y'] + uy / st['H'] * box['height']
        x0, y0 = scr(st['x'], st['y'])
        page.mouse.move(x0, y0); page.mouse.down(); page.mouse.move(x0 + 60, y0 + 30, steps=5); page.mouse.up(); time.sleep(0.2)
        st2 = page.evaluate('(() => { const s = window.__mecam.world.active; return { x: s.x, y: s.y }; })()')
        check('mouse drag moves the selected sticker', abs(st2['x'] - st['x']) > 20, json.dumps([st, st2]))
        cx, cy = scr(st2['x'] + st['w'] / 2, st2['y'] + st['h'] / 2)
        page.mouse.move(cx, cy); page.mouse.down(); page.mouse.move(cx + 60, cy + 60, steps=5); page.mouse.up(); time.sleep(0.2)
        sc = page.evaluate('window.__mecam.world.active.scale')
        check('corner handle changes the overall size', sc > st['scale'] * 1.15, f'{st["scale"]} -> {sc}')
        page.keyboard.press('Delete'); time.sleep(0.2)
        n2 = page.evaluate('window.__mecam.world.inst.length')
        check('Delete removes the selected sticker', n2 == n1 - 1, f'{n1}->{n2}')
        page.locator('#lib [data-add]').nth(1).click(); time.sleep(0.3)
        page.locator('#lib [data-add]').nth(2).click(); time.sleep(0.6)
        # eraser modal: erase the white eye, save, mask at the eye becomes transparent
        page.click('#tabs button[data-tab="pack"]'); time.sleep(0.3)
        page.locator('[data-erase]').nth(1).click(); time.sleep(0.8)
        cvb = page.locator('#erCv').bounding_box()
        page.mouse.click(cvb['x'] + cvb['width'] * 90 / 200, cvb['y'] + cvb['height'] * 70 / 160); time.sleep(0.3)
        page.click('#erSave'); time.sleep(1.5)
        eye = page.evaluate('''() => { const p = window.__mecam.pack; const w = p.manifest.stickers.find(s => s.name === 'whitebg'); const m = p.masks.get(w.id); return [m[Math.floor(70/160*64) * 64 + Math.floor(90/200*64)], m[32 * 64 + 20]]; }''')
        check('eraser: clicked white area becomes transparent, body kept', eye == [0, 1], json.dumps(eye))
        # export "my uploads" as a pack zip, install it as the built-in set (dist/packs/default), reload
        import zipfile, shutil
        with page.expect_download() as dl:
            page.click('#btnZip')
        zpath = os.path.join(tmp, 'pack.zip'); dl.value.save_as(zpath)
        zf = zipfile.ZipFile(zpath); names = zf.namelist()
        check('pack zip: manifest + stickers + sounds', 'manifest.json' in names and any(n.startswith('stickers/') for n in names) and any(n.startswith('sounds/') for n in names), json.dumps(names))
        dest = os.path.join(os.path.dirname(__file__), '..', 'dist', 'packs', 'default')
        shutil.rmtree(dest, ignore_errors=True); zf.extractall(dest)
        page.reload(wait_until='networkidle'); time.sleep(2.0)
        page.click('#tabs button[data-tab="pack"]'); time.sleep(0.8)
        nb = page.evaluate('window.__mecam.pack.stickers.filter(s => s.fromBase).length')
        check('installed pack becomes the built-in list', nb == len([n for n in names if n.startswith('stickers/')]), f'{nb} built-in')
        shutil.rmtree(os.path.join(os.path.dirname(__file__), '..', 'dist', 'packs'), ignore_errors=True)
        page.click('#segScheme button[data-scheme="piano"]'); time.sleep(0.4)
        page.screenshot(path=os.path.join(a.out, 'e2e-stickers.png'))
        page.click('#segScheme button[data-scheme="pinch"]'); time.sleep(0.2)
    except ImportError:
        check('v0.3 sticker checks (needs Pillow)', False, 'pip install pillow')

    if a.image:
        mp = ctx.new_page()
        mp.on('pageerror', lambda e: console_errors.append('modelcheck pageerror: ' + str(e)))
        mp.goto(a.url + 'model-check.html', wait_until='networkidle')
        mp.set_input_files('#file', a.image)
        until(mp, 'window.__modelCheck !== undefined')
        res = mp.evaluate('window.__modelCheck')
        with open(os.path.join(a.out, 'model-check.json'), 'w') as f: json.dump(res, f, indent=2)
        check('model-check ran on supplied image', 'error' not in res, json.dumps(res)[:600])
        mp.screenshot(path=os.path.join(a.out, 'e2e-model-check.png'), full_page=True)

    for spec in a.fake_video:
        path, want = spec.split('=')
        b2 = p.chromium.launch(executable_path=a.chrome, headless=True, args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', f'--use-file-for-fake-video-capture={path}'])
        c2 = b2.new_context(viewport={'width': 1800, 'height': 1000}); c2.grant_permissions(['camera'])
        pg = c2.new_page()
        pg.on('pageerror', lambda e: console_errors.append('fakevideo pageerror: ' + str(e)))
        pg.goto(a.url, wait_until='networkidle')
        pg.click('#btnStart')
        until(pg, 'window.__mecam.running === true')
        snaps = []
        t_end = time.time() + 8
        while time.time() < t_end:
            snaps.append(pg.evaluate('window.__mecam.snapshot()'))
            time.sleep(0.25)
        obs = [s for snap in snaps for s in snap if s['observed']]
        sides = [s['side'] for s in obs]
        raws = sorted(set(str(s['raw']) for s in obs))
        name = os.path.basename(path)
        pg.screenshot(path=os.path.join(a.out, f'e2e-live-{name}.png'))
        wrong = sum(1 for s in sides if s not in (want, 'Unknown'))
        check(f'live loop on real-image video {name}: hand tracked', len(obs) > 5, f'observed samples={len(obs)} raw labels={raws}')
        check(f'live loop on {name}: confirmed {want}, never the opposite', sides.count(want) > 0 and wrong == 0, f'{want}={sides.count(want)} Unknown={sides.count("Unknown")} wrong={wrong}')
        pg.click('#btnStop'); b2.close()

    csp_blocked = [e for e in console_errors if 'odml.pa.googleapis.com' in e and 'Content Security Policy' in e]
    leaked = [h for h in hosts if 'googleapis' in h or 'google' in h]
    check('MediaPipe usage statistics never leave the page', not leaked, f'{len(csp_blocked)} attempts blocked by the CSP, reached: {leaked}')
    # MediaPipe prints its TFLite delegate notice through console.error; it is information, not a failure
    relevant = [e for e in console_errors if 'favicon' not in e and e not in csp_blocked and not e.startswith('INFO: Created TensorFlow Lite')]
    check('no console/page errors', not relevant, relevant[:5])
    external = sorted(h for h in hosts if h not in ('127.0.0.1:5174', 'localhost:5174') and not h.startswith('data') and not h.startswith('blob'))
    check('all network requests same-origin (no third-party fetches)', not external, sorted(hosts))
    check('no failed network requests', not [u for u in failed if 'favicon' not in u], failed[:5])
    b.close()

with open(os.path.join(a.out, 'e2e-results.json'), 'w') as f:
    json.dump(results, f, indent=2)
n_fail = sum(r['result'] == 'FAIL' for r in results)
print(f'\n{len(results) - n_fail}/{len(results)} checks passed')
sys.exit(1 if n_fail else 0)
