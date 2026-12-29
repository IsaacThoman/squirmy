import type { AlbumDetail, AlbumSummary, ArtistDetail, SearchResults, TrackSummary } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { Api } from '../account/AccountProvider';
import { donationFor, intentText, runIntent, search, type IntentDeps } from './intents';

const track = (id: string, availability: TrackSummary['availability'] = 'server'): TrackSummary => ({
  id, mbid: null, title: `Song ${id}`, artistCredit: 'Mira Vale', artists: [], durationMs: 1000, album: null, disc: null, position: null,
  availability, liked: false, explicit: null, hasLyrics: false, inLibrary: false, rating: null, blocked: false,
});
const album = (id: string, availability: AlbumSummary['availability'] = 'full'): AlbumSummary => ({
  id, mbid: null, title: `Album ${id}`, artistCredit: 'Mira Vale', artists: [], year: null, type: 'album', artwork: null, availability,
  trackCount: 2, ownedTrackCount: 2,
});
/** An answer as the server gives it: every item ranked, in the lists' order unless `ranked` says otherwise. */
const results = (parts: Partial<SearchResults>): SearchResults => {
  const lists = { artists: [], albums: [], tracks: [], ...parts };
  const listed = [
    ...lists.artists.map(item => ({ type: 'artist' as const, id: item.id })),
    ...lists.albums.map(item => ({ type: 'album' as const, id: item.id })),
    ...lists.tracks.map(item => ({ type: 'track' as const, id: item.id })),
  ];
  return { provider: null, top: null, ranked: listed.map((item, index) => ({ ...item, score: 1 - index / 100 })), ...lists };
};
const page = <T>(items: T[], nextCursor: string | null = null) => ({ items, nextCursor });

function setup(api: Record<string, Record<string, unknown>> = {}, parts: Partial<IntentDeps> = {}) {
  const actions = {
    playPause: vi.fn(), play: vi.fn(), pause: vi.fn(), next: vi.fn(), previous: vi.fn(),
    playTracks: vi.fn(), playHere: vi.fn(() => true), resumeHere: vi.fn(() => true),
  };
  const deps: IntentDeps = {
    api: api as unknown as Api,
    serverUrl: 'https://music.example.com',
    viewer: { role: 'member', canAcquire: false },
    offline: false,
    canPlay: candidate => candidate.availability === 'server',
    prime: vi.fn(),
    actions,
    ...parts,
  };
  return { deps, actions };
}

