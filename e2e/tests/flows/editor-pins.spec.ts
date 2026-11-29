import '../perf/perf'; // window.__wwEditor typing
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 8 pins flow (Plan/07 ED8, agent b): in a scratch world, make an article, an NPC and a
 * faction through the API, open an atlas map, place three pins with the pin tool (N) and link each
 * through the entity picker (type, Enter), group them (the pin panel's "Add pin group", the pin
 * right-click menu's "Move to group"), mark one GM-only (the panel switch); rename the article
 * through the API -> the pin shows the new name (live, through the editor's link resolver); delete
 * the NPC -> its pin is flagged "missing link"; link a territory to the faction (panel ->
 * picker) -> it draws in the faction's colour. Then undo, save, reload: the document is equal and
 * the pixels match after every renderer has settled (render: <= 2 levels / channel, <= 0.01% of
 * pixels; the canvas with its pins: the same budget). */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
declare global {
  interface Window {
    worldwatcher?: {
      automation?: {
        command(commands: Array<{ name: string; args?: unknown }>, opts?: { label?: string }): Promise<Batch>;
        document(select?: string[] | string): Promise<Record<string, any>>;
      };
    };
  }
}

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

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
const one = async (page: Page, name: string, args: unknown = {}) => (await run(page, [{ name, args }])).results[0].result;

/** Every renderer the picture depends on, pins included. */
const settle = (page: Page) =>
  page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    await scene.look.settled();
    await scene.fieldSettled();
    await scene.texturePaint?.settled?.();
    await scene.objects.settled();
    await scene.paths.settled?.();
    await scene.regions.settled();
    await scene.shapes.settled?.();
    await scene.labels.settled?.();
    await scene.overlays.settled?.();
    await scene.pins.settled();
    return scene.look.texturesReady as boolean;
  });

/** The whole map rendered at 1:1 (export path: no pins), box-downsampled 4:1, once stable. */
async function settledRender(page: Page): Promise<Buffer> {
  expect(await settle(page), 'theme textures loaded').toBe(true);
  let prev = '';
  for (let i = 0; i < 40; i++) {
    const b64 = await page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const { editor, scene } = window.__wwEditor!;
      const { width, height } = editor.doc.canvas;
      const w = Math.round(width / 4);
      const h = Math.round(height / 4);
      const full = scene.renderRegion(0, 0, width, height) as Uint8Array;
      const out = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
          for (let c = 0; c < 4; c++) {
            let s = 0;
            for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) s += full[((y * 4 + dy) * width + x * 4 + dx) * 4 + c];
            out[(y * w + x) * 4 + c] = s / 16;
          }
      const cv = new OffscreenCanvas(w, h);
      cv.getContext('2d')!.putImageData(new ImageData(out, w, h), 0, 0);
      const bytes = new Uint8Array(await (await cv.convertToBlob({ type: 'image/png' })).arrayBuffer());
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    });
    const png = Buffer.from(b64, 'base64');
    const hash = createHash('sha256').update(png).digest('hex');
    if (hash === prev) return png;
    prev = hash;
    await page.waitForTimeout(150);
  }
  throw new Error('the render never settled');
}

/** The on-screen canvas (pins included), once two screenshots agree. */
async function settledCanvas(page: Page): Promise<Buffer> {
  await settle(page);
  const canvas = page.getByTestId('editor-canvas');
  let prev = '';
  for (let i = 0; i < 30; i++) {
    const png = await canvas.screenshot();
    const hash = createHash('sha256').update(png).digest('hex');
    if (hash === prev) return png;
    prev = hash;
    await page.waitForTimeout(120);
  }
  throw new Error('the canvas never settled');
}

