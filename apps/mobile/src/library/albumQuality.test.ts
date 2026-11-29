import type { AlbumVersion, AudioTier } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { albumQuality } from './albumQuality';

const version = (id: string, tier: AudioTier, owned = 10): AlbumVersion => ({
  id: `00000000-0000-4000-8000-00000000000${id}:${tier}`, title: 'Album', disambiguation: null, releaseDate: null, country: null, label: null,
  catalogNumber: null, format: null, identified: true, trackCount: 10, ownedTrackCount: owned,
  quality: { tier, codec: tier === 'lossy' ? 'mp3' : 'flac', sampleRate: 44_100, bitDepth: 16, bitrate: null },
});

describe('albumQuality', () => {
  it('says the best tier held for every song', () => {
    expect(albumQuality({ ownedVersions: [version('1', 'lossy'), version('1', 'lossless')], versionId: null })).toBe('lossless');
    expect(albumQuality({ ownedVersions: [version('1', 'hi_res_lossless'), version('2', 'lossless')], versionId: null })).toBe('hi_res_lossless');
  });

  it('leaves out a version missing songs', () => {
    expect(albumQuality({ ownedVersions: [version('1', 'hi_res_lossless', 4), version('2', 'lossy')], versionId: null })).toBeNull();
  });

  it('says the picked version', () => {
    const lossy = version('2', 'lossy');
    expect(albumQuality({ ownedVersions: [version('1', 'lossless'), lossy], versionId: lossy.id })).toBeNull();
  });

  it('says nothing for lossy music', () => {
    expect(albumQuality({ ownedVersions: [version('1', 'lossy')], versionId: null })).toBeNull();
    expect(albumQuality({ ownedVersions: [], versionId: null })).toBeNull();
  });
});
