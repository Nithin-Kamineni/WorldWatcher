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

/** Per-PC preferences for the map editor and the GPU play map (Plan/04 §2.1, Plan/06 §4):
 * whether the DM let us use the graphics card, which performance profile is in force, and the
 * Settings > Performance switches. Per browser, not per world - they describe this machine.
 *
 * Consent has two lifetimes. "Remember on this PC" persists it; otherwise it lasts for this
 * tab only and the dialog asks again next time, which is what an unticked box promises. */

/** 'allowed' = use the GPU with the chosen profile; 'basic' = declined: WebGL2, Low profile. */
export type HardwareConsent = 'allowed' | 'basic';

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
      setConsent: (consent, remember) => set({ sessionConsent: consent, rememberedConsent: remember ? consent : null }),
      resetConsent: () => set({ sessionConsent: null, rememberedConsent: null }),
      setProfileOverride: (id) => set({ profileOverride: id }),
      setForceWebGL2: (on) => set({ forceWebGL2: on }),
      setShowHud: (on) => set({ showHud: on }),
      setDetection: (facts, bench, recommended, reasons) => set({ facts, bench, recommended, recommendedReasons: reasons }),
    }),
    {
      name: 'worldwatcher-editor-ui',
      version: 1,
      partialize: (s) => ({
        rememberedConsent: s.rememberedConsent,
        profileOverride: s.profileOverride,
        forceWebGL2: s.forceWebGL2,
        showHud: s.showHud,
        facts: s.facts,
        bench: s.bench,
        recommended: s.recommended,
        recommendedReasons: s.recommendedReasons,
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
        };
      },
    },
  ),
);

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
