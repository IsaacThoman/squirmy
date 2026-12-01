import { Button, Host, HStack, Image, List, ProgressView, RNHostView, Spacer, Text, VStack, ZStack } from '@expo/ui/swift-ui';
import {
  accessibilityHidden, accessibilityLabel, alignmentGuide, background, clipShape, controlSize, dynamicTypeSize, environment, font, foregroundStyle, frame,
  lineLimit, listRowBackground, listRowInsets, listRowSeparator, listRowSeparatorTint, listStyle, monospacedDigit, onAppear, opacity, padding,
  scrollContentBackground, scrollDisabled, scrollIndicators, tint, useScrollGeometryChange,
} from '@expo/ui/swift-ui/modifiers';
import { librarySave } from '@squirmy/client-core';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { Platform, useWindowDimensions, View } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSharingEnabled, useWantlistEnabled } from '../account/AccountProvider';
import { useLiked, useLikeFailure, useWanted, useWantFailure } from '../data/library';
import { useRatingsEnabled } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { useCanPlay, useTrackDownload, useViewer } from '../downloads/DownloadsProvider';
import { downloadSymbol, unavailableReason } from '../downloads/model';
import { ActionMenu } from '../native/ActionMenu';
import { RecycledRow, RecycledRows, type RecycledSlot } from '../native/RecycledRows';
import { SwipeRow, type SwipeEntry } from '../native/SwipeRow';
import { IconButton, TrackActionsMenu, TrackCover, hitShape } from '../native/Controls';
import { runTrackEntry, trackMenuEntries } from '../native/menuEntries';
import { useCurrentTrackId, useCurrentTrackState, usePlaybackActions, useTrackLoading } from '../playback';
import { STILL_LOADING_LABEL } from '../player/loading';
import { isAccessibilitySize } from '../fontScale';
import { spokenDuration } from './duration';
import type { SongListProps } from './SongList';
import { heartButton, heartColor } from './heart';
import {
  nearListEnd, pressVerb, rowsOfTrack, sameRow, songRowKey, songRows, useSongRowHandlers, type LongSongListProps, type SongListItems, type SongRowHandlers,
  type SongRowItem,
} from './rows';
import { trackActions, useDownloadedOnItsOwn, useTrackActionRunner, type TrackAction } from './trackActions';
import { radii, unavailableOpacity, useColors } from '../theme';
import { PlayingBars } from '../native/PlayingBars';
import { gutter, numberedRowLead, songListInset, songRowLead } from './shared';

export type { SongListProps } from './SongList';

/** How far before a row's trailing edge a short list's separator ends. */
const separatorEnd = 0;
/** The height of a row at the usual text sizes, and the least it gets; larger text makes it taller. */
const rowHeight = 56;
/**
 * A native list is sized from its rows' real heights, read from its scroll geometry, so rows
 * grow with the reader's text size. That reading needs iOS 18; before it, rows keep one
 * height and their text stops growing where it still fits (the list's minimum row height
 * grows with the text too, and past the limit the last row would be cut off).
 */
const measuresRows = parseInt(String(Platform.Version), 10) >= 18;
const listModifiers = [listStyle('plain'), scrollContentBackground('hidden'), scrollDisabled(),
  ...(measuresRows ? [] : [dynamicTypeSize({ max: 'xxLarge' })])];

/** A row's swipe actions: Play next leads, and trails before Add to queue; Remove from playlist trails first. */
const swipes: Record<'next' | 'last' | 'remove', SwipeEntry> = {
  next: { id: 'next', title: 'Play next', icon: 'text.line.first.and.arrowtriangle.forward', tint: '#8071D4' },
  last: { id: 'last', title: 'Add to queue', icon: 'text.line.last.and.arrowtriangle.forward', tint: '#3D826D' },
  remove: { id: 'remove', title: 'Remove from playlist', icon: 'trash', destructive: true },
};

const quick = {
  next: { id: 'next', title: 'Play next', icon: 'text.line.first.and.arrowtriangle.forward' },
  last: { id: 'last', title: 'Add to queue', icon: 'text.line.last.and.arrowtriangle.forward' },
  like: { id: 'like', title: librarySave({ liked: false }).label, icon: 'heart' },
  unlike: { id: 'unlike', title: librarySave({ liked: true }).label, icon: 'heart.slash' },
} satisfies Record<string, TrackAction>;

