import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { API_URL } from '../../env';
import { test, expect } from './scratch';

/** Plan/10 GLB1 + GLB2: the Unexplored ("terra incognita") blackout, on the real GPU.
 *
 * 1. Paint blackout over the right half of an atlas map (automation + the F / Shift+F brushes and
 *    the options panel), with a pin on each side.
 * 2. Publish: a hidden pixel forces the GM / player split - two renders.
 * 3. The player render is COVERED on the right (parchment, nothing of the map left) and matches
 *    the GM render on the left; the GM render has no blackout at all.
 * 4. Player reads (`/atlas/projects/{id}/player`, `/view?player=true`) have no pin under it, and
 *    the view carries the 1:16 mask URL; the Atlas viewer previewing as players draws no marker
 *    for it either.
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
/** Set to a folder to keep screenshots (editor GM veil, preview as players, the two renders). */
const SHOTS = process.env.UNEXPLORED_SHOTS_DIR;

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

async function settleAll(page: Page) {
  await page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    const s = scene as unknown as Record<string, { settled?: () => Promise<void> } | (() => Promise<void>) | undefined> & { fieldSettled?: () => Promise<void> };
    await s.fieldSettled?.();
    for (const k of ['look', 'texturePaint', 'objects', 'paths', 'shapes', 'regions', 'labels', 'overlays', 'unexplored']) {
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

/** Per box: mean colour of each render, how many pixels differ (> 8 on any channel), the max
 * difference, and the luma spread of each (a flat parchment has little; the map has a lot). */
async function compareBoxes(page: Page, gm: string, player: string, boxes: Box[]) {
  return page.evaluate(
    async ([a, b, bx]) => {
      const decode = async (b64: string) => {
        const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d')!;
        g.drawImage(bmp, 0, 0);
        return { data: g.getImageData(0, 0, bmp.width, bmp.height).data, w: bmp.width, h: bmp.height };
      };
      const [p, q] = await Promise.all([decode(a), decode(b)]);
      return bx.map((r) => {
        const s = { gmMean: [0, 0, 0], plMean: [0, 0, 0], differing: 0, maxDiff: 0, total: 0, gmLumaSd: 0, plLumaSd: 0 };
        let gl = 0;
        let gl2 = 0;
        let pl = 0;
        let pl2 = 0;
        for (let y = r.y0; y < r.y1; y++)
          for (let x = r.x0; x < r.x1; x++) {
            const i = (y * p.w + x) * 4;
            const d = Math.max(Math.abs(p.data[i] - q.data[i]), Math.abs(p.data[i + 1] - q.data[i + 1]), Math.abs(p.data[i + 2] - q.data[i + 2]));
            if (d > 8) s.differing++;
            if (d > s.maxDiff) s.maxDiff = d;
            for (let c = 0; c < 3; c++) {
              s.gmMean[c] += p.data[i + c];
              s.plMean[c] += q.data[i + c];
            }
            const lg = 0.299 * p.data[i] + 0.587 * p.data[i + 1] + 0.114 * p.data[i + 2];
            const lp = 0.299 * q.data[i] + 0.587 * q.data[i + 1] + 0.114 * q.data[i + 2];
            gl += lg;
            gl2 += lg * lg;
            pl += lp;
            pl2 += lp * lp;
            s.total++;
          }
        const n = Math.max(1, s.total);
        s.gmMean = s.gmMean.map((v) => Math.round(v / n));
        s.plMean = s.plMean.map((v) => Math.round(v / n));
        s.gmLumaSd = Math.sqrt(Math.max(0, gl2 / n - (gl / n) ** 2));
        s.plLumaSd = Math.sqrt(Math.max(0, pl2 / n - (pl / n) ** 2));
        return s;
      });
    },
    [gm, player, boxes] as const,
  );
}

test('unexplored: paint blackout, publish, players see parchment and no pin under it', async ({ page, scratch, context }) => {
  test.setTimeout(300_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Terra Incognita', width: W, height: H } }]);
  const projectId = created.results[0].result.projectId as string;
  scratch.track('map-projects', projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await one(page, 'landmass.generate', { pattern: 'pangaea', seed: 4242, waterLevel: 0.3 });
  await one(page, 'camera.fit', {});

  // Two pins: one that will be explored, one under the blackout.
  const group = (await one(page, 'pinGroup.add', { name: 'Places' })).id as string;
  const seen = (await one(page, 'pin.add', { x: 400, y: 500, group })).id as string;
  const hidden = (await one(page, 'pin.add', { x: 1650, y: 520, group })).id as string;

  // Blackout over the right half (automation), then the brushes from the keyboard: Shift+F hides
  // a bit of the left half, F reveals it again - one undo step each.
  const hiddenRes = await one(page, 'unexplored.hide', { rect: { x: 1100, y: 0, width: 948, height: 1024 } });
  expect(hiddenRes.layerId).toBe('unexplored');
  expect(hiddenRes.fraction).toBeGreaterThan(0.4);
  const canvas = page.getByTestId('editor-canvas');
  const box = (await canvas.boundingBox())!;
  const toScreen = (x: number, y: number) => page.evaluate(([wx, wy]) => window.__wwEditor!.editor.camera.worldToScreen({ x: wx, y: wy }), [x, y] as const);
  await page.keyboard.press('Shift+F');
  await expect(page.getByTestId('unexplored-options')).toBeVisible();
  const p = await toScreen(300, 250);
  await page.mouse.move(box.x + p.x, box.y + p.y);
  await page.mouse.down();
  await page.mouse.move(box.x + p.x + 40, box.y + p.y + 10, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.press('f');
  await expect(page.getByTestId('unexplored-mode-reveal')).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(box.x + p.x, box.y + p.y);
  await page.mouse.down();
  await page.mouse.move(box.x + p.x + 40, box.y + p.y + 10, { steps: 4 });
  await page.mouse.up();
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  const labels = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels);
  expect(labels.slice(-2)).toEqual(['Hide (unexplored)', 'Reveal']);
  // Clean up the brush test so the left half is fully explored again (whatever the softness left).
  await one(page, 'unexplored.reveal', { rect: { x: 0, y: 0, width: 1000, height: 1024 } });

  // The look: parchment (the default) - GM veil on screen, opaque when previewing as players.
  await settleAll(page);
  await expect(page.getByTestId('unexplored-preview')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/editor-gm-veil.png` });
  await page.getByTestId('unexplored-preview').click();
  expect((await one(page, 'unexplored.get')).preview).toBe(true);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/editor-preview-as-players.png` });
  await one(page, 'unexplored.preview', { on: false });

  // Publish: the hidden pixels force two renders.
  await settleAll(page);
  const pub = await one(page, 'project.publish', { wait: true });
  expect(pub.steps).toEqual(['render:gm', 'render:player']);
  expect(pub.playerAssetId).toBeTruthy();
  expect(pub.playerAssetId).not.toBe(pub.renderedAssetId);

  const [gmPng, plPng] = [await png(pub.renderedAssetId), await png(pub.playerAssetId)];
  const [left, right] = await compareBoxes(page, gmPng, plPng, [
    { x0: 40, y0: 40, x1: 900, y1: 980 }, // explored
    { x0: 1300, y0: 60, x1: 2000, y1: 960 }, // well inside the blackout (past the torn edge)
  ]);
  console.log(`unexplored renders: left ${JSON.stringify(left)}, right ${JSON.stringify(right)}`);
  expect(left.maxDiff, 'explored: the player render matches the GM render').toBeLessThanOrEqual(2);
  expect(right.differing / right.total, 'unexplored: the player render is covered').toBeGreaterThan(0.6);
  // Covered by parchment: warm (r > g > b), light, and flat compared with the map under it.
  const [r, g, b] = right.plMean;
  expect(r).toBeGreaterThan(150);
  expect(r).toBeGreaterThan(g);
  expect(g).toBeGreaterThan(b);
  expect(right.plLumaSd).toBeLessThan(right.gmLumaSd);
  if (SHOTS) {
    const fs = await import('node:fs');
    fs.writeFileSync(`${SHOTS}/render-gm.png`, Buffer.from(gmPng, 'base64'));
    fs.writeFileSync(`${SHOTS}/render-player.png`, Buffer.from(plPng, 'base64'));
  }

  // Player reads: no pin under the blackout; the mask URL is there and is a PNG.
  const player = await (await fetch(`${API_URL}/atlas/projects/${projectId}/player`)).json();
  expect(player.document.pins.map((x: { id: string }) => x.id)).toEqual([seen]);
  const view = await (await fetch(`${API_URL}/atlas/projects/${projectId}/view?player=true`)).json();
  expect(view.pins.map((x: { id: string }) => x.id)).toEqual([seen]);
  expect(view.player_asset_id).toBe(pub.playerAssetId);
  expect(view.unexplored_mask_url).toMatch(/unexplored\.png/);
  const mask = await fetch(`${API_URL}${view.unexplored_mask_url}`);
  expect(mask.headers.get('content-type')).toBe('image/png');
  // The GM read still has both.
  const gmView = await (await fetch(`${API_URL}/atlas/projects/${projectId}/view`)).json();
  expect(gmView.pins.map((x: { id: string }) => x.id).sort()).toEqual([seen, hidden].sort());

  // The Atlas viewer previewing as players: the explored pin is drawn, the hidden one is not.
  const viewer = await context.newPage();
  await viewer.goto(scratch.worldUrl(`/atlas/${projectId}`));
  await expect(viewer.getByTestId('atlas-viewer')).toBeVisible();
  await viewer.getByTestId('atlas-player-toggle').click();
  await expect(viewer.getByTestId('atlas-player-banner')).toBeVisible();
  await viewer.waitForFunction(() => !!window.__wwAtlas, null, { timeout: 20_000 });
  await viewer.waitForFunction((id) => !!window.__wwAtlas!.scene.pinScreenPoint(id), seen, { timeout: 20_000 });
  expect(await viewer.evaluate((id) => window.__wwAtlas!.scene.pinScreenPoint(id), hidden)).toBeNull();
  if (SHOTS) {
    await viewer.waitForFunction(async () => (await window.__wwAtlas!.scene.settled(200)) === true, null, { timeout: 20_000 });
    await viewer.screenshot({ path: `${SHOTS}/viewer-player.png` });
  }
  await viewer.close();
});

test('unexplored: styles and the Map menu (hide everything is one undo step)', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Unexplored menu', width: W, height: H } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await one(page, 'landmass.generate', { pattern: 'continent', seed: 7, waterLevel: 0.35 });
  await one(page, 'camera.fit', {});

  await page.getByTestId('map-menu').click();
  await page.getByTestId('map-menu-unexplored-hide-all').click();
  await expect.poll(async () => (await one(page, 'unexplored.get')).fraction).toBe(1);
  const labels = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels);
  expect(labels.at(-1)).toBe('Hide everything');
  for (const style of ['black', 'mist', 'parchment'] as const) {
    expect((await one(page, 'unexplored.setStyle', { style, edge: 0.6 })).look.style).toBe(style);
    await one(page, 'unexplored.preview', { on: true });
    await settleAll(page);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/style-${style}.png` });
  }
  await page.getByTestId('map-menu').click();
  await page.getByTestId('map-menu-unexplored-reveal-all').click();
  await expect.poll(async () => (await one(page, 'unexplored.get')).tiles).toBe(0);
  await page.evaluate(() => window.__wwEditor!.editor.undo());
  await expect.poll(async () => (await one(page, 'unexplored.get')).fraction).toBe(1);
});

test('unexplored: R8 reveal along a path and by cell, each one undo step; Reveal by switch', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Reveal shapes', width: W, height: H } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await one(page, 'landmass.generate', { pattern: 'continent', seed: 7, waterLevel: 0.35 });
  await one(page, 'unexplored.hideAll', {});
  await expect.poll(async () => (await one(page, 'unexplored.get')).fraction).toBe(1);

  await one(page, 'unexplored.revealPath', { points: [{ x: W * 0.1, y: H * 0.5 }, { x: W * 0.9, y: H * 0.5 }], width: H * 0.08 });
  await expect.poll(async () => (await one(page, 'unexplored.get')).fraction).toBeLessThan(1);
  const afterPath = (await one(page, 'unexplored.get')).fraction as number;
  expect(afterPath).toBeGreaterThan(0.8);
  await one(page, 'unexplored.revealCell', { x: W * 0.2, y: H * 0.2 });
  await expect.poll(async () => (await one(page, 'unexplored.get')).fraction).toBeLessThan(afterPath);
  await page.evaluate(() => window.__wwEditor!.editor.undo());
  await expect.poll(async () => (await one(page, 'unexplored.get')).fraction).toBeCloseTo(afterPath, 5);
  await page.evaluate(() => window.__wwEditor!.editor.undo());
  await expect.poll(async () => (await one(page, 'unexplored.get')).fraction).toBe(1);

  // The tool's "Reveal by" switch is on the canvas options panel.
  await page.keyboard.press('f');
  await expect(page.getByTestId('tool-options')).toContainText(/Reveal by/i);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/reveal-by.png` });
});
