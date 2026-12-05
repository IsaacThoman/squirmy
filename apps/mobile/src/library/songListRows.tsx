import * as Haptics from 'expo-haptics';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { memo, useCallback, useMemo } from 'react';
import { useLiked, useLikeFailure } from '../data/library';
import { heartButton, heartColor } from './heart';
import { useRealtime } from '../data/realtime';
import { useCanPlay, useTrackDownload, useViewer } from '../downloads/DownloadsProvider';
import { DownloadMarkIcon } from '../downloads/DownloadMarkIcon';
import { trackMark, unavailableReason } from '../downloads/model';
import { useCurrentElsewhere, useCurrentTrackState, usePlaybackActions, useTrackLoading } from '../playback';
import { STILL_LOADING_LABEL } from '../player/loading';
import { pressVerb, sameRow, songRowKey, songRows, useSongRowHandlers, type SongListItems, type SongRowHandlers, type SongRowItem } from './rows';
import { useTrackActionRunner, type TrackAction } from './trackActions';
import { spokenDuration } from './duration';
import { numberedRowLead, songRowLead } from './shared';
import { PlayingBars } from '../native/PlayingBars';
import { Cover, Icon } from '../ui';
import { createThemedStyles, radii, unavailableOpacity, useColors } from '../theme';

const swipeActionWidth = 78;
import type { SongListProps } from './SongList';

const rowHeight = 58;

/** A short list's rows, each a React Native row (Android, the web's mobile build). */
export function SongListRows(props: SongListProps) {
  const handlers = useSongRowHandlers(props, usePlaybackActions());
  const { run } = useTrackActionRunner();
  return songRows({ ...props, opens: Boolean(props.onUnavailable) }).map(item => <SongRow key={item.key} item={item} handlers={handlers} run={run} noSwipes={props.noSwipes} />);
}


/** The rows of a long list, for a virtualized list to render. */
export function useSongListItems(props: SongListProps): SongListItems {
  const { tracks, numbered, playlist, album, artist, kind, addedByNames, forceUnavailable, context, onUnavailable } = props;
  const handlers = useSongRowHandlers(props, usePlaybackActions());
  const { run } = useTrackActionRunner();
  const opens = Boolean(onUnavailable);
  const data = useMemo(() => songRows({ tracks, numbered, playlist, album, artist, kind, addedByNames, forceUnavailable, context, opens }), [album, artist, context, forceUnavailable, numbered, playlist, tracks, kind, addedByNames, opens]);
  const renderItem = useCallback(({ item }: { item: SongRowItem }) => <SongRow item={item} handlers={handlers} run={run} />, [handlers, run]);
  return { data, renderItem, keyExtractor: songRowKey, rowHeight };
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
  const elsewhere = useCurrentElsewhere(track.id, item.context);
  const current = playing !== null;
  const canPlayTrack = useCanPlay(track);
  const playable = !item.forceUnavailable && canPlayTrack;
  const { offline } = useRealtime();
  const mark = trackMark(useTrackDownload(track.id));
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
        accessibilityLabel={`${playable ? `${pressVerb(elsewhere ? null : playing)} ` : ''}${track.title} by ${track.artistCredit}${item.addedByName ? `, added by ${item.addedByName}` : ''}${track.explicit ? ', Explicit' : ''}${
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
            {mark && <DownloadMarkIcon mark={mark} size={12} faded={!playable} />}
          </View>
          {/* On an album page a row by the album's artist has no second line, unless it has something else to say. */}
          {(item.showArtist || loading !== 'none') && <View style={styles.subtitle}>
            {typeof number !== 'number' && loading !== 'none' && <ActivityIndicator size="small" color={colors.accent} style={styles.rowSpinner} />}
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
