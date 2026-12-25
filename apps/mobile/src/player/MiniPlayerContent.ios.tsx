import { Host, HStack } from '@expo/ui/swift-ui';
import { frame } from '@expo/ui/swift-ui/modifiers';
import { useRef, type ComponentProps } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View, type HostInstance } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import NowPlaying from '../../modules/now-playing';
import { IconButton, Symbol } from '../native/Controls';
import { useLoading, useCurrentEntryId, useCurrentTrack, useIsPlaying, usePlaybackActions, usePlaybackOutput } from '../playback';
import { heartColor } from '../library/heart';
import { holdFeedback, selectionFeedback } from './design';
import { buildOutputButtonBehavior, outputButtonAccessibility, playbackDestination, playbackRoutePicker } from './destination';
import { useOutputButtonActions } from './outputButtonActions';
import { useAudioRoute } from './useAudioRoute';
import { useCurrentTrackHeart } from './useCurrentTrackHeart';
import { playPauseLabel, STILL_LOADING_LABEL } from './loading';
import { Cover } from '../ui';
import { miniCoverSize, usePlayerTransition } from './transition';
import type { MiniPlayerContentProps } from './MiniPlayerContent';
import { spokenStatus } from './playbackStatus';
import { useStatusLines } from './usePlaybackStatus';
import { MarqueeTitle, miniTitleInset } from './MarqueeTitle.ios';
import { skipActions, SwipeTitles, useSkipNeighbours } from './SwipeTitles';

import { radii, useArtworkColors, useColors } from '../theme';

/**
 * The mini-player: the cover, the title over the artist, then where the music plays, the heart
 * and play or pause. No next button: a swipe skips. Inline with the minimized tab bar it keeps
 * the cover, the title and play or pause.
 *
 * The bubble has a fixed height (the system's tab bar accessory). Two lines fit it up to xLarge
 * (font scale 1.118); from xxLarge on (1.235) they would not, so the bubble shows the title
 * alone, which may then grow as far as the first accessibility size. A playback status (a
 * skipped song, a pause the server caused) keeps both lines at every size, held at xLarge: the
 * app has no toasts.
 */
const twoLineFontScale = 1.15;
/** The font scales of xLarge and of the first accessibility size: the caps above. */
const twoLineLimit = 1.118;
const oneLineLimit = 1.786;
/** Keep the destination and heart symbols smaller than Play, with the same touch area. */
const sideSymbol = 19;
const buttonWidth = 44;

export function MiniPlayerContent({
  compact = false, native = false, containerRef, onOpen, onDevices, preview = false, swipe, previewTitleStyle,
}: MiniPlayerContentProps & { previewTitleStyle?: ComponentProps<typeof Animated.View>['style'] }) {
  const colors = useColors();
  // Narrow reads: a seek, a queue edit further down or another device's news leave the bubble alone.
  const current = useCurrentEntryId();
  const track = useCurrentTrack();
  const playing = useIsPlaying();
  const actions = usePlaybackActions();
  const { previous, next } = useSkipNeighbours();
  const loading = useLoading();
  // An aside (offline, the song isn't on the phone) leaves the artist: Now Playing says it.
  const status = useStatusLines().line;
  // Until the current song's details load, say nothing rather than claim nothing is playing.
  const title = track?.title ?? (current ? '' : 'Not Playing');
  // What playback has to say comes first, for its few seconds or for as long as the pause it explains.
  const subtitle = status ? status.message : loading === 'slow' ? STILL_LOADING_LABEL : track?.artistCredit ?? '';
  const openerLabel = ['Open Now Playing', title, track?.artistCredit, status ? spokenStatus(status) : loading === 'slow' ? STILL_LOADING_LABEL : ''].filter(Boolean).join(', ');
  const { fontScale } = useWindowDimensions();
  // With nothing playing there is no artist: "Not Playing" alone, centred, rather than over an empty line.
  const twoLines = !compact && (status !== null || (current !== null && fontScale < twoLineFontScale));
  const showHeart = !compact && current !== null;
  const titleStyle = [styles.title, { color: colors.text }];
  const limit = twoLines || compact ? twoLineLimit : oneLineLimit;
  const size = miniCoverSize(compact, native);
  const { motion } = usePlayerTransition();
  // The cover crossfades to a new song's (`Cover`'s transition) while holding the previous cover so it never flashes a placeholder.
  const cover = preview ? <View style={{ width: size, height: size }} /> : <Cover artwork={track?.album?.artwork} size={size} radius={radii.rowCover} holdPrevious />;
  // While Now Playing grows out of this bubble it draws the bubble's content itself. Stay barely
  // visible rather than hidden so the controls still take touches as the player settles back in.
  const visibility = useAnimatedStyle(() => ({
    opacity: preview || !motion.active.value || motion.layout.value !== 'ready' || !motion.bubble.value ? 1 : 0.02,
  }));

  return <View ref={containerRef} collapsable={false} pointerEvents={preview ? 'none' : 'auto'}
    accessibilityElementsHidden={preview} style={styles.container}>
    {/* Lay out the strip and the fixed-width buttons in the same row. A title hosted inside
        SwiftUI could keep its old width as the accessory resized, drawing across the buttons. */}
    <Animated.View style={[styles.row, compact && styles.inline, visibility]}>
      <Pressable accessibilityRole="button"
        accessibilityLabel={openerLabel}
        {...skipActions(swipe, onOpen, previous !== null, next !== null)}
        onPress={onOpen} style={styles.opener}>
        {cover}
        <Animated.View style={[styles.titles, previewTitleStyle]}>
          <SwipeTitles swipe={swipe} current={{ key: current ?? '', title, subtitle }} previous={previous} next={next}
            twoLines={twoLines} statusShown={status !== null || loading === 'slow'} onlyInView
            leadingInset={miniTitleInset} maxFontSizeMultiplier={limit} titleStyle={titleStyle}
            currentTitle={<MarqueeTitle key={`${current}-${compact}`} title={title || ' '} mini visible={!preview}
              maxFontSizeMultiplier={limit} style={titleStyle} />}
            // Not `muted`: the glass turns mid-gray over bright covers, where secondary gray falls to 1.4:1.
            subtitleStyle={[styles.subtitle, { color: colors.text }]} />
        </Animated.View>
      </Pressable>
      {!compact && <Destination onDevices={preview ? undefined : onDevices} preview={preview} />}
      {/* The keyboard must not shift the buttons inside the tab accessory. */}
      <Host ignoreSafeArea="all" style={{ width: showHeart ? 2 * buttonWidth : buttonWidth, height: 44 }}>
        <HStack spacing={0} modifiers={[frame({ maxHeight: Infinity })]}>
          {showHeart && <Heart preview={preview} />}
          <IconButton symbol={playing ? 'pause.fill' : 'play.fill'} label={playPauseLabel(playing, loading)}
            busy={loading !== 'none'} size={compact ? 19 : 21} width={buttonWidth}
            onPress={preview ? undefined : () => { selectionFeedback(); actions.playPause(); }} />
        </HStack>
      </Host>
    </Animated.View>
  </View>;
}

