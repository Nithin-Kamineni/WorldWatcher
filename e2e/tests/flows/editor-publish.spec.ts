import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { API_URL } from '../../env';
import { test, expect } from './scratch';

/** Phase 8 Publish (editor/io/publisher.ts, Server services/map_publish.py), on the real GPU:
 *
 * 1. A map with a GM-only stamps layer and a GM-only labels layer publishes TWO renders; the
 *    player render differs from the GM render exactly where the GM-only content is (outside it:
 *    no channel off by more than 2, at most 0.01% of pixels off at all).
 * 2. Pins are never in a render: adding a visible pin and re-rendering gives the byte-identical
 *    GM render (the same content-addressed asset).
 * 3. Live: an Atlas viewer previewing as players hides a pin the editor makes GM-only, without a
 *    reload, and a pin-only change never shows "edited since last publish" (the editor stamps).
 *
 * Writes go to a scratch world. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
declare global {
  interface Window {
    worldwatcher?: {
      automation?: {
        command(commands: Array<{ name: string; args?: unknown }>, opts?: { label?: string }): Promise<Batch>;
        document(select?: string[] | string): Promise<Record<string, any>>;
      };
    };
    __wwAtlas?: { scene: { settled(ms?: number): Promise<boolean>; pinScreenPoint(id: string): { x: number; y: number } | null } } & Record<string, unknown>;
  }
}

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

const W = 2048;
const H = 1024;
/** Set to a folder to keep screenshots of the publish UI (card, chip, banner). */
const SHOTS = process.env.PUBLISH_SHOTS_DIR;

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
}

const bridge = (page: Page) => page.waitForFunction(() => !!window.worldwatcher?.automation, null, { timeout: 15_000 });
const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = await page.evaluate((c) => window.worldwatcher!.automation!.command(c as never), commands);
  expect(res.ok, res.error ?? JSON.stringify(res.results.find((r) => !r.ok))).toBe(true);
  return res;
};
const one = async (page: Page, name: string, args?: unknown) => (await run(page, [{ name, args }])).results[0].result;

/** Every renderer that loads something asynchronously has landed. */
async function settleAll(page: Page) {
  await page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    const s = scene as unknown as Record<string, { settled?: () => Promise<void> } | (() => Promise<void>) | undefined> & { fieldSettled?: () => Promise<void> };
    await s.fieldSettled?.();
    for (const k of ['look', 'texturePaint', 'objects', 'paths', 'shapes', 'regions', 'labels', 'overlays']) {
      const r = s[k] as { settled?: () => Promise<void> } | undefined;
      await r?.settled?.();
    }
  });
}

async function png(assetId: string): Promise<string> {
  const res = await fetch(`${API_URL}/assets/${assetId}/file`);
  expect(res.ok, `asset ${assetId}`).toBe(true);
  return Buffer.from(await res.arrayBuffer()).toString('base64');
}

type Box = { x0: number; y0: number; x1: number; y1: number };

/** Diff two PNGs inside / outside a set of boxes. */
async function diffByBoxes(page: Page, a: string, b: string, boxes: Box[]) {
  return page.evaluate(
    async ([x, y, bx]) => {
      const decode = async (b64: string) => {
        const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d')!;
        g.drawImage(bmp, 0, 0);
        return { data: g.getImageData(0, 0, bmp.width, bmp.height).data, w: bmp.width, h: bmp.height };
      };
      const [p, q] = await Promise.all([decode(x), decode(y)]);
      if (p.w !== q.w || p.h !== q.h) return { sizeMismatch: true } as never;
      const outside = { max: 0, differing: 0, total: 0 };
      const inside = bx.map(() => ({ differing: 0, total: 0 }));
      for (let yy = 0; yy < p.h; yy++)
        for (let xx = 0; xx < p.w; xx++) {
          const i = (yy * p.w + xx) * 4;
          const d = Math.max(Math.abs(p.data[i] - q.data[i]), Math.abs(p.data[i + 1] - q.data[i + 1]), Math.abs(p.data[i + 2] - q.data[i + 2]));
          const k = bx.findIndex((r) => xx >= r.x0 && xx < r.x1 && yy >= r.y0 && yy < r.y1);
          if (k < 0) {
            outside.total++;
            if (d) outside.differing++;
            if (d > outside.max) outside.max = d;
          } else {
            inside[k].total++;
            if (d > 8) inside[k].differing++;
          }
        }
      return { sizeMismatch: false, outside, inside };
    },
    [a, b, boxes] as const,
  );
}

