import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';
import { openInspectorTab } from './editorUi';

/** Plan/11 UI3 (checklist ED9a 13, 06 U10 / U12): the Layers tab is a `role=tree` you can drive
 * from the keyboard, with a right-click menu, and the active layer's details in a card under the
 * list rather than inside its row.
 *
 * It also covers ED3a 4 from the DOM side - removing a material from the MIDDLE of a texture
 * layer's list (the weights move with it; `editor-phase3.spec.ts` proves the pixels and the undo).
 *
 * Everything here is driven the way the DM drives it: real keys on real rows. The automation
 * bridge is used only to make the map and read the document back. */

type Batch = { ok: boolean; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = (await page.evaluate((c) => (window as any).worldwatcher.automation.command(c), commands)) as Batch;
  expect(res.ok, res.error ?? JSON.stringify(res.results.find((r) => !r.ok))).toBe(true);
  return res;
};

/** The layer the tree's focus is on (its row id), and the layers as the document has them. */
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('data-rowid') ?? null);
const layers = (page: Page) =>
  page.evaluate(() =>
    window.__wwEditor!.editor.doc.groups.flatMap((g: any) =>
      g.layers.map((l: any) => ({ id: l.id, kind: l.kind, name: l.name, visible: l.visible, locked: l.locked, gmOnly: l.gmOnly })),
    ),
  );
const layerById = async (page: Page, id: string) => (await layers(page)).find((l) => l.id === id)!;

async function openEditor(page: Page, scratch: any, name: string) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui')) localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 20_000 });
  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name, width: 2048, height: 1024 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });
}

test('UI3: the Layers tab is a keyboard tree with a right-click menu', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await openEditor(page, scratch, 'E2E Layer keys');

  // Three layers of our own: two stamps layers share a group (so a move has somewhere to go),
  // and the labels layer is the one we delete.
  const added = await run(page, [
    { name: 'layer.add', args: { kind: 'stamps', name: 'Symbols' } },
    { name: 'layer.add', args: { kind: 'stamps', name: 'Trees' } },
    { name: 'layer.add', args: { kind: 'labels', name: 'Places' } },
  ]);
  const stampsId = added.results[0].result.layerId as string;
  const treesId = added.results[1].result.layerId as string;
  const labelsId = added.results[2].result.layerId as string;

  await openInspectorTab(page, 'layers');
  const panel = page.getByTestId('layer-panel');
  const stamps = page.getByTestId(`layer-${stampsId}`);
  await expect(stamps).toBeVisible();

  // Clicking a row makes it active and gives it the tree's focus.
  await stamps.click();
  expect(await focused(page)).toBe(stampsId);
  await expect(stamps).toHaveAttribute('aria-selected', 'true');

  // Space hides and shows. (The editor's global hotkeys listen on window, so a key the tree
  // handles must not also reach them - if it did, this would switch tools instead.)
  expect((await layerById(page, stampsId)).visible).toBe(true);
  await page.keyboard.press(' ');
  await expect.poll(async () => (await layerById(page, stampsId)).visible).toBe(false);
  await page.keyboard.press(' ');
  await expect.poll(async () => (await layerById(page, stampsId)).visible).toBe(true);

  // L locks, G makes it GM-only (atlas).
  await page.keyboard.press('l');
  await expect.poll(async () => (await layerById(page, stampsId)).locked).toBe(true);
  await page.keyboard.press('l');
  await expect.poll(async () => (await layerById(page, stampsId)).locked).toBe(false);
  await page.keyboard.press('g');
  await expect.poll(async () => (await layerById(page, stampsId)).gmOnly).toBe(true);
  await page.keyboard.press('g');
  await expect.poll(async () => (await layerById(page, stampsId)).gmOnly).toBe(false);

  // Arrows walk the tree, group headers included; the focus never leaves the panel.
  await page.keyboard.press('ArrowDown');
  const below = await focused(page);
  expect(below).not.toBe(stampsId);
  await page.keyboard.press('ArrowUp');
  expect(await focused(page)).toBe(stampsId);

  // F2 renames in place; Enter commits.
  await page.keyboard.press('F2');
  await expect(page.getByLabel('Layer name')).toBeVisible();
  await page.getByLabel('Layer name').fill('Towns');
  await page.getByLabel('Layer name').press('Enter');
  await expect.poll(async () => (await layerById(page, stampsId)).name).toBe('Towns');
  await expect(panel.getByText('Towns')).toBeVisible();

  // Alt+Up moves the layer inside its group - one undo step, and the list redraws in the new order.
  const stampOrder = async () => (await layers(page)).filter((l) => l.kind === 'stamps').map((l) => l.id);
  expect(await stampOrder()).toEqual([stampsId, treesId]);
  await page.getByTestId(`layer-${stampsId}`).click();
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(stampOrder).toEqual([treesId, stampsId]);
  await page.keyboard.press('Control+z');
  await expect.poll(stampOrder).toEqual([stampsId, treesId]);

  // Right-click opens the menu; "Show only this layer" hides the rest in ONE undo step.
  await page.getByTestId(`layer-${stampsId}`).click({ button: 'right' });
  const menu = page.getByTestId('layer-context-menu');
  await expect(menu).toBeVisible();
  await page.getByTestId('layermenu-show-only').click();
  await expect.poll(async () => (await layers(page)).filter((l) => l.visible).map((l) => l.id)).toEqual([stampsId]);
  // ...and ONE step, not one per layer.
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await layers(page)).every((l) => l.visible)).toBe(true);

  // "Show all layers" after hiding one by hand.
  await page.getByTestId(`layer-${labelsId}`).click();
  await page.keyboard.press(' ');
  await expect.poll(async () => (await layerById(page, labelsId)).visible).toBe(false);
  await page.getByTestId(`layer-${labelsId}`).click({ button: 'right' });
  await page.getByTestId('layermenu-show-all').click();
  await expect.poll(async () => (await layers(page)).every((l) => l.visible)).toBe(true);

  // The land layer is the map's own: the menu says so rather than offering a delete that refuses.
  const landRow = page.getByTestId('layer-land');
  await landRow.click({ button: 'right' });
  await expect(page.getByTestId('layermenu-delete')).toHaveClass(/Mui-disabled/);
  await page.keyboard.press('Escape');

  // Del asks first, and the delete is undoable.
  await page.getByTestId(`layer-${labelsId}`).click();
  await page.keyboard.press('Delete');
  const confirm = page.getByTestId('layer-delete-confirm');
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Delete' }).click();
  await expect.poll(async () => (await layers(page)).some((l) => l.id === labelsId)).toBe(false);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await layers(page)).some((l) => l.id === labelsId)).toBe(true);
});

