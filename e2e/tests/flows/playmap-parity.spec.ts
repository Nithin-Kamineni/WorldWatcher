import type { Page, Request } from '@playwright/test';
import { test, expect, type Scratch } from './scratch';
import { addScratchMap, backgroundLoaded, getFloor, hoverMap, openMap, scratchEncounter, stageBox, tokenScreenPoints, compendiumCreature } from './helpers';

/** Phase P parity (Plan/phaseP-parity.md) for the behaviours playmap.spec.ts does not cover:
 * N2 pinch, D7 template handles, D10 wall erase + door toggle, P1 drag-and-drop, C2 authored
 * stage adoption, on the Pixi play map. Every test writes only to the
 * scratch campaign. The scratch floors are never rotated or flipped, so stored (local) space and
 * visual stage space coincide and screen = canvas origin + stage position + stored * scale. */



type Pt = { x: number; y: number };
type View = { left: number; top: number; width: number; height: number; scale: number; x: number; y: number };

/** The play map's stage transform (pan/zoom), plus the canvas box. */
async function stageView(page: Page): Promise<View> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __wwPlayMap?: { view: { view: { scale: number; x: number; y: number } } };
    };
    const pc = document.querySelector('[data-testid="play-map-canvas"]') as HTMLElement;
    const r = pc.getBoundingClientRect();
    const v = w.__wwPlayMap!.view.view;
    return { left: r.left, top: r.top, width: r.width, height: r.height, scale: v.scale, x: v.x, y: v.y };
  });
}
const toScreen = (v: View, p: Pt): Pt => ({ x: v.left + v.x + p.x * v.scale, y: v.top + v.y + p.y * v.scale });
const toStored = (v: View, p: Pt): Pt => ({ x: (p.x - v.left - v.x) / v.scale, y: (p.y - v.top - v.y) / v.scale });

async function drag(page: Page, from: Pt, to: Pt, steps = 10) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps });
  await page.mouse.up();
}

/** Counts the requests matching `match` from now on. */
function countRequests(page: Page, match: (r: Request) => boolean) {
  const seen: Request[] = [];
  const on = (r: Request) => {
    if (match(r)) seen.push(r);
  };
  page.on('request', on);
  return { count: () => seen.length, requests: () => [...seen], stop: () => page.off('request', on) };
}

