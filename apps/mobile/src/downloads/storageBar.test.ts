import { describe, expect, it } from 'vitest';
import { minimumShare, storageBar } from './storageBar';

const GB = 1024 ** 3;
const MB = 1024 ** 2;

describe('storageBar', () => {
  it('counts what the system uses besides downloads and the cache as other files', () => {
    const { parts } = storageBar({ downloads: 2 * GB, cache: GB, free: 20 * GB, total: 64 * GB });
    expect(parts).toEqual({ downloads: 2 * GB, cache: GB, other: 41 * GB, free: 20 * GB });
  });

  it('never counts other files below zero', () => {
    // Free space and usage are read at different moments, so they can overlap.
    expect(storageBar({ downloads: 3 * GB, cache: GB, free: 61 * GB, total: 64 * GB }).parts.other).toBe(0);
  });

  it('keeps a small part visible as a sliver and an empty one out of the bar', () => {
    const total = 64 * GB;
    const { weights } = storageBar({ downloads: 17 * MB, cache: 0, free: 40 * GB, total });
    expect(weights.downloads).toBe(total * minimumShare);
    expect(weights.cache).toBe(0);
    expect(weights.free).toBe(40 * GB);
  });
});
