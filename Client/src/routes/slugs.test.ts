import { describe, expect, it } from 'vitest';
import {
  canonicalizePath,
  isUuid,
  makePathBuilders,
  maskEntitySegments,
  parseRouteSegments,
  pathHasSection,
  type SlugLookup,
} from './slugs';

const W = '5fd1db5e-d8b8-49c0-8575-475fc8fed87c';
const C = '607121d4-7280-41c8-95de-83285374a49b';
const M = 'bc75641a-375b-4b67-9bd2-0dd0400c9097';
const N = '1ff41e5a-3b6e-46d7-98f4-106cc4f60607';

describe('isUuid', () => {
  it('accepts canonical UUIDs in either case and rejects slugs', () => {
    expect(isUuid(W)).toBe(true);
    expect(isUuid(W.toUpperCase())).toBe(true);
    expect(isUuid('eboron')).toBe(false);
    expect(isUuid('the-last-war')).toBe(false);
    expect(isUuid('')).toBe(false);
    expect(isUuid(undefined)).toBe(false);
    expect(isUuid(`${W}x`)).toBe(false);
  });
});

describe('parseRouteSegments', () => {
  it('reads each entity segment from where routes.tsx puts it', () => {
    expect(parseRouteSegments('/w/eboron/c/the-last-war/maps/abandoned-church')).toEqual({
      world: 'eboron',
      campaign: 'the-last-war',
      map: 'abandoned-church',
    });
    expect(parseRouteSegments('/w/eboron/c/the-last-war/maps/abandoned-church/player')).toEqual({
      world: 'eboron',
      campaign: 'the-last-war',
      map: 'abandoned-church',
    });
    expect(parseRouteSegments(`/w/${W}/c/${C}/notes/${N}`)).toEqual({ world: W, campaign: C, note: N });
    expect(parseRouteSegments('/w/e/c/c1/chats/chat-aug-30')).toEqual({ world: 'e', campaign: 'c1', chat: 'chat-aug-30' });
    expect(parseRouteSegments('/w/e/manager/entry/silver-hand')).toEqual({ world: 'e', article: 'silver-hand' });
  });

  it('treats the literal `new` routes as routes, not entities', () => {
    expect(parseRouteSegments('/w/e/c/c1/notes/new')).toEqual({ world: 'e', campaign: 'c1' });
    expect(parseRouteSegments('/w/e/manager/entry/new')).toEqual({ world: 'e' });
  });

  it('ignores section segments and non-/w paths', () => {
    expect(parseRouteSegments('/w/e/c/c1/play')).toEqual({ world: 'e', campaign: 'c1' });
    expect(parseRouteSegments('/w/e/manager')).toEqual({ world: 'e' });
    expect(parseRouteSegments('/dashboard')).toEqual({});
    expect(parseRouteSegments('/campaigns/x/dm/map/y')).toEqual({});
  });

  it('does not mistake a slug that spells a section for the section marker', () => {
    // A campaign slugged "maps" and a world slugged "c".
    expect(parseRouteSegments('/w/c/c/maps/maps/maps')).toEqual({ world: 'c', campaign: 'maps', map: 'maps' });
  });
});

describe('canonicalizePath', () => {
  const slugs: Record<string, string> = { [W]: 'eboron', [C]: 'the-last-war', [M]: 'abandoned-church' };
  const slugFor = (_kind: string, raw: string) => slugs[raw];

  it('rewrites UUID segments to known slugs and keeps the rest of the path', () => {
    expect(canonicalizePath(`/w/${W}/c/${C}/maps/${M}/player`, slugFor)).toBe(
      '/w/eboron/c/the-last-war/maps/abandoned-church/player',
    );
    expect(canonicalizePath(`/w/${W}/manager`, slugFor)).toBe('/w/eboron/manager');
  });

  it('leaves unknown segments alone, so a partial answer still makes a valid URL', () => {
    expect(canonicalizePath(`/w/${W}/c/${C}/notes/${N}`, slugFor)).toBe(`/w/eboron/c/the-last-war/notes/${N}`);
  });

  it('is a fixed point on an already-canonical URL (no redirect loop)', () => {
    const once = canonicalizePath(`/w/${W}/c/${C}/maps/${M}`, slugFor);
    expect(canonicalizePath(once, slugFor)).toBe(once);
    expect(canonicalizePath('/dashboard', () => 'x')).toBe('/dashboard');
  });
});

