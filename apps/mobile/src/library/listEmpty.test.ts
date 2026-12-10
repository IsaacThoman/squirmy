import { describe, expect, it } from 'vitest';
import { emptyLiked, emptyPlaylist } from './listEmpty';

describe('emptyLiked', () => {
  it('names what adds a song: the heart on the phone, the menu entry on the TV', () => {
    expect(emptyLiked('phone').description).toBe('Tap the heart on any song to add it to Liked Songs.');
    expect(emptyLiked('tv').description).toBe('Choose Save to library in any song’s menu to add it to Liked Songs.');
  });
});

describe('emptyPlaylist', () => {
  it('asks for songs in a playlist of your own making', () => {
    expect(emptyPlaylist('other')).toEqual({ title: 'No songs yet', description: 'Add songs from any song’s menu with Add to playlist.' });
    expect(emptyPlaylist('ios').description).toBe('Add songs with Add to Playlist in any song’s menu.');
  });
});
