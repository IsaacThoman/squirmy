import type { SearchItem } from '@squirmy/client-core';
import type { Href } from 'expo-router';
import type { ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { createThemedStyles } from '../theme';
import { BrowseButton, type RowAction } from './BrowseControls';
import type { Page } from './links';
import { albumCollection, artistCollection, playlistCollection, type Collection } from './collections';
import { albumTypeLabels, tapFeedback } from './shared';
import type { SongListProps } from './SongList';

import type { CollectionResult } from './searchRuns';

export type { CollectionResult } from './searchRuns';

export type SearchListProps = {
  /** The results in the order shown, or the recently viewed ones before anything is typed. */
  shown: readonly SearchItem[];
  /** Results for what is typed (not the recently viewed ones, which have a heading). */
  active: boolean;
  /** The songs among `shown`, in order, as a song list. */
  songs: SongListProps;
  link: (page: Page, id: string) => Href;
  collectionDim: (item: Collection) => Collection;
  /** A result's menu, worked out as it opens; `radioFailed`: its artist's radio just failed to start. */
  menuFor: (item: CollectionResult, radioFailed: boolean) => RowAction[];
  /** Runs as a result opens: Search keeps it among the recently viewed. */
  onSelect: (item: CollectionResult) => void;
  /** An earlier search's results, faded while this one's load: not there to be played or opened. */
  stale: boolean;
  /** Whether an artist's radio just failed to start. */
  radioFailed: (artistId: string) => boolean;
  onClearRecents: () => void;
  /** The recently viewed heading's Clear all goes under it (accessibility text sizes). */
  stackHeading: boolean;
  header?: ReactElement;
  footer?: ReactElement;
  onEndReached?: () => void;
  bottomInset: number;
  onOpen: (href: Href) => void;
};

/** The soft edge where Search results meet the field pinned above them. */
export const underSearchField = 12;
/** A song row's cover size (`TrackCover`), which other results match. */
export const resultCover = 42;

/** A result as the row it is drawn with, for what is not a song. */
export function resultCollection(item: CollectionResult, link: SearchListProps['link']): Collection {
  switch (item.type) {
    case 'artist': return artistCollection(item.artist, link);
    case 'album': return albumCollection(item.album, link, `${albumTypeLabels[item.album.type]} · ${item.album.artistCredit}`);
    case 'playlist': return playlistCollection(item.playlist, link);
  }
}

/** Recently viewed, over what was opened or played from Search lately, with Clear all. */
export function RecentHeading({ stacked, onClear }: { stacked: boolean; onClear: () => void }) {
  const styles = useStyles();
  return <View style={[styles.recentHeading, stacked && styles.recentHeadingStacked]}>
    <Text accessibilityRole="header" style={[styles.recentTitle, !stacked && styles.flex]}>Recently viewed</Text>
    <BrowseButton label="Clear all recently viewed" title="Clear all" onPress={() => { tapFeedback(); onClear(); }} />
  </View>;
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  flex: { flex: 1 },
  recentHeading: { flexDirection: 'row', alignItems: 'center', minHeight: 44, marginTop: 6 },
  recentHeadingStacked: { flexDirection: 'column', alignItems: 'flex-start' },
  recentTitle: { color: colors.text, fontSize: 20, fontWeight: '700', letterSpacing: -0.4 },
}));
