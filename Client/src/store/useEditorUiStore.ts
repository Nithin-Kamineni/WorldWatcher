import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  PROFILES,
  preferredRenderer,
  type BenchmarkResult,
  type HardwareFacts,
  type ProfileId,
  type ProfileSpec,
  type RendererPreference,
} from '../engine/hardware';
import { sanitizeKeymap, type KeymapOverrides } from '../editor/core/keymap/keymap';
import { pruneCommandKeys, sanitizeCommandKeys, type CommandKey, type CommandKeys } from '../editor/core/keymap/bindings';

/** Per-PC preferences for the map editor and the GPU play map (Plan/04 §2.1, Plan/06 §4):
 * whether the DM let us use the graphics card, which performance profile is in force, and the
 * Settings > Performance switches. Per browser, not per world - they describe this machine.
 *
 * Consent has two lifetimes. "Remember on this PC" persists it; otherwise it lasts for this
 * tab only and the dialog asks again next time, which is what an unticked box promises. */

/** 'allowed' = use the GPU with the chosen profile; 'basic' = declined: WebGL2, Low profile. */
export type HardwareConsent = 'allowed' | 'basic';

/** Plan/11 UI2's inspector tabs. Declared HERE, above the store: `persist` rehydrates while this
 * module is still evaluating, so `merge` -> `sanitizeInspectorUi` runs before anything written
 * further down exists. A `const` down there is in the temporal dead zone at that moment, and the
 * ReferenceError it throws loses the WHOLE persisted record - consent included, which puts the
 * hardware dialog back in front of a returning DM. (Function declarations are hoisted, which is
 * why `sanitizePhase9Ui` can live at the bottom.) */
export type InspectorTab = 'tool' | 'layers' | 'style';
const INSPECTOR_TABS: readonly InspectorTab[] = ['tool', 'layers', 'style'];

/** Plan/11 UI8 (D15): where the map chat docks. 'panel' = a fourth inspector tab (default),
 * 'column' = its own column beside the map, 'full' = the chat fills the left, the map the right.
 * Declared up here for the same temporal-dead-zone reason as INSPECTOR_TABS. */
/** F9: the legend card lists what is on screen, or the whole map. */
export type LegendScope = 'screen' | 'map';

export type ChatLayout = 'panel' | 'column' | 'full';
export const CHAT_LAYOUTS: readonly ChatLayout[] = ['panel', 'column', 'full'];
/** The inspector's width while the chat is a tab in it, in design px (through `su`). */
export const CHAT_PANEL_WIDTH_DEFAULT = 420;
export const CHAT_PANEL_WIDTH_MIN = 360;
export const CHAT_PANEL_WIDTH_MAX = 560;

