import type { TrackSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { trackMark } from '../downloads/model';
import { songRows } from './rows';
import { movedOrder, nearRows, nearView, playlistMoveIndex, songListItem, songListSnapshot, songRowId, songRowOfId, songRowsAhead, type SongRowState } from './songListItems';

function track(id: string, extra: Partial<TrackSummary> = {}): TrackSummary {
  return {
    id, mbid: null, title: `Song ${id}`, artistCredit: 'Artist', artists: [], durationMs: 187_000,
    album: { id: 'album', title: 'Album', artwork: { id: `art-${id}`, color: null, thumbhash: null } },
    disc: 1, position: 3, availability: 'server', liked: false, explicit: null, hasLyrics: false, inLibrary: true, rating: null, blocked: false,
    ...extra,
  } as TrackSummary;
}

const idle: SongRowState = { liked: false, playable: true, current: null, loading: 'none', elsewhere: false };
const cover = { uri: 'https://server/art.jpg', key: 'art:1' };

describe('songListItem', () => {
  it('draws an album’s row: its number, no credit by the album’s artist, the spoken length, Add to queue leading and Play next trailing', () => {
    const [row] = songRows({ tracks: [track('a')], numbered: true, album: { id: 'album', artistCredit: 'Artist' } });
    const { song } = songListItem(row!, idle);
    expect(song).toEqual({
      title: 'Song a', number: '3', label: 'Play Song a by Artist, 3 minutes 7 seconds', editLabel: 'Song a by Artist',
      heart: { icon: 'heart', label: 'Save Song a to library', selected: false }, menuLabel: 'More options for Song a',
      leading: ['last'], trailing: ['next'],
    });
  });

  it('names someone else’s song on an album, and the kind before a credit', () => {
    const [feature] = songRows({ tracks: [track('a', { artistCredit: 'Guest' })], numbered: true, album: { id: 'album', artistCredit: 'Artist' } });
    expect(songListItem(feature!, idle).song.detail).toBe('Guest');
    const [result] = songRows({ tracks: [track('a')], kind: 'Song' });
    expect(songListItem(result!, idle).song.detail).toBe('Song · Artist');
  });

  it('distinguishes saved downloads from temporary audio offline without repeating the spoken status', () => {
    const [row] = songRows({ tracks: [track('a')], kind: 'Song' });
    const cached = songListItem(row!, { ...idle, local: 'Cached' }).song;
    expect(cached).toMatchObject({ detail: 'Cached · Artist', label: 'Play Song a by Artist, Cached' });
    const saved = songListItem(row!, { ...idle, local: 'Downloaded', mark: { symbol: 'arrow.down.circle.fill', tone: 'accent' } }).song;
    expect(saved).toMatchObject({ detail: 'Downloaded · Artist', label: 'Play Song a by Artist, Downloaded' });
    expect(songListItem(row!, idle).song.detail).toBe('Song · Artist');
  });

  it('draws a playlist’s row with its cover, who added it, and Remove first among its trailing swipes', () => {
    const playlist = { id: 'p', itemIds: ['i1'], editing: false, onMove: () => undefined, onRemove: () => undefined };
    const [row] = songRows({ tracks: [track('a', { explicit: true })], playlist, addedByNames: ['Sam'] });
    const { song } = songListItem(row!, { ...idle, cover, liked: true, mark: { symbol: 'arrow.down.circle.fill', tone: 'accent' } });
    expect(song.cover).toEqual(cover);
    expect(song.number).toBeUndefined();
    expect(song.detail).toBe('Artist · Added by Sam');
    expect(song.explicit).toBe(true);
    expect(song.mark).toEqual({ symbol: 'arrow.down.circle.fill', tone: 'accent' });
    expect(song.leading).toEqual(['last']);
    expect(song.trailing).toEqual(['remove', 'next']);
    expect(song.heart).toEqual({ icon: 'heart.fill', label: 'Remove Song a from library', selected: true, tone: 'liked' });
    expect(song.label).toBe('Play Song a by Artist, added by Sam, Explicit, Downloaded');
    expect(song.editLabel).toBe('Song a by Artist');
  });

  it('speaks a downloaded song’s mark even while it plays, without changing its visible credit', () => {
    const [row] = songRows({ tracks: [track('a')] });
    const mark = trackMark({ state: 'done', bytes: 1000, gone: false });
    const { song } = songListItem(row!, { ...idle, current: 'playing', mark });
    expect(song.label).toBe('Restart Song a by Artist, Downloaded');
    expect(song.detail).toBe('Artist');
    expect(song.mark).toEqual(mark);
    expect(songListItem(row!, { ...idle, mark: trackMark(undefined) }).song.label).toBe('Play Song a by Artist');
  });

  it('speaks the progress shown by the ring and distinguishes waiting, failed and unavailable downloads', () => {
    const [row] = songRows({ tracks: [track('a')] });
    const label = (mark: SongRowState['mark']) => songListItem(row!, { ...idle, mark }).song.label;
    expect(label(trackMark({ state: 'queued', wait: 'wifi' }))).toBe('Play Song a by Artist, Waiting to download');
    expect(label(trackMark({ state: 'downloading', progress: 0 }))).toBe('Play Song a by Artist, Downloading 0%');
    expect(label(trackMark({ state: 'downloading', progress: 0.62 }))).toBe('Play Song a by Artist, Downloading 60%');
    expect(label(trackMark({ state: 'failed', error: 'x' }))).toBe('Play Song a by Artist, Download failed');
    expect(label(trackMark({ state: 'failed', error: 'x', unavailable: true }))).toBe('Play Song a by Artist, Not available to download');
  });

  it('gives the reason a song cannot play even when it still has a download mark', () => {
    const [row] = songRows({ tracks: [track('a')] });
    const mark = trackMark({ state: 'done', bytes: 1000, gone: false });
    for (const reason of ['Song blocked', 'Artist blocked', 'Explicit content is off', 'Not downloaded']) {
      expect(songListItem(row!, { ...idle, playable: false, reason, mark }).song.label).toBe(`Song a by Artist, ${reason}`);
    }
  });

  it('shows the song playing: bars or a spinner, its separator, no Play next, and what a press does', () => {
    const [row] = songRows({ tracks: [track('a')], numbered: true });
    const playing = songListItem(row!, { ...idle, current: 'playing' }).song;
    expect(playing.state).toBe('playing');
    expect(playing).not.toHaveProperty('separator');
    // It can still be queued again, from the leading edge; it is next already, so no Play next.
    expect(playing.leading).toEqual(['last']);
    expect(playing.trailing).toEqual([]);
    expect(playing.label.startsWith('Restart Song a')).toBe(true);
    expect(songListItem(row!, { ...idle, current: 'paused' }).song.label.startsWith('Restart Song a')).toBe(true);
    const loading = songListItem(row!, { ...idle, current: 'playing', loading: 'slow' }).song;
    expect(loading.state).toBe('loading');
    expect(loading.detail).toBe('Still loading…');
  });

  it('offers Continue from here on the song playing from another list, whose press starts this one', () => {
    const [row] = songRows({ tracks: [track('a')] });
    const song = songListItem(row!, { ...idle, current: 'playing', elsewhere: true }).song;
    expect(song.continueLabel).toBe('Continue from here');
    expect(song.label.startsWith('Play Song a')).toBe(true);
  });

  it('grays a song that can’t play, says why, and offers no swipes; a forced reason wins', () => {
    const [row] = songRows({ tracks: [track('a')], opens: true });
    const song = songListItem(row!, { ...idle, playable: false, reason: 'Not available' }).song;
    expect(song.unavailable).toBe(true);
    expect(song.leading).toBeUndefined();
    expect(song.trailing).toEqual([]);
    expect(song.label).toBe('Song a by Artist, Not available. Opens its album');
    const [blocked] = songRows({ tracks: [track('a')], forceUnavailable: 'Artist blocked' });
    expect(songListItem(blocked!, { ...idle, playable: false, reason: 'Not available' }).song.label).toBe('Song a by Artist, Artist blocked');
  });

  it('leaves the swipes out of a list that has none, and shows a refused heart', () => {
    const [row] = songRows({ tracks: [track('a')] });
    const song = songListItem(row!, { ...idle, likeFailure: true }, { noSwipes: true }).song;
    expect(song.leading).toBeUndefined();
    expect(song.trailing).toBeUndefined();
    expect(song.heart?.tone).toBe('danger');
    expect(song.heart?.icon).toBe('exclamationmark.circle');
  });
});

describe('songListSnapshot', () => {
  it('lays a page out as its header, each section under its heading, then its footer', () => {
    const snapshot = songListSnapshot({
      sections: [{ id: '1', rows: ['1|a'], heading: true }, { id: '2', rows: ['2|b'], heading: true, reorder: true }],
      header: true, footer: true, inset: 8, bottomPadding: 155,
    });
    expect(snapshot.sections.map(section => [section.id, section.slot ?? null, section.items, section.reorder ?? false])).toEqual([
      ['header', 'header', [], false], ['section:1', 'heading:1', ['1|a'], false], ['section:2', 'heading:2', ['2|b'], true], ['footer', 'footer', [], false],
    ]);
    expect(snapshot.sections[1]!.inset).toBe(8);
    expect(snapshot.sections[1]!.insetTrailing).toBeUndefined();
    expect(snapshot.bottomPadding).toBe(155);
    expect(snapshot.fullSwipe).toEqual(['leading']);
    expect(Object.keys(snapshot.swipes!)).toEqual(['next', 'last', 'remove']);
  });

  it('insets rows that end on the gutter from the trailing side', () => {
    const snapshot = songListSnapshot({ sections: [{ id: 's', rows: [] }], header: false, footer: false, inset: 8, insetTrailing: 22, bottomPadding: 0 });
    expect(snapshot.sections).toEqual([{ id: 'section:s', kind: 'song', items: [], inset: 8, insetTrailing: 22 }]);
  });

  it('places extra browse sections after the footer and an after slot last', () => {
    const snapshot = songListSnapshot({
      sections: [{ id: '1', rows: ['1|a'] }],
      header: true,
      footer: true,
      extra: [
        { id: 'title:versions', kind: 'browseTitle', items: ['title:versions'], inset: 22 },
        { id: 'rail:versions', kind: 'rail', items: ['rail:versions'], inset: 0 },
      ],
      after: true,
      inset: 8,
      bottomPadding: 155,
    });
    expect(snapshot.sections.map(section => [section.id, section.kind, section.slot ?? null, section.items])).toEqual([
      ['header', 'song', 'header', []],
      ['section:1', 'song', null, ['1|a']],
      ['footer', 'song', 'footer', []],
      ['title:versions', 'browseTitle', null, ['title:versions']],
      ['rail:versions', 'rail', null, ['rail:versions']],
      ['after', 'song', 'after', []],
    ]);
  });
});

describe('row ids', () => {
  it('are unique across sections and give back their section and key', () => {
    expect(songRowId('1', 'a:0')).not.toBe(songRowId('2', 'a:0'));
    expect(songRowOfId(songRowId('disc|2', 'i1'))).toEqual({ section: 'disc', key: '2|i1' });
    expect(songRowOfId(songRowId('s', 'i1'))).toEqual({ section: 's', key: 'i1' });
    expect(songRowOfId('heading:history')).toBeNull();
  });
});

describe('nearView', () => {
  it('takes in the reported range and a fling’s worth either side, or the first rows before any report', () => {
    expect(nearView(0, undefined)).toBe(true);
    expect(nearView(24 + songRowsAhead, undefined)).toBe(true);
    expect(nearView(25 + songRowsAhead, undefined)).toBe(false);
    expect(nearView(500 - songRowsAhead, [500, 524])).toBe(true);
    expect(nearView(499 - songRowsAhead, [500, 524])).toBe(false);
  });
});

describe('playlistMoveIndex', () => {
  const ids = ['a', 'b', 'c', 'd'];
  it('is the moved row’s index once moved', () => {
    expect(playlistMoveIndex(ids, 'a', 'c')).toBe(2);
    expect(playlistMoveIndex(ids, 'd', null)).toBe(0);
    expect(playlistMoveIndex(ids, 'c', 'a')).toBe(1);
    expect(playlistMoveIndex(ids, 'a', 'd')).toBe(3);
  });

  it('is null when nothing moves or a row is gone', () => {
    expect(playlistMoveIndex(ids, 'b', 'a')).toBeNull();
    expect(playlistMoveIndex(ids, 'a', null)).toBeNull();
    expect(playlistMoveIndex(ids, 'x', 'a')).toBeNull();
    expect(playlistMoveIndex(ids, 'a', 'x')).toBeNull();
  });
});

describe('movedOrder', () => {
  const ids = ['a', 'b', 'c', 'd'];
  it('is the order the list shows once the row is dropped', () => {
    expect(movedOrder(ids, 'a', 'c')).toEqual(['b', 'c', 'a', 'd']);
    expect(movedOrder(ids, 'd', null)).toEqual(['d', 'a', 'b', 'c']);
    expect(movedOrder(ids, 'c', 'a')).toEqual(['a', 'c', 'b', 'd']);
    expect(movedOrder(ids, 'b', 'a')).toEqual(ids);
  });
  it('is null for a row that isn’t there', () => {
    expect(movedOrder(ids, 'x', 'a')).toBeNull();
    expect(movedOrder(ids, 'a', 'x')).toBeNull();
  });
});

describe('nearRows', () => {
  it('is the span nearView counts, within the section', () => {
    expect(nearRows([100, 124], 1000)).toEqual([100 - songRowsAhead, 124 + songRowsAhead]);
    expect(nearRows(undefined, 10)).toEqual([0, 9]);
    expect(nearRows([0, 24], 0)).toEqual([0, -1]);
    for (const index of [0, 24, 99, 199, 200]) {
      const [from, to] = nearRows([100, 124], 1000);
      expect(index >= from && index <= to).toBe(nearView(index, [100, 124]));
    }
  });
});