test('UI3: the active layer details sit under the list, and a material can go from the middle', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await openEditor(page, scratch, 'E2E Layer details');

  const added = await run(page, [{ name: 'layer.add', args: { kind: 'texturePaint', name: 'Ground' } }]);
  const textureId = added.results[0].result.layerId as string;
  await run(page, [{ name: 'splat.setLayerMaterials', args: { layerId: textureId, materials: ['grass', 'sand', 'mud', 'rock'] } }]);

  await openInspectorTab(page, 'layers');
  await page.getByTestId(`layer-${textureId}`).click();

  // The details card is under the list, not inside the row (Plan/11 §3.4).
  const details = page.getByTestId('layer-details');
  await expect(details).toBeVisible();
  await expect(details.getByLabel(`Opacity of Ground`)).toBeVisible();
  await expect(details.getByTestId('material-list')).toBeVisible();
  await expect(details.getByTestId('material-row-1')).toHaveAttribute('aria-label', /Sand/i);

  // ED3a 4: remove the middle material. The list shortens and everything below moves up a slot.
  await details.getByTestId('material-more-1').click();
  await page.getByTestId('materialmenu-remove').click();
  await expect.poll(() => page.evaluate(() => (window.__wwEditor!.editor.activeLayer!.params as any).materials)).toEqual(['grass', 'mud', 'rock']);
  await expect(details.getByTestId('material-row-1')).toHaveAttribute('aria-label', /Mud/i);

  // One undo step brings it back.
  await run(page, [{ name: 'history.undo' }]);
  await expect.poll(() => page.evaluate(() => (window.__wwEditor!.editor.activeLayer!.params as any).materials)).toEqual(['grass', 'sand', 'mud', 'rock']);

  // Reordering is live too.
  await details.getByTestId('material-more-0').click();
  await page.getByTestId('materialmenu-down').click();
  await expect.poll(() => page.evaluate(() => (window.__wwEditor!.editor.activeLayer!.params as any).materials)).toEqual(['sand', 'grass', 'mud', 'rock']);
});
