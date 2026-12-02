# Plan 12: New map and the world builder

**UI previews (start here):** https://claude.ai/artifact/6F4MioWRgK2EMxmWeuQFRh
(file: `Plan/mockups/12-ui-previews.html`)

**Background, options and reasoning:** https://claude.ai/artifact/Vkh68R72whwhyvyLjGoB21
(file: `Plan/mockups/12-new-map.html`, sections 1-17). This `.md` is the plan of record; where
the two disagree, this file wins.

## How to run a session

Open a new Claude Code session in the repo and type the prompt from the table. Each session
reads its own row and checklist below, builds it, runs the checks (tiered, see below), ticks
the checklist, sets the row's status, updates `checklist.txt` (section NM) and commits.
If a session runs out of room, start the next one with `Plan 12 S<n> continue`.

Unattended: `./scripts/run-plan.ps1` (Opus 5.5, medium effort) runs S1-S14 in order. Progress is in
`logs/plan-runner/progress.txt` (plan % and session %, from the ticked checklist boxes below; what
Claude is doing now; time left), `run-*.log` (each ticked item, a heartbeat every 10 minutes) and
`session*.activity.log` (one line per step). Sessions tick boxes as they finish each item.

| # | Session | What gets built | Type this in a new session | Status |
|---|---|---|---|---|
| S1 | New map screen + chat guard | One-screen New map (kind rail, grouped settings, live preview), presets with random seeds, sizes in km/mi; the map chat's scope guard and "Protect land" | `Plan 12 S1: build the S1 row of Plan/12-world-builder.md, then commit` | ✅ 2026-12-02 (leftovers: no "Save as template" on the New map screen; new map from an image is guidance only; Climate settings only steer the preview until S4) |
| S2 | World engine: plates and relief | Cell mesh on the sphere, plates, mountains from collisions, volcanoes, rock types and ores, exact land %, continent count; progress card; height map in/out; Ctrl+G wizard on the engine | `Plan 12 S2: build the S2 row of Plan/12-world-builder.md, then commit` | ✅ 2026-12-02 (leftovers: Ctrl+G wizard and dark theme not screenshot-reviewed; Biomes / Climate / Kingdoms previews stay S1 stand-ins until S4 / S6; the world engine is used for World and Continent kinds only - Kingdom and smaller keep the classic generator; doc.worldgen keeps the record, not the cells, which are rebuilt from the settings; height map export is the elevation layer x 257, land only) |
| S3 | Water | Rivers downhill that split only in deltas, lakes, erosion, waterfalls and rapids, how far boats go, wetlands, caves; click-a-source rivers | `Plan 12 S3: build the S3 row of Plan/12-world-builder.md, then commit` | ✅ 2026-12-02 (leftovers: rain is a stand-in (latitude belts + distance from the sea) until S4 climate replaces moistureProxy; wetlands, karst / caves and falls / rapids are recorded data (world.info, doc.worldgen.water) but not drawn or pinned yet - S4 data maps / S6 pins; rivers split only in deltas, never around islands; river.downhill is not in the map chat vocabulary. Choices: Downhill is ON by default on the river tool (Shift+click keeps the classic course); Generate world replaces the map's freshwater and doc.rivers; Erosion sits in Relief, Rivers + Lakes in a new Water group) |
| S4 | Climate and biomes | Seasons from tilt, winds and monsoons, currents, rain shadow, ice, sea ice, tides, soil, soft biome edges, biome painting, mountain art from height; encounter tags by biome; seasons toggle; map views | `Plan 12 S4: build the S4 row of Plan/12-world-builder.md, then commit` | ✅ 2026-12-02 (leftovers: data maps take a few seconds the first time (fields rebuilt in a worker, no spinner); day/night on the globe not done; a view hides territories/pins but their tools still edit them; the view is session-only, not remembered per map; tree / mountain art is sorted by name and was only tested on made-up names; wetlands, karst and falls are still not pinned (S6). Choices: Paint biomes ON by default (Biomes texture layer, fixed 9-material slot order); forests and mountain art are Map menu actions / world.forests + world.mountains, not New map options; mountain art assumed lit from the left (flips where ground rises to the right); seasons show each place in its own hemisphere's season; S1 climate presets map as temperature = 14 + tempShift, rainfall = wetness / 2; the worldgen bench times previews in a fresh heap (the previewer is its own worker)) |
| S5 | Part of my world | Area picker with true km and fit bars, globe stretch fix, the three child modes, real-place size overlay, edits flow down, child edits go up the whole chain (clash dialog), one name per river | `Plan 12 S5: build the S5 row of Plan/12-world-builder.md, then commit` | ✅ 2026-12-02 (leftovers: the flat region generator (edges, latitude, features) is not built - From context builds a simple site only, the city generator is S12; the picker works on the Flat view only (opening it leaves the 3D globe); clash pictures are the tile in flat colours, vector clashes have none; a parent open in another tab does not see pushed tiles until reopened; push-up / flow-down cover terrain rasters, paths, territories and names - not pins, stamps or labels; deletions in a child are not pushed up; settlements "promote to the map" suggestions not built (S6 tiers); elevation detail runs on the main thread (seconds on 8K); flat maps with units still size the child by 8K / 2x / 4x and the 64 px minimum crop. Choices: the child frame is a sinusoidal projection re-centred on the box (true scale along parallels and the central meridian, row-linear so resampling stays a row sweep); outlines are Natural Earth 1:110m (public domain); only cities and towns are ever From context - kingdoms / provinces cap at Refine; Merge = max for land / water / unexplored, average for height and paint; Keep parent also writes the parent's version back into the child; a pre-S5 child only records a sync base on first contact; parent.* commands are not in the map-chat vocabulary (they write other projects)) |
| S6 | People and kingdoms | Towns where geography favours them (and why), roads, sea lanes, castles at chokepoints, kingdoms on natural borders that create factions, provinces, cultures (few languages), names, landmark tiers + density slider, labels placed for you, the chat's generator commands | `Plan 12 S6: build the S6 row of Plan/12-world-builder.md, then commit` | ✅ 2026-12-02 (leftovers: moving a kingdom border does not move the province edges on it; domain fade is centred on the bounding box; the Atlas page pin popup shows no people facts (the view strips doc.people); no stub articles per generated place yet; frontiers / marches (RR24) not built; capitals lean coastal on world maps; the New map Kingdoms preview is pixel-stepped; e2e new-map "World: presets" fails on HEAD too (pre-existing). Choices: the people stage runs on any map with land (climate guessed when there is no world); pins carry no names - names are labels and facts live in doc.people; settlement pins get tiers and the Settlements group shows capitals only on world-wide maps, capitals + cities on continents; landmarks and cultures are GM-only layers (cultures hidden); factions are made before the undo step and reused on a re-run, so undo does not delete them; landmarks are off by default; New map People group is off by default) |
| S7 | Economy, faiths, heraldry, monsters | Each town's main export and imports, trade routes, demographics, religions, monster lairs by terrain, ruins with reasons, heraldry and flags | `Plan 12 S7: build the S7 row of Plan/12-world-builder.md, then commit` | ✅ 2026-12-02 (leftovers: the lion rampant and stag charges could use another drawing pass; no charges on a chief or on a mark of difference; ruins on worlds without varied rain are mostly plague / kingdom-fell, and a river-moved ruin names the nearest town (rivers have no names in the people input); lairs are never 'underground' (no cave data in the people input); town.setFact is not in the map chat vocabulary (it pushed the vocabulary past its size limit); the New map People group does not expose the new settings (engine defaults apply); Make city map is disabled until S12; arms show on the town card and heraldry.get only - not on the Atlas page or as map art; the e2e editor-atlas-usability 'river over sea explains itself' test fails on HEAD too (pre-existing). Choices: economy, trade, faiths, lairs and ruins are new people parts written by the same Settle step (Trade routes paths visible; Religions a hidden domain layer, not GM-only; Monster lairs pins + Monster ranges domain layer GM-only; Ruins pins visible); lairs link compendium creatures by exact stat-block name (resolved before the undo step, never copied); arms are data in doc.people (Arms.mark carries a town's mark of difference), drawn as SVG on demand; the town card lives in the inspector's pin selection, six facts at rest and the rest behind More facts; fact edits are overrides in the record, one undo step each; Make article creates a GM-only settlement article and links the pin) |
| S8 | Magic | Optional Magic stage: ley lines on faults, wild / dead / planar zones, floating islands; Magic view | `Plan 12 S8: build the S8 row of Plan/12-world-builder.md, then commit` | ✅ 2026-12-02 (leftovers: the New map preview does not draw magic; floating islands are a flat shape + shadow (no parallax / 3D); zones are smoothed blobs, not traced from the land; ley power does not feed S7 economy / faiths yet; the chat vocabulary cap was raised 14k -> 14.5k to fit magic.generate. Choices: magic is OFF by default (New map group switch, Map › Magic…); ley lines, nexuses and zones are GM-only layers (zones also hidden, shown by the Magic view), floating islands and their names are visible to players; on maps without a generated world ley lines follow ridge lines guessed from the heights; old battlefields = the people stage's war ruins; the Magic view is offered only on maps with magic and hides territories / pins like Physical except the magic ones; one golden for the stage) |
| S9 | Seamless zoom | Atlas page zooms from world to town with no load screen; search and fly; living atlas in Present | `Plan 12 S9: build the S9 row of Plan/12-world-builder.md, then commit` | ✅ 2026-12-02 (leftovers: the root / ladder follow the screen centre, not the pointer; a globe child is drawn as wide as on its equirect parent (anisotropic camera) rather than in its true shape; only the page's map and its descendants are in the stack - zooming out above it is the breadcrumb; the editor does not show children read-only under the parent yet; a parent's pins vanish on entering a child (only the root's pins draw); the living atlas is clouds + water glints only (no wave motion along coasts). Choices: clicking a published detail map's outline now flies into it instead of opening its page; the search in the map key is world-wide (labels, pins by entity name, named territories, map names; player-filtered server-side) and a hit on another top-level map opens it with ?at=x,y; the globe hands over to the flat map at 90% of its max zoom and back below that / 1.6; the living atlas toggle lives in Present's zoom column, off by default and remembered) |
| S10 | At the table | Minimal world calendar (date per campaign), weather of the day, travel planner, party on the atlas, better reveal, scale bar in days | `Plan 12 S10: build the S10 row of Plan/12-world-builder.md, then commit` | ✅ 2026-12-02 (leftovers: the party / trail / route draw on the Atlas flat view only, not the globe; no "≈ days" in the Atlas map key (it has no scale spot); the editor reveal-path draft is not drawn on the globe; party place names come from linked pins only (generated town names are labels); the midwinter day is not editable in the calendar dialog (presets set it); "reset to day 1" left the Play clock menu. Choices: the calendar is per world (worlds.calendar), the date + party + journey per campaign (campaigns.table_state, opaque JSON normalised client-side); the default calendar is original (12 x 30 days, "Highsun"); the solstice is "Midwinter" and seasons are centred on solstices / equinoxes; the Play bar old local clock seeds a campaign first server date; weather is seeded per campaign (weatherSeed) and the DMG roll is a today-only override; terrain for travel comes from a server grid (GET /atlas/projects/{id}/terrain, GM only); encounter rolls match random tables by env: tags; the Travel planner is a column beside the map, GM only; the party trail is revealed on the Unexplored layer when the map is next opened in the editor) |
| S11 | Outputs | Automatic legend, in-world handout maps, atlas book PDF | `Plan 12 S11: build the S11 row of Plan/12-world-builder.md, then commit` | ✅ 2026-12-02 (leftovers: the legend is not baked into Export image / the published render (it is on the handout, the atlas book and Download as PNG); book map views exist only for the open map (other maps would need their worlds rebuilt) and are climate / biomes / temperature / rainfall, not Physical; handout places are plain ink rings, not glyphs; book pages are raster (text not selectable); the legend card on the globe lists the whole map. Choices: the legend card is OFF by default and lives in the bottom-right chrome column (view cluster button + View menu), On screen by default; the atlas book is built server-side from PUBLISHED renders (an unpublished map is left out) with the client sending only legends and views, Players’ copy ON by default; the handout renders like the player publish, hidden ground becomes blank paper, defaults age 0.6 / torn / explored only / dragons on, mistakes off, legend off; both live in the Output ▾ menu, the book only on atlas maps) |
| S12 | Cities and towns | City / town generator, "Make city map" from a pin, street-level landmarks, battle map from a building | `Plan 12 S12: build the S12 row of Plan/12-world-builder.md, then commit` | ✅ 2026-12-02 (leftovers: a city made from a pin on a FLAT parent is square (S5 64 px minimum crop) - the true scale rides on city.generate mPerPx; city.generate is not in the map chat vocabulary (its size budget); buildings carry no links of their own - their place pins do (and link to a made battle map); interiors are one floor and have no furniture (S13 building generator); an arriving road can run along a shore, a few back lots are irregular, a person's name can repeat across two place names; the Atlas page pin card does not show city facts (no open editor). Choices: districts are territories on a Districts layer, buildings are polygon shapes (no border over 4,000), walls are wall-style paths cut at the gates with ellipse towers; fence / thieves' den / haunted house pins are GM-only and doc.city is dropped for players; district, street and place names come from the generator's own word lists (seeded), not the random-table name generator; a blank map gets its coast / river from the S5 From-context site builders; Make city map sizes the map from the settlement (hamlet 0.5 km .. metropolis 8 km across) and links the pin to it; Make battle map uses 5 ft squares at 140 px with the door on the nearest street's side; City kind defaults to a walled river city, Town kind to a crossroads village) |
| S13 | Battle-style and other kinds | Dungeon, cave, wilderness, building, ship generators; hex-crawl, point-crawl, sea chart, Underdark, planar kinds | `Plan 12 S13: build the S13 row of Plan/12-world-builder.md, then commit` | ✅ 2026-12-02 (leftovers: none of the S13 commands is in the map chat vocabulary (its size budget); New map atlas kinds (hex-crawl, point-crawl, sea chart, Underdark, planar) run their generator at the defaults - their settings are only in the commands, no dialog or preview of the generated content; a re-run of a battle generator never deletes floors, so a building after a 4-deck ship leaves the extra empty floors; upper storeys copy the ground floor's interior doors; walls / doors / lights count under the `paths` write scope (no scope of their own); hex sites and point-crawl names come from a small syllable generator, not the random-table names; generated battle maps use procedural props only (no catalogue art). Choices: one BattleLayout contract in squares + ONE writer (applyBattle.ts: per-floor layers by params.worldgenBattle, ids bg…, last run in the floor-1 ground layer params, one undo step); every battle kind opens on a generated preset in New map (Empty and the old Three rooms / Tavern stay); building ground floor = S12 buildInterior, upper storeys + cellar reuse its rooms so stairs line up; floors entry-first (ground / main deck = f1, cellar last); dungeon secret doors only on loop doors or a dead-end vault, never into the entrance room; caves are a cellular automaton at 2 cells per square, one connected cave; Underdark caverns are written as LAND (rock = sea) and replace the map's land + freshwater; the Great Wheel uses SRD-style plane names; Map › Generate battle map… on battlemaps; the empty-canvas card no longer shows on a map with shapes / pins / walls) |
| S14 | Final pass | The one full perf + soak run, fixes from it, UI polish pass on every new screen, docs | `Plan 12 S14: build the S14 row of Plan/12-world-builder.md, then commit` | ✅ 2026-12-02 (leftovers: globe.perf's paint / rotate dropped-frame check failed in the full suite (8 vs 7 allowed) and swings 3-83 drops between identical runs while the work stays p95 2.4 ms of a 4.2 ms vsync - re-run it alone at native refresh with Parsec closed to confirm it is display jitter; atlas-seamless's search-and-fly can miss its re-root under 2 workers (passes alone, waits on tiles). Choices: no perf threshold was loosened and no code changed for the globe result, since nothing in the S4-S10 per-frame hooks costs more than an identity compare; table-top and atlas-seamless have no dark switch, so they were reviewed light only) |

Progress: 14 of 14 sessions done. The old estimate was 26-36 sessions plus the realism rules;
this is 14, from bigger sessions and the tiered checks below. Order matters for S1-S7 (each
engine stage needs the one before); S8-S13 can be reordered if you want something sooner.

## What you decided (2026-12-02)

- Flow B, every map kind kept, battle-style kinds use the same mechanisms. Cities before battle generators.
- Worlds are always globes. Realism comes from staged procedural algorithms, never from a prompt.
- Child maps keep the parent's look down to province level; cities and towns get their own.
- Edits flow down automatically. **Child edits override the parent by default and keep going up
  the chain**, silently where nothing clashes; on a clash you pick (Keep parent / Use child / Merge).
  A setting turns automatic push-up off.
- Generated places are pins by default, articles optional. Generated kingdoms create factions.
- Ideas in: F1, F2, F3, F4, F7, F8 (professional heraldry), F9, F10 (auto-generated), F11, F12,
  F14, F15 (few languages), F16, F17 (a toggle), F18, F20, F21, F22 (with the Player view phase).
  Refinements in: R1, R2, R3, R4, R7, R8, R9, R12. Parked: F6, F13, F19. **F5 is for later,
  with the Calendar page; do not start it.**
- Realism rules in: RR1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 16, 17, 18, 19, 20, 21, 22, 23, 25,
  26, 28, plus the magic rules RR29, RR30 and floating islands as an optional Magic stage.
  The realism list is final (the user confirmed 2026-12-02); the previews are approved.
- A minimal calendar gets built because weather, seasons, the party's day counter and travel
  need a date; the full Calendar page extends it later.

## Rules for every session

**UI.** Professional, fun to use, never cluttered. Design each screen for its job instead of
fitting controls into the existing space: one open group at a time, closed groups show their
values, at most six controls at rest, everything else one click away. Match the previews.
Check light and dark. One screenshot review per new screen at the end of the session.

**Tiered checks (the user's call, 2026-12-02).** Start cheap; escalate only when a cheaper tier
gives a reason to.

| Tier | When | What runs |
|---|---|---|
| 0 | While iterating | `npx vitest run <files you touched>`; node-only engine benchmarks (seconds) instead of browser perf |
| 1 | Once, end of every session | `npm test`, `npx tsc -b`, `npx oxlint src`, `npm run build`; pytest for the backend modules you touched; the e2e flow specs for this session's feature (new ones included); `npm run smoke` |
| 2 | Only if the session touched a hot path (render loop, Pixi layers, MapPage re-renders, tile streaming, interactive-tool workers) | The one matching perf spec, RTX only, once. Run it on the iGPU only if the RTX result is within 20% of its budget |
| 3 | S14 only, or when Tier 2 fails twice | Full perf suite + `SOAK_MINUTES=15` soak |

Never run the full `npm run flows` or the whole perf suite mid-plan. One golden hash per
generator stage, not one per parameter. Use parallel agents for independent pieces (engine vs
UI vs backend) from the start of a session.

## Session checklists

Tick as you go. IDs refer to the background page.

### S1 New map screen + chat guard
- [x] Kind rail (worlds and lands / settlements / below and beyond / battle maps / start from)
- [x] Settings column: presets, one open group, closed groups show values; size in km or miles with km-per-pixel readout
- [x] Live preview (Land / Height / Biomes / Climate / Kingdoms tabs, flat + globe) on today's generator
- [x] Templates = your saved maps only; built-ins become presets with random seeds; flat maps can have land
- [x] Chat guard: commands declare what they write, plan card shows effects, out-of-scope steps unticked, "Protect land", `world.describe`, area scoping
- [x] Tier 1 checks; screenshot review

### S2 World engine: plates and relief
- [x] Sphere cell mesh (~200k cells) in a worker; `doc.worldgen` with regenerate-a-stage
- [x] Plates, crust, collision mountains, continent shapes from plate history (RR1)
- [x] Volcano types and activity, hotspot chains (RR2); rock types and ores (RR4)
- [x] Exact land %, continent count and size spread, islands; writes land + elevation layers
- [x] Progress card with named stages; open the map early
- [x] F12 height map import (Map menu) and 16-bit export; R7 wizard on the engine
- [x] Tier 0 benchmark under budget; Tier 1

### S3 Water
- [x] Priority flood, lakes, salt flats, flow, river trees splitting only in deltas, erosion
- [x] Waterfalls and rapids (RR7), navigable length (RR8), wetlands (RR9), karst and caves (RR5)
- [x] Rivers recorded so they can be redrawn; R3 click a source and the river runs downhill
- [x] Tier 1

### S4 Climate and biomes
- [x] Seasons from tilt (RR13), winds and monsoons (RR11), currents (RR12), rain and rain shadow
- [x] Ice and its marks (RR3), sea ice (RR16), tides from moons (RR10)
- [x] Soil fertility (RR18), soft biome edges (RR17), biome painting, forests, R4 mountain art from height
- [x] F3 biome tags feed encounter suggestions; F17 seasons toggle
- [x] Data maps and the map views switch (Physical / Political / Climate / ...)
- [x] Tier 1; Tier 2 if the views touch the render path

### S5 Part of my world
- [x] Scale ladder; area picker with "I'm making a..." chips, true km, fit bars, mode in plain words
- [x] Reprojection from the globe (fixes the 60-degree stretch in `detailRect.ts`)
- [x] Resample / refine / from-context child modes; F20 real-place outline
- [x] Edits flow down; push-up by default, whole chain, clash dialog, setting to turn off
- [x] R9 one name per river, range and sea across levels
- [x] Tier 1

### S6 People and kingdoms
- [x] Habitability, settlement hierarchy (RR21), why each town is here (RR22)
- [x] Roads (R3), sea lanes (RR28), castles and tolls at chokepoints (RR23)
- [x] Kingdoms and provinces on natural borders, creating "generated" factions; nested borders; domains layer
- [x] Cultures spreading (RR25, F15, few languages) and names from them
- [x] Landmark tiers + density slider; R1 territory names placed for you; R2 labels that make room
- [x] Chat generator commands (kingdoms without touching land)
- [x] Tier 1; Tier 2 if label layout runs per frame (it does not: labels are placed once at generation; R2 thinning is one zoom compare per frame - Tier 2 not needed)

### S7 Economy, faiths, heraldry, monsters
- [x] Main export and imports per town (RR20), trade routes (F11), demographics (F10)
- [x] Religions as a domain layer (F16)
- [x] Monster ecology and lairs linked to the compendium (RR19); ruins with reasons (RR26)
- [x] Heraldry and flags with real heraldic rules (F8)
- [x] Town card as in preview 6
- [x] Tier 1

### S8 Magic
- [x] Magic settings group, off by default
- [x] Ley lines on faults (RR29); wild / dead / planar zones (RR30); floating islands
- [x] Magic view
- [x] Tier 1 (Tier 2 not needed: the only per-frame addition is one view compare while the Magic view is off)

### S9 Seamless zoom
- [x] Stacked pyramids, prefetch, crossfade, camera re-rooting; globe-to-flat hand-over
- [x] F14 search and fly across levels; zoom ladder
- [x] F18 living atlas in Present (off by default)
- [x] Tier 1; Tier 2 (atlas perf spec: first frame 692 ms, pan 239 fps, work p95 0.6 ms - iGPU not needed)

### S10 At the table
- [x] Minimal world calendar: year length, months, moons, today's date per campaign
- [x] F4 weather of the day in the Play header
- [x] F1 travel planner with per-day encounter rolls; F2 party token, trail, day counter
- [x] R8 better reveal along the trail; R12 scale bar in days
- [x] Tier 1; Tier 2 (atlas perf spec: first frame 624 ms, pan 240 fps, work p95 0.7 ms - iGPU not needed)

### S11 Outputs
- [x] F9 automatic legend; F7 handout maps; F21 atlas book PDF
- [x] Tier 1 (Tier 2 not needed: the legend card is off by default, throttled to 4 recomputes a second and re-renders only on a content change; nothing in the render loop changed)

### S12 Cities and towns
- [x] City / town generator in vectors; "Make city map" from a pin; tier 5 landmarks; battle map from a building
- [x] Tier 1; Tier 2 if the generator draws live (not needed: the generator runs once per click and writes vectors; nothing per frame changed)

### S13 Battle-style and other kinds
- [x] Dungeon, cave, wilderness, building, ship generators
- [x] Hex-crawl, point-crawl, sea chart, Underdark, planar kinds
- [x] Tier 1 (Tier 2 not needed: the generators run once per click and write vectors / tiles through the existing paths; nothing per frame changed)

### S14 Final pass
- [x] Tier 3: full perf suite + 15-minute soak; fix what it finds (perf 29 / 30: globe paint / rotate frame drops swing 3-83 between identical runs with our work p95 2.4 ms of a 4.2 ms vsync - display jitter under Parsec, no code cause found; soak 15 min editor + play map PASS on every check, heap slope -0.46 / +0.17 MB/min, 10 / 10 context losses recovered)
- [x] UI polish pass on every new screen, light and dark (34 shots from the nine world-builder specs; the travel planner's encounter red now follows the theme; editor-society still expected Make city map disabled - S12 enabled it, test updated)
- [x] CLAUDE.md section for the world builder; `checklist.txt` NM items marked done (overview "World builder (Plan 12, NM) - read this first" above the per-stage notes; NM1-NM14 were already ✅, NM15 records this pass)

## How this plan is run (for a new session managing it)

Read this section if you are a Claude session asked to check on, steer or fix the Plan 12 run.
You do not need anything else explained.

**The setup.** Sessions S1-S14 run unattended, one after another, from
[`scripts/run-plan.ps1`](../scripts/run-plan.ps1), started by the user in its own PowerShell
window (never from inside a Claude session: a child process dies with the session that started
it). The runner:

1. Refuses to start on a dirty tree, pulls `main`, checks Postgres, backs up the DB
   (`scripts/backup.ps1`).
2. Reads the sessions table at the top of this file and takes the first row whose Status is not
   ✅ / ⏭.
3. Starts `claude -p --model claude-opus-5-5 --effort medium --dangerously-skip-permissions`
   with the row's backticked prompt plus fixed "you are unattended" rules (never ask, tick the
   checklist as you go, foreground agents only, set the row and push before ending).
4. Waits until the session sets its row to ✅ (then runs the next), or to 🟡 `needs you: ...`
   (then stops the whole run). Up to 3 attempts per session; a stuck or failed attempt is saved
   as a `WIP:` commit and the next attempt continues from it. Usage limits are waited out
   (every 30 min, up to 12 h) and do not count as attempts.
5. Sessions commit and **push to `main` themselves**; the runner pushes anything left behind.

**Status cells.** ❌ not started · ⬜ reset / unblocked (runs again) · 🟡 `needs you: <reason>`
(run stopped, the user must act) · ✅ `<date>` done, optionally `(leftovers: ...)` · ⏭ skipped.

**Where to look** (all in `logs/plan-runner/`, git-ignored):

| File | What it tells you |
|---|---|
| `progress.txt` | Live board, rewritten every 15 s: plan %, session %, last / next checklist item, what Claude is doing now, its last message, helper agents, time left |
| `run-<stamp>.log` | The run's story: session starts / ends with plan %, each ticked item, a heartbeat every 10 min, each session's final message, errors |
| `session<NN>-attempt<A>-<stamp>.activity.log` | One readable line per tool call or message of that session |
| `session<NN>-attempt<A>-<stamp>.jsonl` | The raw stream (debugging only); `.stderr.txt`, `.prompt.txt` beside it |
| `STOP` | If present, the runner stops after the current session |

Also useful: `git log --oneline -15` (sessions commit as they go), this file's table and
checklists, and `checklist.txt` section NM.

**Commands** (run by the user in PowerShell from the repo root):

```powershell
./scripts/run-plan.ps1 -DryRun          # what would run next, with the first prompt; runs nothing
./scripts/run-plan.ps1                  # run every unfinished session in order
./scripts/run-plan.ps1 -From 5 -To 8    # only sessions 5-8
./scripts/run-plan.ps1 -Unblock 4       # after fixing a "needs you": reset row 4, commit, run on
./scripts/run-plan.ps1 -Skip 11         # mark row 11 skipped and run the rest
./scripts/run-plan.ps1 -Talk 4          # open session 4's Claude conversation to answer it, then run on
./scripts/run-plan.ps1 -Effort high     # override effort (default medium); -Model to change the model
./scripts/run-plan.ps1 -NoBackup        # skip the DB backup
New-Item logs/plan-runner/STOP          # stop after the running session (Ctrl+C stops at once)
while ($true) { Clear-Host; Get-Content logs/plan-runner/progress.txt; Start-Sleep 15 }   # watch
```

**What a managing session may do**

- *Report progress:* read `progress.txt`, the newest `run-*.log` (tail), the newest activity log,
  and `git log`. Give plan %, session %, what's happening, and anything red in the run log.
- *While the runner is running:* read only. Do not edit, commit or push in this repo: the
  running session works in the same tree and on the same branch. To change something, have the
  user create `STOP` (or do it yourself), wait for the runner to finish the session, then act.
- *Fix a 🟡 needs you:* read the reason in the row and the session's activity log, fix it (or
  get the user's decision), commit and push, then tell the user to run `-Unblock <n>` (or
  `-Talk <n>` if the stopped session itself should be answered).
- *A session that failed 3 times:* read its last activity log and stderr, fix the cause, then
  `-Unblock <n>`. Its WIP commits are already on `main`; the next attempt continues from them.
- *Change the plan:* edit this file (rows, checklists) only while the runner is stopped. Keep
  each row starting with `| S<n> |`, exactly one backticked prompt per row, the Status as the
  last column, and the `### S<n>` checklist headings: that is what the runner parses.
- *Never* start the runner from a Claude session, write to the DM's real campaigns (tests use
  the scratch fixture), or turn the user's choices recorded above into different ones.