type Run = ReturnType<typeof useTrackActionRunner>['run'];
/**
 * `inset`: the row's distance from each side of the list, which its swipe actions reach past.
 * `span`: the row's width, when its separator reaches its trailing edge rather than stopping short of it.
 */
type RowProps = { item: SongRowItem; run: Run; handlers: SongRowHandlers; inset?: number; span?: number; noSwipes?: boolean; slot?: RecycledSlot };
/** A row of the list that is not a song: the page's header, the footer. */
const plainRow = [listRowInsets({ top: 0, bottom: 0, leading: 0, trailing: 0 }), listRowBackground('clear'), listRowSeparator('hidden')];

/**
 * The height for the host of a native list of `rows` rows: what the list's content measures,
 * once it has been laid out, and until then `rowHeight` a row. `modifier` goes on the list.
 */
function useListHeight(rows: number) {
  const [measured, setMeasured] = useState<number | null>(null);
  const modifier = useScrollGeometryChange(measuresRows ? geometry => {
    const height = Math.ceil(geometry.contentHeight);
    if (height > 0) setMeasured(previous => (previous === height ? previous : height));
  } : undefined);
  return { height: measured ?? rows * rowHeight, modifiers: modifier ? [modifier] : [] };
}

/**
 * A short list, drawn whole: an album's tracklist, a rail of top songs, search results, or a
 * playlist being reordered. Long lists go through `useSongListItems` instead.
 */
export function SongList(props: SongListProps) {
  const { tracks, playlist } = props;
  const { run } = useTrackActionRunner();
  const handlers = useSongRowHandlers(props, usePlaybackActions().toggleIfCurrent);
  const rows = useSongRows(props);
  const onMove = moveHandler(playlist);
  const list = useListHeight(tracks.length);
  // React Native handles screen insets; the list keeps every row while its host scrolls through them.
  return (
    <Host ignoreSafeArea="container" style={{ height: list.height }}>
      <List modifiers={[...listModifiers, ...list.modifiers, environment({ key: 'editMode', value: playlist?.editing ? 'active' : 'inactive' })]}>
        <List.ForEach data={rows} keyExtractor={songRowKey} recycling={false}
          onMove={playlist && tracks.length > 1 ? onMove : undefined}>
          {({ item }) => <SongRow item={item} run={run} handlers={handlers} noSwipes={props.noSwipes} />}
        </List.ForEach>
      </List>
    </Host>
  );
}

/**
 * The rows of a list, the same array while what they show is the same: a playlist page's edit
 * mode or its handlers changing redraws none, and a long list keeps its native rows.
 */
function useSongRows({ tracks, numbered, playlist, album, artist, kind, addedByNames, forceUnavailable, onUnavailable }: SongListProps) {
  const opens = Boolean(onUnavailable);
  const playlistId = playlist?.id;
  const itemIds = playlist?.itemIds;
  return useMemo(() => songRows({
    tracks, numbered, playlist: playlistId && itemIds ? { id: playlistId, itemIds } : undefined, album, artist, kind, addedByNames, forceUnavailable, opens,
  }), [album, artist, forceUnavailable, numbered, playlistId, itemIds, tracks, kind, addedByNames, opens]);
}

/** Moves a playlist's dragged row, from `List.ForEach`'s indices (which count the row before it is taken out). */
function moveHandler(playlist: SongListProps['playlist']) {
  return ([source]: number[], destination: number) => {
    const itemId = source === undefined ? undefined : playlist?.itemIds[source];
    if (!playlist || !itemId) return;
    const index = destination > source! ? destination - 1 : destination;
    if (index !== source) playlist.onMove(itemId, index);
  };
}

/**
 * A page that is mostly a long list of songs, as one native list that scrolls the whole page.
 * The list recycles its rows: only those near the screen are drawn, and scrolling hands them
 * other songs, where a React Native list made (and threw away) a native list for every row.
 * The page's header (React Native) is the list's first row. A playlist being reordered stays
 * this one list, which drags its rows natively: drawing all of a long playlist's rows at once
 * to reorder them ran SwiftUI out of memory.
 */
