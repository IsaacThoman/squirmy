import { argbFromHex, Hct, hexFromArgb } from '@material/material-color-utilities';
import type { TrackSummary } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { usePathname, useRouter } from 'expo-router';
import { memo, useCallback, useEffect, type ComponentRef, useMemo, useRef, useState, type PropsWithChildren, type RefObject } from 'react';
import { BackHandler, PixelRatio, StyleSheet, useWindowDimensions, View, type TextProps } from 'react-native';
import { GestureDetector, useCompetingGestures, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  Easing, Extrapolation, FadeIn, FadeOut, interpolate, interpolateColor, LayoutAnimationConfig, useAnimatedReaction, useAnimatedStyle, useSharedValue,
  withDelay, withSequence, withTiming, type SharedValue,
} from 'react-native-reanimated';
import { initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { formatDuration, formatRemaining, playingFromLabel, streamFormat } from '@squirmy/client-core';
import { useArtworkPreview } from './data/artworkPreview';
import { useOverridesBackdrop } from './backgroundColor';
import { heartColor } from './library/heart';
import { layerAccess } from './material/layerAccess';
import { OfflineMark } from './library/MaterialTab';
import { trackLinks } from './library/trackActionList';
import { useRunTrackAction } from './library/trackActions';
import { MiniPlayerContent } from './MiniPlayer';
import {
  grab, progress, settle, sideInsets, travel, useBubbleVariants, usePlayerTransition, type Bubble, type BubbleVariant, type Motion, type PlayerPage,
} from './player/transition';
import {
  useCurrentDurationMs, useCurrentEntryId, useCurrentFromAutoplay, useCurrentFromManual, useCurrentTrack, useIsPlaying, useLoading, usePlaybackActions, usePlaybackModes,
  usePlaybackOutput, usePlaybackSignal, usePlaybackSpeed, usePositionClock, usePositionEvery, useSleepTimer, useSlowLoading,
} from './playback';
import { DETACHED_LABEL, DETACHED_SYMBOL } from './player/detach';
import { playPauseLabel, STILL_LOADING_LABEL } from './player/loading';
import { artworkTransform, type ArtworkFrame } from './player/artwork';
import { PrefetchAhead, SwipeArtwork } from './player/SwipeArtwork';
import { usePlaybackStatus } from './player/usePlaybackStatus';
import { usePlayerSettled, usePlayerShown } from './player/visibility';
import { useShowTransportModes } from './player/transportModes';
import { nativeVisualizer } from '../modules/audio-engine';
import { PhoneVisualizer } from './player/PhoneVisualizer';
import { useVolumeSlider } from './player/volume';
import { FormatPill } from './FormatPill';
import { PredictiveBack } from '../modules/now-playing';
import LyricsPage, { type LyricsHandle, type LyricsProps } from './player/LyricsPage';
import { planLyricsPrepare, type HeldLyrics } from './player/lyrics';
import { useTrackLyrics } from './player/useTrackLyrics';
import QueuePage from './player/QueuePage';
import { PlayPauseButton } from './player/PlayPauseButton';
import { WavyScrubber } from './player/WavyScrubber';
import { PlaybackSpeedSheet, SleepTimerSheet, speedLabel } from './player/PlaybackSheets';
import { useCurrentTrackHeart } from './player/useCurrentTrackHeart';
import { seekLanded } from './player/scrub';
import { clockPosition, stoppedClock } from './player/clock';
import { useSkipSwipe } from './player/SwipeStrip';
import { artworkTextLayout, miniTextLayout, titleAroundCover } from './player/titlePath';
import { displayFontScale, secondaryFontScale } from './fontScale';
import { groupedControlsWidth, groupsPlayer, tabletArtworkLimit, tabletArtworkSize, tabletPaneWidth } from './player/layout';
import {
  Button, ContentScheme, DropdownMenu, haptics, IconButton, iconButtonSizes, MenuAnchor, Slider, Text, Touchable, shape, typeStyle,
  useArtworkScheme, useChromeColors, useM3Colors, useM3Scheme, useShowPlayerScheme, useVolumeSliderColors, withAlpha,
} from './material';
import { BackdropContext, backdropColorAt, coverBackdrop, queueChroma, type Backdrop as BackdropColors } from './player/backdrop';
import { SystemBack } from './systemBack';
import { Icon } from './ui';
import { libraryToggle, playbackPositionLabel, volumePercent } from './material/playbackAccessibility';
import { useTalkBackFocus } from './material/useTalkBackFocus';
import { useColors } from './theme';

/** The top bar: collapse, what plays from, and the sleep timer and speed. */
const topBarHeight = 64;
/** The artwork, the title, the scrubber and the controls share these edges. */
const edgeInset = 24;
const artworkRadius = shape.extraLarge;
const compactArtworkSize = 56;
const compactArtworkRadius = shape.medium;
const compactArtworkTop = 4;
/** Between the song's row over the lyrics and the queue, and the page under it. */
const compactMetadataGap = 8;
const miniCoverRadius = 8;
const handover = 50;
/** Routes shown as sheets over the player: back closes them, not the player. */
const sheetRoutes = ['/devices', '/listen-together', '/track-actions', '/track-info', '/track-credits', '/add-to-playlist', '/name-playlist'];
const modeMotion = { duration: 380, easing: Easing.bezier(0.2, 0, 0, 1) };
/** Material's fade through: out over 90 ms, then in over 210 ms on the emphasized decelerate curve, growing from 92 %. */
const fadeOut = { duration: 90 };
const fadeIn = { duration: 210, easing: Easing.bezier(0.05, 0.7, 0.1, 1) };
/** How far above the transport the lyrics start fading into the page. */
const washFade = 56;
const chromeMotion = { duration: 300, easing: Easing.bezier(0.2, 0, 0, 1) };
const clamp = Extrapolation.CLAMP;
/** How far the predictive back gesture carries the player towards the mini-player before it is let go. */
const backReach = 0.22;
/**
 * The song's title on the page: headlineMedium a step heavier than emphasized (extra bold), so it
 * holds its own under a 360 dp cover without cutting a title a larger size would.
 */
const titleRole = 'headlineMediumEmphasized';
const titleWeight = { fontWeight: '800' } as const;
/** How far a long title may shrink to fit its line before it ends in an ellipsis: still larger than the artist's. */
const titleMinScale = 0.78;
/**
 * Give long names a little room on the full page and its flying copy. Respect a larger system type
 * setting and keep the compact header at its normal size. Android draws no ellipsis on text it
 * shrinks to fit, so a title too long even at the smallest size (`cut`) is set at that size instead.
 */
function useFitTitle({ compact = false, cut = false }: { compact?: boolean; cut?: boolean }): Pick<TextProps, 'adjustsFontSizeToFit' | 'style'> {
  const { fontScale } = useWindowDimensions();
  if (compact || fontScale > 1) return {};
  const smallest = (typeStyle(titleRole).fontSize ?? 28) * titleMinScale;
  if (cut) return { style: { fontSize: smallest } };
  // Android ignores `minimumFontScale`. Its floor is a size in pixels, which React Native's types leave
  // out: rounded down, so a title that fits at the size above always fits here too.
  const floor = { minimumFontSize: Math.floor(PixelRatio.get() * smallest * fontScale) };
  return { adjustsFontSizeToFit: true, ...floor };
}
/**
 * Where, in the open and close (0 closed, 1 open), the page's controls (the transport, the heart
 * and ⋮, the lyrics and the queue) fade: one container transform, as iOS's player grows. The
 * mini-player's own buttons give way in the first sixth (`BubbleContent`), and the page's come in
 * through the middle of the way, riding the growing card's foot (`transportStyle`) and kept under
 * the flying title, so a tap, a drag that stops anywhere and a predictive back's peek
 * (`backReach`) all show the page itself taking shape, never a bare card that cuts to it.
 */
const controlsFade = [0.3, 0.62];
/**
 * The heart and ⋮ beside the title travel with it (`titleActionsPose`): they come in once it has
 * gone under the cover and the mini-player's buttons are gone, so they never meet those.
 */
const titleActionsFade = [0.42, 0.68];
/** The top bar comes in as the card's top nears it, before the artwork has landed under it. */
const topBarFade = [0.5, 0.82];
/** Material's scrim over what is beneath a full-screen container as it grows (32 %). */
const scrimOpacity = 0.32;
/** The least the transport shrinks to fit between the flying title and the card's foot; past that it rides under the foot. */
const transportMinScale = 0.62;
/** Between the flying title's lines (and the heart and ⋮) and the transport while the card grows. */
const transportGap = 12;
/** In a wide window the controls follow the title this closely, all one group with the cover. */
const groupGap = 12;

type DetailPage = Exclude<PlayerPage, 'player'>;
type Sheet = 'sleep' | 'speed' | null;

/** The artwork on its way between the bubble's cover and its place in the player, `y` from the panel's top. */
function artworkInFlight(bubble: Bubble, follow: number, placed: ArtworkFrame): ArtworkFrame & { margin: number } {
  'worklet';
  const coverX = bubble.x + bubble.coverInset;
  const coverY = (bubble.height - bubble.coverSize) / 2;
  const drop = 1 - (1 - follow) ** 3;
  return {
    x: coverX + (placed.x - coverX) * follow,
    y: coverY + (placed.y - coverY) * drop,
    size: bubble.coverSize + (placed.size - bubble.coverSize) * follow,
    radius: miniCoverRadius + (placed.radius - miniCoverRadius) * follow,
    margin: coverY,
  };
}

/** How much of the page's own fill shows: none while the panel's top edge is still on the bubble's. */
function fill(lead: number) {
  'worklet';
  return interpolate(lead, [0.02, 0.1], [0, 1], clamp);
}

/**
 * Android's Now Playing: a full-screen page in the colours of the song's cover (Material's
 * content-based colour), growing out of the docked mini-player and going back into it. It stays
 * unmounted on cold launch until the user first touches or opens the mini-player, avoiding Compose
 * views, backdrop generation and gesture setup during the first frame. Once mounted it stays
 * mounted so every subsequent expand/collapse is instantaneous. iOS's is `Player.ios.tsx`.
 */
export default function Player() {
  const { motion } = usePlayerTransition();
  const [mounted, setMounted] = useState(false);
  useAnimatedReaction(
    () => motion.active.value,
    (active) => {
      if (active) scheduleOnRN(setMounted, true);
    },
  );
  if (!mounted) return null;
  return <NowPlaying />;
}

function NowPlaying() {
  const appColors = useM3Colors();
  // The mini-player's scheme (the page's in front, or the app's): Now Playing grows out of it.
  const chromeColors = useChromeColors();
  const router = useRouter();
  const { motion, close } = usePlayerTransition();
  const [page, setPage] = useState<PlayerPage>('player');
  const [visualizer, setVisualizer] = useState(false);
  const closeVisualizer = useCallback(() => setVisualizer(false), []);
  const [seenQueue, setSeenQueue] = useState(false);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [lyricsHideControls, setLyricsHideControls] = useState(false);
  // The song's row over the lyrics and the queue: the lyrics run up under it.
  const [songRowHeight, setSongRowHeight] = useState(0);
  // How far the transport has come back. It takes touches only once it has (a tap that brings it
  // back must not land on a button the reader cannot see yet), and none from the moment it starts to go.
  const transportShown = useSharedValue(1);
  const lyricsPage = useRef<LyricsHandle>(null);
  const [transportHeight, setTransportHeight] = useState(0);
  const [availableHeight, setAvailableHeight] = useState(0);
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const top = insets.top || initialWindowMetrics?.insets.top || 0;
  const bottom = insets.bottom || initialWindowMetrics?.insets.bottom || 0;
  const contentWidth = width - insets.left - insets.right;
  const currentId = useCurrentEntryId();
  const track = useCurrentTrack();
  const slowLoading = useSlowLoading();
  const overrideBackdrop = useOverridesBackdrop();
  const artwork = useArtworkPreview(track?.album?.artwork);
  const artworkScheme = useArtworkScheme(overrideBackdrop ? null : artwork);
  const pageColors = artworkScheme ?? appColors;
  // Sheets opened from Now Playing (a song's details, its credits) take its colours unless overridden.
  useShowPlayerScheme(overrideBackdrop ? null : artwork, usePlayerShown());
  const { dark } = useM3Scheme();
  // Compute only the backdrop needed for the active page so switching tracks on Lyrics or Queue
  // never builds a second unused glow bitmap. The queue sits on a quieter field (no glows, and in
  // dark less chroma); lyrics fade into the gradient under the transport (`glows: 'art'`).
  // When Override background blurs is on, Now Playing sits on the user's app background colour.
  const shownBackdrop = useMemo<BackdropColors>(() => {
    if (overrideBackdrop) {
      const flat = appColors.surface;
      return { colors: [flat, flat, flat, flat], locations: [0, 0.38, 0.72, 1], glow: null };
    }
    if (page === 'queue') return coverBackdrop(artwork, pageColors, dark, { chroma: dark ? queueChroma : 1, glows: false });
    if (page === 'lyrics') return coverBackdrop(artwork, pageColors, dark, { glows: 'art' });
    return coverBackdrop(artwork, pageColors, dark);
  }, [appColors.surface, artwork, dark, overrideBackdrop, page, pageColors]);
  const detail = useSharedValue(0);
  // Where the title and artist sit on the page (with the artwork, and compact with the lyrics or
  // queue), for the one title and artist that fly between the mini-player and the page.
  const pageRef = useRef<ComponentRef<typeof View>>(null);
  const fullLines = useSharedValue<LinesFrame | null>(null);
  const compactLines = useSharedValue<LinesFrame | null>(null);
  const dragStart = useSharedValue(0);
  const startLead = useSharedValue(1);
  const startFollow = useSharedValue(1);
  // A tablet's or an unfolded foldable's window keeps the cover, the title and the controls together
  // as one centred group, and with the room for it opens the lyrics and the queue in a pane beside
  // them (`docked`). The window's size decides, never the device: a phone's is laid out as ever.
  const wide = groupsPlayer(contentWidth, height);
  const paneWidth = tabletPaneWidth(contentWidth, height, fontScale);
  const docked = paneWidth > 0;
  const paneOpen = docked && page !== 'player';
  const paneProgress = useSharedValue(0);
  // Bumped once the pane has come to rest, for the title's place to be measured again.
  const [paneRests, setPaneRests] = useState(0);
  const smallScreen = height < (wide ? 900 : 760);
  const artworkGap = smallScreen ? 16 : 24;
  const deckHeight = availableHeight || height - 380;
  const { height: metadataHeight, lines: artworkLines } = artworkTextLayout(fontScale, deckHeight - artworkGap, smallScreen);
  const groupRoom = metadataHeight + artworkGap + groupGap;
  const groupedArtSize = (column: number) => Math.max(96, tabletArtworkSize(column, deckHeight, groupRoom));
  const artSize = wide ? groupedArtSize(contentWidth)
    : Math.max(1, Math.min(contentWidth - edgeInset * 2, 440, Math.max(96, deckHeight - metadataHeight - artworkGap)));
  const artSizeBesidePane = docked ? groupedArtSize(contentWidth - paneWidth) : artSize;
  // The cover's middle down the pane's height, which the sung line keeps level with.
  const coverMiddle = docked ? Math.max(0, (deckHeight - artSizeBesidePane - groupRoom) / 2) + artSizeBesidePane / 2 : undefined;
  const artworkPage = docked || page === 'player';
  const title = track?.title ?? (currentId ? '' : 'Not Playing');
  const subtitle = slowLoading ? STILL_LOADING_LABEL : track?.artistCredit ?? '';
  // The song whose title does not fit its line at the smallest size (`useFitTitle`), until it has the room again.
  const [cutTitle, setCutTitle] = useState<string | null>(null);
  const status = usePlaybackStatus();
  const statusLabel = status ? (status.detail ? `${status.message}. ${status.detail}` : status.message) : undefined;

  useEffect(() => {
    detail.set(withTiming(artworkPage ? 0 : 1, modeMotion));
  }, [artworkPage, detail]);
  useEffect(() => {
    const rested = () => setPaneRests(count => count + 1);
    paneProgress.set(docked ? withTiming(paneOpen ? 1 : 0, modeMotion, done => { if (done) scheduleOnRN(rested); }) : 0);
  }, [docked, paneOpen, paneProgress]);
  // The queue is mounted, hidden, once the player has settled open, so its first showing fades
  // in at once rather than after a frame of building it.
  const settled = usePlayerSettled();
  useEffect(() => {
    if (!settled || seenQueue) return;
    const timer = setTimeout(() => setSeenQueue(true), 400);
    return () => clearTimeout(timer);
  }, [settled, seenQueue]);

  const dismissPan = {
    activeOffsetY: 8,
    failOffsetY: -10,
    failOffsetX: [-14, 14],
    onActivate: (event) => {
      'worklet';
      if (!motion.active.value || !motion.bubble.value) return;
      grab(motion);
      startLead.value = motion.lead.value;
      startFollow.value = motion.follow.value;
      dragStart.value = event.translationY;
    },
    onUpdate: (event) => {
      'worklet';
      const bubble = motion.bubble.value;
      if (!bubble || !motion.dragging.value) return;
      const moved = (event.translationY - dragStart.value) / travel(bubble);
      motion.lead.value = Math.min(1, Math.max(0, startLead.value - moved));
      motion.follow.value = Math.min(1, Math.max(0, startFollow.value - moved));
    },
    onDeactivate: (event) => {
      'worklet';
      if (!motion.active.value) return;
      const bubble = motion.bubble.value;
      const closes = !event.canceled && event.velocityY > -300 && (event.translationY > 88 || event.velocityY > 760);
      settle(motion, !closes, bubble ? -event.velocityY / travel(bubble) : 0);
    },
  } satisfies Parameters<typeof usePanGesture>[0];
  const topBarDismiss = usePanGesture(dismissPan);
  const artworkDismiss = usePanGesture(dismissPan);
  const transportDismiss = usePanGesture(dismissPan);
  const swipe = useSkipSwipe(motion, { kind: 'artwork', currentId, feedback: haptics.gestureEnd });
  const artworkGesture = useCompetingGestures(artworkDismiss, swipe.gesture);

  // The playing column narrows as the pane opens, and the cover, the title and the controls with it.
  // Every style that uses these reads `paneProgress` itself and passes it in, so it runs again as that changes.
  const columnStyle = useAnimatedStyle(() => ({ width: contentWidth - paneWidth * paneProgress.value }));
  const paneStyle = useAnimatedStyle(() => ({ transform: [{ translateX: (paneWidth + insets.right) * (1 - paneProgress.value) }] }));
  const artworkSlotStyle = useAnimatedStyle(() => ({ height: artSize + (artSizeBesidePane - artSize) * paneProgress.value }));
  const controlsWidth = groupedControlsWidth(artSize, contentWidth);
  const controlsWidthBesidePane = groupedControlsWidth(artSizeBesidePane, contentWidth - paneWidth);
  const metadataWidthStyle = useAnimatedStyle(() => wide
    ? { width: controlsWidth + (controlsWidthBesidePane - controlsWidth) * paneProgress.value }
    : { width: Math.min(440, contentWidth - edgeInset * 2) });
  // Over full-width lyrics or queue (a window too narrow for the pane) the controls take a phone's width again.
  const transportWidth = Math.min(520, contentWidth);
  const transportWidthStyle = useAnimatedStyle(() => {
    if (!wide) return { width: transportWidth };
    const grouped = controlsWidth + (controlsWidthBesidePane - controlsWidth) * paneProgress.value + edgeInset * 2;
    return { width: grouped + (Math.max(transportWidth, grouped) - grouped) * detail.value };
  });
  /** How far the group sits from the deck's top (and the controls from its foot), centred in the room the cover leaves. */
  const groupInset = (pane: number) => {
    'worklet';
    return wide ? Math.max(0, deckHeight - groupRoom - artSize - (artSizeBesidePane - artSize) * pane) / 2 : 0;
  };
  const placedArtwork = (d: number, pane: number): ArtworkFrame => {
    'worklet';
    const size = artSize + (artSizeBesidePane - artSize) * pane;
    const artX = (contentWidth - paneWidth * pane - size) / 2;
    const artY = groupInset(pane);
    return {
      x: insets.left + artX + (edgeInset - artX) * d,
      y: top + topBarHeight + artY + (compactArtworkTop - artY) * d,
      size: size + (compactArtworkSize - size) * d,
      radius: artworkRadius + (compactArtworkRadius - artworkRadius) * d,
    };
  };

  const pageColor = pageColors.surfaceContainer;
  // The mini-player's card, in the chrome's scheme (`MaterialTabs`): the panel turns from it to the song's as it grows.
  const bubbleColor = chromeColors.surfaceContainerHigh;
  // The panel's height while it grows out of the mini-player or goes back into it: from its top
  // edge down to the trailing floor, never shorter than the bubble or than the flying cover (and
  // the title and artist under it) needs.
  const panelHeight = (bubble: Bubble, lead: number, follow: number) => {
    'worklet';
    const placed = placedArtwork(detail.value, paneProgress.value);
    const art = artworkInFlight(bubble, follow, placed);
    const edge = bubble.y * (1 - lead);
    const floor = bubble.y + bubble.height + (height - bubble.y - bubble.height) * follow;
    // Room under the cover for the title and artist flying with it (`TitleFlight`); over the
    // lyrics or the queue they sit beside the small cover instead.
    const lines = fullLines.value;
    const linesRoom = lines
      ? Math.max(0, lines.y + lines.height - placed.y - placed.size) * (art.size / placed.size) * linesUnderCover(lead, follow) * (1 - detail.value)
      : 0;
    return Math.max(bubble.height, floor - edge, art.y + art.size + art.margin + linesRoom);
  };
  const panelStyle = useAnimatedStyle(() => {
    const bubble = motion.bubble.value;
    const { lead, follow } = progress(motion);
    if (!bubble) return { left: 0, top: 0, width, height, borderRadius: 0, opacity: lead, backgroundColor: pageColor };
    const { left, right } = sideInsets(bubble, follow, width);
    return {
      left,
      top: bubble.y * (1 - lead),
      width: width - left - right,
      height: panelHeight(bubble, lead, follow),
      // Square only once fully open, so a predictive back's first move already rounds the corners as it shrinks the page.
      borderRadius: interpolate(follow, [0, 0.3, 1 - backReach, 1], [bubble.radius ?? bubble.height / 2, shape.extraLarge, shape.extraLarge, 0]),
      opacity: 1,
      backgroundColor: interpolateColor(follow, [0, 0.35], [bubbleColor, pageColor]),
    };
  });

  const pageStyle = useAnimatedStyle(() => {
    const bubble = motion.bubble.value;
    return { transform: [{ translateX: bubble ? -sideInsets(bubble, progress(motion).follow, width).left : 0 }] };
  });

  const backdropStyle = useAnimatedStyle(() => {
    if (!motion.bubble.value) return { opacity: 1 };
    const { lead, follow } = progress(motion);
    return { opacity: interpolate(follow, [0, 0.4], [0, 1], clamp) * fill(lead) };
  });

  // The cover and the title fly (`TitleFlight`) and the page's colour grows with the panel; the
  // rest of the page waits for them (`controlsFade`), so nothing on it floats detached from the card.
  const contentStyle = useAnimatedStyle(() => {
    if (!motion.bubble.value) return { opacity: 1 };
    const { lead, follow } = progress(motion);
    return { opacity: interpolate(Math.min(lead, follow), controlsFade, [0, 1], clamp) };
  });

  const topBarStyle = useAnimatedStyle(() => ({
    opacity: motion.bubble.value ? interpolate(progress(motion).lead, topBarFade, [0, 1], clamp) : 1,
  }));

  // Laid out once at its size in the player and moved there by transforms, so the cover is
  // decoded once, at full size, and nothing is laid out while it flies.
  const artworkFrame = (bubble: Bubble | null, follow: number, d: number, pane: number): ArtworkFrame => {
    'worklet';
    const placed = placedArtwork(d, pane);
    if (!bubble) return placed;
    const art = artworkInFlight(bubble, follow, placed);
    return { ...art, x: art.x - sideInsets(bubble, follow, width).left };
  };
  // The cover's flight, for the title and artist to keep beside it (`TitleFlight`).
  // A worklet rather than a derived value, so the lines read the cover's frame as it is drawn, not a frame late.
  const coverPath = (): CoverPath | null => {
    'worklet';
    const bubble = motion.bubble.value;
    if (!bubble) return null;
    const follow = progress(motion).follow;
    const placed = placedArtwork(detail.value, paneProgress.value);
    const art = artworkInFlight(bubble, follow, placed);
    const left = sideInsets(bubble, follow, width).left;
    return {
      x: art.x - left,
      y: art.y,
      size: art.size,
      miniX: bubble.x + bubble.coverInset - left,
      miniY: (bubble.height - bubble.coverSize) / 2,
      miniSize: bubble.coverSize,
      placedX: placed.x - left,
      placedY: placed.y,
      placedSize: placed.size,
    };
  };
  const playerLines = artworkPage ? artworkLines : 1;
  const titlePath = useTitlePath({ full: fullLines, compact: compactLines, detail, width, cover: coverPath, wrapped: playerLines > 1, cut: cutTitle === title });
  // The heart and ⋮ beside the title ride with the flying title and artist, at their scale.
  const titleActionsPose = () => {
    'worklet';
    const pose = titlePath.pose();
    const rest = fullLines.value;
    if (!pose || !rest) return null;
    const middle = (pose.title.y + pose.bottom) / 2;
    return { y: middle - (rest.y + rest.height / 2), scale: Math.min(1, pose.title.scale) };
  };
  const artworkStyle = useAnimatedStyle(() => {
    const bubble = motion.bubble.value;
    const frame = artworkFrame(bubble, progress(motion).follow, detail.value, paneProgress.value);
    return artworkTransform(frame, artSize);
  });
  // A neighbouring cover never slides over the pane.
  const artworkClipStyle = useAnimatedStyle(() => ({
    right: (paneWidth + insets.right) * paneProgress.value * (motion.bubble.value ? progress(motion).follow : 1),
  }));
  const artworkDetailsStyle = useAnimatedStyle(() => ({
    opacity: interpolate(detail.value, [0, 0.44], [1, 0], clamp),
  }));
  const compactDetailsStyle = useAnimatedStyle(() => ({
    opacity: interpolate(detail.value, [0.38, 0.92], [0, 1], clamp) *
      (motion.bubble.value ? interpolate(progress(motion).lead, topBarFade, [0, 1], clamp) : 1),
  }));
  const controlsHidden = !docked && page === 'lyrics' && lyricsHideControls;
  // The lyrics and the queue swap with the artwork by Material's fade through: the page going
  // fades out quickly, then the one coming fades in as it grows from 92 %.
  const lyricsStyle = useAnimatedStyle(() => fadeThrough(page === 'lyrics'));
  useEffect(() => {
    transportShown.set(withTiming(controlsHidden ? 0 : 1, chromeMotion));
  }, [controlsHidden, transportShown]);
  const transportStyle = useAnimatedStyle(() => {
    const bubble = motion.bubble.value;
    // Going into the mini-player (or coming out), the transport rides the panel's bottom edge
    // rather than sliding off it under the gesture bar, shrinking with the panel, and never
    // higher than just under the flying title and artist: where the card is still too short for
    // both, it shrinks further (`transportMinScale`), then rides on under the card's foot.
    let pinned = 0, scale = 1, collapse = 1;
    // In a wide window the controls rise to the title they are grouped with.
    let lift = groupInset(paneProgress.value) * (1 - detail.value);
    if (bubble) {
      const { lead, follow } = progress(motion);
      const panel = panelHeight(bubble, lead, follow);
      lift *= follow;
      const foot = panel - bottom - lift;
      scale = interpolate(follow, [0.4, 1], [0.72, 1], clamp);
      collapse = interpolate(Math.min(lead, follow), controlsFade, [0, 1], clamp);
      const lines = titlePath.pose();
      let push = 0;
      if (lines && transportHeight > 0) {
        const below = lines.bottom + (wide ? groupGap / 2 : transportGap);
        scale = Math.min(scale, Math.max(transportMinScale, (foot - below) / transportHeight));
        push = Math.max(0, below - (foot - transportHeight * scale));
      }
      pinned = height - panel - push;
    }
    return {
      opacity: transportShown.value * collapse,
      transform: [{ translateY: (1 - transportShown.value) * 24 - pinned - lift }, { scale }],
      pointerEvents: !controlsHidden && transportShown.value > 0.95 && collapse > 0.99 ? 'auto' : 'none',
    };
  });
  const queueStyle = useAnimatedStyle(() => fadeThrough(page === 'queue'));
  // Under the transport, the lyrics fade into the page's colour while it shows, so no line runs
  // under the buttons; the lyrics themselves always reach the bottom of the screen, and take it
  // when the transport fades away (nothing is laid out again as it does).
  // `wash` only reads the gradient stops (never the glow bitmap), and in light mode or on the
  // player/lyrics pages `shownBackdrop` already carries the full-chroma gradient.
  const washBackdrop = useMemo(
    () => (!overrideBackdrop && !docked && page === 'queue' && dark ? coverBackdrop(artwork, pageColors, dark, { glows: false }) : shownBackdrop),
    [artwork, dark, docked, overrideBackdrop, page, pageColors, shownBackdrop],
  );
  const washStyle = useAnimatedStyle(() => ({ opacity: transportShown.value }));
  const washHeight = transportHeight + bottom + washFade;
  const washTop = (height - washHeight) / height;
  const wash = [
    withAlpha(backdropColorAt(washBackdrop, washTop), 0),
    backdropColorAt(washBackdrop, washTop + washFade / height),
    backdropColorAt(washBackdrop, 1),
  ] as const;

  // Where the title rests changes with these, without its own layout changing.
  const linesKey = `${contentWidth} ${artSize} ${paneRests}`;
  const imageSize = wide ? tabletArtworkLimit : undefined;

  const togglePage = (next: DetailPage) => {
    haptics.segmentTick();
    if (next === 'queue') setSeenQueue(true);
    setPage(current => current === next ? 'player' : next);
  };
  const openTrackMenu = (id: string, albumId?: string | null) => pushSheet(router, { pathname: '/track-actions', params: { id, albumId: albumId ?? '' } });
  // The song playing's menu, without Play: the player's own button plays it.
  const trackMenu = track && currentId
    ? () => pushSheet(router, { pathname: '/track-actions', params: { id: track.id, albumId: track.album?.id ?? '', from: 'nowPlaying', entryId: currentId } })
    : undefined;

  const queuePanel = seenQueue && <Animated.View pointerEvents={page === 'queue' ? 'auto' : 'none'}
    {...layerAccess(page === 'queue')}
    style={[StyleSheet.absoluteFill, queueStyle]}>
    <QueuePage onTrackMenu={openTrackMenu} selected={page === 'queue'} />
  </Animated.View>;
  // In the pane they have a column to themselves, with neither the song's row nor the transport over
  // them, so those stay up, and the sung line keeps level with the cover beside it.
  const lyricsPanel = <Animated.View pointerEvents={page === 'lyrics' ? 'auto' : 'none'}
    {...layerAccess(page === 'lyrics')}
    style={[StyleSheet.absoluteFill, docked ? { bottom: -bottom } : { top: compactArtworkTop, bottom: -(transportHeight + bottom) }, lyricsStyle]}>
    <FollowingLyrics ref={lyricsPage} selected={page === 'lyrics'} onControlsHidden={setLyricsHideControls} keepControls={docked} coverMiddle={coverMiddle}
      topChrome={docked ? 0 : songRowHeight} bottomChrome={docked ? bottom : transportHeight + bottom}
      screenTop={top + topBarHeight + (docked ? 0 : compactArtworkTop)} />
    {!docked && <Animated.View pointerEvents="none" style={[styles.wash, { height: washHeight }, washStyle]}>
      <LinearGradient style={StyleSheet.absoluteFill} colors={wash} locations={[0, washFade / washHeight, 1]} />
    </Animated.View>}
  </Animated.View>;

  return (
    <Overlay onPageBack={page === 'player' ? null : () => setPage('player')}>
      <PrefetchAhead size={artSize} imageSize={imageSize} />
      <Animated.View style={[styles.panel, panelStyle]}>
        <Animated.View ref={pageRef} style={[styles.page, { width, height }, pageStyle]}>
          {/* Everything on the page takes the cover's scheme (or the app's when overridden); the mini-player it grows out of keeps the app's. */}
          <ContentScheme artwork={overrideBackdrop ? null : artwork}><BackdropContext value={shownBackdrop}>
            <Animated.View style={[StyleSheet.absoluteFill, backdropStyle]} pointerEvents="none">
              <Backdrop backdrop={shownBackdrop} />
              <PhoneVisualizer open={visualizer} close={closeVisualizer} covered={sheet !== null} light={!dark} />
            </Animated.View>
            <Animated.View {...layerAccess(sheet === null)} style={[styles.safe, { paddingTop: top, paddingBottom: bottom, paddingLeft: insets.left, paddingRight: insets.right }, contentStyle]}>
              <GestureDetector gesture={topBarDismiss}>
                <Animated.View style={[styles.topBar, topBarStyle]}>
                  <TopBar onCollapse={close} onSheet={setSheet} settled={settled} title={title} artist={track?.artistCredit} />
                </Animated.View>
              </GestureDetector>
              <View style={styles.stage}>
                <Animated.View style={[styles.column, columnStyle]}>
                  <View style={styles.deck} onLayout={(event) => setAvailableHeight(event.nativeEvent.layout.height)}>
                    <GestureDetector gesture={artworkGesture} touchAction="none">
                      <View collapsable={false} style={[styles.nowPlaying, { gap: artworkGap }, wide && styles.grouped]}
                        pointerEvents={artworkPage ? 'auto' : 'none'} {...layerAccess(artworkPage)}>
                        {/* The artwork's room: the artwork itself flies above everything, outside the page. */}
                        <Animated.View style={artworkSlotStyle} />
                        <Animated.View style={[styles.metadataSlot, { height: metadataHeight }, metadataWidthStyle, artworkDetailsStyle]}>
                          <TrackDetails track={track} title={title} subtitle={subtitle} status={status} statusLabel={statusLabel} compact={false} maxLines={artworkLines} onTrackMenu={trackMenu}
                            cut={cutTitle === title} onCut={cut => setCutTitle(cut ? title : null)}
                            page={pageRef} layoutKey={linesKey} onLinesFrame={frame => fullLines.set(frame)} actionsPose={titleActionsPose} />
                        </Animated.View>
                      </View>
                    </GestureDetector>
                    {!docked && <Animated.View style={[styles.details, compactDetailsStyle]} pointerEvents={artworkPage ? 'none' : 'auto'}
                      {...layerAccess(!artworkPage)}>
                      {/* The lyrics take the whole block, running up under the song's row (see `LyricsPage`). */}
                      {lyricsPanel}
                      {/* The song's row (and its small cover) stays when the transport fades away, as on iOS: what plays is always on screen. */}
                      <View style={styles.compactMetadata}
                        onLayout={(event) => setSongRowHeight(Math.round(event.nativeEvent.layout.height) + compactMetadataGap)}>
                        <TrackDetails track={track} title={title} subtitle={subtitle} status={status} statusLabel={statusLabel} compact onTrackMenu={trackMenu}
                          page={pageRef} layoutKey={linesKey} onLinesFrame={frame => compactLines.set(frame)} />
                      </View>
                      <View style={styles.detailPanel} pointerEvents="box-none">
                        {queuePanel}
                      </View>
                    </Animated.View>}
                  </View>
                  <GestureDetector gesture={transportDismiss}>
                    <Animated.View style={[styles.transportBox, transportStyle]}
                      {...layerAccess(!controlsHidden)}
                      onLayout={(event) => setTransportHeight(event.nativeEvent.layout.height)}
                      onTouchStart={() => lyricsPage.current?.touchControls()}>
                      <Animated.View style={[styles.transportWidth, transportWidthStyle]}>
                        <Transport entryId={currentId} compact={smallScreen} narrow={(wide ? controlsWidthBesidePane + edgeInset * 2 : contentWidth) < 380} page={page} docked={docked} onToggle={togglePage} onVisualizer={() => setVisualizer(true)}
                          onDevices={() => pushSheet(router, '/devices')} />
                      </Animated.View>
                    </Animated.View>
                  </GestureDetector>
                </Animated.View>
                {docked && <Animated.View style={[styles.pane, { width: paneWidth }, paneStyle]} pointerEvents={paneOpen ? 'box-none' : 'none'}
                  {...layerAccess(paneOpen)}>
                  {lyricsPanel}
                  {queuePanel}
                </Animated.View>}
              </View>
            </Animated.View>
            {sheet === 'sleep' && <SleepTimerSheet onClose={() => setSheet(null)} />}
            {sheet === 'speed' && <PlaybackSpeedSheet onClose={() => setSheet(null)} />}
          </BackdropContext></ContentScheme>
        </Animated.View>
        {/* The mini-player as it grows, in its own colours: the app's (its progress line alone is the song's). */}
        <Bubbles width={width} titles={playerLines > 1} />
        {/* The lines turn from the mini-player's colours to the page's as they fly. */}
        <TitleFlight title={title} subtitle={status ? status.message : subtitle} status={Boolean(status)} colors={pageColors} appColors={chromeColors}
          path={titlePath} full={fullLines} width={width} maxLines={playerLines} cut={cutTitle === title} />
        <SwipeArtwork swipe={swipe} currentId={currentId} artwork={artwork} size={artSize} imageSize={imageSize}
          width={width} clipStyle={artworkClipStyle} coverStyle={[styles.artwork, { backgroundColor: pageColors.surfaceContainerHighest }, artworkStyle]}
          fallback={<NoArtwork base={artSize} frame={artworkFrame} motion={motion} detail={detail} pane={paneProgress} color={pageColors.onSurfaceVariant} />} />
      </Animated.View>
    </Overlay>
  );
}

/** A detail page's look as it comes (`on`) or goes, by Material's fade through. */
function fadeThrough(on: boolean) {
  'worklet';
  return on
    ? {
      opacity: withDelay(fadeOut.duration, withTiming(1, fadeIn)),
      transform: [{ scale: withSequence(withTiming(0.92, { duration: 0 }), withDelay(fadeOut.duration, withTiming(1, fadeIn))) }],
    }
    : { opacity: withTiming(0, fadeOut), transform: [{ scale: 1 }] };
}

/** Opens a sheet route once, however quickly the button is pressed again. */
let lastSheetPush = 0;
function pushSheet(router: ReturnType<typeof useRouter>, target: Parameters<ReturnType<typeof useRouter>['push']>[0]) {
  const now = Date.now();
  if (now - lastSheetPush < 700) return;
  lastSheetPush = now;
  router.push(target);
}

/**
 * The page's fill: the cover's own colours carried down the whole page (`coverBackdrop`). A new
 * song's colours fade in over the old ones; the old gradient is drawn only while they do, as
 * every full-screen layer here costs a frame its time while the page moves.
 */
function Backdrop({ backdrop }: { backdrop: BackdropColors }) {
  const [shown, setShown] = useState<{ current: BackdropColors; previous: BackdropColors | null }>({ current: backdrop, previous: null });
  if (shown.current !== backdrop) setShown({ current: backdrop, previous: shown.current });
  const fade = useSharedValue(1);
  useEffect(() => {
    if (!shown.previous) return;
    const settled = () => setShown(now => now.previous ? { current: now.current, previous: null } : now);
    fade.set(0);
    fade.set(withTiming(1, { duration: 420, easing: Easing.bezier(0.2, 0, 0, 1) }, done => { if (done) scheduleOnRN(settled); }));
  }, [fade, shown]);
  const fadeStyle = useAnimatedStyle(() => ({ opacity: fade.value }));
  return <View style={StyleSheet.absoluteFill}>
    {shown.previous && <BackdropFill backdrop={shown.previous} />}
    <Animated.View style={[StyleSheet.absoluteFill, fadeStyle]}><BackdropFill backdrop={shown.current} /></Animated.View>
  </View>;
}

/**
 * The gradient, and its glows (`backdropGlows`) over the band they light: a small image scaled up,
 * decoded once, so no frame shades them again.
 */
function BackdropFill({ backdrop }: { backdrop: BackdropColors }) {
  const { glow } = backdrop;
  return <>
    <LinearGradient style={StyleSheet.absoluteFill} colors={backdrop.colors} locations={backdrop.locations} />
    {glow && <Image source={{ uri: glow.uri }} contentFit="fill" transition={0} accessible={false}
      style={[styles.glow, { top: `${glow.top * 100}%`, height: `${(glow.bottom - glow.top) * 100}%` }]} />}
  </>;
}

/** Collapse, where the music plays from, and the sleep timer and speed, which iOS keeps in its ⋯ menu. */
const TopBar = memo(function TopBar({ onCollapse, onSheet, settled, title, artist }: {
  onCollapse: () => void; onSheet: (sheet: Sheet) => void; settled: boolean; title: string; artist?: string;
}) {
  const colors = useM3Colors();
  const { context } = usePlaybackModes();
  const fromAutoplay = useCurrentFromAutoplay();
  // A song queued by hand plays from the queue, not from the album or playlist that started the session.
  const fromManual = useCurrentFromManual();
  const heading = useTalkBackFocus(settled);
  const label = playingFromLabel(context, fromAutoplay ? { autoplay: true } : null, { fromManual });
  const sleep = useSleepTimer();
  const speed = usePlaybackSpeed();
  const rate = speed.rate ?? 1;
  return <View style={styles.topBarRow}>
    <IconButton icon="chevron.down" accessibilityLabel="Collapse player" onPress={onCollapse} color={colors.onSurface} />
    <OfflineMark />
    <View ref={heading} style={styles.context} accessible accessibilityRole="header"
      accessibilityLabel={['Now Playing', artist ? `${title} by ${artist}` : title, label && `${label.heading}, ${label.title}`].filter(Boolean).join(', ')}>
      {label && <>
        <Text variant="labelMedium" color={colors.onSurfaceVariant} numberOfLines={1} maxFontSizeMultiplier={secondaryFontScale}>{label.heading}</Text>
        <Text variant="titleSmallEmphasized" numberOfLines={1} maxFontSizeMultiplier={secondaryFontScale}>{label.title}</Text>
      </>}
    </View>
    <View style={styles.topActions}>
      {speed.available && (rate !== 1
        ? <Button size="xs" variant="tonal" label={speedLabel(rate)} accessibilityLabel={`Playback speed, ${rate} times`}
          onPress={() => onSheet('speed')} />
        : <IconButton icon="gauge.with.dots.needle.67percent" accessibilityLabel="Playback speed" onPress={() => onSheet('speed')} color={colors.onSurfaceVariant} />)}
      {sleep.canSet && (sleep.label
        ? <Button size="xs" variant="tonal" icon="moon.zzz" label={sleep.label} accessibilityLabel={sleep.spoken ?? 'Sleep timer'}
          onPress={() => onSheet('sleep')} />
        : <IconButton icon="moon.zzz" accessibilityLabel="Sleep timer" onPress={() => onSheet('sleep')} color={colors.onSurfaceVariant} />)}
    </View>
  </View>;
});

/**
 * The song's title and artist (or what playback has to say, with its Undo). The title opens a
 * menu leading to the album and the artists, as iOS's does.
 */
function TrackDetails({ track, title, subtitle, status, statusLabel, compact, maxLines = 1, cut = false, onCut, onTrackMenu, page, layoutKey, onLinesFrame, actionsPose }: {
  track: TrackSummary | undefined;
  title: string;
  subtitle: string;
  status: ReturnType<typeof usePlaybackStatus>;
  statusLabel: string | undefined;
  compact: boolean;
  maxLines?: number;
  /** The title is too long for its line even at its smallest (`useFitTitle`); `onCut` reports it from the text as laid out, which ends in an ellipsis. */
  cut?: boolean;
  onCut?: (cut: boolean) => void;
  onTrackMenu?: () => void;
  /** The page the lines are measured in, and where they are reported (`TitleFlight`). */
  page: RefObject<ComponentRef<typeof View> | null>;
  /** Changes when the page moves the lines without their own layout changing (the artwork's size, the pane's coming to rest). */
  layoutKey: string;
  onLinesFrame: (frame: LinesFrame) => void;
  /** Where the heart and ⋮ ride while the title and artist fly (`useTitlePath`), from where they rest. */
  actionsPose?: () => { y: number; scale: number } | null;
}) {
  const colors = useM3Colors();
  const palette = useColors();
  const { motion } = usePlayerTransition();
  const fitTitle = useFitTitle({ compact, cut });
  const { heart, toggle: toggleLiked } = useCurrentTrackHeart();
  const run = useRunTrackAction(false);
  const anchor = useRef<ComponentRef<typeof View>>(null);
  const [open, setOpen] = useState(false);
  const links = track ? trackLinks(track) : [];
  const linesRef = useRef<ComponentRef<typeof View>>(null);
  const measureLines = useCallback(() => {
    const node = linesRef.current;
    const pageNode = page.current;
    if (node && pageNode) node.measureLayout(pageNode, (x, y, width, height) => onLinesFrame({ x, y, width, height }));
  }, [onLinesFrame, page]);
  useEffect(measureLines, [layoutKey, measureLines]);
  // While `TitleFlight` carries the title and artist, these stay hidden: one of each shows at a time.
  const linesStyle = useAnimatedStyle(() => ({ opacity: titleFlying(motion) ? 0 : 1 }));
  const actionsStyle = useAnimatedStyle(() => {
    const still = { translateY: 0 }, full = { scale: 1 };
    if (!motion.bubble.value) return { opacity: 1, transform: [still, full] };
    const { lead, follow } = progress(motion);
    const pose = actionsPose?.();
    return {
      opacity: interpolate(Math.min(lead, follow), titleActionsFade, [0, 1], clamp),
      transform: pose ? [{ translateY: pose.y }, { scale: pose.scale }] : [still, full],
    };
  });
  const lines = <Animated.View ref={linesRef} collapsable={false} style={linesStyle} onLayout={measureLines}>
    <Text variant={compact ? 'titleMediumEmphasized' : titleRole} {...fitTitle} style={compact ? undefined : [titleWeight, fitTitle.style]} numberOfLines={maxLines} maxFontSizeMultiplier={displayFontScale}
      onTextLayout={compact ? undefined : ({ nativeEvent: { lines } }) => onCut?.(lines.map(line => line.text).join('') !== title)}>{title}</Text>
    {status
      ? <Text variant={compact ? 'bodyMedium' : 'bodyLarge'} numberOfLines={compact ? 1 : 2} color={colors.primary} maxFontSizeMultiplier={secondaryFontScale}>
        {status.message}{!compact && status.detail ? <Text variant="bodyMedium" color={colors.onSurfaceVariant}>{`\n${status.detail}`}</Text> : null}
      </Text>
      : <Text variant={compact ? 'bodyMedium' : 'bodyLarge'} numberOfLines={maxLines} color={colors.onSurfaceVariant} maxFontSizeMultiplier={secondaryFontScale}>{subtitle}</Text>}
  </Animated.View>;
  return <View style={styles.metadata}>
    {links.length
      ? <View style={styles.trackCopy}><MenuAnchor anchorRef={anchor}>
        <Touchable radius={shape.small} contentColor={colors.onSurface} onPress={() => { haptics.segmentTick(); setOpen(true); }}
          accessibilityLabel={[title, statusLabel ?? subtitle].filter(Boolean).join(', ')} accessibilityHint="Shows the album and artist"
          contentStyle={styles.trackCopyInner}>{lines}</Touchable>
      </MenuAnchor></View>
      : <View style={styles.trackCopy} accessible accessibilityLabel={[title, statusLabel ?? subtitle].filter(Boolean).join(', ')}>{lines}</View>}
    {status?.action && <Button variant="text" size="s" label={status.action.label} onPress={status.action.run} />}
    {/* The heart and the menu beside the title, as iOS has them. */}
    <Animated.View style={[styles.titleActions, actionsStyle]}>
      {!status?.action && track && <IconButton icon={heart.icon} {...libraryToggle(heart, track.title)}
        color={heartColor(heart, palette, colors.onSurfaceVariant)} onPress={() => {
          (heart.selected ? haptics.toggleOff : haptics.toggleOn)();
          toggleLiked();
        }} />}
      <IconButton icon="ellipsis" accessibilityLabel="Song options" disabled={!onTrackMenu} onPress={onTrackMenu} color={colors.onSurfaceVariant} />
    </Animated.View>
    <DropdownMenu anchor={anchor} visible={open} onDismiss={() => setOpen(false)}
      entries={links.map(link => ({
        title: link.id === 'album' ? 'Go to album' : 'Go to artist', subtitle: link.subtitle, icon: link.icon,
        onPress: () => { setOpen(false); run(link); },
      }))} />
  </View>;
}

/**
 * The lyrics of the song playing, fetched ahead of time and mounted behind Now Playing once it
 * settles open so revealing lyrics is immediate and already in position (`planLyricsPrepare`).
 */
function FollowingLyrics(props: Omit<LyricsProps, 'track'>) {
  const shown = usePlayerShown();
  const settled = usePlayerSettled();
  const visible = props.selected && shown;
  const entryId = useCurrentEntryId();
  const track = useCurrentTrack();
  // Fetch lyrics only once Now Playing is shown or lyrics are selected, not while collapsed.
  useTrackLyrics(shown || props.selected ? track : undefined);
  const current = useMemo<HeldLyrics>(() => ({ entryId, track }), [entryId, track]);
  const [held, setHeld] = useState<HeldLyrics | null>(() => (visible ? current : null));
  const plan = planLyricsPrepare(held, current, { visible, selected: props.selected, settled, shown });
  if (visible && plan.kind === 'now') setHeld(plan.target);
  const planTarget = plan.kind === 'keep' ? null : plan.target;
  const planDelay = plan.kind === 'delay' ? plan.ms : 0;
  useEffect(() => {
    if (visible || plan.kind === 'keep') return;
    if (plan.kind === 'now') {
      setHeld(planTarget);
      return;
    }
    const timer = setTimeout(() => setHeld(planTarget), planDelay);
    return () => clearTimeout(timer);
  }, [visible, plan.kind, planTarget, planDelay]);
  const showing = visible ? current : held;
  if (!showing) return null;
  return <LyricsPage key={showing.entryId ?? 'none'} {...props} track={showing.track} />;
}

/** The note shown without artwork, kept at its size as the frame around it grows. */
function NoArtwork({ base, frame, motion, detail, pane, color }: {
  base: number;
  frame: (bubble: Bubble | null, follow: number, d: number, pane: number) => ArtworkFrame;
  motion: Motion;
  detail: SharedValue<number>;
  pane: SharedValue<number>;
  color: string;
}) {
  const style = useAnimatedStyle(() => ({
    transform: [{ scale: base / frame(motion.bubble.value, progress(motion).follow, detail.value, pane.value).size }],
  }));
  return <View style={styles.noArtwork}>
    <Animated.View style={style}><Icon name="music.note" size={56} color={color} /></Animated.View>
  </View>;
}

/**
 * Covers the screen while the player is up. Touches are taken and released on the animation's
 * own thread, and React hears about the player only once it has settled. Back closes it, and on
 * Android 14 and later the predictive back gesture carries it towards the mini-player as the
 * finger moves, committing or springing back when let go.
 */
function Overlay({ onPageBack, children }: PropsWithChildren<{
  /** With the lyrics or the queue showing, back returns to the player first (ahead of closing it). */
  onPageBack: (() => void) | null;
}>) {
  const pathname = usePathname();
  const { motion, close } = usePlayerTransition();
  const [expanded, setExpanded] = useState(false);
  const [open, setOpen] = useState(() => motion.active.get() && motion.expanding.get());
  const sheetOpen = sheetRoutes.includes(pathname);
  const backFrom = useSharedValue<{ lead: number; follow: number } | null>(null);

  useAnimatedReaction(
    () => {
      if (!motion.active.value) return false;
      return motion.expanding.value && !motion.dragging.value && motion.lead.value > 0.985 ? true : null;
    },
    (now, before) => {
      if (now !== null && now !== before) scheduleOnRN(setExpanded, now);
    },
  );
  // Open (or opening) for back: unlike `expanded`, it holds while a gesture carries the player.
  useAnimatedReaction(
    () => motion.active.value && motion.expanding.value,
    (now, before) => {
      if (now !== before) scheduleOnRN(setOpen, now);
    },
  );

  const backEnabled = open && !sheetOpen;
  useEffect(() => {
    if (PredictiveBack || !backEnabled) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => back.remove();
  }, [backEnabled, close]);

  // What is beneath darkens as the card grows over it (and lightens as it goes back), so the page
  // in front is the one being opened; once the card fills the screen nothing of the scrim is drawn.
  const scrimStyle = useAnimatedStyle(() => {
    const follow = motion.active.value && motion.bubble.value ? progress(motion).follow : 0;
    return { opacity: follow >= 0.999 ? 0 : scrimOpacity * follow };
  });
  const style = useAnimatedStyle(() => ({
    opacity: motion.active.value ? 1 : withDelay(handover, withTiming(0, { duration: 0 })),
    pointerEvents: motion.active.value && (motion.expanding.value || motion.lead.value > 0.25) ? 'auto' : 'none',
  }));

  return (
    <Animated.View collapsable={false} style={[StyleSheet.absoluteFill, style]}
      accessibilityViewIsModal={expanded} aria-modal={expanded} {...layerAccess(expanded)}>
      {PredictiveBack && <PredictiveBack enabled={backEnabled} style={styles.zero}
        onBackStart={() => {
          backFrom.set({ lead: motion.lead.get(), follow: motion.follow.get() });
          grab(motion);
        }}
        onBackProgress={({ nativeEvent: { progress: amount } }) => {
          const from = backFrom.get();
          if (!from) return;
          // The gesture's progress eases off as it goes, as Material's predictive back does.
          const eased = 1 - (1 - amount) ** 2;
          motion.lead.set(from.lead - backReach * eased);
          motion.follow.set(from.follow - backReach * eased);
        }}
        onBackCancel={() => {
          backFrom.set(null);
          settle(motion, true);
        }}
        onBackInvoke={() => {
          backFrom.set(null);
          haptics.gestureEnd();
          if (motion.dragging.get()) settle(motion, false);
          else close();
        }} />}
      {/* After the player's own back, so it registers later and Android asks it first. */}
      <SystemBack enabled={backEnabled && onPageBack !== null} onBack={() => onPageBack?.()} />
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.scrim, scrimStyle]} />
      {children}
    </Animated.View>
  );
}

