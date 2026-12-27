import type { QueueEntry, TrackSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import {
  queueDropTarget, QueueItemCache, queueItemEntry, queueItemId, queueListSnapshot, queueMoveIndex, queueMoveNotice, queueNear, queuePosition, queueStep,
  shownUpcomingParts, type QueueListInput,
} from './queueList';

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
  const tracks = new Map(['h1', 'h2', 'p1', 'p2', 'm1', 'm2', 'q1', 'q2', 'q3', 'a1'].map(id => [id, track(id)]));
  return {
    queue: {
      history: [entry('h1'), entry('h2')],
      playedInCycle: [],
      manual: [entry('m1'), entry('m2')],
      queue: [entry('q1'), entry('q2'), entry('q3')],
      autoplayQueue: [entry('a1')],
    },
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
  it('lays the queue out as Apple Music does: history, the song playing, the toggles, Next in queue, Next from, Autoplay', () => {
    const { snapshot } = queueListSnapshot(input());
    expect(snapshot.sections.map(section => [section.id, section.header ?? null, section.items])).toEqual([
      ['history', 'heading:history', ['h:h1', 'h:h2']],
      ['now', null, ['now']],
      ['controls', 'toggles', []],
      ['manual', 'heading:manual', ['m:m1', 'm:m2']],
      ['upNext', 'heading:upNext', ['q:q1', 'q:q2', 'q:q3']],
      ['autoplay', 'heading:autoplay', ['a:a1']],
    ]);
    // It rests on the song playing, and settles there or a screen into the history.
    expect(snapshot).toMatchObject({ home: 'now', snapsToHome: true, bottomPadding: 8 });
  });

  it('pins each heading as the page did: History until the song playing, the lists under the toggles until the next one pushes them off', () => {
    const sections = Object.fromEntries(queueListSnapshot(input()).snapshot.sections.map(section => [section.id, section]));
    expect(sections.history).toMatchObject({ pin: { limit: 'section' }, clip: true });
    expect(sections.controls).toMatchObject({ headerKind: 'toggles', pin: { limit: 'none' } });
    expect(sections.manual).toMatchObject({ pin: { below: 'toggles', limit: 'section', fades: true }, clip: true, reorder: true });
    expect(sections.upNext).toMatchObject({ pin: { below: 'toggles', limit: 'section', fades: true }, clip: true, reorder: true });
    expect(sections.autoplay).toMatchObject({ pin: { below: 'toggles', limit: 'none' }, clip: true });
    // History rows play again rather than move; a lone suggestion moves up into the lists above.
    expect(sections.history!.reorder).toBeUndefined();
    expect(sections.autoplay!.reorder).toBe(true);
    // Rows of the three move between them.
    for (const id of ['manual', 'upNext', 'autoplay']) expect(sections[id]).toMatchObject({ moveGroup: 'upcoming' });
    expect(sections.history).not.toHaveProperty('moveGroup');
  });

  it('rests on the toggles where the player keeps the song playing beside the queue, and does not snap without a history', () => {
    const { snapshot, items } = queueListSnapshot(input({ nowPlaying: null, queue: { history: [], manual: [], queue: [entry('q1')], autoplayQueue: [] } }));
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
      actions: [{ id: 'queue:up', title: 'Move up' }, { id: 'queue:down', title: 'Move down' }, { id: 'queue:remove', title: 'Remove from queue' }],
      leading: ['last'], trailing: ['remove'],
    });
    // The first row of Next from moves up into Next in queue; history rows have no place to move to.
    expect(items['q:q2']).toMatchObject({ actions: [{ id: 'queue:up' }, { id: 'queue:down' }, { id: 'queue:remove' }] });
    expect(items['h:h1']).not.toHaveProperty('actions');
  });

  it('gives each row its song\'s heart, filled once liked', () => {
    const heart = (song: TrackSummary) => ({ icon: song.id === 'q2' ? 'heart.fill' as const : 'heart' as const, label: song.title, selected: song.id === 'q2',
      ...song.id === 'q2' ? { tone: 'liked' as const } : {} });
    const { items } = queueListSnapshot(input({ heart }));
    expect(items['q:q2']).toMatchObject({ heart: { icon: 'heart.fill', selected: true, tone: 'liked' } });
    expect(items['q:q1']).toMatchObject({ heart: { icon: 'heart', selected: false } });
    expect(items['h:h1']).toMatchObject({ heart: { icon: 'heart' } });
    // A row still loading has no song to like.
    expect(queueListSnapshot(input({ heart, track: () => undefined })).items['q:q1']).not.toHaveProperty('heart');
  });

  it('says a row is loading until its song arrives, and still lets a queued one be moved or removed', () => {
    const { items } = queueListSnapshot(input({ track: () => undefined }));
    expect(items['q:q1']).toEqual({
      kind: 'queue', title: 'Loading…', titleTone: 'pending', label: 'Loading…', menu: true, menuLabel: 'More options for this song',
      actions: [{ id: 'queue:up', title: 'Move up' }, { id: 'queue:down', title: 'Move down' }, { id: 'queue:remove', title: 'Remove from queue' }],
      trailing: ['remove'],
    });
    // A history row without its song can only be taken out of the history; nothing to queue yet.
    expect(items['h:h1']).toEqual({ kind: 'queue', title: 'Loading…', titleTone: 'pending', label: 'Loading…', trailing: ['removeHistory'] });
    // Offline, it says why it is empty.
    expect(queueListSnapshot(input({ track: () => undefined, offline: true })).items['h:h1'])
      .toMatchObject({ title: 'Song not loaded', detail: 'Needs a connection', label: 'Song not loaded, Needs a connection' });
  });

  it('grays a row that will be skipped, and names who added it in a listening session', () => {
    const { items } = queueListSnapshot(input({
      canPlay: candidate => candidate.id !== 'q2',
      addedBy: candidate => candidate.id === 'q3' ? 'Sam' : null,
      queue: { history: [], manual: [], queue: [entry('q1', { state: 'failed' }), entry('q2'), entry('q3')], autoplayQueue: [] },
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

  it('heads Next in queue with its count and Clear, and Next from with what plays', () => {
    const { items } = queueListSnapshot(input());
    expect(items['heading:manual']).toEqual({
      kind: 'heading', title: 'Next in queue', detail: '2 songs', action: { id: 'clear', label: 'Clear', spoken: 'Clear queue' },
    });
    expect(items['heading:upNext']).toEqual({ kind: 'heading', title: 'Next from: Bench Album', detail: '3 songs' });
    expect(items['heading:history']).toEqual({ kind: 'heading', title: 'History', action: { id: 'clear', label: 'Clear', spoken: 'Clear queue history' } });
    // Nothing queued by hand: no Next in queue at all.
    const plain = queueListSnapshot(input({ queue: { history: [], manual: [], queue: [entry('q1')], autoplayQueue: [] } }));
    expect(plain.snapshot.sections.map(section => section.id)).not.toContain('manual');
    expect(plain.items['heading:manual']).toBeUndefined();
    expect(plain.items['heading:upNext']).toMatchObject({ detail: '1 song' });
    // Nothing left in the context: no Next from heading over nothing, whether songs are queued by hand or not.
    const empty = queueListSnapshot(input({ queue: { history: [], manual: [], queue: [], autoplayQueue: [] }, modes: { shuffle: false, repeat: 'off', autoplay: true, context: null } }));
    expect(empty.items['heading:upNext']).toBeUndefined();
    expect(empty.snapshot.sections.map(section => section.id)).toEqual(['now', 'controls', 'autoplay']);
    const handOnly = queueListSnapshot(input({ queue: { history: [], manual: [entry('m1')], queue: [], autoplayQueue: [] } }));
    expect(handOnly.items['heading:upNext']).toBeUndefined();
    expect(handOnly.snapshot.sections.map(section => section.id)).toEqual(['now', 'controls', 'manual', 'autoplay']);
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
    expect(asked).toEqual(['history:0:h1', 'history:1:h2', 'manual:0:m1', 'manual:1:m2', 'upNext:0:q1', 'upNext:1:q2', 'upNext:2:q3', 'autoplay:0:a1']);
  });

  it('places Previous from between History and Now Playing, deduplicates against History, and caps at 30', () => {
    const { snapshot, items } = queueListSnapshot(input({
      queue: {
        history: [entry('h1'), entry('p1'), entry('p2')],
        playedInCycle: [entry('p1'), entry('p2')],
        manual: [],
        queue: [entry('q1')],
        autoplayQueue: [],
      },
    }));
    expect(snapshot.sections.map(section => [section.id, section.header ?? null, section.items])).toEqual([
      ['history', 'heading:history', ['h:h1']],
      ['previous', 'heading:previous', ['p:p1', 'p:p2']],
      ['now', null, ['now']],
      ['controls', 'toggles', []],
      ['upNext', 'heading:upNext', ['q:q1']],
      ['autoplay', 'heading:autoplay', []],
    ]);
    expect(items['heading:previous']).toEqual({ kind: 'heading', title: 'Previous from: Bench Album' });
    expect(items['p:p1']).not.toHaveProperty('actions');
    const sections = Object.fromEntries(snapshot.sections.map(section => [section.id, section]));
    expect(sections.previous).toMatchObject({ pin: { limit: 'section' }, clip: true });
    expect(sections.previous!.reorder).toBeUndefined();

    // Snaps to home even when History is empty and only Previous has entries, and caps at 30.
    const longCycle = Array.from({ length: 40 }, (_, index) => entry(`c${index}`));
    const capped = queueListSnapshot(input({
      queue: { history: [], playedInCycle: longCycle, manual: [], queue: [entry('q1')], autoplayQueue: [] },
      modes: { shuffle: false, repeat: 'off', autoplay: false, context: null },
    }));
    expect(capped.snapshot).toMatchObject({ home: 'now', snapsToHome: true });
    expect(capped.items['heading:previous']).toEqual({ kind: 'heading', title: 'Previous' });
    const previousItems = capped.snapshot.sections.find(section => section.id === 'previous')!.items;
    expect(previousItems).toHaveLength(30);
    expect(previousItems[0]).toBe('p:c10');
    expect(previousItems.at(-1)).toBe('p:c39');
  });
});

describe('queue row ids', () => {
  it('names each entry by its part, and back', () => {
    expect(queueItemId('upNext', 'cmd.1')).toBe('q:cmd.1');
    expect(queueItemEntry('q:cmd.1')).toEqual({ part: 'upNext', entryId: 'cmd.1' });
    expect(queueItemEntry('h:x')).toEqual({ part: 'history', entryId: 'x' });
    expect(queueItemEntry('p:x')).toEqual({ part: 'previous', entryId: 'x' });
    expect(queueItemEntry('a:x')).toEqual({ part: 'autoplay', entryId: 'x' });
    expect(queueItemEntry('m:x')).toEqual({ part: 'manual', entryId: 'x' });
    expect(queueItemEntry('now')).toBeNull();
    expect(queueItemEntry('heading:upNext')).toBeNull();
  });

  it('finds where a queued entry sits now, for its menu and VoiceOver’s moves', () => {
    const { queue } = input({
      queue: { history: [entry('h1')], playedInCycle: [entry('p1')], manual: [entry('m1'), entry('m2')], queue: [entry('q1'), entry('q2'), entry('q3')], autoplayQueue: [entry('a1')] },
    });
    expect(queuePosition({ queue }, 'manual', 'm2')).toEqual({ index: 1, total: 2, list: 'manual' });
    expect(queuePosition({ queue }, 'upNext', 'q2')).toEqual({ index: 1, total: 3, list: 'context' });
    expect(queuePosition({ queue }, 'autoplay', 'a1')).toEqual({ index: 0, total: 1, list: 'autoplay' });
    expect(queuePosition({ queue }, 'history', 'h1')).toBeUndefined();
    expect(queuePosition({ queue }, 'previous', 'p1')).toBeUndefined();
    expect(queuePosition({ queue }, 'upNext', 'gone')).toBeUndefined();
  });
});

describe('queueMoveIndex', () => {
  const entries = ['a', 'b', 'c', 'd'].map(id => ({ id }));

  it('places a dragged entry after the one it now follows, in the list as it is now', () => {
    expect(queueMoveIndex(entries, 'a', 'c')).toBe(2);
    expect(queueMoveIndex(entries, 'd', 'a')).toBe(1);
    expect(queueMoveIndex(entries, 'c', null)).toBe(0);
    expect(queueMoveIndex(entries, 'b', 'd')).toBe(3);
  });

  it('counts against the list after it changed during the drag, not the index the drag saw', () => {
    // The drag put "d" after "b" in [a, b, c, d]; meanwhile "a" played and left the list.
    expect(queueMoveIndex([{ id: 'b' }, { id: 'c' }, { id: 'd' }], 'd', 'b')).toBe(1);
  });

  it('does nothing when the entry is already there, or it or its neighbour has left', () => {
    expect(queueMoveIndex(entries, 'b', 'a')).toBeNull();
    expect(queueMoveIndex(entries, 'a', null)).toBeNull();
    expect(queueMoveIndex(entries, 'gone', 'a')).toBeNull();
    expect(queueMoveIndex(entries, 'a', 'gone')).toBeNull();
  });
});

describe('moving between Next in queue, Next from and Autoplay', () => {
  const sections = (overrides: Partial<QueueListInput> = {}) =>
    Object.fromEntries(queueListSnapshot(input(overrides)).snapshot.sections.map(section => [section.id, section]));

  it('gives the only song of Next in queue a handle while Next from or Autoplay has songs', () => {
    const one = sections({ queue: { history: [], manual: [entry('m1')], queue: [entry('q1'), entry('q2')], autoplayQueue: [entry('a1')] } });
    expect(one.manual).toMatchObject({ items: ['m:m1'], reorder: true, moveGroup: 'upcoming' });
    expect(one.upNext).toMatchObject({ reorder: true });
    expect(one.autoplay).toMatchObject({ reorder: true });
    // With only Autoplay's songs after it.
    expect(sections({ queue: { history: [], manual: [entry('m1')], queue: [], autoplayQueue: [entry('a1')] } }).manual).toMatchObject({ reorder: true });
  });

  it('gives no handles where there is nowhere to move a song', () => {
    const alone = sections({ queue: { history: [entry('h1')], manual: [entry('m1')], queue: [], autoplayQueue: [entry('a1')] }, modes: { ...input().modes, autoplay: false } });
    expect(alone.manual!.reorder).toBe(false);
    // Autoplay off: its songs are hidden, and take none dragged in.
    expect(alone.autoplay!.reorder).toBe(false);
    expect(alone.history).not.toHaveProperty('reorder');
  });

  it('lists the parts a song can move into, top to bottom', () => {
    const queue = input().queue;
    expect(shownUpcomingParts(queue, true)).toEqual(['manual', 'upNext', 'autoplay']);
    expect(shownUpcomingParts(queue, false)).toEqual(['manual', 'upNext']);
    expect(shownUpcomingParts({ ...queue, manual: [] }, true)).toEqual(['upNext', 'autoplay']);
  });

  it('places a song dropped into another part after the row it follows there', () => {
    const queue = { history: [], manual: [entry('m1')], queue: [entry('q1'), entry('q2')], autoplayQueue: [entry('a1'), entry('a2')] };
    // The only song of Next in queue, down into Next from (emptying Next in queue).
    expect(queueDropTarget(queue, { part: 'manual', entryId: 'm1' }, 'upNext', 'q1')).toEqual({ part: 'upNext', index: 1 });
    expect(queueDropTarget(queue, { part: 'manual', entryId: 'm1' }, 'upNext', null)).toEqual({ part: 'upNext', index: 0 });
    // Up from Next from and from Autoplay into Next in queue.
    expect(queueDropTarget(queue, { part: 'upNext', entryId: 'q2' }, 'manual', null)).toEqual({ part: 'manual', index: 0 });
    expect(queueDropTarget(queue, { part: 'autoplay', entryId: 'a2' }, 'manual', 'm1')).toEqual({ part: 'manual', index: 1 });
    // From Autoplay into the end of Next from.
    expect(queueDropTarget(queue, { part: 'autoplay', entryId: 'a1' }, 'upNext', 'q2')).toEqual({ part: 'upNext', index: 2 });
    // Within its own part, as before.
    expect(queueDropTarget(queue, { part: 'upNext', entryId: 'q1' }, 'upNext', 'q2')).toEqual({ part: 'upNext', index: 1 });
    expect(queueDropTarget(queue, { part: 'upNext', entryId: 'q1' }, 'upNext', null)).toBeNull();
  });

  it('drops nothing the queue no longer has, and nothing from the history', () => {
    const queue = { history: [entry('h1')], manual: [entry('m1')], queue: [entry('q1')], autoplayQueue: [] };
    expect(queueDropTarget(queue, { part: 'manual', entryId: 'gone' }, 'upNext', null)).toBeNull();
    expect(queueDropTarget(queue, { part: 'manual', entryId: 'm1' }, 'upNext', 'gone')).toBeNull();
    expect(queueDropTarget(queue, { part: 'history', entryId: 'h1' }, 'upNext', null)).toBeNull();
  });

  it('steps a song up or down, across into the part shown next to it', () => {
    const queue = { history: [], manual: [entry('m1')], queue: [entry('q1'), entry('q2')], autoplayQueue: [entry('a1')] };
    expect(queueStep(queue, true, 'upNext', 'q2', 'up')).toEqual({ part: 'upNext', index: 0 });
    expect(queueStep(queue, true, 'upNext', 'q1', 'up')).toEqual({ part: 'manual', index: 1 });
    expect(queueStep(queue, true, 'manual', 'm1', 'down')).toEqual({ part: 'upNext', index: 0 });
    expect(queueStep(queue, true, 'upNext', 'q2', 'down')).toEqual({ part: 'autoplay', index: 0 });
    expect(queueStep(queue, true, 'autoplay', 'a1', 'up')).toEqual({ part: 'upNext', index: 2 });
    // Nothing above Next in queue, nothing below hidden suggestions.
    expect(queueStep(queue, true, 'manual', 'm1', 'up')).toBeNull();
    expect(queueStep(queue, false, 'upNext', 'q2', 'down')).toBeNull();
    // Next in queue empty: up from Next from has nowhere to go.
    expect(queueStep({ ...queue, manual: [] }, true, 'upNext', 'q1', 'up')).toBeNull();
  });

  it('offers VoiceOver’s Move up and Move down across the parts', () => {
    const { items } = queueListSnapshot(input({ queue: { history: [], manual: [entry('m1')], queue: [entry('q1')], autoplayQueue: [entry('a1')] } }));
    expect(items['m:m1']).toMatchObject({ actions: [{ id: 'queue:down' }, { id: 'queue:remove' }] });
    expect(items['q:q1']).toMatchObject({ actions: [{ id: 'queue:up' }, { id: 'queue:down' }, { id: 'queue:remove' }] });
    expect(items['a:a1']).toMatchObject({ actions: [{ id: 'queue:up' }, { id: 'queue:remove' }] });
  });

  it('says where a moved song went, with Undo', () => {
    const context = { type: 'album', id: 'album', title: 'Bench Album' } as QueueListInput['modes']['context'];
    expect(queueMoveNotice('manual', context, 'Song')).toEqual({ message: 'Moved to Next in queue', detail: 'Song' });
    expect(queueMoveNotice('upNext', context)).toEqual({ message: 'Moved to Next from: Bench Album' });
    expect(queueMoveNotice('autoplay', context, 'Song')).toEqual({ message: 'Moved to Autoplay', detail: 'Song' });
  });
});

describe('queue row swipes', () => {
  it('adds any row\'s song to the end of Next in queue from the leading edge, and removes it from the trailing edge', () => {
    const { snapshot, items } = queueListSnapshot(input({ queue: {
      history: [entry('h1'), entry('h2')], playedInCycle: [entry('p1'), entry('p2')],
      manual: [entry('m1'), entry('m2')], queue: [entry('q1')], autoplayQueue: [entry('a1')],
    } }));
    // History, Previous from, Next from and Autoplay: Add to queue, which leaves the row where it is.
    for (const id of ['h:h1', 'p:p1', 'q:q1', 'a:a1']) expect(items[id]).toMatchObject({ leading: ['last'] });
    expect(items['h:h1']).toMatchObject({ trailing: ['removeHistory'] });
    expect(items['p:p1']).toMatchObject({ trailing: ['removeHistory'] });
    expect(items['q:q1']).toMatchObject({ trailing: ['remove'] });
    expect(items['a:a1']).toMatchObject({ trailing: ['remove'] });
    // A row of Next in queue moves to its end instead of being queued twice, unless it is there already.
    expect(items['m:m1']).toMatchObject({ leading: ['end'], trailing: ['remove'] });
    expect(items['m:m2']).not.toHaveProperty('leading');
    // Both edges run their action on a full swipe, drawn as the song lists' swipes are.
    expect(snapshot.fullSwipe).toEqual(['leading', 'trailing']);
    expect(snapshot.swipes).toMatchObject({
      last: { title: 'Add to queue', icon: 'text.line.last.and.arrowtriangle.forward' },
      end: { title: 'Move to end' },
      remove: { title: 'Remove from queue', destructive: true },
      removeHistory: { title: 'Remove from history', destructive: true },
    });
  });

  it('queues only a song that plays', () => {
    const { items } = queueListSnapshot(input({
      canPlay: candidate => candidate.id !== 'q2',
      queue: { history: [entry('h1', { state: 'failed' })], manual: [], queue: [entry('q1'), entry('q2')], autoplayQueue: [] },
    }));
    expect(items['h:h1']).not.toHaveProperty('leading');
    expect(items['q:q2']).not.toHaveProperty('leading');
    expect(items['q:q2']).toMatchObject({ trailing: ['remove'] });
    expect(queueListSnapshot(input({ track: () => undefined })).items['a:a1']).not.toHaveProperty('leading');
  });

  it('keeps attribution, reordering and swipe actions for songs added by a guest', () => {
    const { snapshot, items } = queueListSnapshot(input({
      queue: { ...input().queue, manual: [entry('m1', { addedBy: 'guest' }), entry('m2')] },
      addedBy: row => row.addedBy === 'guest' ? 'Remy' : null,
    }));
    expect(snapshot.sections.find(section => section.id === 'manual')?.reorder).toBe(true);
    expect(items['m:m1']).toMatchObject({
      detail: expect.stringContaining('Added by Remy'),
      leading: ['end'],
      trailing: ['remove'],
    });
    expect(items['m:m2']).toMatchObject({ trailing: ['remove'] });
  });
});

describe('queue windowing and item cache', () => {
  it('windows built items around visible ranges while keeping all section ids, headers, nowPlaying and toggles', () => {
    const history = Array.from({ length: 200 }, (_, i) => entry(`h${i}`));
    const manual = Array.from({ length: 10 }, (_, i) => entry(`m${i}`));
    const upNext = Array.from({ length: 500 }, (_, i) => entry(`q${i}`));
    const autoplayQueue = Array.from({ length: 20 }, (_, i) => entry(`a${i}`));
    const trackMap = new Map([...history, ...manual, ...upNext, ...autoplayQueue].map(e => [e.trackId, track(e.trackId)]));
    const counts = { history: history.length, previous: 0, manual: manual.length, upNext: upNext.length, autoplay: autoplayQueue.length };
    const cache = new QueueItemCache();

    // Initial open (ranges === null): ±75 rows around home (index 200).
    const initial = queueListSnapshot(input({
      queue: { history, playedInCycle: [], manual, queue: upNext, autoplayQueue },
      track: candidate => trackMap.get(candidate.trackId),
      near: queueNear(counts, null),
      cache,
    }));
    expect(initial.snapshot.sections.find(s => s.id === 'upNext')!.items).toHaveLength(500);
    expect(initial.items.now).toBeDefined();
    expect(initial.items.toggles).toBeDefined();
    expect(initial.items['heading:history']).toBeDefined();
    expect(initial.items['heading:manual']).toBeDefined();
    expect(initial.items['heading:upNext']).toBeDefined();
    expect(initial.items['heading:autoplay']).toBeDefined();
    // Near home: tail of history, all of manual, head of upNext; far rows omitted.
    expect(initial.items['h:h199']).toBeDefined();
    expect(initial.items['h:h0']).toBeUndefined();
    expect(initial.items['m:m0']).toBeDefined();
    expect(initial.items['q:q0']).toBeDefined();
    expect(initial.items['q:q400']).toBeUndefined();

    // Scroll deep into upNext: only rows around [300, 324] ±75 are materialized.
    const scrolled = queueListSnapshot(input({
      queue: { history, playedInCycle: [], manual, queue: upNext, autoplayQueue },
      track: candidate => trackMap.get(candidate.trackId),
      near: queueNear(counts, { upNext: [300, 324] }),
      cache,
    }));
    expect(scrolled.items['q:q300']).toBeDefined();
    expect(scrolled.items['q:q225']).toBeDefined();
    expect(scrolled.items['q:q399']).toBeDefined();
    expect(scrolled.items['q:q0']).toBeUndefined();
    expect(scrolled.items['h:h199']).toBeUndefined();
    expect(scrolled.items['heading:upNext']).toBeDefined();
  });

  it('reuses unchanged ListItem and id-array references when hearting one track or advancing the queue', () => {
    const queue = {
      history: [entry('h1'), entry('h2')],
      playedInCycle: [] as QueueEntry[],
      manual: [entry('m1'), entry('m2')],
      queue: [entry('q1'), entry('q2'), entry('q3'), entry('q4')],
      autoplayQueue: [entry('a1')],
    };
    const tracks = new Map(['h1', 'h2', 'm1', 'm2', 'q1', 'q2', 'q3', 'q4', 'a1'].map(id => [id, track(id)]));
    const cache = new QueueItemCache();
    let likedId = '';
    const build = (q: typeof queue) => queueListSnapshot(input({
      queue: q,
      track: candidate => tracks.get(candidate.trackId),
      heart: song => ({ icon: song.id === likedId ? 'heart.fill' : 'heart', label: song.title, selected: song.id === likedId }),
      cache,
    }));

    const first = build(queue);
    likedId = 'q2';
    const hearted = build(queue);

    // Every section id array and every other row/heading/toggles keeps exact object identity.
    expect(hearted.snapshot.sections.find(s => s.id === 'upNext')!.items)
      .toBe(first.snapshot.sections.find(s => s.id === 'upNext')!.items);
    expect(hearted.items['q:q2']).not.toBe(first.items['q:q2']);
    expect(hearted.items['q:q1']).toBe(first.items['q:q1']);
    expect(hearted.items['q:q3']).toBe(first.items['q:q3']);
    expect(hearted.items['m:m1']).toBe(first.items['m:m1']);
    expect(hearted.items.toggles).toBe(first.items.toggles);
    expect(hearted.items['heading:upNext']).toBe(first.items['heading:upNext']);

    // Popping q1 from upNext: middle/last rows whose movement flags didn't change keep exact identity!
    const advanced = build({ ...queue, queue: queue.queue.slice(1) });
    expect(advanced.items['q:q3']).toBe(hearted.items['q:q3']);
    expect(advanced.items['q:q4']).toBe(hearted.items['q:q4']);
  });
});
