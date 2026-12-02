import type { Page } from '@playwright/test';
import { test, expect, type Scratch } from './scratch';
import { atlasDocument, publishGeneratedRender } from '../atlasFixture';

/** Plan 12 S10 "At the table": the world calendar + campaign table state over the API, the Play
 * page's date bar and weather chip, and the Atlas page's travel planner (place the party, plan a
 * route, set out, next day). Scratch world / campaign only. */

/** `TABLE_SHOTS=<dir>` writes screenshots of the planner. */
const SHOTS = process.env.TABLE_SHOTS;

type Atlas ={ scene: { settled(ms?: number): Promise<boolean>; partyScreenPoint(): { x: number; y: number } | null } };

const CALENDAR = {
  version: 1,
  months: [
    { name: 'Deepwinter', days: 30 },
    { name: 'Thaw', days: 30 },
    { name: 'Highsun', days: 30 },
    { name: 'Harvest', days: 30 },
  ],
  weekdays: ['Oneday', 'Twoday', 'Threeday'],
  era: 'TE',
  epochYear: 1000,
  midwinterDay: 10,
  moons: [{ name: 'Selune', cycleDays: 30, fullAt: 5 }],
};

test('table state: calendar and table-state round trip', async ({ scratch }) => {
  const w = scratch.world.id;
  const c = scratch.campaign.id;
  const put = await scratch.api<{ calendar: typeof CALENDAR }>('PUT', `/worlds/${w}/calendar`, { calendar: CALENDAR });
  expect(put.calendar.months[2].name).toBe('Highsun');
  const got = await scratch.api<{ calendar: typeof CALENDAR }>('GET', `/worlds/${w}/calendar`);
  expect(got.calendar).toEqual(CALENDAR);

  const state = { version: 1, minute: 1440 * 75 + 8 * 60, party: { projectId: '00000000-0000-4000-8000-000000000001', x: 10, y: 20, trail: [10, 20], revealedPoints: 0, climate: null }, journey: null, homeClimate: null, weatherSeed: 7, draftRoute: null };
  await scratch.api('PUT', `/campaigns/${c}/table-state`, { state });
  const back = await scratch.api<{ state: typeof state; world_id: string }>('GET', `/campaigns/${c}/table-state`);
  expect(back.state).toEqual(state);
  expect(back.world_id).toBe(w);
  const all = await scratch.api<Array<{ campaign_id: string }>>('GET', `/worlds/${w}/table-states`);
  expect(all.map((r) => r.campaign_id)).toContain(c);
});

test('Play page: the date bar moves on a day and the weather shows', async ({ page, scratch }) => {
  await scratch.api('PUT', `/worlds/${scratch.world.id}/calendar`, { calendar: CALENDAR });
  await page.goto(scratch.campaignUrl('/play?run=1'));
  const date = page.getByTestId('table-date');
  await expect(date).toBeEnabled({ timeout: 20_000 });
  await expect(date).toContainText(/\d+ \w+ \d+/);
  const before = (await date.textContent()) ?? '';
  await page.getByTestId('table-date-next').click();
  await expect(date).not.toHaveText(before);
  await expect(page.getByTestId('table-weather')).toContainText('°C');
  // The write reaches the server (debounced PUT).
  await expect
    .poll(async () => (await scratch.api<{ state: { minute: number } | null }>('GET', `/campaigns/${scratch.campaign.id}/table-state`)).state?.minute ?? 0, { timeout: 10_000 })
    .toBeGreaterThan(0);
});

async function viewerReady(page: Page) {
  await expect(page.getByTestId('atlas-viewer-canvas')).toBeVisible();
  await page.waitForFunction(() => !!(window as unknown as { __wwAtlas?: Atlas }).__wwAtlas, null, { timeout: 15_000 });
  await page.waitForFunction(async () => (await (window as unknown as { __wwAtlas: Atlas }).__wwAtlas.scene.settled(200)) === true, null, { timeout: 20_000 });
}

