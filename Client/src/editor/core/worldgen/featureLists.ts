/** The closed vocabularies of features.ts, in a file with no imports (record.ts normalises with
 * them without pulling the engine in). */
export const ROCK_TYPES = ['basalt', 'volcanic', 'granite', 'sedimentary', 'limestone', 'metamorphic'] as const;
export const ORES = ['copper', 'gold', 'silver', 'iron', 'coal', 'salt', 'gems', 'tin', 'mithril', 'adamantine'] as const;
export const VOLCANO_KINDS = ['stratovolcano', 'shield', 'caldera', 'fissure', 'atoll'] as const;
export const VOLCANO_SETTINGS = ['arc', 'island-arc', 'hotspot', 'rift'] as const;
export const ACTIVITY_LIST = ['active', 'dormant', 'extinct'] as const;

export const ROCK_LABEL: Record<(typeof ROCK_TYPES)[number], string> = {
  basalt: 'Ocean basalt',
  volcanic: 'Volcanic',
  granite: 'Old granite shield',
  sedimentary: 'Sedimentary',
  limestone: 'Limestone',
  metamorphic: 'Metamorphic',
};
