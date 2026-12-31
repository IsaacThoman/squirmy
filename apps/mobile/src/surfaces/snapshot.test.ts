import { registerExternalArtwork } from '@squirmy/client-core';
import type { AlbumSummary, HomeResponse, MixSummary, TrackSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { donationFor, intentItem } from './intents';
import { recentItems, snapshotKey, suggestedMediaItems, surfaceSnapshot, type SnapshotInput } from './snapshot';

const art = (n: number) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, color: '#7862b4', thumbhash: null });
const album = (id: string, artwork = art(1)): AlbumSummary => ({
  id, mbid: null, title: `Album ${id}`, artistCredit: 'Mira Vale', artists: [], year: null, type: 'album', artwork, availability: 'full',
  trackCount: 10, ownedTrackCount: 10,
});
const track: TrackSummary = {
  id: 't1', mbid: null, title: 'Low Tide', artistCredit: 'Mira Vale', artists: [], durationMs: 200_000,
  album: { id: 'a1', title: 'Harbor', artwork: art(2) } as TrackSummary['album'], disc: null, position: null,
  availability: 'server', liked: false, explicit: null, hasLyrics: false, inLibrary: false, rating: null, blocked: false,
};
const home: HomeResponse = {
  sections: [
    { kind: 'albums', id: 'new', title: 'New on this server', albums: [album('x')] },
    {
      kind: 'items', id: 'jump-back-in', title: 'Jump back in', items: [
        { kind: 'liked' },
        { kind: 'album', album: album('a1') },
        { kind: 'artist', artist: { id: 'r1', mbid: null, name: 'Lumen Drift', image: art(3), inLibrary: true, blocked: false } },
        { kind: 'playlist', playlist: {
          id: 'p1', name: 'Night Drive', description: null, ownerId: 'me', ownerName: 'Sam', isPublic: false, trackCount: 3, durationMs: 1,
          artworks: [art(4), art(5)], updatedAt: '2026-11-01T00:00:00.000Z',
        } },
      ],
    },
  ],
};

const input = (parts: Partial<SnapshotInput> = {}): SnapshotInput => ({
  signedIn: true,
  serverUrl: 'https://music.example.com',
  now: 1_000_000,
  playing: { current: { trackId: 't1', durationMs: 0 }, track, playing: true, positionMs: 30_000, device: null },
  home,
  keptArtwork: () => null,
  ...parts,
});

