# Cap every texture in a GLB at N px (default 2048); geometry and materials stay byte-identical.
import json,struct,sys,io
from PIL import Image
src,dst,cap=sys.argv[1],sys.argv[2],int(sys.argv[3]) if len(sys.argv)>3 else 2048
b=open(src,'rb').read()
l=struct.unpack('<I',b[12:16])[0]; j=json.loads(b[20:20+l]); bin0=20+l+8
assert len(j['buffers'])==1
views=j['bufferViews']; data=[]
for bv in views:
    o=bin0+bv.get('byteOffset',0); data.append(b[o:o+bv['byteLength']])
for im in j.get('images',[]):
    i=im['bufferView']; img=Image.open(io.BytesIO(data[i])); img.load()
    print('image',i,img.size,im.get('mimeType'))
    if max(img.size)>cap:
        s=cap/max(img.size); img=img.resize((round(img.width*s),round(img.height*s)),Image.LANCZOS)
        out=io.BytesIO()
        if im.get('mimeType')=='image/jpeg': img.convert('RGB').save(out,'JPEG',quality=92)
        else: img.save(out,'PNG',optimize=True)
        print('  ',len(data[i])//1024,'->',out.tell()//1024,'KB',img.size); data[i]=out.getvalue()
buf=bytearray()
for bv,d in zip(views,data):
    while len(buf)%4: buf.append(0)
    bv['byteOffset']=len(buf); bv['byteLength']=len(d); buf+=d
while len(buf)%4: buf.append(0)
j['buffers'][0]['byteLength']=len(buf)
js=json.dumps(j,separators=(',',':')).encode(); js+=b' '*((4-len(js)%4)%4)
tot=12+8+len(js)+8+len(buf)
open(dst,'wb').write(struct.pack('<III',0x46546C67,2,tot)+struct.pack('<I',len(js))+b'JSON'+js+struct.pack('<I',len(buf))+b'BIN\x00'+buf)
print('wrote',dst,tot//2**20,'MB')
