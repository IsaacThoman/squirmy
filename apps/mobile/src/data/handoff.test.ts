import type { AlbumSummary, MixSummary, PlaylistSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { clearHandoffs, handedOff, handOff, previewTargetId } from './handoff';

const album = (id: string) => ({ id, title: `Album ${id}` }) as AlbumSummary;

describe('handOff', () => {
  it('hands a tile’s summary to the page of its kind and id', () => {
    handOff({ kind: 'album', summary: album('a1') });
    handOff({ kind: 'playlist', summary: { id: 'a1', name: 'Mix' } as PlaylistSummary });
    expect(handedOff('album', 'a1')?.title).toBe('Album a1');
    expect(handedOff('playlist', 'a1')?.name).toBe('Mix');
    expect(handedOff('artist', 'a1')).toBeUndefined();
  });

  it('hands preset mixes off under both id and preset slug, and skips prefetch for unmaterialized artist search mixes', () => {
    const preset = { id: 'm1', name: 'Mellow Mix', presetSlug: 'mood:mellow', trackCount: 0, seed: null } as MixSummary;
    handOff({ kind: 'mix', summary: preset });
    expect(handedOff('mix', 'm1')?.name).toBe('Mellow Mix');
    expect(handedOff('mix', 'preset:mood:mellow')?.name).toBe('Mellow Mix');
    expect(previewTargetId({ kind: 'mix', summary: preset })).toBe('preset:mood:mellow');

    const artistMix = { id: 'm2', name: 'Artist Mix', trackCount: 0, seed: { type: 'artist', id: 'art-1' } } as MixSummary;
    expect(previewTargetId({ kind: 'mix', summary: artistMix })).toBeNull();
  });

  it('keeps the latest few, and forgets them all for another account', () => {
    for (let index = 0; index < 40; index++) handOff({ kind: 'album', summary: album(`x${index}`) });
    expect(handedOff('album', 'x0')).toBeUndefined();
    expect(handedOff('album', 'x39')).toBeDefined();
    clearHandoffs();
    expect(handedOff('album', 'x39')).toBeUndefined();
  });
});
