import { searchItemKey } from '@squirmy/client-core';
import { memo, useCallback, useMemo } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { ScrollEdge } from '../ScrollEdge';
import { createThemedStyles } from '../theme';
import { CollectionRow } from './BrowseControls';
import { sameRow, type SongListItems, type SongRowItem } from './rows';
import { RecentHeading, resultCollection, resultCover, underSearchField, type CollectionResult, type SearchListProps } from './searchResults';
import { CollectionCover, gutter, songRowLead } from './shared';
import { useSongListItems } from './songListRows';

export type { SearchListProps } from './searchResults';

type ResultRow =
  | { kind: 'song'; key: string; snippet?: string; song: SongRowItem }
  | { kind: 'row'; key: string; item: CollectionResult };
type SearchRow = ResultRow | { kind: 'heading'; key: string };

const searchRowKey = (row: SearchRow) => row.key;

/** What every result row draws with. One object while none of it changes, so rows that stay skip redrawing. */
type ResultContext = Pick<SearchListProps, 'link' | 'collectionDim' | 'menuFor' | 'onSelect'> & {
  renderSong: SongListItems['renderItem'];
  styles: ReturnType<typeof useStyles>;
};

/** A result's own row: a song, with what in it matched, or an artist, album or playlist. */
const ResultContent = memo(function ResultContent({ row, radioFailed, context }: { row: ResultRow; radioFailed: boolean; context: ResultContext }) {
  const { styles } = context;
  if (row.kind === 'song') {
    return <View style={styles.songs}>
      {context.renderSong({ item: row.song })}
      {row.snippet ? <Text numberOfLines={2} style={styles.searchMatchDetail}>{row.snippet}</Text> : null}
    </View>;
  }
  const item = context.collectionDim(resultCollection(row.item, context.link));
  // The size of a song row's cover, so titles line up down the mixed list.
  return <CollectionRow title={item.title} subtitle={item.subtitle} size={resultCover} dim={item.dim} href={item.href} preview={item.preview}
    cover={<CollectionCover item={item} size={resultCover} radius={item.round ? resultCover / 2 : 8} />}
    onSelect={() => context.onSelect(row.item)} actions={context.menuFor(row.item, radioFailed)} />;
}, (a, b) => a.radioFailed === b.radioFailed && a.context === b.context && sameResult(a.row, b.row));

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
const SearchResult = memo(function SearchResult({ stale, ...content }: { row: ResultRow; stale: boolean; radioFailed: boolean; context: ResultContext }) {
  return <View collapsable={false} pointerEvents={stale ? 'none' : 'auto'} accessibilityElementsHidden={stale}
    importantForAccessibility={stale ? 'no-hide-descendants' : 'auto'}>
    <ResultContent {...content} />
  </View>;
});

/** Search's results, every kind mixed as the server ranks them, in a React Native list; on iOS a native list draws them (`SearchList.ios.tsx`). */
export function SearchList({ shown, active, songs: songProps, link, collectionDim, menuFor, onSelect, stale, radioFailed, onClearRecents, stackHeading, header, footer, onEndReached, bottomInset }: SearchListProps) {
  const styles = useStyles();
  const songs = useSongListItems(songProps);
  const rows = useMemo((): SearchRow[] => {
    const byTrack = new Map(songs.data.map(song => [song.track.id, song]));
    const results = shown.map((item): SearchRow => (item.type === 'track'
      ? { kind: 'song', key: searchItemKey(item), song: byTrack.get(item.track.id)!, snippet: item.matchDetail }
      : { kind: 'row', key: searchItemKey(item), item }));
    if (active || !results.length) return results;
    return [{ kind: 'heading', key: 'h:viewed' }, ...results];
  }, [active, shown, songs.data]);
  const renderSong = songs.renderItem;
  const context = useMemo((): ResultContext => ({ link, collectionDim, renderSong, menuFor, onSelect, styles }),
    [collectionDim, link, menuFor, onSelect, renderSong, styles]);
  // The artists shown whose radio just failed, as a string, so the rows change only when it does.
  const failedRadios = shown.flatMap(item => item.type === 'artist' && radioFailed(item.artist.id) ? [item.artist.id] : []).join('\n');
  const renderRow = useCallback(({ item: row }: { item: SearchRow }) => row.kind === 'heading'
    ? <RecentHeading stacked={stackHeading} onClear={onClearRecents} />
    : <SearchResult row={row} stale={stale} context={context}
      radioFailed={row.kind === 'row' && row.item.type === 'artist' && failedRadios.split('\n').includes(row.item.artist.id)} />,
  [context, failedRadios, onClearRecents, stackHeading, stale]);

  return <View style={styles.flex}><ScrollEdge solid={0} fade={underSearchField} />
    <FlatList data={rows} renderItem={renderRow} keyExtractor={searchRowKey} strictMode
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      onEndReached={onEndReached} onEndReachedThreshold={1.5}
      extraData={stale} style={stale && styles.stale}
      contentContainerStyle={[styles.searchBody, styles.belowSearchField, { paddingBottom: bottomInset }]}
      showsVerticalScrollIndicator={false} ListHeaderComponent={header} ListFooterComponent={footer} /></View>;
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  flex: { flex: 1 },
  belowSearchField: { paddingTop: 12 },
  searchBody: { paddingHorizontal: gutter },
  // Under the title: past the row's lead, its cover and the space after it.
  searchMatchDetail: { color: colors.muted, fontSize: 13, marginStart: songRowLead + resultCover + 12, marginBottom: 8 },
  // Among rows on the gutter, a song row starts where song lists do (`songListInset`) and pads its
  // cover back to the gutter, so covers, titles and separators line up; its menu ends on the gutter too, as theirs do.
  songs: { marginStart: -songRowLead },
  stale: { opacity: 0.6 },
}));
