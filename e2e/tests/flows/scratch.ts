import { test as base, expect } from '../base';
import { API_URL } from '../../env';

/** Flow tests that WRITE use a throwaway world + campaign, never the DM's real data.
 *
 *   test('…', async ({ page, scratch }) => {
 *     const note = await scratch.create('notes', { campaign_id: scratch.campaign.id, name: 'X' });
 *     await page.goto(scratch.campaignUrl(`/notes/${note.slug}`));
 *   });
 *
 * Everything made through `scratch.create` is deleted in reverse order after the test,
 * pass or fail. Since alembic b4f9e2a7c3d1 a world delete cascades to everything in it (and
 * sweeps its editor tile folders), so the world going last cleans up even rows nobody tracked;
 * `scratch.track` still matters for rows OUTSIDE the world (library maps, exported assets) and
 * for the delete order of rows that reference each other. A killed run's world is swept by
 * global-setup.ts after 2 hours. */

type Row = { id: string; slug?: string | null; [k: string]: unknown };

async function api<T = Row>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export interface Scratch {
  world: Row;
  campaign: Row;
  /** POST /<resource> and remember it for cleanup. */
  create: (resource: string, body: Record<string, unknown>) => Promise<Row>;
  /** Register a row the UI created, so it is cleaned up too. */
  track: (resource: string, id: string) => void;
  campaignUrl: (suffix?: string) => string;
  worldUrl: (suffix?: string) => string;
  api: typeof api;
}

export const test = base.extend<{ scratch: Scratch }>({
  scratch: async ({}, use, testInfo) => {
    const created: { resource: string; id: string }[] = [];
    const stamp = `${Date.now()}-${testInfo.workerIndex}`;
    const world = await api('POST', '/worlds', { name: `E2E scratch ${stamp}` });
    created.push({ resource: 'worlds', id: world.id });
    const campaign = await api('POST', '/campaigns', { world_id: world.id, name: `E2E campaign ${stamp}` });
    created.push({ resource: 'campaigns', id: campaign.id });

    const seg = (r: Row) => r.slug ?? r.id;
    await use({
      world,
      campaign,
      api,
      create: async (resource, body) => {
        const row = await api('POST', `/${resource}`, body);
        created.push({ resource, id: row.id });
        return row;
      },
      track: (resource, id) => created.push({ resource, id }),
      worldUrl: (suffix = '') => `/w/${seg(world)}${suffix}`,
      campaignUrl: (suffix = '') => `/w/${seg(world)}/c/${seg(campaign)}${suffix}`,
    });

    for (const { resource, id } of created.reverse()) {
      // A 404 is fine: the world delete cascades (alembic b4f9e2a7c3d1), so a row can be gone already.
      await api('DELETE', `/${resource}/${id}`).catch((e) => (/-> 404/.test(String(e)) ? undefined : console.warn(`cleanup: ${String(e)}`)));
    }
    // The world delete takes everything in it - map projects the UI made, chats, snapshots - so
    // nothing untracked survives. Say so loudly if it ever does not.
    const left = await fetch(`${API_URL}/worlds/${world.id}`).then((r) => r.status).catch(() => 0);
    if (left !== 404) console.warn(`cleanup: scratch world ${world.id} still answers ${left}`);
  },
});

export { expect };