/** The title and artist lines' frame on the page, measured where they rest. */
type LinesFrame = { x: number; y: number; width: number; height: number };

/** The cover in flight, with where it starts (in the mini-player) and lands (on the page), in the panel. */
type CoverPath = {
  x: number; y: number; size: number;
  miniX: number; miniY: number; miniSize: number;
  placedX: number; placedY: number; placedSize: number;
};

/** Where the mini-player's lines start: after its cover and the gap beside it. */
const miniTextGap = 12;

/**
 * How far the flying title and artist have gone from beside the cover to under it. Closing, the
 * panel's top runs ahead of the cover (`lead` before `follow`), so they go back beside the cover
 * while the shrinking panel still has room for them under it.
 */
function linesUnderCover(lead: number, follow: number) {
  'worklet';
  return interpolate(Math.min(lead, follow), [0.06, 0.42], [0, 1], clamp);
}

/**
 * How far the flying title and artist have gone round the cover from beside it to under it
 * (`titleAroundCover`), on the same clock: closing, they start back while the panel still has
 * room under the cover (`linesUnderCover` gives them that room first).
 */
function titleProgress(lead: number, follow: number) {
  'worklet';
  const t = interpolate(Math.min(lead, follow), [0.06, 0.72], [0, 1], clamp);
  return t * t * (3 - 2 * t);
}

