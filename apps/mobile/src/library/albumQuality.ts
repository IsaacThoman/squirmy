import type { AudioQuality } from '@squirmy/client-core';
import type { AlbumDetail, AudioTier } from '@squirmy/contracts';

const rank: Record<AudioTier, number> = { lossy: 0, lossless: 1, hi_res_lossless: 2 };

/**
 * "Lossless" or "Hi-Res Lossless" under an album's title, as Apple Music badges an album: the
 * tier of the version that plays. A picked version says its own; Automatic plays each song from
 * its best copy, so it says the best tier held for the whole edition, and nothing when no
 * lossless version has every song. Lossy, the ordinary case, has no badge.
 */
export function albumQuality(album: Pick<AlbumDetail, 'ownedVersions' | 'versionId'>): AudioQuality | null {
  const versions = album.ownedVersions ?? [];
  const picked = album.versionId ? versions.find(version => version.id === album.versionId) : undefined;
  const candidates = picked ? [picked] : versions.filter(version => version.trackCount > 0 && version.ownedTrackCount >= version.trackCount);
  let best: AudioTier = 'lossy';
  for (const version of candidates) if (rank[version.quality.tier] > rank[best]) best = version.quality.tier;
  return best === 'lossy' ? null : best;
}
