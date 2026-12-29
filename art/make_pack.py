"""
Draws the built-in sticker pack and synthesises its sounds. Everything here is original to Mecam:
no picture, recording or character from anyone else is used.

  小奶盒 (Milky)  a milk carton with arms and legs
  饼干仔 (Bikkie)  a round biscuit, the easter egg

usage: python3 art/make_pack.py [out_dir]      needs: pip install playwright pillow numpy ; Chrome
"""
import io, json, math, os, sys, wave
import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), '..', 'public', 'packs', 'default')
INK, MILK, SHADE, BLUE, DEEP, PINK, RED = '#23303F', '#FFFDF7', '#E3EAF0', '#6FB7E9', '#3F8CC6', '#F6A9B4', '#D9525E'
LINE = f'stroke="{INK}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"'


def limb(pts, w=26, col=MILK):
    d = f'M{pts[0][0]} {pts[0][1]} Q{pts[1][0]} {pts[1][1]} {pts[2][0]} {pts[2][1]}'
    return f'<path d="{d}" fill="none" stroke="{INK}" stroke-width="{w + 17}" stroke-linecap="round"/><path d="{d}" fill="none" stroke="{col}" stroke-width="{w}" stroke-linecap="round"/>'


def eyes(kind, y=300, dx=52, cx=300):
    l, r = cx - dx, cx + dx
    arc = lambda x, up: f'<path d="M{x-20} {y+ (8 if up else -4)} Q{x} {y + (-20 if up else 18)} {x+20} {y + (8 if up else -4)}" fill="none" {LINE}/>'
    dot = lambda x: f'<ellipse cx="{x}" cy="{y}" rx="13" ry="17" fill="{INK}"/><circle cx="{x+4}" cy="{y-6}" r="5" fill="#fff"/>'
    squeeze = lambda x, s: f'<path d="M{x - s*16} {y-15} L{x + s*12} {y} L{x - s*16} {y+15}" fill="none" {LINE}/>'
    star = lambda x: '<polygon points="%s" fill="%s"/>' % (' '.join(f'{x + (24 if i % 2 == 0 else 10) * math.sin(i * math.pi / 5):.1f},{y - (24 if i % 2 == 0 else 10) * math.cos(i * math.pi / 5):.1f}' for i in range(10)), INK)
    return {'dot': dot(l) + dot(r), 'happy': arc(l, True) + arc(r, True), 'closed': arc(l, False) + arc(r, False),
            'squeeze': squeeze(l, 1) + squeeze(r, -1), 'wink': dot(l) + arc(r, True), 'star': star(l) + star(r),
            'side': dot(l + 12) + dot(r + 12), 'flat': f'<path d="M{l-18} {y} h36 M{r-18} {y} h36" {LINE}/>'}[kind]


def mouth(kind, y=345, cx=300):
    big = f'<path d="M{cx-44} {y-8} Q{cx} {y-20} {cx+44} {y-8} Q{cx+40} {y+58} {cx} {y+58} Q{cx-40} {y+58} {cx-44} {y-8}Z" fill="{INK}" {LINE}/><path d="M{cx-24} {y+44} Q{cx} {y+20} {cx+24} {y+44} Q{cx} {y+58} {cx-24} {y+44}Z" fill="{RED}"/>'
    return {'smile': f'<path d="M{cx-22} {y} Q{cx} {y+24} {cx+22} {y}" fill="none" {LINE}/>', 'laugh': big,
            'tongue': f'<path d="M{cx-26} {y} Q{cx} {y+20} {cx+26} {y}" fill="none" {LINE}/><path d="M{cx-10} {y+10} v18 a12 12 0 0 0 24 0 v-22" fill="{RED}" {LINE}/>',
            'o': f'<ellipse cx="{cx}" cy="{y+14}" rx="14" ry="18" fill="{INK}"/>', 'flat': f'<path d="M{cx-18} {y+8} h36" {LINE}/>',
            'cat': f'<path d="M{cx-26} {y} q13 18 26 0 q13 18 26 0" fill="none" {LINE}/>'}[kind]


