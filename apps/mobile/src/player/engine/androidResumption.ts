import type { SessionClientSnapshot, TrackStore } from '@squirmy/client-core';
import type { QueueEntry, TrackSummary } from '@squirmy/contracts';
import type { NowPlayingItem } from '../../../modules/now-playing';

export type AndroidResumption = {
  setRecentItem(account: string, id: string | null, item: NowPlayingItem | null, positionMs: number): void;
};

/** Publish the paused session even when no device owns it and no decoder has loaded it. */
export function followRecentSession(
  native: AndroidResumption, account: string,
  client: {
    getSnapshot(): Pick<SessionClientSnapshot, 'session' | 'isActiveDevice' | 'connection'>;
    subscribe(listener: () => void): () => void;
  },
  tracks: Pick<TrackStore, 'get' | 'subscribe'>,
  describe: (entry: QueueEntry, track: TrackSummary) => NowPlayingItem,
) {
  let last: { id: string | null; track?: TrackSummary; position: number } | undefined;
  const refresh = () => {
    const { session, isActiveDevice, connection } = client.getSnapshot();
    const eligible = (!session.activeDeviceId || isActiveDevice) && !session.current?.blocked && session.current?.state !== 'failed';
    const entry = eligible ? session.current : null;
    if (!entry && connection !== 'online') return;
    const id = entry?.id ?? null;
    const track = entry ? tracks.get(entry.trackId, entry.albumId) : undefined;
    if (entry && !track && connection !== 'online') return;
    const position = entry ? session.positionMs : 0;
    if (last && id === last.id && track === last.track && position === last.position) return;
    last = { id, track, position };
    native.setRecentItem(account, id, entry && track ? describe(entry, track) : null, position);
  };
  const stopClient = client.subscribe(refresh);
  const stopTracks = tracks.subscribe(refresh);
  refresh();
  return () => { stopClient(); stopTracks(); };
}
