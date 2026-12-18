import { formatBytes, GIGABYTE, plural, UNAVAILABLE_LABEL } from '@squirmy/client-core';
import type { StreamQuality } from '@squirmy/contracts';
import type { Href } from 'expo-router';
import { useMemo } from 'react';
import { Platform } from 'react-native';
import { useAccount } from '../account/AccountProvider';
import { useUpdateSettings, useUserSettings } from '../data/queries';
import { albumCollection, likedCollection, playlistCollection, type Collection } from '../library/shared';
import { usePageLinks } from '../library/links';
import { tapFeedback } from '../library/shared';
import { useDownloadActions, useDownloadManager, useDownloadsSummary } from './DownloadsProvider';
import { freeSpace, totalSpace } from './files';
import { downloadStatus, songPage, songsId, type CollectionRow } from './model';
import { deviceNoun } from '../thisDevice';
import { showAlert } from '../dialog';

export const downloadQualityOptions: readonly { value: StreamQuality; label: string }[] = [
  { value: 'original', label: 'Original' },
  { value: 'high', label: 'High' },
  { value: 'data_saver', label: 'Data Saver' },
];

export const capOptions: readonly { value: number | null; label: string }[] = [
  { value: null, label: 'No Limit' },
  ...[1, 2, 5, 10, 25, 50].map(size => ({ value: size * GIGABYTE, label: `${size} GB` })),
];

const downloadQualityNote = 'Original keeps each file as it is when this device can play it. High is Opus at 192 kbps, or AAC at 256 kbps where Opus can’t play. Data Saver takes the least space. A change applies to new downloads.';
export const wifiNote = 'Downloads wait for Wi-Fi instead of using cellular data.';
export const capNote = 'New downloads wait once this much is used.';

const device = deviceNoun();

/** One downloaded collection or song as the Downloads screen lists it. `remove` asks first; a swipe uses `removeNow`. */
export type DownloadItem = {
  id: string; collection: Collection; title: string; subtitle: string; failed: boolean; remove: () => void; removeNow: () => void;
  /** Where tapping the row goes; `null` when there is no page to open. */
  href: Href | null;
  /** 0 to 1 while it downloads; `null` once it is waiting, done or failed. */
  progress: number | null;
};

function count(total: number) {
  return plural(total, 'song');
}