def carton(eye, mth, back='', front='', legs=None, tilt=0, extra=''):
    legs = legs or limb([(262, 470), (258, 500), (254, 530)]) + limb([(338, 470), (342, 500), (346, 530)])
    body = f'''
      <path d="M190 210 L230 120 H370 L410 210 V455 Q410 480 385 480 H215 Q190 480 190 455Z" fill="{MILK}" {LINE}/>
      <path d="M190 210 L230 120 H370 L410 210Z" fill="{BLUE}" {LINE}/>
      <path d="M232 84 h136 v38 h-136Z" fill="{DEEP}" {LINE}/>
      <path d="M194 410 q27 -26 54 0 t54 0 t54 0 t50 0 V455 Q406 476 385 476 H215 Q194 476 194 455Z" fill="{BLUE}"/>
      <path d="M384 226 V404" stroke="{SHADE}" stroke-width="16" stroke-linecap="round"/>
      <path d="M190 210 L230 120 H370 L410 210 V455 Q410 480 385 480 H215 Q190 480 190 455Z" fill="none" {LINE}/>
      <ellipse cx="222" cy="336" rx="17" ry="11" fill="{PINK}"/><ellipse cx="376" cy="336" rx="17" ry="11" fill="{PINK}"/>'''
    return f'<g transform="rotate({tilt} 300 320)">{legs}{back}{body}{eyes(eye)}{mouth(mth)}{front}{extra}</g>'


def biscuit(eye, mth, arms='', tilt=0):
    n = 14
    d = 'M' + ' '.join(f'{"" if i == 0 else "Q%.1f %.1f " % (300 + 186 * math.cos((i - .5) * 2 * math.pi / n), 310 + 186 * math.sin((i - .5) * 2 * math.pi / n))}{300 + 158 * math.cos(i * 2 * math.pi / n):.1f} {310 + 158 * math.sin(i * 2 * math.pi / n):.1f}' for i in range(n + 1)) + 'Z'
    chips = ''.join(f'<ellipse cx="{x}" cy="{y}" rx="{r}" ry="{r*.8}" fill="#6B3F2A"/>' for x, y, r in [(215, 235, 15), (300, 205, 12), (392, 250, 16), (205, 385, 13), (300, 432, 14), (398, 380, 12)])
    legs = limb([(262, 455), (258, 490), (252, 525)], col='#D79A55') + limb([(338, 455), (342, 490), (348, 525)], col='#D79A55')
    return f'<g transform="rotate({tilt} 300 320)">{legs}{arms}<path d="{d}" fill="#E8B46C" {LINE}/>{chips}<ellipse cx="215" cy="335" rx="18" ry="12" fill="{PINK}"/><ellipse cx="385" cy="335" rx="18" ry="12" fill="{PINK}"/>{eyes(eye)}{mouth(mth)}</g>'


def vsign(x, y, a):
    f = lambda t: f'<path d="M{x} {y} L{x + 46 * math.sin(math.radians(a + t)):.0f} {y - 46 * math.cos(math.radians(a + t)):.0f}" stroke="{INK}" stroke-width="31" stroke-linecap="round"/><path d="M{x} {y} L{x + 46 * math.sin(math.radians(a + t)):.0f} {y - 46 * math.cos(math.radians(a + t)):.0f}" stroke="{MILK}" stroke-width="14" stroke-linecap="round"/>'
    return f'<circle cx="{x}" cy="{y}" r="24" fill="{MILK}" {LINE}/>' + f(-22) + f(22)


DOWN = limb([(196, 330), (150, 360), (156, 410)]) + limb([(404, 330), (450, 360), (444, 410)])
UP = limb([(196, 320), (120, 290), (110, 200)]) + limb([(404, 320), (480, 290), (490, 200)])
BELLY = limb([(196, 330), (150, 400), (262, 418)]) + limb([(404, 330), (450, 400), (338, 418)])
HEAD = limb([(196, 320), (110, 250), (206, 170)]) + limb([(404, 320), (490, 250), (394, 170)])
CHEEK = limb([(196, 400), (170, 440), (232, 372)]) + limb([(404, 400), (430, 440), (368, 372)])
SIT = limb([(250, 470), (180, 500), (160, 520)]) + limb([(350, 470), (420, 500), (440, 520)])
TEARS = f'<path d="M206 306 q-22 26 -6 40 q18 -4 6 -40Z M394 306 q22 26 6 40 q-18 -4 -6 -40Z" fill="{BLUE}" stroke="{INK}" stroke-width="5"/>'
ZZZ = f'<g fill="none" {LINE}><path d="M440 150 h40 l-40 46 h40"/><path d="M500 84 h28 l-28 32 h28"/></g>'
HEARTS = ''.join(f'<path transform="translate({x} {y}) scale({s})" d="M0 14 C-34 -14 -18 -38 0 -20 C18 -38 34 -14 0 14Z" fill="{RED}" stroke="{INK}" stroke-width="7"/>' for x, y, s in [(130, 170, 1.1), (478, 130, 1.4), (500, 260, .9)])