/** A scratch map with an encounter run on it: `quantity` tokens placed, background drawn. */
async function fight(page: Page, scratch: Scratch, quantity = 1) {
  const { encounter } = await scratchEncounter(scratch, quantity);
  const map = await addScratchMap(scratch);
  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}?runEncounter=${encounter.id}`));
  await expect(page.locator('section[aria-label^="Tokens on"] li')).toHaveCount(quantity);
  await expect.poll(() => backgroundLoaded(page)).toBe(true);
  await expect.poll(async () => (await tokenScreenPoints(page)).length).toBe(quantity);
  return map as typeof map & { grid_size?: number };
}

/** A point on the visible floor at least `clear` px from every token. */
async function emptySpot(page: Page, avoid: Pt[], clear = 140, prefer: Pt = { x: 0.3, y: 0.35 }): Promise<Pt> {
  const box = await stageBox(page);
  const candidates: Pt[] = [];
  for (const fx of [prefer.x, 0.25, 0.7, 0.4, 0.6, 0.5]) for (const fy of [prefer.y, 0.3, 0.65, 0.5]) candidates.push({ x: box.x + box.width * fx, y: box.y + box.height * fy });
  const ok = candidates.find((c) => avoid.every((a) => Math.hypot(a.x - c.x, a.y - c.y) >= clear));
  return ok ?? candidates[0];
}

// ------------------------------------------------------------------------------------ N2
test.describe(`touch`, () => {
  test.use({ hasTouch: true });

  for (const tool of ['select', 'circle template'] as const) {
  test(`N2: two-finger pinch zooms about the fingers and a two-finger drag pans, ${tool} tool`, async ({ page, scratch }) => {
    // The retired Konva canvas never pinched under Select (its Stage drag swallowed touchmove);
    // this is the regression guard for that.
    const map = await fight(page, scratch);
    if (tool !== 'select') {
      await hoverMap(page);
      await page.keyboard.press('c');
    }
    const tokens = await tokenScreenPoints(page);
    const c0 = await emptySpot(page, tokens, 220, { x: 0.45, y: 0.5 });
    const before = await stageView(page);
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', pts: Pt[]) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, id) => ({ x: p.x, y: p.y, id })) });
    const fingers = (c: Pt, half: number): Pt[] => [{ x: c.x - half, y: c.y }, { x: c.x + half, y: c.y }];
    const steps = 16;
    // 1) Pinch: fingers 100 -> 250 px apart about a fixed centre.
    await touch('touchStart', fingers(c0, 50));
    for (let i = 1; i <= steps; i++) await touch('touchMove', fingers(c0, 50 + (75 * i) / steps));
    await touch('touchEnd', []);
    const after = await stageView(page);
    // x2.5 (allow 15% for the first move priming the gesture).
    const ratio = after.scale / before.scale;
    expect(ratio).toBeGreaterThan(2.5 * 0.85);
    expect(ratio).toBeLessThan(2.5 * 1.1);
    // Zoom is about the pinch centre: the floor point under the fingers stays under them.
    const anchor = toStored(before, c0);
    const nowAt = toScreen(after, anchor);
    expect(Math.hypot(nowAt.x - c0.x, nowAt.y - c0.y)).toBeLessThan(6);

    // 2) Two-finger drag at a fixed spread pans the map with the fingers (Konva never did).
    const pan = { x: 60, y: 40 };
    await touch('touchStart', fingers(c0, 80));
    for (let i = 1; i <= steps; i++) await touch('touchMove', fingers({ x: c0.x + (pan.x * i) / steps, y: c0.y + (pan.y * i) / steps }, 80));
    await touch('touchEnd', []);
    const panned = await stageView(page);
    expect(panned.scale).toBeCloseTo(after.scale, 5);
    expect(panned.x - after.x).toBeCloseTo(pan.x, 0);
    expect(panned.y - after.y).toBeCloseTo(pan.y, 0);
    // A pinch is navigation only: the token did not move.
    const [tok] = await tokenScreenPoints(page);
    const tokStored = toStored(await stageView(page), tok);
    const tokBefore = toStored(before, tokens[0]);
    expect(Math.hypot(tokStored.x - tokBefore.x, tokStored.y - tokBefore.y)).toBeLessThan(1);
    // The second finger cancelled the first finger's draft: no template was committed.
    if (tool !== 'select') {
      await page.waitForTimeout(500);
      expect(await scratch.api<unknown[]>('GET', `/map-floors/${map.primary_floor_id}/shapes`)).toHaveLength(0);
    }
  });
  }
});

// ------------------------------------------------------------------------------------ D7
test(`D7: a template's centre handle moves it, its resize handle resizes it only while selected, one write per drag`, async ({ page, scratch }) => {
  const map = await fight(page, scratch);
  const floorId = map.primary_floor_id;
  type Shape = { id: string; x: number; y: number; radius: number | null };
  const shapes = () => scratch.api<Shape[]>('GET', `/map-floors/${floorId}/shapes`).catch(() => [] as Shape[]);
  const grid = (await scratch.api<{ grid_size: number }>('GET', `/maps/${map.id}`)).grid_size || 50;

  let v = await stageView(page);
  const start = await emptySpot(page, await tokenScreenPoints(page), 260);
  await hoverMap(page);
  await page.keyboard.press('c');
  await drag(page, start, { x: start.x + 3 * grid * v.scale, y: start.y });
  await expect.poll(async () => (await shapes()).length).toBe(1);
  const s0 = (await shapes())[0];
  expect(s0.radius ?? 0).toBeGreaterThan(grid);

  // Drawing a template hands back Select with the new template picked up: resize it.
  const writes = countRequests(page, (r) => r.method() === 'PATCH' && r.url().includes('/map-shapes/'));
  v = await stageView(page);
  const handle = toScreen(v, { x: s0.x + (s0.radius ?? 0), y: s0.y });
  await drag(page, handle, { x: handle.x + 2 * grid * v.scale, y: handle.y }, 14);
  await expect.poll(async () => (await shapes())[0].radius ?? 0).toBeGreaterThan((s0.radius ?? 0) + grid);
  const s1 = (await shapes())[0];
  expect(Math.abs((s1.radius ?? 0) - ((s0.radius ?? 0) + 2 * grid))).toBeLessThanOrEqual(grid / 2 + 1);
  expect(s1.x).toBeCloseTo(s0.x, 3);
  expect(writes.count()).toBe(1);

  // Move it by its centre handle: 3 squares right, 1 down (snapped to an intersection).
  const centre = toScreen(v, { x: s1.x, y: s1.y });
  await drag(page, centre, { x: centre.x + 3 * grid * v.scale, y: centre.y + grid * v.scale }, 14);
  await expect.poll(async () => (await shapes())[0].x).not.toBeCloseTo(s1.x, 1);
  const s2 = (await shapes())[0];
  expect(Math.abs(s2.x - (s1.x + 3 * grid))).toBeLessThanOrEqual(grid / 2 + 1);
  expect(Math.abs(s2.y - (s1.y + grid))).toBeLessThanOrEqual(grid / 2 + 1);
  expect(s2.radius).toBeCloseTo(s1.radius ?? 0, 3);
  await expect.poll(() => writes.count()).toBe(2);

  // Click empty floor: nothing is selected, so the resize handle's spot just pans the map.
  v = await stageView(page);
  const empty = await emptySpot(page, [...(await tokenScreenPoints(page)), toScreen(v, s2)], Math.max(160, ((s2.radius ?? 0) + 40) * v.scale));
  await page.mouse.click(empty.x, empty.y);
  const rh = toScreen(v, { x: s2.x + (s2.radius ?? 0), y: s2.y });
  await drag(page, rh, { x: rh.x + 2 * grid * v.scale, y: rh.y }, 10);
  // N3: a Select drag on empty floor pans the stage by the drag.
  const pannedView = await stageView(page);
  expect(pannedView.x - v.x).toBeCloseTo(2 * grid * v.scale, -1);
  expect(pannedView.scale).toBeCloseTo(v.scale, 5);
  await page.waitForTimeout(500);
  expect((await shapes())[0].radius).toBeCloseTo(s2.radius ?? 0, 3);
  expect(writes.count()).toBe(2);

  // Click (no drag) on the centre handle selects it; now the resize handle works again.
  v = await stageView(page);
  const c2 = toScreen(v, { x: s2.x, y: s2.y });
  await page.mouse.click(c2.x, c2.y);
  const rh2 = toScreen(v, { x: s2.x + (s2.radius ?? 0), y: s2.y });
  await drag(page, rh2, { x: rh2.x - grid * v.scale, y: rh2.y }, 10);
  await expect.poll(async () => (await shapes())[0].radius ?? 0).toBeLessThan((s2.radius ?? 0) - grid / 2);
  expect((await shapes())[0].x).toBeCloseTo(s2.x, 3);
  await expect.poll(() => writes.count()).toBe(3);
  writes.stop();
});

