import { describe, expect, it } from 'vitest';
import { mixTitle } from './mixTitle';

describe('mixTitle', () => {
  it('titles a daily mix by its label, without its slot', () => {
    expect(mixTitle('Mix 3 · Indie Folk')).toBe('Indie Folk Mix');
    expect(mixTitle('Mix 12 · Hip Hop & Rock')).toBe('Hip Hop & Rock Mix');
  });

  it('leaves any other name as it is', () => {
    expect(mixTitle('Your library, daily')).toBe('Your library, daily');
    expect(mixTitle('Similar to Pale Fruit')).toBe('Similar to Pale Fruit');
    expect(mixTitle('Mix')).toBe('Mix');
  });
});
