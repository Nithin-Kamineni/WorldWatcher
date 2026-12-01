import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';
import { addWalls, openNewBattlemap, run, settleAll } from './editorBattle';
import { openInspectorTab } from './editorUi';

/** Phase 7 floors (editor/core/battle/floors.ts, render/floorHider.ts): the switcher in the layers
 * panel adds / renames / deletes floors, the panel lists the shown floor's layers only, the scene
 * draws only them (every renderer's containers), Alt+PageUp/Down steps floors, a delete is one
 * undo step, and a two-floor send makes two map floors. */

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

/** Per layer id: is any of its scene containers visible (after a frame)? */
async function layerShown(page: Page): Promise<Record<string, boolean>> {
  return page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const out: Record<string, boolean> = {};
    for (const g of editor.doc.groups) for (const l of g.layers) {
      const cs = (scene.layerContainers(l.id) as Array<{ visible: boolean } | null | undefined>).filter(Boolean);
      if (cs.length) out[l.id] = cs.some((c) => c!.visible);
    }
    return out;
  });
}

const floorOf = (page: Page) =>
  page.evaluate(() => {
    const { editor } = window.__wwEditor!;
    return Object.fromEntries(editor.doc.groups.flatMap((g: { layers: Array<{ id: string; floor?: string }> }) => g.layers).map((l: { id: string; floor?: string }) => [l.id, l.floor ?? 'f1']));
  });

test('floors: add / switch / rename / delete with undo; the panel and the scene show one floor', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await openNewBattlemap(page, scratch, 'E2E Floors', 6, 4);
  await addWalls(page, [{ id: 'w1', points: [0, 140, 420, 140] }], []);
  // A road on the ground floor: something visible there (a new floor's paint layer is empty), and
  // a vector renderer's containers to hide.
  await run(page, 'path.add', { points: [50, 50, 500, 300, 800, 100] });
  await settleAll(page);
  // Plan/11 UI2: the floor switcher sits atop the layer tree, which is the inspector's Layers tab.
  await openInspectorTab(page, 'layers');
  const switcher = page.getByTestId('floor-switcher');
  await expect(switcher).toHaveAttribute('data-floor-count', '1');

  // Add a floor through the UI.
  await page.getByTestId('floor-menu-button').click();
  await page.getByTestId('floor-add').click();
  await page.getByTestId('floor-name-input').fill('Cellar');
  await page.getByTestId('floor-name-save').click();
  await expect(switcher).toHaveAttribute('data-floor-count', '2');
  await expect(switcher).toHaveAttribute('data-active-floor', 'f2');
  await expect(switcher).toContainText('Cellar');

  // The panel lists the Cellar's own Walls + Lights layers only (not the ground floor's paint).
  const panel = page.getByTestId('layer-panel');
  await expect(panel).not.toContainText('Floor');
  const floors = await floorOf(page);
  let shown = await layerShown(page);
  for (const [id, f] of Object.entries(floors)) if (id in shown && f === 'f1') expect(shown[id], `ground-floor layer ${id} hidden while the Cellar is shown`).toBe(false);

  // Alt+PageDown back to the ground floor: its layers come back.
  await page.locator('canvas').first().hover();
  await page.keyboard.press('Alt+PageDown');
  await expect(switcher).toHaveAttribute('data-active-floor', 'f1');
  await expect(panel).toContainText('Floor');
  shown = await layerShown(page);
  for (const [id, f] of Object.entries(floors)) if (id in shown) expect(shown[id], `layer ${id} on ${f}`).toBe(f === 'f1');
  // Alt+PageUp steps up to the Cellar (ED7a 6) and wraps from the top floor to the ground floor.
  await page.keyboard.press('Alt+PageUp');
  await expect(switcher).toHaveAttribute('data-active-floor', 'f2');
  await expect(panel).not.toContainText('Floor');
  await page.keyboard.press('Alt+PageUp');
  await expect(switcher).toHaveAttribute('data-active-floor', 'f1');
  await expect(panel).toContainText('Floor');

  // Rename through automation, delete through the UI, undo brings it all back.
  await run(page, 'floor.rename', { floorId: 'f2', name: 'Deep cellar' });
  await run(page, 'floor.setActive', { floorId: 'f2' });
  await addWalls(page, [{ id: 'w2', points: [0, 0, 140, 0] }], []);
  await page.getByTestId('floor-menu-button').click();
  await page.getByTestId('floor-delete').click();
  await page.getByTestId('floor-delete-confirm').click();
  await expect(switcher).toHaveAttribute('data-floor-count', '1');
  const afterDelete = await page.evaluate(() => window.__wwEditor!.editor.doc.walls.map((w: { id: string }) => w.id));
  expect(afterDelete).toEqual(['w1']);
  await page.keyboard.press('Control+z');
  await expect(switcher).toHaveAttribute('data-floor-count', '2');
  const restored = await page.evaluate(() => window.__wwEditor!.editor.doc.walls.map((w: { id: string }) => w.id).sort());
  expect(restored).toEqual(['w1', 'w2']);
  // The last floor cannot be deleted.
  const list = await run(page, 'floor.list');
  expect(list.floors.map((f: { name: string }) => f.name)).toEqual(['Ground floor', 'Deep cellar']);

  // A two-floor send makes two map floors, matched by editorFloorId.
  await settleAll(page);
  const sent = await run(page, 'project.sendToMap', { campaignId: scratch.campaign.id });
  scratch.track('maps', sent.mapId);
  expect(sent.floors.map((f: { name: string; editorFloorId: string }) => [f.editorFloorId, f.name])).toEqual([['f1', 'Ground floor'], ['f2', 'Deep cellar']]);
  // Different floors render differently (the Cellar has no floor paint): different assets.
  expect(sent.floors[0].assetId).not.toBe(sent.floors[1].assetId);
  const mapFloors = await scratch.api<Array<{ walls: Array<{ id: string }> }>>('GET', `/maps/${sent.mapId}/floors`);
  expect(mapFloors.map((f) => f.walls.map((w) => w.id))).toEqual([['w1'], ['w2']]);
});
