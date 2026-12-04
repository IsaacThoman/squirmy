import { isPlayable, type Viewer } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';
import type { WatchTransfer } from '../../modules/watch-connectivity';
import type { RowAction } from '../library/BrowseControls';
import type { WatchDownload } from './downloadsContext';

export const watchDownloadTitle = 'Download to Apple Watch';
export const watchDownloadIcon = 'arrow.down.circle';

/** The watch takes copies of songs the server has now. The phone download manager owns acquisition. */
export function canDownloadToWatch(track: TrackSummary, viewer: Viewer | null | undefined): boolean {
  return track.availability === 'server' && isPlayable(track, viewer);
}

export function watchTracksToSend(
  tracks: readonly TrackSummary[], transfers: readonly WatchTransfer[], accountId: string,
  scope: 'song' | 'collection', viewer: Viewer | null,
): TrackSummary[] {
  // Collections send missing songs. A song's own action can replace an earlier copy.
  const occupied = new Set(transfers.filter(transfer => transfer.accountId === accountId
    && (transfer.state === 'queued' || transfer.state === 'sent' || (scope === 'collection' && transfer.state === 'downloaded'))).map(transfer => transfer.id));
  return tracks.filter(track => {
    if (!canDownloadToWatch(track, viewer) || occupied.has(track.id)) return false;
    occupied.add(track.id);
    return true;
  });
}

export function watchDownloadAction(send: WatchDownload | null, tracks: readonly TrackSummary[], title: string, viewer: Viewer | null): RowAction | undefined {
  if (!send || !tracks.some(track => canDownloadToWatch(track, viewer))) return;
  return { title: watchDownloadTitle, icon: watchDownloadIcon, onPress: () => send(tracks, title, 'collection') };
}