async function expectSameImage(page: Page, name: string, a: Buffer, b: Buffer) {
  const r = await page.evaluate(
    async ([x, y]) => {
      const decode = async (b64: string) => {
        const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d')!;
        g.drawImage(bmp, 0, 0);
        return g.getImageData(0, 0, bmp.width, bmp.height).data;
      };
      const [p, q] = await Promise.all([decode(x), decode(y)]);
      if (p.length !== q.length) return { sizeMismatch: true, max: 255, differing: p.length, total: p.length / 4 };
      let max = 0;
      let differing = 0;
      for (let i = 0; i < p.length; i += 4) {
        const d = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]));
        if (d) differing++;
        if (d > max) max = d;
      }
      return { sizeMismatch: false, max, differing, total: p.length / 4 };
    },
    [a.toString('base64'), b.toString('base64')] as const,
  );
  if (r.max > 2 || r.differing > r.total * 1e-4) {
    writeFileSync(test.info().outputPath(`${name}-a.png`), a);
    writeFileSync(test.info().outputPath(`${name}-b.png`), b);
  }
  expect(r.sizeMismatch, `${name}: same size`).toBe(false);
  expect(r.max, `${name}: largest channel difference`).toBeLessThanOrEqual(2);
  expect(r.differing, `${name}: pixels that differ at all (of ${r.total})`).toBeLessThanOrEqual(r.total * 1e-4);
}

/** Page px of a world point (+ dy screen px). */
const toPage = (page: Page, x: number, y: number, dy = 0) =>
  page.evaluate(
    ([wx, wy, d]) => {
      const { editor } = window.__wwEditor!;
      const r = document.querySelector('canvas[data-testid="editor-canvas"]')!.getBoundingClientRect();
      const s = editor.camera.worldToScreen({ x: wx, y: wy });
      return { x: r.left + s.x, y: r.top + s.y + d };
    },
    [x, y, dy] as const,
  );

/** Head of a pin's marker on the page (the marker stands 17.5 px above its tip). */
const pinHead = async (page: Page, id: string) => {
  const p = await page.evaluate((pid) => window.__wwEditor!.editor.vectorItem('pins', pid) as { x: number; y: number }, id);
  return toPage(page, p.x, p.y, -17);
};

/** Click the map with the pin tool, link through the picker: type, wait for the hit, Enter. */
async function placeAndLink(page: Page, at: { x: number; y: number }, query: string, expectName: string): Promise<string> {
  const before = await page.evaluate(() => (window.__wwEditor!.editor.doc.pins as Array<{ id: string }>).map((p) => p.id));
  const p = await toPage(page, at.x, at.y);
  await page.mouse.click(p.x, p.y);
  const picker = page.getByTestId('entity-picker');
  await expect(picker.getByTestId('entity-picker-search')).toBeFocused();
  await page.keyboard.type(query);
  await expect(picker.getByTestId('entity-hit').first()).toContainText(expectName);
  await page.keyboard.press('Enter');
  await expect(picker).toBeHidden();
  await expect(page.locator('.MuiModal-root')).toHaveCount(0);
  const id = await page.evaluate((b) => (window.__wwEditor!.editor.doc.pins as Array<{ id: string }>).find((q) => !b.includes(q.id))!.id, before);
  await expect.poll(() => page.evaluate((pid) => window.__wwEditor!.editor.vectorItem('pins', pid)?.link?.type ?? null, id)).not.toBeNull();
  return id;
}

const pinState = async (page: Page, id: string) => {
  const list = await one(page, 'pin.list');
  return list.pins.find((p: { id: string }) => p.id === id) as { name: string | null; state: string; group: string; gmOnly: boolean };
};

/** Pins, territories and layers by id, keys sorted at every depth (the server's JSONB reorders keys). */
const docJson = (page: Page) =>
  page.evaluate(() => {
    const doc = window.__wwEditor!.editor.doc as Record<string, Array<Record<string, unknown> & { id: string }>> & { groups: Array<{ layers: Array<Record<string, unknown>> }> };
    const deep = (v: unknown): unknown =>
      Array.isArray(v) ? v.map(deep) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, deep((v as Record<string, unknown>)[k])])) : v;
    const byId = (arr: Array<{ id: string }>) => [...arr].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return JSON.stringify(deep({ pins: byId(doc.pins), regions: byId(doc.regions), layers: doc.groups.flatMap((g) => g.layers) }));
  });

