import type { NoteCanvas, NoteDocType } from './noteCanvas';

export type ArticleFieldType = 'text' | 'textarea' | 'number' | 'select' | 'itemlist';

/** Which randomizer reference bank an 'itemlist' field's dice button draws from -
 * useArticleRandomBankStore.ts fetches all of these and exposes a pickRandomFromBank(key)
 * helper, the itemized counterpart to useRandomizerBankStore's NPC-field pickers. */
export type ArticleRandomBankKey =
  | 'dungeonStatesOfRuin'
  | 'dungeonQuirks'
  | 'shopTypes'
  | 'settlementDefiningTraits'
  | 'settlementClaimsToFame'
  | 'settlementCalamities'
  | 'settlementLocalLeaders'
  | 'settlementEconomicSources'
  | 'settlementRumorsHooks';

export interface ArticleFieldDef {
  key: string;
  label: string;
  type: ArticleFieldType;
  placeholder?: string;
  options?: string[];
  /** 'itemlist' fields only - which bank ItemListField's dice button pulls from. */
  bankKey?: ArticleRandomBankKey;
  /** Render this field only when another field on the same article currently equals a given
   * value - e.g. Building's "Shop type" only makes sense when Type = "Shop". */
  showWhen?: { field: string; equals: string };
  /** Suppress this field entirely when the article is linked to one of these entity types -
   * e.g. Character's "Race / Species" duplicates the linked NPC's own Combat card, so it's
   * hidden rather than asked twice. See getVisibleSections. */
  hideWhenLinkedTo?: ArticleLinkedEntityType[];
}

export interface ArticleSectionDef {
  label: string;
  fields: ArticleFieldDef[];
}

/** The four groups the World Manager sidebar shows (People / Places / Factions / Codex) - the
 * one vocabulary for "where does this kind of article live". It used to declare People /
 * Places / Powers & Things / Story while the sidebar said People / Places / Factions / Codex,
 * so an article created as "Powers & Things > Item" turned up under "Codex" (F2.7). The
 * sidebar won: it is what the user navigates by, and WorldManagerPage now derives its
 * article-backed headings from getArticleTemplatesByGroup, so the two cannot drift again. */
export type ArticleGroup = 'People' | 'Places' | 'Factions' | 'Codex';

export type ArticleCategory =
  | 'character'
  | 'deity'
  | 'species'
  | 'settlement'
  | 'geography'
  | 'building'
  | 'country'
  | 'dungeon'
  | 'faction'
  | 'item'
  | 'material'
  | 'spell'
  | 'technology'
  | 'vehicle'
  | 'language'
  | 'tradition'
  | 'profession'
  | 'myth'
  | 'document'
  | 'plot'
  | 'event'
  | 'conflict';

export interface ArticleTemplate {
  category: ArticleCategory;
  label: string;
  group: ArticleGroup;
  /** Icon key resolved to a MUI icon component by ArticleTypePicker/ArticleCard - kept as a
   * plain string here so this file stays pure data (no JSX), same reasoning as every other
   * types/*.ts file in this codebase. */
  icon: string;
  sections: ArticleSectionDef[];
}

/** World Anvil-style article categories (22 of them, covering the useful part of the reference
 * screenshot's ~20 - "Organization" is Faction here, and Ethnicity folds into Species) - each
 * hand-tuned like FactionFormDialog's layout, just declared as data so ArticleForm can render
 * every category from one generic component instead of one bespoke dialog per type. Adding a
 * new category is a new entry here plus a body scaffold in articleBodyTemplates.ts, not new
 * code; `articles.category` is free TEXT server-side, so no migration either. */