/**
 * Whether the title and artist are in flight between the mini-player and the page: from the
 * moment Now Playing starts to grow out of the mini-player until it has settled open, and while a
 * drag or the back gesture carries it. The page's own lines and the mini-player's hide meanwhile.
 */
function titleFlying(motion: Motion) {
  'worklet';
  return motion.active.value && motion.bubble.value !== null && progress(motion).follow < 0.999;
}

/** Where the flying title and artist are drawn (`useTitlePath`): each line's offset and scale, in the panel. */
type LinePose = { x: number; y: number; scale: number };
type TitlePose = { title: LinePose; subtitle: LinePose; /** The artist line's foot. */ bottom: number };

/**
 * The path of the song's title and artist between the mini-player and the page: laid out as on
 * the page and scaled down to the mini-player's size at its end, kept beside the flying cover (at
 * its side, as in the mini-player, then under it, as on the page) so the cover, the title and the
 * artist travel together. The flying lines (`TitleFlight`), the heart and ⋮ beside them and the
 * transport under them all read it, in the frame being drawn. Null while nothing flies.
 */
function useTitlePath({ full, compact, detail, width, cover, wrapped, cut }: {
  wrapped: boolean;
  cut: boolean;
  full: SharedValue<LinesFrame | null>;
  compact: SharedValue<LinesFrame | null>;
  detail: SharedValue<number>;
  width: number;
  cover: () => CoverPath | null;
}) {
  const { motion } = usePlayerTransition();
  const { fontScale } = useWindowDimensions();
  const titleHeight = useSharedValue(0);
  // The overlay stays a moment (`handover`) after the player has closed, over the mini-player's
  // own lines: the title and artist stay with it.
  const linger = useSharedValue(0);
  useAnimatedReaction(() => motion.active.value, (now, before) => {
    if (before && !now) linger.value = withSequence(withTiming(1, { duration: 0 }), withDelay(handover * 2, withTiming(0, { duration: 0 })));
    else if (now) linger.value = 0;
  });
  // Estimate the page's scaled text and use the same leading as the mini-player for the handoff.
  const sized = (role: Parameters<typeof typeStyle>[0], cap: number) => {
    const style = typeStyle(role);
    const scale = Math.min(fontScale, cap);
    return { size: (style.fontSize ?? 14) * scale, line: (style.lineHeight ?? 20) * scale };
  };
  const miniTitle = sized('titleSmall', displayFontScale);
  const miniSubtitle = sized('bodyMedium', displayFontScale);
  const mini = miniTextLayout(fontScale);
  const miniLine = mini.lineHeight * fontScale;
  const pageTitle = sized(titleRole, displayFontScale).size * (cut ? titleMinScale : 1);
  const pageSubtitle = sized('bodyLarge', secondaryFontScale);
  const compactTitle = sized('titleMediumEmphasized', displayFontScale).size / pageTitle;
  const compactSubtitle = sized('bodyMedium', secondaryFontScale).size / pageSubtitle.size;
  const titleFrom = miniTitle.size / pageTitle;
  const subtitleFrom = miniSubtitle.size / pageSubtitle.size;
  const miniLines = miniLine * 2 + 1 + mini.bottom;

  const pose = (): TitlePose | null => {
    'worklet';
    const bubble = motion.bubble.value;
    const rest = full.value;
    const path = cover();
    if (!bubble || !rest || !path || !(titleFlying(motion) || linger.value > 0)) return null;
    const { lead, follow } = progress(motion);
    const d = detail.value;
    const side = sideInsets(bubble, follow, width);
    const target = compact.value ?? rest;
    const titleScale = 1 + (compactTitle - 1) * d;
    // On the page (with the artwork, or compact over the lyrics or queue), where the page sits in the panel.
    const pageX = rest.x + (target.x - rest.x) * d - side.left;
    const pageY = rest.y + (target.y - rest.y) * d;
    // In the mini-player, riding the panel's top.
    const miniX = path.miniX + path.miniSize + miniTextGap;
    const miniY = (bubble.height - miniLines) / 2;
    // Kept beside the flying cover: at its side as in the mini-player, then under it as on the
    // page, going round the cover's corner so the cover never passes over the lines (`titleAroundCover`).
    const beside = { x: path.x + path.size + (miniX - path.miniX - path.miniSize), y: path.y + (miniY - path.miniY) };
    // The gap under the cover grows with it, so the lines stay close to a small cover.
    const under = { x: path.x + (pageX - path.placedX), y: path.y + path.size + (pageY - path.placedY - path.placedSize) * (path.size / path.placedSize) };
    const corner = titleAroundCover({ x: path.x, y: path.y, size: path.size }, beside, under, titleProgress(lead, follow));
    // The artist rides under the title, as far under it as the title is tall as it grows.
    const scale = titleFrom + (titleScale - titleFrom) * follow;
    const drop = wrapped ? titleHeight.value * scale
      : (miniLine + 1) + (titleHeight.value * titleScale - miniLine - 1) * follow;
    const subtitleScale = subtitleFrom + (1 + (compactSubtitle - 1) * d - subtitleFrom) * follow;
    const artistHeight = wrapped ? Math.max(pageSubtitle.line, rest.height - titleHeight.value) : pageSubtitle.line;
    return {
      title: { x: corner.x, y: corner.y, scale },
      subtitle: { x: corner.x, y: corner.y + drop, scale: subtitleScale },
      bottom: corner.y + drop + artistHeight * subtitleScale,
    };
  };
  return { pose, titleHeight };
}

