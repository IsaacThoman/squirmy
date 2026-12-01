import type { QueueEntry, TrackSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { queueItemEntry, queueItemId, queueListSnapshot, queuePosition, type QueueListInput } from './queueList';

function track(id: string, availability: TrackSummary['availability'] = 'server', artwork = true): TrackSummary {
  return {
    id, mbid: null, title: `Song ${id}`, artistCredit: 'Artist', artists: [], durationMs: 200_000,
    album: { id: `album-${id}`, title: 'Album', artwork: artwork ? { id: `art-${id}`, color: null, thumbhash: 'hash' } : null },
    disc: 1, position: 1, availability, liked: false, explicit: null, hasLyrics: false, inLibrary: false, rating: null, blocked: false,
  } as TrackSummary;
}

const entry = (id: string, extra: Partial<QueueEntry> = {}): QueueEntry => ({ id, trackId: id, albumId: null, durationMs: 1, state: 'ready', ...extra });

const nowPlaying = { kind: 'nowPlaying' as const, title: 'Playing', detail: 'Artist' };

function input(overrides: Partial<QueueListInput> = {}): QueueListInput {
  const tracks = new Map(['h1', 'h2', 'q1', 'q2', 'q3', 'a1'].map(id => [id, track(id)]));
  return {
    queue: { history: [entry('h1'), entry('h2')], queue: [entry('q1'), entry('q2'), entry('q3')], autoplayQueue: [entry('a1')] },
    modes: { shuffle: false, repeat: 'off', autoplay: true, context: { type: 'album', id: 'album', title: 'Bench Album' } as QueueListInput['modes']['context'] },
    nowPlaying,
    track: candidate => tracks.get(candidate.trackId),
    canPlay: () => true,
    offline: false,
    viewer: null,
    addedBy: () => null,
    cover: artwork => ({ uri: `https://server/art/${artwork.id}/300.webp`, key: `${artwork.id}:300.webp`, thumbhash: artwork.thumbhash ?? undefined }),
    ...overrides,
  };
}

describe('queueListSnapshot', () => {
  it('lays the queue out as Apple Music does: history, the song playing, the toggles, Up next, Autoplay', () => {
    const { snapshot } = queueListSnapshot(input());
    expect(snapshot.sections.map(section => [section.id, section.header ?? null, section.items])).toEqual([
      ['history', 'heading:history', ['h:h1', 'h:h2']],
      ['now', null, ['now']],
      ['controls', 'toggles', []],
      ['upNext', 'heading:upNext', ['q:q1', 'q:q2', 'q:q3']],
      ['autoplay', 'heading:autoplay', ['a:a1']],
    ]);
    // It rests on the song playing, and settles there or a screen into the history.
    expect(snapshot).toMatchObject({ home: 'now', snapsToHome: true, bottomPadding: 8 });
  });

  it('pins each heading as the page did: History until the song playing, Up next under the toggles until Autoplay pushes it off', () => {
    const sections = Object.fromEntries(queueListSnapshot(input()).snapshot.sections.map(section => [section.id, section]));
    expect(sections.history).toMatchObject({ pin: { limit: 'section' }, clip: true });
    expect(sections.controls).toMatchObject({ headerKind: 'toggles', pin: { limit: 'none' } });
    expect(sections.upNext).toMatchObject({ pin: { below: 'toggles', limit: 'section', fades: true }, clip: true, reorder: true });
    expect(sections.autoplay).toMatchObject({ pin: { below: 'toggles', limit: 'none' }, clip: true });
    // History rows play again rather than move; a lone suggestion has nowhere to go.
    expect(sections.history!.reorder).toBeUndefined();
    expect(sections.autoplay!.reorder).toBe(false);
  });

  it('rests on the toggles where the player keeps the song playing beside the queue, and does not snap without a history', () => {
    const { snapshot, items } = queueListSnapshot(input({ nowPlaying: null, queue: { history: [], queue: [entry('q1')], autoplayQueue: [] } }));
    expect(snapshot.sections.map(section => section.id)).toEqual(['controls', 'upNext', 'autoplay']);
    expect(snapshot).toMatchObject({ home: 'toggles', snapsToHome: false });
    expect(items.now).toBeUndefined();
    expect(items['heading:history']).toBeUndefined();
  });

  it('draws a row from its song: title, artist, cover from the cache key expo-image uses, and a menu', () => {
    const { items } = queueListSnapshot(input());
    expect(items['q:q1']).toEqual({
      kind: 'queue', title: 'Song q1', detail: 'Artist',
      cover: { uri: 'https://server/art/art-q1/300.webp', key: 'art-q1:300.webp', thumbhash: 'hash' },
      label: 'Song q1, Artist', menu: true, menuLabel: 'More options for Song q1',
      actions: [{ id: 'queue:down', title: 'Move down' }, { id: 'queue:remove', title: 'Remove from queue' }],
    });
    // The middle row moves both ways; history rows have no place to move to.
    expect(items['q:q2']).toMatchObject({ actions: [{ id: 'queue:up' }, { id: 'queue:down' }, { id: 'queue:remove' }] });
    expect(items['h:h1']).not.toHaveProperty('actions');
  });

  it('says a row is loading until its song arrives, and still lets a queued one be moved or removed', () => {
    const { items } = queueListSnapshot(input({ track: () => undefined }));
    expect(items['q:q1']).toEqual({
      kind: 'queue', title: 'Loading…', titleTone: 'pending', label: 'Loading…', menu: true, menuLabel: 'More options for this song',
      actions: [{ id: 'queue:down', title: 'Move down' }, { id: 'queue:remove', title: 'Remove from queue' }],
    });
    // A history row without its song has nothing to offer.
    expect(items['h:h1']).toEqual({ kind: 'queue', title: 'Loading…', titleTone: 'pending', label: 'Loading…' });
    // Offline, it says why it is empty.
    expect(queueListSnapshot(input({ track: () => undefined, offline: true })).items['h:h1'])
      .toMatchObject({ title: 'Song not loaded', detail: 'Needs a connection', label: 'Song not loaded, Needs a connection' });
  });

  it('grays a row that will be skipped, and names who added it in a listening session', () => {
    const { items } = queueListSnapshot(input({
      canPlay: candidate => candidate.id !== 'q2',
      addedBy: candidate => candidate.id === 'q3' ? 'Sam' : null,
      queue: { history: [], queue: [entry('q1', { state: 'failed' }), entry('q2'), entry('q3')], autoplayQueue: [] },
    }));
    expect(items['q:q1']).toMatchObject({ titleTone: 'faded', detailTone: 'faded', faded: true, detail: 'Not available' });
    expect(items['q:q2']).toMatchObject({ titleTone: 'faded', faded: true });
    expect(items['q:q3']).toMatchObject({ detail: 'Artist · Added by Sam', label: 'Song q3, Artist · Added by Sam' });
    expect(items['q:q3']).not.toHaveProperty('titleTone');
  });

  it('leaves the cover to the placeholder for a song without artwork', () => {
    const { items } = queueListSnapshot(input({ track: candidate => track(candidate.trackId, 'server', false) }));
    expect(items['q:q1']).not.toHaveProperty('cover');
  });

  it('titles Up next from what plays, and offers Clear only with something to clear', () => {
    const { items } = queueListSnapshot(input());
    expect(items['heading:upNext']).toEqual({
      kind: 'heading', title: 'Continue Playing', detail: 'From Bench Album', action: { id: 'clear', label: 'Clear', spoken: 'Clear queue' },
    });
    const empty = queueListSnapshot(input({ queue: { history: [], queue: [], autoplayQueue: [] } })).items;
    expect(empty['heading:upNext']).toEqual({ kind: 'heading', title: 'Up Next', detail: 'Songs you queue appear here.' });
    expect(items['heading:history']).toEqual({ kind: 'heading', title: 'History', action: { id: 'clear', label: 'Clear' } });
  });

  it('shows the toggles as they are set, and the suggestions only while Autoplay is on', () => {
    const on = queueListSnapshot(input({ modes: { shuffle: true, repeat: 'one', autoplay: true, context: null } })).items;
    expect(on.toggles).toEqual({ kind: 'toggles', toggles: [
      { id: 'shuffle', symbol: 'shuffle', label: 'Shuffle', active: true },
      { id: 'repeat', symbol: 'repeat.1', label: 'Repeat one', active: true },
      { id: 'autoplay', symbol: 'infinity', label: 'Autoplay', active: true },
    ] });
    expect(on['heading:autoplay']).toEqual({ kind: 'heading', title: 'Autoplay', symbol: 'infinity', detail: 'Similar music will keep playing' });
    const off = queueListSnapshot(input({ modes: { shuffle: false, repeat: 'off', autoplay: false, context: null } }));
    expect(off.snapshot.sections.find(section => section.id === 'autoplay')!.items).toEqual([]);
    expect(off.items['heading:autoplay']).toEqual({
      kind: 'heading', title: 'Autoplay', symbol: 'infinity', symbolTone: 'quiet', detail: 'Turn on Autoplay to keep listening',
    });
    expect(off.items['a:a1']).toBeUndefined();
  });

  it('asks for each row’s song with its place in its part of the queue', () => {
    const asked: string[] = [];
    queueListSnapshot(input({ track: (candidate, part, index) => { asked.push(`${part}:${index}:${candidate.id}`); return undefined; } }));
    expect(asked).toEqual(['history:0:h1', 'history:1:h2', 'upNext:0:q1', 'upNext:1:q2', 'upNext:2:q3', 'autoplay:0:a1']);
  });
});

describe('queue row ids', () => {
  it('names each entry by its part, and back', () => {
    expect(queueItemId('upNext', 'cmd.1')).toBe('q:cmd.1');
    expect(queueItemEntry('q:cmd.1')).toEqual({ part: 'upNext', entryId: 'cmd.1' });
    expect(queueItemEntry('h:x')).toEqual({ part: 'history', entryId: 'x' });
    expect(queueItemEntry('a:x')).toEqual({ part: 'autoplay', entryId: 'x' });
    expect(queueItemEntry('now')).toBeNull();
    expect(queueItemEntry('heading:upNext')).toBeNull();
  });

  it('finds where a queued entry sits now, for its menu and VoiceOver’s moves', () => {
    const { queue } = input();
    expect(queuePosition({ queue }, 'upNext', 'q2')).toEqual({ index: 1, total: 3, autoplay: false });
    expect(queuePosition({ queue }, 'autoplay', 'a1')).toEqual({ index: 0, total: 1, autoplay: true });
    expect(queuePosition({ queue }, 'history', 'h1')).toBeUndefined();
    expect(queuePosition({ queue }, 'upNext', 'gone')).toBeUndefined();
  });
});
