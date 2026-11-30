# 09 · Art expansion (placeable stamps)

[← Plan index](README.md) · checklist ID **ART** (sub-steps ART0-ART9)

## The plan in one table

**Two sessions** finish this. A third runs only if Session B's dress-test finds real gaps.
Rough wall-clock: **A ≈ 3-5 h, B ≈ 2-4 h, C ≈ 1-3 h** (most of it is agents and the gates
running; the full e2e perf gate alone is ~25 min).
Start each as a **new session**, paste its prompt, and let it commit before the next one starts.

| Session | Start when | Paste this | What it does | Done when |
|---|---|---|---|---|
| **A: art into the editor** ✅ 2026-11-29 (see checklist ART) | The Phase 9 work is committed | *Run Plan/09-art-expansion.md Session A.* | Commits the art work already on disk. Makes the editor load the stamp catalogue in pieces. Adds the style filter (house style first). Makes props land at the right grid size. Seeds the FA + ink art (capped), measures speed, curates (gore hidden, mis-filed rows fixed, FA credit on exports) | You can place FA props on a battlemap and ink symbols on an atlas map, the right size, house style first, and the editor opens as fast as before |
| **B: finish and prove it** ✅ 2026-11-29 (gaps -> checklist ART-C) | Session A is committed | *Run Plan/09-art-expansion.md Session B.* | Hooks in the 20 generated props and redoes the 3 weak ones. Asset-browser polish (game-icons sorted, sub-filters, "suggested for this map", saved filter sets). Dress-tests 5 maps. Fills small gaps with new generators. Writes the docs and marks ART ✅ | A dungeon, tavern, forest, ship and atlas region can each be dressed without leaving their style |
| **C: only if needed** | Session B lists gaps it couldn't fill | *Run Plan/09-art-expansion.md Session C.* | Fills the leftover gaps with the local image model (ART6) or hand-picked public-domain art | Session B's gap list is empty |

---

## Session A: art into the editor

**Start when:** the Phase 9 work is committed (`git log` shows it, `git status` is mostly clean).
It's a big session, so use parallel agents: one for the server catalogue API, one for the client
browser and style, and one for seeding and curation once paging works.

1. **Commit the existing ART work on its own.** Skip any file the Phase 9 commit already took.
   - `Database/Maintainance/importer/art_packs/`, `importer/abr.py`, `importer/tests/test_abr.py`,
     `importer/tests/test_symbol_bank.py`
   - `scripts/import_art_packs.py`, `scripts/seed_symbol_bank.py`, `scripts/audit_editor_assets.py`,
     `scripts/fetch_asset_bank.py`
   - `art_packs/`, `asset_bank/`
   - `Client/src/editor/core/props/`, `Client/src/editor/workers/props.worker.ts`, `propsClient.ts`
   - This file
2. **Catalogue paging** (§5.6). The client loads every stamp row at once today (5,570 rows, several
   MB), and the imports add ~34-59k.
   - The server pages by category, style, source and search text (`/api/editor-assets`).
   - The browser loads thumbnails as the grid scrolls.
   - Favourites, recently used and anything placed on the open map load up front.
   - `AssetCatalog.ensure` still resolves ids on demand.
3. **Style filter (ART1)**, see §5.1.
4. **Prop size (ART2b)**, see §5.2.
5. **Back up, then seed the capped sets.** That's ~22k FA rows plus ~12.4k ink rows:
   ```
   ./scripts/backup.ps1
   Database/Maintainance/.venv/Scripts/python.exe -I Database/Maintainance/scripts/import_art_packs.py --write --prune --max-per-set 6
   Database/Maintainance/.venv/Scripts/python.exe -I Database/Maintainance/scripts/seed_symbol_bank.py --exclude-set <east-asian + lumbia sets>
   ```
6. **Measure.**
   - `cd e2e; npm run perf`, plus the editor's open time and stamp-search speed against Plan/04 §6.
   - If they're fine, decide whether to seed the remaining variants and the other ink styles.
   - If not, fix it before going on.
