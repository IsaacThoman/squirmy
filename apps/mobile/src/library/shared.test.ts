import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
  FlatList: () => null,
  Platform: { OS: 'android', isTV: false },
  Pressable: () => null,
  StyleSheet: { create: (styles: unknown) => styles },
  Text: () => null,
  useWindowDimensions: () => ({ width: 400, height: 800, fontScale: 1 }),
  View: () => null,
}));
vi.mock('expo-haptics', () => ({ selectionAsync: vi.fn() }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../backdrop', () => ({ gradientThumbhash: () => '' }));
vi.mock('../dialog', () => ({ showAlert: vi.fn() }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: false }) }));
vi.mock('../downloads/DownloadsProvider', () => ({ useKeptCollections: () => ({}), useViewer: () => null }));
vi.mock('./SpecialCover', () => ({ SpecialCover: () => null }));
vi.mock('../ui', () => ({ Cover: () => null, Icon: () => null }));
vi.mock('./BrowseControls', () => ({ BrowseButton: () => null, CollectionTile: () => null }));
vi.mock('./collectionActions', () => ({ useCollectionActions: () => () => [] }));
vi.mock('./MadeCover', () => ({ MadeCover: () => null }));
vi.mock('./contentWidth', () => ({ useContentWidth: () => 400 }));
vi.mock('../theme', () => ({ createThemedStyles: () => () => ({}), radii: { tile: 8 }, useColors: () => ({}) }));
vi.mock('./States', () => ({ BusyIndicator: () => null, EmptyState: () => null, QueryState: () => null }));

import { compileMatcher, matches } from './shared';

describe('matches and compileMatcher', () => {
  it('matches case- and accent-insensitively across multiple words and fields', () => {
    expect(matches('cafe noir', 'Café Del Mar', 'Noir Ensemble')).toBe(true);
    expect(matches('CREME brule', 'Crème Brûlée', 'Chef')).toBe(true);
    expect(matches('remastered 2024', 'Song Title (Remastered 2024)', 'Artist', 'Album')).toBe(true);
    expect(matches('remastered 2025', 'Song Title (Remastered 2024)', 'Artist', 'Album')).toBe(false);
    expect(matches('   ', 'Anything')).toBe(true);
    expect(matches('hello')).toBe(false);
    expect(matches('東京 雨', 'Shibuya (東京の雨)', 'Kuroi Ame')).toBe(true);
  });

  it('produces identical results with compileMatcher direct and WeakMap-cached item matching', () => {
    const tracks = [
      { id: '1', title: 'Café Midnight (Remastered 2022)', artist: 'Ólafur Arnalds', album: 're:member' },
      { id: '2', title: 'Track Title 42', artist: 'Artist Name 7', album: 'Album Volume 4' },
      { id: '3', title: '雨のあと', artist: '青い灯台', album: '夜明けの庭' },
    ];
    for (const query of ['', '  ', 'cafe olafur', 'remastered 2022', 'artist 7', 'album 4', '雨 灯台', 'missing']) {
      const matcher = compileMatcher(query);
      for (const t of tracks) {
        const expected = matches(query, t.title, t.artist, t.album);
        expect(matcher(t.title, t.artist, t.album)).toBe(expected);
        expect(matcher.item(t, t.title, t.artist, t.album)).toBe(expected);
        // Second call hits the WeakMap cache and still matches.
        expect(matcher.item(t, t.title, t.artist, t.album)).toBe(expected);
      }
    }

    // Mutating a field string invalidates the WeakMap entry cleanly.
    const obj = { title: 'Original Name', artist: 'Band' };
    expect(compileMatcher('original').item(obj, obj.title, obj.artist)).toBe(true);
    obj.title = 'Renamed Track';
    expect(compileMatcher('original').item(obj, obj.title, obj.artist)).toBe(false);
    expect(compileMatcher('renamed').item(obj, obj.title, obj.artist)).toBe(true);
  });
});