interface EditorUiState {
  rememberedConsent: HardwareConsent | null;
  sessionConsent: HardwareConsent | null;
  /** The DM's pick; null = follow the recommendation. */
  profileOverride: ProfileId | null;
  forceWebGL2: boolean;
  showHud: boolean;
  /** Last detection + benchmark, so the dialog and Settings don't re-run them on every visit. */
  facts: HardwareFacts | null;
  bench: BenchmarkResult | null;
  recommended: ProfileId | null;
  recommendedReasons: string[];
  /** Remembered per-tool options (Plan/06 U5): brush size, hardness, strength by tool id. */
  toolOptions: Record<string, StoredToolOptions>;
  lastToolId: string | null;
  /** Tab hides the side panels (Plan/06 §1). */
  panelsHidden: boolean;
  /** Phase 9: the minimap in the editor's bottom-right corner (View menu / minimap.set). */
  minimapVisible: boolean;
  /** F9: the automatic legend card (bottom-right column, above the minimap). Off by default -
   * calm chrome; the view cluster's Legend button / View menu / `legend.show` turn it on. */
  legendVisible: boolean;
  /** F9: what the legend lists - what is on screen, or the whole map. */
  legendScope: LegendScope;
  setLegendVisible: (visible: boolean) => void;
  setLegendScope: (scope: LegendScope) => void;
  /** Plan/11 §3.7 (Session 10): publish an atlas map to the Atlas when the DM leaves the editor
   * (Back, a link, closing the tab). On by default - that was the only behaviour before the
   * switch existed. Off = leaving never renders; the Publish button still does. Persisted. */
  publishOnLeave: boolean;
  setPublishOnLeave: (on: boolean) => void;
  /** Phase 9 (P1): the user's hotkey overrides, binding id -> 'atlas' | 'battlemap' | 'both' -> key
   * (editor/core/keymap). Read through `useEditorKeymap`, never directly. */
  keymap: KeymapOverrides;
  /** Phase 9: the editor tour ran (or was skipped) once on this PC. */
  editorTourSeen: boolean;
  /** Phase 9 (ED6a 5): the label preset new labels use, per map mode (a preset id). */
  labelPresetByMode: Partial<Record<'atlas' | 'battlemap', string>>;
  /** Phase 9 (ED6a 5): the cartography / box tools' remembered choices - only the string fields
   * (texture, font, compass, style), never sizes, which are relative to each map. */
  overlayTemplates: Record<string, Record<string, string>>;
  /** Phase 9: palette entries run most recently (ids), newest first. */
  recentPaletteCommands: string[];
  /** Plan/11 UI2: the inspector's tab, per map mode (Tool / Layers / Style). */
  inspectorTabByMode: Partial<Record<'atlas' | 'battlemap', InspectorTab>>;
  /** Plan/11 UI2: whether a tool's "More ▸" disclosure is open, by tool id (remembered per tool). */
  toolMoreOpen: Record<string, boolean>;
  /** Plan/11 UI2: the open Style accordion (one at a time), or null for none. */
  styleSection: string | null;
  /** Plan/11 UI6 (ED9a 2): what each key assigned to a palette command runs - `cmd.<name>` ->
   * command + frozen args. The KEY itself lives in `keymap` like any remap; an entry whose
   * binding has no key any more is pruned on every keymap write. */
  commandKeys: CommandKeys;
  /** Plan/11 UI8: the map chat's layout (persisted) and, in the panel layout, the inspector's
   * width while it holds the chat (design px, 360-560; persisted). */
  chatLayout: ChatLayout;
  chatPanelWidth: number;
  /** Plan/11 UI9 (Settings › Map chat): the model Claude Code uses for the map chat, or null for
   * Claude Code's own default (persisted). */
  chatModel: string | null;
  setChatModel: (model: string | null) => void;
  /** Plan 12 S1 (NM2): the map chat's Protect land switch, per map project (persisted). A map
   * with no entry uses the default: ON once it has land (components/editor/chat/chatProtect.ts). */
  chatProtectLand: Record<string, boolean>;
  setChatProtectLand: (projectId: string, on: boolean) => void;
  /** Session only (never persisted - a map never opens with the chat already mounted): whether
   * the dock is open, whether the inspector shows its Chat tab (the other tabs stay reachable
   * while the chat is open), and the layout Esc returns to from full screen. */
  chatOpen: boolean;
  chatTabSelected: boolean;
  chatPrevLayout: ChatLayout;
  setChatOpen: (open: boolean) => void;
  setChatLayout: (layout: ChatLayout) => void;
  setChatTabSelected: (selected: boolean) => void;
  setChatPanelWidth: (width: number) => void;
  /** Assign: the command entry and the keymap that binds it, in ONE write. */
  setCommandKey: (id: string, entry: CommandKey, keymap: KeymapOverrides) => void;
  setInspectorTab: (mode: 'atlas' | 'battlemap', tab: InspectorTab) => void;
  setToolMoreOpen: (toolId: string, open: boolean) => void;
  setStyleSection: (section: string | null) => void;
  setKeymap: (keymap: KeymapOverrides) => void;
  setEditorTourSeen: (seen: boolean) => void;
  setLabelPreset: (mode: 'atlas' | 'battlemap', presetId: string | null) => void;
  setOverlayTemplate: (kind: string, fields: Record<string, string>) => void;
  setRecentPaletteCommands: (ids: string[]) => void;
  setToolOptions: (toolId: string, values: StoredToolOptions) => void;
  setLastToolId: (id: string) => void;
  setPanelsHidden: (hidden: boolean) => void;
  setMinimapVisible: (visible: boolean) => void;
  setConsent: (consent: HardwareConsent, remember: boolean) => void;
  resetConsent: () => void;
  setProfileOverride: (id: ProfileId | null) => void;
  setForceWebGL2: (on: boolean) => void;
  setShowHud: (on: boolean) => void;
  setDetection: (facts: HardwareFacts, bench: BenchmarkResult | null, recommended: ProfileId, reasons: string[]) => void;
}

