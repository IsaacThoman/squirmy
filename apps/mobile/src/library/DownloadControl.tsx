import { isPlayable } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';
import { useRealtime } from '../data/realtime';
import { useCollectionDownload, useDownloadActions, useViewer } from '../downloads/DownloadsProvider';
import { downloadStatus, markProgress, type CollectionDownload } from '../downloads/model';
import type { AlbumNavProps } from './AlbumButtons';
import type { DetailLine } from './AlbumMetadata';
import { useCapabilities } from './capabilities';
import { tapFeedback } from './shared';
import { showAlert } from '../dialog';

/**
 * The download button of an album, playlist or Liked Songs, and its status, a line under the
 * page's facts. It is offered when something of `tracks` plays for this user (client-core's
 * `isPlayable`): what the server has, and for a user who may have music fetched, what it can
 * get, which the download asks it for. Offline, only a download already made shows. While it
 * downloads, a ring around the button fills with it; once downloaded the button takes the
 * accent colour.
 */
export function useDownloadControl(collectionId: string, title: string, tracks: readonly TrackSummary[] | boolean | undefined,
  start: () => void, { removeOnFailure = false }: { removeOnFailure?: boolean } = {}): { nav: AlbumNavProps | false; line: DetailLine | false } {
  const download = useCollectionDownload(collectionId);
  const actions = useDownloadActions();
  const viewer = useViewer();
  const { offline } = useRealtime();
  const { canDownload } = useCapabilities();
  const startable = typeof tracks === 'boolean' ? tracks : Boolean(tracks?.some(track => isPlayable(track, viewer)));
  const remove = (cancel: boolean) => {
    tapFeedback();
    showAlert(cancel ? `Stop downloading “${title}”?` : `Remove “${title}” from this device?`,
      cancel ? 'What has downloaded so far is removed too.' : 'Its songs will no longer play without a connection.', [
        { text: 'Cancel', style: 'cancel' },
        { text: cancel ? 'Stop Download' : 'Remove Download', style: 'destructive', onPress: () => actions.removeCollection(collectionId) },
      ]);
  };
  let nav: AlbumNavProps | false = false;
  if (!download) {
    if (startable && !offline && canDownload) nav = { icon: 'arrow.down.circle', label: `Download ${title}`, onPress: () => { tapFeedback(); start(); } };
  } else if (download.state === 'done') {
    nav = { icon: 'arrow.down.circle.fill', label: `Downloaded. Remove ${title} from this device`, selected: true, onPress: () => remove(false) };
  } else if (download.state === 'incomplete') {
    // All that can be had is here; the status line says what is not.
    nav = {
      icon: 'arrow.down.circle.fill', label: `${download.done} of ${download.total} songs downloaded. Remove ${title} from this device`,
      selected: true, onPress: () => remove(false),
    };
  } else if (download.state === 'failed') {
    nav = removeOnFailure || !canDownload
      ? { icon: 'exclamationmark.circle', label: `Remove ${title} from this device`, failed: true, onPress: () => remove(false) }
      : { icon: 'exclamationmark.circle', label: `Retry downloading ${title}`, failed: true, onPress: () => { tapFeedback(); actions.retry(); } };
  } else if (download.state === 'downloading') {
    nav = { icon: 'arrow.down', label: `Downloading ${title}. Stop download`, progress: markProgress(download.progress), onPress: () => remove(true) };
  } else {
    nav = { icon: 'arrow.down.circle.dotted', label: `Waiting to download ${title}. Stop download`, onPress: () => remove(true) };
  }
  return { nav, line: download ? downloadLine(download, canDownload ? actions.retry : undefined) : false };
}

/** The status as one of the page's lines: how far a download is, and Retry for what failed. */
function downloadLine(download: CollectionDownload, onRetry?: () => void): DetailLine {
  if (download.total === 0) return { text: 'No songs available to download' };
  const { text: status, retry } = downloadStatus(download);
  // The column beside the cover is narrow: "1 not available" wraps as a whole, not after its count.
  const text = status.replace(/(\d+) not available/, '$1\u00a0not\u00a0available');
  return {
    text: download.state === 'downloading' ? `${text} · ${Math.round(markProgress(download.progress) * 100)}%` : text,
    action: retry && onRetry ? { label: 'Retry', onPress: onRetry } : undefined,
  };
}
