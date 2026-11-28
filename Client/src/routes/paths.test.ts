import { beforeEach, describe, expect, it } from 'vitest';
import { articlePath, campaignPath, chatPath, mapPath, notePath, worldPath } from './paths';
import { useWorldStore } from '../store/useWorldStore';
import { useCampaignStore } from '../store/useCampaignStore';
import { useNoteStore } from '../store/useNoteStore';
import { useArticleStore } from '../store/useArticleStore';
import { useSessionChatStore } from '../store/useSessionChatStore';
import { useSlugStore } from '../store/useSlugStore';
import type { World } from '../types/world';
import type { Campaign } from '../types/campaign';
import type { MapData } from '../types/map';
import type { Note } from '../types/note';
import type { Article } from '../types/article';
import type { SessionChat } from '../types/sessionChat';

// The builders only read id/slug (and a map's campaign), so partial rows are enough here.
const world = { id: 'w1', name: 'Eboron', slug: 'eboron' } as World;
const campaign = { id: 'c1', worldId: 'w1', name: 'The Last War', slug: 'the-last-war' } as Campaign;
const map = { id: 'm1', name: 'Abandoned Church', slug: 'abandoned-church' } as MapData;
const note = { id: 'n1', campaignId: 'c1', name: 'Session 1', slug: 'session-1' } as Note;
const article = { id: 'a1', worldId: 'w1', name: 'Silver Hand', slug: 'silver-hand' } as Article;
const chat = { id: 'ch1', campaignId: 'c1', name: 'Chat', slug: 'chat' } as SessionChat;

describe('store-backed path builders', () => {
  beforeEach(() => {
    useWorldStore.setState({ worlds: [] });
    useCampaignStore.setState({ campaigns: [], mapsByCampaignId: {} });
    useNoteStore.setState({ notes: [] });
    useArticleStore.setState({ articles: [] });
    useSessionChatStore.setState({ chats: [] });
    useSlugStore.setState({ slugById: {}, idBySlug: {} });
  });

  it('uses the id while nothing is loaded - a link that still works', () => {
    expect(mapPath('w1', 'c1', 'm1')).toBe('/w/w1/c/c1/maps/m1');
  });

  it('spells every level with the slug once its store has the row', () => {
    useWorldStore.setState({ worlds: [world] });
    useCampaignStore.setState({ campaigns: [campaign], mapsByCampaignId: { c1: [map] } });
    useNoteStore.setState({ notes: [note] });
    useArticleStore.setState({ articles: [article] });
    useSessionChatStore.setState({ chats: [chat] });

    expect(worldPath('w1', '/home')).toBe('/w/eboron/home');
    expect(campaignPath('w1', 'c1', '/notes?tab=plots')).toBe('/w/eboron/c/the-last-war/notes?tab=plots');
    expect(mapPath('w1', 'c1', 'm1')).toBe('/w/eboron/c/the-last-war/maps/abandoned-church');
    expect(notePath('w1', 'c1', 'n1')).toBe('/w/eboron/c/the-last-war/notes/session-1');
    expect(chatPath('w1', 'c1', 'ch1')).toBe('/w/eboron/c/the-last-war/chats/chat');
    expect(articlePath('w1', 'a1')).toBe('/w/eboron/manager/entry/silver-hand');
  });

  it('falls back to the slug cache the route gate fills from /slugs/resolve', () => {
    useSlugStore.getState().remember([
      { kind: 'world', id: 'w1', slug: 'eboron', scope: '' },
      { kind: 'map', id: 'm1', slug: 'abandoned-church', scope: 'c1' },
    ]);
    expect(mapPath('w1', 'c1', 'm1')).toBe('/w/eboron/c/c1/maps/abandoned-church');
  });

  it('a missing id renders an empty segment instead of "undefined"', () => {
    expect(worldPath(undefined, '/home')).toBe('/w//home');
  });
});