export const useEditorUiStore = create<EditorUiState>()(
  persist(
    (set) => ({
      rememberedConsent: null,
      sessionConsent: null,
      profileOverride: null,
      forceWebGL2: false,
      showHud: false,
      facts: null,
      bench: null,
      recommended: null,
      recommendedReasons: [],
      toolOptions: {},
      lastToolId: null,
      panelsHidden: false,
      minimapVisible: true,
      legendVisible: false,
      legendScope: 'screen',
      setLegendVisible: (visible) => set({ legendVisible: visible }),
      setLegendScope: (scope) => set({ legendScope: scope }),
      publishOnLeave: true,
      setPublishOnLeave: (on) => set({ publishOnLeave: on }),
      keymap: {},
      editorTourSeen: false,
      labelPresetByMode: {},
      overlayTemplates: {},
      recentPaletteCommands: [],
      inspectorTabByMode: {},
      toolMoreOpen: {},
      styleSection: null,
      commandKeys: {},
      chatLayout: 'panel',
      chatPanelWidth: CHAT_PANEL_WIDTH_DEFAULT,
      chatModel: null,
      setChatModel: (model) => set({ chatModel: sanitizeChatModel(model) }),
      chatProtectLand: {},
      setChatProtectLand: (projectId, on) => set((s) => ({ chatProtectLand: { ...s.chatProtectLand, [projectId]: on } })),
      chatOpen: false,
      chatTabSelected: false,
      chatPrevLayout: 'panel',
      // Opening selects the Chat tab (panel layout); closing just unmounts it, so the inspector
      // falls back to the tab that was open before - that one was never changed.
      setChatOpen: (open) => set({ chatOpen: open, chatTabSelected: open }),
      setChatLayout: (layout) =>
        set((s) => ({
          chatLayout: layout,
          chatOpen: true,
          chatTabSelected: true,
          chatPrevLayout: layout === 'full' ? (s.chatLayout === 'full' ? s.chatPrevLayout : s.chatLayout) : layout,
        })),
      setChatTabSelected: (selected) => set({ chatTabSelected: selected }),
      setChatPanelWidth: (width) => set({ chatPanelWidth: clampChatWidth(width) }),
      setCommandKey: (id, entry, keymap) => set((s) => ({ keymap, commandKeys: pruneCommandKeys({ ...s.commandKeys, [id]: entry }, keymap) })),
      setInspectorTab: (mode, tab) => set((s) => ({ inspectorTabByMode: { ...s.inspectorTabByMode, [mode]: tab } })),
      setToolMoreOpen: (toolId, open) => set((s) => ({ toolMoreOpen: { ...s.toolMoreOpen, [toolId]: open } })),
      setStyleSection: (section) => set({ styleSection: section }),
      setKeymap: (keymap) => set((s) => ({ keymap, commandKeys: pruneCommandKeys(s.commandKeys, keymap) })),
      setEditorTourSeen: (seen) => set({ editorTourSeen: seen }),
      setLabelPreset: (mode, presetId) =>
        set((s) => {
          const next = { ...s.labelPresetByMode };
          if (presetId) next[mode] = presetId;
          else delete next[mode];
          return { labelPresetByMode: next };
        }),
      setOverlayTemplate: (kind, fields) => set((s) => ({ overlayTemplates: { ...s.overlayTemplates, [kind]: fields } })),
      setRecentPaletteCommands: (ids) => set({ recentPaletteCommands: ids }),
      setToolOptions: (toolId, values) => set((s) => ({ toolOptions: { ...s.toolOptions, [toolId]: values } })),
      setLastToolId: (id) => set({ lastToolId: id }),
      setPanelsHidden: (hidden) => set({ panelsHidden: hidden }),
      setMinimapVisible: (visible) => set({ minimapVisible: visible }),
      setConsent: (consent, remember) => set({ sessionConsent: consent, rememberedConsent: remember ? consent : null }),
      resetConsent: () => set({ sessionConsent: null, rememberedConsent: null }),
      setProfileOverride: (id) => set({ profileOverride: id }),
      setForceWebGL2: (on) => set({ forceWebGL2: on }),
      setShowHud: (on) => set({ showHud: on }),
      setDetection: (facts, bench, recommended, reasons) => set({ facts, bench, recommended, recommendedReasons: reasons }),
    }),
    {
      name: 'worldwatcher-editor-ui',
      // 2 (Phase 9): keymap, tour, remembered label preset / overlay templates, recent palette
      // commands. 3 (Plan/11 UI2): the inspector tab per mode, each tool's "More" state, the open
      // Style accordion; then (Plan/11 UI6, still v3 - additive) the keys assigned to palette
      // commands, and (Plan/11 UI8, additive) the map chat's layout and panel width, and (Plan/11
      // Session 10, additive) publish-on-leave, and (Plan 12 S1, additive) the map chat's per-map
      // Protect land switches. No shape change to the older fields, so a v1 / v2 record passes through
      // and `merge` fills the new ones in (without `migrate` zustand would DROP the old record -
      // consent and all). Anything added here needs a line in `partialize` AND in `merge`.
      version: 3,
      migrate: (persisted) => persisted as EditorUiState,
      partialize: (s) => ({
        rememberedConsent: s.rememberedConsent,
        profileOverride: s.profileOverride,
        forceWebGL2: s.forceWebGL2,
        showHud: s.showHud,
        facts: s.facts,
        bench: s.bench,
        recommended: s.recommended,
        recommendedReasons: s.recommendedReasons,
        toolOptions: s.toolOptions,
        lastToolId: s.lastToolId,
        panelsHidden: s.panelsHidden,
        minimapVisible: s.minimapVisible,
        legendVisible: s.legendVisible,
        legendScope: s.legendScope,
        publishOnLeave: s.publishOnLeave,
        keymap: s.keymap,
        editorTourSeen: s.editorTourSeen,
        labelPresetByMode: s.labelPresetByMode,
        overlayTemplates: s.overlayTemplates,
        recentPaletteCommands: s.recentPaletteCommands,
        inspectorTabByMode: s.inspectorTabByMode,
        toolMoreOpen: s.toolMoreOpen,
        styleSection: s.styleSection,
        commandKeys: s.commandKeys,
        chatLayout: s.chatLayout,
        chatPanelWidth: s.chatPanelWidth,
        chatModel: s.chatModel,
        chatProtectLand: s.chatProtectLand,
      }),
      // Tolerate records from before a field existed (CLAUDE.md "Both Play stores must
      // tolerate older persisted records" - same rule here): fill defaults, drop junk.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<EditorUiState>;
        const isProfile = (v: unknown): v is ProfileId => v === 'high' || v === 'balanced' || v === 'low';
        const isConsent = (v: unknown): v is HardwareConsent => v === 'allowed' || v === 'basic';
        return {
          ...current,
          rememberedConsent: isConsent(p.rememberedConsent) ? p.rememberedConsent : null,
          profileOverride: isProfile(p.profileOverride) ? p.profileOverride : null,
          forceWebGL2: p.forceWebGL2 === true,
          showHud: p.showHud === true,
          facts: p.facts && typeof p.facts === 'object' ? p.facts : null,
          bench: p.bench && typeof p.bench === 'object' ? p.bench : null,
          recommended: isProfile(p.recommended) ? p.recommended : null,
          recommendedReasons: Array.isArray(p.recommendedReasons) ? p.recommendedReasons.filter((r) => typeof r === 'string') : [],
          toolOptions: sanitizeToolOptions(p.toolOptions),
          lastToolId: typeof p.lastToolId === 'string' ? p.lastToolId : null,
          panelsHidden: p.panelsHidden === true,
          minimapVisible: p.minimapVisible !== false,
          // F9 (additive, still v3): an older record has neither - the legend stays off.
          legendVisible: p.legendVisible === true,
          legendScope: p.legendScope === 'map' ? 'map' : 'screen',
          publishOnLeave: p.publishOnLeave !== false,
          ...sanitizePhase9Ui(p as Record<string, unknown>),
          ...sanitizeInspectorUi(p as Record<string, unknown>),
          ...sanitizeCommandUi(p as Record<string, unknown>),
          ...sanitizeChatUi(p as Record<string, unknown>),
          chatProtectLand: sanitizeProtectLand((p as Record<string, unknown>).chatProtectLand),
        };
      },
    },
  ),
);

