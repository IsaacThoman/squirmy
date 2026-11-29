import type { AlbumSummary, ArtistSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { artistPending, artistPlaceholder, findArtistSummary, releaseGroups } from './artists';

const artist: ArtistSummary = { id: 'ar1', mbid: null, name: 'Grimes', image: null, inLibrary: false, blocked: false };
const album = (id: string, type: AlbumSummary['type']): AlbumSummary => ({
  id, mbid: null, title: id, artistCredit: 'Grimes', artists: [{ id: artist.id, name: artist.name }], year: 2020, type, artwork: null,
  trackCount: 1, ownedTrackCount: 1, availability: 'full',
});

describe('artist placeholders', () => {
  it('finds the artist in cached answers, not an album or track crediting them', () => {
    const cached = [{ items: [{ ...album('al1', 'album'), id: 'ar1' }] }, { sections: [{ artists: [artist] }] }];
    expect(findArtistSummary(cached, 'ar1')).toBe(artist);
    expect(findArtistSummary(cached, 'nobody')).toBeUndefined();
  });

  it('draws the header from the summary, with nothing under it', () => {
    const page = artistPlaceholder(artist);
    expect(page.name).toBe('Grimes');
    expect([page.sections, page.topTracks, page.similar]).toEqual([[], [], []]);
  });

  it('asks again only while the server says it is filling the page in, for a while', () => {
    const pending = { ...artistPlaceholder(artist), detailPending: true as const };
    expect(artistPending(pending, 1)).toBe(true);
    expect(artistPending(pending, 100)).toBe(false);
    expect(artistPending(artistPlaceholder(artist), 1)).toBe(false);
  });
});

describe('releaseGroups', () => {
  it('uses the server\'s sections, with their counts, in their order and the app\'s words, empty ones left out', () => {
    const groups = releaseGroups({
      sections: [
        { key: 'mixtape', title: 'Mixtapes', total: 40, items: [album('m1', 'album')] },
        { key: 'appears_on', title: 'Appears on', total: 1, items: [album('x', 'album')] },
        { key: 'live', title: 'Live albums', total: 0, items: [] },
      ],
    });
    expect(groups.map(group => [group.key, group.title, group.total])).toEqual([
      ['mixtape', 'Mixtapes', 40],
      ['appears_on', 'Appears On', 1],
    ]);
  });
});
