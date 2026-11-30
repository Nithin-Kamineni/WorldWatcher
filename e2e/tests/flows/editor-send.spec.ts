import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';
import { backgroundLoaded, exploredCells, getFloor, openMap } from './helpers';
import { addWalls, openNewBattlemap, PX, run, settleAll } from './editorBattle';

/** Phase 7 "Send to campaign map" + "Save to library" (editor/io/battlemapSend.ts, Server
 * routers/battlemap_send.py), end to end on the real GPU:
 *
 *  1. A two-room battlemap (a wall down the middle with a closed door in it) is sent to a NEW
 *     campaign map through automation (`project.sendToMap`): image, grid, walls, door.
 *  2. On the map page a token's line of sight stops at the closed door; once the door is opened
 *     it passes.
 *  3. A re-send (with an extra wall) keeps the token, the explored fog and the door's open state.
 *  4. "Save to library" makes a library map that the library listing finds.
 *
 * Writes go to the scratch world. */

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

/** 10 x 5 squares: rooms 0..700 and 700..1400, a door at y 280..420 in the wall x = 700. */
const WALLS = [
  { id: 'w1', points: [700, 0, 700, 280] },
  { id: 'w2', points: [700, 420, 700, 700] },
];
const DOOR = { id: 'd1', points: [700, 280, 700, 420] };

type ViewState = { visionPolygons: number[][]; tokens: Array<{ x: number; y: number }>; fit: { x: number; y: number; scale: number } };

/** Is the image point (x, y) inside the first token's sight polygon (what the view draws)? */
async function seesImagePoint(page: Page, x: number, y: number): Promise<boolean | null> {
  return page.evaluate(
    ([px, py]) => {
      const s = (window as unknown as { __wwPlayMap?: { view: { state: ViewState } } }).__wwPlayMap?.view.state;
      const poly = s?.visionPolygons?.[0];
      if (!poly) return null;
      let c = false;
      for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
        const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) c = !c;
      }
      return c;
    },
    [x, y] as const,
  );
}