STILLS = [  # id, name, role, svg
    ('laugh', '捧腹大笑', 'laugh', carton('squeeze', 'laugh', front=BELLY, tilt=-7)),
    ('headlaugh', '抱头大笑', 'laugh', carton('happy', 'laugh', front=HEAD, extra=TEARS)),
    ('point', '指你大笑', 'laugh', carton('happy', 'laugh', back=limb([(196, 330), (150, 400), (170, 430)]), front=limb([(404, 330), (470, 340), (530, 300)]), tilt=5)),
    ('back', '笑翻了', 'laugh', carton('squeeze', 'laugh', back=UP, extra=TEARS, tilt=24)),
    ('v', '比耶吐舌', 'fist', carton('wink', 'tongue', back=UP, front=vsign(110, 190, -8) + vsign(490, 190, 8))),
    ('hug', '张开双手', None, carton('happy', 'smile', back=limb([(196, 330), (120, 330), (70, 260)]) + limb([(404, 330), (480, 330), (530, 260)]))),
    ('stand', '站好', None, carton('dot', 'smile', back=DOWN)),
    ('arms', '抱臂', None, carton('side', 'flat', front=limb([(196, 340), (230, 420), (350, 392)]) + limb([(404, 340), (370, 420), (250, 398)]))),
    ('cheek', '托腮', None, carton('dot', 'cat', front=CHEEK, legs=SIT)),
    ('wow', '哇', None, carton('star', 'laugh', back=UP)),
    ('oh', '啊？', None, carton('dot', 'o', front=limb([(196, 340), (130, 380), (180, 440)]) + limb([(404, 400), (440, 440), (350, 372)]), tilt=-4)),
    ('sleep', '困了', None, carton('closed', 'o', back=DOWN, extra=ZZZ, tilt=8)),
    ('love', '爱你', None, carton('happy', 'smile', front=limb([(196, 340), (180, 440), (276, 400)]) + limb([(404, 340), (420, 440), (324, 400)]), extra=HEARTS)),
    ('meh', '无语', None, carton('flat', 'flat', back=DOWN)),
]


def dance(k):
    a = math.sin(k * 2 * math.pi)
    arms = limb([(196, 330), (120, 330 - 50 * a), (100, 330 - 130 * a)]) + limb([(404, 330), (480, 330 + 50 * a), (500, 330 + 130 * a)])
    return carton('happy', 'laugh', back=arms, tilt=10 * a)


def giggle(k):
    a = math.sin(k * 4 * math.pi)
    return f'<g transform="translate(0 {8 * a:.1f})">' + carton('squeeze', 'laugh', front=BELLY, tilt=-5 + 4 * a) + '</g>'


def bikkie(k):
    a = math.sin(k * 2 * math.pi)
    arms = limb([(160, 320), (90, 300 - 60 * a), (86, 220 - 40 * a)], col='#D79A55') + limb([(440, 320), (510, 300 + 60 * a), (514, 220 + 40 * a)], col='#D79A55')
    return biscuit('happy', 'laugh', arms, 14 * a)


BIK = limb([(160, 320), (90, 300), (86, 220)], col='#D79A55') + limb([(440, 320), (510, 300), (514, 220)], col='#D79A55')
ANIMS = [('giggle', '笑到发抖', 'laugh', giggle, 8), ('dance', '摇摆跳舞', None, dance, 12), ('bikkie-dance', '饼干仔跳舞', 'egg', bikkie, 12)]
EGG = [('bikkie', '饼干仔', 'egg', biscuit('dot', 'cat', BIK)), ('bikkie-v', '饼干仔眨眼', 'egg', biscuit('wink', 'tongue', BIK, 8))]

# ------------------------------------------------------------------ sounds
SR = 32000


def voice(f0, dur, formants, noise=0.02, env=None):
    """a small source-filter voice: a pitched buzz through a few resonances"""
    n = int(SR * dur); t = np.arange(n) / SR
    f = f0(t / dur) if callable(f0) else np.full(n, float(f0))
    ph = 2 * np.pi * np.cumsum(f) / SR
    out = np.zeros(n)
    fm = formants(t / dur) if callable(formants) else [(np.full(n, a), b, g) for a, b, g in formants]
    for h in range(1, 40):
        fh = f * h
        if fh.min() > SR * .45: break
        g = sum(gg / (1 + ((fh - fc) / bw) ** 2) for fc, bw, gg in fm)
        out += np.where(fh < SR * .45, np.sin(ph * h) * g / h ** .35, 0)
    out += np.random.default_rng(7).normal(0, noise, n)
    e = env(t / dur) if env else np.minimum(1, np.minimum(t / .012, (dur - t) / .06))
    return out * np.clip(e, 0, 1)


def norm(x, peak=.85): return x / max(1e-9, np.abs(x).max()) * peak
def gap(s): return np.zeros(int(SR * s))


