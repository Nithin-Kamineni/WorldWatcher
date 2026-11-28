"""Download every candidate (resumable), then write a 640px thumbnail per image."""
import json, sys, os, time, urllib.request, concurrent.futures as cf
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
M, RAW, TH = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(RAW, exist_ok=True); os.makedirs(TH, exist_ok=True)
cands = json.load(open(os.path.join(M, "candidates.json"), encoding="utf-8"))
def one(c):
    dst = os.path.join(RAW, f"{c['cid']}.{c['ext']}")
    for attempt in range(3):
        try:
            if not os.path.exists(dst) or os.path.getsize(dst) == 0:
                req = urllib.request.Request(c["url"], headers={"User-Agent": "Mozilla/5.0 (WorldWatcher personal map library)"})
                data = urllib.request.urlopen(req, timeout=60).read()
                with open(dst, "wb") as f: f.write(data)
            th = os.path.join(TH, f"{c['cid']}.jpg")
            if not os.path.exists(th):
                with Image.open(dst) as im:
                    im = im.convert("RGB"); im.thumbnail((640, 640)); im.save(th, quality=82)
            return c["cid"], "ok"
        except Exception as e:
            err = repr(e); time.sleep(1 + attempt)
    return c["cid"], "fail " + err[:120]
fails = []
with cf.ThreadPoolExecutor(8) as ex:
    for n, (cid, st) in enumerate(ex.map(one, cands), 1):
        if st != "ok": fails.append((cid, st))
        if n % 200 == 0: print(n, "done", len(fails), "failed", flush=True)
json.dump(fails, open(os.path.join(M, "download_failures.json"), "w"))
print("total", len(cands), "failed", len(fails))