/** The Plan/11 UI2 fields of a persisted record, junk dropped - a v1 / v2 record (none of them)
 * must load as defaults: the Tool tab, every "More" closed, no Style accordion open. */
export function sanitizeInspectorUi(p: Record<string, unknown>): Pick<EditorUiState, 'inspectorTabByMode' | 'toolMoreOpen' | 'styleSection'> {
  const tabs: Partial<Record<'atlas' | 'battlemap', InspectorTab>> = {};
  const raw = p.inspectorTabByMode as Record<string, unknown> | undefined;
  if (raw && typeof raw === 'object' && !Array.isArray(raw))
    for (const m of ['atlas', 'battlemap'] as const) {
      const v = raw[m];
      if (typeof v === 'string' && (INSPECTOR_TABS as readonly string[]).includes(v)) tabs[m] = v as InspectorTab;
    }
  const more: Record<string, boolean> = {};
  const mo = p.toolMoreOpen as Record<string, unknown> | undefined;
  if (mo && typeof mo === 'object' && !Array.isArray(mo)) for (const [k, v] of Object.entries(mo)) if (typeof v === 'boolean') more[k] = v;
  return { inspectorTabByMode: tabs, toolMoreOpen: more, styleSection: typeof p.styleSection === 'string' ? p.styleSection : null };
}