7. **Curate.**
   - Tag the FA horror/gore rows (~5k) `content:gore`, hidden by default.
   - Move crops to nature and the FA `!Effects` folder out of lighting.
   - Fix the rows with no footprint.
   - Add FA's credit to exports through `credits.ts`.
8. **Re-audit:**
   `Server/.venv/Scripts/python.exe Database/Maintainance/scripts/audit_editor_assets.py --style fa-painted`,
   then the same with `--style kma-ink`.
9. **Gates:** `npm test`, `tsc -b`, `oxlint`, `npm run build`, backend pytest, the editor e2e flows,
   smoke. Then commit and mark ART1/ART2/ART3/ART4 ✅ in `checklist.txt`.

## Session B: finish and prove it

**Start when:** Session A is committed.

1. **Hook in the generated props (ART5)**, see §5.4. Redo the three weak generators: mushrooms,
   ink canyon, ink jungle.
2. **Asset-browser polish (ART7)**, see §5.5.
3. **Dress-test (ART8).**
   - Through the automation bridge, build a dungeon, a tavern, a forest clearing, a ship deck and
     one atlas region, each in its house style only.
   - Screenshot each one.
   - List whatever was missing or hard to find, and fix the quick wins.
4. **Fill the known small gaps with new generators:** standing stones, portal, reef, whirlpool. If
   the dress-test shows a need, add port and volcano variants too.
5. **Docs (ART9).**
   - A short "Art and the asset catalogue" section in CLAUDE.md: sources, styles, where files
     live, seed and audit commands, licence rules.
   - Mark ART ✅ in `checklist.txt` and update Plan/07.
   - Write any gaps you couldn't fill under ART as **Session C** items.
6. Gates, then commit.

## Session C: only if Session B left gaps

- Fill the listed gaps. Try a new generator first. If that won't do, use the local image model
  (ART6) or a hand-picked public-domain engraving.
- ART6 setup: SDXL + a transparent-layer method on the RTX, outputs curated by hand, stored as
  source `custom` with a matching style id and a palette pass.
- Don't add sources just for numbers.

---

# Details

Sessions read these sections. The table above is all you need.

## 1 · Gap audit (ART0, done 2026-11-29)

Read-only counts from `editor_assets` (`kind = 'stamp'`, dev DB), before any import. Re-run it
with `scripts/audit_editor_assets.py [--mode atlas|battlemap] [--style <id>]`.

| Source | Stamps | Notes |
|---|---|---|
| `wonderdraft` (built-in) | 1,060 | Overland only: mountains 440, trees 298, symbols 652 (incl. packs) |
| `wonderdraft` community packs | 330 | Arabia, Tang Dynasty (Chan), Gothic Horror. All oblique overland symbols |
| `bank:game-icons` | 4,180 | Flat 512² silhouettes. **2,115 are in the catch-all `icons` category** |
| `generated` / `custom` / `wd-pack:*` stamps | **0** | `generated` has only materials |

**Battlemap had effectively no top-down props.** Every battlemap category in `packUpload.ts`
(`floors walls doors furniture containers lighting nature rocks water structures clutter props`)
was empty. The only matches for table, door, torch or barrel were oblique overland symbols or flat
game-icons. 27 of 31 battlemap must-haves were below target.

**Atlas had no single style covering a whole map.** Built-in sets by style:

| Style | Mtn | Hill | Tree | Settl. | Missing |
|---|---|---|---|---|---|
| inked | 28 | 33 | 67 | 8 | Towns, villages, landmarks |
| playful | 39 | 26 | 47 | 5 | Towns, landmarks |
| penciled / penned | 33 | 18 | 45 | 0 | All settlements |
| brushed | 23 | 11 | 10 | 0 | Settlements |
| colored / paintable / paper | 0 | 0 | 0 | 112 | All terrain |
| Tang / Arabia / Gothic packs | 14 | 47 | 0 | 32 | Regional only |

