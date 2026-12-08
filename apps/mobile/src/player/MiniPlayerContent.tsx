import type { ComponentRef, Ref } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { WavyBar } from '../../modules/now-playing';
import { useCurrentDurationMs, useLoading, useCurrentEntryId, useCurrentTrack, useIsPlaying, usePlaybackActions, usePlaybackOutput, usePositionClock } from '../playback';
import { DETACHED_LABEL, DETACHED_SYMBOL } from './detach';
import { playPauseLabel, STILL_LOADING_LABEL } from './loading';
import { Cover } from '../ui';
import { usePlayerTransition } from './transition';
import { useColors } from '../theme';
import { IconButton } from '../material/components/IconButton';
import { typeStyle } from '../material/components/Text';
import { useArtworkScheme, useM3Colors } from '../material/MaterialTheme';
import { withAlpha } from '../material/scheme';
import { floatingMiniPlayer, state } from '../material/tokens';
import { usePlaybackStatus } from './usePlaybackStatus';
import { useCurrentTrackHeart } from './useCurrentTrackHeart';
import { heartColor } from '../library/heart';
import { usePlayerShown } from './visibility';
import { skipActions, SwipeTitles, useSkipNeighbours, type SkipSwipe } from './SwipeTitles';
import { PlayPauseButton } from './PlayPauseButton';
import { haptics } from '../material/haptics';

type BubbleView = ComponentRef<typeof View>;
type Appearance = { compact?: boolean; native?: boolean };

export type MiniPlayerContentProps = Appearance & {
  containerRef?: Ref<BubbleView>;
  onOpen?: () => void;
  onDevices?: () => void;
  preview?: boolean;
  /** False leaves the title and artist out (Now Playing's preview: its own fly between the two). */
  titles?: boolean;
  /** Swiping sideways changes the song; the preview Now Playing draws has none. */
  swipe?: SkipSwipe;
};

/**
 * Android's mini-player: the card floating over the navigation bar (`floatingMiniPlayer`), in the
 * app's scheme, its progress line alone in the song's colour: cover, two lines that swipe to change the song, then the playback device,
 * the heart and a play/pause that morphs between round and square, the progress along its foot,
 * keeping time natively.
 * `compact` and `native` are iOS's.
 */
export function MiniPlayerContent({ containerRef, onOpen, onDevices, preview = false, titles = true, swipe }: MiniPlayerContentProps) {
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
  // The card is the app's; the song shows in its cover and, in its own colour, how far it has played.
  const songColors = useArtworkScheme(track?.album?.artwork);
  // Until the current song's details load, say nothing rather than claim nothing is playing.
  const title = track?.title ?? (current ? '' : 'Not Playing');
  // What playback has to say comes first, for its few seconds or for as long as the pause it explains.
  const subtitle = status ? status.message : loading === 'slow' ? STILL_LOADING_LABEL : track?.artistCredit ?? '';
  const deviceLabel = detached ? `${DETACHED_LABEL}. Playback devices` : `Playback device, ${output.name}`;
  const size = floatingMiniPlayer.coverSize;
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
            <Cover artwork={track?.album?.artwork} size={size} radius={floatingMiniPlayer.coverRadius} holdPrevious />
          )}
          <View style={styles.copy}>
            {titles && <SwipeTitles swipe={swipe} current={{ key: current ?? '', title, subtitle }} previous={previous} next={next}
              twoLines statusShown={status !== null || loading === 'slow'} maxFontSizeMultiplier={1.3}
              titleStyle={[styles.title, { color: colors.onSurface }]}
              subtitleStyle={[styles.subtitle, { color: status ? colors.primary : colors.onSurfaceVariant }]} />}
          </View>
        </Pressable>
        <IconButton icon={detached ? DETACHED_SYMBOL : output.icon} accessibilityLabel={deviceLabel} onPress={onDevices}
          color={remote || detached ? colors.primary : colors.onSurfaceVariant} />
        {track && <IconButton icon={heart.icon} accessibilityLabel={heart.label} selected={heart.selected}
          onPress={preview ? undefined : () => {
            (heart.selected ? haptics.toggleOff : haptics.toggleOn)();
            toggleLiked();
          }} color={heartColor(heart, palette, colors.onSurfaceVariant)} />}
        <View style={styles.play}>
          <PlayPauseButton size="small" playing={playing} busy={loading !== 'none'} label={playPauseLabel(playing, loading)}
            onPress={preview ? undefined : actions.playPause} />
        </View>
        <Progress preview={preview} tint={songColors?.primary ?? colors.primary} />
      </Animated.View>
    </View>
  );
}

/**
 * How far the song has played: a line along the straight part of the card's foot, between its
 * rounded ends (as iOS's capsule has it), so the progress is part of the card rather than a bar
 * under it, and the one thing on the card in the song's colour (`tint`, its scheme's `primary`,
 * which keeps 3:1 on the app's light or dark card). It keeps time with the playback clock natively (`WavyBar`,
 * flat and without a handle), drawing again only when it has moved a pixel, so nothing here
 * re-renders as the song plays. It runs only while it can be seen: the bubble's own while Now
 * Playing is away, the preview's while it is up.
 */
function Progress({ preview, tint }: { preview: boolean; tint: string }) {
  const colors = useM3Colors();
  const durationMs = useCurrentDurationMs();
  const visible = usePlayerShown() === preview;
  const clock = usePositionClock(durationMs, visible);
  if (!WavyBar) return null;
  return <WavyBar pointerEvents="none" style={styles.progress} handle={false} thickness={floatingMiniPlayer.progress} clock={clock} running={visible}
    tint={tint} trackTint={withAlpha(colors.onSurface, 0.12)} />;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingRight: 4 },
  info: { flex: 1, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: floatingMiniPlayer.coverInset },
  copy: { flex: 1, alignSelf: 'stretch', paddingRight: 4 },
  title: typeStyle('titleSmall'),
  subtitle: typeStyle('bodyMedium'),
  play: { marginLeft: 2, marginRight: 2 },
  progress: { position: 'absolute', left: floatingMiniPlayer.radius, right: floatingMiniPlayer.radius, bottom: 0, height: floatingMiniPlayer.progress },
});