export const ARTICLE_TEMPLATES: Record<ArticleCategory, ArticleTemplate> = {
  character: {
    category: 'character',
    label: 'Character',
    group: 'People',
    icon: 'Person',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'titleOrAliases', label: 'Title / Aliases', type: 'text', placeholder: 'The Blacksmith of Silverport' },
          { key: 'raceSpecies', label: 'Race / Species', type: 'text', placeholder: 'Human, Elf, Dragonborn…', hideWhenLinkedTo: ['npc'] },
          { key: 'age', label: 'Age', type: 'text', placeholder: '34' },
          { key: 'occupation', label: 'Occupation', type: 'text', placeholder: 'Blacksmith, Spymaster, Innkeeper…', hideWhenLinkedTo: ['npc'] },
          { key: 'alignment', label: 'Alignment', type: 'text', placeholder: 'Lawful Good', hideWhenLinkedTo: ['npc'] },
        ],
      },
      {
        label: 'Affiliation',
        fields: [
          { key: 'affiliation', label: 'Faction / Affiliation', type: 'text', placeholder: 'Silver Hand' },
          { key: 'location', label: 'Location', type: 'text', placeholder: 'Silverport' },
        ],
      },
      {
        label: 'Appearance & personality',
        fields: [
          {
            key: 'appearance',
            label: 'Appearance',
            type: 'textarea',
            placeholder: 'Tall, soot-stained apron, a burn scar down one forearm…',
            hideWhenLinkedTo: ['npc'],
          },
          {
            key: 'personality',
            label: 'Personality',
            type: 'textarea',
            placeholder: 'Gruff but fair, distrusts nobles…',
            hideWhenLinkedTo: ['npc'],
          },
        ],
      },
      {
        label: 'Background',
        fields: [
          {
            key: 'backstory',
            label: 'Backstory',
            type: 'textarea',
            placeholder: 'Where they came from, what shaped them…',
            hideWhenLinkedTo: ['npc'],
          },
        ],
      },
    ],
  },

  deity: {
    category: 'deity',
    label: 'Deity',
    group: 'People',
    icon: 'AutoAwesome',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'titles', label: 'Title(s)', type: 'text', placeholder: 'The Ever-Watchful, Lady of Tides' },
          { key: 'domains', label: 'Domain(s) / Portfolio', type: 'text', placeholder: 'Tempest, Nature' },
          { key: 'alignment', label: 'Alignment', type: 'text', placeholder: 'Chaotic Neutral' },
          { key: 'symbol', label: 'Symbol', type: 'text', placeholder: 'A silver wave over a crescent moon' },
        ],
      },
      {
        label: 'Worship',
        fields: [
          { key: 'worshippers', label: 'Worshippers', type: 'text', placeholder: 'Sailors, fisherfolk, coastal towns' },
          { key: 'homePlane', label: 'Home plane', type: 'text', placeholder: 'The Elemental Plane of Water' },
        ],
      },
    ],
  },

  settlement: {
    category: 'settlement',
    label: 'Settlement',
    group: 'Places',
    icon: 'LocationCity',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'settlementType', label: 'Settlement size / type', type: 'select', options: ['Hamlet', 'Village', 'Town', 'City', 'Metropolis'] },
          { key: 'population', label: 'Population', type: 'number', placeholder: '24000' },
          { key: 'inhabitantDemonym', label: 'Inhabitant demonym', type: 'text', placeholder: 'Silverportian' },
          { key: 'locationUnder', label: 'Location under', type: 'text', placeholder: 'The Sundered Coast' },
          { key: 'rulerOwner', label: 'Ruler / Owner', type: 'text', placeholder: 'The Silver Hand merchant guild' },
          { key: 'government', label: 'Government', type: 'text', placeholder: 'Merchant council' },
          { key: 'overallTone', label: 'Overall tone', type: 'text', placeholder: 'Welcoming, tense, prosperous…' },
        ],
      },
      {
        label: 'Economy & defense',
        fields: [
          { key: 'economicSources', label: 'Economic sources', type: 'itemlist', bankKey: 'settlementEconomicSources' },
          { key: 'currency', label: 'Currency', type: 'text', placeholder: 'Silver crowns' },
          { key: 'defenses', label: 'Defenses', type: 'text', placeholder: 'Sea wall, harbor chain' },
        ],
      },
      {
        label: 'Character',
        fields: [
          { key: 'definingTrait', label: 'Defining trait', type: 'itemlist', bankKey: 'settlementDefiningTraits' },
          { key: 'claimToFame', label: 'Claim to fame', type: 'itemlist', bankKey: 'settlementClaimsToFame' },
          { key: 'currentCalamity', label: 'Current calamity', type: 'itemlist', bankKey: 'settlementCalamities' },
          { key: 'localLeader', label: 'Local leader', type: 'itemlist', bankKey: 'settlementLocalLeaders' },
        ],
      },
      {
        label: 'Districts & notes',
        fields: [
          { key: 'districts', label: 'Districts', type: 'text', placeholder: 'The Docks, High Quarter, The Warrens' },
          { key: 'notablePeople', label: 'Noteworthy people', type: 'textarea', placeholder: 'Names and one-line hooks…' },
          { key: 'notablePlaces', label: 'Noteworthy places', type: 'textarea', placeholder: 'Names and one-line hooks…' },
          { key: 'priciestItemValue', label: 'GP value of the most expensive item for sale', type: 'text', placeholder: '500 gp' },
        ],
      },
      {
        label: 'Rumors & hooks',
        fields: [{ key: 'rumorsAndHooks', label: 'Rumors & hooks', type: 'itemlist', bankKey: 'settlementRumorsHooks' }],
      },
    ],
  },

  geography: {
    category: 'geography',
    label: 'Geography',
    group: 'Places',
    icon: 'Terrain',
    sections: [
      {
        label: 'Overview',
        fields: [
          {
            key: 'geographyType',
            label: 'Type',
            type: 'select',
            options: ['Mountain', 'Forest', 'River', 'Desert', 'Coast', 'Plains', 'Swamp', 'Other'],
          },
          { key: 'locationUnder', label: 'Location under', type: 'text', placeholder: 'The Sundered Coast' },
          { key: 'climate', label: 'Climate', type: 'text', placeholder: 'Temperate, foggy' },
        ],
      },
      {
        label: 'Inhabitants & features',
        fields: [
          { key: 'inhabitants', label: 'Inhabitants', type: 'text', placeholder: 'Merfolk, coastal raiders' },
          { key: 'notableFeatures', label: 'Notable features', type: 'textarea', placeholder: 'A sunken lighthouse, tidal caves…' },
        ],
      },
    ],
  },

  building: {
    category: 'building',
    label: 'Building',
    group: 'Places',
    icon: 'HomeWork',
    sections: [
      {
        label: 'Overview',
        fields: [
          {
            key: 'buildingType',
            label: 'Type',
            type: 'select',
            options: ['Shop', 'Tavern', 'Inn', 'Noble house', 'Noble mansion', 'Market', 'Landmark', 'Park', 'Hospital', 'Fire station', 'Guard post', 'Funeral house', 'Temple', 'Cathedral', 'Church', 'Barracks', 'Guildhall', 'Library', 'School', 'University', 'Theater', 'Bathhouse', 'Warehouse', 'Mill', 'Forge', 'Prison', 'Courthouse', 'Town hall', 'Embassy', 'Stables', 'Orphanage', 'Watchtower', 'Lighthouse', 'Monastery', 'Casino', 'Other'],
          },
          { key: 'locationUnder', label: 'Location under', type: 'text', placeholder: 'Silverport' },
          { key: 'country', label: 'Country', type: 'text', placeholder: 'The country containing this city' },
          { key: 'owner', label: 'Owner', type: 'text', placeholder: 'Grum the Fence' },
          { key: 'floors', label: 'Number of floors', type: 'number', placeholder: '2' },
          { key: 'scale', label: 'Scale', type: 'text', placeholder: 'Modest neighborhood building' },
          {
            key: 'shopType',
            label: 'Shop type',
            type: 'itemlist',
            bankKey: 'shopTypes',
            showWhen: { field: 'buildingType', equals: 'Shop' },
          },
        ],
      },
      {
        label: 'Purpose & features',
        fields: [
          { key: 'purpose', label: 'Purpose', type: 'text', placeholder: 'Fencing stolen goods behind a legitimate front' },
          { key: 'condition', label: 'Condition', type: 'text', placeholder: 'Weathered but sound' },
          { key: 'atmosphere', label: 'Atmosphere', type: 'text', placeholder: 'Warm and welcoming' },
          { key: 'secret', label: 'Secret', type: 'textarea', placeholder: 'What the establishment conceals…' },
          { key: 'notableFeatures', label: 'Notable features', type: 'textarea', placeholder: 'A hidden cellar, a trapdoor behind the bar…' },
        ],
      },
    ],
  },

  dungeon: {
    category: 'dungeon',
    label: 'Dungeon',
    group: 'Places',
    icon: 'Castle',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'locationUnder', label: 'Location under', type: 'text', placeholder: 'The Sundered Coast' },
          { key: 'country', label: 'Country', type: 'text', placeholder: 'The realm containing the dungeon' },
          { key: 'origin', label: 'Built / discovered by', type: 'text', placeholder: 'Dwarven miners, later abandoned' },
          { key: 'dungeonEnvironment', label: 'Environment', type: 'text', placeholder: 'Subterranean, urban, aquatic…' },
          { key: 'danger', label: 'Danger', type: 'text', placeholder: 'Moderate, deadly, mythic…' },
          { key: 'dungeonTheme', label: 'Theme', type: 'text', placeholder: 'Horror, mystery, war…' },
          { key: 'purpose', label: 'Purpose', type: 'text', placeholder: 'Treasure vault, tomb, stronghold…' },
        ],
      },
      {
        label: 'Condition & character',
        fields: [
          { key: 'statesOfRuin', label: 'State of ruin', type: 'itemlist', bankKey: 'dungeonStatesOfRuin' },
          { key: 'quirks', label: 'Quirks', type: 'itemlist', bankKey: 'dungeonQuirks' },
        ],
      },
      {
        label: 'Inhabitants & features',
        fields: [
          { key: 'treasure', label: 'Treasure', type: 'textarea', placeholder: 'The prize hidden within…' },
          { key: 'hook', label: 'Adventure hook', type: 'textarea', placeholder: 'Why adventurers enter now…' },
          { key: 'inhabitants', label: 'Inhabitants', type: 'text', placeholder: 'Kobolds, an ancient guardian construct…' },
          { key: 'notableFeatures', label: 'Notable features', type: 'textarea', placeholder: 'A flooded lower level, a collapsed stair…' },
        ],
      },
    ],
  },

  country: {
    category: 'country',
    label: 'Country',
    group: 'Places',
    icon: 'Public',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'government', label: 'Government', type: 'text', placeholder: 'Feudal monarchy' },
          { key: 'ruler', label: 'Ruler', type: 'text', placeholder: 'Queen Ashen Vale III' },
          { key: 'capital', label: 'Capital', type: 'text', placeholder: 'Silverport' },
          { key: 'population', label: 'Population', type: 'number', placeholder: '2400000' },
          { key: 'culture', label: 'Culture', type: 'text', placeholder: 'Cosmopolitan crossroads' },
        ],
      },
      {
        label: 'Territory & military',
        fields: [
          { key: 'territories', label: 'Territories / regions', type: 'text', placeholder: 'The Sundered Coast, the Ember Reaches' },
          { key: 'currency', label: 'Currency', type: 'text', placeholder: 'Silver crowns' },
          { key: 'militaryStrength', label: 'Military strength', type: 'text', placeholder: 'A standing navy, city militias' },
          { key: 'currentConflict', label: 'Current conflict', type: 'textarea', placeholder: 'The crisis shaping the realm now…' },
        ],
      },
    ],
  },

  faction: {
    category: 'faction',
    label: 'Faction',
    group: 'Factions',
    icon: 'Groups',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'factionType', label: 'Type', type: 'text', placeholder: 'Guild, Cult, Noble House…' },
          { key: 'governance', label: 'Governance', type: 'text', placeholder: 'Council of Nine' },
          { key: 'headquarters', label: 'Headquarters', type: 'text', placeholder: 'Silverport' },
        ],
      },
      {
        label: 'Details',
        fields: [
          { key: 'goals', label: 'Goals', type: 'textarea', placeholder: 'What this faction wants…' },
          { key: 'notableMembers', label: 'Notable members', type: 'textarea', placeholder: 'Leaders, rivals, notable agents…' },
        ],
      },
    ],
  },

  item: {
    category: 'item',
    label: 'Item',
    group: 'Codex',
    icon: 'Diamond',
    sections: [
      {
        label: 'Overview',
        fields: [
          {
            key: 'itemType',
            label: 'Item type',
            type: 'select',
            options: ['Weapon', 'Armor', 'Wondrous item', 'Potion', 'Scroll', 'Ring', 'Other'],
          },
          {
            key: 'rarity',
            label: 'Rarity',
            type: 'select',
            options: ['Common', 'Uncommon', 'Rare', 'Very rare', 'Legendary', 'Artifact'],
          },
          { key: 'attunement', label: 'Requires attunement', type: 'select', options: ['Yes', 'No'] },
        ],
      },
      {
        label: 'Ownership',
        fields: [
          { key: 'value', label: 'Value', type: 'text', placeholder: '500 gp' },
          { key: 'ownerOrLocation', label: 'Owner / Location', type: 'text', placeholder: 'Vault of Silverport' },
        ],
      },
    ],
  },

  spell: {
    category: 'spell',
    label: 'Spell',
    group: 'Codex',
    icon: 'AutoFixHigh',
    sections: [
      {
        label: 'Overview',
        fields: [
          {
            key: 'school',
            label: 'School',
            type: 'select',
            options: ['Abjuration', 'Conjuration', 'Divination', 'Enchantment', 'Evocation', 'Illusion', 'Necromancy', 'Transmutation'],
          },
          { key: 'level', label: 'Level', type: 'text', placeholder: 'Cantrip, 1st, 2nd…' },
          { key: 'castingTime', label: 'Casting time', type: 'text', placeholder: '1 action' },
          { key: 'range', label: 'Range', type: 'text', placeholder: '60 feet' },
        ],
      },
      {
        label: 'Effect',
        fields: [
          { key: 'components', label: 'Components', type: 'text', placeholder: 'V, S, M (a pinch of sulfur)' },
          { key: 'duration', label: 'Duration', type: 'text', placeholder: 'Instantaneous' },
          { key: 'effect', label: 'Effect', type: 'textarea', placeholder: 'What the spell actually does…' },
        ],
      },
    ],
  },

  plot: {
    category: 'plot',
    label: 'Plot',
    group: 'Codex',
    icon: 'Route',
    sections: [
      {
        label: 'Overview',
        fields: [{ key: 'status', label: 'Status', type: 'select', options: ['Planned', 'Active', 'Completed', 'Abandoned'] }],
      },
      {
        label: 'Premise & hooks',
        fields: [
          { key: 'premise', label: 'Premise', type: 'textarea', placeholder: "What's actually going on…" },
          { key: 'hooks', label: 'Hooks', type: 'textarea', placeholder: 'How the party gets pulled in…' },
        ],
      },
      {
        label: 'Stakes & involved',
        fields: [
          { key: 'stakes', label: 'Stakes', type: 'textarea', placeholder: 'What happens if the party fails…' },
          { key: 'involved', label: 'Involved NPCs / Factions / Locations', type: 'textarea' },
        ],
      },
    ],
  },

  event: {
    category: 'event',
    label: 'Event',
    group: 'Codex',
    icon: 'Event',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'dateOrEra', label: 'Date / Era', type: 'text', placeholder: 'Year 412, Age of Kings' },
          { key: 'location', label: 'Location', type: 'text', placeholder: 'Silverport' },
        ],
      },
      {
        label: 'Details',
        fields: [
          { key: 'participants', label: 'Participants', type: 'textarea' },
          { key: 'outcome', label: 'Outcome', type: 'textarea' },
        ],
      },
    ],
  },

  species: {
    category: 'species',
    label: 'Species / Ethnicity',
    group: 'People',
    icon: 'Diversity3',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'kind', label: 'Kind', type: 'select', options: ['Species', 'Subspecies', 'Ethnicity / Culture', 'Bloodline'] },
          { key: 'parentSpecies', label: 'Parent species', type: 'text', placeholder: 'Elf (for Sea Elves)' },
          { key: 'lifespan', label: 'Lifespan', type: 'text', placeholder: '~350 years' },
          { key: 'size', label: 'Typical size', type: 'text', placeholder: 'Medium, 5-6 ft' },
          { key: 'homeland', label: 'Homeland', type: 'text', placeholder: 'The Sundered Coast' },
          { key: 'languages', label: 'Languages', type: 'text', placeholder: 'Common, Elvish, Aquan' },
        ],
      },
      {
        label: 'Biology & society',
        fields: [
          { key: 'appearance', label: 'Appearance', type: 'textarea', placeholder: 'Build, coloring, distinguishing features…' },
          { key: 'traits', label: 'Notable traits', type: 'itemlist' },
          { key: 'society', label: 'Society & customs', type: 'textarea', placeholder: 'How they organize, what they value…' },
          { key: 'relations', label: 'Relations with others', type: 'textarea', placeholder: 'Old grudges, alliances, stereotypes…' },
        ],
      },
    ],
  },

  material: {
    category: 'material',
    label: 'Material / Resource',
    group: 'Codex',
    icon: 'Layers',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'materialType', label: 'Type', type: 'select', options: ['Metal', 'Gem / Mineral', 'Plant', 'Animal product', 'Magical substance', 'Fabric', 'Other'] },
          { key: 'rarity', label: 'Rarity', type: 'select', options: ['Common', 'Uncommon', 'Rare', 'Very rare', 'Legendary'] },
          { key: 'value', label: 'Value', type: 'text', placeholder: '50 gp per ingot' },
          { key: 'sources', label: 'Where it is found', type: 'text', placeholder: 'Deep veins under the Ember Reaches' },
        ],
      },
      {
        label: 'Properties & use',
        fields: [
          { key: 'properties', label: 'Properties', type: 'textarea', placeholder: 'Hardness, color, magical resonance…' },
          { key: 'uses', label: 'Uses', type: 'itemlist' },
          { key: 'tradeControl', label: 'Who controls the trade', type: 'text', placeholder: 'The Silver Hand' },
        ],
      },
    ],
  },

  technology: {
    category: 'technology',
    label: 'Technology / Invention',
    group: 'Codex',
    icon: 'PrecisionManufacturing',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'techType', label: 'Type', type: 'select', options: ['Mechanical', 'Arcane', 'Alchemical', 'Divine', 'Agricultural', 'Military', 'Other'] },
          { key: 'inventor', label: 'Inventor / Origin', type: 'text', placeholder: 'Gnomish tinkerers of Brassholm' },
          { key: 'dateOrEra', label: 'Invented', type: 'text', placeholder: 'Year 380' },
          { key: 'availability', label: 'Availability', type: 'select', options: ['Widespread', 'Regional', 'Rare', 'Secret', 'Lost'] },
        ],
      },
      {
        label: 'Function & impact',
        fields: [
          { key: 'function', label: 'How it works', type: 'textarea', placeholder: 'What it does and what powers it…' },
          { key: 'impact', label: 'Impact on society', type: 'textarea', placeholder: 'Who benefits, who it put out of work…' },
          { key: 'drawbacks', label: 'Drawbacks / dangers', type: 'textarea' },
        ],
      },
    ],
  },

  vehicle: {
    category: 'vehicle',
    label: 'Vehicle',
    group: 'Codex',
    icon: 'Sailing',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'vehicleType', label: 'Type', type: 'select', options: ['Ship', 'Airship', 'Wagon / Carriage', 'Mount', 'Submersible', 'Construct', 'Other'] },
          { key: 'owner', label: 'Owner / Captain', type: 'text', placeholder: 'Captain Thorne' },
          { key: 'crew', label: 'Crew', type: 'text', placeholder: '20 sailors' },
          { key: 'passengers', label: 'Passengers / cargo', type: 'text', placeholder: '40 passengers, 100 tons' },
          { key: 'speed', label: 'Speed', type: 'text', placeholder: '4 mph' },
        ],
      },
      {
        label: 'Details',
        fields: [
          { key: 'armament', label: 'Armament & defenses', type: 'text', placeholder: '2 ballistae, reinforced hull' },
          { key: 'notableFeatures', label: 'Notable features', type: 'textarea', placeholder: 'A figurehead that whispers, a hidden smuggling hold…' },
          { key: 'history', label: 'History', type: 'textarea' },
        ],
      },
    ],
  },

  language: {
    category: 'language',
    label: 'Language',
    group: 'Codex',
    icon: 'Translate',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'speakers', label: 'Spoken by', type: 'text', placeholder: 'Sea elves, coastal traders' },
          { key: 'script', label: 'Script', type: 'text', placeholder: 'Elvish runes' },
          { key: 'family', label: 'Language family', type: 'text', placeholder: 'Old Elvish' },
          { key: 'status', label: 'Status', type: 'select', options: ['Living', 'Trade tongue', 'Liturgical', 'Secret', 'Dead'] },
        ],
      },
      {
        label: 'Usage',
        fields: [
          { key: 'phrases', label: 'Common phrases', type: 'itemlist' },
          { key: 'naming', label: 'Naming conventions', type: 'textarea', placeholder: 'How names are built, sample names…' },
        ],
      },
    ],
  },

  tradition: {
    category: 'tradition',
    label: 'Tradition / Ritual',
    group: 'Codex',
    icon: 'Celebration',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'traditionType', label: 'Type', type: 'select', options: ['Festival', 'Rite of passage', 'Religious ritual', 'Custom', 'Taboo', 'Other'] },
          { key: 'observedBy', label: 'Observed by', type: 'text', placeholder: 'Every Silverport household' },
          { key: 'when', label: 'When', type: 'text', placeholder: 'The first new moon of spring' },
          { key: 'origin', label: 'Origin', type: 'text', placeholder: 'Thanksgiving after the Great Flood' },
        ],
      },
      {
        label: 'Practice',
        fields: [
          { key: 'steps', label: 'What happens', type: 'itemlist' },
          { key: 'meaning', label: 'Meaning', type: 'textarea', placeholder: 'What participants believe it accomplishes…' },
        ],
      },
    ],
  },

  profession: {
    category: 'profession',
    label: 'Profession / Title',
    group: 'Codex',
    icon: 'Work',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'professionType', label: 'Type', type: 'select', options: ['Trade', 'Title / Rank', 'Office', 'Religious', 'Military', 'Criminal', 'Other'] },
          { key: 'organization', label: 'Granted by / guild', type: 'text', placeholder: "The Shipwrights' Guild" },
          { key: 'pay', label: 'Typical income', type: 'text', placeholder: '2 gp a day' },
          { key: 'status', label: 'Social standing', type: 'text', placeholder: 'Respected, feared, invisible…' },
        ],
      },
      {
        label: 'Duties',
        fields: [
          { key: 'duties', label: 'Duties', type: 'itemlist' },
          { key: 'requirements', label: 'Requirements / training', type: 'textarea' },
          { key: 'notableHolders', label: 'Notable holders', type: 'textarea' },
        ],
      },
    ],
  },

  myth: {
    category: 'myth',
    label: 'Myth / Legend',
    group: 'Codex',
    icon: 'HistoryEdu',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'mythType', label: 'Type', type: 'select', options: ['Creation myth', 'Legend', 'Folk tale', 'Prophecy', 'Parable', 'Other'] },
          { key: 'toldBy', label: 'Told by', type: 'text', placeholder: 'Fisherfolk of the coast' },
          { key: 'dateOrEra', label: 'Set in', type: 'text', placeholder: 'Before the Sundering' },
          { key: 'truth', label: 'How true is it', type: 'select', options: ['True', 'Partly true', 'Distorted', 'False', 'Unknown'] },
        ],
      },
      {
        label: 'The story',
        fields: [
          { key: 'summary', label: 'Summary', type: 'textarea', placeholder: 'The tale as it is usually told…' },
          { key: 'figures', label: 'Key figures', type: 'textarea' },
          { key: 'variants', label: 'Variants', type: 'itemlist' },
        ],
      },
    ],
  },

  document: {
    category: 'document',
    label: 'Document / Text',
    group: 'Codex',
    icon: 'Article',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'documentType', label: 'Type', type: 'select', options: ['Book', 'Letter', 'Treaty', 'Map', 'Scroll', 'Inscription', 'Journal', 'Other'] },
          { key: 'author', label: 'Author', type: 'text', placeholder: 'High Warden Cael' },
          { key: 'language', label: 'Language', type: 'text', placeholder: 'Old Elvish' },
          { key: 'dateOrEra', label: 'Written', type: 'text', placeholder: 'Year 402' },
          { key: 'location', label: 'Current location', type: 'text', placeholder: 'The Concordat library' },
        ],
      },
      {
        label: 'Contents',
        fields: [
          { key: 'contents', label: 'Contents', type: 'textarea', placeholder: 'What it says - or the handout text itself…' },
          { key: 'significance', label: 'Significance', type: 'textarea' },
        ],
      },
    ],
  },

  conflict: {
    category: 'conflict',
    label: 'Conflict / War',
    group: 'Codex',
    icon: 'MilitaryTech',
    sections: [
      {
        label: 'Overview',
        fields: [
          { key: 'conflictType', label: 'Type', type: 'select', options: ['War', 'Battle', 'Rebellion', 'Feud', 'Cold war', 'Siege', 'Other'] },
          { key: 'status', label: 'Status', type: 'select', options: ['Brewing', 'Ongoing', 'Ceasefire', 'Ended'] },
          { key: 'dateOrEra', label: 'Date / Era', type: 'text', placeholder: 'Years 410-414' },
          { key: 'location', label: 'Theater', type: 'text', placeholder: 'The Ember Reaches' },
        ],
      },
      {
        label: 'Sides & outcome',
        fields: [
          { key: 'belligerents', label: 'Belligerents', type: 'itemlist' },
          { key: 'cause', label: 'Cause', type: 'textarea' },
          { key: 'casualties', label: 'Casualties / cost', type: 'text' },
          { key: 'outcome', label: 'Outcome', type: 'textarea' },
        ],
      },
    ],
  },
};

