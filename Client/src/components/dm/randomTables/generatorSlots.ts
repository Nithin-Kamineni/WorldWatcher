import * as generatorsApi from '../../../api/resources/generators';
import * as randomTablesApi from '../../../api/resources/randomTables';
import { apiGeneratorToGenerator, apiRandomTableToTable } from '../../../api/adapters';
import { useGeneratorStore } from '../../../store/useGeneratorStore';
import type { GeneratorComponent } from '../../../types/generator';
import type { RandomTable } from '../../../types/randomTable';

/** Finds a seeded generator by slug (first slug that exists wins) and returns its components
 * in roll order, or null when it is not installed. Goes to the API directly rather than through
 * useGeneratorStore.search, whose single shared result list the step-by-step wizards also
 * write - a quick roll must not reshuffle a wizard open in another pane. */
export async function loadGeneratorComponents(slugs: string[], q: string, campaignId?: string): Promise<GeneratorComponent[] | null> {
  try {
    const page = await generatorsApi.listGenerators({ q, campaign_id: campaignId, scope: 'own_or_global', limit: 100 });
    const generators = page.items.map(apiGeneratorToGenerator);
    const match = slugs.map((slug) => generators.find((g) => g.slug === slug)).find(Boolean);
    if (!match) return null;
    const detail = await useGeneratorStore.getState().fetchDetail(match.id);
    if (!detail) return null;
    return [...detail.components].sort((a, b) => a.sortOrder - b.sortOrder);
  } catch (err) {
    console.error('Failed to load generator', err);
    return null;
  }
}

/** Looks a random table up by exact name (case-insensitive), preferring this campaign's own
 * copy over the shared one. Used where a builder rolls well-known seeded tables that are not
 * wired into a generator ("Adventure Premises", "Plot Twists", ...). */
export async function findTableByName(name: string, campaignId?: string): Promise<RandomTable | null> {
  try {
    const page = await randomTablesApi.listRandomTables({ q: name, campaign_id: campaignId, scope: 'own_or_global', limit: 50 });
    const exact = page.items.map(apiRandomTableToTable).filter((t) => t.name.toLowerCase() === name.toLowerCase());
    return exact.find((t) => t.campaignId === campaignId) ?? exact[0] ?? null;
  } catch (err) {
    console.error(`Failed to look up table "${name}"`, err);
    return null;
  }
}
