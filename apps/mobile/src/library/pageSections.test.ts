import { describe, expect, it } from 'vitest';
import type { SongPageSection } from './SongListPage';
import { withoutRows } from './pageSections';

const songs = (count: number) => ({
  tracks: Array.from({ length: count }, (_, index) => ({ id: `t${index}` })),
  onPlay: () => undefined,
  onTrackMenu: () => undefined,
}) as unknown as SongPageSection['songs'];

describe('withoutRows', () => {
  it('keeps every section, so a one-disc album stays one long list while its rows mount', () => {
    const sections: SongPageSection[] = [{ id: 'disc-1', songs: songs(8) }];
    const empty = withoutRows(sections);
    expect(empty.map(section => section.id)).toEqual(['disc-1']);
    expect(empty[0]!.heading).toBeUndefined();
    expect(empty[0]!.songs.tracks).toHaveLength(0);
  });

  it('keeps discs and their headings, without their songs', () => {
    const heading = null as unknown as SongPageSection['heading'];
    const sections: SongPageSection[] = [{ id: 'disc-1', songs: songs(3), heading }, { id: 'disc-2', songs: songs(4), heading }];
    const empty = withoutRows(sections);
    expect(empty.map(section => [section.id, section.songs.tracks.length])).toEqual([['disc-1', 0], ['disc-2', 0]]);
    expect(sections[0]!.songs.tracks).toHaveLength(3);
  });
});
