import type { PlaybackContext, TrackSummary } from '@squirmy/contracts';
import * as Haptics from 'expo-haptics';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, { useAnimatedScrollHandler, useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { memo, useCallback, useMemo } from 'react';
import { useLiked, useLikeFailure } from '../data/library';
import { heartButton, heartColor } from './heart';
import { useRealtime } from '../data/realtime';
import { useCanPlay, useTrackDownload, useViewer } from '../downloads/DownloadsProvider';
import { downloadSymbol, unavailableReason } from '../downloads/model';
import { useCurrentTrackState, usePlaybackActions, useTrackLoading } from '../playback';
import { STILL_LOADING_LABEL } from '../player/loading';
import {
  nearListEnd, pressVerb, sameRow, songRowKey, songRows, useSongRowHandlers, type LongSongListProps, type SongListItems, type SongRowHandlers,
  type SongRowItem,
} from './rows';
import { useTrackActionRunner, type TrackAction } from './trackActions';
import { spokenDuration } from './duration';
import { numberedRowLead, songRowLead } from './shared';
import { PlayingBars } from '../native/PlayingBars';
import { Cover, Icon } from '../ui';
import { createThemedStyles, radii, unavailableOpacity, useColors } from '../theme';

const swipeActionWidth = 78;

export type SongListProps = {
  tracks: readonly TrackSummary[];
  addedByNames?: readonly (string | null | undefined)[];
  /** Shows each track's position on its album instead of its cover. */
  numbered?: boolean;
  /** Said before each artist, where songs are listed among other kinds of result ("Song"). */
  kind?: string;
  /** Called with the index of the track in `tracks`. Pressing the current song pauses or resumes it instead. */
  onPlay: (index: number) => void;
  /**
   * Called with the index of a song that can't play and has an album, when it is pressed, as
   * search results open its album on the web. Without it such a row's press does nothing.
   */
  onUnavailable?: (index: number) => void;
  onTrackMenu: (track: TrackSummary, index: number) => void;
  /** The rows are a playlist's items, in the same order as `tracks`, which can be removed and (on iOS, while editing) moved. */
  playlist?: {
    id: string;
    itemIds: readonly string[];
    editing: boolean;
    onMove: (itemId: string, toIndex: number) => void;
    onRemove: (itemId: string) => void;
  };
  /** The album whose page the list is: rows name only artists other than the album's, and its menu has no "Go to album". */
  album?: { id: string; artistCredit: string };
  /** The artist whose page the list is on: its menu has no "Go to artist" for them. */
  artist?: string;
  /** Forces every row grayed out and unplayable with this reason (e.g. on a blocked artist's page). */
  forceUnavailable?: string;
  /** No swipe actions: the list sits in something that scrolls sideways, which a swipe has to move. The menu has the same actions. */
  noSwipes?: boolean;
  /**
   * Where the list plays from (what `onPlay` passes as the context). The row of the song
   * playing from another list starts this one when pressed, rather than pausing it, and offers
   * "Continue from here".
   */
  context?: PlaybackContext;
  /**
   * "Continue from here" on the row at `index`, which is the song playing: this list becomes
   * what plays after it. Left out, it continues from `tracks`.
   */
  onContinue?: (index: number) => void;
};

const rowHeight = 58;

export function SongList(props: SongListProps) {
  const handlers = useSongRowHandlers(props, usePlaybackActions());
  const { run } = useTrackActionRunner();
  return songRows({ ...props, opens: Boolean(props.onUnavailable) }).map(item => <SongRow key={item.key} item={item} handlers={handlers} run={run} noSwipes={props.noSwipes} />);
}

/** The rows of a long list, for a virtualized list to render. */
export function useSongListItems(props: SongListProps): SongListItems {
  const { tracks, numbered, playlist, album, artist, kind, addedByNames, forceUnavailable, onUnavailable } = props;
  const handlers = useSongRowHandlers(props, usePlaybackActions());
  const { run } = useTrackActionRunner();
  const opens = Boolean(onUnavailable);
  const data = useMemo(() => songRows({ tracks, numbered, playlist, album, artist, kind, addedByNames, forceUnavailable, opens }), [album, artist, forceUnavailable, numbered, playlist, tracks, kind, addedByNames, opens]);
  const renderItem = useCallback(({ item }: { item: SongRowItem }) => <SongRow item={item} handlers={handlers} run={run} />, [handlers, run]);
  return { data, renderItem, keyExtractor: songRowKey, rowHeight };
}

/** Rows drawn per batch as a long list scrolls, and how many screens of them are kept. */
const listBatch = 14;
const listWindow = 7;

/** A page that is mostly a long list of songs: the header scrolls above rows drawn as they come into view. */
export function LongSongList({ songs, header, footer, onEndReached, scrollOffset, bottomInset, inset }: LongSongListProps) {
  const items = useSongListItems(songs);
  const renderRow = items.renderItem;
  const renderItem = useCallback((info: { item: SongRowItem }) => <View style={{ marginHorizontal: inset }}>{renderRow(info)}</View>, [inset, renderRow]);
  const onScroll = useAnimatedScrollHandler(event => {
    scrollOffset.value = event.contentOffset.y;
    if (onEndReached && nearListEnd(event.contentOffset.y, event.layoutMeasurement.height, event.contentSize.height)) scheduleOnRN(onEndReached);
  });
  // The native stack finds its content scroll view through the page's first child.
  return <Animated.FlatList data={items.data} renderItem={renderItem} keyExtractor={items.keyExtractor}
    ListHeaderComponent={header} ListFooterComponent={footer || undefined}
    initialNumToRender={listBatch} maxToRenderPerBatch={listBatch} windowSize={listWindow}
    contentInsetAdjustmentBehavior="never" onScroll={onScroll} scrollEventThrottle={16}
    contentContainerStyle={{ paddingBottom: bottomInset }} showsVerticalScrollIndicator={false} />;
}

function tapFeedback() {
  void Haptics.selectionAsync();
}

function SwipeAction({ translation, icon, danger, onPress }: { translation: SharedValue<number>; icon: string; danger?: boolean; onPress: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const reveal = useAnimatedStyle(() => ({
    transform: [{ translateX: Math.max(0, Math.min(swipeActionWidth, swipeActionWidth + translation.value)) }],
  }));

  return (
    <Animated.View style={[styles.swipeTray, reveal]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Pressable accessibilityRole="button" style={({ pressed }) => [styles.swipeAction, danger && styles.danger, pressed && styles.pressed]} onPress={onPress}>
        <Icon name={icon} size={19} color={danger ? '#FFE9EE' : colors.onAccent} />
      </Pressable>
    </Animated.View>
  );
}

const playNextAction: TrackAction = { id: 'next', title: 'Play next', icon: 'text.badge.plus' };

const SongRow = memo(function SongRow({ item, handlers, run, noSwipes }: {
  item: SongRowItem; handlers: SongRowHandlers; run: ReturnType<typeof useTrackActionRunner>['run']; noSwipes?: boolean;
}) {
  const { track, number, index } = item;
  const colors = useColors();
  const styles = useStyles();
  const liked = useLiked('track', track.id, track.liked);
  const heart = heartButton(liked, track.title, useLikeFailure('track', track.id));
  const playing = useCurrentTrackState(track.id);
  const current = playing !== null;
  const canPlayTrack = useCanPlay(track);
  const playable = !item.forceUnavailable && canPlayTrack;
  const { offline } = useRealtime();
  const mark = downloadSymbol(useTrackDownload(track.id));
  const loading = useTrackLoading(track.id);
  const viewer = useViewer();
  const reason = item.forceUnavailable ?? unavailableReason(track, offline, viewer);
  // Rows show no lengths, as Apple Music's don't: an album's header has its total. VoiceOver still says each song's.
  const numbered = typeof number === 'number';
  const spoken = numbered ? spokenDuration(track.durationMs) : null;
  const onPlay = () => handlers.play(index);
  const onMenu = () => handlers.menu(track, index);
  const onRemove = item.playlist && (() => handlers.remove(item.playlist!.itemId));
  const playNext = () => {
    tapFeedback();
    run(track, playNextAction);
  };
  const swipe = onRemove ? { icon: 'trash', danger: true, run: onRemove } : playable ? { icon: 'text.badge.plus', danger: false, run: playNext } : null;
  return <ReanimatedSwipeable
    friction={1.8}
    overshootRight={false}
    rightThreshold={35}
    enabled={swipe !== null && !noSwipes}
    renderRightActions={(_progress, translation, controls) => swipe && (
      <SwipeAction translation={translation} icon={swipe.icon} danger={swipe.danger} onPress={() => {
        swipe.run();
        controls.close();
      }} />
    )}
  >
    <View style={[styles.songRow, typeof number === 'number' && styles.numberedRow]}>
      <Pressable accessibilityRole="button"
        accessibilityLabel={`${playable ? `${pressVerb(playing)} ` : ''}${track.title} by ${track.artistCredit}${item.addedByName ? `, added by ${item.addedByName}` : ''}${track.explicit ? ', Explicit' : ''}${
          spoken ? `, ${spoken}` : ''}${playable ? '' : `, ${reason}`}`}
        style={({ pressed }) => [styles.songInfo, pressed && styles.pressed]}
        onPress={playable ? onPlay : item.opens ? () => handlers.unavailable(index) : onMenu} onLongPress={onMenu}
        accessibilityActions={playable ? [{ name: 'playNext', label: 'Play next' }] : undefined}
        onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'playNext') playNext(); }}>
        {/* A gray song fades its artwork, and its text takes colors that stay readable (3:1). */}
        {typeof number === 'number' ? <View style={[styles.songPosition, !playable && styles.unavailable]}>
          {current && loading !== 'none' ? <ActivityIndicator size="small" color={colors.nowPlaying} />
            : current ? <PlayingBars playing={playing === 'playing'} color={colors.nowPlaying} /> : <Text style={styles.songNumber}>{number}</Text>}
        </View> : <Cover artwork={track.album?.artwork} size={42} radius={radii.rowCover} style={!playable && styles.unavailable} />}
        <View style={styles.flex}>
          <View style={styles.titleRow}>
            <Text numberOfLines={1} style={[styles.rowTitle, styles.titleText, !playable && styles.fadedTitle]}>{track.title}</Text>
            {track.explicit && <Icon name="e.square.fill" size={12} color={playable ? colors.muted : colors.fadedCredit} />}
          </View>
          {/* On an album page a row by the album's artist has no second line, unless it has something else to say. */}
          {(item.showArtist || mark || loading !== 'none') && <View style={styles.subtitle}>
            {typeof number !== 'number' && loading !== 'none' ? <ActivityIndicator size="small" color={colors.accent} style={styles.rowSpinner} />
              : mark && <Icon name={mark} size={11} color={colors.muted} />}
            {(item.showArtist || loading === 'slow') && <Text numberOfLines={1} style={[styles.rowSub, styles.flex, !playable && styles.fadedCredit]}>
              {loading === 'slow' ? STILL_LOADING_LABEL : [item.kind, track.artistCredit, item.addedByName && `Added by ${item.addedByName}`].filter(Boolean).join(' · ')}
            </Text>}
          </View>}
        </View>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={heart.label} accessibilityState={{ selected: liked }}
        onPress={() => { tapFeedback(); run(track, { id: liked ? 'unlike' : 'like', title: '', icon: '' }); }} style={styles.rowIcon}>
        <Icon name={heart.icon} size={19} color={heartColor(heart, colors, colors.muted)} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`More options for ${track.title}`} onPress={onMenu} style={styles.rowIcon}>
        <Icon name="ellipsis" size={19} color={colors.text} />
      </Pressable>
    </View>
  </ReanimatedSwipeable>;
}, (a, b) => a.handlers === b.handlers && a.run === b.run && a.noSwipes === b.noSwipes && sameRow(a.item, b.item));

const useStyles = createThemedStyles(colors => StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.72 },
  unavailable: { opacity: unavailableOpacity },
  rowTitle: { color: colors.text, fontSize: 17 },
  titleText: { flexShrink: 1 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  rowSub: { color: colors.muted, fontSize: 15 },
  fadedTitle: { color: colors.fadedTitle },
  fadedCredit: { color: colors.fadedCredit },
  subtitle: { marginTop: 3, flexDirection: 'row', alignItems: 'center', gap: 3 },
  songRow: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.stroke, paddingLeft: songRowLead, minHeight: 56 },
  numberedRow: { paddingLeft: numberedRowLead },
  songInfo: { flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: 54, gap: 12 },
  songPosition: { width: 26, alignItems: 'center' },
  songNumber: { fontSize: 17, color: colors.muted, fontVariant: ['tabular-nums'] },
  rowSpinner: { transform: [{ scale: 0.6 }], width: 12, height: 12 },
  rowIcon: { width: 42, height: 44, alignItems: 'center', justifyContent: 'center' },
  swipeTray: { width: swipeActionWidth },
  swipeAction: { flex: 1, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', borderTopLeftRadius: 10, borderBottomLeftRadius: 10 },
  danger: { backgroundColor: '#A03757' },
}));
