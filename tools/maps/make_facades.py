# Facade, shopfront and leaf textures for OSM cities, painted over CC0 Poly Haven plaster/stone.
#   python3 tools/maps/make_facades.py <polyhaven_dir> <out_dir>
# facade_*: one tile = one window bay (3.4 m) x one floor (3.2 m), 512 px, repeats across walls.
# shop_*:   one tile = one bay (3.4 m) x the ground floor (4.2 m).
# leaves.jpg: leafy noise for tree canopies.
import os, random, sys
from PIL import Image, ImageDraw, ImageFilter
src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
for f in os.listdir(out):
    if f.endswith(".jpg"):
        os.remove(os.path.join(out, f))
S = 512
random.seed(11)

def plaster(name, tint, amount=0.55, size=(S, S)):
    base = Image.open(os.path.join(src, f"{name}_diff_1k.jpg")).convert("RGB").resize(size)
    return Image.blend(base, Image.new("RGB", size, tint), amount)

def shade(c, k):
    return tuple(max(0, min(255, int(v * k))) for v in c)

def glass(d, l, t, r, b, sky=(118, 140, 160), low=(52, 62, 72)):
    for yy in range(t, b):
        k = (yy - t) / max(1, b - t)
        d.line([(l, yy), (r, yy)], fill=tuple(int(sky[i] * (1 - k) + low[i] * k) for i in range(3)))

def m2p(x, y, h=3.2):  # metres (x from left, y from floor) -> pixels
    return int(x / 3.4 * S), int((h - y) / h * S)