/** The template for a category, safe for ANY string (F2.5b). `articles.category` is free
 * text server-side, so an article can carry a category this client has never heard of - one
 * written by a newer client, the importer, or a direct DB edit - and a bare
 * ARTICLE_TEMPLATES[category] index then hands `undefined` to code that reads `.label` and
 * crashes the view. An unknown category renders as a plain Codex document labelled with its
 * own name; its stored category is left alone, so nothing is rewritten on save. */
export function articleTemplate(category: string): ArticleTemplate {
  const known = (ARTICLE_TEMPLATES as Record<string, ArticleTemplate | undefined>)[category];
  if (known) return known;
  const label = category ? category.charAt(0).toUpperCase() + category.slice(1) : 'Article';
  return { ...ARTICLE_TEMPLATES.document, category: category as ArticleCategory, label };
}

export const ARTICLE_GROUPS: ArticleGroup[] = ['People', 'Places', 'Factions', 'Codex'];

export function getArticleTemplatesByGroup(group: ArticleGroup): ArticleTemplate[] {
  return Object.values(ARTICLE_TEMPLATES).filter((t) => t.group === group);
}

/** Filters a template's sections down to the fields that don't duplicate the linked entity's
 * own card (see ArticleFieldDef.hideWhenLinkedTo) and drops any section left with zero
 * fields - the single source of truth for both the editor's "More options" and the
 * read/preview field-box grid, so a hidden-for-NPC field never surfaces in either place. */
