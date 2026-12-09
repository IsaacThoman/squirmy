import type { Artwork } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { blankTone } from '../backdrop';
import { madeCover, madeCoverLayout } from './madeArt';

const art = (id: string): Artwork => ({ id, color: '#3366FF', thumbhash: null } as unknown as Artwork);

describe('madeCover', () => {
  it('names a daily mix by its label over up to three of its covers', () => {
    const made = madeCover({ kind: 'mix', title: 'Mix 1 · indie folk', special: 'mix', artworks: [art('1'), art('1'), art('2'), art('3'), art('4')] });
    expect(made?.name).toBe('indie folk Mix');
    expect(made?.covers.map(artwork => artwork.id)).toEqual(['1', '2', '3']);
    expect(made?.tone).not.toBe(blankTone);
  });

  it('keeps a custom mix\'s own name, and a page\'s title over the item\'s', () => {
    expect(madeCover({ kind: 'mix', title: 'Mix 3 · Late', custom: true, artworks: [] })?.name).toBe('Mix 3 · Late');
    expect(madeCover({ kind: 'playlist', title: 'top songs', made: true, artworks: [] }, 'Top Songs')?.name).toBe('Top Songs');
  });

  it('makes one for a built-in list without covers, on the blank tone', () => {
    expect(madeCover({ kind: 'playlist', title: 'Road Trip', special: 'playlist', artworks: [] })).toEqual({ name: 'Road Trip', tone: blankTone, covers: [] });
    expect(madeCover({ kind: 'recent', title: 'Recently Played', special: 'recent' })?.name).toBe('Recently Played');
  });

  it('leaves what has a picture of its own alone', () => {
    expect(madeCover({ kind: 'album', title: 'Sky Light', artwork: art('1') })).toBeNull();
    expect(madeCover({ kind: 'playlist', title: 'Road Trip', special: 'playlist', artworks: [art('1')] })).toBeNull();
    expect(madeCover({ kind: 'liked', title: 'Liked Songs', special: 'liked' })).toBeNull();
  });
});

describe('madeCoverLayout', () => {
  it('fits three tiles and two gaps between its insets', () => {
    const layout = madeCoverLayout(150);
    expect(layout.tile * 3 + layout.gap * 2 + layout.inset * 2).toBeCloseTo(150);
    expect(madeCoverLayout(40).tileRadius).toBe(2);
  });
});