/**
 * The title and artist travel on `useTitlePath` as the panel opens or closes. The page's
 * resting labels stay hidden during the flight. At larger sizes the mini-player hands
 * off its single lines to the wrapped block as the cover leaves the bubble.
 */
function TitleFlight({ title, subtitle, status, colors, appColors, path, full, width, maxLines, cut }: {
  title: string;
  subtitle: string;
  status: boolean;
  colors: ReturnType<typeof useM3Colors>;
  appColors: ReturnType<typeof useM3Colors>;
  path: ReturnType<typeof useTitlePath>;
  maxLines: number;
  cut: boolean;
  full: SharedValue<LinesFrame | null>;
  width: number;
}) {
  const { motion } = usePlayerTransition();
  const fitTitle = useFitTitle({ cut });
  const subtitleColor = status ? colors.primary : colors.onSurfaceVariant;
  const appSubtitleColor = status ? appColors.primary : appColors.onSurfaceVariant;
  const hidden = { opacity: 0, transform: [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }] };
  const shown = (line: LinePose) => {
    'worklet';
    // A wrapped title cannot fold into a single mini-player line without
    // cutting through words. Hand off the whole block as the cover grows.
    const { lead, follow } = progress(motion);
    const opacity = maxLines > 1 ? interpolate(Math.min(lead, follow), [0.15, 0.4], [0, 1], clamp) : 1;
    return { opacity, transform: [{ translateX: line.x }, { translateY: line.y }, { scale: line.scale }] };
  };
  const titleStyle = useAnimatedStyle(() => {
    const pose = path.pose();
    if (!pose) return { ...hidden, color: colors.onSurface };
    return { ...shown(pose.title), color: interpolateColor(progress(motion).follow, [0, 0.35], [appColors.onSurface, colors.onSurface]) };
  });
  const subtitleStyle = useAnimatedStyle(() => {
    const pose = path.pose();
    if (!pose) return { ...hidden, color: subtitleColor };
    return { ...shown(pose.subtitle), color: interpolateColor(progress(motion).follow, [0, 0.35], [appSubtitleColor, subtitleColor]) };
  });
  const lineWidth = useAnimatedStyle(() => ({ width: Math.max(1, full.value?.width ?? width) }));
  return <View pointerEvents="none" style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <Animated.Text {...fitTitle} numberOfLines={maxLines} maxFontSizeMultiplier={displayFontScale} onLayout={event => path.titleHeight.set(event.nativeEvent.layout.height)}
      style={[typeStyle(titleRole), titleWeight, fitTitle.style, styles.flight, lineWidth, titleStyle]}>{title}</Animated.Text>
    <Animated.Text numberOfLines={maxLines} maxFontSizeMultiplier={secondaryFontScale}
      style={[typeStyle('bodyLarge'), styles.flight, lineWidth, subtitleStyle]}>{subtitle}</Animated.Text>
  </View>;
}

