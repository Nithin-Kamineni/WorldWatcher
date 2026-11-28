# Phase P · MapCanvas parity list (Konva → Pixi)

> **Closed 2026-11-28: Konva is retired** (the DM's go) — Pixi is the only play-map renderer.
> Final tally: 20 ✅, 27 🟡, 0 ❌, X4 deferred. "Konva" below describes the retired canvas the
> list was written against; the 🟡 rows without a flow are tracked as `EDPa` in checklist.txt.

Every behaviour today's Konva `MapCanvas` (+ its 5 layers) has, which the Pixi canvas must match
before it can become the default (Plan/04 §5.2 step 1). Same props, same coordinate contract
(CLAUDE.md "Map coordinates"). Status is filled in as Phase P lands: ✅ done + tested, 🟡 done,
manual check only, ❌ missing.

Callers: `pages/MapPage.tsx`, `components/play/map/MapPaneSession.tsx`, `pages/PlayerViewPage.tsx`.
They touch the Konva Stage only through `stageRef`: `scaleX() x() y() width() height()`,
`scale({x,y})`, `position({x,y})`, `batchDraw()` (zoom buttons, Reset View) — the Pixi canvas fills
`stageRef` with an adapter exposing exactly those.

**Status as of 2026-11-28** (Pixi = `components/map/PixiMapCanvas.tsx` + `map/render/*`):
**20 ✅, 27 🟡, 0 ❌** (+ X4 deferred). Nothing is missing; every 🟡 is implemented and code-read
against the Konva reference, and is either purely visual (no DOM to assert on) or not yet scripted.

Where the evidence lives:
- `e2e/tests/flows/playmap.spec.ts` (*playmap*) and `e2e/tests/flows/playmap-parity.spec.ts`
  (*parity*) — every test runs on Konva AND Pixi (`?renderer=`), 6/6 and 12/12.
- The other map flows (`combat`, `fog`, `play`) run on Pixi with `E2E_RENDERER=pixi npm run flows`.
- `Client/src/utils/mapCanvasMath.test.ts` (*math*) — the maths both renderers share.

Found while testing, in **Konva** (the reference), not Pixi: (1) a two-finger pinch under the
Select tool does nothing — the Stage is draggable there, the first finger starts a Stage drag,
and Konva fires no `touchmove` while dragging (`Konva.hitOnDragEnabled` is off), so
`useStagePanZoom` never sees the pinch; (2) a two-finger drag never pans — `useStagePanZoom` only
re-anchors the zoom on the moving centre. Pixi does both. The parity N2 test pins (1) as an
expected failure on Konva and checks (2) on Pixi only.

## Layout and coordinates
| # | Behaviour | Status |
|---|---|---|
| C1 | Background contain-fit from `authoredStage` (never the live canvas); `fitScale` pin honoured (`computeBackgroundFit`) | ✅ same `computeBackgroundFit(authored…, fitScale)` call; *playmap* "token drag … survives a reload" (same screen point after reload), *parity* C2 (reopened at 1200x800 keeps the adopted size) |
| C2 | Floor without `authoredStage` adopts the first measured canvas and reports it once (`onAuthoredStageResolved`), never in `readOnly` | ✅ *parity* "C2": stored size = canvas box, exactly one PATCH carrying it, unchanged after reopening at another size; player view writes nothing (it shows "open on the DM screen first"; the canvas `readOnly` guard is code-read) |
| C3 | `onFitChange(fit)` reported up (LOS + wall detect use it) | ✅ *playmap* "a drawn wall … sight stops at it" (LOS needs the reported fit; Pixi variant checks the polygon) |
| C4 | Stage transform frames the IMAGE (not the canvas), swapped sides at 90/270; reapplied on resize, image load, `fitResetEpoch` | ✅ shared `frameStage`, *math* "framing centres the image and swaps sides at 90/270"; re-run triggers code-read (same deps as Konva) |
| C5 | Flip/rotate pivot = background image centre (`flipPivot`); all content in one rotated/flipped group | 🟡 *math* round-trips every rotation x flip and "the pivot maps to itself"; Pixi's floor containers (pivot/rotation/scale in `PlayMapView.apply`) code-read; no e2e on a rotated floor |
| C6 | Rotation never changes the fit (F1.8) | ✅ *math* "never changing the fit (F1.8)"; Pixi's fit memo has no rotation input |
| C7 | Tokens counter-flip (art/labels upright) but rotate with the board | 🟡 `TokenLayer.setOrientation` counter-scales each token's inner group; visual |
| C8 | Walls + fog in IMAGE px, converted through the fit (`imagePointToStage`) | ✅ *playmap* wall stored in image px; *parity* D10 hits walls/doors in image px |
| C9 | `viewCenterRef` getter: stored-space point at the view centre (tap-to-place) | 🟡 same maths as Konva (`screenToVisual` + `toLocalPoint`); not scripted |
| C10 | Stage never 0×0 (MP21) | 🟡 viewport clamped to >= 1 (`viewportRef`, `PlayMapView.setViewport`); Pixi has no buffer-canvas failure mode anyway |

## Navigation
| # | Behaviour | Status |
|---|---|---|
| N1 | Wheel zoom about the pointer, ×1.05 per notch, clamp 0.2–5 (`useStagePanZoom`) | ✅ shared `zoomStageAt` + `WHEEL_SCALE_BY`, *math* "keeps the point under the cursor fixed and clamps to 0.2-5"; *parity* P1 zooms by wheel before dropping |
| N2 | Two-finger pinch zoom + pan on touch | ✅ *parity* "N2" (CDP touch, Select and circle tool): x2.5 about the pinch centre, two-finger drag pans by the drag (Pixi), the second finger cancels the draft (no template), token unmoved. Konva fails under Select and never pans — see the note above |
| N3 | Select tool: drag empty canvas pans the stage | ✅ *parity* "D7" (drag on empty floor pans by the drag, scale unchanged) |
| N4 | `stageRef` adapter for zoom buttons / Reset View | 🟡 adapter code-read (`scaleX x y width height scale position batchDraw`); zoom buttons not scripted |

## Tokens
| # | Behaviour | Status |
|---|---|---|
| T1 | Circular image (or grey disc + initial when no image) at token.size | 🟡 `tokens.ts` (256² circular texture, initial on `#546e7a` disc, CORS failure falls back); visual |
| T2 | Bloodied wash (≤ half HP), relation tint wash, outline colour | 🟡 `tokens.ts`; visual |
| T3 | Current-turn gold ring; selected dashed cyan ring (not in readOnly) | 🟡 `tokens.ts`; visual |
| T4 | Name label under the token | 🟡 `tokens.ts`; visual |
| T5 | Badges: effects count, concentrating, reaction spent, temp HP (temp HP not in readOnly) | 🟡 `tokens.ts`; visual |
| T6 | Drag to move → `onTokenMove(id, x, y)` once on drop, then back to props position (page may snap) | ✅ *playmap* "token drag moves the token, persists, and survives a reload" |
| T7 | Click → `onTokenSelect(token, ctrl/meta)`; double-click → `onTokenStatsRequest` | 🟡 click ✅ (`combat` "select a token and type a number", Pixi run); double-click (400 ms, same token) code-read |
| T8 | Right-click → `onTokenContextMenu(token, clientX, clientY)`, and the map menu does NOT open | ✅ `combat` "right-click a token: the condition menu" (Pixi run); map-menu suppression (`defaultPrevented`) code-read, same as Konva |
| T9 | Empty-canvas click clears selection + template selection, except the click that ends a template draw (MP20 `swallowNextStageClick`) | ✅ `combat` "AoE drawn from empty canvas shows Apply to N at once (MP20)" (Pixi run); *parity* D7 (empty click drops the template selection) |

## Tools (all pointer events, primary pointer only; a second pointer cancels the draft)
| # | Behaviour | Status |
|---|---|---|
| D1 | AoE drafts circle / cone / square / rectangle / line / thin-line; drawn in VISUAL space, stored via `toStoredShape`; min size 6 px | ✅ circle: `combat` MP20 test + *parity* D7; other types share `startDraft`/`extendDraft`/`toStoredShape` (*math* "a cone drafted on a rotated, flipped floor") |
| D2 | Snap: origin on an intersection, size in whole squares (`snapShapes`, Alt = free) | ✅ *parity* D7 (move lands within half a square of the snapped target, resize in whole squares); Alt code-read |
| D3 | Feet label on the draft | 🟡 `overlay.ts setDraft`; visual |
| D4 | Marker (freehand) | 🟡 `startMarker` / `extendDraft` shared; not scripted |
| D5 | Ruler: dashed line, end dots, "N (M feet)" label | 🟡 `overlay.ts setDraft`; visual |
| D6 | Eraser: click a shape → `onEraseShape` | 🟡 hit test code-read (`hitShape`: in-shape or within max(20, stroke)/2 of a line); not scripted |
| D7 | Select tool: templates get a centre grab handle (drag = move, click = select), resize handle when selected, feet label; `onShapeChange` once per drag; snap | ✅ *parity* "D7": resize by the handle, move by the centre, exactly one PATCH per drag, resize handle inert once deselected, click on the centre re-selects; feet label visual |
| D8 | Fog brush reveal/hide: live preview, ONE `onFogPaint(imagePoints, radius, reveal)` on release | ✅ `fog` "a stroke reveals and persists" (Pixi run); one call per stroke code-read |
| D9 | Wall draw / door draw: straight segment in image px, min 6 px → `onWallComplete` / `onDoorComplete` | ✅ *playmap* wall test; *parity* D10 draws a door |
| D10 | Wall erase: click a wall or door → erase; door toggle with the door tool or Select + walls shown | ✅ *parity* "D10": door tool click opens (no second door drawn), Select with walls hidden does nothing, Select + Show closes, Erase removes the wall then the door |
| D11 | `onPointerLeave` ends the draft like a release; `pointercancel` drops it | 🟡 `pointercancel` drops it (code-read). Pixi takes pointer capture instead of ending on leave: a draft dragged off the canvas keeps going and commits on release wherever it happens — same result for a release outside, and no half-stroke when the pointer brushes a toolbar |

## Layers
| # | Behaviour | Status |
|---|---|---|
| L1 | Grid square / hex, colour, thickness, extent covers the rotated image (`gridBoundsFor`), anchored at origin | 🟡 `overlay.ts drawGrid` with the shared `gridBoundsFor`; visual |
| L2 | Shapes: fill opacity (AOE_SHAPE_OPACITY), strokes (STROKE_SHAPE_OPACITY), round caps | 🟡 `overlay.ts drawShape`; visual |
| L3 | Fog: full sheet, explored mask punched to FOG_EXPLORED_OPACITY (bilinear-softened 90×120 grid), vision polygons fully clear, brush preview last; DM opacity 0.72, player preview / player view 1 | 🟡 `fog.ts` (same tiers and order, `erase` blend); the polygon it draws is checked by *playmap*'s Pixi wall test; pixels visual |
| L4 | Walls (blue), doors closed orange solid / open green dashed, draft wall/door, only when `showWalls` or a draft exists; never in readOnly | 🟡 `overlay.ts WallsLayer`; visual |
| L5 | Fog above tokens and grid; walls above fog | 🟡 scene order in `PlayMapView.build` (floorA tokens+grid, floorB fog, floorC walls) |

## Page integration
| # | Behaviour | Status |
|---|---|---|
| P1 | Drag-and-drop: token def / encounter entry / favourite creature → stored point (`toLocalPoint`) | ✅ *parity* "P1": all three MIME types dropped after a wheel zoom; each stored at the floor point under the cursor (< 1.5 px) and drawn there |
| P2 | Right-click on the map (not a token) → `onCanvasContextMenu(clientX, clientY)`; browser menu never opens | 🟡 same container handler as Konva; not scripted |
| P3 | Cursor: default for select / readOnly, crosshair otherwise | 🟡 container `sx`; `move` over a template handle; visual |
| P4 | `readOnly` (player view): no input at all, no walls, no DM badges, no migration write | ✅ *playmap* "the player view … read-only" (a drag moves nothing, Pixi); *parity* C2 (no migration write); walls/badges code-read |
| P5 | Container styling: paper background + radius, transparent in readOnly | 🟡 container `sx`; visual |

## New in Pixi (not parity, Plan/04 §5.1)
| # | Behaviour | Status |
|---|---|---|
| X1 | Background from the 512² WebP pyramid when the asset has one (low-res first, visible tiles at the right level, LRU) — full image otherwise, with a pyramid build requested in the background | 🟡 every flow's background comes from a pyramid on the dev DB (`backgroundLoaded`); pytest `test_request_pyramid_builds_once_then_serves_meta`; level choice / LRU not asserted |
| X2 | Drafts, drags and previews never write React state per pointer move (charter S1) | 🟡 measured by `e2e/tests/perf/playmap.perf.spec.ts` (2 MapCanvas renders per move, both renderers); that spec still fails its commit-time assertion, see `phaseP-handoff.md` |
| X3 | Context loss rebuilds the scene (charter S4) | 🟡 `PixiHost` rebuild + `PlayMapView.build` replays the last state; not scripted for the play map |
| X4 | Lights from `map_floors.lighting` — **deferred to Phase 7**: nothing writes `lighting` today and MapCanvas has no prop for it; adding one would break "props identical". The battlemap editor (Phase 7) is what authors lights. | deferred |
