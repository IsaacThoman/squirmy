import { describe, expect, it } from 'vitest';
import { collectionCover, genreColumns, heroBannerHeight, heroFocus, similarPeek, similarSongColumns, songColumns, wideRailSize } from './regularLayout';

/** Window widths in points: iPhones' screens, then iPads' at full screen and in Split View. */
const phones = [375, 402, 440];
const iPads = { miniPortrait: 744, thirteenPortrait: 1032, miniLandscape: 1133, thirteenLandscape: 1376 };

describe('collection cover', () => {
  it('leaves a phone, a narrow window and accessibility text to the phone header', () => {
    for (const width of [...phones, 507, 678]) expect(collectionCover(width, 1)).toBeNull();
    expect(collectionCover(iPads.thirteenLandscape, 2)).toBeNull();
  });

  it('grows with a wide window, between the smallest and largest it gets', () => {
    expect(collectionCover(iPads.miniPortrait, 1)).toBe(240);
    expect(collectionCover(iPads.thirteenPortrait, 1)).toBe(258);
    expect(collectionCover(iPads.miniLandscape, 1)).toBe(283);
    expect(collectionCover(iPads.thirteenLandscape, 1)).toBe(344);
    // A 13-inch iPad at More Space.
    expect(collectionCover(1536, 1)).toBe(360);
    expect(collectionCover(iPads.thirteenLandscape, 1.3)).toBe(344);
  });
});

describe('similar songs', () => {
  it('shows a phone one column at a time, with the next peeking in', () => {
    expect(similarSongColumns(386, 12, 4, false)).toEqual({ width: 386 - similarPeek, shown: 1 });
    expect(similarSongColumns(386, 12, 1, false)).toEqual({ width: 386, shown: 1 });
  });

  it('shows as many columns of about 360 points as fit across a wide window', () => {
    expect(similarSongColumns(iPads.thirteenLandscape - 16, 12, 4, true)).toEqual({ width: 435, shown: 3 });
    expect(similarSongColumns(iPads.thirteenPortrait - 16, 12, 4, true)).toEqual({ width: 487, shown: 2 });
    expect(similarSongColumns(iPads.miniPortrait - 16, 12, 4, true)).toEqual({ width: 343, shown: 2 });
  });

  it('lets the columns fill the window when there are no more to peek in', () => {
    expect(similarSongColumns(iPads.thirteenLandscape - 16, 12, 3, true)).toEqual({ width: 445, shown: 3 });
  });
});

describe('song columns', () => {
  it('lists top songs in one column on a phone', () => {
    for (const width of phones) expect(songColumns(width, 5, 1)).toBe(1);
  });

  it('splits five songs 3 + 2 in a wide window, and keeps short lists whole', () => {
    expect(songColumns(iPads.thirteenPortrait, 5, 1)).toBe(2);
    expect(songColumns(iPads.thirteenLandscape, 5, 1)).toBe(2);
    expect(songColumns(iPads.thirteenLandscape, 9, 1)).toBe(3);
    expect(songColumns(iPads.thirteenLandscape, 3, 1)).toBe(1);
    expect(songColumns(iPads.thirteenLandscape, 5, 2)).toBe(1);
  });
});

describe('artist banner', () => {
  it.each([[466, 678], [951, 669]])('leaves the artist details visible on a short %i × %i window', (width, height) => {
    expect(heroBannerHeight(width, height)).toBe(Math.round(height * 0.62));
  });

  it('keeps the phone banner as it was', () => {
    expect(phones.map(width => heroBannerHeight(width, 874))).toEqual([420, 450, 480]);
    expect(heroFocus(402, 450)).toBe(30);
  });

  it('keeps more of the picture in a wide window, centred on where a face is', () => {
    const height = heroBannerHeight(iPads.thirteenLandscape, 1032);
    expect(height).toBe(640);
    // The band shown: 46 % of a square picture, from 17 % to 63 % down.
    expect(heroFocus(iPads.thirteenLandscape, height)).toBe(31);
    expect(heroBannerHeight(iPads.thirteenPortrait, 1376)).toBe(581);
    expect(heroFocus(1000, 1000)).toBe(30);
  });
});

describe('genre columns', () => {
  it('keeps a phone’s two, and one at accessibility sizes', () => {
    for (const width of [375, 402, 440]) expect(genreColumns(width, 1)).toBe(2);
    expect(genreColumns(402, 1.6)).toBe(1);
  });

  it('fits phone-width cards at accessibility sizes on a wide screen', () => {
    expect(genreColumns(867, 1.786, 6)).toBe(2);
    expect(genreColumns(1376, 2, 6)).toBe(3);
  });

  it('fits more in a wide window', () => {
    expect(genreColumns(744, 1)).toBe(2);
    expect(genreColumns(951, 1, 6)).toBe(3);
    expect(genreColumns(1032, 1)).toBe(3);
    expect(genreColumns(1376, 1)).toBe(4);
  });

  it('balances the rows rather than leave one short', () => {
    // Six genres in a 13-inch landscape window: two rows of three, not four and two.
    expect(genreColumns(1376, 1, 6)).toBe(3);
    expect(genreColumns(1376, 1, 8)).toBe(4);
    expect(genreColumns(1032, 1, 6)).toBe(3);
  });
});

describe('wide rails', () => {
  it('leaves a phone’s rails as they are', () => {
    for (const width of [...phones, 678]) expect(wideRailSize(width)).toBeNull();
  });

  it('fills a wide window with whole tiles', () => {
    const gutter = 22;
    const gap = 12;
    for (const width of Object.values(iPads)) {
      for (const tile of [150, 180]) {
        const size = wideRailSize(width, tile)!;
        const columns = Math.round((width - gutter * 2 + gap) / (size + gap));
        expect(columns * size + (columns - 1) * gap).toBeLessThanOrEqual(width - gutter * 2);
        expect(columns * size + (columns - 1) * gap).toBeGreaterThan(width - gutter * 2 - columns);
      }
    }
    expect(wideRailSize(iPads.miniPortrait)).toBe(166);
    expect(wideRailSize(iPads.thirteenLandscape)).toBe(180);
    expect(wideRailSize(iPads.thirteenLandscape, 150)).toBe(156);
  });
});
