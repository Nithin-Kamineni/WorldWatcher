import { useEffect, useState } from 'react';
import { ApiError } from '../api/client';
import * as creaturesApi from '../api/resources/creatures';
import * as spellsApi from '../api/resources/spells';
import * as itemsApi from '../api/resources/items';
import * as factionsApi from '../api/resources/factions';
import * as questsApi from '../api/resources/quests';
import * as bastionsApi from '../api/resources/bastions';
import type { ArticleLinkedEntityType } from '../types/article';

export type LinkedEntityStatus =
  | { state: 'none' }
  | { state: 'loading' }
  | { state: 'ok'; name: string }
  /** The entity is gone - deleted before the delete endpoints unlinked articles (F2.6). */
  | { state: 'missing' }
  /** Could not tell (network, server down) - treated as linked, never as missing. */
  | { state: 'unknown' };

const FETCHERS: Record<ArticleLinkedEntityType, (id: string) => Promise<{ name: string }>> = {
  npc: creaturesApi.getCreature,
  creature: creaturesApi.getCreature,
  spell: spellsApi.getSpell,
  item: itemsApi.getItem,
  faction: factionsApi.getFaction,
  quest: questsApi.getQuest,
  bastion: bastionsApi.getBastion,
};

/** Whether the entity an article documents still exists, and its current name. Fetched by id
 * rather than looked up in the campaign stores: a linked spell or magic item is usually a
 * global compendium row no store holds, and the article page does not know which campaign an
 * NPC belongs to. Only a 404 counts as missing, so a flaky connection never makes an article
 * look orphaned. */
export function useLinkedEntityStatus(type: ArticleLinkedEntityType | null, id: string | null): LinkedEntityStatus {
  const [status, setStatus] = useState<LinkedEntityStatus>({ state: 'none' });

  useEffect(() => {
    if (!type || !id || !FETCHERS[type]) {
      setStatus({ state: 'none' });
      return;
    }
    let cancelled = false;
    setStatus({ state: 'loading' });
    FETCHERS[type](id)
      .then((entity) => {
        if (!cancelled) setStatus({ state: 'ok', name: entity.name });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setStatus(err instanceof ApiError && err.status === 404 ? { state: 'missing' } : { state: 'unknown' });
      });
    return () => {
      cancelled = true;
    };
  }, [type, id]);

  return status;
}
