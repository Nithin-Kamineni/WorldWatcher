"""Merge the three source listings into one candidate list (quality-filtered, deduped)."""
import json, sys, os
M = sys.argv[1]
MIN_LONG = 1500
out, seen = [], set()
def add(src, key, url, w, h, title, desc, link, ext):
    if not url or url in seen or max(w or 0, h or 0) < MIN_LONG:
        return
    seen.add(url)
    out.append(dict(cid=f"{src}-{key}", source=src, url=url, w=w, h=h, title=(title or '').strip(),
                    desc=(desc or '').strip(), link=link or '', ext=ext))
for src, fn in (("czepeku-pin", "pinterest_czepeku.json"), ("bljakobs-pin", "pinterest_bljakobs.json")):
    for p in json.load(open(os.path.join(M, fn), encoding="utf-8")):
        if not p.get("img"): continue
        ext = p["img"].rsplit(".", 1)[-1].lower()
        add(src, p["id"], "https://i.pinimg.com" + p["img"], p.get("w"), p.get("h"), p.get("t"), p.get("d"), p.get("link"), ext)
for i in json.load(open(os.path.join(M, "imgur_PFyevin.json"), encoding="utf-8"))["data"]["images"]:
    if i.get("animated"): continue
    add("czepeku-imgur", i["hash"], f"https://i.imgur.com/{i['hash']}{i['ext']}", i["width"], i["height"],
        i.get("title"), i.get("description"), "imgur.com/a/PFyevin", i["ext"].lstrip(".").lower())
json.dump(out, open(os.path.join(M, "candidates.json"), "w", encoding="utf-8"), indent=0)
from collections import Counter
print(len(out), Counter(c["source"] for c in out))
