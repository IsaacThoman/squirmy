import type { TrackSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { creditEntries, queuedNotice, radioStartingNotice, ratingAction, trackActionKey, trackActions, trackLinks, type TrackActionState } from './trackActionList';

const track = (parts: Partial<TrackSummary> = {}): TrackSummary => ({
  id: 't', mbid: null, title: 'Song', artistCredit: 'Artist', artists: [{ id: 'ar', name: 'Artist' }], durationMs: 1,
  album: { id: 'al', title: 'Album', artwork: null }, disc: null, position: null,
  availability: 'server', liked: false, explicit: null, hasLyrics: false, ...parts,
} as TrackSummary);
const state = (parts: Partial<TrackActionState> = {}): TrackActionState => ({
  liked: false, playable: true, offline: false, current: null, download: undefined, onItsOwn: false, wantlist: true, ...parts,
});
const ids = (...args: Parameters<typeof trackActions>) => trackActions(...args).map(action => action.id);

describe('trackActions', () => {
  it('offers Apple Watch downloads for server files permitted for the viewer', () => {
    const paired = state({ watch: true, viewer: { role: 'member', canAcquire: true, allowsExplicit: false } });
    expect(ids(track(), paired)).toContain('downloadToWatch');
    expect(ids(track(), { ...paired, watch: false })).not.toContain('downloadToWatch');
    expect(ids(track(), { ...paired, offline: true })).not.toContain('downloadToWatch');
    expect(ids(track({ availability: 'on_demand' }), paired)).not.toContain('downloadToWatch');
    expect(ids(track({ explicit: true }), paired)).not.toContain('downloadToWatch');
    expect(ids(track({ blocked: true }), paired)).not.toContain('downloadToWatch');
  });

  it('offers Continue from here first, only for the song playing from another list', () => {
    expect(ids(track(), state({ current: 'playing' }), { continueHere: true })[0]).toBe('continue');
    expect(ids(track(), state({ current: 'playing' }))).not.toContain('continue');
  });


  it('opens a song’s similar mix beside Start radio even when transport cannot play', () => {
    const actions = trackActions(track(), state({ playable: false }));
    const radioAt = actions.findIndex(action => action.id === 'radio');
    expect(radioAt).toBeGreaterThanOrEqual(0);
    expect(actions[radioAt + 1]).toEqual({
      id: 'similarSongs', title: 'Similar songs', icon: 'waveform', page: { page: 'songs', id: 'similar-track~t' },
    });
  });

  it('opens similar mixes only online for seeds available to the viewer on the server', () => {
    const requester = { role: 'member', canAcquire: true } as const;
    expect(ids(track(), state({ offline: true }))).not.toContain('similarSongs');
    expect(ids(track({ availability: 'none' }), state({ playable: true }))).not.toContain('similarSongs');
    expect(ids(track({ availability: 'on_demand' }), state())).not.toContain('similarSongs');
    expect(ids(track({ availability: 'on_demand' }), state({ viewer: requester }))).toContain('similarSongs');
    expect(ids(track({ explicit: true }), state({ viewer: { ...requester, allowsExplicit: false } }))).not.toContain('similarSongs');
    expect(ids(track(), state({ viewer: { ...requester, blockedArtistIds: ['ar'] } }))).not.toContain('similarSongs');
  });

  it('offers stars after the heart only to a user who shows ratings', () => {
    expect(ids(track(), state())).not.toContain('rating');
    expect(ids(track(), state({ ratings: true })).slice(3, 5)).toEqual(['like', 'rating']);
    expect(ids(track(), state({ ratings: true, offline: true }))).not.toContain('rating');
  });

  it('opens the credits of a song that has some', () => {
    const credits = [{ artist: { id: 'p', name: 'Producer' }, role: 'producer' as const }];
    expect(ids(track(), state())).not.toContain('credits');
    expect(trackActions(track({ credits }), state()).find(action => action.id === 'credits')?.href)
      .toEqual({ pathname: '/track-credits', params: { id: 't', albumId: 'al' } });
  });

  it('offers everything for a playable track on the server', () => {
    expect(ids(track(), state())).toEqual(['play', 'next', 'last', 'like', 'download', 'playlist', 'radio', 'similarSongs', 'album', 'artist', 'blockTrack', 'blockArtist']);
  });

  it('offers Share after the radio while the server allows links, online only', () => {
    expect(ids(track(), state({ sharing: true }))).toEqual(['play', 'next', 'last', 'like', 'download', 'playlist', 'radio', 'similarSongs', 'share', 'album', 'artist', 'blockTrack', 'blockArtist']);
    // A gray song can be shared too: the page shows it as not available.
    expect(ids(track({ availability: 'none' }), state({ sharing: true, playable: false }))).toContain('share');
    expect(ids(track(), state({ sharing: true, offline: true }))).not.toContain('share');
  });

  it('offers to add a song to the wantlist, or to take it off once it is on it', () => {
    const gray = track({ availability: 'none' });
    expect(ids(gray, state({ playable: false }))).toContain('want');
    expect(ids(gray, state({ playable: false, wanted: true }))).toContain('unwant');
    expect(ids(gray, state({ playable: false, wanted: true }))).not.toContain('want');
  });

  it('leaves out Go to album on that album\'s own page', () => {
    expect(ids(track(), state(), { album: 'al' })).not.toContain('album');
    expect(ids(track(), state(), { album: 'other' })).toContain('album');
  });

  it('leaves out Go to artist for the artist whose page it is on, naming any other', () => {
    expect(ids(track(), state(), { artist: track().artists[0]!.id })).not.toContain('artist');
    const featured = track({ artistCredit: 'Lead feat. Guest', artists: [{ id: 'lead', name: 'Lead' }, { id: 'guest', name: 'Guest' }] });
    expect(trackActions(featured, state(), { artist: 'lead' }).filter(action => action.id === 'artist').map(action => action.title)).toEqual(['Go to Guest']);
  });

  it('offers the current track only Play while paused, and never Play next', () => {
    expect(ids(track(), state({ current: 'paused' }))).toEqual(['resume', 'last', 'like', 'download', 'playlist', 'radio', 'similarSongs', 'album', 'artist', 'blockTrack', 'blockArtist', 'info']);
    expect(trackActions(track(), state({ current: 'paused' }))[0]?.title).toBe('Play');
    expect(ids(track(), state({ current: 'playing' }))).toEqual(['last', 'like', 'download', 'playlist', 'radio', 'similarSongs', 'album', 'artist', 'blockTrack', 'blockArtist', 'info']);
  });

  it('offers Track info for the current track only, as a sheet', () => {
    expect(trackActions(track(), state({ current: 'playing' })).at(-1)).toEqual({ id: 'info', title: 'Track info', icon: 'info.circle', sheet: true, href: '/track-info' });
    expect(ids(track(), state())).not.toContain('info');
    // Offline too: it says what the device playing reported, which needs no server.
    expect(ids(track(), state({ current: 'paused', offline: true }))).toContain('info');
  });

  it('has one library entry that flips the heart', () => {
    const library = (liked: boolean) => trackActions(track(), state({ liked }))
      .filter(action => action.id === 'like' || action.id === 'unlike');
    expect(library(false)).toEqual([{ id: 'like', title: 'Save to library', icon: 'heart' }]);
    expect(library(true)).toEqual([{ id: 'unlike', title: 'Remove from library', icon: 'heart.slash' }]);
  });

  it('says on the library and wantlist entries that the server refused the last change, and tries it again', () => {
    const entry = (parts: Partial<TrackActionState>, gray = false) => trackActions(track(gray ? { availability: 'none' } : {}), state(parts))
      .filter(action => ['like', 'unlike', 'want', 'unwant'].includes(action.id));
    // A refused save was set back, so the entry saves again.
    expect(entry({ likeFailure: true })).toEqual([{ id: 'like', title: 'Couldn’t save to library. Try again', icon: 'exclamationmark.circle' }]);
    expect(entry({ liked: true, likeFailure: false })).toEqual([{ id: 'unlike', title: 'Couldn’t remove from library. Try again', icon: 'exclamationmark.circle' }]);
    expect(entry({ playable: false, wantFailure: true }, true)[1]).toEqual({ id: 'want', title: 'Couldn’t add to wantlist. Try again', icon: 'exclamationmark.circle' });
    expect(entry({ playable: false, wanted: true, wantFailure: false }, true)[1]).toEqual({ id: 'unwant', title: 'Couldn’t remove from wantlist. Try again', icon: 'exclamationmark.circle' });
  });

  it('lets a gray track only be saved, wanted, opened, and its artist blocked', () => {
    expect(ids(track({ availability: 'none' }), state({ playable: false }))).toEqual(['like', 'want', 'album', 'artist', 'blockTrack', 'blockArtist']);
  });

  it('starts a radio only from a song the server plays for this user', () => {
    const requester = { role: 'member', canAcquire: true } as const;
    const member = { role: 'member', canAcquire: false } as const;
    expect(ids(track({ availability: 'on_demand' }), state({ viewer: requester }))).toContain('radio');
    // Downloaded before the server let the file go: it plays here, but the server has no radio from it.
    expect(ids(track({ availability: 'on_demand' }), state({ viewer: member }))).not.toContain('radio');
    expect(ids(track({ availability: 'none' }), state({ viewer: requester }))).not.toContain('radio');
  });

  it('downloads a song the server does not have yet only for someone who may have it fetched', () => {
    const requester = { role: 'member', canAcquire: true } as const;
    const member = { role: 'member', canAcquire: false } as const;
    expect(ids(track({ availability: 'on_demand' }), state({ viewer: requester }))).toContain('download');
    expect(ids(track({ availability: 'on_demand' }), state({ viewer: member }))).not.toContain('download');
    expect(ids(track({ availability: 'none' }), state({ viewer: requester }))).not.toContain('download');
  });

  it('offers no wantlist when the server has it off', () => {
    expect(ids(track({ availability: 'none' }), state({ playable: false, wantlist: false }))).toEqual(['like', 'album', 'artist', 'blockTrack', 'blockArtist']);
  });

  it('offers Unblock artist when the track artist is blocked', () => {
    const viewer = { role: 'member' as const, canAcquire: false, blockedArtistIds: ['ar'] };
    const blocked = trackActions(track(), state({ playable: false, viewer }));
    expect(blocked.find(action => action.id === 'unblockArtist')).toMatchObject({ title: 'Unblock artist', artistRef: { id: 'ar', name: 'Artist' } });
    expect(blocked.some(action => action.id === 'blockArtist')).toBe(false);
  });

  it('offers Block song, worded like the artist’s entry, and Unblock song once it is blocked', () => {
    expect(trackActions(track(), state()).find(action => action.id === 'blockTrack')).toEqual({ id: 'blockTrack', title: 'Block song', icon: 'nosign' });
    const blocked = trackActions(track({ blocked: true }), state({ playable: false }));
    expect(blocked.find(action => action.id === 'unblockTrack')).toEqual({ id: 'unblockTrack', title: 'Unblock song', icon: 'nosign' });
    expect(blocked.some(action => action.id === 'blockTrack')).toBe(false);
    // Gray by choice, not for want of a file: nothing offers to fetch it, nor plays it.
    expect(ids(track({ blocked: true, availability: 'on_demand' }), state({ playable: false }))).toEqual(['like', 'album', 'artist', 'unblockTrack', 'blockArtist']);
    // Offline nothing that needs the server is offered.
    expect(ids(track({ blocked: true }), state({ playable: false, offline: true }))).not.toContain('unblockTrack');
  });

  it('offers neither Go to artist nor Block artist on that artist’s own page', () => {
    expect(ids(track(), state(), { artist: 'ar' })).not.toContain('artist');
    expect(ids(track(), state(), { artist: 'ar' })).not.toContain('blockArtist');
    expect(ids(track(), state(), { album: 'al' })).not.toContain('album');
  });

  it('lists each credit once, grouped by role, with the artist it opens', () => {
    const credits = [
      { artist: { id: 'p', name: 'Pat' }, role: 'producer' as const },
      { artist: { id: 'd', name: 'Dee' }, role: 'performer' as const, instrument: 'Bass' },
    ];
    expect(creditEntries(track({ credits }))).toEqual([
      { key: 'producer:p:Pat', name: 'Pat', role: 'Producer', artistId: 'p' },
      { key: 'performer:d:Dee · Bass', name: 'Dee · Bass', role: 'Performer', artistId: 'd' },
    ]);
    expect(creditEntries(track())).toEqual([]);
  });

  it('leaves out what needs the server while offline', () => {
    expect(ids(track(), state({ offline: true }))).toEqual(['play', 'next', 'last', 'like', 'album', 'artist']);
  });

  it('removes or retries only a download made on its own', () => {
    const done = { state: 'done', bytes: 1, gone: false } as const;
    expect(ids(track(), state({ download: done, onItsOwn: true }))).toContain('removeDownload');
    expect(ids(track(), state({ download: done, onItsOwn: false }))).not.toContain('removeDownload');
    expect(ids(track(), state({ download: { state: 'failed', error: 'x' }, onItsOwn: true }))).toContain('retryDownload');
  });

  it('offers a page for each of the track\'s artists', () => {
    const featured = track({ artistCredit: 'Lead feat. Guest', artists: [{ id: 'lead', name: 'Lead' }, { id: 'guest', name: 'Guest' }] });
    const artists = trackActions(featured, state()).filter(action => action.id === 'artist');
    expect(artists.map(action => [action.title, action.page])).toEqual([
      ['Go to Lead', { page: 'artist', id: 'lead' }],
      ['Go to Guest', { page: 'artist', id: 'guest' }],
    ]);
    expect(new Set(artists.map(trackActionKey)).size).toBe(2);
    expect(trackActions(track(), state()).find(action => action.id === 'artist')?.title).toBe('Go to artist');
  });

  it('offers the library entry for a collection song or one of a saved album too', () => {
    for (const inLibrary of [true, false]) {
      expect(ids(track({ inLibrary }), state())).toContain('like');
      expect(ids(track({ inLibrary: true }), state({ liked: true }))).toContain('unlike');
    }
  });

  it('keeps the library entry offline, where the heart waits for the server', () => {
    expect(ids(track(), state({ offline: true, liked: true }))).toContain('unlike');
  });

  it('links to the album and artist pages without fixing the tab', () => {
    const actions = trackActions(track(), state());
    expect(actions.find(action => action.id === 'album')?.page).toEqual({ page: 'album', id: 'al' });
    expect(actions.find(action => action.id === 'artist')?.page).toEqual({ page: 'artist', id: 'ar' });
  });

  it('offers removal from the playlist the track is shown in, online only', () => {
    const playlist = { id: 'p', itemId: 'i' };
    expect(ids(track(), state(), { playlist }).at(-1)).toBe('remove');
    expect(ids(track(), state({ offline: true }), { playlist })).not.toContain('remove');
  });
});

describe('trackLinks', () => {
  it('leads to the album and each credited artist, naming each', () => {
    const featured = track({ artists: [{ id: 'lead', name: 'Lead' }, { id: 'guest', name: 'Guest' }] });
    expect(trackLinks(featured).map(link => [link.id, link.subtitle, link.page])).toEqual([
      ['album', 'Album', { page: 'album', id: 'al' }],
      ['artist', 'Lead', { page: 'artist', id: 'lead' }],
      ['artist', 'Guest', { page: 'artist', id: 'guest' }],
    ]);
  });

  it('leaves out what does not exist', () => {
    expect(trackLinks(track({ album: null })).map(link => link.id)).toEqual(['artist']);
    expect(trackLinks(track({ album: null, artists: [] }))).toEqual([]);
  });
});

describe('queuedNotice and radioStartingNotice', () => {
  it('says where a queued song went, and names it under that', () => {
    expect(queuedNotice('Song', 'next')).toEqual({ message: 'Playing next', detail: 'Song' });
    expect(queuedNotice('Song', 'last')).toEqual({ message: 'Added to queue', detail: 'Song' });
  });

  it('says a radio is on its way, as the web does', () => {
    expect(radioStartingNotice).toEqual({ message: 'Starting radio…' });
  });
});

describe('ratingAction', () => {
  it('lists 5 to 1 stars with the song\'s own checked, and No rating once it has one', () => {
    const unrated = ratingAction({ rating: null });
    expect(unrated.title).toBe('Rating');
    expect(unrated.children?.map(child => [child.title, child.rating, Boolean(child.checked)])).toEqual([
      ['5 stars', 5, false], ['4 stars', 4, false], ['3 stars', 3, false], ['2 stars', 2, false], ['1 star', 1, false],
    ]);
    const rated = ratingAction({ rating: 4 });
    expect(rated.title).toBe('Rating: 4 stars');
    expect(rated.children?.filter(child => child.checked).map(child => child.rating)).toEqual([4]);
    expect(rated.children?.at(-1)).toMatchObject({ title: 'No rating', rating: 0 });
    expect(rated.children?.map(trackActionKey)).toEqual(['rate:5', 'rate:4', 'rate:3', 'rate:2', 'rate:1', 'rate:0']);
  });
});
