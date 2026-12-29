"""
Checks the PLAYER build (what GitHub Pages and the download package serve) in a real Chrome with a fake camera.
No hands are in the picture, so this does not test gesture recognition.

usage: npm run release && python3 scripts/player_smoke.py [--shots dir]     needs: pip install playwright pillow ; Chrome, Node
"""
import argparse, io, json, os, subprocess, sys, tempfile, time, zipfile
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument('--chrome', default=os.environ.get('CHROME', '/usr/bin/google-chrome'))
ap.add_argument('--shots', default=None)
a = ap.parse_args()
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
URL = 'http://127.0.0.1:5175/'
bad = 0


def check(name, ok, detail=''):
    global bad
    bad += not ok
    print(('PASS ' if ok else 'FAIL ') + name + (f' :: {detail}' if detail != '' and not ok else ''), flush=True)


def until(pg, js, timeout=60):
    # not wait_for_function: the page's own Content-Security-Policy forbids the eval it uses
    end = time.time() + timeout
    while not pg.evaluate(js):
        if time.time() > end: raise TimeoutError(js)
        time.sleep(.1)


def png(color):
    im = Image.new('RGBA', (120, 120)); ImageDraw.Draw(im).ellipse((10, 10, 110, 110), fill=color)
    b = io.BytesIO(); im.save(b, 'PNG'); return b.getvalue()


def pack(path, manifest, files):
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('manifest.json', json.dumps(manifest))
        for k, v in files.items(): z.writestr(k, v)


# the download package itself, unpacked and started the way a player does
tmp = tempfile.mkdtemp()
out = os.path.join(root, 'release', 'out')
zname = sorted((f for f in os.listdir(out) if f.endswith('.zip')), key=lambda f: os.path.getmtime(os.path.join(out, f)))[-1]
with zipfile.ZipFile(os.path.join(out, zname)) as z:
    check('package zip is intact', z.testzip() is None)
    names = z.namelist()
    check('package: Chinese names are marked UTF-8', all(i.flag_bits & 0x800 for i in z.infolist() if not i.filename.isascii()))
    check('package: Mac launcher is executable', all((i.external_attr >> 16) & 0o111 for i in z.infolist() if i.filename.endswith('.command')))
    check('package: licence texts included', sum('/licenses/' in n and '/app/' not in n for n in names) >= 3)
    z.extractall(tmp)
