import { ApiError, type ResolvedPlayback } from '@squirmy/client-core';
import type { PlaybackDescriptor, QueueEntry, StreamQuality } from '@squirmy/contracts';

/** The places an entry can play from. */
export type PlaybackSources = {
  /** Restrictions can change after queueing, or while waiting for the server. */
  fileAllowed?: (id: string) => boolean;
  /** The file of a download, which the user chose to keep. With `any`, includes a stale download awaiting refresh. */
  downloaded: (trackId: string, any?: boolean) => PlaybackDescriptor | null;
  /** A cached file at least as good as `quality`. With `any`, a lesser or stale one rather than none. */
  cached: (trackId: string, quality: StreamQuality, any?: boolean) => PlaybackDescriptor | null;
  /** `GET /tracks/:id/playback`, with the key the streaming cache keeps the stream under, if any. */
  server: (entry: QueueEntry, quality: StreamQuality) => Promise<ResolvedPlayback>;
};

/**
 * Where an entry plays from: a download first, then the streaming cache, then the server.
 * A local copy that is stale or below the quality asked for is passed over while the server
 * answers, so the quality, codec and Dolby Atmos settings hold, and plays when it does not.
 * Offline, a lesser or stale copy is taken at once rather than after asking the server, since
 * a request to a server that can't be reached may only fail after a long wait. With nothing on
 * the phone the server is still asked: "offline" means the socket has been down a few seconds
 * (a network change, say), and the stream itself may well be reachable.
 */
export async function resolvePlayback(
  entry: QueueEntry,
  quality: StreamQuality,
  sources: PlaybackSources,
  offline = false,
): Promise<ResolvedPlayback> {
  const file = (any: boolean) => sources.fileAllowed?.(entry.trackId) === false ? null
    : sources.downloaded(entry.trackId, any) ?? sources.cached(entry.trackId, quality, any);
  const local = file(offline);
  if (local) return local;
  try {
    return await sources.server(entry, quality);
  } catch (error) {
    // An explicit refusal applies to the local copy too, even if it predates the restriction.
    if (error instanceof ApiError && error.status === 403) throw error;
    const fallback = file(true);
    if (fallback) return fallback;
    throw error;
  }
}
