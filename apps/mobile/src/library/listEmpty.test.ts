import { describe, expect, it } from 'vitest';
import { emptyPlaylist } from './listEmpty';

describe('emptyPlaylist', () => {
  it('asks for songs in a playlist of your own making', () => {
    expect(emptyPlaylist(false).title).toBe('No songs yet');
    expect(emptyPlaylist(false).description).toContain('Add to playlist');
  });

  it('says a smart playlist waits for music that fits its rules, rather than asking to add some', () => {
    expect(emptyPlaylist(true)).toEqual({ title: 'No songs match yet', description: 'Songs show up here as soon as music that fits its rules arrives.' });
  });
});