These had no art in any painted style: tower, temple/monastery, lighthouse, port, mine/quarry,
standing stones, cave mouth, volcano, canyon/mesa, glacier, battle site, camp, graveyard, portal.
9 of 28 atlas must-haves were below target.

## 2 · Goal and principles

**Goal:** every common thing a DM wants to drop on a map exists, in a **consistent style**, and the
browser shows that style first.

- **Style is data, not luck.** Every stamp has a `style`. A map has an art style, and the browser
  shows that style first, with other styles one toggle away.
- **Consistency over quantity.** One house style per mode by default.
- **Licence first.** Every row records `source`, `licence`, `source_url` and `credit` in
  `raw_data`. Personal-use art stays on disk and out of git, the Docker images and the DB backup,
  like the map library and the Wonderdraft art.
- **The repo fetches only open-licence art** (CC0 / CC BY / PD), through `fetch_asset_bank.py`'s
  licence checks. Personal-use art (FA) is a local import of files that were downloaded, and is
  never bundled or served beyond localhost.
- **Reuse the pipeline.** The Godot PCK reader (`importer/wonderdraft/pck.py`) reads
  `.dungeondraft_pack`. The community-pack importer, folder upload, category guesser, recolour
  shader, source ranking and credits line already exist.

## 3 · House styles and sources

### Battlemap: "Painted" = Forgotten Adventures (user-side import)

