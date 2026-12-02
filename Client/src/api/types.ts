/** TypeScript mirrors of the FastAPI backend's Pydantic Read schemas
 * (Server/app/schemas/*.py). Field names are snake_case to match the
 * JSON the API actually returns - src/api/adapters.ts converts these
 * into the app's own camelCase domain types (src/types/*.ts). */

export interface ApiSource {
  id: string;
  name: string;
  abbreviation: string;
  edition: string | null;
  source_type: string;
  publisher: string | null;
  publication_date: string | null;
  page: number | null;
  license: string | null;
  description: string | null;
  raw_data: unknown;
  created_at: string;
  updated_at: string;
}

export interface ApiAsset {
  id: string;
  filename: string;
  storage_path: string;
  asset_type: string;
  mime_type: string | null;
  width: number | null;
  height: number | null;
  file_size: number | null;
  sha256: string;
  source: string | null;
  source_path: string | null;
  raw_data: unknown;
  created_at: string;
  url: string | null;
}

export interface ApiRandomName {
  id: string;
  name: string;
  name_type: 'first' | 'last';
}

export interface ApiRandomProfession {
  id: string;
  name: string;
}

export interface ApiRandomMotivation {
  id: string;
  text: string;
}

export interface ApiRandomPitfall {
  id: string;
  text: string;
}

export interface ApiRandomAppearance {
  id: string;
  text: string;
}

export interface ApiRandomSecret {
  id: string;
  text: string;
}

export interface ApiRandomPersonality {
  id: string;
  text: string;
}

export interface ApiRandomRelationship {
  id: string;
  text: string;
}

export interface ApiRandomDungeonStateOfRuin {
  id: string;
  text: string;
}

export interface ApiRandomDungeonQuirk {
  id: string;
  text: string;
}

export interface ApiRandomShopType {
  id: string;
  text: string;
}

export interface ApiRandomTavernNamePart {
  id: string;
  text: string;
  part_type: 'first' | 'second';
}

export interface ApiRandomSettlementDefiningTrait {
  id: string;
  text: string;
}

export interface ApiRandomSettlementClaimToFame {
  id: string;
  text: string;
}

export interface ApiRandomSettlementCalamity {
  id: string;
  text: string;
}

export interface ApiRandomSettlementLocalLeader {
  id: string;
  text: string;
}

export interface ApiRandomSettlementEconomicSource {
  id: string;
  text: string;
}

export interface ApiRandomSettlementRumorHook {
  id: string;
  text: string;
}

export interface ApiSituationalTableEntry {
  roll: number;
  text: string;
}

export interface ApiSituationalTableColumn {
  key: string;
  label: string;
  dieSize: number;
  entries: ApiSituationalTableEntry[];
}

export interface ApiSituationalTable {
  id: string;
  name: string;
  theme: string;
  tags: string[];
  description: string;
  source: string;
  columns: ApiSituationalTableColumn[];
  created_at: string;
  updated_at: string;
}

export interface ApiCondition {
  id: string;
  source_id: string | null;
  name: string;
  condition_type: string | null;
  description: string | null;
  raw_data: unknown;
}

export interface ApiEffect {
  id: string;
  campaign_id: string | null;
  name: string;
  effect_type: string;
  condition_id: string | null;
  description: string | null;
  icon: string | null;
  mechanics: unknown;
  raw_data: unknown;
}

export interface ApiCreatureAction {
  id: string;
  creature_id: string;
  name: string;
  action_type: string;
  sort_order: number;
  description: string | null;
  attack_bonus: number | null;
  reach: number | null;
  range_normal: number | null;
  range_long: number | null;
  damage_formula: string | null;
  damage_type: string | null;
  save_ability: string | null;
  save_dc: number | null;
  recharge: string | null;
  uses_text: string | null;
  area: unknown;
  mechanics: unknown;
  raw_data: unknown;
}

export interface ApiCreature {
  id: string;
  source_id: string | null;
  campaign_id: string | null;
  category: 'monster' | 'npc';
  name: string;
  slug: string;
  edition: string | null;
  creature_type: string | null;
  creature_subtype: string | null;
  size: string | null;
  alignment: string | null;
  challenge_rating: number | null;
  challenge_rating_display: string | null;
  proficiency_bonus: number | null;
  armor_class: number | null;
  hit_points: number | null;
  hit_dice: string | null;
  strength: number | null;
  dexterity: number | null;
  constitution: number | null;
  intelligence: number | null;
  wisdom: number | null;
  charisma: number | null;
  skills: string | null;
  senses: string | null;
  passive_perception: number | null;
  languages: string | null;
  traits: string | null;
  description: string | null;
  relation: string | null;
  importance: string | null;
  profession: string | null;
  level: number | null;
  character_class: string | null;
  motivations: string | null;
  pitfalls: string | null;
  history: string | null;
  appearance: string | null;
  secrets: string | null;
  relationships: string | null;
  portrait_asset_id: string | null;
  token_asset_id: string | null;
  base_creature_id: string | null;
  is_custom_build: boolean;
  default_size: number;
  current_size: number;
  is_favorite: boolean;
  created_at: string;
  updated_at: string;
}