export function LongSongList({ songs, header, footer, onEndReached, scrollOffset, bottomInset, inset }: LongSongListProps) {
  const { width } = useWindowDimensions();
  // Inset from the screen's edges, the separator still ends under the menu button, as in a short list.
  const span = inset ? width - inset * 2 : undefined;
  const { tracks, playlist } = songs;
  const { run } = useTrackActionRunner();
  const handlers = useSongRowHandlers(songs, usePlaybackActions().toggleIfCurrent);
  const rows = useSongRows(songs);
  const colors = useColors();
  const insets = useMemo(() => ({ leading: inset, trailing: inset }), [inset]);
  // As a short list's rows hide theirs: the song playing has no separator under it.
  const currentTrackId = useCurrentTrackId();
  const hiddenSeparators = useMemo(() => rowsOfTrack(rows, currentTrackId), [currentTrackId, rows]);
  const renderRow = useCallback(({ item, slot }: { item: SongRowItem; slot: RecycledSlot }) => (
    <SongRow item={item} slot={slot} run={run} handlers={handlers} inset={inset} span={span} />
  ), [handlers, inset, run, span]);
  const endReached = useRef(onEndReached);
  endReached.current = onEndReached;
  const loadMore = useCallback(() => endReached.current?.(), []);
  // Asked once per length of the list, not on every frame near its end.
  const askedAt = useSharedValue(-1);
  // On the UI thread, as a React Native list's scroll handler is (iOS 18 and later; before
  // that the status bar edge stays clear, and the footer's appearance loads the next page).
  const geometry = useScrollGeometryChange(g => {
    'worklet';
    scrollOffset.value = g.contentOffsetY;
    if (askedAt.value !== g.contentHeight && g.contentHeight > g.containerHeight
      && nearListEnd(g.contentOffsetY, g.containerHeight, g.contentHeight)) {
      askedAt.value = g.contentHeight;
      scheduleOnRN(loadMore);
    }
  });
  const editing = Boolean(playlist?.editing);
  // React Native lays out the screen's insets: the header starts under the status bar itself.
  return (
    <Host ignoreSafeArea="container" style={{ flex: 1 }}>
      <List modifiers={[listStyle('plain'), scrollContentBackground('hidden'), scrollIndicators('hidden'), ...(geometry ? [geometry] : []),
        ...(measuresRows ? [] : [dynamicTypeSize({ max: 'xxLarge' })]), environment({ key: 'editMode', value: editing ? 'active' : 'inactive' })]}>
        <VStack modifiers={[...plainRow, frame({ maxWidth: Infinity })]}>
          {/* As wide as the list: hosted in SwiftUI, React Native content is otherwise as wide as it wants, and a long title never wraps. */}
          <RNHostView matchContents={{ vertical: true }}><View collapsable={false} style={{ width }}>{header}</View></RNHostView>
        </VStack>
        <RecycledRows data={rows} keyExtractor={songRowKey} estimatedItemSize={rowHeight} insets={insets} separatorTint={colors.stroke}
          hiddenSeparators={hiddenSeparators} trailingFullSwipe={false} onMove={playlist && tracks.length > 1 ? moveHandler(playlist) : undefined}>
          {renderRow}
        </RecycledRows>
        <VStack modifiers={[...plainRow, frame({ maxWidth: Infinity, minHeight: bottomInset, alignment: 'top' }), onAppear(loadMore)]}>
          {footer ? <RNHostView matchContents={{ vertical: true }}><View collapsable={false} style={{ width }}>{footer}</View></RNHostView> : <Spacer />}
        </VStack>
      </List>
    </Host>
  );
}

/**
 * The rows of a long list, for a virtualized list to render. Each row is a native list of
 * its own, so it keeps its swipe actions and context menu while only the rows near the
 * screen exist. They sit among other rows on the page's gutter (Search, the Library), from
 * `songListInset` to the gutter, and their separators reach the gutter as those rows' do.
 */
export function useSongListItems(props: SongListProps): SongListItems {
  const span = useWindowDimensions().width - songListInset - gutter;
  const { run } = useTrackActionRunner();
  const handlers = useSongRowHandlers(props, usePlaybackActions().toggleIfCurrent);
  const data = useSongRows(props);
  const renderItem = useCallback(({ item }: { item: SongRowItem }) => <SongListItem item={item} run={run} handlers={handlers} span={span} />, [handlers, run, span]);
  return { data, renderItem, keyExtractor: songRowKey, rowHeight };
}

