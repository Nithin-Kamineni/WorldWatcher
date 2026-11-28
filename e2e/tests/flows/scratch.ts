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
 * pass or fail (a world cannot be deleted while it still has a campaign - 409 - so order
 * matters). Rows the UI creates during a test should be registered with `scratch.track`. */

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
      await api('DELETE', `/${resource}/${id}`).catch((e) => console.warn(`cleanup: ${String(e)}`));
    }
  },
});

export { expect };
