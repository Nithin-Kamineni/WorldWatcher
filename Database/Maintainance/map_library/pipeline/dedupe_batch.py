"""dHash near-duplicate removal (keep highest resolution), then title-sorted batches."""
import json, os, re, sys
from PIL import Image, ImageStat
M = sys.argv[1]; NB = int(sys.argv[2])
cands = json.load(open(os.path.join(M, "candidates.json"), encoding="utf-8"))
def dhash(p, n=16):
    im = Image.open(p).convert("L").resize((n + 1, n), Image.LANCZOS)
    px = list(im.getdata()); bits = 0
    for r in range(n):
        for c in range(n):
            bits = (bits << 1) | (px[r * (n + 1) + c] > px[r * (n + 1) + c + 1])
    return bits
for c in cands:
    c["thumb"] = os.path.join(M, "thumbs", c["cid"] + ".jpg").replace("\\", "/")
    c["dh"] = dhash(c["thumb"])
    c["lum"] = ImageStat.Stat(Image.open(c["thumb"]).convert("L")).mean[0]
# prefer: larger pixel count, then imgur/czepeku over reposts
rank = {"czepeku-imgur": 0, "czepeku-pin": 1, "bljakobs-pin": 2}
cands.sort(key=lambda c: (-(c["w"] * c["h"]), rank[c["source"]]))
kept, dupes = [], {}
for c in cands:
    hit = next((k for k in kept if bin(k["dh"] ^ c["dh"]).count("1") <= 20 and abs(c["w"]/c["h"] - k["w"]/k["h"]) < 0.08 and abs(c["lum"] - k["lum"]) <= 25), None)
    if hit: dupes.setdefault(hit["cid"], []).append(c["cid"])
    else: kept.append(c)
print("candidates", len(cands), "unique", len(kept), "dupes removed", sum(len(v) for v in dupes.values()))
def norm(t):
    t = re.sub(r"(?i)\b(a |by )?czepeku\b|battle ?map|dnd|d&d|\bmap\b|[-!|:()\[\]]", " ", t or "")
    return re.sub(r"\s+", " ", t).strip().lower() or "~"
kept.sort(key=lambda c: (norm(c["title"]), c["source"], c["cid"]))
for c in kept: c.pop("dh"); c.pop("lum")
json.dump({"dupes": dupes}, open(os.path.join(M, "dupes.json"), "w"))
size = -(-len(kept) // NB)
os.makedirs(os.path.join(M, "batches"), exist_ok=True)
for i in range(NB):
    chunk = kept[i*size:(i+1)*size]
    if not chunk: break
    rows = [{k: c[k] for k in ("cid", "thumb", "w", "h", "title", "link")} | {"desc": c["desc"][:160]} for c in chunk]
    json.dump(rows, open(os.path.join(M, "batches", f"batch_{i:02d}.json"), "w", encoding="utf-8"), indent=0, ensure_ascii=False)
json.dump(kept, open(os.path.join(M, "unique.json"), "w", encoding="utf-8"))
print("batches", min(NB, -(-len(kept)//size)), "size", size)
