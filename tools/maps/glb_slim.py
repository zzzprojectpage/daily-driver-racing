# Re-encode a GLB's opaque PNG textures as JPEG (quality 90) to cut file size; images that use
# alpha stay PNG. Geometry and materials are unchanged.
#   python3 tools/maps/glb_slim.py in.glb out.glb
import io, json, struct, sys
from PIL import Image
src, dst = sys.argv[1], sys.argv[2]
b = open(src, 'rb').read()
l = struct.unpack('<I', b[12:16])[0]; j = json.loads(b[20:20 + l]); bin0 = 20 + l + 8
views = j['bufferViews']; data = []
for bv in views:
    o = bin0 + bv.get('byteOffset', 0); data.append(b[o:o + bv['byteLength']])
saved = 0
for im in j.get('images', []):
    if im.get('mimeType') != 'image/png':
        continue
    i = im['bufferView']; img = Image.open(io.BytesIO(data[i])); img.load()
    if img.mode in ('RGBA', 'LA', 'P'):
        rgba = img.convert('RGBA')
        if rgba.getchannel('A').getextrema()[0] < 250:
            continue
        img = rgba.convert('RGB')
    out = io.BytesIO(); img.convert('RGB').save(out, 'JPEG', quality=90, optimize=True)
    if out.tell() < len(data[i]):
        saved += len(data[i]) - out.tell()
        data[i] = out.getvalue(); im['mimeType'] = 'image/jpeg'
buf = bytearray()
for bv, d in zip(views, data):
    while len(buf) % 4: buf.append(0)
    bv['byteOffset'] = len(buf); bv['byteLength'] = len(d); buf += d
while len(buf) % 4: buf.append(0)
j['buffers'][0]['byteLength'] = len(buf)
js = json.dumps(j, separators=(',', ':')).encode(); js += b' ' * ((4 - len(js) % 4) % 4)
tot = 12 + 8 + len(js) + 8 + len(buf)
open(dst, 'wb').write(struct.pack('<III', 0x46546C67, 2, tot) + struct.pack('<I', len(js)) + b'JSON' + js + struct.pack('<I', len(buf)) + b'BIN\x00' + buf)
print(f"saved {saved / 2**20:.1f} MB -> {dst} {tot / 2**20:.1f} MB")