function clampChatWidth(w: number): number {
  return Math.round(Math.min(CHAT_PANEL_WIDTH_MAX, Math.max(CHAT_PANEL_WIDTH_MIN, w)));
}

/** The Plan/11 UI8 fields: the chat's layout and panel width. An older record (or junk) opens
 * the chat in the panel at the default width. */
export function sanitizeChatModel(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim().slice(0, 100);
  // A model name or alias ("sonnet", "claude-sonnet-4-5", "opus[1m]"): nothing that could be a flag.
  return /^[A-Za-z0-9][A-Za-z0-9._:[\]-]*$/.test(t) ? t : null;
}

export function sanitizeChatUi(p: Record<string, unknown>): Pick<EditorUiState, 'chatLayout' | 'chatPanelWidth' | 'chatModel'> {
  const layout = typeof p.chatLayout === 'string' && (CHAT_LAYOUTS as readonly string[]).includes(p.chatLayout) ? (p.chatLayout as ChatLayout) : 'panel';
  const w = p.chatPanelWidth;
  return { chatLayout: layout, chatPanelWidth: typeof w === 'number' && Number.isFinite(w) ? clampChatWidth(w) : CHAT_PANEL_WIDTH_DEFAULT, chatModel: sanitizeChatModel(p.chatModel) };
}

/** Plan 12 S1: the per-map Protect land switches - booleans keyed by project id, junk dropped, at
 * most 500 (the newest kept). An older record has none: every map uses the default. */
export function sanitizeProtectLand(v: unknown): Record<string, boolean> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const entries = Object.entries(v as Record<string, unknown>).filter(([k, b]) => typeof b === 'boolean' && k.length > 0 && k.length <= 64) as Array<[string, boolean]>;
  return Object.fromEntries(entries.slice(-500));
}

/** The Plan/11 UI6 field: command keys, junk dropped, and only those the stored keymap still
 * binds (an older record has none - an empty map). */
export function sanitizeCommandUi(p: Record<string, unknown>): Pick<EditorUiState, 'commandKeys'> {
  return { commandKeys: pruneCommandKeys(sanitizeCommandKeys(p.commandKeys), sanitizeKeymap(p.keymap)) };
}

/** The Phase 9 fields of a persisted record, junk dropped - a v1 record (none of them) or a
 * hand-edited one must load as defaults, never break the editor. */