describe('the widgets’ snapshot', () => {
  it('keeps server credentials out of Siri, widgets and suggestions while accepting a saved cover', () => {
    const serverUrl = 'https://external.test';
    const unregister = registerExternalArtwork(serverUrl, { artwork: () => serverUrl + '/art?api_key=private' });
    const cover = { ...art(1), id: '00000000-0000-8000-8000-000000000001' };
    const item = album('a1', cover);
    const home: HomeResponse = { sections: [{ kind: 'items', id: 'jump-back-in', title: 'Jump back in', items: [{ kind: 'album', album: item }] }] };
    const state = input({ home, serverUrl });
    const context = { type: 'album', id: 'a1', title: item.title } as const;
    try {
      const missing = surfaceSnapshot(state);
      expect(missing.artwork[cover.id + '.jpg']).toBeUndefined();
      expect(missing.missingArtwork).toBe(true);
      expect(suggestedMediaItems(state)[0]?.artworkUrl).toBeUndefined();
      expect(donationFor(context, state)?.artworkUrl).toBeUndefined();
      expect(intentItem({ type: 'album', album: item }, serverUrl).artworkUrl).toBeUndefined();
      state.keptArtwork = () => 'file:///downloaded.jpg';
      const kept = surfaceSnapshot(state);
      expect(kept.artwork[cover.id + '.jpg']).toBe('file:///downloaded.jpg');
      expect(kept.missingArtwork).toBe(false);
      expect(donationFor(context, state)?.artworkUrl).toBe('file:///downloaded.jpg');
    } finally {
      unregister();
    }
  });

  it('does not flag missingArtwork for items that legitimately have no cover', () => {
    const noArtHome: HomeResponse = {
      sections: [{ kind: 'items', id: 'jump-back-in', title: 'Jump back in', items: [{ kind: 'liked' }, { kind: 'album', album: { ...album('a1'), artwork: null } }] }],
    };
    const out = surfaceSnapshot(input({ home: noArtHome, playing: { current: null, track: undefined, playing: false, positionMs: 0, device: null } }));
    expect(out.missingArtwork).toBe(false);
  });

  it('shows the song playing with its cover, fetched from the server unless the phone keeps it', () => {
    const { snapshot, artwork } = surfaceSnapshot(input({ keptArtwork: id => id === art(2).id ? 'file:///downloads/cover.jpg' : null }));
    expect(snapshot.nowPlaying).toEqual({
      title: 'Low Tide', artist: 'Mira Vale', album: 'Harbor', artwork: `${art(2).id}.jpg`, color: '#7862b4',
      playing: true, positionMs: 30_000, anchorAt: 1_000_000, durationMs: 200_000,
    });
    expect(artwork[`${art(2).id}.jpg`]).toBe('file:///downloads/cover.jpg');
    expect(artwork[`${art(1).id}.jpg`]).toBe(`https://music.example.com/api/v1/art/${art(1).id}/600.webp`);
  });

  it('names the device playing while this phone is a remote', () => {
    const { snapshot } = surfaceSnapshot(input({ playing: { current: { trackId: 't1', durationMs: 201_000 }, track, playing: false, positionMs: 5, device: 'Living Room TV' } }));
    expect(snapshot.nowPlaying).toMatchObject({ device: 'Living Room TV', playing: false, durationMs: 201_000 });
  });

  it('has nothing playing until the song’s details are in', () => {
    expect(surfaceSnapshot(input({ playing: { current: { trackId: 't1', durationMs: 1 }, track: undefined, playing: true, positionMs: 0, device: null } })).snapshot.nowPlaying).toBeNull();
  });

  it('keeps nothing of the account once it signs out', () => {
    const { snapshot, artwork } = surfaceSnapshot(input({ signedIn: false }));
    expect(snapshot).toMatchObject({ signedIn: false, nowPlaying: null, recent: [] });
    expect(artwork).toEqual({});
  });
});

