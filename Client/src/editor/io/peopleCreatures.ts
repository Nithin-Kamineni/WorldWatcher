/** Plan 12 S7: the API side of "a lair links its compendium creature". The editor core never
 * fetches, so `settleWorld` takes a `CreatureSink`; importing this module installs the one that
 * looks creatures up in the shared compendium (EditorPage does, next to peopleFactions).
 *
 * The compendium is the campaign-less creatures (`campaign_id` NULL - "Reference, never
 * duplicate": the record keeps the creature's id, never its stat block). `GET /creatures?q=` with no
 * campaign searches every row, so the exact, case-insensitive name match is picked here and a
 * campaign's homebrew namesake is ignored. Results (hits and misses) are cached per name for the
 * session; a failed request is not cached. */
import { listCreatures } from '../../api/resources/creatures';
import type { Editor } from '../core/Editor';
import { setDefaultCreatureSink, type CreatureSink } from '../core/worldgen/applyPeople';

const cache = new Map<string, Promise<string | null>>();

async function lookup(name: string): Promise<string | null> {
  const page = await listCreatures({ q: name, limit: 50, sort: 'name' });
  const want = name.trim().toLowerCase();
  const hit = page.items.find((c) => c.campaign_id === null && c.name.trim().toLowerCase() === want);
  return hit?.id ?? null;
}

export function resolveCompendiumCreature(name: string): Promise<string | null> {
  const key = name.trim().toLowerCase();
  let p = cache.get(key);
  if (!p) {
    p = lookup(name).catch((e) => {
      cache.delete(key);
      throw e;
    });
    cache.set(key, p);
  }
  return p;
}

export const apiCreatureSink: CreatureSink = {
  resolve: (names) => Promise.all(names.map((n) => resolveCompendiumCreature(n))),
};

setDefaultCreatureSink((_editor: Editor) => apiCreatureSink);