// ------------------------------------------------------------------------------------ D10
test(`D10: doors toggle with the door tool and with Select + walls shown; Erase removes a wall and a door`, async ({ page, scratch }) => {
  const map = await fight(page, scratch);
  type Seg = { id: string; points: number[]; open?: boolean };
  type Raw = { walls?: Seg[]; doors?: Seg[] };
  const floor = async () => (await getFloor(scratch, map.id, map.primary_floor_id)) as unknown as Raw;
  const panel = async (button: string | null, after?: () => Promise<void>) => {
    await page.getByRole('button', { name: 'Fog of war & walls' }).click();
    if (button) await page.getByRole('button', { name: button, exact: true }).click();
    if (after) await after();
    await page.keyboard.press('Escape');
    await expect(page.getByText('Detect walls from the image')).toBeHidden();
  };
  const box = await stageBox(page);
  const [tok] = await tokenScreenPoints(page);
  // A vertical wall and a horizontal door, both well away from the token.
  const wallX = tok.x < box.x + box.width / 2 ? tok.x + 220 : tok.x - 220;
  const wallA = { x: wallX, y: box.y + box.height * 0.2 };
  const wallB = { x: wallX, y: box.y + box.height * 0.8 };
  const doorY = tok.y < box.y + box.height / 2 ? tok.y + 160 : tok.y - 160;
  const doorX0 = tok.x < box.x + box.width / 2 ? tok.x - 120 : tok.x + 20;
  const doorA = { x: doorX0, y: doorY };
  const doorB = { x: doorX0 + 100, y: doorY };
  const doorMid = { x: doorX0 + 50, y: doorY };
  const wallMid = { x: wallX, y: box.y + box.height * 0.5 };

  await panel('Draw');
  await drag(page, wallA, wallB);
  await expect.poll(async () => (await floor()).walls?.length ?? 0).toBe(1);
  await panel('Door');
  await drag(page, doorA, doorB);
  await expect.poll(async () => (await floor()).doors?.length ?? 0).toBe(1);
  expect((await floor()).doors![0].open ?? false).toBe(false);

  // Door tool: a click on the door opens it (and does not start another door).
  await page.mouse.click(doorMid.x, doorMid.y);
  await expect.poll(async () => (await floor()).doors?.[0]?.open ?? false).toBe(true);
  expect((await floor()).doors).toHaveLength(1);

  // Select tool with walls shown: a click closes it again. Walls hidden: a click does nothing.
  await panel('Door'); // toggles the door tool off -> Select
  await page.mouse.click(doorMid.x, doorMid.y);
  await page.waitForTimeout(600);
  expect((await floor()).doors?.[0]?.open).toBe(true);
  await panel(null, async () => {
    await page.getByRole('switch', { name: 'Show', exact: true }).check();
  });
  await page.mouse.click(doorMid.x, doorMid.y);
  await expect.poll(async () => (await floor()).doors?.[0]?.open ?? true).toBe(false);

  // Erase: a click on the wall removes it, a click on the door removes the door.
  await panel('Erase');
  await page.mouse.click(wallMid.x, wallMid.y);
  await expect.poll(async () => (await floor()).walls?.length ?? 0).toBe(0);
  expect((await floor()).doors).toHaveLength(1);
  await page.mouse.click(doorMid.x, doorMid.y);
  await expect.poll(async () => (await floor()).doors?.length ?? 0).toBe(0);
});

