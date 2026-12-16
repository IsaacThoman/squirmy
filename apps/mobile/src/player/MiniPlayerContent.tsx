import type { ComponentRef, Ref } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { WavyBar } from '../../modules/now-playing';
import { useCurrentDurationMs, useHostControls, useLoading, useCurrentEntryId, useCurrentTrack, useIsPlaying, usePlaybackActions, usePlaybackOutput, usePositionClock } from '../playback';
import { DETACHED_LABEL, DETACHED_SYMBOL } from './detach';
import { playPauseLabel, STILL_LOADING_LABEL } from './loading';
import { Cover, coverTransitionMs } from '../ui';
import { displayFontScale } from '../fontScale';
import { miniTextLayout } from './titlePath';
import { useMiniPlayerTitle } from './useMiniPlayerTitle';
import { usePlayerTransition } from './transition';
import { useColors } from '../theme';
import { IconButton } from '../material/components/IconButton';
import { typeStyle } from '../material/components/Text';
import { layerAccess } from '../material/layerAccess';
import { useM3Colors } from '../material/MaterialTheme';
import { useHalfwayColor } from '../material/easedColor';
import { withAlpha } from '../material/scheme';
import { floatingMiniPlayer, state } from '../material/tokens';
import { HOST_CONTROLS_MESSAGE, spokenStatus } from './playbackStatus';
import { playbackStatus, usePlaybackStatus } from './usePlaybackStatus';
import { useCurrentTrackHeart } from './useCurrentTrackHeart';
import { heartColor } from '../library/heart';
import { libraryToggle } from '../material/playbackAccessibility';
import { useTalkBackFocus } from '../material/useTalkBackFocus';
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
 * bottom chrome's scheme (the page's on a collection page, the app's elsewhere; never the song's):
 * cover, two lines that swipe to change the song, then the playback device (only while it plays
 * on another device, as Spotify's and the Cast chip do), the heart and a play/pause that morphs between round and square, and the progress, an inset bar inside the
 * card's foot, keeping time natively.
 * `compact` and `native` are iOS's.
 */
export function MiniPlayerContent({ containerRef, onOpen, onDevices, preview = false, titles = true, swipe }: MiniPlayerContentProps) {
  const openButton = useTalkBackFocus(!usePlayerShown() && !preview, false);
  const palette = useColors();
  const colors = useM3Colors();
  const { lineHeight, bottom } = miniTextLayout(useWindowDimensions().fontScale);
  // Narrow reads: a seek, a queue edit further down or another device's news leave the bubble alone.
  const current = useCurrentEntryId();
  const track = useCurrentTrack();
  const playing = useIsPlaying();
  const hostControls = useHostControls();
  const actions = usePlaybackActions();
  const togglePlay = () => {
    if (hostControls) {
      haptics.reject();
      return playbackStatus.report({ message: HOST_CONTROLS_MESSAGE });
    }
    actions.playPause();
  };
  const { output, remote, detached } = usePlaybackOutput();
  const { previous, next } = useSkipNeighbours();
  const loading = useLoading();
  const status = usePlaybackStatus();
  const { heart, toggle: toggleLiked } = useCurrentTrackHeart();
  // Until the current song's details load, say nothing rather than claim nothing is playing.
  const title = track?.title ?? (current ? '' : 'Not Playing');
  // What playback has to say comes first, for its few seconds or for as long as the pause it explains.
  const { line, setLoaded } = useMiniPlayerTitle({
    key: current ?? '', title, subtitle: track?.artistCredit ?? '',
    art: preview ? null : track?.album?.artwork?.id ?? null,
  }, coverTransitionMs);
  const subtitle = status ? status.message : loading === 'slow' ? STILL_LOADING_LABEL : line.subtitle;
  const openerLabel = ['Open Now Playing', title, track?.artistCredit, status ? spokenStatus(status) : loading === 'slow' ? STILL_LOADING_LABEL : ''].filter(Boolean).join(', ');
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
      pointerEvents={preview ? 'none' : 'auto'} {...preview ? layerAccess(false) : {}}
      style={styles.flex}>
      <Animated.View style={[styles.container, visibility]}>
        <Pressable ref={openButton} accessibilityRole="button" accessibilityLabel={openerLabel}
          {...skipActions(swipe, onOpen, previous !== null, next !== null)} onPress={onOpen}
          android_ripple={preview ? undefined : { color: withAlpha(colors.onSurface, state.pressed), foreground: true }}
          style={styles.info}>
          {preview ? <View style={{ width: size, height: size }} /> : (
            <Cover artwork={track?.album?.artwork} size={size} radius={floatingMiniPlayer.coverRadius} holdPrevious onLoadArtwork={setLoaded} />
          )}
          <View style={[styles.copy, { paddingBottom: bottom }]}>
            {titles && <SwipeTitles swipe={swipe} current={{ key: line.key, title: line.title, subtitle }} previous={previous} next={next}
              twoLines statusShown={status !== null || loading === 'slow'} maxFontSizeMultiplier={displayFontScale}
              titleStyle={[styles.title, { lineHeight, color: colors.onSurface }]}
              subtitleStyle={[styles.subtitle, { lineHeight, color: status ? colors.primary : colors.onSurfaceVariant }]} />}
          </View>
        </Pressable>
        {/* Where it plays only when that is news: another device, or none (a phone outline beside the
            heart read as an empty box, and this phone needs no saying). Now Playing always shows it. */}
        {(remote || detached) && <IconButton icon={detached ? DETACHED_SYMBOL : output.icon} accessibilityLabel={deviceLabel} onPress={onDevices}
          color={colors.primary} />}
        {track && <IconButton icon={heart.icon} {...libraryToggle(heart, track.title)}
          onPress={preview ? undefined : () => {
            (heart.selected ? haptics.toggleOff : haptics.toggleOn)();
            toggleLiked();
          }} color={heartColor(heart, palette, colors.onSurfaceVariant)} />}
        <View style={styles.play}>
          <PlayPauseButton size="small" easeColor playing={playing} busy={loading !== 'none'} dimmed={hostControls} label={playPauseLabel(playing, loading)}
            onPress={preview ? undefined : togglePlay} />
        </View>
        <Progress preview={preview} />
      </Animated.View>
    </View>
  );
}