test('send to campaign map: walls + door reach the play map, LOS obeys the door, a re-send keeps play state; save to library', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  const projectId = await openNewBattlemap(page, scratch, 'E2E Two Rooms');
  await addWalls(page, WALLS, [DOOR]);
  await settleAll(page);

  const sent = await run(page, 'project.sendToMap', { campaignId: scratch.campaign.id });
  expect(sent.status).toBe('ok');
  expect(sent.createdMap).toBe(true);
  scratch.track('maps', sent.mapId);
  const map = await scratch.api<{ id: string; slug: string; grid_size: number; grid_enabled: boolean; primary_floor_id: string }>('GET', `/maps/${sent.mapId}`);
  expect(map.grid_enabled).toBe(true);
  const floorId = map.primary_floor_id;
  let floor = await getFloor(scratch, map.id, floorId);
  expect(floor.walls).toEqual(WALLS);
  expect(floor.doors).toEqual([{ ...DOOR, open: false }]);
  const stage = (floor.raw_data as { editorFloorId: string; authoredStage: { width: number; height: number; fitScale: number } });
  expect(stage.editorFloorId).toBe('f1');
  expect(stage.authoredStage.width).toBeCloseTo(180, 6);
  expect(stage.authoredStage.height).toBeCloseTo(90, 6);
  expect(stage.authoredStage.fitScale).toBeCloseTo(map.grid_size / PX, 9);
  expect((await scratch.api<{ linked_map_id: string }>('GET', `/map-projects/${projectId}`)).linked_map_id).toBe(map.id);

  // A token in the left room, level with the door (stage px; the grid is 18 px per square).
  const k = map.grid_size / PX;
  await scratch.api('POST', `/map-floors/${floorId}/tokens`, { name: 'Scout', x: 350 * k, y: 350 * k, size: map.grid_size, raw_data: { visionRadius: 300 } });

  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}`));
  await expect.poll(() => backgroundLoaded(page)).toBe(true);
  await page.getByRole('button', { name: 'Fog of war & walls' }).click();
  await page.getByLabel('Fog of war', { exact: true }).check();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Preview as players see it')).toBeHidden();

  // Closed door: the token sees its own room, not past the door.
  await expect.poll(() => seesImagePoint(page, 525, 350)).toBe(true);
  await expect.poll(() => seesImagePoint(page, 1050, 350)).toBe(false);

  // Open the door (play state): sight passes through the doorway.
  await scratch.api('PATCH', `/map-floors/${floorId}`, { doors: [{ ...DOOR, open: true }] });
  await expect.poll(() => seesImagePoint(page, 1050, 350), { timeout: 15_000 }).toBe(true);

  // The explored mask reaches the server (debounced).
  await expect.poll(async () => exploredCells(((await getFloor(scratch, map.id, floorId)).raw_data as { fog?: { explored?: string } })?.fog), { timeout: 15_000 }).toBeGreaterThan(0);
  // The mask keeps growing for a moment after the door opens (debounced writes): wait until two
  // reads a second apart agree before taking it as the "before" the re-send must keep.
  let before = (await getFloor(scratch, map.id, floorId)).raw_data as { fog: { explored: string } };
  await expect(async () => {
    await page.waitForTimeout(1000);
    const now = (await getFloor(scratch, map.id, floorId)).raw_data as { fog: { explored: string } };
    const same = now.fog.explored === before.fog.explored;
    before = now;
    expect(same).toBe(true);
  }).toPass({ timeout: 20_000 });

  // Re-send from the editor with one more wall: silent (opening a door is not a map edit).
  await page.goBack();
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await addWalls(page, [{ id: 'w3', points: [0, 600, 300, 600] }], []);
  await settleAll(page);
  const again = await run(page, 'project.sendToMap', {});
  expect(again).toMatchObject({ status: 'ok', mapId: map.id, createdMap: false, createdFloors: [], keptFloors: [] });
  floor = await getFloor(scratch, map.id, floorId);
  expect((floor.walls as unknown[]).length).toBe(3);
  expect(floor.doors).toEqual([{ ...DOOR, open: true }]);
  expect((floor.raw_data as { fog: { explored: string } }).fog.explored).toBe(before.fog.explored);
  const tokens = await scratch.api<Array<{ name: string }>>('GET', `/map-floors/${floorId}/tokens`);
  expect(tokens.map((t) => t.name)).toEqual(['Scout']);

  // Save to library -> a campaign-less map the library lists, with the walls and the door.
  const lib = await run(page, 'project.saveToLibrary', { name: `E2E Two Rooms ${Date.now()}`, addTags: ['site:dungeon'] });
  scratch.track('map-library', lib.mapId);
  expect(lib.created).toBe(true);
  expect(lib.tags).toEqual(expect.arrayContaining(['floors:single', 'size:small', 'site:dungeon']));
  const listed = await scratch.api<{ items: Array<{ id: string }> }>('GET', `/map-library?q=${encodeURIComponent(lib.name)}`);
  expect(listed.items.map((m) => m.id)).toEqual([lib.mapId]);
  const libFloors = await scratch.api<Array<{ walls: unknown[]; doors: unknown[] }>>('GET', `/maps/${lib.mapId}/floors`);
  expect(libFloors[0].walls).toHaveLength(3);
  expect(libFloors[0].doors).toHaveLength(1);
  // Re-saving updates the same library map.
  const lib2 = await run(page, 'project.saveToLibrary', { name: lib.name });
  expect(lib2).toMatchObject({ mapId: lib.mapId, created: false });
});

test('send dialog: shows the floors and the unreviewed auto-walls, creates the map, then Edit in editor links back', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await openNewBattlemap(page, scratch, 'E2E Dialog Send', 6, 4);
  await page.evaluate(async () => {
    const { editor } = window.__wwEditor!;
    const layer = editor.doc.groups.flatMap((g: { layers: Array<{ id: string; kind: string }> }) => g.layers).find((l: { kind: string }) => l.kind === 'walls').id;
    await editor.editVector('walls', 'Auto walls', { put: [{ id: 'wa', layer, points: [0, 0, 280, 0], candidate: 'geometry' }], remove: [] });
  });
  await settleAll(page);
  await page.getByTestId('send-to-map').click();
  const dialog = page.getByTestId('send-dialog');
  await expect(dialog.getByTestId('send-floors')).toContainText('Ground floor');
  await expect(dialog.getByTestId('send-floors')).toContainText('new floor');
  await expect(dialog.getByTestId('send-unreviewed')).toContainText('1 auto-wall candidate');
  await dialog.getByTestId('send-confirm').click();
  await expect(dialog.getByTestId('send-result')).toBeVisible({ timeout: 120_000 });
  const href = await dialog.getByTestId('send-open-map').getAttribute('href');
  expect(href).toContain('/maps/');
  const mapSlug = href!.split('/maps/')[1];
  const maps = await scratch.api<{ items: Array<{ id: string; slug: string }> }>('GET', `/maps?campaign_id=${scratch.campaign.id}`);
  const created = maps.items.find((m) => m.slug === mapSlug || m.id === mapSlug)!;
  expect(created, `the new map (${mapSlug})`).toBeTruthy();
  scratch.track('maps', created.id);
  await dialog.getByTestId('send-open-map').click();
  // (Regression: in the desktop shell the maps store was already loaded, so this landed on the
  // maps list until postSend invalidated it.)
  await expect(page).toHaveURL(/\/maps\/[^/]+$/);
  await expect.poll(() => backgroundLoaded(page), { timeout: 20_000 }).toBe(true);

  // The Maps page offers "Edit in editor" on it, and it opens this project.
  await page.goto(scratch.campaignUrl('/maps'));
  await page.getByTestId('map-edit-in-editor').first().click();
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await expect(page.getByTestId('editor-title')).toHaveText('E2E Dialog Send');
});

test('send conflict (ED7a 6): the map page edited the walls since the last send - the dialog asks per floor, Merge keeps both', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await openNewBattlemap(page, scratch, 'E2E Send Conflict', 6, 4);
  await addWalls(page, [{ id: 'w1', points: [0, 140, 420, 140] }], []);
  await settleAll(page);
  const sent = await run(page, 'project.sendToMap', { campaignId: scratch.campaign.id });
  expect(sent.status).toBe('ok');
  scratch.track('maps', sent.mapId);
  const floorId = sent.floors[0].id as string;

  // The DM draws a wall on the map page (the floor's walls now differ from what was sent) ...
  const onMap = await getFloor(scratch, sent.mapId, floorId);
  const mapWall = { id: 'm1', points: [140, 280, 560, 280] };
  await scratch.api('PATCH', `/map-floors/${floorId}`, { walls: [...(onMap.walls as unknown[]), mapWall] });
  // ... and the editor changes its walls too: a re-send would overwrite the map's edit.
  await addWalls(page, [{ id: 'w2', points: [280, 0, 280, 140] }], []);
  await settleAll(page);
  // Automation answers with the conflict rather than failing.
  const auto = await run(page, 'project.sendToMap', {});
  expect(auto.status).toBe('conflict');

  // The dialog: one floor in conflict, Merge preselected; send with it.
  await page.getByTestId('send-to-map').click();
  const dialog = page.getByTestId('send-dialog');
  // The linked map loads asynchronously as the default target: wait for it, or this would create a new map.
  await expect(dialog.getByTestId('send-confirm')).toHaveText(/Update map/, { timeout: 30_000 });
  await dialog.getByTestId('send-confirm').click();
  await expect(dialog.getByTestId('send-conflicts')).toBeVisible({ timeout: 60_000 });
  await expect(dialog.getByTestId('send-conflicts')).toContainText('walls');
  const choice = dialog.getByTestId('send-choice-f1');
  await expect(choice.getByTestId('send-choice-f1-merge')).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByTestId('send-confirm')).toHaveText(/Send with these choices/);
  await dialog.getByTestId('send-confirm').click();
  await expect(dialog.getByTestId('send-result')).toBeVisible({ timeout: 120_000 });

  // Merge: the editor's walls AND the one drawn on the map page.
  const after = await getFloor(scratch, sent.mapId, floorId);
  expect((after.walls as Array<{ id: string }>).map((w) => w.id).sort()).toEqual(['m1', 'w1', 'w2']);
  // Nothing left to resolve: the next send is silent again.
  const again = await run(page, 'project.sendToMap', {});
  expect(again.status).toBe('ok');
});