describe('the playback controls', () => {
  it('send session commands, answered once the server has them', async () => {
    const { deps, actions } = setup();
    await expect(runIntent('togglePlayback', {}, deps)).resolves.toEqual({ wait: 'command', result: {} });
    await runIntent('pause', {}, deps);
    await runIntent('next', {}, deps);
    await runIntent('previous', {}, deps);
    expect(actions.playPause).toHaveBeenCalledOnce();
    expect(actions.pause).toHaveBeenCalledOnce();
    expect(actions.next).toHaveBeenCalledOnce();
    expect(actions.previous).toHaveBeenCalledOnce();
    // Resuming waits for the music: iOS lets the app start it only while the intent runs.
    await expect(runIntent('resume', {}, deps)).resolves.toMatchObject({ wait: 'playback' });
    expect(actions.play).toHaveBeenCalledOnce();
    await expect(runIntent('resumeHere', {}, deps)).resolves.toMatchObject({ wait: 'playback' });
    expect(actions.resumeHere).toHaveBeenCalledOnce();
  });

  it('waits for playback when togglePlayback resumes from paused, and command when pausing', async () => {
    const paused = setup({}, { playing: false });
    await expect(runIntent('togglePlayback', {}, paused.deps)).resolves.toEqual({ wait: 'playback', result: {} });
    expect(paused.actions.playPause).toHaveBeenCalledOnce();

    const playing = setup({}, { playing: true });
    await expect(runIntent('togglePlayback', {}, playing.deps)).resolves.toEqual({ wait: 'command', result: {} });
    expect(playing.actions.playPause).toHaveBeenCalledOnce();
  });

  it('waits for playback when next or previous skips while playing, and refuses when nothing is loaded', async () => {
    const playing = setup({}, { playing: true, hasCurrent: true });
    await expect(runIntent('next', {}, playing.deps)).resolves.toEqual({ wait: 'playback', result: {} });
    await expect(runIntent('previous', {}, playing.deps)).resolves.toEqual({ wait: 'playback', result: {} });

    const paused = setup({}, { playing: false, hasCurrent: true });
    await expect(runIntent('next', {}, paused.deps)).resolves.toEqual({ wait: 'command', result: {} });
    await expect(runIntent('previous', {}, paused.deps)).resolves.toEqual({ wait: 'command', result: {} });

    const empty = setup({}, { playing: false, hasCurrent: false, hasQueue: false });
    await expect(runIntent('pause', {}, empty.deps)).rejects.toThrow(intentText.nothingPlaying);
    await expect(runIntent('next', {}, empty.deps)).rejects.toThrow(intentText.nothingPlaying);
    await expect(runIntent('previous', {}, empty.deps)).rejects.toThrow(intentText.nothingPlaying);
    await expect(runIntent('resume', {}, empty.deps)).rejects.toThrow(intentText.nothingPlaying);
    await expect(runIntent('togglePlayback', {}, empty.deps)).rejects.toThrow(intentText.nothingPlaying);

    // When there is no current entry yet but a queue is loaded, resume is still allowed.
    const queued = setup({}, { playing: false, hasCurrent: false, hasQueue: true });
    await expect(runIntent('resume', {}, queued.deps)).resolves.toEqual({ wait: 'playback', result: {} });
    expect(queued.actions.play).toHaveBeenCalledOnce();
  });

  it('turns down what it does not know', async () => {
    await expect(runIntent('rewind', {}, setup().deps)).rejects.toThrow(intentText.unknown);
  });
});

describe('playing something', () => {
  it('plays an album in order, or shuffled, with its context', async () => {
    const detail = { ...album('a1'), discs: [{ number: 1, title: null, tracks: [track('t1'), track('t2')] }] } as unknown as AlbumDetail;
    const { deps, actions } = setup({ catalog: { album: vi.fn(async () => detail) } });
    await expect(runIntent('play', { item: { id: 'album:a1', kind: 'album', title: 'Album a1' }, shuffle: true }, deps)).resolves.toMatchObject({ wait: 'playback' });
    expect(actions.playTracks).toHaveBeenCalledWith([track('t1'), track('t2')], { shuffle: true, context: { type: 'album', id: 'a1', title: 'Album a1' } });
    expect(deps.prime).toHaveBeenCalledWith([track('t1'), track('t2')]);
  });

  it('plays all of Liked Songs, page after page', async () => {
    const likes = vi.fn(async (_type: string, query: { cursor?: string }) => (query.cursor ? page([track('t3')]) : page([track('t1'), track('t2')], 'next')));
    const { deps, actions } = setup({ userdata: { likes } });
    await runIntent('play', { item: { id: 'liked', kind: 'liked', title: 'Liked Songs' } }, deps);
    expect(actions.playTracks).toHaveBeenCalledWith([track('t1'), track('t2'), track('t3')], { shuffle: false, context: { type: 'liked', id: null, title: 'Liked Songs' } });
  });

  it('says so when nothing in it can play, and plays nothing', async () => {
    const detail = { ...album('a1'), discs: [{ number: 1, title: null, tracks: [track('t1', 'none')] }] } as unknown as AlbumDetail;
    const { deps, actions } = setup({ catalog: { album: vi.fn(async () => detail) } });
    await expect(runIntent('play', { item: { id: 'album:a1', kind: 'album', title: 'Album a1' } }, deps)).rejects.toThrow(intentText.unplayable('Album a1'));
    expect(actions.playTracks).not.toHaveBeenCalled();
  });

  it('plays an artist’s top songs', async () => {
    const artist = { id: 'r1', name: 'Lumen Drift', topTracks: [track('t1')] } as unknown as ArtistDetail;
    const { deps, actions } = setup({ catalog: { artist: vi.fn(async () => artist) } });
    await runIntent('play', { item: { id: 'artist:r1', kind: 'artist', title: 'Lumen Drift' } }, deps);
    expect(actions.playTracks).toHaveBeenCalledWith([track('t1')], { shuffle: false, context: { type: 'artist', id: 'r1', title: 'Lumen Drift' } });
  });

  it('plays an album on this phone when started from a Lock Screen media suggestion', async () => {
    const detail = { ...album('a1'), discs: [{ number: 1, title: null, tracks: [track('t1')] }] } as unknown as AlbumDetail;
    const { deps, actions } = setup({ catalog: { album: vi.fn(async () => detail) } });
    await expect(runIntent('playSuggestion', { item: { id: 'album:a1', kind: 'album', title: 'Album a1' } }, deps)).resolves.toMatchObject({ wait: 'playback' });
    expect(actions.playHere).toHaveBeenCalledWith([track('t1')], { shuffle: false, context: { type: 'album', id: 'a1', title: 'Album a1' } });
    expect(actions.playTracks).not.toHaveBeenCalled();
  });

  it('needs the server', async () => {
    const { deps } = setup({}, { offline: true });
    await expect(runIntent('play', { item: { id: 'liked', kind: 'liked', title: 'Liked Songs' } }, deps)).rejects.toThrow(intentText.offline);
    await expect(runIntent('play', { item: { id: 'x', kind: 'podcast', title: 'x' } }, setup().deps)).rejects.toThrow(intentText.notFound);
  });
});