test('pins: place + link through the picker, groups, GM-only, live rename, missing link, faction territory, undo, reload', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await seedConsent(page);
  const stamp = Date.now().toString(36);
  const article = await scratch.create('articles', { world_id: scratch.world.id, category: 'location', name: `Highcastle ${stamp}`, visibility: 'player', body: '<p>The white city on the cliffs.</p>' });
  // Not scratch.create: the test deletes it itself (the missing-link step).
  const npc = await scratch.api('POST', '/creatures', { campaign_id: scratch.campaign.id, category: 'npc', name: `Mirela Voss ${stamp}`, slug: `mirela-voss-${stamp}` });
  const faction = await scratch.create('factions', { campaign_id: scratch.campaign.id, name: `Kingdom of Aldmark ${stamp}`, faction_type: 'kingdom', color: '#2e8b57' });

  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Pins', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await run(page, [{ name: 'landmass.generate', args: { pattern: 'island', seed: 4242, waterLevel: 0.5 } }]);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await settle(page);

  // --- three pins, placed and linked with the pin tool + picker ---------------------------------
  await page.keyboard.press('n');
  await expect(page.getByTestId('tool-pin')).toHaveAttribute('aria-pressed', 'true');
  const pArt = await placeAndLink(page, { x: 1700, y: 900 }, 'Highcastle', 'Highcastle');
  await page.screenshot({ path: test.info().outputPath('01-after-first-pin.png') });
  const pNpc = await placeAndLink(page, { x: 2300, y: 1150 }, 'Mirela', 'Mirela Voss');
  const pFac = await placeAndLink(page, { x: 2050, y: 700 }, 'Aldmark', 'Kingdom of Aldmark');
  await expect.poll(async () => (await pinState(page, pArt)).name).toBe(`Highcastle ${stamp}`);
  expect((await pinState(page, pNpc)).name).toBe(`Mirela Voss ${stamp}`);
  expect((await pinState(page, pFac)).name).toBe(`Kingdom of Aldmark ${stamp}`);

  // The picker, open on a 4th click, then Esc: the pin stays, flagged unlinked; then delete it.
  const p4 = await toPage(page, 1500, 1200);
  await page.mouse.click(p4.x, p4.y);
  await expect(page.getByTestId('entity-picker').getByTestId('entity-hit').first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('02-picker.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('entity-picker')).toBeHidden();
  await expect(page.locator('.MuiModal-root')).toHaveCount(0);
  await expect(page.getByTestId('pin-link-card')).toHaveAttribute('data-state', 'unlinked');
  await page.keyboard.press('Delete');
  await expect.poll(() => page.evaluate(() => window.__wwEditor!.editor.doc.pins.length)).toBe(3);

  // --- groups: "Add pin group" -> Cities; move the article pin there (right-click menu) ----------
  await page.keyboard.press('Escape');
  await page.getByTestId('add-pin-group').click();
  await page.getByTestId('add-pin-group-cities').click();
  // MUI keeps a closing menu (aria-hidden) and its invisible backdrop for the exit transition;
  // that backdrop would eat the right-click.
  await expect(page.locator('.MuiModal-root')).toHaveCount(0);
  const cities = await page.evaluate(() => window.__wwEditor!.editor.doc.groups.flatMap((g) => g.layers).find((l) => l.kind === 'pins' && l.name === 'Cities')!.id as string);
  const head = await pinHead(page, pArt);
  await page.mouse.click(head.x, head.y, { button: 'right' });
  await page.getByTestId(`pinmenu-group-${cities}`).click();
  await expect(page.locator('.MuiModal-root')).toHaveCount(0);
  await expect.poll(async () => (await pinState(page, pArt)).group).toBe(cities);

  // --- GM-only: select the NPC pin, flip the panel switch -------------------------------------
  const nh = await pinHead(page, pNpc);
  await page.mouse.click(nh.x, nh.y);
  await expect(page.getByTestId('pin-link-name')).toHaveText(`Mirela Voss ${stamp}`);
  // click + poll, not check(): the switch is controlled by the document, which updates after the
  // (async, undoable) edit lands - check() verifies immediately and races it in the slower shell.
  await page.getByTestId('pin-gm-only').click();
  await expect.poll(async () => (await pinState(page, pNpc)).gmOnly).toBe(true);
  await page.screenshot({ path: test.info().outputPath('03-pin-panel.png') });

  // --- hover card ----------------------------------------------------------------------------
  await page.keyboard.press('Escape');
  const ah = await pinHead(page, pArt);
  // Arrive with a couple of moves: one jump straight onto the marker can land before the editor
  // has a hover target (seen in the desktop shell).
  await page.mouse.move(ah.x + 40, ah.y + 40);
  await page.mouse.move(ah.x, ah.y, { steps: 4 });
  await expect(page.getByTestId('pin-hover')).toContainText(`Highcastle ${stamp}`);
  await page.screenshot({ path: test.info().outputPath('04-hover.png') });

  // --- live rename: the API renames the article, the pin follows --------------------------------
  await scratch.api('PATCH', `/articles/${article.id}`, { name: `Whitecastle ${stamp}` });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(async () => (await pinState(page, pArt)).name, { timeout: 10_000 }).toBe(`Whitecastle ${stamp}`);
  await page.mouse.move(10, 10);
  await page.mouse.move(ah.x, ah.y);
  await expect(page.getByTestId('pin-hover')).toContainText(`Whitecastle ${stamp}`);

  // --- missing link: delete the NPC -----------------------------------------------------------
  await scratch.api('DELETE', `/creatures/${npc.id}`);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(async () => (await pinState(page, pNpc)).state, { timeout: 10_000 }).toBe('missing');
  await page.mouse.move(10, 10);
  const nh2 = await pinHead(page, pNpc);
  await page.mouse.click(nh2.x, nh2.y);
  await expect(page.getByTestId('pin-link-card')).toHaveAttribute('data-state', 'missing');
  await page.screenshot({ path: test.info().outputPath('05-missing.png') });
  await page.keyboard.press('Escape');

  // --- a territory linked to the faction draws in the faction's colour ---------------------------
  const terr = await one(page, 'territory.add', { points: [{ x: 1400, y: 500 }, { x: 2700, y: 500 }, { x: 2700, y: 1500 }, { x: 1400, y: 1500 }], colour: '#c0392b', borderWidth: 12, borderStyle: 'solid', innerOpacity: 0.45, smoothing: 0, name: 'Aldmark' });
  await page.keyboard.press('y');
  await one(page, 'territory.select', { id: terr.id });
  const probe = async () => {
    await settle(page);
    return page.evaluate(() => {
      const px = window.__wwEditor!.scene.renderRegion(1600, 1300, 1, 1) as Uint8Array;
      return [px[0], px[1], px[2]];
    });
  };
  const red = await probe();
  expect(red[0], 'own colour (red) before linking').toBeGreaterThan(red[1]);
  await page.getByTestId('territory-link-faction').click();
  await page.keyboard.type('Aldmark');
  await expect(page.getByTestId('entity-picker').getByTestId('entity-hit').first()).toContainText('Kingdom of Aldmark');
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate((id) => window.__wwEditor!.editor.vectorItem('regions', id)?.factionId ?? null, terr.id)).toBe(faction.id);
  await expect(page.getByTestId('territory-faction-name')).toHaveText(`Kingdom of Aldmark ${stamp}`);
  await expect.poll(probe).toEqual(expect.arrayContaining([expect.any(Number)]));
  const green = await probe();
  expect(green[1], `faction colour (sea green) after linking: ${green}`).toBeGreaterThan(green[0]);
  await page.getByTestId('territory-gm-only').click(); // click + poll: see pin-gm-only above
  await expect.poll(() => page.evaluate((id) => !!window.__wwEditor!.editor.vectorItem('regions', id)?.gmOnly, terr.id)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('06-territory-faction.png') });

  // --- undo, save, reload: document equal, pixels match ---------------------------------------
  await run(page, [{ name: 'history.undo' }]); // the GM-only flag
  expect(await page.evaluate((id) => window.__wwEditor!.editor.vectorItem('regions', id)?.gmOnly ?? false, terr.id)).toBe(false);
  await one(page, 'tool.set', { toolId: 'pan' }); // no ghost / hover / handles on the canvas screenshots
  await page.mouse.move(5, 5);
  await one(page, 'camera.fit');
  const docBefore = await docJson(page);
  const renderBefore = await settledRender(page);
  const canvasBefore = await settledCanvas(page);
  await one(page, 'project.save');
  await page.reload();
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await bridge(page);
  await one(page, 'tool.set', { toolId: 'pan' });
  await page.mouse.move(5, 5);
  await one(page, 'camera.fit');
  await one(page, 'link.resolve');
  expect(await docJson(page)).toBe(docBefore);
  await expectSameImage(page, 'render', renderBefore, await settledRender(page));
  await expectSameImage(page, 'canvas', canvasBefore, await settledCanvas(page));
  await page.screenshot({ path: test.info().outputPath('07-reloaded.png') });
});
