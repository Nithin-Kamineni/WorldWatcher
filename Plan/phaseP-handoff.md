# Phase P handoff (2026-11-28)

> **Phase P is complete and committed** (checklist `EDP`). Konva, react-konva and use-image are
> removed; the renderer switch (`?renderer=`, Settings > Performance "Play map") is gone. The
> perf proof passed on both GPUs: drop commit Konva 21.1 / 16.3 ms -> Pixi ~11 / ~10 ms
> (RTX / Iris Xe), Pixi work p95 0.5 ms. The fixes were mostly the page - see CLAUDE.md "Play
> map on Pixi". Open follow-ups: `EDPa`, `MP22`. Everything below is the mid-phase log.

Where the play-map-on-Pixi work stood mid-phase. Read with `Plan/phaseP-parity.md`
(the parity list) and CLAUDE.md's "Map editor" section. **Nothing in Phase P is committed yet** —
it is all in the working tree. Phases 0, 0A, 1 are committed (`194310a`, `fe266f2`, `2ede88a`,
`9348d33`).

## Done (verified)
- Parity list: `Plan/phaseP-parity.md` (46 behaviours; status column not filled in yet).
- Pyramids: `POST /assets/{id}/pyramid` (on-demand build, `Server/app/api/routers/assets.py`),
  `Server/scripts/build_floor_pyramids.py` (bulk; already run: all 1,189 floor backgrounds on the
  dev DB have pyramids), `_replace_with_retry` in `services/pyramid.py` (Windows WinError 5).
  pytest: `tests/test_export_jobs.py` incl. `test_request_pyramid_builds_once_then_serves_meta`.
- Shared maths: `Client/src/utils/mapCanvasMath.ts` (+ `.test.ts`, 25 tests: every rotation x
  flip round-trip, framing, zoom, drafts, hit testing). The Konva canvas now imports it too.
- Pixi renderer: `Client/src/map/render/` — `PlayMapView.ts` (on-demand rendering, scene graph in
  Konva's layer order), `background.ts` (pyramid streaming + single-image fallback), `tokens.ts`,
  `overlay.ts` (grid, shapes, handles, drafts, ruler, walls/doors), `fog.ts` (one RenderTexture,
  `erase` blend).
- `Client/src/components/map/PixiMapCanvas.tsx` — same props as Konva; fills `stageRef` with an
  adapter (scaleX/x/y/width/height/scale()/position()/batchDraw()); input state machine in refs.
- `MapCanvas.tsx` is now a switch: `MapCanvasKonva.tsx` (the old file, renamed) is the default;
  `?renderer=pixi|konva` or Settings > Performance "Play map: Konva | GPU (beta)"
  (`useEditorUiStore.playMapRenderer`, `hooks/usePlayMapRenderer.ts`). Pixi is lazy-loaded.
- e2e: `E2E_RENDERER=pixi npm run flows` and plain `npm run flows` both 24/24. New
  `tests/flows/playmap.spec.ts` (token drag + persist + reload, wall in image px + sight stops at
  it, player view read-only) 6/6 on both renderers. Flow helpers are renderer-agnostic
  (`window.__wwPlayMap.view.tokenScreenPoints()`, `waitForMapCanvas`).
- `tsc -b` clean at last check.

## In progress: perf proof (`e2e/tests/perf/playmap.perf.spec.ts`)
First run, RTX 4070, 9800x6720 floor, fog on, 20 tokens, 300 walls (`npm run perf -- tests/perf/playmap.perf.spec.ts`):

| | Konva | Pixi |
|---|---|---|
| Pixi per-frame work while dragging (budget <= 8 ms) | n/a | p95 0.5 ms |
| pointer-up -> painted frame, median | 34.6 ms | 30.6 ms |
| MapCanvas renders per move | 2 | 2 |

The test's `commitMedian < 21.8` assertion fails. 21.8 ms (CLAUDE.md) was measured differently
and without fog + 300 walls. The commit cost is the page (React re-render + line of sight in
`useMapSession`/`useVisionPolygons`), shared by both renderers. **Next:** profile the drop
(Chrome trace on the production build), cut the page's work per move, then decide the
assertion with the user (compare against Konva on the same scenario, not the old number).
Also run it on `perf-igpu`.

## Then
1. Fill the status column of `Plan/phaseP-parity.md`; check N2 pinch, D7 resize, D10 door toggle,
   P1 drag-and-drop, C2 authored-stage adoption by hand or by flow.
2. Gates: `npm test`, `npx tsc -b`, `npx oxlint src` (10 warnings), `npm run build`,
   `cd e2e; npm run smoke`, `npm run flows`, `E2E_RENDERER=pixi npm run flows`, `npm run perf`,
   `npm run perf:igpu`, `cd Server; .venv/Scripts/python.exe -m pytest -q`.
3. CLAUDE.md map sections (Pixi canvas, renderer switch), checklist `EDP`, commit.
4. **CHECKPOINT with the user before making Pixi the default.** Konva is removed only after the
   user has run a real session on Pixi.

## Traps found this session
- Many files are CRLF: scripted LF-only `replace` silently no-ops (it bit `helpers.ts` twice).
  Normalise line endings in edit scripts, or use the Edit tool.
- A pyramid tile cached by one tab came back CORS-blocked in a second tab of the same browser:
  tile and image fetches use `cache: 'no-cache'` (revalidate, 304).
- The Pixi map shows the hardware consent dialog on first use; tests must seed
  `worldwatcher-editor-ui` `rememberedConsent: 'allowed'` or the modal swallows clicks.
- Headless shell = SwiftShader: GPU-heavy flows (editor) use `channel: 'chromium'` + GPU args,
  or 8 parallel workers time out.
- Lights (X4) are deferred to Phase 7 (no prop for them, nothing authors them).
