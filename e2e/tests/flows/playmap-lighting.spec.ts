import type { Page } from '@playwright/test';
import { test, expect } from './scratch';
import { addScratchMap, backgroundLoaded, getFloor, openMap, watchConsole } from './helpers';

/** Phase 7 play-map lighting (map/render/lights.ts): a floor seeded through the API with a wall,
 * ambient darkness and two lights (one GM-only).
 *   - DM map page: the lit side of the wall keeps its brightness, the far side of the wall goes
 *     dark (walls block light - the shared visibility sweep), toggling "Lighting" off restores it.
 *   - Player view: the GM-only light is never drawn (floor player filter), its area stays dark.
 * Brightness is compared as a RATIO of the same image spot with lighting on vs off, so the map
 * art under the spot does not matter. */

type LightingStats = { visible: boolean; lights: number; renders: number; sweeps: number; mode: string };
type Pm = {
  view: {
    imageScreenPoint(x: number, y: number): { x: number; y: number } | null;
    lightingStats(): LightingStats;
    framesRendered: number;
  };
};

/** Mean luminance (0..255) of a 15x15 patch around each image-px point, from a real screenshot. */
async function luminanceAt(page: Page, points: Array<[number, number]>): Promise<number[]> {
  // Two frames so the last light-map render is on screen.
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  const screen = await page.evaluate((pts) => {
    const pm = (window as unknown as { __wwPlayMap?: Pm }).__wwPlayMap!;
    const canvas = document.querySelector('[data-testid="play-map-canvas"]') as HTMLElement;
    const r = canvas.getBoundingClientRect();
    return pts.map(([x, y]) => {
      const p = pm.view.imageScreenPoint(x, y)!;
      return { x: r.left + p.x, y: r.top + p.y };
    });
  }, points);
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(
    async ({ png, screen }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      // Screenshots are in device px; the points are CSS px.
      const k = img.width / window.innerWidth;
      return screen.map((p) => {
        const d = ctx.getImageData(Math.round(p.x * k) - 7, Math.round(p.y * k) - 7, 15, 15).data;
        let sum = 0;
        for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        return sum / (d.length / 4);
      });
    },
    { png, screen },
  );
}

const stats = (page: Page) => page.evaluate(() => (window as unknown as { __wwPlayMap?: Pm }).__wwPlayMap?.view.lightingStats() ?? null);

test('play map lighting: ambient darkness, a wall casts a shadow, the player view drops a GM-only light', async ({ page, scratch, context }) => {
  const consoleWatch = watchConsole(page);
  const map = await addScratchMap(scratch, 'E2E Lit Map');
  const floor = (await getFloor(scratch, map.id, map.primary_floor_id)) as unknown as { width: number | null; height: number | null };
  const W = floor.width ?? 4000;
  const H = floor.height ?? 3000;
  const y = H * 0.5;
  // Two closed rooms: a white light in the left one, a GM-only light in the right one. Both reach
  // far past their walls, so everything outside the rooms is in their shadow.
  const lit: [number, number] = [W * 0.33, y];
  const shadow: [number, number] = [W * 0.5, y];
  const gmSpot: [number, number] = [W * 0.77, y];
  const room = (id: string, x0: number, x1: number) => ({ id, points: [x0, H * 0.3, x1, H * 0.3, x1, H * 0.7, x0, H * 0.7, x0, H * 0.3] });
  await scratch.api('PATCH', `/map-floors/${map.primary_floor_id}`, {
    walls: [room('w-left', W * 0.2, W * 0.4), room('w-right', W * 0.65, W * 0.85)],
    lighting: {
      ambient: 0.8,
      lights: [
        { id: 'q-room', x: W * 0.3, y, bright: 300, dim: 400, colour: '#ffffff' },
        { id: 'q-gm', x: W * 0.75, y, bright: 300, dim: 400, colour: '#ffffff', gmOnly: true },
      ],
    },
  });

  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}`));
  await expect.poll(() => backgroundLoaded(page), { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => (await stats(page))?.visible).toBe(true);
  expect(await stats(page)).toMatchObject({ lights: 2, mode: 'night' });

  const on = await luminanceAt(page, [lit, shadow, gmSpot]);
  // Toggle lighting off from the "Fog of war & walls" popover.
  await page.getByRole('button', { name: 'Fog of war & walls' }).click();
  await page.getByTestId('map-lighting-toggle').locator('input').click();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Preview as players see it')).toBeHidden();
  await expect.poll(async () => (await stats(page))?.visible).toBe(false);
  const off = await luminanceAt(page, [lit, shadow, gmSpot]);
  const ratio = on.map((v, i) => v / Math.max(1, off[i]));
  console.log(`DM ratios lit ${ratio[0].toFixed(2)}, shadow ${ratio[1].toFixed(2)}, gm light ${ratio[2].toFixed(2)}`);
  expect(off[1], 'the sample spot must not be black art').toBeGreaterThan(15);
  expect(ratio[0], 'inside the light: about as bright as unlit').toBeGreaterThan(0.75);
  expect(ratio[1], 'outside the rooms, behind the walls: ambient darkness').toBeLessThan(0.55);
  expect(ratio[2], 'the GM sees the GM-only light').toBeGreaterThan(0.75);

  // The player view: authoredStage was pinned by the DM page; GM-only light filtered out.
  await expect.poll(async () => !!((await getFloor(scratch, map.id, map.primary_floor_id)).raw_data as { authoredStage?: unknown })?.authoredStage).toBe(true);
  const player = await context.newPage();
  await player.setViewportSize(page.viewportSize()!);
  const playerConsole = watchConsole(player);
  await player.goto(scratch.campaignUrl(`/maps/${map.slug}/player`));
  await expect.poll(() => backgroundLoaded(player), { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => (await stats(player))?.visible).toBe(true);
  expect(await stats(player)).toMatchObject({ lights: 1, mode: 'night' });
  const pv = await luminanceAt(player, [lit, gmSpot]);
  // Same image spot on the DM screen with lighting off is the unlit reference.
  const pvRatio = [pv[0] / Math.max(1, off[0]), pv[1] / Math.max(1, off[2])];
  console.log(`player ratios lit ${pvRatio[0].toFixed(2)}, gm spot ${pvRatio[1].toFixed(2)}`);
  expect(off[2], 'the GM spot must not be black art').toBeGreaterThan(15);
  expect(pvRatio[1], 'players never see the GM-only light').toBeLessThan(0.55);
  expect(pvRatio[0], 'players see the ordinary light').toBeGreaterThan(0.7);
  expect(playerConsole.problems()).toEqual([]);
  await player.close();
  expect(consoleWatch.problems()).toEqual([]);
});
