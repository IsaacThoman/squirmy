import { describe, expect, it } from 'vitest';
import { separatorHidden } from './rowSeparators';

describe('row separators', () => {
  it('hide under the focused row and under the row above it', () => {
    expect(separatorHidden(3, 3)).toBe(true);
    expect(separatorHidden(3, 2)).toBe(true);
  });

  it('show everywhere else', () => {
    expect(separatorHidden(3, 1)).toBe(false);
    expect(separatorHidden(3, 4)).toBe(false);
    expect(separatorHidden(null, 0)).toBe(false);
  });
});
