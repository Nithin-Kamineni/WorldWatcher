/** Where a pin / territory link opens (ED8). One place, so the viewer, its search and the
 * editor's hover card agree. URLs come from routes/paths.ts (slugs when loaded, else ids). */
import type { PinLink } from '../../editor/core/document/pins';
import type { ResolvedEntity } from '../../editor/core/atlas/links';
import { articlePath, atlasPath, campaignPath, mapPath, notePath, worldPath } from '../../routes/paths';
import { useNavMemoryStore } from '../../store/useNavMemoryStore';

/** The in-app URL of a linked entity, or null when it can't be opened (missing, or a
 * campaign-scoped kind whose campaign isn't known yet). */
export function entityHref(worldId: string, link: PinLink, resolved: ResolvedEntity | undefined): string | null {
  if (resolved?.missing) return null;
  const cid = resolved?.campaignId ?? null;
  switch (link.type) {
    case 'article':
      return articlePath(worldId, link.id);
    case 'project':
      return atlasPath(worldId, link.id);
    case 'npc':
      return worldPath(worldId, `/manager?folder=npcs&open=${link.id}`);
    case 'faction':
      return worldPath(worldId, `/manager?folder=factions&open=${link.id}`);
    case 'quest':
      return cid ? campaignPath(worldId, cid, `/notes?tab=quests&open=${link.id}`) : null;
    case 'map':
      return cid ? mapPath(worldId, cid, link.id) : null;
    case 'note':
      return cid ? notePath(worldId, cid, link.id) : null;
    default:
      return null;
  }
}

/** Before opening: the World manager shows NPCs and factions of the ACTIVE campaign, so make the
 * entity's campaign active first (a pin can point into any campaign of the world, 4R). */
export function prepareOpen(worldId: string, resolved: ResolvedEntity | undefined): void {
  const cid = resolved?.campaignId;
  if (cid && (resolved?.type === 'npc' || resolved?.type === 'faction')) useNavMemoryStore.getState().setActiveCampaign(worldId, cid);
}