/** The mini-player's shapes as it grows; on its own so that the tab bar minimizing re-renders only this. */
function Bubbles({ width, titles }: { width: number; titles: boolean }) {
  return useBubbleVariants().map(variant => (
    <BubbleContent key={`${variant.native}-${variant.compact}`} variant={variant} width={width} titles={titles} />
  ));
}

/** The mini-player's own content, riding the top of the panel until the player has taken shape. */
function BubbleContent({ variant, width, titles }: { variant: BubbleVariant; width: number; titles: boolean }) {
  const { motion } = usePlayerTransition();
  const style = useAnimatedStyle(() => {
    const bubble = motion.bubble.value;
    if (!bubble || bubble.compact !== variant.compact) return { opacity: 0, transform: [{ translateX: 0 }] };
    const { follow } = progress(motion);
    // Its controls and any single-line text give way before the full player takes shape.
    return {
      opacity: interpolate(follow, [0, 0.15], [1, 0], clamp),
      transform: [{ translateX: bubble.x - sideInsets(bubble, follow, width).left }],
    };
  });
  return (
    <Animated.View pointerEvents="none" style={[styles.bubbleContent, { width: variant.width, height: variant.height }, style]}>
      <MiniPlayerContent native={variant.native} compact={variant.compact} preview titles={titles} />
    </Animated.View>
  );
}

