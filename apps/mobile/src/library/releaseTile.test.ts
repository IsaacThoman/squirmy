import type { AlbumSummary } from '@squirmy/contracts';
import type { Href } from 'expo-router';
import { describe, expect, it } from 'vitest';
import { releaseTile } from './releaseTile';

const album = { id: 'al', title: 'Album', type: 'single', year: 2020, artistCredit: 'Guest & Host', artists: [{ id: 'host', name: 'Host' }, { id: 'guest', name: 'Guest' }] } as unknown as AlbumSummary;
const link = (page: string, id: string) => `/${page}/${id}` as Href;

describe('releaseTile', () => {
  it('leads with the year, and names another artist’s release by who made it', () => {
    expect(releaseTile(album, 'appears_on', link, 'host').subtitle).toBe('2020 · Guest & Host');
    expect(releaseTile(album, 'single', link, 'host').subtitle).toMatch(/^2020/);
  });

  it('grays every release of a blocked artist', () => {
    expect(releaseTile(album, 'single', link, 'host', true).dim).toBe(true);
    expect(releaseTile(album, 'single', link, 'host').dim).toBeFalsy();
  });
});
