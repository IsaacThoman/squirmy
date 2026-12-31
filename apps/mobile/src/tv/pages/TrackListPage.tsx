import type { Artwork, TrackSummary } from '@squirmy/contracts';
import { useCallback, type ReactElement, type ReactNode } from 'react';
import { FlatList, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type TextStyle } from 'react-native';
import type { TrackActionOptions } from '../../library/trackActions';
import { ArtworkBackdrop } from '../ArtworkBackdrop';
import { artworkInk, ArtworkSurface } from '../ink';
import { playActions } from '../../library/albumActions';
import type { RowAction } from '../../library/BrowseControls';
import { SystemButton } from '../Button';
import { rowsMenu } from '../menus';
import { OfflineMark } from '../OfflineMark';
import { SongRow } from '../SongRow';
import { usePushedPageTop } from '../Sidebar';
import { tv, type } from '../theme';
import { MoreSpinner } from './CollectionGrid';

/** The cover's side, and where the songs begin beside it. */
export const artSize = 800;
const listLeft = tv.gutter + artSize + 20;

type Props = {
  /** The large cover, which stays put on the left while the songs scroll beside it. */
  art: ReactElement;
  /** The cover whose colours the page sits on (`collectionBackdrop`), or null for the backdrop's own colour. */
  backdrop: Artwork | null;
  title: string;
  /** Under the title, such as who made the playlist. */
  credit?: string;
  facts?: string;
  /** The count under the facts ("12 SONGS · 48 MIN", `songCount`). */
  count?: string | null;
  /** Who added each song, in a collaborative playlist. */
  addedBy?: readonly (string | null | undefined)[];
  buttons?: ReactNode;
  description?: string | null;
  tracks: readonly TrackSummary[];
  /** Keys for the rows, such as a playlist's item ids; by default each song's id and place. */
  keys?: readonly string[];
  /** A row's song menu: the playlist it can be removed from. */
  rowMenu?: (index: number) => TrackActionOptions | undefined;
  onPlay: (index: number) => void;
  /** Called as focus nears the end of what is loaded, for the next page. */
  onEndReached?: () => void;
  loadingMore?: boolean;
  /** In place of the songs when there are none, or while they load. */
  empty?: ReactNode;
};

/**
 * A list of songs with its cover, as the system's music app shows a playlist, over the cover's
 * colours: the cover on the left, and beside it the title, what it is, Play, Shuffle and More,
 * then the songs, each with its own cover. The songs are drawn as they scroll into view, so a
 * list of thousands stays quick.
 */
export function TrackListPage({ art, backdrop, title, credit, facts, count, addedBy, buttons, description, tracks, keys, rowMenu, onPlay, onEndReached, loadingMore = false, empty }: Props) {
  const top = usePushedPageTop();
  const renderRow = useCallback(({ item: track, index }: { item: TrackSummary; index: number }) => <SongRow track={track} cover
    subtitle={track.artistCredit} addedBy={addedBy?.[index]} menu={rowMenu?.(index)} onPress={() => onPlay(index)} />, [addedBy, onPlay, rowMenu]);
  const { height } = useWindowDimensions();
  const keyOf = useCallback((track: TrackSummary, index: number) => keys?.[index] ?? `${track.id}:${index}`, [keys]);
  return <View style={styles.page}>
    <ArtworkBackdrop artwork={backdrop} />
    <View style={[styles.art, { top }]} pointerEvents="none">{art}</View>
    <ArtworkSurface>
    {/* On the TV a vertical list sits in a focus guide of no size of its own, so it is given the screen's height rather than flex. */}
    <View style={styles.column}><FlatList
      data={tracks as TrackSummary[]}
      renderItem={renderRow}
      keyExtractor={keyOf}
      style={[styles.list, { height }]}
      contentContainerStyle={[styles.content, { paddingTop: top + 20 }]}
      showsVerticalScrollIndicator={false}
      onEndReached={onEndReached}
      onEndReachedThreshold={2}
      initialNumToRender={10}
      maxToRenderPerBatch={8}
      windowSize={7}
      removeClippedSubviews={false}
      ListHeaderComponent={<View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title} numberOfLines={2}>{title}</Text>
        {credit ? <Text style={styles.credit} numberOfLines={1}>{credit}</Text> : null}
        {facts ? <Text style={styles.facts} numberOfLines={1}>{facts}</Text> : null}
        {count ? <SongCountText text={count} /> : null}
        {buttons ? <View style={styles.buttons}>{buttons}</View> : null}
        {description ? <Text style={styles.description} numberOfLines={3}>{description}</Text> : null}
        {!tracks.length && empty}
      </View>}
      ListFooterComponent={<MoreSpinner loading={loadingMore} />}
    /></View>
    <OfflineMark />
    </ArtworkSurface>
  </View>;
}