/**
 * The only part of the transport that follows the playback clock. The wavy bar keeps time
 * natively; the times beside it are read once a second, so only they re-render as it plays.
 * `inline` (the folded transport, while the queue shows): the times sit either side of the bar
 * rather than under it, without the stream's format, so the queue gets the row.
 */
function Scrubber({ inline }: { inline: boolean }) {
  const colors = useM3Colors();
  const duration = useCurrentDurationMs();
  const current = useCurrentEntryId();
  const actions = usePlaybackActions();
  const shownPlayer = usePlayerShown();
  const live = usePositionClock(duration, shownPlayer);
  const [draft, setDraft] = useState<number | null>(null);
  const [landing, setLanding] = useState<number | null>(null);
  const pinned = draft ?? landing;
  const clock = useMemo(() => (pinned === null ? live : stoppedClock(pinned, duration)), [duration, live, pinned]);
  const ticking = usePositionEvery(1000, shownPlayer && pinned === null);
  const shown = pinned ?? (live.rate > 0 ? ticking : clockPosition(live, live.at));
  const [scrubbing, setScrubbing] = useState(false);

  useEffect(() => {
    if (landing !== null && seekLanded(clockPosition(live, Date.now()), landing)) setLanding(null);
  }, [landing, live]);
  useEffect(() => {
    if (landing === null) return;
    const timer = setTimeout(() => setLanding(null), 2500);
    return () => clearTimeout(timer);
  }, [landing]);

  const timeColor = scrubbing ? colors.onSurface : colors.onSurfaceVariant;
  const timeVariant = scrubbing ? 'labelLargeEmphasized' : 'labelMedium';
  // One tree either way (the times only move), so the bar is never made again as the queue comes and goes.
  return <View style={inline ? styles.inlineScrubber : undefined}>
    {inline && <Text importantForAccessibility="no-hide-descendants" variant={timeVariant} color={timeColor} style={[styles.time, styles.inlineTime]} maxFontSizeMultiplier={secondaryFontScale}>
      {formatDuration(shown)}
    </Text>}
    <View style={inline ? styles.inlineBar : undefined}>
      <WavyScrubber clock={clock} running={shownPlayer} playing={live.rate > 0 && pinned === null}
        label={playbackPositionLabel(shown, duration)} accessibilityStep={10_000}
        onChange={value => {
          if (!current) return;
          setLanding(value);
          actions.seek(value);
        }}
        onPreview={setDraft}
        onScrubbing={setScrubbing} />
    </View>
    {inline && <Text importantForAccessibility="no-hide-descendants" variant={timeVariant} color={timeColor} style={[styles.time, styles.inlineTime, styles.timeEnd]} maxFontSizeMultiplier={secondaryFontScale}>
      {formatRemaining(shown, duration)}
    </Text>}
    {!inline && <View style={styles.timeRow}>
      <Text importantForAccessibility="no-hide-descendants" variant={timeVariant} color={timeColor} style={styles.time} maxFontSizeMultiplier={secondaryFontScale}>
        {formatDuration(shown)}
      </Text>
      <View style={styles.timeCenter} pointerEvents="box-none"><StreamFormat /></View>
      <Text importantForAccessibility="no-hide-descendants" variant={timeVariant} color={timeColor} style={[styles.time, styles.timeEnd]} maxFontSizeMultiplier={secondaryFontScale}>
        {formatRemaining(shown, duration)}
      </Text>
    </View>}
  </View>;
}

