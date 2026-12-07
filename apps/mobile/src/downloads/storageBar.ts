/** Bytes on the device, by what holds them: the four parts of the Downloads page's storage bar. */
export type StorageParts = { downloads: number; cache: number; other: number; free: number };

/** A non-empty part is drawn at least this share of the bar, so a few megabytes still show as a sliver. */
export const minimumShare = 0.012;

/**
 * Splits the device's space for the storage bar: what the downloads and the streaming cache use,
 * everything else the system counts as used ("Apps and other files"), and what is free. Each
 * part's weight is its bytes, raised to the minimum share when it is not empty, and 0 when it is.
 */
export function storageBar(input: { downloads: number; cache: number; free: number; total: number }) {
  const parts: StorageParts = {
    downloads: input.downloads,
    cache: input.cache,
    other: Math.max(0, input.total - input.free - input.downloads - input.cache),
    free: input.free,
  };
  const minimum = input.total * minimumShare;
  const weight = (bytes: number) => bytes > 0 ? Math.max(bytes, minimum) : 0;
  return {
    parts,
    weights: { downloads: weight(parts.downloads), cache: weight(parts.cache), other: weight(parts.other), free: weight(parts.free) } satisfies StorageParts,
  };
}
