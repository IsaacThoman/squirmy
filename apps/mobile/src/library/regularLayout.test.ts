import { describe, expect, it } from 'vitest';
import { collectionColumns, genreColumns, heroBannerHeight, heroFocus, readableTrailing, songColumns, twoColumnWidth } from './regularLayout';

/** Window widths in points: iPhones' screens, then iPads' at full screen and in Split View. */
const phones = [375, 402, 440];
const iPads = { miniPortrait: 744, thirteenPortrait: 1032, miniLandscape: 1133, thirteenLandscape: 1376 };

describe('collection columns', () => {
  it('keeps a phone, a narrow window and accessibility text in one column', () => {
    for (const width of [...phones, 507, 678]) expect(collectionColumns(width, 1)).toBeNull();
    expect(collectionColumns(iPads.thirteenLandscape, 2)).toBeNull();
  });

  it('gives an iPad a header column and a bounded song column', () => {
    expect(collectionColumns(iPads.miniPortrait, 1)).toEqual({ side: 300, cover: 256, list: 444 });
    expect(collectionColumns(iPads.thirteenPortrait, 1)).toEqual({ side: 392, cover: 348, list: 640 });
    expect(collectionColumns(iPads.thirteenLandscape, 1)).toEqual({ side: 480, cover: 436, list: 760 });
    expect(collectionColumns(twoColumnWidth, 1.3)).not.toBeNull();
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

describe('readable rows', () => {
  it('leaves a phone’s rows as they are', () => {
    for (const width of [375, 402, 440]) expect(readableTrailing(width, 8, 22)).toBe(22);
  });

  it('ends a wide window’s rows at the readable width', () => {
    expect(readableTrailing(1376, 8, 22)).toBe(608);
    expect(readableTrailing(1032, 22, 22)).toBe(250);
    expect(1032 - 22 - readableTrailing(1032, 22, 22)).toBe(760);
  });
});

describe('genre columns', () => {
  it('keeps a phone’s two, and one at accessibility sizes', () => {
    for (const width of [375, 402, 440]) expect(genreColumns(width, 1)).toBe(2);
    expect(genreColumns(402, 1.6)).toBe(1);
    expect(genreColumns(1376, 2)).toBe(1);
  });

  it('fits more in a wide window', () => {
    expect(genreColumns(744, 1)).toBe(2);
    expect(genreColumns(1032, 1)).toBe(3);
    expect(genreColumns(1376, 1)).toBe(4);
  });
});