const SongListItem = memo(function SongListItem(props: RowProps) {
  const list = useListHeight(1);
  return <Host ignoreSafeArea="container" style={{ height: list.height }}>
    <List modifiers={[...listModifiers, ...list.modifiers]}><SongRow {...props} /></List>
  </Host>;
}, sameRowProps);

const SongRow = memo(function SongRow({ item, run, handlers, inset = 0, span, noSwipes, slot }: RowProps) {
  const { track, number, playlist, showArtist, album, artist } = item;
  const colors = useColors();
  const liked = useLiked('track', track.id, track.liked);
  const likeFailure = useLikeFailure('track', track.id);
  const playing = useCurrentTrackState(track.id);
  const current = playing !== null;
  const canPlayTrack = useCanPlay(track);
  const playable = !item.forceUnavailable && canPlayTrack;
  const { offline } = useRealtime();
  const download = useTrackDownload(track.id);
  const onItsOwn = useDownloadedOnItsOwn(track.id, download);
  const mark = downloadSymbol(download);
  const loading = useTrackLoading(track.id);
  const wantlist = useWantlistEnabled();
  const sharing = useSharingEnabled();
  const ratings = useRatingsEnabled();
  const wanted = useWanted(track.id);
  const wantFailure = useWantFailure(track.id);
  const viewer = useViewer();
  // At accessibility sizes titles and credits take more lines, and the length moves under the title.
  const { fontScale } = useWindowDimensions();
  const large = isAccessibilitySize(fontScale);
  // Rows show no lengths, as Apple Music's don't: an album's header has its total. VoiceOver still says each song's.
  const spoken = number !== undefined ? spokenDuration(track.durationMs) : null;
  const credit = item.kind ? `${item.kind} · ${track.artistCredit}` : track.artistCredit;
  const secondLine = [showArtist && credit, item.addedByName && `Added by ${item.addedByName}`].filter(Boolean).join(' · ');
  const rowFrame = measuresRows ? frame({ minHeight: rowHeight }) : frame({ height: rowHeight });
  const options = { playlist: playlist && { ...playlist, onRemove: handlers.remove }, album, artist };
  // Described from what the row already reads; nothing runs until an item is chosen.
  const actions = trackActions(track, { liked, likeFailure, playable, offline, current: playing, download, onItsOwn, wantlist, wanted, wantFailure, viewer, sharing, ratings }, options);
  const heart = heartButton(liked, track.title, likeFailure);
  const perform = (action: TrackAction) => run(track, action, options);
  const leading = playable && !current && !noSwipes ? [swipes.next] : undefined;
  const trailing = noSwipes ? undefined : [playlist && swipes.remove, playable && !current && swipes.next, playable && swipes.last]
    .filter((swipe): swipe is SwipeEntry => Boolean(swipe));
  const swiped = (id: string) => {
    if (id !== swipes.remove.id) perform(id === swipes.next.id ? quick.next : quick.last);
    else if (playlist) handlers.remove(playlist.itemId);
  };

  const row = (
    <HStack spacing={0} modifiers={[
      padding({ leading: number !== undefined ? numberedRowLead : songRowLead, trailing: 0 }), rowFrame,
      ...(span ? [alignmentGuide('listRowSeparatorTrailing', span - separatorEnd)] : []),
    ]}>
      {/* The long press's menu and the ⋯ menu list the same actions, built only when one opens.
          The row plays on a tap only: a sideways drag that the list doesn't take as a swipe
          ended over the button and played the song. */}
      <ActionMenu trigger="longPress" tapOnly entries={trackMenuEntries(actions)} onSelect={id => runTrackEntry(actions, id, perform)} anchor={
          <Button onPress={playable ? () => handlers.play(item.index) : item.opens ? () => handlers.unavailable(item.index) : undefined}
            modifiers={[accessibilityLabel(`${playable ? `${pressVerb(playing)} ` : ''}${track.title} by ${track.artistCredit}${item.addedByName ? `, added by ${item.addedByName}` : ''}${
              track.explicit ? ', Explicit' : ''}${spoken ? `, ${spoken}` : ''}${playable ? '' : `, ${item.forceUnavailable ?? unavailableReason(track, offline, viewer)}${
              item.opens ? '. Opens its album' : ''}`}`)]}>
            {/* A gray song fades its artwork, and its text takes colors that stay readable (3:1). */}
            <HStack spacing={12} modifiers={[rowFrame, ...(large ? [padding({ vertical: 8 })] : []), hitShape]}>
              {number !== undefined ? (
                <HStack modifiers={[frame({ minWidth: 26 }), ...(playable ? [] : [opacity(unavailableOpacity)])]}>
                  {current && loading !== 'none' ? <ProgressView modifiers={[controlSize('small'), tint(colors.nowPlaying)]} />
                    : current ? <PlayingBars playing={playing === 'playing'} color={colors.nowPlaying} /> : (
                    <Text modifiers={[foregroundStyle(colors.muted), font({ textStyle: 'body' }), monospacedDigit()]}>{String(number)}</Text>
                  )}
                </HStack>
              ) : (
                <ZStack modifiers={playable ? [] : [opacity(unavailableOpacity)]}>
                  <TrackCover track={track} radius={radii.rowCover} />
                  {current && <ZStack modifiers={[frame({ width: 42, height: 42 }), background('#00000059'), clipShape('roundedRectangle', radii.rowCover)]}>
                    {loading !== 'none' ? <ProgressView modifiers={[controlSize('small'), tint('#FFFFFF')]} />
                      : <PlayingBars playing={playing === 'playing'} color="#FFFFFF" />}
                  </ZStack>}
                </ZStack>
              )}
              {/* The separator starts under the title, as in Apple's lists, not under the number or the cover. */}
              <VStack alignment="leading" spacing={2} modifiers={[alignmentGuide('listRowSeparatorLeading', 0)]}>
                <HStack spacing={5} alignment="firstTextBaseline">
                  <Text modifiers={[foregroundStyle(playable ? colors.text : colors.fadedTitle), font({ textStyle: 'body' }), lineLimit(large ? 4 : 1)]}>{track.title}</Text>
                  {track.explicit && <Image systemName="e.square.fill" color={playable ? colors.muted : colors.fadedCredit} size={13} modifiers={[accessibilityHidden(true)]} />}
                </HStack>
                {/* On an album page a row by the album's artist has no second line, unless it has something else to say. */}
                {(secondLine || mark || loading !== 'none') && <HStack spacing={3}>
                  {/* Rows with a cover have no number to swap for the spinner, so it goes before the artist. */}
                  {mark && <Image systemName={mark as 'arrow.down.circle.fill'} color={colors.muted} size={11} />}
                  {(secondLine || loading === 'slow') && <Text modifiers={[foregroundStyle(playable ? colors.muted : colors.fadedCredit), font({ textStyle: 'subheadline' }), lineLimit(large ? 3 : 1)]}>
                    {loading === 'slow' ? STILL_LOADING_LABEL : secondLine}
                  </Text>}
                </HStack>}
              </VStack>
              <Spacer minLength={5} />
            </HStack>
          </Button>
      } />
      <IconButton symbol={heart.icon} size={18} width={38} label={heart.label} selected={heart.selected}
        color={heartColor(heart, colors, colors.muted)} onPress={() => perform(liked ? quick.unlike : quick.like)} />
      <TrackActionsMenu actions={actions} onRun={perform} color={colors.text} label={`More options for ${track.title}`} />
    </HStack>
  );
  // In a long list the row's insets and separator are the list's (`LongSongList`); elsewhere, modifiers on the row.
  return slot ? (
    <RecycledRow slot={slot} leading={leading} trailing={trailing} onSwipe={swiped}>
      {row}
    </RecycledRow>
  ) : (
    <SwipeRow leading={leading} trailing={trailing} trailingFullSwipe={false} onSelect={swiped} modifiers={[
      listRowInsets({ top: 0, bottom: 0, leading: inset, trailing: inset }),
      listRowBackground('clear'),
      listRowSeparator(current ? 'hidden' : 'visible', 'bottom'),
      listRowSeparatorTint(colors.stroke, 'bottom'),
    ]}>
      {row}
    </SwipeRow>
  );
}, sameRowProps);

function sameRowProps(a: RowProps, b: RowProps) {
  return a.run === b.run && a.handlers === b.handlers && a.inset === b.inset && a.span === b.span && a.noSwipes === b.noSwipes && sameRow(a.item, b.item)
    && a.slot?.itemKey === b.slot?.itemKey && a.slot?.index === b.slot?.index && a.slot?.revision === b.slot?.revision;
}

