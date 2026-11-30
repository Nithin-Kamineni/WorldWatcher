import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { API_URL, BASE_URL, OWN_SERVERS } from './env';

/** Runs once before all tests: fail fast with a useful message if the app or API is down,
 * and discover real ids/slugs (a world with a campaign, a map, a note, a chat, an article)
 * so every smoke test can just read tests/fixtures.json. */
const here = path.dirname(fileURLToPath(import.meta.url));

type Row = { id: string; slug?: string | null; name?: string };

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} from ${url}`);
  return res.json();
}

const items = (data: unknown): Row[] =>
  (Array.isArray(data) ? data : ((data as { items?: Row[] })?.items ?? [])) as Row[];

async function first(url: string): Promise<Row | null> {
  try {
    return items(await getJson(url))[0] ?? null;
  } catch {
    return null;
  }
}

/** Scratch worlds a killed run left behind (tests/flows/scratch.ts deletes its own; a run stopped
 * mid-test cannot). Only worlds named "E2E scratch …" and older than 2 hours - a parallel suite's
 * live scratch world is minutes old. A world delete cascades to everything in it (alembic
 * b4f9e2a7c3d1) and sweeps its editor tile folders. Never fails the run. */
async function sweepStaleScratchWorlds(): Promise<void> {
  try {
    const cutoff = Date.now() - 2 * 3600_000;
    const all = items(await getJson(`${API_URL}/worlds?limit=500`)) as Array<Row & { created_at?: string }>;
    const stale = all.filter((w) => w.name?.startsWith('E2E scratch ') && w.created_at && Date.parse(w.created_at) < cutoff);
    for (const w of stale) await fetch(`${API_URL}/worlds/${w.id}`, { method: 'DELETE' }).catch(() => undefined);
    if (stale.length) console.log(`global setup: deleted ${stale.length} stale E2E scratch world(s)`);
  } catch {
    /* best effort */
  }
}

export default async function globalSetup() {
  try {
    await getJson(`${API_URL.replace(/\/api$/, '')}/health`);
  } catch (e) {
    throw new Error(`Backend not answering at ${API_URL} (${String(e)}). Start it: ./scripts/dev-backend.ps1 -Detached`);
  }
  try {
    const res = await fetch(BASE_URL);
    if (!res.ok) throw new Error(String(res.status));
  } catch (e) {
    throw new Error(`Client not answering at ${BASE_URL} (${String(e)}). Start it: cd Client; npm run dev`);
  }

  await sweepStaleScratchWorlds();

  // A world that has a campaign that has a map, preferring the richest one.
  const worlds = items(await getJson(`${API_URL}/worlds`));
  let picked: { world: Row; campaign: Row; map: Row | null } | null = null;
  for (const world of worlds) {
    const campaigns = items(await getJson(`${API_URL}/campaigns?world_id=${world.id}`));
    for (const campaign of campaigns) {
      const map = await first(`${API_URL}/maps?campaign_id=${campaign.id}`);
      if (!picked || (map && !picked.map)) picked = { world, campaign, map };
      if (map) break;
    }
    if (picked?.map) break;
  }
  if (!picked) throw new Error('No world with a campaign in the DB - nothing to smoke-test.');

  const { world, campaign, map } = picked;
  const fixtures = {
    world,
    campaign,
    map,
    note: await first(`${API_URL}/notes?campaign_id=${campaign.id}`),
    chat: await first(`${API_URL}/session-chats?campaign_id=${campaign.id}`),
    article: await first(`${API_URL}/articles?world_id=${world.id}&limit=1`),
    // A map editor project in this world, if one exists (ED1); the smoke route skips without one.
    project: await first(`${API_URL}/map-projects?world_id=${world.id}&limit=1`),
    // An atlas map in this world, if one exists (ED8 viewer route); skipped without one.
    atlasProject: await first(`${API_URL}/map-projects?world_id=${world.id}&mode=atlas&limit=1`),
  };
  writeFileSync(path.join(here, 'tests', 'fixtures.json'), JSON.stringify(fixtures, null, 2));

  // Warm-up: `npm run dev` compiles each module on first request, so N parallel cold pages
  // all wait on the same transforms and time out. Load the heavy pages once, serially, so
  // the parallel run hits a warm module graph. (A no-op cost against `npm run preview`.)
  if (OWN_SERVERS) return; // the production build has nothing to compile
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const w = world.slug ?? world.id;
  const c = campaign.slug ?? campaign.id;
  const warm = ['/dashboard', `/w/${w}/home`, `/w/${w}/manager`, `/w/${w}/c/${c}/play`, `/w/${w}/c/${c}/notes`, `/w/${w}/c/${c}/encounters`];
  if (map) warm.push(`/w/${w}/c/${c}/maps/${map.slug ?? map.id}`);
  for (const p of warm) {
    await page.goto(BASE_URL + p, { waitUntil: 'load' }).catch(() => {});
    await page.waitForFunction(() => (document.getElementById('root')?.innerText.trim().length ?? 0) > 20, null, { timeout: 30_000 }).catch(() => {});
  }
  await browser.close();
}