const noop = () => {};

/**
 * Where the music plays, matching Now Playing's output button. Tap and long-press actions follow
 * Settings -> Interface -> Output Button (Squirmy Playback Menu on tap and AirPlay Menu on long
 * press by default), with VoiceOver hints and custom actions matching whichever gestures are active.
 */
function Destination({ onDevices, preview }: { onDevices?: () => void; preview: boolean }) {
  const colors = useColors();
  const output = usePlaybackOutput();
  const destination = playbackDestination(output, useAudioRoute());
  const routePicker = playbackRoutePicker(output, NowPlaying);
  const outputButtonActions = useOutputButtonActions();
  const button = useRef<HostInstance>(null);
  const behavior = buildOutputButtonBehavior(outputButtonActions, {
    routePicker,
    anchor: () => button.current,
    onDevices: () => onDevices?.(),
    onTapFeedback: selectionFeedback,
    onLongPressFeedback: holdFeedback,
  });
  const interactive = !preview && Boolean(behavior.onPress || behavior.onLongPress);
  const accessibility = !preview
    ? outputButtonAccessibility(behavior.tapAction, behavior.longPressAction, {
      onTap: behavior.onPress,
      onLongPress: behavior.onLongPress,
    })
    : {};
  // Draw with SwiftUI's `Symbol` at the same point size as the heart beside it so wide device
  // symbols (`laptopcomputer`, `airpods.pro`, `appletv.fill`, detached) keep their optical height
  // instead of shrinking inside a square `SymbolView` box.
  const symbol = <View pointerEvents="none" style={styles.symbolHost}>
    <Host ignoreSafeArea="all" style={styles.symbolHost}>
      <HStack modifiers={[frame({ width: buttonWidth, height: 44 })]}>
        <Symbol name={destination.icon} size={sideSymbol} color={destination.away ? colors.accent : colors.text} />
      </HStack>
    </Host>
  </View>;
  if (!interactive) {
    return <View accessible={!preview} accessibilityLabel={destination.label} {...accessibility} style={styles.destination}>
      {symbol}
    </View>;
  }
  // When only tap is enabled, a silent long-press handler claims holds so releasing a long press
  // does not fall through to tap when Long Press is set to Do Nothing.
  const onLongPress = behavior.onLongPress ?? (behavior.onPress ? noop : undefined);
  return <Pressable ref={button} accessible accessibilityLabel={destination.label}
    {...accessibility}
    onPress={behavior.onPress}
    onLongPress={onLongPress}
    delayLongPress={400}
    style={({ pressed }) => [styles.destination, pressed && styles.pressed]}>
    {symbol}
  </Pressable>;
}

/** The playing song's heart: filled in the cover/glass liked purple once saved, matching Now Playing, the queue and collection pages over the translucent glass pill. */
function Heart({ preview }: { preview: boolean }) {
  const colors = useColors();
  const artworkColors = useArtworkColors();
  const track = useCurrentTrack();
  const { heart, toggle } = useCurrentTrackHeart();
  return <IconButton symbol={heart.icon} label={heart.label} selected={heart.selected} size={sideSymbol} width={buttonWidth}
    color={heart.selected && !heart.failed ? artworkColors.liked : heartColor(heart, colors, colors.text)}
    onPress={preview || !track ? undefined : toggle} />;
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  row: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingLeft: 12, paddingRight: 4 },
  inline: { paddingLeft: 10 },
  titles: { flex: 1, justifyContent: 'center' },
  destination: { width: buttonWidth, height: 44, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.35 },
  symbolHost: { width: buttonWidth, height: 44 },
  opener: { flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: 44, overflow: 'hidden' },
  // SwiftUI's subheadline and caption, which grow with the system text size as these do.
  title: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  subtitle: { fontSize: 12, lineHeight: 16 },
});