describe('shuffling the library', () => {
  it('shuffles the library’s songs, stopping at the time budget with what it loaded', async () => {
    let clock = 0;
    const tracks = vi.fn(async (query: { cursor?: string }) => {
      clock += 3000;
      return query.cursor ? page([track('t2')], 'more') : page([track('t1')], 'next');
    });
    const { deps, actions } = setup({ catalog: { tracks } }, { now: () => clock, libraryBudgetMs: 5000 });
    await runIntent('shuffleLibrary', {}, deps);
    expect(tracks).toHaveBeenCalledTimes(2);
    expect(actions.playTracks).toHaveBeenCalledWith([track('t1'), track('t2')], { shuffle: true, context: { type: 'other', id: null, title: 'Songs' } });
  });
});

describe('search for Shortcuts and Siri', () => {
  it('uses the same server-wide search as the Search tab for external accounts', async () => {
    const find = vi.fn(async () => ({ library: results({}), catalog: null, catalogStatus: 'ready' }));
    await search('album', setup({ external: {}, search: { find } }).deps);
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ scope: 'server' }), expect.anything());
  });

  it('lists what plays from the library and the catalog, in Search’s order, with covers from the server', async () => {
    const library = results({ albums: [album('a1')], tracks: [track('t1'), track('gray', 'none')] });
    const catalog = results({ albums: [album('far', 'none')] });
    const find = vi.fn(async () => ({ library, catalog, catalogStatus: 'ready' }));
    const { deps } = setup({ search: { find } });
    const items = await search('album', deps);
    expect(items.map(item => item.id).sort()).toEqual(['album:a1', 'track:t1']);
    expect(items.find(item => item.id === 'track:t1')).toEqual({ id: 'track:t1', kind: 'track', title: 'Song t1', subtitle: 'Song · Mira Vale' });
  });

  it('checks a pending catalog once and then returns the playable matches', async () => {
    vi.useFakeTimers();
    const library = results({ albums: [album('a1')] });
    const find = vi.fn(async () => ({ library, catalog: null, catalogStatus: 'pending' }));
    const { deps } = setup({ search: { find } });
    const found = search('album', deps);
    await vi.advanceTimersByTimeAsync(500);
    await expect(found).resolves.toHaveLength(1);
    expect(find).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('answers nothing for an empty query, and that the server is unreachable when search fails', async () => {
    await expect(search('  ', setup().deps)).resolves.toEqual([]);
    const failing = vi.fn(async () => { throw new Error('down'); });
    await expect(search('x', setup({ search: { find: failing } }).deps)).rejects.toThrow(intentText.offline);
  });

  it('resolves saved mix shortcuts through lookup and ignores malformed IDs', async () => {
    const mix = {
      id: 'm1', name: 'Evening Drift', description: 'Daily mix', artworks: [], trackCount: 15, durationMs: 3000,
      generatedAt: '2026-11-01T00:00:00.000Z', seed: null, liked: false, custom: false, tracks: [],
    };
    const albumSpy = vi.fn();
    const { deps } = setup({ radio: { mix: vi.fn(async () => mix) }, catalog: { album: albumSpy } });
    const outcome = await runIntent('lookup', { ids: ['mix:m1', 'liked', 'album', 'album:', ':a1'] }, deps);
    expect(outcome).toEqual({
      wait: 'none',
      result: {
        items: [
          expect.objectContaining({ id: 'mix:m1', kind: 'mix', title: 'Evening Drift' }),
          { id: 'liked', kind: 'liked', title: 'Liked Songs', subtitle: 'Playlist' },
        ],
      },
    });
    expect(albumSpy).not.toHaveBeenCalled();
  });
});