/**
 * How far the song has played: a bar inset inside the card's foot, its round ends clear of the
 * card's rounded ends and its track showing the rest of the song (as iOS's capsule has it), so the
 * progress is part of the card rather than a line along its edge. It is in the card's own scheme
 * (`primary`, 3:1 on the card), never the song's. It keeps time with the playback clock natively
 * (`WavyBar`, flat and without a handle), drawing again only when it has moved a pixel, so nothing
 * here re-renders as the song plays. It runs only while it can be seen: the bubble's own while
 * Now Playing is away, the preview's while it is up.
 */
function Progress({ preview }: { preview: boolean }) {
  const colors = useM3Colors();
  const durationMs = useCurrentDurationMs();
  const visible = usePlayerShown() === preview;
  const clock = usePositionClock(durationMs, visible);
  // A native tint can't ease: it switches as the card's colours around it are half way to a new scheme.
  const tint = useHalfwayColor(colors.primary);
  const trackTint = useHalfwayColor(withAlpha(colors.onSurface, 0.14));
  if (!WavyBar) return null;
  return <WavyBar pointerEvents="none" style={styles.progress} handle={false} thickness={floatingMiniPlayer.progress} clock={clock} running={visible}
    tint={tint} trackTint={trackTint} />;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingRight: 4 },
  info: { flex: 1, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: floatingMiniPlayer.coverInset },
  copy: { flex: 1, alignSelf: 'stretch', paddingRight: 4 },
  title: typeStyle('titleSmall'),
  subtitle: typeStyle('bodyMedium'),
  play: { marginLeft: 2, marginRight: 2 },
  progress: {
    position: 'absolute', left: floatingMiniPlayer.progressInset.side, right: floatingMiniPlayer.progressInset.side,
    bottom: floatingMiniPlayer.progressInset.bottom, height: floatingMiniPlayer.progress,
  },
});
