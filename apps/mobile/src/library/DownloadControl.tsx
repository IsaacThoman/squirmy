import { isPlayable } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';
import type { ReactNode } from 'react';
import { Alert, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useRealtime } from '../data/realtime';
import { isAccessibilitySize } from '../fontScale';
import { useCollectionDownload, useDownloadActions, useViewer } from '../downloads/DownloadsProvider';
import { ProgressRing } from '../downloads/DownloadMarkIcon';
import { downloadStatus, markProgress, type CollectionDownload } from '../downloads/model';
import { createThemedStyles, useColors } from '../theme';
import { Icon } from '../ui';
import type { AlbumNavProps } from './AlbumButtons';
import { tapFeedback } from './shared';

/**
 * The download button of an album, playlist or Liked Songs, and its status line. It is
 * offered when something of `tracks` plays for this user (client-core's `isPlayable`): what
 * the server has, and for a user who may have music fetched, what it can get, which the
 * download asks it for. Offline, only a download already made shows. While it downloads, a ring
 * around the button fills with it; once downloaded the button and the line take the accent colour.
 */
export function useDownloadControl(collectionId: string, title: string, tracks: readonly TrackSummary[] | boolean | undefined,
  start: () => void, { removeOnFailure = false }: { removeOnFailure?: boolean } = {}): { nav: AlbumNavProps | false; status: ReactNode } {
  const download = useCollectionDownload(collectionId);
  const actions = useDownloadActions();
  const viewer = useViewer();
  const { offline } = useRealtime();
  const startable = typeof tracks === 'boolean' ? tracks : Boolean(tracks?.some(track => isPlayable(track, viewer)));
  const remove = (cancel: boolean) => {
    tapFeedback();
    Alert.alert(cancel ? `Stop downloading “${title}”?` : `Remove “${title}” from this device?`,
      cancel ? 'What has downloaded so far is removed too.' : 'Its songs will no longer play without a connection.', [
        { text: 'Cancel', style: 'cancel' },
        { text: cancel ? 'Stop Download' : 'Remove Download', style: 'destructive', onPress: () => actions.removeCollection(collectionId) },
      ]);
  };
  let nav: AlbumNavProps | false = false;
  if (!download) {
    if (startable && !offline) nav = { icon: 'arrow.down.circle', label: `Download ${title}`, onPress: () => { tapFeedback(); start(); } };
  } else if (download.state === 'done') {
    nav = { icon: 'arrow.down.circle.fill', label: `Downloaded. Remove ${title} from this device`, selected: true, onPress: () => remove(false) };
  } else if (download.state === 'incomplete') {
    // All that can be had is here; the status line says what is not.
    nav = {
      icon: 'arrow.down.circle.fill', label: `${download.done} of ${download.total} songs downloaded. Remove ${title} from this device`,
      selected: true, onPress: () => remove(false),
    };
  } else if (download.state === 'failed') {
    nav = removeOnFailure
      ? { icon: 'exclamationmark.circle', label: `Remove ${title} from this device`, failed: true, onPress: () => remove(false) }
      : { icon: 'exclamationmark.circle', label: `Retry downloading ${title}`, failed: true, onPress: () => { tapFeedback(); actions.retry(); } };
  } else if (download.state === 'downloading') {
    nav = { icon: 'arrow.down', label: `Downloading ${title}. Stop download`, progress: markProgress(download.progress), onPress: () => remove(true) };
  } else {
    nav = { icon: 'arrow.down.circle.dotted', label: `Waiting to download ${title}. Stop download`, onPress: () => remove(true) };
  }
  return { nav, status: download ? <DownloadStatus download={download} onRetry={actions.retry} /> : null };
}

function DownloadStatus({ download, onRetry }: { download: CollectionDownload; onRetry: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { icon, text, retry } = download.total === 0
    ? { icon: 'arrow.down.circle', text: 'No songs available to download', retry: false }
    : downloadStatus(download);
  // At accessibility sizes the icon goes above the line, which then has the page's whole width.
  const stacked = isAccessibilitySize(useWindowDimensions().fontScale);
  const downloading = download.state === 'downloading' && download.total > 0;
  const done = download.state === 'done' && download.total > 0;
  const failed = download.state === 'failed';
  return <View style={[styles.status, stacked && styles.stacked]} accessibilityRole="text">
    {downloading
      ? <ProgressRing progress={markProgress(download.progress)} size={12} thickness={1.5} color={colors.accent} track={colors.sliderTrack} />
      : <Icon name={failed ? 'exclamationmark.circle.fill' : icon} size={13} color={failed ? colors.danger : done ? colors.accent : colors.muted} />}
    <Text style={[styles.text, done && styles.done]}>{downloading ? `${text} · ${Math.round(markProgress(download.progress) * 100)}%` : text}</Text>
    {retry && <Pressable accessibilityRole="button" hitSlop={10} onPress={onRetry}>
      <Text style={styles.retry}>Retry</Text>
    </Pressable>}
  </View>;
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  // Stretched to the header's width and the text allowed to wrap: a centered row as wide as
  // its text overflowed both edges of the page at large sizes.
  status: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, marginTop: 14, alignSelf: 'stretch' },
  stacked: { flexDirection: 'column', gap: 4 },
  text: { color: colors.muted, fontSize: 13, fontWeight: '600', flexShrink: 1, textAlign: 'center' },
  done: { color: colors.accent },
  retry: { color: colors.accent, fontSize: 13, fontWeight: '700' },
}));
