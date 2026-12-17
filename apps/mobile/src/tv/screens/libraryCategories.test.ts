import { describe, expect, it } from 'vitest';
import {
  categories, categorySort, categorySorts, countLabel, genreCategory, genreOf, listSort,
  playlistsSubtitle, serverCategory, sortLabel,
} from './libraryCategories';

describe('library categories', () => {
  it('lists the kinds in the phone’s order in Title Case', () => {
    expect(categories.map(category => category.title)).toEqual(['All', 'Playlists', 'Mixes', 'Albums', 'Artists', 'Songs']);
    expect(serverCategory.title).toBe('On This Server');
  });

  it('offers Recently played only on All, and no year for songs', () => {
    expect(categorySorts('all')).toEqual(['Recently played', 'Recently added', 'Title', 'Artist', 'Year']);
    expect(categorySorts('albums')).toEqual(['Recently added', 'Title', 'Artist', 'Year']);
    expect(categorySorts('server')).toEqual(['Recently added', 'Title', 'Artist', 'Year']);
    expect(categorySorts('songs')).toEqual(['Recently added', 'Title', 'Artist']);
    expect(categorySorts('artists')).toEqual([]);
    expect(categorySorts('playlists')).toEqual([]);
    expect(categorySorts('mixes')).toEqual([]);
    expect(categorySorts('genre:Jazz')).toEqual([]);
  });

  it('formats sort menu labels in Title Case', () => {
    expect(sortLabel('Recently played')).toBe('Recently Played');
    expect(sortLabel('Recently added')).toBe('Recently Added');
    expect(sortLabel('Title')).toBe('Title');
    expect(sortLabel('Artist')).toBe('Artist');
    expect(sortLabel('Year')).toBe('Year');
  });

  it('keeps a chosen order only where the category has it', () => {
    expect(categorySort('all', undefined)).toBe('Recently played');
    expect(categorySort('albums', undefined)).toBe('Recently added');
    expect(categorySort('albums', 'Year')).toBe('Year');
    expect(categorySort('songs', 'Year')).toBe('Recently added');
    expect(categorySort('albums', 'Recently played')).toBe('Recently added');
  });

  it('asks the lists without plays for recently added instead', () => {
    expect(listSort('Recently played')).toBe('recent');
    expect(listSort('Title')).toBe('title');
  });

  it('formats genre titles cleanly while keeping the raw genre name in the id', () => {
    expect(genreCategory('Jazz & Soul')).toMatchObject({ id: 'genre:Jazz & Soul', title: 'Jazz & Soul' });
    expect(genreCategory('r&b')).toMatchObject({ id: 'genre:r&b', title: 'R&B' });
    expect(genreCategory('singer-songwriter')).toMatchObject({ id: 'genre:singer-songwriter', title: 'Singer-Songwriter' });
    expect(genreOf('genre:Jazz & Soul')).toBe('Jazz & Soul');
    expect(genreOf('genre:r&b')).toBe('r&b');
    expect(genreOf('albums')).toBeNull();
  });

  it('counts a list still loading as at least what is in', () => {
    expect(countLabel(1, true, 'album')).toBe('1 album');
    expect(countLabel(14, true, 'album')).toBe('14 albums');
    expect(countLabel(60, false, 'song')).toBe('60+ songs');
  });

  it('suppresses "0 playlists" when built-in playlists are shown', () => {
    expect(playlistsSubtitle(0, true)).toBeNull();
    expect(playlistsSubtitle(0, false)).toBe('0 playlists');
    expect(playlistsSubtitle(1, true)).toBe('1 playlist');
    expect(playlistsSubtitle(1, false)).toBe('1 playlist');
    expect(playlistsSubtitle(7, true)).toBe('7 playlists');
    expect(playlistsSubtitle(60, true, false)).toBe('60+ playlists');
  });
});
