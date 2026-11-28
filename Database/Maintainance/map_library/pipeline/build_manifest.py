"""Group classified images into maps + floors, copy keepers into the asset library, write manifest.

usage: build_manifest.py <scratch maps dir> <staging raw dir> <assets/maps/library dir> <manifest path> [--dry]
"""
import collections, hashlib, json, os, re, shutil, sys

M, RAW, LIB, OUT = sys.argv[1:5]
DRY = "--dry" in sys.argv
MIN_QUALITY = 3
MIN_SHORT_EDGE = 900

unique = {c["cid"]: c for c in json.load(open(os.path.join(M, "unique.json"), encoding="utf-8"))}
recs, bad = [], []
for fn in sorted(os.listdir(os.path.join(M, "results"))):
    if not fn.endswith(".json"):
        continue
    batch = fn[6:8]
    try:
        rows = json.load(open(os.path.join(M, "results", fn), encoding="utf-8"))
    except Exception as e:
        bad.append((fn, repr(e))); continue
    for r in rows:
        if r.get("cid") in unique:
            r["_batch"] = batch
            recs.append(r)
print("records", len(recs), "unreadable files", bad)

stats = collections.Counter()
keep = []
for r in recs:
    c = unique[r["cid"]]
    if r.get("verdict") != "battlemap":
        stats["reject:" + str(r.get("reject_reason"))] += 1; continue
    if (r.get("quality") or 0) < MIN_QUALITY:
        stats["drop:quality<3"] += 1; continue
    if min(c["w"], c["h"]) < MIN_SHORT_EDGE:
        stats["drop:short-edge"] += 1; continue
    keep.append(r)
stats["kept"] = len(keep)


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", (s or "").lower()).strip("-")


def group_key(r):
    c = unique[r["cid"]]
    name = slug(r.get("map_name")) or c["cid"]
    creator = slug(r.get("creator"))
    # A name the classifier INVENTED (no pin title) only groups within its own batch, so two
    # unrelated "Forest Clearing"s from different boards never become floors of one map.
    scope = "" if (c.get("title") or "").strip() else "b" + r["_batch"]
    return f"{name}|{creator}|{scope}"


groups = collections.defaultdict(list)
for r in keep:
    groups[group_key(r)].append(r)


def source_url(c):
    link = c.get("link") or ""
    if c["source"] == "czepeku-imgur":
        return "https://imgur.com/a/PFyevin"
    if link and not link.startswith(("www.pinterest", "pinterest")):
        return "https://" + link
    return f"https://www.pinterest.com/pin/{c['cid'].rsplit('-', 1)[1]}/"


SOURCE_LABEL = {"czepeku-imgur": "imgur:czepeku-first-50", "czepeku-pin": "pinterest:czepeku", "bljakobs-pin": "pinterest:bljakobs"}
maps, used_keys, big = [], set(), []
for key, rs in groups.items():
    # one image per (floor, time, variant): prefer gridless, then the larger image
    slots = {}
    for r in rs:
        c = unique[r["cid"]]
        sk = (slug(r.get("floor_label")) or "main", r.get("time") or "", slug(r.get("variant_note")))
        best = slots.get(sk)
        score = (not r.get("gridded"), c["w"] * c["h"], r.get("quality") or 0)
        if best is None or score > best[0]:
            slots[sk] = (score, r)
    rs = [v[1] for v in slots.values()]
    times = {r.get("time") for r in rs if r.get("time")}
    labels = {slug(r.get("floor_label")) or "main" for r in rs}
    rs.sort(key=lambda r: (r.get("floor_order") or 0, slug(r.get("floor_label")), {"day": 0, None: 1, "night": 2}.get(r.get("time"), 1)))
    if len(rs) > 8:
        big.append((key, len(rs)))
    floors = []
    for r in rs:
        c = unique[r["cid"]]
        label = (r.get("floor_label") or "Main").strip()
        parts = [] if (label.lower() == "main" and len(labels) == 1) else [label]
        if len(times) > 1 and r.get("time"):
            parts.append(r["time"].title())
        if r.get("variant_note") and slug(r["variant_note"]) not in ("gridded", "gridless"):
            parts.append(str(r["variant_note"]).strip().title())
        if len(parts) > 1 and parts[0].lower() == "main":
            parts = parts[1:]
        name = " · ".join(parts) or "Main"
        src = os.path.join(RAW, f"{c['cid']}.{c['ext']}")
        floors.append(dict(cid=c["cid"], name=name, src=src, ext=c["ext"], width=c["w"], height=c["h"],
                           gridded=bool(r.get("gridded")), source_url=source_url(c), title=c.get("title")))
    lead = max(rs, key=lambda r: ((r.get("floor_order") or 0) == 0, r.get("time") != "night", r.get("quality") or 0))
    tags = set()
    for r in rs:
        tags.update(t.strip().lower() for t in (r.get("tags") or []) if ":" in t)
    tags = {t for t in tags if not t.startswith("floors:")}
    tags.add("floors:multi" if len(labels) > 1 else "floors:single")
    for t in times:
        tags.add(f"light:{t}")
    settings = collections.Counter(r.get("setting") for r in rs if r.get("setting"))
    base = slug(lead.get("map_name")) or lead["cid"]
    mkey, n = base, 2
    while mkey in used_keys:
        mkey, n = f"{base}-{n}", n + 1
    used_keys.add(mkey)
    lc = unique[lead["cid"]]
    maps.append(dict(key=mkey, name=(lead.get("map_name") or "Untitled map").strip(), description=lead.get("description"),
                     setting=settings.most_common(1)[0][0] if settings else None, creator=lead.get("creator"),
                     source=SOURCE_LABEL[lc["source"]], source_url=source_url(lc), tags=sorted(tags), floors=floors))