| Candidate | Fit | Licence | Verdict |
|---|---|---|---|
| **Forgotten Adventures** free Core Mapmaking Pack | Painted realistic, top-down, 200 px/sq, PNG/WebP. The de facto VTT style | Credit + link. §3/§4.3 forbids "embedding Assets … into mapmaking software" | **Chosen.** Local import only, never bundled. The user declined to email FA |
| 2-Minute Tabletop | Brighter and flatter; clashes with FA | CC BY-NC 4.0, no redistribution; $5 packs or store checkout | Skipped |
| DnDungeon Overhaul (paid, 4,000+) | Painted realistic | Commercial maps OK with credit | Only if maps were ever shared or sold (they won't be) |
| Kenney Scribble Dungeons / OGA | Ink scribble or pixel art, 16-64 px tiles | CC0 | Only as `kenney-ink` |
| Dungeondraft built-ins, Caeora, Tom Cartos | Painted | Locked to their app, or unclear | **Out** |

### Atlas: "Ink" = Wonderdraft inked + K.M. Alexander (CC0) + public-domain engravings

| Candidate | Fit | Licence | Verdict |
|---|---|---|---|
| **K.M. Alexander's map brushes** (39 sets) | 16th-19th c. engraved ink. Sits with WD inked/penciled. Covers hamlet → walled city, monasteries, mills, mines, ferries, ruins, battlefields, hachure hills, coast edging, plus Japanese/Chinese sets | **CC0** (all sets, since 2019) | **Chosen** |
| Sanson 1688 extraction (zarkonnen) | Real engraving: hills, mountains, trees, towns, cities | Public domain | **Chosen** |
| British Library Flickr / Commons cartouches | Engraved decoration | PD per file | Not needed: KMA gives 736 decoration pieces |
| Steadfast (CartographyAssets), Wuggy's Classic set | Hand-inked; strong fit | NC-NS / CC BY 4.0 ($1.50) | Optional, by hand into `bank/symbols/_drop/`. CA blocks scripts |
| 2MT World Map Assets | Painted colour, heavy | CC BY-NC | Skipped |
| Inkarnate | n/a | Terms §4.3, §6.6, §6.17 forbid extracting assets | **Never.** An export can be used whole as a map or trace image |

The secondary styles stay available. The existing WD sets (playful, colour, paper, toon,
hatch…) and the regional packs get style ids, and picking one on a map shows that style first.

## 4 · Target counts (all exceeded by the imports)

**Battlemap (Painted):**

| Category | Target | Must include |
|---|---|---|
| furniture | 150 | Tables, chairs, stools, benches, beds, shelves, bookcases, desks, thrones, wardrobes, counters |
| containers | 60 | Barrels, kegs, crates, chests, sacks, baskets, urns, coffins, sarcophagi |
| lighting | 40 | Torch, sconce, candles, brazier, campfire, lantern, chandelier, magic orb |
| nature | 200 | Top-down canopies (≥40), bushes, ferns, flowers, mushrooms, logs, stumps, vines, reeds |
| rocks | 80 | Boulders, clusters, rubble, stalagmites, crystals, cliff edges |
| doors | 30 | Wood, iron, double, portcullis, secret, broken, gates |
| structures | 60 | Stairs, ladders, pillars, statues, altars, wells, fountains, tents, bridges, trapdoors |
| clutter | 200 | Bones, skulls, blood, books, scrolls, bottles, food, tools, weapon racks, coins, webs, rugs |
| water | 30 | Puddles, pond edges, shore pieces, lily pads, rowboats |
| ship / dock | 40 | Masts, cannons, anchors, rigging, cargo, gangplank, dock pieces |
| town / market | 60 | Stalls, carts, wagons, signposts, hay, fences, troughs |
| alchemy / arcane | 30 | Cauldrons, workbenches, summoning circles, arcane devices |

**Atlas (Ink):**

| Category | Target | Must include |
|---|---|---|
| settlements | 80 | 5 tiers × ≥8 variants, walled and port variants |
| fortifications | 30 | Castles, keeps, towers, forts, walls |
| landmarks | 60 | Temple, monastery, lighthouse, mine, mill, inn, bridge, standing stones, cave, ruins, graveyard, battlefield, camp, portal |
| terrain | 300 | Plus volcano, glacier, mesa/canyon, dunes, swamp, jungle |
| sea | 30 | Ships, sea monsters, reefs, whirlpools |
| decoration | 30 | Cartouches, compass roses, wind heads |

## 5 · Code to build

### 5.1 Style as data (ART1, Session A)

- `editor_assets.raw_data.style`, mirrored as the tag `style:<id>` so tag facets and search pick
  it up. No column, no migration.
- Registry in `editor/core/assets/styles.ts` (pure, tested): `{id, label, mode, order}`. Ids are
  in §9.
- Backfill the Wonderdraft sets by set name (§1's style table is the mapping), as an idempotent
  script. The imported rows already carry `style`.
- `doc.artStyle?: string[]` per map. Omitted means the mode's house style: `fa-painted` +
  `generated-painted` on battlemaps, `kma-ink` + `pd-engraving` + `wd-inked` + `generated-ink`
  on atlas maps. No schema bump.
- `priority.ts`: per category, **style match ranks before source**. The browser gets a style chip
  row: the map's styles on by default, "All styles" one click away, game-icons last unless picked.
- `sourceKind()` (`editor/core/assets/types.ts`) maps `art-pack:*` to `wonderdraft` today, and the
  server's `SOURCE_RANK_SQL` ranks it 2. Add new source kinds for `art-pack:*` and for the
  `bank:kma|sanson-1688|kenney` symbols, ranked first in their mode. The game-icons tail rule
  applies to `bank:game-icons` only.

### 5.2 Battlemap scale from the footprint (Session A)

- Imported battlemap rows carry `raw_data.pxPerSquare`: FA 200, Dungeondraft packs 256, generated
  props per prop.
- When placing a stamp on a battlemap, use effective scale = `defaultScale` × (project
  `pxPerSquare` / asset `pxPerSquare`). The FA rows were seeded with `default_scale` 0.7
  (140/200) as a stopgap; replace that with the rule above.
- `raw_data.footprint` (e.g. `2x1`) labels the browser tile and can drive snapping.
- Check how `objects/geometry.ts` / `stampTool.ts` apply `defaultScale` before changing it.

### 5.3 Importers (built 2026-11-29)

**`importer/art_packs/` + `scripts/import_art_packs.py`** (FA folders and `.dungeondraft_pack`):

- **Categories:** `categories.py` is a faithful port of `packUpload.ts` `CATEGORY_KEYWORDS`, tested
  on the same cases, plus FA's folder → category table and `sub:<noun>` tags.
- **FA filenames:** `fa.py` parses footprint, variant, colour/material and object out of each name.
  Variants group into one `set_name`, so the stamp tool's random pick cycles them.
  `--base-variants-only` (default) keeps one colour per set; `--max-per-set N` caps further.
  6,595 kit-bash parts are excluded.
- **Dungeondraft packs:** `dungeondraft.py` reads them through `pck.py` (entries are plain PNG).
  It reads `pack.json` and `data/default.dungeondraft_tags`, and "Colorable" becomes one custom
  colour plus `colour_mode: "dd-red-hue"` (the shader doesn't read that yet). Only
  `textures/objects`, `portals` and `lights` become stamps.
- **Rows:** source `art-pack:forgotten-adventures`, kind `stamp`, anchor centre (0.5, 0.5).
  - Keyed on `raw_data.pack_key` without the file extension, so a PNG re-download updates rows
    instead of duplicating them.
  - `raw_data`: style `fa-painted`, `pxPerSquare`, `footprint`, `licence`, `licence_checked`,
    `source_url`, `credit`, file path.
- **Files and prune:** files under the assets folder are referenced in place, not copied (saves
  2.6 GB). `--prune` never runs on a missing root.
- **Tests:** 28 pytest.

**`importer/abr.py`** (Photoshop brushes):

- Reads ABR v1/v2 and v6/v7/v10, 8-bit, raw and RLE.
- 16-bit tips and unknown formats are skipped with a logged reason.
- Every length is bounds-checked against hostile input.
- 22 tests on brush files built byte-by-byte in the test.

**`scripts/fetch_asset_bank.py --only symbols [--symbols-source kma|sanson-1688|kenney|wuggy]`:**

- Each set's download link is read from its page at fetch time.
- Licences are checked on the page and in the zip's ReadMe/License.txt (`PDM-1.0` and
  `CC-BY-4.0` added to the accepted list); sha256 per file; resumable.
- Zip paths are sanitised. itch.io works via a cookie jar + CSRF POST.
- Local drop folder: `bank/symbols/_drop/`. `--self-test` covers symbols.

**`scripts/seed_symbol_bank.py`:**

- **Rows:** kind `stamp`; source `bank:kma` / `bank:sanson-1688` / `bank:kenney`; pack = the
  source, set = the set id.
- **Categories:** WD's `symbols` / `mountains` / `trees`. The stamp tool doesn't read category;
  only the browser does. Scribble Dungeons is `props`, battlemap.
- **Tags:** `style:<id>`, `sub:<noun>` (+ `sub:walled` / `sub:port`), `atlas:<group>`,
  `use:city-plan`.
- **Ink step:** alpha = source alpha × inverted luminance, with paper noise cut. Then trim, pad,
  cap the long edge at 1024, and anchor bottom-centre.
- **Look and size:** `sample_color` + paintable, like the WD inked mountains. A per-kind
  `default_scale` (town ~90 px, castle ~95, tree ~36).
- **Flags:** `--dry-run --check --contact-sheet out.png`, `--source`, `--exclude-set`.
- **Tests:** 30.

### 5.4 Procedural props (ART5, built; wired in Session B)

`Client/src/editor/core/props/`:

- **Generators:** `math.ts`, `raster.ts`, `painted.ts`, `ink.ts`, `battlemap/{rocks, vegetation,
  ground, organic}.ts`, `atlas/terrain.ts`.
- **Worker:** `Client/src/editor/workers/props.worker.ts` (OPFS cache `ww-props/v<PROPS_VERSION>/`)
  and `propsClient.ts` (lazy worker plus an in-memory cache).
- **Rules:** integer-hash noise only. `sin`/`cos` are fixed polynomials, with no
  `Math.random/pow/atan2/hypot`. A golden hash per generator; 66 vitest.
- **Output:** straight-alpha RGBA, which is what `objectTextures.ts` expects.
- **Painted look:** lit from the top-left, with no baked outer shadow (the stamps layer draws it,
  dx 6 dy 8). The flat props (puddle, blood, cracks, leaf litter) are flagged `shadow: false`.
- **Ink look:** WD's `sample_color` body (an opaque white body that becomes the land colour),
  greyscale, with hatching on the right.

| Mode | Generators |
|---|---|
| Painted (13) | rock cluster, rubble, cracks + debris, puddle, blood, broadleaf / conifer / dead / palm canopies, bush, leaf litter, mushrooms, bones |
| Ink (7) | volcano, mesa, canyon, glacier, dunes, swamp, jungle |

- **Quality:**
  - Good: trees, rocks, rubble, puddle, blood, litter, volcano, dunes, glacier.
  - Acceptable: bush, dead tree, cracks, swamp, mesa, bones.
  - **Weak:** mushrooms, canyon (fence-like hatching), jungle (looks like clouds).
- **Timing:** 3-57 ms at 512², measured while the CPU was pegged. Re-time on an idle machine;
  the target is < 30 ms.
- **Wiring** (also written at the top of `props/index.ts`):
  1. Catalogue entries `gen:<propId>:<seed>` (seeds 1-8), merged client-side with no DB rows.
     - Source `generated`, tags `style:generated-painted|generated-ink`, `sub:` and the mode.
     - Categories: battlemap rocks / nature / clutter / water, atlas terrain.
     - Painted props are not paintable; ink is paintable with `sample_color`.
     - `pxPerSquare` per prop.
  2. The stamp tool sets `shadow: null` when the prop's `shadow` flag is false.
  3. `objectTextures.loadObjectImage` sends `gen:` URLs to `propsClient.loadPropBitmap`, so the
     LRU, context-loss rebuild and export work unchanged.
  4. The cache is keyed by `propCacheKey` + `PROPS_VERSION`. Thumbnails generate lazily.
  5. Automation: `prop.list`, `prop.place`.

### 5.5 Browser polish (ART7, Session B)

- Re-categorise the 2,115 game-icons in `icons` with a keyword table.
- Show the `sub:` tags as a second facet row.
- **"Suggested for this map":** the map's tags (`env:forest`, `site:dungeon`, the map-library
  vocabulary) map to weighted sub-categories, shown as a strip at the top of the browser.
- Save the current filter (styles + categories + pins) as a named palette per mode.
- `credits.ts` collects any `raw_data.credit`, not just game-icons. FA needs a credit + link on
  exports that use its art.

### 5.6 Catalogue paging (Session A)

- Today `assets/catalog.ts` loads every stamp once (~5,570 rows) and ranks locally
  (`priority.ts`). At 40-60k rows that costs open time and memory.
- The server endpoint pages and filters by category, style, source and text, plus facet counts.
  The client keeps the local ranking within each page.
- The client loads up front only favourites, recently used and ids used on the open map.
  `AssetCatalog.ensure` / `/batch` resolve the rest on demand.
- Add a perf check: editor open time and search latency with the seeded catalogue.

## 6 · What's on disk (2026-11-29, all dry runs, nothing seeded)

**FA** (`assets/editor/art-packs/`):

- Core pack WebP v1.04: zip in `_downloads/` (2.67 GB, sha256 `6cbc639e…c74e`), extracted to
  `forgotten-adventures/FA_Assets_Webp/` (148,689 files, 2.9 GB). No login was needed.
- Dry run: **41,661 rows** at one colour per set (7,882 sets); **22,012** with
  `--max-per-set 6`; 143,522 with every variant.
- Base rows per category:

| furniture | containers | lighting | nature | rocks | doors | structures | clutter | water | ship | town | arcane |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2,848 | 1,869 | 815 | 5,091 | 2,643 | 552 | 5,426 | 10,754 | 1,550 | 476 | 1,770 | 919 |

- Plus props 5,614, walls 3,464, floors 1,035.

**Ink symbols** (`assets/editor/bank/symbols/`, 17,424 files, 329 MB, plus 313 MB of zips):

- Sources: KMA 39 sets (16,812), Sanson 417, Kenney 195.
- Dry run: **17,329 rows**: `kma-ink` + `pd-engraving` 12,408, `kma-ink-east` 4,513,
  `kma-sketch` 308, `kenney-ink` 104.
- House style against the targets: settlements 4,101/80, fortifications 861/30, landmarks
  1,967/60, terrain 4,454/300, sea 284/30, decoration 736/30.
- **Gaps:** standing stones, portal, glacier, mesa, dunes, swamp, jungle, reefs and whirlpools are
  0. Volcano is 3 and port variants 12. ART5's generators cover glacier, mesa, dunes, swamp,
  jungle and volcano.

**Contact sheets** (session scratchpad, may be gone): `sheets/contact_<category>.png` (FA),
`contact_v2.png` (ink), `final/<Prop>.png` (generated). Regenerate them with the scripts'
`--contact-sheet` flags.

## 7 · Known issues

- **FA categorisation:**
  - The horror biome has 5,167 base rows (corpses, flesh, cysts).
  - Crops are filed under props.
  - `!Effects` fire and lightning are filed under lighting / props.
  - The `sub:wall` tag also covers wall decorations.
  - ~1,000 basin pieces are modular building parts.
  - 141 files have no footprint, and 4,370 rows have no `sub:` tag.
- **Ink:**
  - Some older KMA sets (Walser, Zatta, Harrewyn, Janssonius, Aubers, Sanson) were drawn at
    30-60 px and look soft when zoomed in.
  - Line weight varies between sets, which is why each set's style matters.
  - Scribble Dungeons gives only 37 useful stamps.
- **Dungeondraft:** "Colorable" (`dd-red-hue`) isn't read by the recolour shader.

## 8 · Risks

- **Catalogue size.** This is why paging comes first and why the seed is capped and measured.
- **Disk.** FA is ~5.6 GB with the zip. It stays as WebP and is browsed through thumbnails.
- **Licence drift.** FA's agreement is unversioned. The check date is recorded in
  `art_packs/manifest.json`.
- **ABR variants.** If a set won't parse, use its PNG release or skip it. Don't chase every
  format.
- **Perf runs.** Don't run image generation (ART6) while e2e perf runs, because it uses the same
  RTX.

## 9 · Decisions and reference

**Decisions (the user's, 2026-11-29):**
- Personal use only. Every source is approved.
- No email to FA.
- Inkarnate is not used (its terms forbid extraction).
- ART6 runs only if Session B leaves gaps. Wuggy and Steadfast are optional, by hand.

**Licences** are recorded per item in `Database/Maintainance/art_packs/manifest.json` and
`asset_bank/manifest.json` (+ CREDITS.md):
- **FA:** "embedding Assets … into mapmaking software" is forbidden without a special licence.
  Credit "Forgotten Adventures - forgotten-adventures.net" plus a link. Never bundled or shipped.
- **KMA:** CC0 ("All my brushes are released under a CC0 License").
- **Kenney:** CC0.
- **Sanson 1688:** public domain ("The digitized source image is in the public domain, and so
  are these assets").

**Style ids:**

| Group | Ids |
|---|---|
| Battlemap | `fa-painted`, `generated-painted` |
| Atlas house style | `kma-ink`, `pd-engraving`, `wd-inked`, `generated-ink` |
| Other atlas styles | `kma-ink-east`, `kma-sketch`, `kenney-ink`, `wd-playful`, `wd-colour`, `wd-paper`, `wd-penciled`, `wd-brushed`, `wd-toon`, `wd-hatch`, `tang`, `arabia`, `gothic` |
| Game-icons | `icon` |

**Tool summary:** see §5.3. The audit is `scripts/audit_editor_assets.py`.