/**
 * A list's buttons, as an album's: Play, Shuffle, and the ⋯ menu the phone's list has (its
 * `playActions`), which reaches Play next and Add to queue, then `more` (Delete playlist).
 * `busy`: Play or Shuffle is loading the rest of a long list first.
 */
export function ListButtons({ title, songs, playable, play, enqueue, more, extra, busy }: {
  title: string; songs: boolean; playable: boolean; play: (shuffle: boolean) => void; enqueue: (placement: 'next' | 'last') => void;
  more?: readonly RowAction[]; extra?: ReactNode; busy?: 'play' | 'shuffle' | null;
}) {
  // Play and Shuffle have buttons of their own.
  const rows = [...playActions(playable, { play, enqueue }).slice(2), ...more ?? []];
  return <>
    {songs && <SystemButton label={busy === 'play' ? 'Loading…' : 'Play'} icon="play.fill" prominent disabled={!playable} onPress={() => play(false)} />}
    {songs && <SystemButton icon="shuffle" accessibilityLabel={busy === 'shuffle' ? 'Loading…' : 'Shuffle'} disabled={!playable} onPress={() => play(true)} />}
    {extra}
    {(songs || extra) && <View style={styles.spacer} />}
    {rows.length > 0 && <SystemButton icon="ellipsis" accessibilityLabel={`More options for ${title}`} menu={rowsMenu(rows)} />}
  </>;
}

/**
 * The count in a collection's header, in Apple Music's small capitals:
 * "11 SONGS · 41 MIN". VoiceOver reads it as written.
 */
export function SongCountText({ text, style }: { text: string; style?: StyleProp<TextStyle> }) {
  return <Text style={[styles.count, style]} accessibilityLabel={text}>{text.toUpperCase()}</Text>;
}

/** What an empty list says, under its header. */
export function ListEmptyMessage({ title, description }: { title: string; description: string }) {
  return <View style={styles.empty}>
    <Text style={styles.emptyTitle}>{title}</Text>
    <Text style={styles.emptyText}>{description}</Text>
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  art: { position: 'absolute', left: tv.gutter },
  column: { position: 'absolute', left: listLeft, right: 0, top: 0, bottom: 0 },
  list: { overflow: 'visible' },
  content: { paddingBottom: 120, paddingLeft: 30, paddingRight: tv.gutter - 30 },
  header: { paddingHorizontal: 16, marginBottom: 20 },
  // Always over the cover's colours, so in the artwork ink.
  title: { ...type.largeTitle, fontSize: 64, color: artworkInk.text },
  credit: { ...type.title2, fontWeight: '500', color: artworkInk.secondary, marginTop: 4 },
  facts: { ...type.callout, color: artworkInk.secondary, marginTop: 14 },
  buttons: { flexDirection: 'row', alignItems: 'center', gap: 24, marginTop: 40 },
  description: { ...type.callout, color: artworkInk.secondary, marginTop: 28 },
  spacer: { flex: 1 },
  count: { ...type.caption, fontWeight: '600', letterSpacing: 1, color: artworkInk.secondary, marginTop: 8 },
  // Over the list's backdrop, in the artwork ink.
  empty: { marginTop: 60, gap: 12 },
  emptyTitle: { ...type.title3, color: artworkInk.text },
  emptyText: { ...type.body, color: artworkInk.secondary },
});