async function openNewAtlasMap(page: Page, scratch: { world: { id: string }; worldUrl(rest?: string): string; track(resource: string, id: string): void }, name: string) {
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name, width: W, height: H } }]);
  const projectId = created.results[0].result.projectId as string;
  scratch.track('map-projects', projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await one(page, 'landmass.generate', { pattern: 'pangaea', seed: 4242, waterLevel: 0.3 });
  await one(page, 'camera.fit', {});
  return projectId;
}

test('publish: GM + player renders differ exactly at the GM-only content; pins are never rendered', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await openNewAtlasMap(page, scratch, 'E2E Publish');

  // A GM-only stamps layer (a cluster of trees) and a GM-only labels layer.
  const stamps = (await one(page, 'layer.add', { kind: 'stamps', name: 'Secret camps' })).layerId as string;
  await one(page, 'layer.set', { layerId: stamps, gmOnly: true });
  const found = await one(page, 'asset.search', { categories: ['trees'], limit: 1 });
  const tree = (found.items as Array<{ id: string }>)[0]?.id;
  expect(tree, 'a tree stamp in the catalogue (seed_editor_assets.py)').toBeTruthy();
  for (const [x, y] of [[450, 420], [520, 460], [480, 520], [560, 400], [420, 500]]) await one(page, 'stamp.place', { asset: tree, x, y, layer: stamps, scale: 1.5 });
  const labels = (await one(page, 'layer.add', { kind: 'labels', name: 'GM notes' })).layerId as string;
  await one(page, 'layer.set', { layerId: labels, gmOnly: true });
  await one(page, 'label.add', { text: 'SECRET', x: 1500, y: 300, size: 110, layer: labels, select: false });
  await settleAll(page);

  const first = await one(page, 'project.publish', { wait: true });
  expect(first.steps).toEqual(['render:gm', 'render:player']);
  expect(first.renderedAssetId).toBeTruthy();
  expect(first.playerAssetId).toBeTruthy();
  expect(first.playerAssetId).not.toBe(first.renderedAssetId);

  // The renders differ only around the GM-only content (generous boxes: stamp art, label glow).
  const boxes: Box[] = [
    { x0: 150, y0: 100, x1: 850, y1: 700 }, // the tree cluster
    { x0: 950, y0: 120, x1: 2048, y1: 480 }, // the label
  ];
  const d = await diffByBoxes(page, await png(first.renderedAssetId), await png(first.playerAssetId), boxes);
  expect(d.sizeMismatch).toBe(false);
  console.log(`publish diff: outside ${JSON.stringify(d.outside)}, inside ${JSON.stringify(d.inside)}`);
  expect(d.outside.max, 'outside the GM-only content: max channel difference').toBeLessThanOrEqual(2);
  expect(d.outside.differing, 'outside the GM-only content: pixels that differ at all').toBeLessThanOrEqual(d.outside.total * 1e-4);
  expect(d.inside[0].differing, 'the GM-only trees are missing from the player render').toBeGreaterThan(500);
  expect(d.inside[1].differing, 'the GM-only label is missing from the player render').toBeGreaterThan(500);

  // Nothing changed: publishing again renders nothing.
  expect((await one(page, 'project.publish', { wait: true })).steps).toEqual([]);

  // A visible pin changes no render: the key is unchanged (a stamp at most), and even a forced
  // re-render gives byte-identical files - the same content-addressed assets.
  const groupId = (await one(page, 'pinGroup.add', { name: 'Towns' })).id as string;
  await one(page, 'pin.add', { x: 1000, y: 600, group: groupId });
  await settleAll(page);
  const pinOnly = await one(page, 'project.publish', { wait: true });
  expect(pinOnly.steps.every((s: string) => s.startsWith('stamp:'))).toBe(true);
  const forced = await one(page, 'project.publish', { wait: true, force: true });
  expect(forced.steps).toEqual(['render:gm', 'render:player']);
  expect(forced.renderedAssetId, 'a pin never reaches the GM render').toBe(first.renderedAssetId);
  expect(forced.playerAssetId, 'a pin never reaches the player render').toBe(first.playerAssetId);

  // No GM-only layer any more: ONE render, both columns.
  await one(page, 'layer.set', { layerId: stamps, gmOnly: false });
  await one(page, 'layer.set', { layerId: labels, gmOnly: false });
  // The GM key ignores gmOnly flags, so the GM render is still good: a `both` stamp repoints
  // the player column at it - no render at all.
  const merged = await one(page, 'project.publish', { wait: true });
  expect(merged.steps).toEqual(['stamp:both']);
  expect(merged.playerAssetId).toBe(first.renderedAssetId);
});

