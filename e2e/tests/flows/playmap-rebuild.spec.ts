import type { Page } from '@playwright/test';
import { test, expect } from './scratch';
import { addScratchMap, backgroundLoaded, openMap, scratchEncounter, tokenList, tokenScreenPoints, watchConsole } from './helpers';

/** EDPa parity rows that had no flow (Plan/phaseP-parity.md):
 *  - X3: a lost GPU context (WEBGL_lose_context / device.destroy()) rebuilds the play map from its
 *    state - background, tokens and a flickering light come back where they were, nothing throws,
 *    and a token can still be dragged. Before 2026-11-29 the token art came back as textures the
 *    old Application had destroyed ("reading 'alphaMode'" every frame).
 *  - T7: double-clicking a token opens its stat block in the sidebar's Reference section. */

async function canvasShot(page: Page) {
  const clip = await page.evaluate(() => {
    const r = document.querySelector('[data-testid="play-map-canvas"]')!.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  });
  return page.screenshot({ clip });
}

/** Share of pixels that differ by more than `tol` in any channel. */
async function diffShare(page: Page, a: Buffer, b: Buffer, tol = 40): Promise<number> {
  return page.evaluate(
    async ([x, y, t]) => {
      const decode = async (b64: string) => {
        const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d')!;
        g.drawImage(bmp, 0, 0);
        return g.getImageData(0, 0, bmp.width, bmp.height).data;
      };
      const [p, q] = await Promise.all([decode(x as string), decode(y as string)]);
      if (p.length !== q.length) return 1;
      let n = 0;
      for (let i = 0; i < p.length; i += 4) if (Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2])) > (t as number)) n++;
      return n / (p.length / 4);
    },
    [a.toString('base64'), b.toString('base64'), tol] as const,
  );
}

const governor = (page: Page) => page.evaluate(() => (window as unknown as { __wwPlayMap: { view: { governor: { stats: { contextLosses: number; rebuilds: number } } } } }).__wwPlayMap.view.governor.stats);

test('X3: a lost GPU context rebuilds the play map - same picture, tokens in place, no errors, still draggable', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  const consoleWatch = watchConsole(page);
  await page.addInitScript(() => localStorage.setItem('worldwatcher-map-lighting', 'on'));
  const { encounter } = await scratchEncounter(scratch, 3);
  const map = await addScratchMap(scratch);
  // A light (not flickering: the before/after pictures must be comparable) over darkness.
  await scratch.api('PATCH', `/map-floors/${map.primary_floor_id}`, { lighting: { ambient: 0.5, lights: [{ id: 'q1', x: 400, y: 400, bright: 20, dim: 40, colour: '#ffb35c' }] } });
  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}?runEncounter=${encounter.id}`));
  await expect(tokenList(page)).toHaveCount(3);
  await expect.poll(() => backgroundLoaded(page), { timeout: 30_000 }).toBe(true);
  // Token art loads asynchronously; let it land before the "before" picture.
  await page.waitForTimeout(1500);
  const tokensBefore = await tokenScreenPoints(page);
  const before = await canvasShot(page);
  const tokenCrops: Buffer[] = [];
  for (const t of tokensBefore) tokenCrops.push(await page.screenshot({ clip: { x: t.x - 16, y: t.y - 16, width: 32, height: 32 } }));

  await page.evaluate(() => (window as unknown as { __wwPlayMap: { host: { forceContextLoss(): void } } }).__wwPlayMap.host.forceContextLoss());
  await expect.poll(async () => (await governor(page)).rebuilds, { timeout: 20_000 }).toBe(1);
  expect((await governor(page)).contextLosses).toBe(1);
  await expect.poll(() => backgroundLoaded(page), { timeout: 30_000 }).toBe(true);
  await page.waitForTimeout(1500);
  const after = await canvasShot(page);

  expect(await tokenScreenPoints(page)).toEqual(tokensBefore);
  // The whole picture (a pyramid level may land a little later or sooner: a few % can differ) ...
  expect(await diffShare(page, before, after), 'the rebuilt picture matches the one before the loss').toBeLessThan(0.03);
  // ... and each token, close up: its art is back (the X3 bug drew nothing where tokens were).
  for (const [i, tb] of tokenCrops.entries()) {
    const ta = await page.screenshot({ clip: { x: tokensBefore[i].x - 16, y: tokensBefore[i].y - 16, width: 32, height: 32 } });
    expect(await diffShare(page, tb, ta), `token ${i} after the rebuild`).toBeLessThan(0.1);
  }

  // The rebuilt canvas takes input: drag a token one square to the right.
  const t = tokensBefore[0];
  await page.mouse.move(t.x, t.y);
  await page.mouse.down();
  await page.mouse.move(t.x + 60, t.y, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await tokenScreenPoints(page))[0].x, { timeout: 10_000 }).toBeGreaterThan(t.x + 20);
  expect(consoleWatch.problems()).toEqual([]);
});

test('T7: double-clicking a token opens its stat block in the Reference section', async ({ page, scratch }) => {
  const { encounter, creature } = await scratchEncounter(scratch, 2);
  const map = await addScratchMap(scratch);
  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}?runEncounter=${encounter.id}`));
  await expect(tokenList(page)).toHaveCount(2);
  const [token] = await tokenScreenPoints(page);
  await page.mouse.dblclick(token.x, token.y);
  const reference = page.getByTestId('map-sidebar-reference');
  await expect(reference).toBeVisible();
  await expect(reference.getByText(String(creature.name), { exact: false }).first()).toBeVisible();
  await expect(reference.getByText(/Armor Class|AC\b/).first()).toBeVisible();
});
