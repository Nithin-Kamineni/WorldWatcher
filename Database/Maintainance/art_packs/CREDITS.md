# Art pack credits

Art imported by `scripts/import_art_packs.py` (Plan/09 ART2). **None of these files are in git,
the Docker images or the DB backup.** They are downloaded by the user, for personal use, into
`Database/Maintainance/assets/editor/art-packs/` (git-ignored). `manifest.json` beside this file
holds the machine-readable version: source URLs, the download's sha256, and the date each licence
was checked. Every imported row carries its `credit`, `licence`, `licence_url`, `licence_checked`
and `source_url` in `editor_assets.raw_data`.

## Forgotten Adventures - !Core Mapmaking Pack

- **Credit line:** Forgotten Adventures - forgotten-adventures.net
- **Pack:** <https://www.forgotten-adventures.net/product/map-making/assets/core-mapmaking-pack/>
  ("!Core Assets Webp v1.04", FA's update of 2026-10-01; free, public download, no login)
- **Licence:** Forgotten Adventures License Agreement,
  <https://docs.google.com/document/d/1YVEXSHlePMtlD-CPAigBF_b_dX9AoLEDJt4mv0oVyvQ/edit>
  (linked from <https://forgotten-adventures.net/info/>). Unversioned; **checked 2026-11-29**.
- **Use here:** personal use only, on the user's own machine (the user's decision, 2026-11-29).
  The agreement's section 3 lists "embedding Assets ... into: 1. Mapmaking software" among the
  forbidden activities and points to Contact@forgotten-adventures.net for a special licence. So
  the art is never bundled, shipped or served beyond localhost; it is a user-side import of files
  the user downloaded themselves.
- **Credit on exports:** the agreement's section 11 requires, when a Product is displayed or
  distributed, "a link to www.forgotten-adventures.net and a statement like 'maps were created
  using assets from Forgotten Adventures'". Exported maps that use FA art must carry that.

## Not imported

- **2-Minute Tabletop** - approved, but clashes in style with FA (Plan/09 §3). Its asset packs are
  $5 each or a Patreon reward, and even free items go through the store's checkout (checked
  2026-11-29).
