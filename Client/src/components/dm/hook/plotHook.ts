import { createObjective, type Quest } from '../../../types/quest';

/** The three seeded tables a plot hook is rolled from (seed_dm_toolkit_tables.py). */
export const PLOT_HOOK_SLOTS = [
  { key: 'premise', label: 'Premise', tableName: 'Adventure Premises' },
  { key: 'twist', label: 'Twist', tableName: 'Plot Twists' },
  { key: 'climax', label: 'Climax', tableName: 'Adventure Climaxes' },
] as const;

export type PlotHookValues = Partial<Record<(typeof PLOT_HOOK_SLOTS)[number]['key'] | 'title', string>>;

const TITLE_MAX = 60;

/** A quest title from a premise: the premise itself when short, otherwise cut at a word
 * boundary. The DM can retitle in the preview; this only has to beat "Untitled quest". */
export function plotHookTitle(premise: string | undefined): string {
  const text = (premise ?? '').trim().replace(/[.!?]+$/, '');
  if (!text) return 'Untitled quest';
  if (text.length <= TITLE_MAX) return text;
  const cut = text.slice(0, TITLE_MAX);
  const space = cut.lastIndexOf(' ');
  return `${(space > 20 ? cut.slice(0, space) : cut).trim()}…`;
}

/** A rolled hook as a quest: the premise is what the players are told, the climax is the
 * objective the adventure builds to, and the twist goes in the DM-only notes. */
export function plotHookToQuest(values: PlotHookValues, now = Date.now(), id: string = crypto.randomUUID()): Quest {
  const premise = values.premise?.trim() ?? '';
  const twist = values.twist?.trim() ?? '';
  const climax = values.climax?.trim() ?? '';
  return {
    id,
    name: values.title?.trim() || plotHookTitle(premise),
    description: premise,
    status: 'not_started',
    difficulty: '',
    location: '',
    npcs: [],
    relatedFactionIds: [],
    objectives: climax ? [createObjective(`Climax: ${climax}`)] : [],
    rewards: '',
    notes: twist ? `Twist (DM only): ${twist}` : '',
    createdAt: now,
    updatedAt: now,
  };
}
