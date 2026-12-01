/** What the canvas shows while a map chat plan applies or previews (Plan/11 §5.8): the amber bar
 * "Previewing map chat · Keep / Discard". The chat (a lazy chunk) publishes here and the bar (in
 * the editor page, always loaded) reads it - so the page never imports the chat, and the bar stays
 * up even after the dock closes mid-preview. Tiny and dependency-free on purpose. */
import { useSyncExternalStore } from 'react';

export interface ChatPreviewBarState {
  title: string;
  status: 'applying' | 'previewing';
  /** 1-based step running (applying). */
  step: number;
  total: number;
  keep(): void;
  discard(): void;
  stop(): void;
}

const bars = new Map<string, ChatPreviewBarState>();
const listeners = new Set<() => void>();

export function setChatPreviewBar(projectId: string, bar: ChatPreviewBarState | null): void {
  const prev = bars.get(projectId) ?? null;
  if (prev === bar) return;
  if (bar) bars.set(projectId, bar);
  else bars.delete(projectId);
  for (const l of [...listeners]) l();
}

export function chatPreviewBar(projectId: string): ChatPreviewBarState | null {
  return bars.get(projectId) ?? null;
}

export function useChatPreviewBar(projectId: string): ChatPreviewBarState | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => bars.get(projectId) ?? null,
  );
}
