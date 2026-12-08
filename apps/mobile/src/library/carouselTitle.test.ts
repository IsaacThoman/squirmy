import { describe, expect, it } from 'vitest';
import { compactTitle } from './carouselTitle';

describe('compactTitle', () => {
  it('puts a mix\'s number over its genres', () => {
    expect(compactTitle('Mix 2 · Synthwave, Pop')).toEqual({ lead: 'Mix 2', name: 'Synthwave, Pop' });
  });

  it('keeps any other title whole', () => {
    expect(compactTitle('Night Drive')).toEqual({ lead: null, name: 'Night Drive' });
    expect(compactTitle('Mix 2 · ')).toEqual({ lead: null, name: 'Mix 2 · ' });
  });
});