/** What plays, in the pill between the times: drawn again when that changes, not with each tick of the clock. */
const StreamFormat = memo(function StreamFormat() {
  const router = useRouter();
  const signal = usePlaybackSignal();
  const format = useMemo(() => streamFormat(signal), [signal]);
  return <FormatPill format={format} onPress={() => pushSheet(router, '/track-info')} />;
});

function Transport({ entryId, compact, narrow, page, docked, onToggle, onDevices, onVisualizer }: {
  /** The current entry: a new one starts the scrubber afresh, forgetting a drag's landing. */
  entryId: string | null;
  compact: boolean;
  narrow: boolean;
  page: PlayerPage;
  /** The lyrics and the queue open in a pane beside the controls, which keep everything they have. */
  docked: boolean;
  onToggle: (page: DetailPage) => void;
  onDevices: () => void;
  onVisualizer: () => void;
}) {
  const colors = useM3Colors();
  // The volume is Expressive's slider at its quiet size in neutral colours, so it sits under the
  // transport and the song's progress and play stay what the eye goes to.
  const volumeColors = useVolumeSliderColors(true);
  const playing = useIsPlaying();
  const { output, volume, remote, detached } = usePlaybackOutput();
  const actions = usePlaybackActions();
  const loading = useLoading();
  const showModes = useShowTransportModes();
  const [shownVolume, setVolume] = useVolumeSlider(volume, value => actions.setVolume(output.id, value));
  const deviceName = detached ? DETACHED_LABEL : output.name;
  const highlighted = remote || detached;
  // The queue and the lyrics want the room: the volume shows with the artwork only.
  const detailed = !docked && page !== 'player';
  // The queue wants more of it: the transport folds into one row (`compactTransport`).
  const folded = !docked && page === 'queue';
  const skipSize: SkipSize = !showModes ? 'full' : narrow ? 'narrow' : 'modes';
  const lyricsButton = <IconButton icon="quote.bubble" accessibilityLabel={page === 'lyrics' ? 'Hide lyrics' : 'Show lyrics'} width="wide"
    color={page === 'lyrics' ? undefined : colors.onSurface}
    selected={page === 'lyrics'} variant={page === 'lyrics' ? 'tonal' : 'standard'} onPress={() => onToggle('lyrics')} />;
  const queueButton = <IconButton icon="text.line.last.and.arrowtriangle.forward" accessibilityLabel={page === 'queue' ? 'Hide queue' : 'Show queue'} width="wide"
    color={page === 'queue' ? undefined : colors.onSurface}
    selected={page === 'queue'} variant={page === 'queue' ? 'tonal' : 'standard'} onPress={() => onToggle('queue')} />;
  const play = (size: 'large' | 'medium') => <PlayPauseButton size={size} playing={playing} busy={loading !== 'none'} label={playPauseLabel(playing, loading)}
    onPress={actions.playPause} />;
  const previous = (size: SkipSize) => <SkipButton size={size} icon="backward.end.fill" label="Previous track" onPress={actions.previous} />;
  const next = (size: SkipSize) => <SkipButton size={size} icon="forward.end.fill" label="Next track" onPress={actions.next} />;

  return (
    <View style={[styles.transport, compact && styles.transportCompact]}>
      <Scrubber key={entryId ?? 'none'} inline={folded} />
      {/* The two layouts swap by Material's fade through, with the queue's own (`fadeThrough`). */}
      <LayoutAnimationConfig skipEntering>
        {folded ? <Animated.View key="folded" entering={transportIn} exiting={transportOut} style={styles.foldedRow}>
          {lyricsButton}
          <View style={styles.foldedButtons}>
            {previous('compact')}
            {play('medium')}
            {next('compact')}
          </View>
          {queueButton}
        </Animated.View> : <Animated.View key="full" entering={transportIn} exiting={transportOut}>
          <View style={[styles.transportButtons, (compact || detailed) && styles.transportButtonsCompact, showModes && styles.transportButtonsWithModes]}>
            {showModes && <TransportShuffleButton />}
            {previous(skipSize)}
            {play('large')}
            {next(skipSize)}
            {showModes && <TransportRepeatButton />}
          </View>
          {/* This phone's volume, or another device's: the session's either way. A device that went away has none to set. */}
          {!output.reconnecting && !detailed && <View style={styles.volumeRow}>
            <Icon name="speaker.fill" size={20} color={colors.onSurfaceVariant} />
            <Slider style={styles.volumeSlider} size="quiet" value={shownVolume} valueDescription={volumePercent(shownVolume)} accessibilityLabel={`Volume, ${output.name}`} onValueChange={setVolume} colors={volumeColors} />
            <Icon name="speaker.wave.3.fill" size={20} color={colors.onSurfaceVariant} />
          </View>}
          {/* Lyrics, where it plays and the queue, as iOS lays them out: wide icon buttons (48 dp and
              more to touch) in `onSurface`, the open page's on a tonal pill. */}
          <View style={styles.actions}>
            {lyricsButton}
            <Touchable radius={shape.full} contentColor={highlighted ? colors.onSecondaryContainer : colors.onSurfaceVariant}
              containerColor={highlighted ? colors.secondaryContainer : undefined}
              accessibilityLabel={`Playback device: ${deviceName}`} onPress={() => { haptics.segmentTick(); onDevices(); }}
              style={styles.device} contentStyle={[styles.deviceInner, narrow && styles.deviceNarrow]}>
              <Icon name={detached ? DETACHED_SYMBOL : output.icon} size={24} color={highlighted ? colors.primary : colors.onSurface} />
              <Text variant="labelLarge" numberOfLines={1} maxFontSizeMultiplier={secondaryFontScale} style={styles.deviceName}
                color={highlighted ? colors.onSecondaryContainer : colors.onSurface}>{deviceName}</Text>
            </Touchable>
            {nativeVisualizer() && <IconButton icon="waveform" accessibilityLabel="Open visualizer" width="wide"
              color={colors.onSurface} onPress={() => { haptics.segmentTick(); onVisualizer(); }} />}
            {queueButton}
          </View>
        </Animated.View>}
      </LayoutAnimationConfig>
    </View>
  );
}