test('publish: the top bar button, progress card and leave-the-editor publish', async ({ page, scratch }) => {
  // ED7a 15: under the 8-way flow run the single test backend renders every suite's exports in
  // turn, so a publish can queue well past a minute - the waits are sized for that, not for alone.
  test.setTimeout(360_000);
  const projectId = await openNewAtlasMap(page, scratch, 'E2E Publish UI');
  await expect(page.getByTestId('publish-button')).toHaveAttribute('data-need', /never|render/, { timeout: 20_000 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/editor-unpublished.png` });
  await page.getByTestId('publish-button').click();
  await expect(page.getByTestId('publish-card')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/editor-publishing.png` });
  await expect(page.getByTestId('publish-card')).toHaveAttribute('data-state', 'done', { timeout: 150_000 });
  await expect(page.getByTestId('publish-button')).toHaveAttribute('data-need', /current|stamp/, { timeout: 20_000 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/editor-published.png` });

  // Change the picture, then leave: the editor publishes on the way out (the overlay), then goes.
  await one(page, 'label.add', { text: 'Aldmark', x: 1000, y: 500, size: 90, select: false });
  await one(page, 'project.save', {});
  await page.getByTestId('editor-back').click();
  if (SHOTS) await page.getByTestId('leave-publish').screenshot({ path: `${SHOTS}/editor-leave.png` }).catch(() => undefined);
  await expect(page).toHaveURL(/\/atlas/, { timeout: 150_000 });
  // The backend finishes on its own; the publish state catches up with the saved revision.
  await expect
    .poll(async () => (await (await fetch(`${API_URL}/map-projects/${projectId}/publish`)).json()).edited_since_publish, { timeout: 150_000 })
    .toBe(false);
});

test('live: the Atlas viewer previewing as players hides a pin the editor makes GM-only', async ({ page, scratch, context }) => {
  test.setTimeout(300_000);
  const projectId = await openNewAtlasMap(page, scratch, 'E2E Publish Live');
  const groupId = (await one(page, 'pinGroup.add', { name: 'Places' })).id as string;
  const pin = (await one(page, 'pin.add', { x: 1024, y: 512, group: groupId })).id as string;
  await one(page, 'project.publish', { wait: true });

  // The viewer, in another tab, previewing as players.
  const viewer = await context.newPage();
  await viewer.goto(scratch.worldUrl(`/atlas/${projectId}`));
  await expect(viewer.getByTestId('atlas-viewer')).toBeVisible();
  await viewer.getByTestId('atlas-player-toggle').click();
  await expect(viewer.getByTestId('atlas-player-banner')).toBeVisible();
  await viewer.waitForFunction(() => !!window.__wwAtlas, null, { timeout: 20_000 });
  await viewer.waitForFunction((id) => !!window.__wwAtlas!.scene.pinScreenPoint(id), pin, { timeout: 20_000 });
  // Just published: the viewer must not call it stale.
  await expect(viewer.getByTestId('atlas-edited-chip')).toHaveCount(0);
  if (SHOTS) {
    await viewer.waitForFunction(async () => (await window.__wwAtlas!.scene.settled(200)) === true, null, { timeout: 20_000 });
    await viewer.screenshot({ path: `${SHOTS}/viewer-player-preview.png` });
  }

  // The editor makes the pin GM-only and saves: the viewer drops it, no reload.
  await one(page, 'pin.update', { id: pin, gmOnly: true });
  await one(page, 'project.save', {});
  await viewer.waitForFunction((id) => !window.__wwAtlas!.scene.pinScreenPoint(id), pin, { timeout: 30_000 });
  // A pin-only change is not "edited since last publish": the editor stamps the revision.
  await expect
    .poll(async () => (await (await fetch(`${API_URL}/map-projects/${projectId}/publish`)).json()).edited_since_publish, { timeout: 30_000 })
    .toBe(false);
  await expect(viewer.getByTestId('atlas-edited-chip')).toHaveCount(0);

  // Back to visible: it returns, live.
  await one(page, 'pin.update', { id: pin, gmOnly: false });
  await one(page, 'project.save', {});
  await viewer.waitForFunction((id) => !!window.__wwAtlas!.scene.pinScreenPoint(id), pin, { timeout: 30_000 });
  await viewer.close();
});