export function getVisibleSections(
  template: ArticleTemplate,
  linkedEntityType: ArticleLinkedEntityType | null | undefined,
): ArticleSectionDef[] {
  return template.sections
    .map((section) => ({
      ...section,
      fields: section.fields.filter((field) => !linkedEntityType || !field.hideWhenLinkedTo?.includes(linkedEntityType)),
    }))
    .filter((section) => section.fields.length > 0);
}

/** Fallback cover image shown wherever an Article's cover displays (editor banner, preview,
 * read view) when no image has been uploaded - display-time only, never written into
 * coverImageSrc state/DB, so a real upload always overrides it. */
export const DEFAULT_ARTICLE_COVER_IMAGE =
  'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTGC3Va9SasoJKCZCo_rReOZ2f820xGsUUMjr9jiqBfHjZvMvP3Kzlvw-9m&s=10';

export type ArticleVisibility = 'gm' | 'player' | 'published';

export const ARTICLE_VISIBILITY_OPTIONS: { value: ArticleVisibility; label: string }[] = [
  { value: 'gm', label: 'GM only' },
  { value: 'player', label: 'Player-visible' },
  { value: 'published', label: 'Published' },
];

/** What kind of "real" (DB-backed) game entity an article can document - see issue 4a/4c/
 * 4f/4g/4h: creating (or editing) one of these can optionally spin off a linked Article. */
