import type { AlbumSummary, PlaylistSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { clearHandoffs, handedOff, handOff } from './handoff';

const album = (id: string) => ({ id, title: `Album ${id}` }) as AlbumSummary;

describe('handOff', () => {
  it('hands a tile’s summary to the page of its kind and id', () => {
    handOff({ kind: 'album', summary: album('a1') });
    handOff({ kind: 'playlist', summary: { id: 'a1', name: 'Mix' } as PlaylistSummary });
    expect(handedOff('album', 'a1')?.title).toBe('Album a1');
    expect(handedOff('playlist', 'a1')?.name).toBe('Mix');
    expect(handedOff('artist', 'a1')).toBeUndefined();
  });

  it('keeps the latest few, and forgets them all for another account', () => {
    for (let index = 0; index < 40; index++) handOff({ kind: 'album', summary: album(`x${index}`) });
    expect(handedOff('album', 'x0')).toBeUndefined();
    expect(handedOff('album', 'x39')).toBeDefined();
    clearHandoffs();
    expect(handedOff('album', 'x39')).toBeUndefined();
  });
});