/** The Downloads screen: what is kept, grouped by album and playlist, the space it takes, and the download settings. */
export function useDownloadsScreen() {
  const manager = useDownloadManager();
  const summary = useDownloadsSummary();
  const { state } = useAccount();
  const external = state.status === 'signedIn' ? state.server.external : undefined;
  const canDownload = external?.canDownload !== false;
  const actions = useDownloadActions();
  const settings = useUserSettings().data;
  const update = useUpdateSettings();
  const link = usePageLinks();

  const confirm = (title: string, message: string, action: string, perform: () => void) => {
    tapFeedback();
    showAlert(title, message, [{ text: 'Cancel', style: 'cancel' }, { text: action, style: 'destructive', onPress: perform }], { sheet: true });
  };

  const itemOf = (row: CollectionRow): DownloadItem | null => {
    const download = manager?.collection(row.id);
    if (!download) return null;
    const collection = row.kind === 'album' && row.album ? albumCollection({ ...row.album }, link)
      : row.kind === 'playlist' && row.playlist ? playlistCollection(row.playlist, link) : likedCollection(link);
    const detail = download.state === 'done' ? `${count(download.total)} · ${formatBytes(download.bytes)}` : downloadStatus(download).text;
    return {
      id: row.id, collection, title: row.title, failed: download.state === 'failed',
      progress: download.state === 'downloading' ? download.progress : null,
      subtitle: [row.kind === 'album' ? row.subtitle : null, row.gone ? 'No longer on the server' : null, detail].filter(Boolean).join(' · '),
      remove: () => confirm(`Remove “${row.title}”?`, `Its songs will no longer play on this ${device} without a connection.`, 'Remove Download',
        () => actions.removeCollection(row.id)),
      removeNow: () => actions.removeCollection(row.id),
      href: collection.href,
    };
  };

  const rows = summary?.collections ?? [];
  const items = (kind: CollectionRow['kind'][]) => rows.filter(row => kind.includes(row.kind)).sort((a, b) => a.title.localeCompare(b.title))
    .flatMap(row => itemOf(row) ?? []);
  const songs: DownloadItem[] = (manager?.collectionTracks(songsId) ?? []).flatMap(track => {
    const trackId = track.id;
    const download = manager?.track(trackId);
    if (!download) return [];
    const detail = download.state === 'done' ? formatBytes(download.bytes)
      : download.state === 'failed' ? download.unavailable ? UNAVAILABLE_LABEL : 'Couldn’t be downloaded'
        : download.state === 'downloading' ? `Downloading ${Math.round(download.progress * 100)}%` : 'Waiting to download';
    const page = songPage(track);
    const href = page && link(page.page, page.id);
    return [{
      id: trackId, title: track.title, subtitle: `${track.artistCredit} · ${detail}`, failed: download.state === 'failed', href,
      progress: download.state === 'downloading' ? download.progress : null,
      collection: { key: trackId, kind: 'album', title: track.title, subtitle: track.artistCredit, artwork: track.album?.artwork,
        // The row opens `href`; the collection only draws the cover.
        href: href ?? link('artist', '') },
      remove: () => confirm(`Remove “${track.title}”?`, `It will no longer play on this ${device} without a connection.`, 'Remove Download',
        () => actions.removeTrack(trackId)),
      removeNow: () => actions.removeTrack(trackId),
    }];
  });

  const status = !summary ? null : !canDownload
    ? { text: 'This account can’t download new music. You can still play or remove saved songs.', retry: false }
    : summary.failed && !summary.pending
    ? { text: `${count(summary.failed)} couldn’t be downloaded`, retry: true }
    : summary.pending ? {
      text: summary.wait === 'wifi' ? `${count(summary.pending)} waiting for Wi-Fi`
        : summary.wait === 'offline' ? `${count(summary.pending)} waiting for the server`
          : summary.wait === 'storage' ? `${count(summary.pending)} waiting: the storage limit is reached`
            : `Downloading ${count(summary.pending)}`,
      retry: false,
    } : summary.unavailable ? { text: `${count(summary.unavailable)} not available`, retry: true } : null;

  const usedBytes = summary?.usedBytes ?? 0;
  // Disk stats are synchronous native calls; compute once per byte-count change instead of every render.
  const { freeBytes, totalBytes } = useMemo(() => ({
    freeBytes: freeSpace(),
    totalBytes: Platform.OS === 'android' ? totalSpace() : 0,
  }), [usedBytes]);

  return {
    summary,
    used: summary ? `${count(summary.count)} · ${formatBytes(summary.usedBytes)}` : '',
    free: formatBytes(freeBytes),
    /** This account's downloads, in bytes, for Android's storage bar. */
    usedBytes,
    freeBytes,
    totalBytes,
    device,
    status,
    albums: items(['album']),
    playlists: items(['liked', 'playlist']),
    songs,
    canDownload,
    settings: canDownload ? settings : undefined,
    qualityNote: external ? 'Original keeps the source file when possible. High requests up to 320 kbps and Data Saver up to 192 kbps. A change applies to new downloads.' : downloadQualityNote,
    setQuality: (downloadQuality: StreamQuality) => update.mutate({ downloadQuality }),
    setWifiOnly: (downloadOnWifiOnly: boolean) => update.mutate({ downloadOnWifiOnly }),
    cap: actions.cap,
    setCap: actions.setCap,
    retry: actions.retry,
    removeAll: () => confirm('Remove all downloads?', `Every downloaded song is removed from this ${device}.`, 'Remove All', actions.removeAll),
  };
}
