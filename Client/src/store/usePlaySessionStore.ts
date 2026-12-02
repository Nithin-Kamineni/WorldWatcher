import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  advanceClock,
  normalizeSessionBarRecord,
  type SessionBarRecord,
} from '../components/play/sessionClock';

/** The Play page session bar's state, per campaign: the in-game clock, the last weather roll
 * and the timer (SessionBar.tsx). UI-adjacent table state, persisted to localStorage like the
 * other Play stores (usePlayLayoutStore is the pattern).
 *
 * Every read goes through getSessionBarRecord, which normalises whatever is stored - a record
 * from an older version, a hand edit or none at all - so adding a field later can never take
 * the Play page down (CLAUDE.md: both Play stores must tolerate older persisted records; this
 * is a third). */
interface PlaySessionStoreState {
  byCampaignId: Record<string, SessionBarRecord>;
  advance: (campaignId: string, deltaMinutes: number) => void;
  setClock: (campaignId: string, minutes: number) => void;
  /** `day` = the absolute world day the DMG roll is for; null weather clears the override. */
  setWeather: (campaignId: string, weather: string | null, day?: number | null) => void;
  startTimer: (campaignId: string, minutes?: number) => void;
  stopTimer: (campaignId: string) => void;
}

export function getSessionBarRecord(byCampaignId: Record<string, unknown>, campaignId: string): SessionBarRecord {
  return normalizeSessionBarRecord(byCampaignId[campaignId]);
}

function patch(
  byCampaignId: Record<string, SessionBarRecord>,
  campaignId: string,
  next: (current: SessionBarRecord) => Partial<SessionBarRecord>,
): Record<string, SessionBarRecord> {
  const current = getSessionBarRecord(byCampaignId, campaignId);
  return { ...byCampaignId, [campaignId]: { ...current, ...next(current) } };
}

export const usePlaySessionStore = create<PlaySessionStoreState>()(
  persist(
    (set) => ({
      byCampaignId: {},
      advance: (campaignId, deltaMinutes) =>
        set((s) => ({ byCampaignId: patch(s.byCampaignId, campaignId, (c) => ({ clockMinutes: advanceClock(c.clockMinutes, deltaMinutes) })) })),
      setClock: (campaignId, minutes) =>
        set((s) => ({ byCampaignId: patch(s.byCampaignId, campaignId, () => ({ clockMinutes: advanceClock(minutes, 0) })) })),
      setWeather: (campaignId, weather, day = null) =>
        set((s) => ({ byCampaignId: patch(s.byCampaignId, campaignId, () => ({ weather, weatherDay: weather === null ? null : day })) })),
      startTimer: (campaignId, minutes) =>
        set((s) => ({
          byCampaignId: patch(s.byCampaignId, campaignId, (c) => {
            const length = minutes ?? c.timerMinutes;
            return { timerMinutes: length, timerEndsAt: Date.now() + length * 60_000 };
          }),
        })),
      stopTimer: (campaignId) => set((s) => ({ byCampaignId: patch(s.byCampaignId, campaignId, () => ({ timerEndsAt: null })) })),
    }),
    {
      name: 'worldwatcher-play-session',
      // A stored value that is not an object of records (hand edit, corrupted write) is dropped
      // rather than spread into state; individual records are normalised on read.
      merge: (persisted, current) => {
        const stored = (persisted as { byCampaignId?: unknown } | undefined)?.byCampaignId;
        const valid = stored && typeof stored === 'object' && !Array.isArray(stored);
        return { ...current, byCampaignId: valid ? (stored as Record<string, SessionBarRecord>) : {} };
      },
    },
  ),
);