# Reviewer decisions for near-identical names: re-partition those maps' images.
DEC = os.path.join(M, "collision_decisions.json")
if os.path.exists(DEC):
    by_cid = {f["cid"]: (m, f) for m in maps for f in m["floors"]}
    merged = split = 0
    for d in json.load(open(DEC, encoding="utf-8")):
        cids = [fl["cid"] for g in d["groups"] for fl in g["floors"]]
        if not cids or any(c not in by_cid for c in cids):
            print("skip decision", d.get("set"), "unknown cid"); continue
        old = {id(by_cid[c][0]): by_cid[c][0] for c in cids}
        for o in old.values():
            if o in maps: maps.remove(o)
        for g in d["groups"]:
            fls = sorted((fl for fl in g["floors"] if not fl.get("drop")), key=lambda fl: fl["order"])
            if not fls: continue
            src_maps = [by_cid[fl["cid"]][0] for fl in fls]
            lead = src_maps[0]
            floors = []
            for fl in fls:
                f = dict(by_cid[fl["cid"]][1]); f["name"] = fl["floor_name"] if len(fls) > 1 else "Main"; floors.append(f)
            tags = set().union(*(set(m["tags"]) for m in src_maps)) - {"floors:single", "floors:multi"}
            tags.add("floors:multi" if len({f["name"].split(" · ")[0] for f in floors}) > 1 else "floors:single")
            nk = slug(g["name"]) or lead["key"]
            n = 2
            while nk in used_keys and nk not in {m["key"] for m in old.values()}:
                nk, n = f"{slug(g['name'])}-{n}", n + 1
            used_keys.add(nk)
            maps.append(dict(lead, key=nk, name=g["name"].strip(), tags=sorted(tags), floors=floors))
        merged += len(old) - len(d["groups"])
    # keys must stay unique after re-partitioning
    seen_keys = collections.Counter()
    for m in maps:
        seen_keys[m["key"]] += 1
        if seen_keys[m["key"]] > 1: m["key"] = f"{m['key']}-{seen_keys[m['key']]}"
    print("collision decisions applied; maps merged away:", merged)

maps.sort(key=lambda m: m["name"].lower())
print(dict(stats))
print("maps", len(maps), "floors", sum(len(m["floors"]) for m in maps),
      "multi-floor maps", sum(1 for m in maps if len(m["floors"]) > 1), "groups > 8 images", big[:10])

if DRY:
    json.dump(maps, open(os.path.join(M, "manifest_preview.json"), "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    sys.exit(0)

os.makedirs(LIB, exist_ok=True)
for m in maps:
    for f in m["floors"]:
        h = hashlib.sha256(open(f["src"], "rb").read()).hexdigest()
        f["file"] = f"{h}.{f['ext']}"
        f["sha256"] = h
        f["filename"] = f"{m['key']}--{slug(f['name'])}.{f['ext']}"
        dst = os.path.join(LIB, f["file"])
        if not os.path.exists(dst):
            shutil.copyfile(f["src"], dst)
        for k in ("src", "ext", "cid"):
            f.pop(k)
os.makedirs(os.path.dirname(OUT), exist_ok=True)
json.dump({"version": 1,
           "note": "Battle-map library. Images are git-ignored under assets/maps/library; personal-use licences - "
                   "see each map's source_url. Seed with scripts/seed_map_library.py.",
           "maps": maps}, open(OUT, "w", encoding="utf-8"), indent=1, ensure_ascii=False)
print("wrote", OUT)