describe('donations to Siri', () => {
  it('names what the session played from, when an intent can play it again', () => {
    expect(donationFor({ type: 'album', id: 'a1', title: 'Harbor' })).toEqual({ id: 'album:a1', kind: 'album', title: 'Harbor' });
    expect(donationFor({ type: 'liked', id: null, title: 'Liked Songs' })).toMatchObject({ id: 'liked', kind: 'liked' });
    expect(donationFor({ type: 'mix', id: 'm1', title: 'Mix 1' })).toEqual({ id: 'mix:m1', kind: 'mix', title: 'Mix 1' });
    expect(donationFor({ type: 'search', id: null, title: 'halo' })).toBeNull();
    expect(donationFor({ type: 'mix', id: 'm1', title: null })).toBeNull();
    expect(donationFor(null)).toBeNull();
  });

  it('enriches donations with artist subtitle and cover artwork when available', () => {
    const art = { id: '00000000-0000-4000-8000-000000000001', color: '#7862b4', thumbhash: null };
    const playing: TrackSummary = { ...track('t1'), album: { id: 'a1', title: 'Harbor', artwork: art } as TrackSummary['album'] };
    expect(donationFor({ type: 'album', id: 'a1', title: 'Harbor' }, {
      track: playing,
      serverUrl: 'https://music.example.com',
      keptArtwork: id => id === art.id ? 'file:///downloads/a1.jpg' : null,
    })).toEqual({
      id: 'album:a1',
      kind: 'album',
      title: 'Harbor',
      subtitle: 'Mira Vale',
      artwork: `${art.id}.jpg`,
      artworkUrl: 'file:///downloads/a1.jpg',
    });
  });
});