srv = subprocess.Popen(['node', os.path.join(tmp, zname[:-4], 'serve.mjs')], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=a.chrome, headless=True, args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] + (['--no-sandbox'] if os.name == 'posix' and os.geteuid() == 0 else []))
        errors, hosts, dialogs = [], set(), []

        def page(init=None, **kw):
            c = b.new_context(**({'viewport': {'width': 1440, 'height': 900}} | kw)); c.grant_permissions(['camera'])
            pg = c.new_page()
            pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'odml.pa.googleapis.com' not in m.text and not m.text.startswith('INFO:') else None)
            pg.on('request', lambda r: hosts.add(r.url.split('/')[2]) if r.url.startswith('http') else None)
            pg.on('dialog', lambda d: (dialogs.append(d.message), d.dismiss()))
            if init: pg.add_init_script(init)
            pg.goto(URL, wait_until='networkidle'); pg.keyboard.press('Escape'); return pg

        def shot(pg, name):
            if a.shots: os.makedirs(a.shots, exist_ok=True); pg.screenshot(path=os.path.join(a.shots, name + '.png'))

        pg = page("window.__src=[];for(const k of ['createBufferSource','createOscillator']){const o=AudioContext.prototype[k];AudioContext.prototype[k]=function(){window.__src.push(k);return o.call(this)}}")
        until(pg, 'window.__mecam.pack.thumbs.size >= window.__mecam.pack.stickers.length')
        check('page title is the player one', pg.title().startswith('Mecam ·'), pg.title())
        check('built-in pack loaded', pg.evaluate("window.__mecam.pack.base.id === 'builtin' && !window.__mecam.pack.errors.length"), pg.evaluate('window.__mecam.pack.errors'))
        pg.click('[data-pplay="1"]'); until(pg, 'window.__src.length > 0')
        check('a pad plays the real sound before the camera was ever started', pg.evaluate('window.__src') == ['createBufferSource'], pg.evaluate('window.__src'))
        pg.evaluate('document.activeElement.blur()')
        for k in ('f', 'n', 'x'): pg.keyboard.press(k)
        check('lab shortcuts do nothing', not dialogs, dialogs)
        pg.focus('#btnHelp'); pg.keyboard.press('Space')
        check('Space presses the focused button', not pg.evaluate("document.getElementById('howModal').hidden"))
        pg.keyboard.press('Escape'); shot(pg, 'studio')

        pg.evaluate("document.getElementById('sGo').click()")
        check('says it is starting', pg.inner_text('#sGo').strip() == '正在启动…' and pg.is_disabled('#sGo'), pg.inner_text('#sGo'))
        until(pg, 'window.__mecam.running && window.__mecam.face().faceState === "ready"')
        f0 = pg.evaluate('window.__mecam.frame()'); time.sleep(2)
        check('camera, hand and face models run', pg.evaluate('window.__mecam.frame()') > f0)
        pg.click('.stk'); time.sleep(.3)
        check('a tile puts a sticker on stage', pg.evaluate('window.__mecam.world.inst.length') == 1)
        pg.evaluate("window.__mecam.fxTest('burst')"); time.sleep(.45); shot(pg, 'burst')
        pg.evaluate("window.__mecam.fxTest('stop')")

        # (camera off meanwhile: with software rendering it leaves no time for decoding)
        pg.click('#sGo'); until(pg, '!window.__mecam.running')
        # a zip and an image dropped together must both be kept
        good = os.path.join(tmp, 'skin.zip')
        pack(good, {'stickers': [{'id': 'a', 'name': '捧腹大笑', 'file': 'stickers/a.png'}], 'sounds': []}, {'stickers/a.png': png('red')})
        pg.evaluate("""([z, i]) => { const f = (b, n, t) => new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], n, { type: t });
            const d = new DataTransfer(); d.items.add(f(z, 'skin.zip', 'application/zip')); d.items.add(f(i, 'mine.png', 'image/png'));
            window.dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })); }""",
                    [__import__('base64').b64encode(open(good, 'rb').read()).decode(), __import__('base64').b64encode(png('blue')).decode()])
        mine = lambda: pg.evaluate("window.__mecam.pack.user.stickers.map((s) => s.name)")
        def settle(ok, timeout=20):
            # software rendering is slow: wait for the result instead of a fixed time (a wrong result still fails)
            end = time.time() + timeout
            while not ok() and time.time() < end: time.sleep(.2)
        settle(lambda: len(mine()) == 2)
        check('zip + image dropped together: both kept', sorted(mine()) == ['mine', '捧腹大笑'], mine())
        # a broken pack from someone else must not break the app
        pg.click('[data-sheet="mine"]')
        evil = os.path.join(tmp, 'evil.zip')
        pack(evil, {'stickers': [None, {'file': 'stickers/a.png', 'name': 5}, {'file': 'stickers/x.svg', 'name': 'x'}], 'sounds': [{'slot': 1.5, 'file': 'sounds/a.wav'}, {'slot': 1, 'file': 'sounds/a.wav', 'rate': 'fast'}]}, {'stickers/a.png': png('green'), 'stickers/x.svg': '<svg/>', 'sounds/a.wav': b'no'})
        pg.set_input_files('#inPackZip', evil); settle(lambda: len(mine()) == 3)
        check('malformed pack: only the usable sticker is taken, named after its file', sorted(mine()) == ['a', 'mine', '捧腹大笑'], mine())
        broken = os.path.join(tmp, 'broken.zip')
        with zipfile.ZipFile(broken, 'w') as z: z.writestr('manifest.json', '{nope')
        pg.set_input_files('#inPackZip', broken); settle(lambda: '不是贴纸包' in pg.inner_text('#toast'), 8)
        check('unreadable pack: says so', '不是贴纸包' in pg.inner_text('#toast'), pg.inner_text('#toast'))
        pg.click('#sGo'); until(pg, 'window.__mecam.running')
        f0 = pg.evaluate('window.__mecam.frame()'); time.sleep(2)
        check('camera loop still runs after that', pg.evaluate('window.__mecam.frame()') > f0 and not pg.is_visible('#error'))
        pg.reload(wait_until='networkidle'); settle(lambda: len(mine()) == 3)
        check('own stickers survive a reload', len(mine()) == 3, mine())
        pg.context.close()

        # sharing: what was erased must be gone from the exported file, and photo metadata (GPS) too
        x = page(); until(x, 'window.__mecam.pack.thumbs.size >= window.__mecam.pack.stickers.length')
        def still():  # red left half (to be erased), blue right half
            im = Image.new('RGB', (100, 100), (0, 0, 255)); im.paste((255, 0, 0), (0, 0, 50, 100)); return im
        ex = Image.Exif(); ex[0x010e] = 'SECRET-PLACE'
        fs = {'photo.jpg': ('JPEG', dict(exif=ex, quality=95)), 'edited.png': ('PNG', {}), 'anim.gif': ('GIF', dict(save_all=True, append_images=[still().rotate(180)], duration=80, loop=0))}
        for n, (fmt, kw) in fs.items(): still().save(os.path.join(tmp, n), fmt, **kw)
        x.click('[data-sheet="mine"]')
        xm = lambda: x.evaluate('window.__mecam.pack.user.stickers.map((s) => s.name)')
        x.evaluate("localStorage.setItem('mecam-claude:bgOpts', JSON.stringify({ auto: false, tol: 40 }))"); x.reload(wait_until='networkidle'); x.click('[data-sheet="mine"]')
        x.set_input_files('#inImg2', [os.path.join(tmp, n) for n in fs])
        settle(lambda: len(xm()) == 3)
        x.evaluate("""() => { const r = {}; for (const s of window.__mecam.pack.user.stickers) if (s.name !== 'photo') r[s.id] = { fringe: 0, ops: [{ k: 'wand', x: 0.1, y: 0.5, tol: 60, rgb: [255, 0, 0] }] }; localStorage.setItem('mecam-claude:cutEdits', JSON.stringify(r)); }""")
        with x.expect_download(timeout=60000) as dl: x.click('#btnExportMine')
        shared = os.path.join(tmp, 'shared.zip'); dl.value.save_as(shared)
        with zipfile.ZipFile(shared) as z:
            st = {q['name']: q for q in json.loads(z.read('manifest.json'))['stickers']}
            raw = {n: z.read(q['file']) for n, q in st.items()}
        def reds(b):
            im = Image.open(io.BytesIO(b)); n = 0
            for k in range(getattr(im, 'n_frames', 1)):
                im.seek(k); n += sum(1 for q in im.convert('RGBA').tobytes()[::4] if q > 150)
            return n, getattr(im, 'n_frames', 1)
        check('export: erased part of a still is really gone', set(raw) == {'photo', 'edited', 'anim'} and reds(raw['edited'])[0] == 0, {k: len(v) for k, v in raw.items()})
        # frame 2 is turned round, so red is on the other side there and the eraser rightly leaves it
        check('export: erased part of an animation is gone, still animated', st['anim']['animated'] and reds(raw['anim'])[1] == 2 and reds(raw['anim'])[0] == 5000, (st['anim'], reds(raw['anim'])))
        check('export: no photo metadata', b'SECRET-PLACE' in open(os.path.join(tmp, 'photo.jpg'), 'rb').read() and b'SECRET-PLACE' not in raw['photo'])
        frames = lambda: x.evaluate("window.__mecam.pack.anims.get(window.__mecam.pack.user.stickers[5]?.id)?.frames.length ?? 0")
        x.set_input_files('#inPackZip', shared); settle(lambda: len(xm()) == 6 and frames() > 0)
        check('export can be imported again, animation still moves', len(xm()) == 6 and frames() == 2, (xm(), frames()))

        # a sound that cannot be saved must leave the old one in place
        import wave
        wav = os.path.join(tmp, 'mine.wav')
        with wave.open(wav, 'wb') as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(8000); w.writeframes(b'\0\0' * 800)
        slot = "(window.__mecam.pack.user.sounds.find((s) => s.slot === 1))"
        x.set_input_files('[data-psnd="1"]', wav); settle(lambda: x.evaluate(slot + '.fileName') == 'mine.wav')
        key = x.evaluate(slot + '.blobKey')
        x.evaluate("window.__put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { throw new DOMException('full', 'QuotaExceededError'); }; 0")
        x.set_input_files('[data-psnd="1"]', wav); settle(lambda: '存' in x.inner_text('#toast'), 8); time.sleep(1)
        x.evaluate("IDBObjectStore.prototype.put = window.__put; 0"); x.reload(wait_until='networkidle')
        settle(lambda: x.evaluate('window.__mecam.pack.user.sounds.length') == 8)
        kept = x.evaluate("""(k) => new Promise((r) => { const o = indexedDB.open('mecam-claude'); o.onsuccess = () => { const g = o.result.transaction('blobs').objectStore('blobs').get(k); g.onsuccess = () => r(!!g.result); }; })""", key)
        check('storage full: the old sound is kept', x.evaluate(slot + '.blobKey') == key and kept, (key, kept))
        x.context.close()

        # camera on, model still loading: it can be switched off; a slow start does not come back to life
        q = page()
        q.route('**/models/hand_landmarker.task', lambda r: (time.sleep(2), r.continue_()))
        q.click('#sGo'); until(q, "document.getElementById('stateTxt').textContent.includes('摄像头已开')")
        check('model loading: says the camera is on, can be stopped', q.is_enabled('#sGo') and '关闭' in q.inner_text('#sGo'), q.inner_text('#sGo'))
        q.click('#sGo'); time.sleep(5)
        check('stopped while loading: camera is off and stays off', q.evaluate("!window.__mecam.running && !document.getElementById('video').srcObject"))
        q.unroute('**/models/hand_landmarker.task')
        q.click('#sGo'); until(q, 'window.__mecam.running')
        q.evaluate("window.__s = document.getElementById('video').srcObject; const s = document.getElementById('sCam'); s.value = s.options[1].value; s.dispatchEvent(new Event('change'))")
        until(q, "window.__mecam.running && document.getElementById('video').srcObject && document.getElementById('video').srcObject !== window.__s")
        check('choosing another camera switches at once, old one released', q.evaluate("window.__s.getTracks().every((t) => t.readyState === 'ended')"))
        q.evaluate("window.dispatchEvent(new Event('pagehide'))")
        check('leaving the page stops everything', q.evaluate("!window.__mecam.running && !document.getElementById('video').srcObject"))
        q.context.close()

        d = page("navigator.mediaDevices.getUserMedia=()=>Promise.reject(new DOMException('Permission denied','NotAllowedError'))")
        d.click('#sGo'); d.wait_for_selector('#error', state='visible')
        box = d.locator('#error').bounding_box()
        check('camera denied: explained in Chinese, on screen', '权限' in d.inner_text('#error') and box['y'] + box['height'] < 900, d.inner_text('#error'))
        shot(d, 'denied'); d.context.close()

        m = page(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, device_scale_factor=2)
        bar = m.evaluate("(() => { const e = document.getElementById('ctrlBar'); return [e.scrollWidth, e.clientWidth, document.documentElement.scrollWidth] })()")
        check('phone: controls fit, no sideways scroll', bar[0] <= bar[1] + 1 and bar[2] <= 390, bar)
        shot(m, 'phone'); m.context.close()
        check('no page or console errors', not errors, errors[:4])
        check('only talks to its own address', hosts == {'127.0.0.1:5175'}, hosts)
        b.close()
finally:
    srv.terminate()
print('all passed' if not bad else f'{bad} failed')
sys.exit(1 if bad else 0)