describe('maskEntitySegments / pathHasSection', () => {
  it('stops a slug from impersonating a section', () => {
    expect(maskEntitySegments('/w/play-day/c/the-play/maps/play')).toBe('/w/_/c/_/maps/_');
    expect(pathHasSection('/w/play-day/c/the-play/maps/play', 'play')).toBe(false);
    expect(pathHasSection('/w/play-day/c/the-play/maps/play', 'maps')).toBe(true);
    expect(pathHasSection('/w/e/c/c1/play', 'play')).toBe(true);
    expect(pathHasSection('/w/settings/home', 'settings')).toBe(false);
  });
});

describe('makePathBuilders', () => {
  const lookup: SlugLookup = {
    world: (id) => (id === W ? 'eboron' : undefined),
    campaign: (id) => (id === C ? 'the-last-war' : undefined),
    map: (campaignId, id) => (campaignId === C && id === M ? 'abandoned-church' : undefined),
    note: () => undefined,
    chat: (id) => (id === 'chat1' ? 'chat-aug-30' : undefined),
    article: (id) => (id === 'a1' ? 'silver-hand' : undefined),
    project: (id) => (id === 'p1' ? 'sword-coast' : undefined),
  };
  const p = makePathBuilders(lookup);

  it('spells known entities as slugs', () => {
    expect(p.worldPath(W, '/home')).toBe('/w/eboron/home');
    expect(p.campaignPath(W, C, '/play')).toBe('/w/eboron/c/the-last-war/play');
    expect(p.mapPath(W, C, M)).toBe('/w/eboron/c/the-last-war/maps/abandoned-church');
    expect(p.mapPath(W, C, M, '?runEncounter=e1')).toBe('/w/eboron/c/the-last-war/maps/abandoned-church?runEncounter=e1');
    expect(p.playerViewPath(W, C, M)).toBe('/w/eboron/c/the-last-war/maps/abandoned-church/player');
    expect(p.chatPath(W, C, 'chat1')).toBe('/w/eboron/c/the-last-war/chats/chat-aug-30');
    expect(p.articlePath(W, 'a1', '?from=npcs')).toBe('/w/eboron/manager/entry/silver-hand?from=npcs');
    expect(p.worldPath(W, '/manager/entry/new')).toBe('/w/eboron/manager/entry/new');
    expect(p.editorPath(W, 'p1')).toBe('/w/eboron/editor/sword-coast');
    expect(p.atlasPath(W)).toBe('/w/eboron/atlas');
    expect(p.atlasPath(W, 'p1')).toBe('/w/eboron/atlas/sword-coast');
  });

  it('reads the editor project segment as a project, scoped under the world', () => {
    expect(parseRouteSegments('/w/eboron/editor/sword-coast')).toEqual({ world: 'eboron', project: 'sword-coast' });
    expect(parseRouteSegments('/w/eboron/atlas/sword-coast')).toEqual({ world: 'eboron', project: 'sword-coast' });
    expect(parseRouteSegments('/w/eboron/atlas')).toEqual({ world: 'eboron' });
  });

  it('falls back to the id for anything whose slug is not known yet', () => {
    expect(p.notePath(W, C, N)).toBe(`/w/eboron/c/the-last-war/notes/${N}`);
    expect(p.worldPath('other-id')).toBe('/w/other-id');
    // A map slug is campaign-scoped: the same map id under another campaign is not known.
    expect(p.mapPath(W, 'other', M)).toBe(`/w/eboron/c/other/maps/${M}`);
  });

  it('round-trips: every builder output parses back to the segments it was built from', () => {
    expect(parseRouteSegments(p.mapPath(W, C, M))).toEqual({ world: 'eboron', campaign: 'the-last-war', map: 'abandoned-church' });
    expect(parseRouteSegments(p.articlePath(W, 'a1'))).toEqual({ world: 'eboron', article: 'silver-hand' });
  });
});
