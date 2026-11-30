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
    expect(emptyPlaylist(false).title).toBe('No songs yet');
    expect(emptyPlaylist(false).description).toContain('Add to playlist');
  });

  it('says a smart playlist waits for music that fits its rules, rather than asking to add some', () => {
    expect(emptyPlaylist(true)).toEqual({ title: 'No songs match yet', description: 'Songs show up here as soon as music that fits its rules arrives.' });
  });
});