describe('Jump back in for the widget', () => {
  it('takes Home’s Jump back in, each opening its page, a playlist with its first cover', () => {
    expect(recentItems(home).map(({ id, link, title, art }) => ({ id, link, title, art: art?.id ?? null }))).toEqual([
      { id: 'liked', link: 'playlist/liked', title: 'Liked Songs', art: null },
      { id: 'album:a1', link: 'album/a1', title: 'Album a1', art: art(1).id },
      { id: 'artist:r1', link: 'artist/r1', title: 'Lumen Drift', art: art(3).id },
      { id: 'playlist:p1', link: 'playlist/p1', title: 'Night Drive', art: art(4).id },
    ]);
  });

  it('sends the covers a drawn cover shows: a mosaic’s four, a mix’s three with its colour, and one alone for a short playlist', () => {
    const playlist = (id: string, artworks: ReturnType<typeof art>[]) => ({
      kind: 'playlist' as const,
      playlist: { id, name: id, description: null, ownerId: 'me', ownerName: 'Sam', isPublic: false, trackCount: 9, durationMs: 1, artworks, updatedAt: '2026-11-01T00:00:00.000Z' },
    });
    const mix = { id: 'm1', name: 'Dream Pop Mix', artworks: [art(1), art(1), art(2), art(3), art(4)], trackCount: 9 } as unknown as MixSummary;
    const drawn: HomeResponse = { sections: [{ kind: 'items', id: 'jump-back-in', title: 'Jump back in', items: [
      playlist('full', [art(1), art(2), art(3), art(4), art(5)]), playlist('short', [art(5), art(6)]), { kind: 'mix', mix },
    ] }] };
    const { snapshot, artwork } = surfaceSnapshot(input({ home: drawn }));
    const [full, short, made] = snapshot.recent;
    const names = (...ids: number[]) => ids.map(n => `${art(n).id}.jpg`);
    expect(full).toMatchObject({ artwork: names(1)[0], covers: names(1, 2, 3, 4) });
    expect(short).toMatchObject({ artwork: names(5)[0] });
    expect(short).not.toHaveProperty('covers');
    expect(made).toMatchObject({ covers: names(1, 2, 3), tone: expect.stringMatching(/^#[0-9a-f]{6}$/i) });
    expect(full).not.toHaveProperty('tone');
    // Every cover named is one the app fetches.
    expect(Object.keys(artwork)).toEqual(expect.arrayContaining(names(1, 2, 3, 4, 5)));
  });

  it('is empty before Home has loaded, and holds a large widget’s worth', () => {
    expect(recentItems(undefined)).toEqual([]);
    const many: HomeResponse = { sections: [{ kind: 'items', id: 'jump-back-in', title: 'Jump back in', items: Array.from({ length: 12 }, (_, n) => ({ kind: 'album', album: album(`a${n}`) })) }] };
    expect(recentItems(many)).toHaveLength(8);
  });

  it('URL-encodes item IDs and deduplicates repeated entries in Jump back in', () => {
    const withSpecials: HomeResponse = {
      sections: [{
        kind: 'items', id: 'jump-back-in', title: 'Jump back in', items: [
          { kind: 'album', album: album('sub/album 1#a') },
          { kind: 'album', album: album('sub/album 1#a') },
          { kind: 'liked' },
          { kind: 'liked' },
        ],
      }],
    };
    expect(recentItems(withSpecials).map(item => ({ id: item.id, link: item.link }))).toEqual([
      { id: 'album:sub/album 1#a', link: 'album/sub%2Falbum%201%23a' },
      { id: 'liked', link: 'playlist/liked' },
    ]);
  });
});

describe('Lock Screen media suggestions', () => {
  it('combines Jump back in with Made for you mixes without duplicates and prefers kept artwork', () => {
    const mix = (id: string, name: string, artwork = art(6)) => ({
      id, name, description: 'Daily mix', artworks: [artwork], trackCount: 15, durationMs: 3000,
      generatedAt: '2026-11-01T00:00:00.000Z', seed: null, liked: false, custom: false,
    });
    const combined: HomeResponse = {
      sections: [
        ...home.sections,
        {
          kind: 'items', id: 'made-for-you', title: 'Made for you', items: [
            { kind: 'album', album: album('a1') }, // duplicate of Jump back in
            { kind: 'mix', mix: mix('m1', 'Evening Drift') },
          ],
        },
      ],
    };
    const items = suggestedMediaItems({
      home: combined,
      serverUrl: 'https://music.example.com',
      keptArtwork: id => id === art(1).id ? 'file:///cache/a1.jpg' : null,
    });
    expect(items.map(item => ({ id: item.id, title: item.title, artworkUrl: item.artworkUrl }))).toEqual([
      { id: 'liked', title: 'Liked Songs', artworkUrl: undefined },
      { id: 'album:a1', title: 'Album a1', artworkUrl: 'file:///cache/a1.jpg' },
      { id: 'artist:r1', title: 'Lumen Drift', artworkUrl: `https://music.example.com/api/v1/art/${art(3).id}/600.webp` },
      { id: 'playlist:p1', title: 'Night Drive', artworkUrl: `https://music.example.com/api/v1/art/${art(4).id}/600.webp` },
      { id: 'mix:m1', title: 'Evening Drift', artworkUrl: `https://music.example.com/api/v1/art/${art(6).id}/600.webp` },
    ]);
  });
});

describe('snapshotKey', () => {
  it('stays the same while a song plays on, and changes for a seek, a pause or another song', () => {
    const later = (positionMs: number, now: number, playing = true) => snapshotKey(surfaceSnapshot(input({
      now, playing: { current: { trackId: 't1', durationMs: 0 }, track, playing, positionMs, device: null },
    })));
    const first = later(30_000, 1_000_000);
    expect(later(40_000, 1_010_000)).toBe(first);
    expect(later(90_000, 1_010_000)).not.toBe(first);
    expect(later(40_000, 1_010_000, false)).not.toBe(first);
    expect(snapshotKey(surfaceSnapshot(input({ playing: { current: { trackId: 't2', durationMs: 0 }, track: { ...track, id: 't2', title: 'Halo' }, playing: true, positionMs: 30_000, device: null } })))).not.toBe(first);
  });
});