export interface ApiCreatureDetail extends ApiCreature {
  raw_data: unknown;
  actions: ApiCreatureAction[];
}

export interface ApiSpell {
  id: string;
  source_id: string | null;
  campaign_id: string | null;
  name: string;
  slug: string;
  edition: string | null;
  level: number;
  school: string | null;
  casting_time: string | null;
  range: string | null;
  duration: string | null;
  concentration: boolean;
  ritual: boolean;
  components_display: string | null;
  components: unknown;
  classes_display: string | null;
  classes: unknown;
  description: string | null;
  area: unknown;
  damage: unknown;
  saving_throw: unknown;
  effects: unknown;
  mechanics: unknown;
  image_asset_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiItem {
  id: string;
  source_id: string | null;
  campaign_id: string | null;
  name: string;
  slug: string;
  edition: string | null;
  item_type: string | null;
  rarity: string;
  requires_attunement: boolean;
  attunement_requirement: string | null;
  weight: number | null;
  cost: unknown;
  description: string | null;
  properties: unknown;
  effects: unknown;
  charges: unknown;
  image_asset_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiWorld {
  id: string;
  name: string;
  /** URL spelling (R8), unique within its scope. Absent from an older backend - fall back to id. */
  slug?: string | null;
  description: string | null;
  image_asset_id: string | null;
  /** Wide Home-page banner; image_asset_id is the small logo. */
  cover_image_asset_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiArticleFolder {
  id: string;
  world_id: string;
  parent_id: string | null;
  name: string;
  created_at: string;
  updated_at: string;
}

export interface ApiArticle {
  id: string;
  world_id: string;
  folder_id: string | null;
  category: string;
  name: string;
  /** URL spelling (R8), unique within its scope. Absent from an older backend - fall back to id. */
  slug?: string | null;
  cover_image_asset_id: string | null;
  tags: unknown;
  visibility: 'gm' | 'player' | 'published';
  field_values: unknown;
  body: string;
  linked_entity_type: string | null;
  linked_entity_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiArticleBacklink {
  kind: 'article' | 'note' | 'chat';
  id: string;
  name: string;
  category: string | null;
  campaign_id: string | null;
  snippet: string;
  count: number | null;
  updated_at: string;
}

export interface ApiArticleAttention {
  unreferenced: string[];
  dangling_links: string[];
}

export interface ApiNoteFolder {
  id: string;
  campaign_id: string;
  parent_id: string | null;
  name: string;
  is_default: boolean;
  default_kind: 'session' | 'narrative' | null;
  created_at: string;
  updated_at: string;
}

export interface ApiNote {
  id: string;
  campaign_id: string;
  folder_id: string | null;
  name: string;
  /** URL spelling (R8), unique within its scope. Absent from an older backend - fall back to id. */
  slug?: string | null;
  kind: 'session_prep' | 'narrative' | null;
  /** 'text' | 'whiteboard' | 'tree' - which editor the note opens in. Optional on the wire so
   * a response from a server that predates the canvas note types still parses. */
  doc_type?: string | null;
  body: string;
  /** The whiteboard/tree document (JSONB), shape-checked client-side by
   * types/noteCanvas.ts's normalizers rather than typed here. */
  canvas?: unknown;
  tags: unknown;
  created_at: string;
  updated_at: string;
}

export interface ApiChatMessage {
  id: string;
  text: string;
  createdAt: number;
  editedAt?: number;
}

export interface ApiItemUsage {
  id: string;
  /** One of the two: a campaign's row, or (no campaign - the atlas name generator) a world's. */
  campaign_id: string | null;
  world_id?: string | null;
  kind: string;
  item_id: string;
  rolls: number;
  opens: number;
  last_used_at: string;
}

export interface ApiSessionChat {
  id: string;
  campaign_id: string;
  note_id: string | null;
  name: string;
  /** URL spelling (R8), unique within its scope. Absent from an older backend - fall back to id. */
  slug?: string | null;
  messages: ApiChatMessage[];
  created_at: string;
  updated_at: string;
}

export interface ApiCampaign {
  id: string;
  world_id: string;
  name: string;
  /** URL spelling (R8), unique within its scope. Absent from an older backend - fall back to id. */
  slug?: string | null;
  description: string | null;
  image_asset_id: string | null;
  ruleset: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiCharacter {
  id: string;
  campaign_id: string;
  name: string;
  character_type: string;
  level: number | null;
  class_: string | null;
  subclass: string | null;
  species: string | null;
  background: string | null;
  current_hp: number | null;
  max_hp: number | null;
  temporary_hp: number;
  armor_class: number | null;
  strength: number | null;
  dexterity: number | null;
  constitution: number | null;
  intelligence: number | null;
  wisdom: number | null;
  charisma: number | null;
  skills: unknown;
  saving_throws: unknown;
  resources: unknown;
  equipment: unknown;
  features: unknown;
  notes: string | null;
  portrait_asset_id: string | null;
  token_asset_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiLocation {
  id: string;
  campaign_id: string;
  parent_location_id: string | null;
  name: string;
  location_type: string | null;
  description: string | null;
  notes: string | null;
  map_id: string | null;
  image_asset_id: string | null;
  raw_data: unknown;
  created_at: string;
  updated_at: string;
}

export interface ApiFaction {
  id: string;
  campaign_id: string;
  name: string;
  description: string | null;
  faction_type: string | null;
  goals: unknown;
  beliefs: unknown;
  resources: unknown;
  locations: unknown;
  members: unknown;
  notes: string | null;
  image_asset_id: string | null;
  governance: string | null;
  power: number;
  power_label: string | null;
  location_summary: string | null;
  military: number;
  naval: number;
  economy: number;
  reputation: number;
  influence: string;
  /** '#rrggbb' or null (Phase 8: a linked atlas territory's colour). */
  color?: string | null;
  raw_data: unknown;
  created_at: string;
  updated_at: string;
}

export type ApiFactionRelationType = 'ally' | 'trade' | 'peace' | 'neutral' | 'war' | 'enemy';

export interface ApiFactionRelation {
  id: string;
  campaign_id: string;
  faction_a_id: string;
  faction_b_id: string;
  relation_type: ApiFactionRelationType;
  strength: number;
  importance: string;
  treaties: unknown;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiRandomEncounterTable {
  id: string;
  campaign_id: string;
  name: string;
  die_expression: string;
  entries: unknown;
  created_at: string;
  updated_at: string;
}

export interface ApiQuest {
  id: string;
  campaign_id: string;
  name: string;
  description: string | null;
  status: string;
  quest_giver_character_id: string | null;
  quest_giver_creature_id: string | null;
  related_faction_ids: unknown;
  related_location_ids: unknown;
  objectives: unknown;
  rewards: { kind: string; description: string; quantity: number }[] | null;
  notes: string | null;
  raw_data: unknown;
  created_at: string;
  updated_at: string;
}

export interface ApiBastionFacility {
  id: string;
  source_id: string | null;
  name: string;
  slug: string;
  facility_type: string;
  space: unknown;
  prerequisite_level: number | null;
  hirelings: unknown;
  orders: unknown;
  description: string | null;
  image_asset_id: string | null;
  page: number | null;
  created_at: string;
  updated_at: string;
}

export interface ApiBastionFacilityInstance {
  id: string;
  bastion_id: string;
  facility_id: string | null;
  custom_name: string | null;
  status: string;
  defenders_assigned: number;
  pending_order: unknown;
  notes: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface ApiBastion {
  id: string;
  campaign_id: string;
  character_id: string | null;
  name: string;
  notes: string | null;
  treasury: number;
  raw_data: unknown;
  created_at: string;
  updated_at: string;
}

export interface ApiBastionDetail extends ApiBastion {
  facilities: ApiBastionFacilityInstance[];
}

export interface ApiMap {
  id: string;
  /** null = a shared library map (see /map-library). */
  campaign_id: string | null;
  location_id: string | null;
  name: string;
  /** URL spelling (R8), unique within its scope. Absent from an older backend - fall back to id. */
  slug?: string | null;
  description: string | null;
  map_kinds: string[];
  map_location_text: string | null;
  setting: string | null;
  activity: string | null;
  grid_enabled: boolean;
  grid_size: number;
  grid_color: string;
  grid_thickness: number;
  grid_type: string;
  primary_floor_id: string | null;
  settings: unknown;
  raw_data: unknown;
  /** "namespace:value" tags from the shared tag vocabulary. */
  tags?: string[];
  created_at: string;
  updated_at: string;
}

export interface ApiMapLibraryFloor {
  id: string;
  name: string;
  sort_order: number;
  background_asset_id: string;
  width: number | null;
  height: number | null;
}

export interface ApiMapLibraryItem extends ApiMap {
  floors: ApiMapLibraryFloor[];
}

/** PATCH /map-library/{id}. `tags` replaces the whole set. */
export interface ApiMapLibraryUpdate {
  name?: string;
  description?: string | null;
  tags?: string[];
}

export interface ApiMapLibrarySuggestion extends ApiMapLibraryItem {
  score: number;
  /** The map's tags that matched the encounter, "namespace:value". */
  matched: string[];
}

/** GET /map-library/suggest: what the encounter asked for, and the best library maps for it. */
export interface ApiMapLibrarySuggestions {
  encounter_id: string | null;
  encounter_name: string | null;
  wanted: string[];
  items: ApiMapLibrarySuggestion[];
}

export interface ApiMapTagFacet {
  tag: string;
  namespace: string;
  value: string;
  label: string;
  count: number;
}

export interface ApiMapFloor {
  id: string;
  map_id: string;
  name: string;
  sort_order: number;
  background_asset_id: string;
  width: number | null;
  height: number | null;
  flipped_horizontal: boolean;
  flipped_vertical: boolean;
  rotation: number;
  locked_encounter_id: string | null;
  walls: unknown;
  doors: unknown;
  lighting: unknown;
  terrain: unknown;
  raw_data: unknown;
  created_at: string;
  updated_at: string;
}

/** Response of POST /map-floors/{id}/detect-walls. `polylines` are flat
 * [x,y,x,y,...] runs in the background image's own pixel space. */
export interface ApiWallDetectResult {
  image_width: number;
  image_height: number;
  polylines: number[][];
}

export interface ApiTokenLibraryEntry {
  id: string;
  campaign_id: string | null;
  name: string;
  image_asset_id: string;
  is_favorite: boolean;
  default_size: number;
  current_size: number;
  raw_data: unknown;
  created_at: string;
  updated_at: string;
}

export interface ApiMapToken {
  id: string;
  map_floor_id: string;
  token_definition_id: string | null;
  creature_id: string | null;
  character_id: string | null;
  encounter_creature_id: string | null;
  name: string;
  image_asset_id: string | null;
  x: number;
  y: number;
  size: number;
  outline_color: string;
  current_hp: number | null;
  max_hp: number | null;
  concentrating: boolean;
  death_save_successes: number;
  death_save_failures: number;
  effects: string[];
  notes: string | null;
  raw_data: unknown;
  created_at: string;
  updated_at: string;
}

export interface ApiMapShape {
  id: string;
  map_floor_id: string;
  shape_type: string;
  x: number;
  y: number;
  radius: number | null;
  rotation: number;
  width: number | null;
  height: number | null;
  points: number[] | null;
  color: string;
  stroke_width: number | null;
  raw_data: unknown;
  created_at: string;
}

export interface ApiEncounterCreature {
  id: string;
  encounter_id: string;
  creature_id: string | null;
  custom_name: string | null;
  custom_image_asset_id: string | null;
  quantity: number;
  size_override: number | null;
  sort_order: number;
  role: string | null;
  notes: string | null;
  raw_data: unknown;
  quantity_formula?: string | null;
  /** joined from creatures at read time - null when creature_id didn't resolve */
  creature_name?: string | null;
  creature_type?: string | null;
  creature_cr?: string | null;
  token_asset_id?: string | null;
  portrait_asset_id?: string | null;
}

export interface ApiEncounterNpc {
  id: string;
  encounter_id: string;
  npc_id: string;
  attitude: string | null;
  agenda: string | null;
  secret: string | null;
  leverage: string | null;
  rp_cues: unknown;
  sort_order: number;
  /** joined from creatures at read time */
  npc_name?: string | null;
  token_asset_id?: string | null;
  portrait_asset_id?: string | null;
}

export interface ApiEncounterCombatBlock {
  encounter_id: string;
  shape: string | null;
  victory_condition: string | null;
  awareness: string | null;
  start_range: string | null;
  lighting: string | null;
  terrain_type: string | null;
  terrain_features: string[];
  morale: string | null;
  reinforcements: { mode: string; trigger: string; round: number | null; table_id: string | null } | null;
  dynamic_events: unknown[];
  difficulty_band: string | null;
  computed_xp: number | null;
  has_lair_or_legendary: boolean;
  aftermath: string[];
  scaling_notes: string | null;
  map_id: string | null;
  transition_encounter_id: string | null;
}

export interface ApiEncounterSocialBlock {
  encounter_id: string;
  shape: string | null;
  venue: string | null;
  tone: string | null;
  stakes: string | null;
  player_levers: string[];
  key_checks: unknown[];
  outcome_tiers: unknown;
  social_clock: unknown;
  gated_info: unknown[];
  complications: string[];
  escalation: string | null;
  transition_encounter_id: string | null;
}

export interface ApiEncounterExplorationBlock {
  encounter_id: string;
  shape: string | null;
  environment: string | null;
  terrain_difficulty: string | null;
  obstacle_type: string | null;
  trap: { name: string; trigger: string; detect_dc: number | null; disable_dc: number | null; effect: string; damage_formula: string; damage_type: string | null; condition_ids: string[] } | null;
  hazard: { name: string; save_ability: string | null; save_dc: number | null; effect: string; damage_formula: string; damage_type: string | null; condition_ids: string[] } | null;
  skill_challenge: { goal: string; successes_required: number; failures_allowed: number; skills: string[] } | null;
  puzzle: { premise: string; solution: string; hints: string[] } | null;
  sensory_clues: unknown[];
  points_of_interest: unknown[];
  navigation: { skill: string | null; dc: number | null; success: string; failure: string } | null;
  resource_cost: string[];
  verticality: boolean;
  complications: string[];
  transition_encounter_id: string | null;
  wandering_table_id: string | null;
}

export interface ApiEncounter {
  id: string;
  campaign_id: string | null;
  map_id: string | null;
  source_id: string | null;
  page: number | null;
  resolution_type: string;
  tables: unknown;
  name: string;
  description: string | null;
  challenge_rating_display: string | null;
  computed_adjusted_xp: number | null;
  computed_cr: string | null;
  difficulty: string | null;
  theme: string | null;
  encounter_type: string | null;
  possible_locations: string[] | null;
  environment: string | null;
  tags: string[];
  starting_positions: unknown;
  special_rules: unknown;
  notes: string | null;
  raw_data: unknown;
  primary_type: string | null;
  category_id: string | null;
  status: string;
  read_aloud: string | null;
  objective: string | null;
  party_level_min: number | null;
  party_level_max: number | null;
  party_size: number | null;
  scaling_notes: string | null;
  location_id: string | null;
  /** Task 11.2 - the composite-generator counterpart of the exploration block's
   * wandering_table_id. */
  generator_id: string | null;
  /** Task 11.1 - rows from encounter_rewards. item_id FKs a magic item for kind='item';
   * item_name/item_rarity are hydrated by the server from that row. */
  rewards: ApiEncounterReward[];
  created_at: string;
  updated_at: string;
  tag_ids: string[];
}

export interface ApiEncounterReward {
  kind: string;
  item_id: string | null;
  description: string;
  quantity: number;
  sort_order: number;
  item_name: string | null;
  item_rarity: string | null;
}

export interface ApiEncounterTableCreature {
  id: string;
  encounter_table_id: string;
  creature_id: string | null;
  creature_name_raw: string;
  quantity_formula: string;
  sort_order: number;
  /** joined from creatures at read time - null when creature_id didn't resolve */
  creature_name: string | null;
  creature_type: string | null;
  creature_cr?: string | null;
  token_asset_id?: string | null;
  portrait_asset_id?: string | null;
}

export interface ApiEncounterTable {
  id: string;
  encounter_id: string;
  dice_expression: string | null;
  min_level: number | null;
  max_level: number | null;
  min: number;
  max: number;
  result_text: string | null;
  sort_order: number;
  creatures: ApiEncounterTableCreature[];
}

export interface ApiEncounterDetail extends ApiEncounter {
  creatures: ApiEncounterCreature[];
  random_tables: ApiEncounterTable[];
  npcs: ApiEncounterNpc[];
  combat_block: ApiEncounterCombatBlock | null;
  social_block: ApiEncounterSocialBlock | null;
  exploration_block: ApiEncounterExplorationBlock | null;
}

// ---- Random Tables + Encounters overhaul: category / tag / table formats /
// random tables / generators (Server/app/schemas/random_tables.py) ----

export interface ApiCategory {
  id: string;
  slug: string;
  name: string;
  parent_id: string | null;
  is_system: boolean;
  icon: string | null;
  sort_order: number;
  created_at: string;
}

export interface ApiCategoryNode extends ApiCategory {
  children: ApiCategoryNode[];
}

export interface ApiTag {
  id: string;
  namespace: string;
  value: string;
  label: string;
  is_system: boolean;
}

export interface ApiTableFormat {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  tier: 'core' | 'advanced';
  is_system: boolean;
}

export interface ApiTableEntry {
  id: string;
  column_id: string;
  min: number | null;
  max: number | null;
  secondary_min: number | null;
  secondary_max: number | null;
  weight: number | null;
  kind: 'text' | 'encounter_ref' | 'table_ref' | 'creature_ref' | 'npc_ref' | 'item_ref';
  text: string | null;
  encounter_id: string | null;
  target_table_id: string | null;
  creature_id: string | null;
  npc_id: string | null;
  item_id: string | null;
  bundle: unknown;
  notes: string | null;
  sort_order: number;
  tag_ids: string[];
  ref_hydrated: { id: string; name: string; [key: string]: unknown } | null;
}

export interface ApiTableColumn {
  id: string;
  table_id: string;
  name: string;
  die_count: number;
  die_sides: number;
  die_modifier: number;
  sort_order: number;
  entries: ApiTableEntry[];
}

export interface ApiRandomTable {
  id: string;
  campaign_id: string | null;
  name: string;
  description: string | null;
  category_id: string | null;
  format_id: string;
  trigger_situation: string | null;
  image_url: string | null;
  combine_template: string | null;
  source_book: string | null;
  format_config: unknown;
  is_system: boolean;
  created_at: string;
  updated_at: string;
  tag_ids: string[];
}

export interface ApiRandomTableDetail extends ApiRandomTable {
  columns: ApiTableColumn[];
}

export interface ApiRolledDie {
  sides: number;
  result: number;
}

export interface ApiRollResultItem {
  column_name: string | null;
  dice: ApiRolledDie[];
  total: number;
  entry_id: string | null;
  tag_ids: string[];
  kind: string;
  text: string | null;
  resolved_text: string | null;
  ref_id: string | null;
  ref_hydrated: { id: string; name: string; [key: string]: unknown } | null;
  extra: Record<string, unknown>;
  nested: ApiRollResult | null;
}

export interface ApiRollResult {
  table_id: string;
  table_name: string;
  format_slug: string;
  items: ApiRollResultItem[];
  combined_text: string | null;
  gate_passed: boolean | null;
}

export interface ApiGeneratorParameter {
  key: string;
  label: string;
  type: string;
  allowed_tags: string[];
  required: boolean;
  default: string | null;
}

export interface ApiGeneratorComponent {
  id: string;
  generator_id: string;
  table_id: string;
  output_slot: string;
  filter_param_key: string | null;
  roll_count: number;
  optional: boolean;
  sort_order: number;
}

export interface ApiGenerator {
  id: string;
  campaign_id: string | null;
  slug: string;
  name: string;
  category_id: string | null;
  description: string | null;
  combine_template: string;
  parameters: ApiGeneratorParameter[];
  is_system: boolean;
  created_at: string;
  updated_at: string;
  tag_ids: string[];
}

export interface ApiGeneratorDetail extends ApiGenerator {
  components: ApiGeneratorComponent[];
}

export interface ApiGeneratorRollSlotResult {
  slot: string;
  table_id: string;
  table_name: string;
  result: ApiRollResultItem | null;
  skipped: boolean;
}

export interface ApiGeneratorRollResult {
  generator_id: string;
  slots: ApiGeneratorRollSlotResult[];
  combined_text: string;
}

export interface ApiCombatant {
  id: string;
  combat_id: string;
  map_token_id: string | null;
  creature_id: string | null;
  character_id: string | null;
  display_name: string;
  current_hp: number | null;
  temporary_hp: number;
  max_hp: number | null;
  initiative_base_roll: number | null;
  initiative_modifier: number;
  initiative: number | null;
  initiative_order: number | null;
  initiative_locked: boolean;
  is_current_turn: boolean;
  x: number | null;
  y: number | null;
  z: number | null;
  movement_used: number;
  conditions: unknown[];
  effects: unknown[];
  resources: unknown;
  concentration: unknown;
  death_save_successes: number;
  death_save_failures: number;
  action_used: boolean;
  bonus_action_used: boolean;
  reaction_used: boolean;
  visibility: unknown;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface ApiCombat {
  id: string;
  encounter_id: string | null;
  campaign_id: string;
  map_floor_id: string | null;
  name: string | null;
  round: number;
  current_turn: number | null;
  status: 'idle' | 'rolling' | 'active' | 'completed';
  events: unknown;
  started_at: string | null;
  ended_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiCombatDetail extends ApiCombat {
  combatants: ApiCombatant[];
}

/** One field that moved in a recorded edit. `kind` says which of the extra fields are
 * present: `delta` on prose, the two counts on a list. */
export interface ApiRevisionChange {
  field: string;
  label: string;
  kind: 'text' | 'long' | 'list' | 'value';
  before: string;
  after: string;
  delta: number | null;
  before_count: number | null;
  after_count: number | null;
}

export interface ApiEntityRevision {
  id: string;
  world_id: string;
  entity_type: 'article' | 'npc' | 'creature' | 'faction';
  entity_id: string;
  entity_name: string;
  action: 'create' | 'update' | 'delete' | 'restore';
  summary: string;
  changes: ApiRevisionChange[];
  created_at: string;
  can_restore: boolean;
}

export interface ApiRestoreResult {
  entity_type: string;
  entity_id: string;
  entity_name: string;
  recreated: boolean;
  revision: ApiEntityRevision | null;
}

export interface ApiRetentionPolicy {
  window_hours: number;
  min_rows: number;
}

// ---- External (Home dashboard widgets, via the server's /external proxy - HM7) ----

export interface ApiDockerHubRepo {
  namespace: string;
  repository: string;
  pull_count: number;
  star_count: number;
  last_updated: string | null;
}

export interface ApiGithubRelease {
  tag_name: string | null;
  name: string | null;
  published_at: string | null;
  download_count: number;
}

export interface ApiGithubRepo {
  full_name: string;
  html_url: string | null;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  pushed_at: string | null;
  default_branch: string | null;
  /** null when the repo has published no release - see `latest_tag`. */
  release: ApiGithubRelease | null;
  /** The newest tag, filled only when there is no release. */
  latest_tag: string | null;
  /** The release lookup itself failed (not just "none yet"). */
  release_error: boolean;
}

/** GET/PUT /articles/{id}/stock - one item a shop article sells. The item_* fields are joined
 * from the item compendium at read time; the row itself only references the item. */
export interface ApiArticleStockItem {
  id: string;
  article_id: string;
  item_id: string;
  quantity: number;
  price_gp: number | null;
  sort_order: number;
  item_name: string;
  item_rarity: string;
  item_type: string | null;
}

/** GET /slugs/resolve (R8) - one URL's segments turned back into ids. Each level is null
 * when it was not asked for or not found in the scope above it. */
export interface ApiSlugRef {
  id: string;
  slug: string | null;
}
export interface ApiSlugResolution {
  world: ApiSlugRef | null;
  campaign: ApiSlugRef | null;
  map: ApiSlugRef | null;
  note: ApiSlugRef | null;
  chat: ApiSlugRef | null;
  article: ApiSlugRef | null;
  project?: ApiSlugRef | null;
}

// ---- Map editor projects (Plan/phase1-api-contract.md) ----

export interface ApiMapProjectSummary {
  id: string;
  world_id: string;
  campaign_id: string | null;
  parent_project_id: string | null;
  mode: 'atlas' | 'battlemap';
  name: string;
  slug: string | null;
  width: number;
  height: number;
  thumbnail_asset_id: string | null;
  rendered_asset_id: string | null;
  /** Phase 8: the render without GM-only layers. */
  player_asset_id?: string | null;
  linked_map_id: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
}

// ---- Atlas (map editor Phase 8, Server routers/atlas.py) ----

export type ApiPinEntityType = 'article' | 'npc' | 'faction' | 'quest' | 'map' | 'note' | 'project';

export interface ApiResolvedLink {
  type: ApiPinEntityType;
  id: string;
  missing: boolean;
  name: string | null;
  campaign_id?: string | null;
  campaign_name?: string | null;
  subtitle?: string | null;
  image_asset_id?: string | null;
  excerpt?: string | null;
  colour?: string | null;
  player_visible: boolean;
  slug?: string | null;
  facts?: Array<{ label: string; value: string }> | null;
}

export interface ApiEntitySearchHit {
  type: ApiPinEntityType;
  id: string;
  name: string;
  subtitle: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
}

export interface ApiAtlasProjectCard {
  id: string;
  world_id: string;
  parent_project_id: string | null;
  name: string;
  slug: string | null;
  width: number;
  height: number;
  thumbnail_asset_id: string | null;
  rendered_asset_id: string | null;
  player_asset_id: string | null;
  updated_at: string;
  child_count: number;
  /** Detail maps: the crop rect in the parent's canvas px (ED8 viewer outline). */
  parent_rect?: { x: number; y: number; width: number; height: number } | null;
  /** Plan 12 S5: a globe child's frame (document.parent.frame), for its true outline. */
  parent_frame?: Record<string, unknown> | null;
  /** UI7: the GM render's published revision (null = never) and whether the map was saved since. */
  published_revision?: number | null;
  edited_since_publish?: boolean;
}

export interface ApiAtlasOverview {
  world_id: string;
  explicit_hero_id: string | null;
  hero_id: string | null;
  maps: ApiAtlasProjectCard[];
}

export interface ApiBreadcrumbItem {
  id: string;
  name: string;
  slug: string | null;
}

export interface ApiAtlasView {
  id: string;
  world_id: string;
  parent_project_id: string | null;
  name: string;
  slug: string | null;
  width: number;
  height: number;
  revision: number;
  rendered_asset_id: string | null;
  player_asset_id: string | null;
  canvas: unknown;
  layers: unknown[];
  pins: unknown[];
  regions: unknown[];
  parent: unknown;
  /** Phase 8 publish (services/map_publish.py): the revision the shown render was published at
   * (null = never) and whether the map was edited since. */
  published_revision?: number | null;
  edited_since_publish?: boolean;
  /** Plan/10 GLB3: 'equirect' = a 2:1 globe map. */
  projection?: 'flat' | 'equirect';
  /** Plan/10 GLB2: API-relative path of the 1:16 Unexplored mask PNG, or null. */
  unexplored_mask_url?: string | null;
  /** Plan/10 GLB-S3: the blackout's share of the map's area (0..1) + style; null = no layer. */
  unexplored?: ApiUnexploredInfo | null;
  /** Plan 12 S9 (F18): API-relative path of the 1:16 open-sea PNG (255 = sea), or null = no land layer. */
  water_mask_url?: string | null;
}

/** Plan 12 S9 (F14): `GET /atlas/worlds/{id}/places`. */
export interface ApiAtlasPlaceHit {
  kind: 'map' | 'pin' | 'label' | 'territory';
  id: string;
  name: string;
  subtitle: string;
  project_id: string;
  x: number | null;
  y: number | null;
  chain: Array<{ id: string; name: string }>;
}

export interface ApiUnexploredInfo {
  fraction: number;
  style: 'parchment' | 'black' | 'mist';
}

/** Plan/10 GLB-S3, GM only (`/atlas/projects/{id}/unexplored/summary`): what THE player filter
 * hides under the blackout, counted server-side. */
export interface ApiUnexploredSummary {
  unexplored: ApiUnexploredInfo | null;
  hidden: { pins: number; labels: number; territories: number; detail_maps: number };
}

export interface ApiPlayerProject {
  id: string;
  world_id: string;
  name: string;
  slug: string | null;
  width: number;
  height: number;
  player_asset_id: string | null;
  revision: number;
  document: unknown;
}

export interface ApiMapProject extends ApiMapProjectSummary {
  document: unknown;
  tile_hashes: string[];
}

export interface ApiExportJob {
  id: string;
  kind: string;
  status: 'receiving' | 'encoding' | 'pyramid' | 'done' | 'failed' | 'cancelled';
  progress: number;
  message: string | null;
  /** `timings_ms`: the backend's stages (write, convert, png, pyramid, total) - perf reporting only. */
  result: { asset_id: string; width: number; height: number; pyramid_levels: number; timings_ms?: Record<string, number> } | null;
}

/** `/editor-assets` (Phase 4 stamp catalogue). URLs are relative to the API root. */
export type ApiEditorAssetImage =
  | { kind: 'atlas'; url: string; page_width: number; page_height: number; x: number; y: number; w: number; h: number; trim_x: number; trim_y: number }
  | { kind: 'single'; url: string };

export interface ApiEditorAsset {
  id: string;
  source: string;
  kind: string;
  pack: string | null;
  set_name: string | null;
  atlas_set: string | null;
  category: string | null;
  name: string;
  tags: string[];
  width: number;
  height: number;
  anchor_x: number;
  anchor_y: number;
  default_scale: number;
  paintable: boolean;
  custom_colours: number;
  draw_mode: string | null;
  radius: number | null;
  is_favorite: boolean;
  asset_id: string;
  colour_mask_asset_id: string | null;
  image: ApiEditorAssetImage;
  /** 'self': the sprite itself carries the R/G/B custom-colour keys (mask == image). */
  mask: ApiEditorAssetImage | null;
  mask_source: 'self' | 'asset' | null;
  thumb_url: string;
  /** Phase 9: licence credit (CC BY icons) and custom brush tip settings. */
  credit?: string | null;
  brush?: { spacing: number; scatter: number; rotationJitter: number } | null;
  /** Plan/09: art style id, the art's px per grid square, footprint like "2x1". */
  style?: string | null;
  px_per_square?: number | null;
  footprint?: string | null;
  /** Plan/11 UI5: a deleted upload still placed on a map (kept so the map keeps drawing it). */
  deleted?: boolean;
}

/** DELETE /editor-assets/{id} (Plan/11 UI5): 'soft' when a map, snapshot or template still uses
 * the upload - hidden from the browser, but kept so those maps keep drawing it. */
export interface ApiEditorAssetDeleteResult {
  id: string;
  mode: 'hard' | 'soft';
  used_by: number;
}

/** POST /editor-assets/upload-pack (Plan/11 UI5): a .zip unpacked server-side. */
export interface ApiPackUploadResult {
  pack: string;
  items: ApiEditorAsset[];
  skipped: string[];
  failed: Array<{ path: string; detail: string }>;
}

export interface ApiFacetCount {
  value: string;
  count: number;
}

/** `GET /editor-assets/facets` (Plan/09 §5.6): each group counted ignoring its own filter;
 * `sources` are source kinds. */
export interface ApiEditorAssetFacets {
  total: number;
  sources: ApiFacetCount[];
  categories: ApiFacetCount[];
  packs: ApiFacetCount[];
  styles?: ApiFacetCount[];
  sets?: ApiFacetCount[];
  tags?: ApiFacetCount[];
}

export interface ApiEditorAssetPage {
  items: ApiEditorAsset[];
  total: number;
  limit: number;
  offset: number;
}

export interface ApiPackRescanResult {
  ok: boolean;
  root: string | null;
  packs: Array<{ name: string; source: string; origin: 'folder' | 'zip'; rows: number; skipped: number; problems: number }>;
  inserted: number;
  updated: number;
  unchanged: number;
  pruned: number;
  skipped: number;
  problems: string[];
  log: string;
}

// ---------------------------------------------------------------------------------------------
// Plan 12 S10 "At the table" (routers: worlds calendar, campaigns table-state, atlas terrain).
// `calendar` / `state` are opaque JSON here - utils/worldCalendar.ts `normalizeCalendar` and
// utils/tableState.ts `normalizeTableState` turn them into domain shapes (types/tableTop.ts).

export interface ApiWorldCalendar {
  world_id: string;
  calendar: Record<string, unknown> | null;
}

export interface ApiTableState {
  campaign_id: string;
  world_id: string;
  state: Record<string, unknown> | null;
  updated_at: string | null;
}

export interface ApiWorldTableState {
  campaign_id: string;
  campaign_name: string;
  state: Record<string, unknown> | null;
}

/** GET /atlas/projects/{id}/terrain - decoded by utils/travel.ts `decodeTerrain`. */
export interface ApiTerrainGrid {
  project_id: string;
  width: number;
  height: number;
  cell_px: number;
  /** base64, width*height bytes (TERRAIN_CLASSES index). */
  classes: string;
  /** base64, width*height bytes (0..255 of peak_m). */
  elevation: string;
  peak_m: number;
  roads: number[][];
  towns: Array<{ x: number; y: number; tier: number }>;
  km_per_px: number | null;
  lat_top: number | null;
  lat_bottom: number | null;
  world: { temperature: number; rainfall: number } | null;
}
