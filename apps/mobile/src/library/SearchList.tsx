import { searchItemKey } from '@squirmy/client-core';
import { memo, useCallback, useEffect, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { Button, Text, gutter, motion, shape, typeStyle, useM3Colors } from '../material';
import { displayFontScale } from '../fontScale';
import { tileDownloadId } from '../downloads/model';
import { CollectionRow } from './BrowseControls';
import { sameRow, type SongListItems, type SongRowItem } from './rows';
import { resultCollection, type CollectionResult, type SearchListProps } from './searchResults';
import { CollectionCover, songRowLead, tapFeedback } from './shared';
import { rowCoverSize, useSongListItems } from './songListRows';
import { useAfter } from './useAfter';

export type { SearchListProps } from './searchResults';

type ResultRow =
  | { kind: 'song'; key: string; snippet?: string; song: SongRowItem }
  | { kind: 'row'; key: string; item: CollectionResult };
type SearchRow = ResultRow | { kind: 'heading'; key: string };

const searchRowKey = (row: SearchRow) => row.key;

/** What every result row draws with. One object while none of it changes, so rows that stay skip redrawing. */
type ResultContext = Pick<SearchListProps, 'link' | 'collectionDim' | 'menuFor' | 'onSelect'> & {
  renderSong: SongListItems['renderItem'];
  /** The snippet's colour under a song: what in it matched. */
  muted: string;
  /** Behind a cover until it decodes, when it has no colour of its own. */
  placeholder: string;
};

/** A result's own row: a song, with what in it matched, or an artist, album or playlist. */
const ResultContent = memo(function ResultContent({ row, context }: { row: ResultRow; context: ResultContext }) {
  if (row.kind === 'song') {
    return <View style={styles.songs}>
      {context.renderSong({ item: row.song })}
      {row.snippet ? <Text variant="bodySmall" color={context.muted} numberOfLines={2} style={styles.searchMatchDetail}>{row.snippet}</Text> : null}
    </View>;
  }
  const item = context.collectionDim(resultCollection(row.item, context.link));
  // Placed and sized as a song row (its cover, its gaps, its menu column), so titles and buttons line up down the mixed list.
  return <View style={styles.songs}>
    <CollectionRow title={item.title} subtitle={item.subtitle} size={rowCoverSize} dim={item.dim} href={item.href} preview={item.preview}
      downloadId={tileDownloadId(item.kind, item.key)}
      cover={<CollectionCover item={item} size={rowCoverSize} radius={item.round ? rowCoverSize / 2 : shape.small} background={context.placeholder} />}
      onSelect={() => context.onSelect(row.item)} actions={context.menuFor(row.item)} />
  </View>;
}, (a, b) => a.context === b.context && sameResult(a.row, b.row));

function sameResult(a: ResultRow, b: ResultRow) {
  if (a === b) return true;
  if (a.kind === 'song') return b.kind === 'song' && a.key === b.key && a.snippet === b.snippet && sameRow(a.song, b.song);
  return b.kind === 'row' && a.key === b.key && a.item === b.item;
}

/**
 * A result row. An earlier search's results stay, faded, while this one's load, but are not
 * there to be played or opened (as on web): their touches go to the list, which still scrolls.
 * The row is always this one view, whose props change with `stale`, so a row that stays from
 * one search to the next is kept rather than drawn again from nothing.
 */
const SearchResult = memo(function SearchResult({ stale, ...content }: { row: ResultRow; stale: boolean; context: ResultContext }) {
  return <View collapsable={false} pointerEvents={stale ? 'none' : 'auto'} accessibilityElementsHidden={stale}
    importantForAccessibility={stale ? 'no-hide-descendants' : 'auto'}>
    <ResultContent {...content} />
  </View>;
});

/** Recently viewed, over what was opened or played from Search lately, with Clear all at its end (under it at accessibility sizes). */
function RecentHeading({ stacked, onClear }: { stacked: boolean; onClear: () => void }) {
  return <View style={[styles.recentHeading, stacked && styles.recentHeadingStacked]}>
    <Text variant="titleLargeEmphasized" accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} style={!stacked && styles.recentTitle}>Recently viewed</Text>
    <Button variant="text" label="Clear all" accessibilityLabel="Clear all recently viewed" onPress={() => { tapFeedback(); onClear(); }}
      style={!stacked && styles.recentAction} />
  </View>;
}