def window(d, x0, w, sill, top, frame, wall, mull=True, transom=True, arch=False, pediment=False, shutters=None):
    l, t = m2p(x0, top); r, b = m2p(x0 + w, sill)
    d.rectangle([l - 12, t - 12, r + 12, b + 12], fill=shade(wall, 0.8))
    if arch:
        d.pieslice([l - 6, t - (r - l) // 2 - 6, r + 6, t + (r - l) // 2 + 6], 180, 360, fill=frame)
        d.pieslice([l, t - (r - l) // 2, r, t + (r - l) // 2], 180, 360, fill=(90, 104, 118))
    d.rectangle([l - 6, t - 6, r + 6, b + 6], fill=frame)
    glass(d, l, t, r, b)
    if mull:
        d.rectangle([(l + r) // 2 - 4, t, (l + r) // 2 + 4, b], fill=frame)
    if transom:
        yy = t + (b - t) // 3
        d.rectangle([l, yy - 3, r, yy + 3], fill=frame)
    d.rectangle([l - 18, b + 6, r + 18, b + 18], fill=shade(wall, 1.08))
    if pediment:
        d.polygon([(l - 22, t - 16), (r + 22, t - 16), ((l + r) // 2, t - 52)], fill=shade(wall, 1.1))
        d.line([(l - 22, t - 16), (r + 22, t - 16)], fill=shade(wall, 0.7), width=3)
    if shutters:
        sw = (r - l) // 2
        d.rectangle([l - 10 - sw, t - 4, l - 12, b + 4], fill=shutters)
        d.rectangle([r + 12, t - 4, r + 10 + sw, b + 4], fill=shutters)
        for yy in range(t, b, 10):
            d.line([(l - 10 - sw, yy), (l - 12, yy)], fill=shade(shutters, 0.75))
            d.line([(r + 12, yy), (r + 10 + sw, yy)], fill=shade(shutters, 0.75))

def save(img, name):
    img.filter(ImageFilter.GaussianBlur(0.5)).save(os.path.join(out, name + ".jpg"), quality=90)
    print("wrote", name)

# communist apartment blocks (bloc): concrete band under the windows; one variant with loggias
for name, tint, band in (("facade_bloc_cream", (226, 214, 190), (200, 192, 176)), ("facade_bloc_grey", (190, 188, 182), (160, 160, 156))):
    img = plaster("grey_plaster", tint, 0.6); d = ImageDraw.Draw(img)
    window(d, 0.55, 2.3, 0.95, 2.5, (236, 236, 232), tint)
    d.rectangle([0, m2p(0, 0.95)[1], S, m2p(0, 0.0)[1]], fill=band)
    d.line([(0, m2p(0, 0.95)[1]), (S, m2p(0, 0.95)[1])], fill=shade(band, 0.7), width=3)
    save(img, name)
img = plaster("grey_plaster", (214, 206, 188), 0.6); d = ImageDraw.Draw(img)
l, t = m2p(0.25, 2.85); r, b = m2p(3.15, 0.0)
d.rectangle([l, t, r, b], fill=(70, 66, 62))
window(d, 0.7, 2.0, 0.9, 2.5, (230, 230, 226), (70, 66, 62), transom=False)
d.rectangle([l, m2p(0, 1.05)[1], r, b], fill=(196, 188, 170))
for x in range(l, r, 6):
    d.line([(x, m2p(0, 1.05)[1]), (x, b)], fill=(182, 174, 156))
save(img, "facade_bloc_balcony")
# belle-epoque / neoclassical stone: pilasters, pediments or arches
for name, tint, ped in (("facade_stone_beige", (214, 196, 160), True), ("facade_stone_light", (230, 222, 204), False)):
    img = plaster("white_plaster_rough_01", tint, 0.6); d = ImageDraw.Draw(img)
    d.rectangle([0, 0, 34, S], fill=shade(tint, 1.06)); d.line([(34, 0), (34, S)], fill=shade(tint, 0.78), width=3)
    d.rectangle([S - 34, 0, S, S], fill=shade(tint, 1.06)); d.line([(S - 34, 0), (S - 34, S)], fill=shade(tint, 0.78), width=3)
    window(d, 0.95, 1.5, 0.75, 2.55, (236, 230, 216), tint, pediment=ped, arch=not ped)
    d.rectangle([0, S - 18, S, S], fill=shade(tint, 0.9))
    save(img, name)
# old-town plaster in colours with shutters
for name, tint, sh, base in (("facade_old_ochre", (222, 186, 120), (96, 74, 52), "yellow_plaster"), ("facade_old_rose", (220, 178, 166), (72, 88, 70), "white_plaster_rough_01")):
    img = plaster(base, tint, 0.55); d = ImageDraw.Draw(img)
    window(d, 1.15, 1.1, 0.8, 2.6, (236, 234, 228), tint, shutters=sh)
    d.rectangle([0, S - 12, S, S], fill=shade(tint, 0.86))
    save(img, name)
# interwar modernist: ribbon windows
img = plaster("white_plaster_rough_01", (232, 230, 224), 0.6); d = ImageDraw.Draw(img)
l, t = m2p(0.0, 2.45); r, b = m2p(3.4, 1.0)
d.rectangle([l, t - 8, r, b + 8], fill=(60, 64, 66)); glass(d, l, t, r, b)
for x in (S // 3, 2 * S // 3):
    d.rectangle([x - 4, t, x + 4, b], fill=(60, 64, 66))
save(img, "facade_modern_white")
# glass office curtain wall
img = Image.new("RGB", (S, S)); d = ImageDraw.Draw(img); glass(d, 0, 0, S, S, (128, 152, 170), (64, 82, 96))
for x in range(0, S + 1, S // 3):
    d.rectangle([x - 5, 0, x + 5, S], fill=(150, 156, 160))
d.rectangle([0, S - 70, S, S], fill=(92, 104, 112)); d.rectangle([0, S - 74, S, S - 66], fill=(150, 156, 160))
save(img, "facade_glass_office")
# shopfronts (ground floor, 4.2 m)
for name, sign in (("shop_dark", (40, 44, 50)), ("shop_red", (150, 40, 36)), ("shop_green", (40, 96, 70))):
    img = plaster("white_plaster_rough_01", (200, 190, 170), 0.5); d = ImageDraw.Draw(img)
    def p(x, y): return int(x / 3.4 * S), int((4.2 - y) / 4.2 * S)
    l, t = p(0.25, 3.0); r, b = p(3.15, 0.35)
    d.rectangle([l - 6, t - 6, r + 6, b], fill=(46, 48, 50))
    for yy in range(t, b):
        k = (yy - t) / max(1, b - t); c = int(40 + 50 * k)
        d.line([(l, yy), (r, yy)], fill=(c, c + 6, c + 12))
    d.rectangle([(l + r) // 2 - 3, t, (l + r) // 2 + 3, b], fill=(46, 48, 50))
    sl, st = p(0.2, 3.75); sr, sb = p(3.2, 3.2)
    d.rectangle([sl, st, sr, sb], fill=sign)
    d.rectangle([0, b, S, S], fill=(150, 146, 140))
    save(img, name)
# leaves: leafy noise for canopies
img = Image.new("RGB", (S, S), (46, 74, 30)); d = ImageDraw.Draw(img)
for _ in range(9000):
    x, y = random.randrange(S), random.randrange(S); r = random.randint(3, 9)
    g = random.randint(60, 120)
    d.ellipse([x - r, y - r, x + r, y + r], fill=(int(g * 0.55), g, int(g * 0.3)))
for _ in range(1500):
    x, y = random.randrange(S), random.randrange(S); r = random.randint(2, 6)
    d.ellipse([x - r, y - r, x + r, y + r], fill=(22, 36, 14))
img.filter(ImageFilter.GaussianBlur(0.8)).save(os.path.join(out, "leaves.jpg"), quality=90)
print("wrote leaves")