// ------------------------------------------------------------------------------------ P1
test(`P1: dropping a library token, an encounter entry and a creature lands each at the drop point`, async ({ page, scratch }) => {
  // An encounter locked onto the floor, nothing placed yet: its entry can be dragged on.
  // Created before the map, so cleanup (reverse order) deletes the map and its tokens - which
  // reference the entry - before the encounter.
  const creature = await compendiumCreature(scratch);
  const encounter = await scratch.create('encounters', { campaign_id: scratch.campaign.id, name: 'E2E Drop Encounter', resolution_type: 'fixed', status: 'ready' });
  const entry = await scratch.api<{ id: string }>('POST', `/encounters/${encounter.id}/creatures`, { creature_id: creature.id, quantity: 1 });
  const map = await addScratchMap(scratch);
  const floorId = map.primary_floor_id;
  await scratch.api('PATCH', `/map-floors/${floorId}`, { locked_encounter_id: encounter.id });
  const floorRow = (await getFloor(scratch, map.id, floorId)) as unknown as { background_asset_id: string };
  // A token definition in the scratch campaign (deleted after the test, before the map).
  const def = await scratch.create('token-library', { campaign_id: scratch.campaign.id, name: '0 E2E Drop Token', image_asset_id: floorRow.background_asset_id });

  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}`));
  await expect.poll(() => backgroundLoaded(page)).toBe(true);
  // Zoom and pan away from the framing, so the drop maths has a non-trivial stage transform.
  await hoverMap(page);
  await page.mouse.wheel(0, -300);
  await expect.poll(async () => (await stageView(page)).scale).not.toBe(0);
  await page.waitForTimeout(200);

  type Tok = { id: string; x: number; y: number; token_definition_id?: string | null; creature_id?: string | null; raw_data?: Record<string, unknown> | null };
  const stored = () => scratch.api<Tok[]>('GET', `/map-floors/${floorId}/tokens`).catch(() => [] as Tok[]);
  const drop = async (mime: string, id: string, at: Pt) =>
    page.evaluate(
      ({ mime, id, at }) => {
        const target = document.elementFromPoint(at.x, at.y)!;
        const dt = new DataTransfer();
        dt.setData(mime, id);
        const opts = { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, dataTransfer: dt };
        target.dispatchEvent(new DragEvent('dragover', opts));
        target.dispatchEvent(new DragEvent('drop', opts));
      },
      { mime, id, at },
    );
  const box = await stageBox(page);
  const spots: Array<{ mime: string; id: string; at: Pt }> = [
    { mime: 'application/x-worldwatcher-token-id', id: def.id, at: { x: box.x + box.width * 0.3, y: box.y + box.height * 0.35 } },
    { mime: 'application/x-worldwatcher-encounter-entry-id', id: entry.id, at: { x: box.x + box.width * 0.55, y: box.y + box.height * 0.6 } },
    { mime: 'application/x-worldwatcher-favorite-creature-id', id: creature.id, at: { x: box.x + box.width * 0.7, y: box.y + box.height * 0.3 } },
  ];
  const v = await stageView(page);
  const listed = page.locator('section[aria-label^="Tokens on"] li');
  for (const [i, s] of spots.entries()) {
    if (s.mime.includes('encounter')) {
      // The roster arrives with the campaign's encounters, a fetch that may still be in
      // flight; the entry's quantity (1) caps it, so re-dropping can never place two.
      await expect.poll(async () => {
        await drop(s.mime, s.id, s.at);
        return listed.count();
      }).toBe(i + 1);
    } else {
      await drop(s.mime, s.id, s.at);
      await expect(listed).toHaveCount(i + 1);
    }
  }
  await expect.poll(async () => (await stored()).length, { timeout: 15_000 }).toBe(3);
  const rows = await stored();
  // Each drop is stored at the floor point under the cursor, whatever the zoom/pan.
  for (const s of spots) {
    const want = toStored(v, s.at);
    const hit = rows.find((r) => Math.hypot(r.x - want.x, r.y - want.y) < 1.5);
    expect(hit, `${s.mime} dropped at stored ${JSON.stringify(want)}; rows ${JSON.stringify(rows.map((r) => ({ x: r.x, y: r.y })))}`).toBeTruthy();
  }
  // ...and drawn there.
  const screen = await tokenScreenPoints(page);
  for (const s of spots) expect(screen.some((p) => Math.hypot(p.x - s.at.x, p.y - s.at.y) < 2)).toBe(true);
});

// ------------------------------------------------------------------------------------ C2
test(`C2: a floor without an authored size adopts the first canvas once, never from the player view`, async ({ page, scratch, context }) => {
  const map = await addScratchMap(scratch);
  const floorId = map.primary_floor_id;
  const authored = async () => ((await getFloor(scratch, map.id, floorId)).raw_data as { authoredStage?: { width: number; height: number } } | null)?.authoredStage;
  expect(await authored()).toBeUndefined();

  // The player view never writes the migration: it asks for the DM screen first (and its
  // canvas is readOnly, which skips onAuthoredStageResolved).
  const player = await context.newPage();
  await player.goto(scratch.campaignUrl(`/maps/${map.slug}/player`));
  await expect(player.getByText(/Open this floor on the DM screen once first/)).toBeVisible();
  await player.waitForTimeout(1000);
  expect(await authored()).toBeUndefined();
  await player.close();

  // The DM page adopts the canvas it opens at, in one write.
  const writes = countRequests(page, (r) => r.method() === 'PATCH' && r.url().includes(`/map-floors/${floorId}`) && (r.postData() ?? '').includes('authoredStage'));
  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}`));
  await expect.poll(() => backgroundLoaded(page)).toBe(true);
  await expect.poll(async () => !!(await authored())).toBe(true);
  const box = await stageBox(page);
  const a = (await authored())!;
  expect(Math.abs(a.width - box.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(a.height - box.height)).toBeLessThanOrEqual(1);
  await page.waitForTimeout(1000);
  expect(writes.count()).toBe(1);
  writes.stop();

  // Reopened at another window size, the floor keeps the size it adopted.
  await page.setViewportSize({ width: 1200, height: 800 });
  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}`));
  await expect.poll(() => backgroundLoaded(page)).toBe(true);
  await page.waitForTimeout(800);
  expect(await authored()).toEqual(a);
});