export type ArticleLinkedEntityType = 'npc' | 'creature' | 'spell' | 'item' | 'faction' | 'quest' | 'bastion';

export const LINKED_ENTITY_TYPE_LABEL: Record<ArticleLinkedEntityType, string> = {
  npc: 'NPC',
  creature: 'Creature',
  spell: 'Spell',
  item: 'Magic item',
  faction: 'Faction',
  quest: 'Quest',
  bastion: 'Bastion',
};

/** Which article template a newly-linked article defaults to for a given entity type -
 * NPCs/Creatures both read as a "Character" article, Spells/Items map 1:1, Quests read as
 * "Plot" (no dedicated Quest template) and Bastions read as "Building" (a stronghold). */
export function getArticleCategoryForLinkedEntityType(type: ArticleLinkedEntityType): ArticleCategory {
  if (type === 'npc' || type === 'creature') return 'character';
  if (type === 'quest') return 'plot';
  if (type === 'bastion') return 'building';
  return type;
}

/** What the 4 entity FormDialogs report back to their caller about the "also create a world
 * article" checkbox (issue 4c/4h/4g) - null when the checkbox was off, otherwise the new
 * article's id when "create it now" was checked so the caller can navigate straight into it
 * (a checked-but-"leave blank" article still gets created, it's just not navigated to). */