describe('CarPlay music requests', () => {
  it('routes explicit selections, Liked Songs and Shuffle Library here while keeping transport shared', async () => {
    const song = track('requested');
    const { deps, actions } = setup({
      catalog: { track: async () => song, tracks: async () => page([song]) },
      userdata: { likes: async () => page([song]) },
    }, { carPlay: true });
    await runIntent('play', { item: { kind: 'track', id: 'track:requested' } }, deps);
    await runIntent('play', { item: { kind: 'liked', id: 'liked' } }, deps);
    await runIntent('shuffleLibrary', {}, deps);
    expect(actions.playHere).toHaveBeenCalledTimes(3);
    expect(actions.playHere).toHaveBeenLastCalledWith([song], expect.objectContaining({ shuffle: true }));
    expect(actions.playTracks).not.toHaveBeenCalled();
    await runIntent('resume', {}, deps);
    expect(actions.play).toHaveBeenCalledOnce();
    expect(actions.resumeHere).not.toHaveBeenCalled();
  });

  it('declines rejected playHere and resumeHere commands without falling back to the active device', async () => {
    const { deps, actions } = setup({ catalog: { track: async () => track('1') } });
    actions.playHere.mockReturnValue(false);
    actions.resumeHere.mockReturnValue(false);
    await expect(runIntent('resumeHere', {}, deps)).rejects.toThrow(intentText.failed);
    await expect(runIntent('playSuggestion', { item: { kind: 'track', id: 'track:1' } }, deps)).rejects.toThrow(intentText.failed);
    expect(actions.playTracks).not.toHaveBeenCalled();
    expect(actions.play).not.toHaveBeenCalled();
  });

  it('searches and plays a SiriKit fallback as a single request, still respecting cancellation', async () => {
    const song = track('1');
    const controller = new AbortController();
    const find = vi.fn(async () => ({ library: results({ tracks: [song] }), catalog: null, catalogStatus: 'ready' }));
    const { deps, actions } = setup({ search: { find }, catalog: { track: async () => song } }, { signal: controller.signal });
    await runIntent('playSearch', { query: song.title }, deps);
    expect(actions.playHere).toHaveBeenCalledOnce();
    const cancelled = runIntent('playSearch', { query: song.title }, deps);
    controller.abort();
    await expect(cancelled).rejects.toThrow(intentText.failed);
    expect(actions.playHere).toHaveBeenCalledOnce();
  });

  it('forwards abort signal to playlist, track, mix, and liked-songs requests', async () => {
    const controller = new AbortController();
    const { signal } = controller;
    const song = track('t1');
    const playlist = vi.fn(async () => ({ id: 'pl1', name: 'Road', items: [{ track: song }] }));
    const trackApi = vi.fn(async () => song);
    const mixApi = vi.fn(async () => ({
      id: 'm1', name: 'Daily', description: 'Daily mix', artworks: [], trackCount: 1, durationMs: 1000,
      generatedAt: '2026-11-01T00:00:00.000Z', seed: null, liked: false, custom: false, tracks: [song],
    }));
    const likes = vi.fn(async (_type: string, query: { cursor?: string }) => (query.cursor ? page([track('t2')]) : page([song], 'next')));
    const { deps } = setup({
      userdata: { playlist, likes },
      catalog: { track: trackApi },
      radio: { mix: mixApi },
    }, { signal });

    await runIntent('play', { item: { id: 'playlist:pl1', kind: 'playlist', title: 'Road' } }, deps);
    await runIntent('play', { item: { id: 'track:t1', kind: 'track', title: 'Song t1' } }, deps);
    await runIntent('play', { item: { id: 'mix:m1', kind: 'mix', title: 'Daily' } }, deps);
    await runIntent('play', { item: { id: 'liked', kind: 'liked', title: 'Liked Songs' } }, deps);

    expect(playlist).toHaveBeenCalledWith('pl1', { signal });
    expect(trackApi).toHaveBeenCalledWith('t1', {}, { signal });
    expect(mixApi).toHaveBeenCalledWith('m1', { signal });
    expect(likes).toHaveBeenNthCalledWith(1, 'track', { limit: 200 }, { signal });
    expect(likes).toHaveBeenNthCalledWith(2, 'track', { cursor: 'next', limit: 200 }, { signal });

    await runIntent('lookup', { ids: ['playlist:pl1', 'track:t1', 'mix:m1'] }, deps);
    expect(playlist).toHaveBeenLastCalledWith('pl1', { signal });
    expect(trackApi).toHaveBeenLastCalledWith('t1', {}, { signal });
    expect(mixApi).toHaveBeenLastCalledWith('m1', { signal });
  });
});