/**
 * Search's results on Android, every kind mixed as the server ranks them, in a React Native list
 * whose position the header above follows (`scrollY`); on iOS a native list draws them
 * (`SearchList.ios.tsx`). Rows pad themselves, so headers and the genre cards can reach the edges.
 */
export function SearchList({ shown, active, songs: songProps, link, collectionDim, menuFor, onSelect, stale, onClearRecents, stackHeading, header, footer, onEndReached, bottomInset, scrollY, mixedKinds }: SearchListProps) {
  const colors = useM3Colors();
  const onScroll = useAnimatedScrollHandler(event => {
    if (scrollY) scrollY.value = event.contentOffset.y;
  });
  // In Songs, Lyrics and Credits every row is a song. Leave the full line to the artist.
  const songs = useSongListItems(active && !mixedKinds ? { ...songProps, kind: undefined } : songProps);
  // Block stale touches immediately. Wait as long as iOS before fading, so fast refinements
  // don't flash between keystrokes.
  const faded = useAfter(stale, 300);
  const shade = useSharedValue(1);
  useEffect(() => {
    shade.value = withSpring(faded ? staleOpacity : 1, faded ? motion.effects.fast : motion.effects.default);
  }, [shade, faded]);
  const fade = useAnimatedStyle(() => ({ opacity: shade.value }));
  const rows = useMemo((): SearchRow[] => {
    const byTrack = new Map(songs.data.map(song => [song.track.id, song]));
    const results = shown.map((item): SearchRow => (item.type === 'track'
      ? { kind: 'song', key: searchItemKey(item), song: byTrack.get(item.track.id)!, snippet: item.matchDetail }
      : { kind: 'row', key: searchItemKey(item), item }));
    if (active || !results.length) return results;
    return [{ kind: 'heading', key: 'h:viewed' }, ...results];
  }, [active, shown, songs.data]);
  const renderSong = songs.renderItem;
  const context = useMemo((): ResultContext => ({ link, collectionDim, renderSong, menuFor, onSelect, muted: colors.onSurfaceVariant, placeholder: colors.surfaceContainerHighest }),
    [collectionDim, colors.onSurfaceVariant, colors.surfaceContainerHighest, link, menuFor, onSelect, renderSong]);
  const renderRow = useCallback(({ item: row }: { item: SearchRow }) => row.kind === 'heading'
    ? <RecentHeading stacked={stackHeading} onClear={onClearRecents} />
    : <SearchResult row={row} stale={stale} context={context} />,
  [context, onClearRecents, stackHeading, stale]);

  return <Animated.FlatList data={rows} renderItem={renderRow} keyExtractor={searchRowKey} strictMode
    onScroll={onScroll} scrollEventThrottle={16}
    keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
    onEndReached={onEndReached} onEndReachedThreshold={1.5}
    extraData={stale} style={[styles.flex, fade]}
    contentContainerStyle={[styles.belowSearchField, { paddingBottom: bottomInset }]}
    showsVerticalScrollIndicator={false} ListHeaderComponent={header} ListFooterComponent={footer} />;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  belowSearchField: { paddingTop: 8 },
  // As SectionHeader: the title sits on the row's foot and Clear all's label shares its baseline.
  recentHeading: { flexDirection: 'row', alignItems: 'flex-end', minHeight: 48, paddingStart: gutter, paddingEnd: 4, marginTop: 4 },
  recentTitle: { flex: 1, paddingBottom: 8 },
  // A button hugs the top of its row by default.
  recentAction: { alignSelf: 'flex-end' },
  recentHeadingStacked: { flexDirection: 'column', alignItems: 'flex-start' },
  // Under the title, in the text column: past the row's padding, its cover and the gap after it,
  // tucked up into the row's own bottom padding.
  searchMatchDetail: { ...typeStyle('bodySmall'), marginStart: 16 + rowCoverSize + 16, marginEnd: 16, marginTop: -6, marginBottom: 10 },
  // A song row pads its cover in by `songRowLead`: it starts that far before the gutter, so covers
  // and titles line up with the other results; its menu ends on the gutter, as their buttons do.
  songs: { marginStart: gutter - songRowLead, marginEnd: gutter - songRowLead },
});

/** How far results that answer an earlier search fade while the next ones load. */
const staleOpacity = 0.5;