export function sanitizePhase9Ui(p: Record<string, unknown>): Pick<EditorUiState, 'keymap' | 'editorTourSeen' | 'labelPresetByMode' | 'overlayTemplates' | 'recentPaletteCommands'> {
  const presets: Partial<Record<'atlas' | 'battlemap', string>> = {};
  const lp = p.labelPresetByMode as Record<string, unknown> | undefined;
  if (lp && typeof lp === 'object') for (const m of ['atlas', 'battlemap'] as const) if (typeof lp[m] === 'string' && lp[m]) presets[m] = lp[m] as string;
  const templates: Record<string, Record<string, string>> = {};
  const ot = p.overlayTemplates as Record<string, unknown> | undefined;
  if (ot && typeof ot === 'object' && !Array.isArray(ot))
    for (const [kind, rec] of Object.entries(ot)) {
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
      const clean: Record<string, string> = {};
      for (const [k, v] of Object.entries(rec as Record<string, unknown>)) if (typeof v === 'string') clean[k] = v;
      templates[kind] = clean;
    }
  return {
    keymap: sanitizeKeymap(p.keymap),
    editorTourSeen: p.editorTourSeen === true,
    labelPresetByMode: presets,
    overlayTemplates: templates,
    recentPaletteCommands: Array.isArray(p.recentPaletteCommands) ? p.recentPaletteCommands.filter((x): x is string => typeof x === 'string').slice(0, 12) : [],
  };
}

/** Per-tool option values as stored: the three brush basics plus any tool-specific slider. */
export interface StoredToolOptions {
  size: number;
  hardness: number;
  strength: number;
  [key: string]: number;
}

/** Keep only well-formed option records; a junk or partial entry falls back to tool defaults. */
export function sanitizeToolOptions(raw: unknown): Record<string, StoredToolOptions> {
  const out: Record<string, StoredToolOptions> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const o = v as Record<string, unknown> | null;
    if (!o || typeof o !== 'object') continue;
    const n = (x: unknown, lo: number, hi: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : null);
    const size = n(o.size, 1, 4096);
    const hardness = n(o.hardness, 0, 1);
    const strength = n(o.strength, 0, 1);
    if (size === null || hardness === null || strength === null) continue;
    const rec: StoredToolOptions = { size, hardness, strength };
    // Tool-specific sliders (the terrain brushes' roughness, ...): any other finite number.
    for (const [key, val] of Object.entries(o)) if (!(key in rec) && typeof val === 'number' && Number.isFinite(val)) rec[key] = val;
    out[k] = rec;
  }
  return out;
}

export interface EffectiveHardware {
  consent: HardwareConsent | null;
  profile: ProfileSpec;
  renderer: RendererPreference;
}

/** Resolve what is in force. Pure over the store's state, so it is callable from non-React code
 * (`useEditorUiStore.getState()`) as well as from the hook below. */
export function resolveHardware(s: Pick<EditorUiState, 'rememberedConsent' | 'sessionConsent' | 'profileOverride' | 'forceWebGL2' | 'facts' | 'recommended'>): EffectiveHardware {
  const consent = s.sessionConsent ?? s.rememberedConsent;
  if (consent === 'basic') return { consent, profile: PROFILES.low, renderer: 'webgl' };
  const id = s.profileOverride ?? s.recommended ?? 'balanced';
  return { consent, profile: PROFILES[id], renderer: preferredRenderer({ webgpu: s.facts?.webgpu ?? true }, s.forceWebGL2) };
}

export function useEffectiveHardware(): EffectiveHardware {
  const rememberedConsent = useEditorUiStore((s) => s.rememberedConsent);
  const sessionConsent = useEditorUiStore((s) => s.sessionConsent);
  const profileOverride = useEditorUiStore((s) => s.profileOverride);
  const forceWebGL2 = useEditorUiStore((s) => s.forceWebGL2);
  const facts = useEditorUiStore((s) => s.facts);
  const recommended = useEditorUiStore((s) => s.recommended);
  return resolveHardware({ rememberedConsent, sessionConsent, profileOverride, forceWebGL2, facts, recommended });
}