async function makeAtlas(scratch: Scratch) {
  const W = 2048;
  const H = 1024;
  const map = await scratch.create('map-projects', { world_id: scratch.world.id, campaign_id: null, mode: 'atlas', name: 'Travel Test Coast', width: W, height: H, document: atlasDocument(W, H) });
  await publishGeneratedRender(scratch.api, map.id, W, H, { seed: 3 });
  return map;
}

test('Atlas page: place the party, plan a route, set out, next day', async ({ page, scratch }) => {
  test.setTimeout(150_000);
  await scratch.api('PUT', `/worlds/${scratch.world.id}/calendar`, { calendar: CALENDAR });
  const map = await makeAtlas(scratch);
  await page.goto(scratch.worldUrl('/atlas'));
  await expect(page.getByTestId('atlas-hero-name')).toHaveText('Travel Test Coast');
  await viewerReady(page);

  await page.getByTestId('atlas-travel-toggle').click();
  const panel = page.getByTestId('atlas-travel-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('travel-campaign')).toContainText(String(scratch.campaign.name));
  await viewerReady(page); // the viewer shrank beside the panel and re-fitted

  const canvas = page.getByTestId('atlas-viewer-canvas');
  const box = (await canvas.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  // ---- place the party
  await page.getByTestId('travel-place-party').click();
  await expect(page.getByTestId('travel-hint')).toBeVisible();
  await page.mouse.click(cx - 120, cy);
  await expect(page.getByTestId('travel-party-status')).toHaveAttribute('data-here', 'true');
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __wwAtlas: Atlas }).__wwAtlas.scene.partyScreenPoint()), { timeout: 10_000 }).toBe(true);

  // ---- plan a 3-click route, Enter finishes
  await page.getByTestId('travel-plan-route').click();
  await page.mouse.click(cx - 40, cy - 30);
  await page.mouse.click(cx + 40, cy - 10);
  await page.mouse.click(cx + 120, cy + 20);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('travel-day-1')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('travel-day-1')).toContainText('Day 1');
  await expect(page.getByTestId('travel-distance')).toContainText('mi');
  await page.getByTestId('travel-pace-fast').click();
  await expect(page.getByTestId('travel-days')).toContainText('fast pace');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/travel-planned.png` });

  // The draft survives on the server (a reload keeps it).
  await expect
    .poll(async () => (await scratch.api<{ state: { draftRoute: { route: number[]; pace: string } | null } | null }>('GET', `/campaigns/${scratch.campaign.id}/table-state`)).state?.draftRoute?.route.length ?? 0, { timeout: 10_000 })
    .toBe(8);

  // ---- set out, next day
  const dateBefore = (await scratch.api<{ state: { minute: number } }>('GET', `/campaigns/${scratch.campaign.id}/table-state`)).state.minute;
  await page.getByTestId('travel-set-out').click();
  await expect(page.getByTestId('travel-journey-day')).toContainText('Day 1 of');
  const total = Number(/of (\d+)/.exec((await page.getByTestId('travel-journey-day').textContent()) ?? '')?.[1] ?? '0');
  await page.getByTestId('travel-next-day').click();
  if (total > 1) await expect(page.getByTestId('travel-journey-day')).toContainText('Day 2 of');
  else await expect(page.getByTestId('travel-journey')).toBeHidden();
  await expect
    .poll(async () => {
      const s = (await scratch.api<{ state: { minute: number; journey: unknown; party: { projectId: string; trail: number[] } } }>('GET', `/campaigns/${scratch.campaign.id}/table-state`)).state;
      return s.minute - dateBefore === 1440 && s.party.projectId === map.id && s.party.trail.length >= 4;
    }, { timeout: 10_000 })
    .toBe(true);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/travel-day-2.png` });

  // ---- arrive, the journey ends
  if (total > 1) {
    await page.getByTestId('travel-arrive').click();
    await expect(page.getByTestId('travel-journey')).toBeHidden();
  }
});