/** Shuffle in the transport row; reads modes alone so toggling never re-renders the transport. */
function TransportShuffleButton() {
  const colors = useM3Colors();
  const { shuffle } = usePlaybackModes();
  const actions = usePlaybackActions();
  return <IconButton
    icon="shuffle"
    accessibilityLabel="Shuffle"
    accessibilityRole="togglebutton"
    selected={shuffle}
    variant={shuffle ? 'tonal' : 'standard'}
    color={shuffle ? undefined : colors.onSurfaceVariant}
    onPress={() => {
      (shuffle ? haptics.toggleOff : haptics.toggleOn)();
      actions.toggleShuffle();
    }}
  />;
}

/** Repeat in the transport row (off, all, one). */
function TransportRepeatButton() {
  const colors = useM3Colors();
  const { repeat } = usePlaybackModes();
  const actions = usePlaybackActions();
  const active = repeat !== 'off';
  const label = repeat === 'one' ? 'Repeat, one song' : repeat === 'all' ? 'Repeat, all' : 'Repeat, off';
  return <IconButton
    icon={repeat === 'one' ? 'repeat.1' : 'repeat'}
    accessibilityLabel={label}
    selected={active}
    variant={active ? 'tonal' : 'standard'}
    color={active ? undefined : colors.onSurfaceVariant}
    onPress={() => {
      (repeat === 'one' ? haptics.toggleOff : haptics.toggleOn)();
      actions.cycleRepeat();
    }}
  />;
}

/** The transport's two layouts swap by Material's fade through: out quickly, then in. */
const transportOut = FadeOut.duration(fadeOut.duration);
const transportIn = FadeIn.duration(fadeIn.duration).delay(fadeOut.duration).easing(fadeIn.easing);

/**
 * Previous and next: tonal pills either side of play, their filled glyphs large enough to find
 * without looking, so only play and pause is filled in `primary` and the transport has one
 * heavy control. The glyph carries the contrast (at least 3:1 on the page and 4.5:1 on its pill):
 * a container at 3:1 against a pale page would be the dark slab that flattens the hierarchy. Lift
 * the pill slightly above the theme's secondary container so its shape stays distinct against
 * the artwork tint, including the smaller buttons below the queue.
 */
function SkipButton({ icon, label, onPress, size }: { icon: string; label: string; onPress: () => void; size: SkipSize }) {
  const { colors, dark } = useM3Scheme();
  const container = useMemo(() => atTone(colors.secondaryContainer, dark ? 36 : 94), [colors, dark]);
  const content = colors.onSecondaryContainer;
  const spec = skipSizes[size];
  return <Touchable radius={spec.height / 2} pressedRadius={spec.pressed} containerColor={container}
    contentColor={content} accessibilityLabel={label} onPress={onPress}
    hitSlop={spec.height < 48 ? { top: (48 - spec.height) / 2, bottom: (48 - spec.height) / 2 } : undefined}
    style={{ width: spec.width, height: spec.height }} contentStyle={styles.skip}>
    <Icon name={icon} size={spec.icon} color={content} filled />
  </Touchable>;
}

/** `color` at another tone, keeping its hue and chroma. */
function atTone(color: string, tone: number): string {
  const hct = Hct.fromInt(argbFromHex(color.slice(0, 7)));
  return hexFromArgb(Hct.from(hct.hue, hct.chroma, tone).toInt());
}

/**
 * Previous and next: a medium icon button at its wide width holding a 32 dp glyph; in the folded
 * transport (`compact`) a small one at its wide width, beside the medium play button.
 */
const skipSizes = {
  full: { width: iconButtonSizes.m.widths.wide, height: iconButtonSizes.m.height, icon: 32, pressed: iconButtonSizes.m.pressed },
  modes: { width: iconButtonSizes.m.widths.default, height: iconButtonSizes.m.height, icon: 28, pressed: iconButtonSizes.m.pressed },
  narrow: { width: iconButtonSizes.m.widths.narrow, height: iconButtonSizes.m.height, icon: 26, pressed: iconButtonSizes.m.pressed },
  compact: { width: iconButtonSizes.s.widths.wide + 4, height: iconButtonSizes.s.height + 4, icon: 24, pressed: iconButtonSizes.s.pressed },
} as const;
type SkipSize = keyof typeof skipSizes;

const styles = StyleSheet.create({
  zero: { position: 'absolute', width: 0, height: 0 },
  scrim: { backgroundColor: '#000' },
  panel: { position: 'absolute', overflow: 'hidden' },
  wash: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  glow: { position: 'absolute', left: 0, right: 0 },
  page: { position: 'absolute', top: 0, left: 0 },
  bubbleContent: { position: 'absolute', top: 0, left: 0 },
  flight: { position: 'absolute', top: 0, left: 0, transformOrigin: 'left top' },
  safe: { flex: 1 },
  topBar: { height: topBarHeight },
  topBarRow: { height: topBarHeight, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8 },
  context: { flex: 1, alignItems: 'center', paddingHorizontal: 8 },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: 4, minWidth: 48, justifyContent: 'flex-end' },
  stage: { flex: 1 },
  column: { flex: 1 },
  deck: { flex: 1 },
  pane: { position: 'absolute', top: 0, bottom: 0, right: 0 },
  nowPlaying: { flex: 1, alignItems: 'center' },
  grouped: { justifyContent: 'center', paddingBottom: groupGap },
  artwork: { position: 'absolute', top: 0, left: 0, overflow: 'hidden' },
  noArtwork: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  details: { ...StyleSheet.absoluteFill, paddingTop: compactArtworkTop },
  detailPanel: { flex: 1 },
  compactMetadata: { minHeight: compactArtworkSize, marginLeft: edgeInset + compactArtworkSize + 16, marginRight: 8, marginBottom: compactMetadataGap, justifyContent: 'center' },
  metadataSlot: { justifyContent: 'center' },
  metadata: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  trackCopy: { flex: 1, minWidth: 0 },
  titleActions: { flexDirection: 'row', alignItems: 'center', gap: 4, transformOrigin: 'right center' },
  trackCopyInner: { paddingVertical: 2, paddingHorizontal: 2 },
  transportBox: { transformOrigin: 'center bottom' },
  transportWidth: { alignSelf: 'center' },
  transport: { paddingHorizontal: edgeInset, paddingTop: 4, paddingBottom: 8, gap: 4 },
  transportCompact: { paddingBottom: 4, gap: 0 },
  timeRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 28 },
  time: { fontVariant: ['tabular-nums'] },
  timeEnd: { textAlign: 'right' },
  timeCenter: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  inlineScrubber: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  inlineBar: { flex: 1 },
  inlineTime: { minWidth: 40 },
  transportButtons: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, marginTop: 12, marginBottom: 16 },
  transportButtonsCompact: { marginTop: 4, marginBottom: 8 },
  // Matches `actions` below so Shuffle and Repeat align with the lyrics and queue buttons.
  transportButtonsWithModes: { justifyContent: 'space-between', gap: 0, marginHorizontal: -8 },
  volumeRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 4 },
  volumeSlider: { flex: 1 },
  actions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, marginHorizontal: -8 },
  foldedRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4, marginHorizontal: -8 },
  foldedButtons: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  skip: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  device: { flexShrink: 1, minWidth: 48, maxWidth: 180, height: 48 },
  deviceInner: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, height: 48 },
  deviceNarrow: { paddingHorizontal: 8, gap: 4 },
  deviceName: { flexShrink: 1 },
});

