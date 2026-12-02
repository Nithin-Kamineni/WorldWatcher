"""Atlas mode (map editor Phase 8): THE player filter (shared cases with the client), the link
resolver (live names, missing links, player redaction), the player endpoint never leaking GM
content, hero map, breadcrumb, entity search, world-level usage scope."""
import json
import uuid
from pathlib import Path

import psycopg2

from app.core.config import settings
from app.services.atlas_links import faction_fallback_colour, fnv1a
from app.services.atlas_visibility import player_document

CASES = Path(__file__).resolve().parents[2] / "Client" / "src" / "editor" / "core" / "atlas" / "playerFilter.cases.json"


def _sql(sql, params=()):
    conn = psycopg2.connect(
        host=settings.ww_db_host, port=settings.ww_db_port, user=settings.ww_db_user,
        password=settings.ww_db_password, dbname=settings.ww_db_name,
    )
    conn.autocommit = True
    try:
        cur = conn.cursor()
        cur.execute(sql, params)
        return cur.fetchall() if cur.description else None
    finally:
        conn.close()


def _layers(doc):
    return [layer["id"] for g in doc["groups"] for layer in g["layers"]]


def _case_sampler(case):
    """Plan/10 GLB2: a case's inline mask as a sampler (same rule as the vitest harness)."""
    m = case.get("unexplored")
    if not m:
        return None
    cell, rows = m["cell"], m["rows"]

    def sample(x, y):
        r, c = int(y // cell), int(x // cell)
        return 0 <= r < len(rows) and 0 <= c < len(rows[r]) and rows[r][c] == "1"

    return sample


def test_player_filter_shared_cases():
    cases = json.loads(CASES.read_text(encoding="utf-8"))["cases"]
    assert cases
    for c in cases:
        before = json.dumps(c["doc"], sort_keys=True)
        out = player_document(c["doc"], _case_sampler(c))
        assert json.dumps(c["doc"], sort_keys=True) == before, "never mutates"
        e = c["expect"]
        assert _layers(out) == e["layers"], c["name"]
        assert list(out["objects"].keys()) == e["objects"], c["name"]
        for coll in ("paths", "shapes", "labels", "overlays", "pins"):
            assert [it["id"] for it in out[coll]] == e[coll], (c["name"], coll)
        assert [{"id": r["id"], "name": r.get("name"), "factionId": r.get("factionId")} for r in out["regions"]] == e["regions"]
        assert [f'{t["layer"]}:{t["key"]}' for t in out["raster"]["tiles"]] == e["tiles"]
        assert ("raw" in out) == e["raw"]
        assert ('"gmOnly": true' in json.dumps(out)) == e["anyGmOnlyFlag"]
        # Plan 12 S6: the people record never reaches players; tiers, levels and layer params pass.
        if "people" in e:
            assert ("people" in out) == e["people"], c["name"]
        # Plan 12 S8: nor does the magic record.
        if "magic" in e:
            assert ("magic" in out) == e["magic"], c["name"]
        # Plan 12 S12: nor does the city record.
        if "city" in e:
            assert ("city" in out) == e["city"], c["name"]
        if "pinTiers" in e:
            assert {p["id"]: p.get("tier") for p in out["pins"]} == e["pinTiers"], c["name"]
        if "regionLevels" in e:
            assert {r["id"]: [r.get("level"), r.get("parentId")] for r in out["regions"]} == e["regionLevels"], c["name"]
        if "layerParams" in e:
            params = {layer["id"]: layer.get("params") for g in out["groups"] for layer in g["layers"]}
            for lid, want in e["layerParams"].items():
                assert params[lid] == want, (c["name"], lid)


def test_player_document_never_carries_battle_data():
    doc = {**json.loads(CASES.read_text(encoding="utf-8"))["cases"][0]["doc"], "walls": [{"id": "w1"}], "doors": [{"id": "d1", "secret": True}], "lights": [{"id": "q1", "gmOnly": True}]}
    out = player_document(doc)
    assert (out["walls"], out["doors"], out["lights"]) == ([], [], [])


def test_faction_colour_golden_matches_client():
    assert fnv1a("abc") == 0x1A47E90B
    assert faction_fallback_colour("11111111-1111-4111-8111-111111111111") == "#8a2f4f"


async def _project(client, ok, world, doc, name="Aldmark", **kw):
    body = {"world_id": world["id"], "mode": "atlas", "name": name, "width": 4096, "height": 2048, "document": doc}
    body.update(kw)
    return await ok(await client.post("/map-projects", json=body), 201)


def _seed_entities(world_id, campaign_id):
    art_gm, art_pl, npc, fac, note, quest = (str(uuid.uuid4()) for _ in range(6))
    _sql(
        "INSERT INTO articles (id, world_id, category, name, visibility, body) VALUES "
        "(%s, %s, 'location', 'Highcastle', 'player', '<p>The <b>white</b> city.</p>'),"
        "(%s, %s, 'location', 'The Hidden Vault', 'gm', '<p>Secret treasure here.</p>')",
        (art_pl, world_id, art_gm, world_id),
    )
    _sql(
        "INSERT INTO creatures (id, campaign_id, category, name, slug, profession, secrets, description) "
        "VALUES (%s, %s, 'npc', 'Mirela Voss', %s, 'Spymaster', 'Works for the cult', 'A sharp-eyed woman.')",
        (npc, campaign_id, f"mirela-{npc[:6]}"),
    )
    _sql("INSERT INTO factions (id, campaign_id, name, faction_type, color) VALUES (%s, %s, 'Kingdom of Aldmark', 'kingdom', '#3f7a3a')", (fac, campaign_id))
    _sql("INSERT INTO notes (id, campaign_id, name, body) VALUES (%s, %s, 'Session prep', 'the twist')", (note, campaign_id))
    _sql("INSERT INTO quests (id, campaign_id, name, status, notes) VALUES (%s, %s, 'Find the vault', 'active', 'gm only')", (quest, campaign_id))
    return {"art_pl": art_pl, "art_gm": art_gm, "npc": npc, "fac": fac, "note": note, "quest": quest}


async def test_resolve_links_live_names_missing_and_player_redaction(client, ok, world, campaign):
    e = _seed_entities(world["id"], campaign["id"])
    gone = str(uuid.uuid4())
    links = [
        {"type": "article", "id": e["art_pl"]}, {"type": "article", "id": e["art_gm"]},
        {"type": "npc", "id": e["npc"]}, {"type": "faction", "id": e["fac"]},
        {"type": "note", "id": e["note"]}, {"type": "quest", "id": e["quest"]},
        {"type": "npc", "id": gone},
    ]
    gm = await ok(await client.post("/atlas/links/resolve", json={"world_id": world["id"], "links": links}))
    by = {(r["type"], r["id"]): r for r in gm}
    assert by[("article", e["art_pl"])]["name"] == "Highcastle"
    assert by[("article", e["art_pl"])]["excerpt"] == "The white city."
    assert by[("article", e["art_gm"])]["excerpt"] == "Secret treasure here."
    assert by[("npc", e["npc"])]["campaign_name"] == "Test Campaign"
    assert by[("faction", e["fac"])]["colour"] == "#3f7a3a"
    assert by[("note", e["note"])]["missing"] is False
    assert by[("npc", gone)]["missing"] is True and by[("npc", gone)]["name"] is None

    # A rename shows up live - nothing was stored in the pin.
    _sql("UPDATE articles SET name = 'Highcastle-on-Vey' WHERE id = %s", (e["art_pl"],))
    again = await ok(await client.post("/atlas/links/resolve", json={"world_id": world["id"], "links": links[:1]}))
    assert again[0]["name"] == "Highcastle-on-Vey"

    pl = await ok(await client.post("/atlas/links/resolve", json={"world_id": world["id"], "links": links, "player": True}))
    pby = {(r["type"], r["id"]): r for r in pl}
    assert pby[("article", e["art_gm"])]["excerpt"] == ""  # GM-visibility article: name only
    assert pby[("article", e["art_gm"])]["player_visible"] is False
    assert pby[("article", e["art_pl"])]["excerpt"]
    assert pby[("npc", e["npc"])]["excerpt"] == "" and not pby[("npc", e["npc"])].get("facts")
    assert pby[("note", e["note"])]["missing"] is True  # notes never reach players
    dump = json.dumps(pl)
    for secret in ("Works for the cult", "Secret treasure", "the twist", "gm only"):
        assert secret not in dump

    # Another world's entities don't resolve here.
    other = await ok(await client.post("/worlds", json={"name": "Elsewhere"}), 201)
    foreign = await ok(await client.post("/atlas/links/resolve", json={"world_id": other["id"], "links": links[:3]}))
    assert all(r["missing"] for r in foreign)


async def test_player_endpoint_never_returns_gm_content(client, ok, world):
    case = json.loads(CASES.read_text(encoding="utf-8"))["cases"][0]
    doc = dict(case["doc"])
    doc["raster"] = {"tileSize": 512, "scale": 0.5, "tiles": []}  # tiles must exist on the server
    p = await _project(client, ok, world, doc)
    out = await ok(await client.get(f"/atlas/projects/{p['id']}/player"))
    assert "rendered_asset_id" not in out
    d = out["document"]
    assert [n["id"] for n in d["pins"]] == ["n1", "n5"]
    assert "colourPaint_gm" not in _layers(d) and "pins_gm" not in _layers(d)
    dump = json.dumps(d)
    for leak in ("The Veiled Court", "22222222-2222-4222-8222-222222222222", "Smuggler", "Hidden lairs", "trace-asset", "wonderdraft", '"gmOnly": true'):
        assert leak not in dump, leak
    view = await ok(await client.get(f"/atlas/projects/{p['id']}/view", params={"player": "true"}))
    assert view["rendered_asset_id"] is None
    assert [n["id"] for n in view["pins"]] == ["n1", "n5"]
    assert [l["id"] for l in view["layers"]] == ["regions_a", "pins_cities"]
    vdump = json.dumps(view)
    for leak in ("The Veiled Court", "22222222-2222-4222-8222-222222222222", '"gmOnly": true', "pins_gm"):
        assert leak not in vdump, leak
    gm_view = await ok(await client.get(f"/atlas/projects/{p['id']}/view"))
    assert len(gm_view["pins"]) == 6 and "pins_gm" in [l["id"] for l in gm_view["layers"]]
    # The GM read still has everything.
    full = await ok(await client.get(f"/map-projects/{p['id']}"))
    assert len(full["document"]["pins"]) == 6


async def test_view_mirrors_globe_projection(client, ok, world):
    """Plan/10 GLB3: the light view says whether a map is a 2:1 globe, for GMs and players."""
    base = {"schemaVersion": 1, "mode": "atlas", "raster": {"tileSize": 512, "scale": 0.5, "tiles": []}}
    flat = await _project(client, ok, world, {**base, "canvas": {"width": 4096, "height": 2048}}, name="Flat")
    globe = await _project(client, ok, world, {**base, "canvas": {"width": 4096, "height": 2048, "projection": "equirect"}}, name="Globe")
    for player in ("false", "true"):
        v = await ok(await client.get(f"/atlas/projects/{flat['id']}/view", params={"player": player}))
        assert v["projection"] == "flat"
        g = await ok(await client.get(f"/atlas/projects/{globe['id']}/view", params={"player": player}))
        assert g["projection"] == "equirect"
        assert g["canvas"]["projection"] == "equirect"
    # The document round-trips the field untouched.
    full = await ok(await client.get(f"/map-projects/{globe['id']}"))
    assert full["document"]["canvas"]["projection"] == "equirect"


async def test_overview_hero_breadcrumb_children(client, ok, world):
    doc = {"schemaVersion": 1, "mode": "atlas", "raster": {"tileSize": 512, "tiles": []}}
    a = await _project(client, ok, world, doc, name="Continent")
    b = await _project(client, ok, world, doc, name="Isles")
    region = await _project(client, ok, world, doc, name="The March", parent_project_id=a["id"])
    city = await _project(client, ok, world, doc, name="Highcastle", parent_project_id=region["id"])

    ov = await ok(await client.get(f"/atlas/worlds/{world['id']}"))
    assert [m["name"] for m in ov["maps"]] == ["Isles", "Continent"]  # top-level only, newest first
    assert ov["hero_id"] == b["id"] and ov["explicit_hero_id"] is None
    assert {m["name"]: m["child_count"] for m in ov["maps"]} == {"Isles": 0, "Continent": 1}

    ov = await ok(await client.put(f"/atlas/worlds/{world['id']}/hero", json={"project_id": a["id"]}))
    assert ov["hero_id"] == a["id"] == ov["explicit_hero_id"]
    other = await ok(await client.post("/worlds", json={"name": "Elsewhere 2"}), 201)
    r = await client.put(f"/atlas/worlds/{other['id']}/hero", json={"project_id": a["id"]})
    assert r.status_code == 422

    crumbs = await ok(await client.get(f"/atlas/projects/{city['id']}/breadcrumb"))
    assert [c["name"] for c in crumbs] == ["Continent", "The March", "Highcastle"]
    kids = await ok(await client.get(f"/atlas/projects/{a['id']}/children"))
    assert [k["name"] for k in kids] == ["The March"]

    # Deleting the hero falls back to the newest top-level map - its orphaned child (parent SET
    # NULL) is top-level now, and newer than "Isles".
    assert (await client.delete(f"/map-projects/{a['id']}")).status_code == 204
    ov = await ok(await client.get(f"/atlas/worlds/{world['id']}"))
    assert ov["explicit_hero_id"] is None and ov["hero_id"] == region["id"]


async def test_entity_search_spans_campaigns(client, ok, world, campaign):
    e = _seed_entities(world["id"], campaign["id"])
    c2 = await ok(await client.post("/campaigns", json={"world_id": world["id"], "name": "Second Campaign"}), 201)
    _sql("INSERT INTO factions (id, campaign_id, name) VALUES (%s, %s, 'Aldmark Exiles')", (str(uuid.uuid4()), c2["id"]))
    hits = await ok(await client.get("/atlas/entities", params={"world_id": world["id"], "q": "ald", "types": "faction"}))
    assert {h["campaign_name"] for h in hits} == {"Test Campaign", "Second Campaign"}
    assert hits[0]["name"] == "Aldmark Exiles"  # prefix match first
    npcs = await ok(await client.get("/atlas/entities", params={"world_id": world["id"], "q": "mirela", "types": "npc"}))
    assert [h["id"] for h in npcs] == [e["npc"]]


def test_item_usage_world_scope_constraint(world):
    # A row needs a campaign or a world (ED6a 13).
    _sql("INSERT INTO item_usage (world_id, kind, item_id, rolls) VALUES (%s, 'names', 't1', 1)", (world["id"],))
    try:
        _sql("INSERT INTO item_usage (kind, item_id) VALUES ('names', 't2')")
        raise AssertionError("scope-less usage row accepted")
    except psycopg2.errors.CheckViolation:
        pass
    try:
        _sql("INSERT INTO item_usage (world_id, kind, item_id) VALUES (%s, 'names', 't1')", (world["id"],))
        raise AssertionError("duplicate world-scoped row accepted")
    except psycopg2.errors.UniqueViolation:
        pass


async def test_children_drop_detail_maps_under_the_blackout_for_players(client, ok, world):
    """Plan/10 GLB8: a detail map's outline whose rect lies ENTIRELY under the parent's blackout is
    dropped from the player read of /children (the rule player_document applies to a territory's
    detail link); partly covered ones and rect-less ones stay; the GM read keeps everything."""
    from tests.test_unexplored import _project_with_mask

    parent = await _project_with_mask(client, ok, world)  # image x >= 1024 is unexplored
    doc = {"schemaVersion": 1, "mode": "atlas", "raster": {"tileSize": 512, "tiles": []}}

    def child(name, rect):
        d = {**doc, "parent": {"projectId": parent["id"], "rect": rect}} if rect else doc
        return _project(client, ok, world, d, name=name, parent_project_id=parent["id"])

    await child("A Hidden City", {"x": 2000, "y": 300, "width": 500, "height": 400})
    await child("B Known Town", {"x": 200, "y": 300, "width": 400, "height": 300})
    await child("C Border Fort", {"x": 900, "y": 300, "width": 400, "height": 300})
    await child("D No Rect", None)

    gm = await ok(await client.get(f"/atlas/projects/{parent['id']}/children"))
    assert [k["name"] for k in gm] == ["A Hidden City", "B Known Town", "C Border Fort", "D No Rect"]
    pl = await ok(await client.get(f"/atlas/projects/{parent['id']}/children", params={"player": "true"}))
    assert [k["name"] for k in pl] == ["B Known Town", "C Border Fort", "D No Rect"]
    assert "A Hidden City" not in json.dumps(pl)

    # A parent without an Unexplored layer hides nothing, player or not.
    plain = await _project(client, ok, world, doc, name="Plain")
    await child_of(client, ok, world, plain, {"x": 2000, "y": 300, "width": 500, "height": 400})
    assert len(await ok(await client.get(f"/atlas/projects/{plain['id']}/children", params={"player": "true"}))) == 1


def child_of(client, ok, world, parent, rect):
    doc = {"schemaVersion": 1, "mode": "atlas", "raster": {"tileSize": 512, "tiles": []}, "parent": {"projectId": parent["id"], "rect": rect}}
    return _project(client, ok, world, doc, name="Child", parent_project_id=parent["id"])


def test_rect_fully_unexplored_rule():
    from app.services.atlas_visibility import rect_fully_unexplored

    def right_half(x, y):
        return x >= 1000

    assert rect_fully_unexplored({"x": 1200, "y": 0, "width": 300, "height": 300}, right_half)
    assert not rect_fully_unexplored({"x": 900, "y": 0, "width": 300, "height": 300}, right_half)
    assert not rect_fully_unexplored({"x": 1200, "y": 0, "width": 300, "height": 300}, None)
    assert not rect_fully_unexplored(None, right_half)
    assert not rect_fully_unexplored({"x": "1200", "y": 0, "width": 300, "height": 300}, right_half)


def test_unexplored_hidden_counts_rule():
    """Plan/10 GLB-S3: the counts are THE player filter's own difference (with vs without the
    blackout), so a GM-only pin under the blackout is not counted, and no layer = nothing hidden."""
    from app.services.atlas_visibility import unexplored_hidden_counts
    from tests.test_unexplored import _doc

    def right(x, y):
        return x >= 1024

    doc = _doc({0: "x"})
    assert unexplored_hidden_counts(doc, right) == {"pins": 1, "labels": 1, "territories": 1}
    assert unexplored_hidden_counts(doc, None) == {"pins": 0, "labels": 0, "territories": 0}
    assert unexplored_hidden_counts(_doc({0: "x"}, with_layer=False), right) == {"pins": 0, "labels": 0, "territories": 0}
    gm_pin = {**doc, "pins": doc["pins"] + [{"id": "n_gm", "layer": "pins_a", "x": 3000, "y": 100, "gmOnly": True}]}
    assert unexplored_hidden_counts(gm_pin, right)["pins"] == 1


def test_unexplored_fraction_flat_and_globe():
    import numpy as np

    from app.api.routers.atlas import unexplored_fraction
    from app.services.unexplored_mask import UnexploredMask

    data = np.zeros((100, 200), dtype=np.uint8)
    data[:, 150:] = 255  # a quarter of the columns
    m = UnexploredMask(data=data, scale=0.25, width=800, height=400)
    assert abs(unexplored_fraction(m, False) - 0.25) < 1e-9
    assert abs(unexplored_fraction(m, True) - 0.25) < 1e-6  # whole columns: latitude cancels out
    polar = np.zeros((100, 200), dtype=np.uint8)
    polar[:10, :] = 255  # the top 10% of rows = the arctic cap
    pm = UnexploredMask(data=polar, scale=0.25, width=800, height=400)
    assert abs(unexplored_fraction(pm, False) - 0.10) < 1e-9
    # 1 - sin(72 deg) ~= 4.9% of a hemisphere = ~2.4% of the sphere.
    assert 0.02 < unexplored_fraction(pm, True) < 0.03


async def test_unexplored_legend_and_summary_never_reach_players(client, ok, world):
    """Plan/10 GLB-S3: the view says how much is unexplored (player-safe - the mask PNG is public
    anyway); the hidden COUNTS come only from the GM summary, computed server-side by the player
    filter, and no player read carries them."""
    from tests.test_unexplored import _project_with_mask

    p = await _project_with_mask(client, ok, world)  # image x >= 1024 of 4096 unexplored
    await child_of(client, ok, world, p, {"x": 2000, "y": 300, "width": 500, "height": 400})
    await child_of(client, ok, world, p, {"x": 200, "y": 300, "width": 400, "height": 300})

    gm = await ok(await client.get(f"/atlas/projects/{p['id']}/view"))
    assert gm["unexplored"] == {"fraction": 0.75, "style": "parchment"}
    pl = await ok(await client.get(f"/atlas/projects/{p['id']}/view", params={"player": "true"}))
    assert pl["unexplored"] == {"fraction": 0.75, "style": "parchment"}

    s = await ok(await client.get(f"/atlas/projects/{p['id']}/unexplored/summary"))
    assert s["unexplored"] == {"fraction": 0.75, "style": "parchment"}
    assert s["hidden"] == {"pins": 1, "labels": 1, "territories": 1, "detail_maps": 1}

    for path, params in ((f"/atlas/projects/{p['id']}/view", {"player": "true"}), (f"/atlas/projects/{p['id']}/player", {}), (f"/atlas/projects/{p['id']}/children", {"player": "true"})):
        dump = json.dumps(await ok(await client.get(path, params=params)))
        assert "hidden" not in dump and "detail_maps" not in dump and "n_hidden" not in dump, path

    # No Unexplored layer: no legend row, nothing hidden.
    plain = await _project(client, ok, world, {"schemaVersion": 1, "mode": "atlas", "raster": {"tileSize": 512, "tiles": []}}, name="Plain")
    assert (await ok(await client.get(f"/atlas/projects/{plain['id']}/view")))["unexplored"] is None
    s2 = await ok(await client.get(f"/atlas/projects/{plain['id']}/unexplored/summary"))
    assert s2 == {"unexplored": None, "hidden": {"pins": 0, "labels": 0, "territories": 0, "detail_maps": 0}}
    # Battlemaps have no Atlas summary.
    bm = await _project(client, ok, world, {"schemaVersion": 1, "mode": "battlemap", "raster": {"tileSize": 512, "tiles": []}}, name="Cellar", mode="battlemap")
    assert (await client.get(f"/atlas/projects/{bm['id']}/unexplored/summary")).status_code == 404


async def test_children_carry_a_globe_childs_frame(client, ok, world):
    """Plan 12 S5: /children carries document.parent.frame as parent_frame (the parent draws the
    child's TRUE outline from it); a malformed frame, or none, leaves only the rect."""
    parent = await _project(client, ok, world, {"schemaVersion": 1, "mode": "atlas", "raster": {"tileSize": 512, "tiles": []}}, name="Aerth")
    frame = {"kind": "globe", "lat0": 38, "lon0": 12, "kmPerPx": 0.144, "parentWidth": 4096, "parentHeight": 2048,
             "equatorKm": 40075, "childWidth": 8192, "childHeight": 5693}
    rect = {"x": 2100, "y": 470, "width": 160, "height": 85}

    def child(name, f):
        par = {"projectId": parent["id"], "rect": rect, **({"frame": f} if f is not None else {})}
        d = {"schemaVersion": 1, "mode": "atlas", "raster": {"tileSize": 512, "tiles": []}, "parent": par}
        return _project(client, ok, world, d, name=name, parent_project_id=parent["id"])

    await child("A Framed", frame)
    await child("B Broken", {**frame, "kmPerPx": "x"})
    await child("C Plain", None)
    kids = {k["name"]: k for k in await ok(await client.get(f"/atlas/projects/{parent['id']}/children"))}
    assert kids["A Framed"]["parent_frame"] == {"kind": "globe", **{k: float(v) for k, v in frame.items() if k != "kind"}}
    assert kids["B Broken"]["parent_frame"] is None
    assert kids["C Plain"]["parent_frame"] is None
    assert kids["C Plain"]["parent_rect"] == {k: float(v) for k, v in rect.items()}
