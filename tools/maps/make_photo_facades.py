# Cut tileable facade textures out of street photos (Wikimedia Commons, see facades.json in the
# photo folder): each module's quad is mapped to a rectangle (bilinear quad warp), the edges are
# cross-faded so the tile repeats without a seam, and the colours are evened out.
#   python3 tools/maps/make_photo_facades.py <photo_dir> <out_dir>
# Writes <name>.jpg per module and photo_facades.json (tile sizes in metres, kind, source).
import json, os, sys
from PIL import Image, ImageFilter, ImageOps, ImageStat
src_dir, out_dir = sys.argv[1], sys.argv[2]
os.makedirs(out_dir, exist_ok=True)
spec = json.load(open(os.path.join(src_dir, "facades.json")))
photos = {json.loads(l)["title"][5:].replace(" ", "_").replace(",", ""): json.loads(l) for l in open(os.path.join(src_dir, "photos.jsonl"))}
meta = {}
for m in spec["modules"]:
    im = Image.open(os.path.join(src_dir, m["src"])).convert("RGB")
    k = max(im.size) / 1000.0
    (ulx, uly), (llx, lly), (lrx, lry), (urx, ury) = m["quad"]
    data = (ulx * k, uly * k, llx * k, lly * k, lrx * k, lry * k, urx * k, ury * k)
    w, h = m["px"]
    tile = im.transform((w, h), Image.QUAD, data, resample=Image.BICUBIC)
    # seamless horizontally: blend a strip of the left edge into the right edge
    band = max(8, w // 24)
    left = tile.crop((0, 0, band, h)); right = tile.crop((w - band, 0, w, h))
    mask = Image.linear_gradient("L").rotate(90, expand=True).resize((band, h))
    tile.paste(Image.composite(left, right, mask), (w - band, 0))
    # even out the light a little (photos have sun/shade gradients)
    tile = ImageOps.autocontrast(tile, cutoff=0.5)
    tile = tile.filter(ImageFilter.UnsharpMask(radius=1.2, percent=60, threshold=2))
    tile.save(os.path.join(out_dir, m["name"] + ".jpg"), quality=90)
    p = photos.get(m["src"].replace(",", ""), {})
    meta[m["name"]] = {"tile_m": m["tile_m"], "kind": "ground" if m["name"].startswith(("shop_", "ground_")) else "upper",
                       "source": p.get("page"), "author": p.get("artist"), "license": p.get("license")}
    print("wrote", m["name"], tile.size)
json.dump(meta, open(os.path.join(out_dir, "photo_facades.json"), "w"), indent=1)