export type ArticleLinkOutcome = { createdArticleId: string } | null;

/** Shared by the 4 entity FormDialogs' "also create a world article" checkbox (issue 4c/4h)
 * and ArticleTypePicker's "create article for an existing item" flow (issue 4f) - one place
 * that knows what a freshly-linked, still-blank Article looks like. */
export function buildLinkedArticle(worldId: string, type: ArticleLinkedEntityType, entityId: string, entityName: string): Article {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    worldId,
    folderId: null,
    category: getArticleCategoryForLinkedEntityType(type),
    name: entityName,
    coverImageSrc: '',
    tags: [],
    visibility: 'gm',
    fieldValues: {},
    body: '',
    docType: 'text',
    canvas: null,
    linkedEntityType: type,
    linkedEntityId: entityId,
    createdAt: now,
    updatedAt: now,
  };
}

export interface Article {
  id: string;
  worldId: string;
  folderId: string | null;
  category: ArticleCategory;
  name: string;
  /** URL spelling (R8) - see routes/paths.ts. Undefined until the server has sent it. */
  slug?: string;
  coverImageSrc: string;
  tags: string[];
  visibility: ArticleVisibility;
  fieldValues: Record<string, string>;
  body: string;
  /** Which editor the article's content lives in - the same three kinds a campaign note has
   * (N12). 'text' is the TipTap `body`; a whiteboard or content tree keeps its content in
   * `canvas` and leaves `body` alone (a text article switched to a board keeps its prose, and
   * switching back shows it again). Template fields and the cover apply to all three. */
  docType: ArticleDocType;
  canvas: NoteCanvas | null;
  linkedEntityType: ArticleLinkedEntityType | null;
  linkedEntityId: string | null;
  createdAt: number;
  updatedAt: number;
}

export type ArticleDocType = NoteDocType;

/** Where docType/canvas are persisted: reserved keys inside `articles.field_values`, the JSONB
 * bag that already holds every template field. The articles table has no doc_type/canvas
 * columns (notes do), and the bag exists precisely so article shape can grow without a
 * migration. The double underscore keeps them clear of every template key (camelCase), and
 * adapters.ts lifts them out so nothing else ever sees them as fields. */
export const ARTICLE_DOC_TYPE_KEY = '__docType';
export const ARTICLE_CANVAS_KEY = '__canvas';

/** One thing whose body @-mentions an article - directly (a place mention) or through the
 * NPC / creature / spell / faction it documents. Served by GET /articles/{id}/backlinks. */
export interface ArticleBacklink {
  kind: 'article' | 'note' | 'chat';
  id: string;
  name: string;
  /** Article category, or a note's doc type. */
  category: string | null;
  /** Notes and chats only. */
  campaignId: string | null;
  snippet: string;
  /** Chats only: how many messages in the log mention it. */
  count: number | null;
  updatedAt: number;
}

export interface ArticleFolder {
  id: string;
  worldId: string;
  parentId: string | null;
  name: string;
}
