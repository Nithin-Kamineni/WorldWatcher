# Map library pipeline (2026-11-28)

How `../manifest.json` was produced. Re-run it to add more maps.

1. **Collect listings.** Pinterest boards were read in Chrome (Pinterest's own board feed,
   called from a logged-out page) and saved as `pinterest_*.json`. The Imgur album uses
   `imgur.com/ajaxalbums/getimages/<id>/hit.json`. Reddit could not be reached: Chrome
   blocks reddit.com and plain HTTP gets a 403.
2. `build_candidates.py` merges the listings and drops images under 1500 px on the long edge.
3. `download.py` downloads originals into `assets/maps/_staging/raw/` and makes 640 px
   thumbnails for review.
4. `dedupe_batch.py` removes near-duplicates by dHash. It keeps the largest copy and keeps
   day/night variants (they differ in luminance). It then writes title-sorted batches of
   about 31 images.
5. Classification: one agent per batch followed `INSTRUCTIONS.md`, and a second agent
   independently validated the batch. Their output is in `../classification/batch_*.json`.
   Same-named maps were then resolved by eye; those decisions are in
   `../classification/collision_decisions.json`.
6. `build_manifest.py` groups images into maps and floors and keeps quality ≥ 3 with a
   short edge ≥ 900 px. It copies the kept images to `assets/maps/library/<sha256>.<ext>`
   and writes `../manifest.json`.
7. `scripts/seed_map_library.py` loads the manifest into the DB. It is idempotent.

Result: 1,696 candidates → 1,269 unique → 1,188 kept → 839 maps with 1,182 floors.
