import type { ComponentRef, Ref } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useCurrentDurationMs, useLoading, useCurrentEntryId, useCurrentTrack, useIsPlaying, usePlaybackActions, usePlaybackOutput, usePositionEvery } from '../playback';
import { DETACHED_LABEL, DETACHED_SYMBOL } from './detach';
import { playPauseLabel, STILL_LOADING_LABEL } from './loading';
import { Cover } from '../ui';
import { usePlayerTransition } from './transition';
import { useColors } from '../theme';
import { IconButton } from '../material/components/IconButton';
import { typeStyle } from '../material/components/Text';
import { useM3Colors } from '../material/MaterialTheme';
import { withAlpha } from '../material/scheme';
import { dockedMiniPlayer, state } from '../material/tokens';
import { usePlaybackStatus } from './usePlaybackStatus';
import { useCurrentTrackHeart } from './useCurrentTrackHeart';
import { heartColor } from '../library/heart';
import { usePlayerShown } from './visibility';
import { skipActions, SwipeTitles, useSkipNeighbours, type SkipSwipe } from './SwipeTitles';

const progressIntervalMs = 1000;

type BubbleView = ComponentRef<typeof View>;
type Appearance = { compact?: boolean; native?: boolean };

export type MiniPlayerContentProps = Appearance & {
  containerRef?: Ref<BubbleView>;
  onOpen?: () => void;
  onDevices?: () => void;
  preview?: boolean;
  /** Swiping sideways changes the song; the preview Now Playing draws has none. */
  swipe?: SkipSwipe;
};

/**
 * Android's mini-player: the docked card on the navigation bar (`dockedMiniPlayer`), cover,
 * two lines that swipe to change the song, then the playback device, the heart and play/pause
 * as Material icon buttons, over a thin progress line. `compact` and `native` are iOS's.
 */
export function MiniPlayerContent({ containerRef, onOpen, onDevices, preview = false, swipe }: MiniPlayerContentProps) {
  const palette = useColors();
  const colors = useM3Colors();
  // Narrow reads: a seek, a queue edit further down or another device's news leave the bubble alone.
  const current = useCurrentEntryId();
  const track = useCurrentTrack();
  const playing = useIsPlaying();
  const actions = usePlaybackActions();
  const { output, remote, detached } = usePlaybackOutput();
  const { previous, next } = useSkipNeighbours();
  const loading = useLoading();
  const status = usePlaybackStatus();
  const { heart, toggle: toggleLiked } = useCurrentTrackHeart();
  // Until the current song's details load, say nothing rather than claim nothing is playing.
  const title = track?.title ?? (current ? '' : 'Not Playing');
  // What playback has to say comes first, for its few seconds or for as long as the pause it explains.
  const subtitle = status ? status.message : loading === 'slow' ? STILL_LOADING_LABEL : track?.artistCredit ?? '';
  const deviceLabel = detached ? `${DETACHED_LABEL}. Playback devices` : `Playback device, ${output.name}`;
  const size = dockedMiniPlayer.coverSize;
  const { motion } = usePlayerTransition();
  // While Now Playing grows out of this bubble it draws the bubble's content itself. Stay barely
  // visible rather than hidden so the controls still take touches as the player settles back in.
  const visibility = useAnimatedStyle(() => ({
    opacity: preview || !motion.active.value || !motion.bubble.value ? 1 : 0.02,
  }));

  return (
    <View ref={containerRef} collapsable={false}
      pointerEvents={preview ? 'none' : 'auto'} accessibilityElementsHidden={preview}
      importantForAccessibility={preview ? 'no-hide-descendants' : 'auto'}
      style={styles.flex}>
      <Animated.View style={[styles.container, visibility]}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Open Now Playing, ${[title, status?.message].filter(Boolean).join(', ')}`}
          {...skipActions(swipe, onOpen, previous !== null, next !== null)} onPress={onOpen}
          android_ripple={preview ? undefined : { color: withAlpha(colors.onSurface, state.pressed), foreground: true }}
          style={styles.info}>
          {preview ? <View style={{ width: size, height: size }} /> : (
            <Cover artwork={track?.album?.artwork} size={size} radius={dockedMiniPlayer.coverRadius} />
          )}
          <View style={styles.copy}>
            <SwipeTitles swipe={swipe} current={{ key: current ?? '', title, subtitle }} previous={previous} next={next}
              twoLines statusShown={status !== null || loading === 'slow'} maxFontSizeMultiplier={1.3}
              titleStyle={[styles.title, { color: colors.onSurface }]}
              subtitleStyle={[styles.subtitle, { color: status ? colors.primary : colors.onSurfaceVariant }]} />
          </View>
        </Pressable>
        <IconButton icon={detached ? DETACHED_SYMBOL : output.icon} accessibilityLabel={deviceLabel} onPress={onDevices}
          color={remote || detached ? colors.primary : colors.onSurfaceVariant} />
        {track && <IconButton icon={heart.icon} accessibilityLabel={heart.label} selected={heart.selected}
          onPress={preview ? undefined : toggleLiked} color={heartColor(heart, palette, colors.onSurfaceVariant)} />}
        {loading !== 'none'
          ? <View accessible accessibilityRole="button" accessibilityLabel={playPauseLabel(playing, loading)} accessibilityState={{ busy: true }}
            style={styles.busy}>
            <ActivityIndicator color={colors.primary} />
          </View>
          : <IconButton icon={playing ? 'pause.fill' : 'play.fill'} accessibilityLabel={playPauseLabel(playing, loading)}
            onPress={preview ? undefined : actions.playPause} color={colors.onSurface} />}
        <Progress preview={preview} />
      </Animated.View>
    </View>
  );
}

/**
 * The only part of the bubble that follows the playback clock, so each tick redraws just this.
 * A thin bar moves about a point a second, so it reads the clock once a second, and only
 * while it can be seen: the bubble's own while Now Playing is away, the preview's while it is up.
 */
function Progress({ preview }: { preview: boolean }) {
  const colors = useM3Colors();
  const durationMs = useCurrentDurationMs();
  const position = usePositionEvery(progressIntervalMs, usePlayerShown() === preview);
  const fraction = durationMs > 0 ? Math.min(1, position / durationMs) : 0;
  return (
    <View style={[styles.progress, { backgroundColor: colors.secondaryContainer }]} pointerEvents="none">
      <View style={[styles.progressFill, { width: `${fraction * 100}%`, backgroundColor: colors.primary }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingRight: 4 },
  info: { flex: 1, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: dockedMiniPlayer.coverInset },
  copy: { flex: 1, alignSelf: 'stretch', paddingRight: 4 },
  title: typeStyle('titleSmall'),
  subtitle: typeStyle('bodyMedium'),
  busy: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  progress: {
    position: 'absolute', left: dockedMiniPlayer.radius, right: dockedMiniPlayer.radius, bottom: 0,
    height: 2, borderRadius: 1, overflow: 'hidden',
  },
  progressFill: { height: 2, borderRadius: 1 },
});
