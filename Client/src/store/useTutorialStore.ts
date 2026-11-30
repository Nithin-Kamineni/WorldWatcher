import { create } from 'zustand';
import type { TutorialStep } from '../components/layout/tutorialSteps';

interface TutorialState {
  active: boolean;
  stepIndex: number;
  /** Which tour is running: 'app' (the navbar tour, TUTORIAL_STEPS) or a page's own ('editor'). */
  tourId: string;
  /** A page tour's steps; null = the app tour's TUTORIAL_STEPS. */
  steps: TutorialStep[] | null;
  start: () => void;
  /** Phase 9: run a page's own tour on the same overlay (the map editor's). */
  startTour: (tourId: string, steps: TutorialStep[]) => void;
  next: () => void;
  back: () => void;
  stop: () => void;
}

export const useTutorialStore = create<TutorialState>((set) => ({
  active: false,
  stepIndex: 0,
  tourId: 'app',
  steps: null,
  start: () => set({ active: true, stepIndex: 0, tourId: 'app', steps: null }),
  startTour: (tourId, steps) => set({ active: true, stepIndex: 0, tourId, steps }),
  next: () => set((state) => ({ stepIndex: state.stepIndex + 1 })),
  back: () => set((state) => ({ stepIndex: Math.max(0, state.stepIndex - 1) })),
  stop: () => set({ active: false, stepIndex: 0, tourId: 'app', steps: null }),
}));