AH, EE, OO = [(820, 130, 1), (1250, 160, .6), (2700, 250, .25)], [(330, 80, 1), (2300, 200, .7), (3000, 250, .4)], [(360, 80, 1), (800, 120, .5), (2300, 250, .1)]


def slide(a, b): return lambda k: [(p[0] + (q[0] - p[0]) * k, p[1], p[2]) for p, q in zip(a, b)]


def laugh(n, base=430, step=.17):
    parts = []
    for i in range(n):
        f = base * (1.12 - .12 * (i % 6) / 5) * (1 + .03 * math.sin(i * 2.1))
        parts += [norm(voice(lambda k, f=f: f * (1.12 - .25 * k), step * .62, AH, .05), .8 - .04 * (i % 6)), gap(step * .38)]
    return np.concatenate(parts)


def sounds():
    boing = lambda k: 260 + 420 * k + 60 * np.sin(k * 40) * (1 - k)
    return {
        1: ('咕噜', np.concatenate([norm(voice(lambda k, f=f: f * (1 + .7 * k), .11, OO), .8) if f else gap(.03) for f in (240, 0, 300, 0, 260, 0, 380)])),
        2: ('啵', norm(voice(lambda k: 320 + 900 * k ** 2, .13, OO, 0, lambda k: (1 - k) ** .6))),
        3: ('哇哦', norm(voice(lambda k: 330 + 330 * np.sin(np.pi * k * .85), .7, slide(OO, AH)))),
        4: ('嘿嘿', np.concatenate([norm(voice(lambda k: 560 - 120 * k, .14, EE, .05)), gap(.06), norm(voice(lambda k: 500 - 130 * k, .2, EE, .05), .75)])),
        5: ('喵', norm(voice(lambda k: 520 + 260 * np.sin(np.pi * k ** .7), .62, slide(EE, AH), .01))),
        6: ('饼干仔', np.concatenate([norm(voice(boing, .32, EE, 0)), gap(.05), norm(voice(lambda k: 900 + 500 * np.sin(np.pi * k), .22, EE, .02), .7)])),
        7: ('大笑', laugh(12)),
        8: ('长笑', np.concatenate([laugh(18, 400, .15), norm(voice(lambda k: 380 + 260 * k, .5, slide(AH, EE), .06), .6), gap(.12), laugh(12, 450, .16)])),
    }


def main():
    for d in ('stickers', 'sounds'):
        os.makedirs(os.path.join(OUT, d), exist_ok=True)
    svg = lambda s: f'<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">{s}</svg>'
    man = []
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), headless=True, args=['--no-sandbox'])
        pg = b.new_page(viewport={'width': 600, 'height': 600})
        def shot(s):
            pg.set_content(f'<body style="margin:0;background:transparent">{svg(s)}</body>')
            return Image.open(io.BytesIO(pg.screenshot(omit_background=True))).convert('RGBA')
        def add(i, name, role, file, anim, group):
            e = {'id': i, 'name': name, 'file': file, 'animated': anim, 'mime': 'image/webp', 'group': group}
            if role: e['role'] = role
            man.append(e)
        for i, name, role, fn, n in ANIMS:
            fr = [shot(fn(k / n)).resize((360, 360), Image.LANCZOS) for k in range(n)]
            fr[0].save(os.path.join(OUT, 'stickers', i + '.webp'), save_all=True, append_images=fr[1:], duration=80, loop=0, quality=88, method=4)
            add(i, name, role, f'stickers/{i}.webp', True, 'anim')
        for lst, group in ((STILLS, 'milky'), (EGG, 'bikkie')):
            for i, name, role, s in lst:
                im = shot(s); im.crop(im.getbbox()).save(os.path.join(OUT, 'stickers', i + '.webp'), quality=92, method=6)
                add(i, name, role, f'stickers/{i}.webp', False, group)
        b.close()
    snd = []
    for slot, (label, x) in sounds().items():
        with wave.open(os.path.join(OUT, 'sounds', f's{slot}.wav'), 'wb') as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes((np.clip(x, -1, 1) * 32000).astype('<i2').tobytes())
        snd.append({'slot': slot, 'label': label, 'file': f'sounds/s{slot}.wav', 'rate': 1, 'gain': 1})
    json.dump({'schema': 1, 'id': 'default', 'version': 5, 'name': '小奶盒 Milky', 'stickers': man, 'sounds': snd,
               'groups': [{'id': 'anim', 'name': '动图'}, {'id': 'milky', 'name': '小奶盒'}, {'id': 'bikkie', 'name': '饼干仔'}],
               'rights': {'status': 'original', 'source': 'art/make_pack.py', 'notes': 'Original to Mecam, MIT like the code.'}},
              open(os.path.join(OUT, 'manifest.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)


if __name__ == '__main__':
    main()
