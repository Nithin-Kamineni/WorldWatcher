# Battle-map classification - instructions for every classifier/validator

We are building a library of TOP-DOWN BATTLE MAPS for a D&D virtual tabletop (tokens are
placed on the image, a 5-ft grid is drawn over it). Images were scraped from Pinterest boards
and an Imgur album. Each batch file lists ~31 images: `cid`, `thumb` (a 640px JPEG you can open
with the Read tool), original `w`/`h` in pixels, the pin `title`, `desc`, and source `link`.

**Open every thumbnail with Read and judge the IMAGE itself.** Titles are hints, often wrong
or empty; descriptions are often Patreon promo text.

## verdict

`battlemap` - an orthographic, top-down (or near top-down) map at encounter scale on which
tokens could stand: rooms, buildings, a clearing, a street, a ship deck, a cave, a dungeon
level. Adventure-style dungeon maps with a small title/compass/legend are fine
(`has_text_overlay: true`).

`reject` with a `reject_reason`:
- `scenery` - perspective / landscape / concept art, not top-down
- `character` - character, creature or portrait art
- `token` - token sheets, asset packs, props on transparent background
- `collage` - several DIFFERENT maps, or a map plus large promo panels, tiled in one image
  (a preview sheet). A single map with a small logo/watermark is NOT a collage.
- `region_map` - world/region/city overview maps too large in scale for an encounter
- `promo` - advert, text graphic, announcement, patreon tier image
- `low_quality` - blurry, heavily compressed, tiny effective resolution, or mostly cropped
- `other`

When unsure whether something is usable at the table, prefer `battlemap` with a lower
`confidence` - the validator pass will look again.

## naming and floors (most important for grouping)

- `map_name`: the clean name of the PLACE, Title Case, without creator, "battlemap",
  "DnD", grid size or variant words. "Lakeside Inn - A Czepeku Battlemap!" -> `Lakeside Inn`.
  "Labyrinth of the Minotaur [26x50]" -> `Labyrinth of the Minotaur`. If there is no title,
  invent a short descriptive name from the image ("Forest River Crossing").
  Images that are floors/variants of the SAME place must get the IDENTICAL `map_name`
  (that is how they are grouped across batches) - so do not put "Floor 2" or "Night" in it.
- `floor_label`: what distinguishes this image within its place, e.g. `Ground Floor`,
  `Upper Floor`, `Floor 2`, `Basement`, `Cellar`, `Level 1`, `Roof`, `Exterior`, `Interior`,
  `Deck`, `Below Deck`. Use `Main` when the place is a single image.
- `floor_order`: integer, lower = lower in the building (basement -1, ground/main 0,
  upper 1, 2, ...; exterior 0, interior 1 if both exist).
- `time`: `day`, `night`, or null when not obvious. Day/night versions of the same floor get
  the same `map_name` and `floor_label`, different `time`.
- `variant_note`: any other variant word (e.g. "winter", "flooded", "destroyed", "gridded") or null.

## other fields

- `creator`: from watermark/title if visible ("Czepeku", "Dyson Logos", "Tom Cartos", ...) else null.
- `gridded`: true if a grid is printed on the image.
- `has_text_overlay`: true if there is a title banner, legend, room numbers or a large watermark.
- `setting`: `indoor`, `outdoor`, or `both`.
- `description`: ONE sentence a DM would find useful ("A riverside inn with a dock, garden and
  common room; good for a social scene that turns into a brawl.").
- `quality`: 1-5 (5 = crisp, detailed, table-ready).
- `confidence`: 0-1 in the verdict.
- `tags`: 4-12 tags from the vocabulary below, `namespace:value`, lowercase, hyphenated.

## tag vocabulary

Use these values. You may add a NEW value only in `site:`, `feature:` or `theme:` when nothing
fits, keep it short and generic.

- `env:` (the biome / surroundings - 1-2)
  forest, jungle, swamp, desert, arctic, mountain, hills, grassland, farmland, coast, sea,
  river, lake, cave, underdark, city, town, village, ruins, sky, planar, feywild, shadowfell,
  hell, volcanic, underwater, wasteland, graveyard
- `site:` (what the place is - 1-3)
  tavern, inn, shop, market, temple, shrine, church, monastery, crypt, tomb, dungeon, castle,
  keep, fort, tower, wizard-tower, manor, house, palace, throne-room, library, prison,
  sewer, mine, camp, bridge, road, ship, airship, dock, harbor, arena, laboratory,
  lair, street, plaza, garden, farm, mill, outpost, battlefield, bathhouse, guildhall,
  warehouse, workshop, forge, school, observatory, portal, island, clearing, canyon,
  waterfall, oasis, ritual-site, hideout, barracks, mansion, theater, museum, bank, stable
- `theme:` (mood / encounter flavour - 0-3)
  horror, undead, infernal, fey, arcane, divine, nature, nautical, festival, holiday,
  heist, mystery, social, war, royal, criminal, elemental-fire, elemental-water,
  elemental-earth, elemental-air, cosmic, steampunk, desolate, cozy, ancient, dragon,
  giant, goblinoid, aberration, pirate
- `encounter:` (what it suits - 1-3)
  combat, social, exploration, stealth, chase, boss, ambush, puzzle, defense, rest, travel
- `light:` day, night, dark (unlit interior), lava-lit, magical  (match the image)
- `season:` winter, autumn, spring, summer (only when clearly shown, e.g. snow)
- `feature:` (tactically relevant terrain, 0-5)
  water, deep-water, bridge, cliffs, chasm, lava, stairs, multi-level, traps, cover,
  difficult-terrain, narrow-corridors, open-ground, trees, pillars, doors, statues,
  altar, throne, ice, snow, rubble, webs, mushrooms, crystals, boats, carts, fire,
  treasure, cages, secret-door
- `size:` small (~fits in 20x20 squares), medium (~30x30), large (bigger) - estimate
  from the level of detail (a single room = small; a village block = large).
