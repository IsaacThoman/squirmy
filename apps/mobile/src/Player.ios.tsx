import { BlurView } from 'expo-blur';
import { Image } from 'expo-image';
import { usePathname, useRouter } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { BackHandler, Platform, Pressable, StatusBar, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { GestureDetector, useCompetingGestures, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  Easing, Extrapolation, interpolate, interpolateColor, useAnimatedProps, useAnimatedReaction, useAnimatedStyle, useDerivedValue, useReducedMotion,
  useSharedValue, withDelay, withSpring, withTiming, type SharedValue,
} from 'react-native-reanimated';
import { initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { formatDuration, formatPillAlpha, formatRemaining, streamFormat } from '@squirmy/client-core';
import { useArtworkImage } from './data/artwork';
import { heartColor } from './library/heart';
import { OfflineBadge } from './library/shared';
import { MiniPlayerContent } from './MiniPlayer';
import {
  grab, progress, settle, sideInsets, travel, useBubbleVariants, usePlayerTransition, type Bubble, type BubbleVariant, type Motion, type PlayerPage,
} from './player/transition';
import {
  useCurrentDurationMs, useCurrentEntryId, useCurrentTrack, useHostControls, useIsPlaying, useLoading, usePlaybackActions, usePlaybackOutput,
  usePlaybackSignal, usePosition, usePositionClock, useSlowLoading,
} from './playback';
import { DETACHED_LABEL, DETACHED_SYMBOL } from './player/detach';
import { useCanPlay } from './downloads/DownloadsProvider';
import { playPauseLabel, STILL_LOADING_LABEL } from './player/loading';
import { artworkTransform, type ArtworkFrame } from './player/artwork';
import { NowPlayingBackdrop } from './player/NowPlayingBackdrop';
import { ArtworkPrefetch } from './player/ArtworkPrefetch';
import { playbackStatus, useStatusLines } from './player/usePlaybackStatus';
import { HOST_CONTROLS_MESSAGE } from './player/playbackStatus';
import { bubbleShown, playerShown } from './player/openFades';
import { usePlayerSettled, usePlayerShown } from './player/visibility';
import { coversScreen } from './player/covers';
import { useVolumeSlider } from './player/volume';
import { SleepTimerBadge } from './player/SleepTimerBadge';
import { Icon } from './ui';
import { FormatPill } from './FormatPill';
import { DarkStage, ScrubberTimes, SliderBar, SystemVolumeSlider } from '../modules/now-playing';
import LyricsPage, { type LyricsHandle, type LyricsProps } from './player/LyricsPage';
import { planLyricsPrepare, type HeldLyrics } from './player/lyrics';
import { useTrackLyrics } from './player/useTrackLyrics';
import QueuePage, { queueShowsNowPlaying } from './player/QueuePage';
import TransportSlider from './player/TransportSlider';
import { CollapseButton, DeviceButton, LyricsAlternatesButton, PlayerButton, TrackLinksMenu, TrackMenuButton } from './player/Controls';
import { selectionFeedback } from './player/design';
import { useCurrentTrackHeart } from './player/useCurrentTrackHeart';
import {
  metadataHeight as metadataHeightFor, rhythm as rhythmFor, sideBySideArtworkSize, tabletArtworkLimit, tabletArtworkSize, tabletPaneWidth, tabletSideBySide,
  titleLines, titleScaleCap, type Rhythm,
} from './player/layout';
import { titleAndCredit } from './player/titleCredit';
import { useAudioRoute } from './player/useAudioRoute';
import type { LyricAlternate } from '@squirmy/client-core';
import { seekLanded } from './player/scrub';
import { clockPosition, stoppedClock, type Clock } from './player/clock';
import { skipCommits } from './player/skipSwipe';
import { displayFontScale, secondaryFontScale } from './fontScale';
import { ArtworkSurface, createThemedStyles, radii, useColors } from './theme';

const artworkRadius = radii.playerCover;
const grabberHeight = 32;
const compactArtworkSize = 54;
const compactArtworkRadius = radii.largeCover;
const artworkInset = 24;
/** The title, the controls and the volume share these edges, as in Apple Music; the artwork may reach past them. */
const edgeInset = 32;
const compactArtworkTop = 7;
const miniCoverRadius = radii.rowCover;
const cardRadius = 38;
const handover = 50;
const sheetRoutes = ['/devices', '/track-actions', '/track-info', '/add-to-playlist'];
const modeMotion = { duration: 360, easing: Easing.inOut(Easing.cubic) };
const panelMotion = { duration: 210 };
// Instant under Reduce Motion, as Reanimated's timings are by default.
const chromeMotion = { duration: 300, easing: Easing.out(Easing.cubic) };
/**
 * The lyrics' bottom edge and the transport move in turn, so the lines are never drawn over the
 * controls: hiding, the transport fades first and the lines then reach down into its room;
 * showing, the lines give the room back first and the transport fades in after them.
 */
const transportFade = { duration: 180, easing: Easing.out(Easing.cubic) };
const lyricsReach = { duration: 260, easing: Easing.out(Easing.cubic) };
const lyricsRetreat = { duration: 180, easing: Easing.out(Easing.cubic) };
/** Paused, the artwork draws back to this share of its size, as Apple Music's does; playing, it springs back out. */
const pausedArtwork = 0.8;
const artworkSpring = { damping: 16, stiffness: 170, mass: 1 };
const clamp = Extrapolation.CLAMP;

const Glass = Animated.createAnimatedComponent(BlurView);

type DetailPage = Exclude<PlayerPage, 'player'>;

/** The artwork on its way between the bubble's cover and its place in the player, `y` from the panel's top. */
function artworkInFlight(bubble: Bubble, follow: number, placed: ArtworkFrame): ArtworkFrame & { margin: number } {
  'worklet';
  const coverX = bubble.x + bubble.coverInset;
  const coverY = (bubble.height - bubble.coverSize) / 2;
  // Drop clear of the bubble's title before growing across it.
  const drop = 1 - (1 - follow) ** 3;
  return {
    x: coverX + (placed.x - coverX) * follow,
    y: coverY + (placed.y - coverY) * drop,
    size: bubble.coverSize + (placed.size - bubble.coverSize) * follow,
    radius: miniCoverRadius + (placed.radius - miniCoverRadius) * follow,
    margin: coverY,
  };
}

/**
 * How much of the panel's own glass and backdrop shows. Under the bubble the mini-player's
 * Liquid Glass is already there, so the panel clears once its top edge is back on the bubble's,
 * well before the trailing spring settles and the mini-player takes over. Left to `follow`, the
 * fill was still showing on the last frame and the bubble turned from tinted to glass in one.
 */
function fill(lead: number) {
  'worklet';
  return interpolate(lead, [0.02, 0.1], [0, 1], clamp);
}

/**
 * Now Playing stays mounted above the tabs so it can grow out of the mini-player the moment
 * it is touched. Collapsed, it is invisible and lets every touch through.
 */
/**
 * Now Playing, over its cover's backdrop: everything in it takes the artwork palette, and it is a
 * dark stage in either appearance, as Apple Music's is (`DarkStage` holds its native views to the
 * dark appearance too).
 */
export default function Player() {
  return <ArtworkSurface dark><NowPlaying /></ArtworkSurface>;
}

/** Holds the native views it wraps to the dark appearance; a plain view in a build without it. */
const Stage = DarkStage ?? View;

function NowPlaying() {
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const { motion, close } = usePlayerTransition();
  const [page, setPage] = useState<PlayerPage>('player');
  const [seenQueue, setSeenQueue] = useState(false);
  // Lyrics left to play untouched hide the transport and take the screen down to its bottom edge.
  const [lyricsHideControls, setLyricsHideControls] = useState(false);
  const lyricsPage = useRef<LyricsHandle>(null);
  const [transportHeight, setTransportHeight] = useState(0);
  const [availableHeight, setAvailableHeight] = useState(0);
  const [tabletMetadataHeight, setTabletMetadataHeight] = useState(0);
  const { width, height, fontScale } = useWindowDimensions();
  // The artwork sits right under the grabber, as in Apple Music.
  const headerHeight = grabberHeight;
  const insets = useSafeAreaInsets();
  const top = insets.top || initialWindowMetrics?.insets.top || 0;
  const bottom = insets.bottom || initialWindowMetrics?.insets.bottom || 0;
  const contentWidth = width - insets.left - insets.right;
  const tablet = Platform.OS === 'ios' && Platform.isPad;
  const tabletTransport = tablet && contentWidth >= 540;
  // A regular-width iPad window is read from further away: the title, the transport, the times and
  // the volume are set larger there, as Apple Music's are, rather than a phone's controls in a wide field.
  const large = tablet && contentWidth >= 700;
  const paneWidth = tablet ? tabletPaneWidth(contentWidth, height, fontScale) : 0;
  const docked = paneWidth > 0;
  const metadataHeight = tablet ? tabletMetadataHeight || Math.ceil(56 * Math.min(fontScale, displayFontScale)) : metadataHeightFor(fontScale);
  const rhythm = rhythmFor(tablet ? (large ? 852 : Math.min(height, 667)) : height);
  // Narrow reads: the session's other broadcasts (play and pause, the clock, the queue, other
  // devices) leave this whole tree alone, though it stays mounted while collapsed.
  const currentId = useCurrentEntryId();
  const track = useCurrentTrack();
  const actions = usePlaybackActions();
  const slowLoading = useSlowLoading();
  const artwork = track?.album?.artwork;
  const artworkImage = useArtworkImage(artwork, tablet ? tabletArtworkLimit : 440);
  const detail = useSharedValue(0);
  const queueShown = useSharedValue(0);
  const nowPlayingShift = useSharedValue(0);
  const trackDrag = useSharedValue(0);
  const dragStart = useSharedValue(0);
  const startLead = useSharedValue(1);
  const startFollow = useSharedValue(1);
  const paneProgress = useSharedValue(0);
  const paneDragStart = useSharedValue(0);
  // The artwork's size while paused (`pausedArtwork`) and playing (1), set by `ArtworkPause`.
  const artScale = useSharedValue(1);
  // The lyrics' translation and romanization: the song's (reported by the page) and which show.
  const [lyricAlternates, setLyricAlternates] = useState<readonly LyricAlternate[]>([]);
  // The lyrics report what they offer on every mount and song; an equal list keeps the old one, so
  // opening Now Playing doesn't render the whole player again for the same (often empty) list.
  const reportAlternates = useCallback((next: readonly LyricAlternate[]) => setLyricAlternates(shown =>
    shown.length === next.length && shown.every((field, index) => field === next[index]) ? shown : next), []);
  const [shownAlternates, setShownAlternates] = useState<Record<LyricAlternate, boolean>>({ translation: true, romanized: false });
  const paneOpen = docked && page !== 'player';
  const smallScreen = height < 750;
  const deckHeight = availableHeight || height - (tablet ? 245 : 360);
  const artworkRoom = metadataHeight + rhythm.artworkGap;
  // In a landscape window the song playing shows as Apple Music's does there: the artwork in the
  // leading half, the title and the controls centred in the trailing half. Lyrics and the queue
  // take that half instead, the controls going back under the artwork beside them.
  const sideBySide = docked && tabletSideBySide(contentWidth, height);
  // The artwork and the controls' column together, from under the grabber to the foot.
  const stageHeight = deckHeight + (transportHeight || 240);
  const artSize = sideBySide ? sideBySideArtworkSize(contentWidth, stageHeight) : tablet ? tabletArtworkSize(contentWidth, deckHeight, artworkRoom) :
    Math.max(1, Math.min(contentWidth - 48, 440, Math.max(96, deckHeight - artworkRoom)));
  const artSizeBesidePane = docked ? tabletArtworkSize(contentWidth - paneWidth, deckHeight, artworkRoom) : artSize;
  // The side pane starts where the artwork's column does, so its lyrics can hold the sung line level with the cover.
  const coverMiddle = docked ? Math.max(0, (deckHeight - artSizeBesidePane - artworkRoom) / 2) + artSizeBesidePane / 2 : undefined;
  // On a phone the title takes half the height the artwork leaves: it sits nearer the transport,
  // as Apple Music's does, and the rest stays under it.
  const titleDrop = tablet ? 0 : Math.max(0, deckHeight - artSize - artworkRoom) / 2;
  const artworkPage = docked || page === 'player';
  const { heart, toggle: toggleLiked } = useCurrentTrackHeart();
  // A featured artist named in the title goes on the artist line, so the title fits its one line.
  const credited = track ? titleAndCredit(track.title, track.artistCredit ?? '') : null;
  const title = credited?.title ?? (currentId ? '' : 'Not Playing');
  // The artist stays while a song is slow to start: the play button's spinner says it is loading.
  const subtitle = (track?.artistCredit != null ? credited?.credit : null) ?? (slowLoading ? STILL_LOADING_LABEL : '');
  const lines = titleLines(fontScale);
  // At the accessibility sizes the title and artist grow on and the artwork shrinks for them (`metadataHeight`).
  const titleCap = titleScaleCap(fontScale);
  // What playback has to say (a skipped song, a pause the server caused) takes the artist's
  // lines for a while, in the room `metadataHeight` keeps for two: its quieter detail goes on the second.
  // An aside (the song can't play offline) leaves the artist in place: the note between the times says it.
  const status = useStatusLines().line;
  const statusLabel = status ? (status.detail ? `${status.message}. ${status.detail}` : status.message) : undefined;
  // Phones with a home indicator have rounded displays; a square card would show in their corners.
  const screenCorner = Platform.OS === 'ios' && !Platform.isPad && bottom > 0 ? 40 : 0;

  useEffect(() => {
    detail.set(withTiming(artworkPage ? 0 : 1, modeMotion));
    queueShown.set(withTiming(!docked && page === 'queue' ? 1 : 0, modeMotion));
  }, [artworkPage, detail, docked, page, queueShown]);

  useEffect(() => {
    paneProgress.set(docked ? withTiming(paneOpen ? 1 : 0, modeMotion) : 0);
  }, [docked, paneOpen, paneProgress]);

  useAnimatedReaction(
    () => motion.active.value,
    (now, before) => {
      if (before && !now) trackDrag.set(0);
    },
  );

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
  const grabberDismiss = usePanGesture(dismissPan);
  const artworkDismiss = usePanGesture(dismissPan);
  // Swiping down over the controls closes Now Playing too; the sliders take only sideways drags.
  const transportDismiss = usePanGesture(dismissPan);
  const skipTrack = (direction: number) => {
    selectionFeedback();
    if (direction < 0) actions.next();
    else actions.previousTrack();
  };
  const skipSwipe = usePanGesture({
    activeOffsetX: [-14, 14],
    failOffsetY: [-12, 12],
    onUpdate: (event) => {
      if (motion.expanding.value) trackDrag.value = Math.max(-48, Math.min(48, event.translationX * 0.32));
    },
    onDeactivate: (event) => {
      if (motion.expanding.value && !event.canceled && skipCommits(event.translationX, event.velocityX)) {
        scheduleOnRN(skipTrack, event.translationX);
      }
      trackDrag.value = withSpring(0, { damping: 25, stiffness: 280 });
    },
  });
  const artworkGesture = useCompetingGestures(artworkDismiss, skipSwipe);
  const closePane = () => {
    selectionFeedback();
    setPage('player');
  };
  const paneDismiss = usePanGesture({
    enabled: paneOpen,
    activeOffsetX: 14,
    failOffsetX: -14,
    failOffsetY: [-12, 12],
    onActivate: event => { paneDragStart.value = event.translationX; },
    onUpdate: event => {
      paneProgress.value = Math.max(0, Math.min(1, 1 - (event.translationX - paneDragStart.value) / paneWidth));
    },
    onDeactivate: event => {
      if (!event.canceled && (paneProgress.value < 0.66 || event.velocityX > 650)) {
        scheduleOnRN(closePane);
      } else {
        paneProgress.value = withTiming(1, modeMotion);
      }
    },
  });

  // Keep writing the width when the iPad window becomes too narrow for a pane. Removing
  // the animated style would leave the last width on the native view.
  const deckWidthStyle = useAnimatedStyle(() => ({ width: contentWidth - paneWidth * paneProgress.value }));
  const paneStyle = useAnimatedStyle(() => ({ transform: [{ translateX: paneWidth * (1 - paneProgress.value) }] }));
  const artworkSlotStyle = useAnimatedStyle(() => ({ height: artSize + (artSizeBesidePane - artSize) * paneProgress.value }));

  // On the iOS queue the song playing scrolls with the page, which draws its artwork and lines
  // once the player has carried them there (`onQueue`); taking them back, the player's start
  // from where the page has them (`queueShift`), no further than just off its edges. The page
  // reports where that is as it comes to rest and as it is left, never as it scrolls, so its
  // scrolling runs none of these styles. Each style reads the shared values itself and passes
  // them in, so it runs again when they change.
  const onQueue = (d: number, shown: number, follow: number) => {
    'worklet';
    return queueShowsNowPlaying && d >= 1 && shown >= 1 && follow >= 1;
  };
  const queueShift = (shown: number, shift: number) => {
    'worklet';
    if (!queueShowsNowPlaying) return 0;
    const reach = compactArtworkTop + compactArtworkSize;
    // Left from the history, where the song playing is below the page, it comes back from its own
    // place at the top (the compact header's), never out of the history's rows.
    if (shift > availableHeight - reach) return 0;
    return Math.max(-reach, shift) * shown;
  };

  // `pane` is the side pane's progress and `pause` the artwork's paused scale (`artScale`), passed in so
  // each style that places the artwork reads them itself: a style reruns only for the shared values its
  // own closure reads.
  const placedArtwork = (d: number, drag: number, shift = 0, pane = 0, pause = 1): ArtworkFrame => {
    'worklet';
    const fraction = docked ? pane : 0;
    const size = artSize + (artSizeBesidePane - artSize) * fraction;
    // Side by side, the artwork is centred in the leading half and on the stage's height.
    const side = sideBySide ? 1 - fraction : 0;
    const artX = (contentWidth - paneWidth * fraction - size) / 2 * (1 - side) + (contentWidth / 2 - size) / 2 * side;
    const artY = tablet ? Math.max(0, (deckHeight - size - artworkRoom) / 2) * (1 - side) + Math.max(0, (stageHeight - size) / 2) * side : 0;
    const placed = size + (compactArtworkSize - size) * d;
    // Paused, the artwork draws back about its centre on the artwork page; the compact one keeps its size.
    const shrink = 1 - (1 - pause) * (1 - d);
    const inset = placed * (1 - shrink) / 2;
    return {
      x: insets.left + artX + (artworkInset - artX) * d + drag * (1 - d) + inset,
      y: top + headerHeight + artY + (compactArtworkTop - artY) * d + shift + inset,
      size: placed * shrink,
      radius: artworkRadius + (compactArtworkRadius - artworkRadius) * d,
    };
  };

  const panelStyle = useAnimatedStyle(() => {
    const bubble = motion.bubble.value;
    const { lead, follow } = progress(motion);
    if (!bubble) return { left: 0, top: 0, width, height, borderRadius: 0, opacity: lead };
    const { left, right } = sideInsets(bubble, follow, width);
    const art = artworkInFlight(bubble, follow, placedArtwork(detail.value, trackDrag.value, queueShift(queueShown.value, nowPlayingShift.value), paneProgress.value,
      artScale.value));
    const edge = bubble.y * (1 - lead);
    const floor = bubble.y + bubble.height + (height - bubble.y - bubble.height) * follow;
    return {
      left,
      top: edge,
      width: width - left - right,
      // Never shorter than the artwork it carries: collapsing, the glass closes around the cover last.
      // With the player's own title and controls gone, it closes in on the cover, never a tall card
      // holding only the artwork; it opens out again as they come back, right under the cover
      // (`pageStyle`).
      height: Math.max(bubble.height, art.y + art.size + art.margin + (floor - edge - art.y - art.size - art.margin) * playerShown(lead)),
      borderRadius: interpolate(follow, [0, 0.3, 1], [bubble.radius ?? bubble.height / 2, cardRadius, screenCorner]),
      opacity: 1,
    };
  });

  // The page keeps its place on screen sideways and rides the panel's top edge. Until the cover
  // lands, the page also rides up to it, its title right under the cover in flight: left in its
  // place, the title and controls were still below the panel's bottom edge as they faded in, and
  // the card held only the cover for a few frames.
  const pageStyle = useAnimatedStyle(() => {
    const bubble = motion.bubble.value;
    if (!bubble) return { transform: [{ translateX: 0 }, { translateY: 0 }] };
    const { follow } = progress(motion);
    const placed = placedArtwork(detail.value, trackDrag.value, queueShift(queueShown.value, nowPlayingShift.value), paneProgress.value, artScale.value);
    const art = artworkInFlight(bubble, follow, placed);
    return { transform: [
      { translateX: -sideInsets(bubble, follow, width).left },
      { translateY: Math.min(0, art.y + art.size - placed.y - placed.size) },
    ] };
  });

  const glassProps = useAnimatedProps(() => {
    if (!motion.bubble.value) return { intensity: 0 };
    const { lead, follow } = progress(motion);
    return { intensity: interpolate(follow, [0, 0.1, 0.45, 0.6], [0, 70, 70, 0], clamp) * fill(lead) };
  });

  const backdropStyle = useAnimatedStyle(() => {
    if (!motion.bubble.value) return { opacity: 1 };
    const { lead, follow } = progress(motion);
    return { opacity: interpolate(follow, [0, 0.4], [0, 1], clamp) * fill(lead) };
  });

  const contentStyle = useAnimatedStyle(() => ({
    opacity: motion.bubble.value ? playerShown(progress(motion).lead) : 1,
  }));

  // Whatever sits where the bubble's own title rides gives way to it first.
  const grabberStyle = useAnimatedStyle(() => ({
    opacity: motion.bubble.value ? interpolate(progress(motion).lead, [0.72, 0.95], [0, 1], clamp) : 1,
  }));

  // Laid out once at its size in the player and moved there by transforms, so the image is
  // decoded once, at full size, and nothing is laid out while it flies. It is drawn from the decoded
  // cover itself: a copy resized to the view (`allowDownscaling`) is made on the main thread, which
  // a skip would wait on mid-swipe.
  const artworkFrame = (bubble: Bubble | null, follow: number, d: number, drag: number, shift = 0, pane = 0, pause = 1): ArtworkFrame => {
    'worklet';
    const placed = placedArtwork(d, drag, shift, pane, pause);
    if (!bubble) return placed;
    const art = artworkInFlight(bubble, follow, placed);
    return { ...art, x: art.x - sideInsets(bubble, follow, width).left };
  };
  const artworkStyle = useAnimatedStyle(() => {
    const bubble = motion.bubble.value;
    const follow = progress(motion).follow;
    const frame = artworkFrame(bubble, follow, detail.value, trackDrag.value, queueShift(queueShown.value, nowPlayingShift.value), paneProgress.value,
      artScale.value);
    const hidden = onQueue(detail.value, queueShown.value, bubble ? follow : 1) ? 0 : 1;
    return { ...artworkTransform(frame, artSize), opacity: hidden };
  });
  const artworkDetailsStyle = useAnimatedStyle(() => ({
    opacity: interpolate(detail.value, [0, 0.44], [1, 0], clamp),
    transform: [{ translateX: trackDrag.value }],
  }));
  const compactDetailsStyle = useAnimatedStyle(() => ({
    opacity: interpolate(detail.value, [0.38, 0.92], [0, 1], clamp) *
      (motion.bubble.value ? interpolate(progress(motion).lead, [0.72, 0.95], [0, 1], clamp) : 1),
  }));
  const compactNowPlayingStyle = useAnimatedStyle(() => ({
    opacity: onQueue(detail.value, queueShown.value, motion.bubble.value ? progress(motion).follow : 1) ? 0 : 1,
    transform: [{ translateY: queueShift(queueShown.value, nowPlayingShift.value) }],
  }));
  // The queue draws the song playing's artwork itself once the player's has landed there.
  const queueArtworkShown = useDerivedValue((): number => onQueue(detail.value, queueShown.value, motion.bubble.value ? progress(motion).follow : 1) ? 1 : 0);
  const controlsHidden = !docked && page === 'lyrics' && lyricsHideControls;
  // The lines' bottom edge is the transport's top while any of it shows (`transportFade`).
  const lyricsStyle = useAnimatedStyle(() => ({
    opacity: withTiming(page === 'lyrics' ? 1 : 0, panelMotion),
    bottom: controlsHidden
      ? withDelay(transportFade.duration, withTiming(-(transportHeight + bottom), lyricsReach))
      : withTiming(0, lyricsRetreat),
  }));
  const transportStyle = useAnimatedStyle(() => ({
    opacity: controlsHidden ? withTiming(0, transportFade) : withDelay(lyricsRetreat.duration, withTiming(1, chromeMotion)),
    transform: [{ translateY: controlsHidden ? withTiming(18, chromeMotion) : withDelay(lyricsRetreat.duration, withTiming(0, chromeMotion)) }],
  }));
  // Side by side: where the title's top goes, the title and the transport centred as one block on the stage.
  const sideControlsTop = () => {
    'worklet';
    return Math.max(0, (stageHeight - artworkRoom - (transportHeight || 240)) / 2);
  };
  // On iPad the artwork, the title and the transport stay together, centred as one block: the transport
  // rises by half the room the artwork leaves, as the artwork and title sit that far down from the top.
  // In the compact Queue and Lyrics views the content uses that room, so the transport stays below it.
  const transportLiftStyle = useAnimatedStyle(() => {
    const size = artSize + (artSizeBesidePane - artSize) * (docked ? paneProgress.value : 0);
    const lift = tablet ? Math.max(0, deckHeight - size - artworkRoom) / 2 : 0;
    // Side by side, it goes under the title, centred with it in the trailing half. The style always
    // writes both moves: one left out would stay on the native view when the window turns.
    const side = sideBySide ? 1 - paneProgress.value : 0;
    const under = sideControlsTop() + artworkRoom - deckHeight;
    return { transform: [{ translateX: contentWidth / 4 * side }, { translateY: (-lift * (1 - side) + under * side) * (1 - detail.value) }] };
  });
  // The title's block side by side: it rides up beside the artwork, over the transport.
  const sideMetadataStyle = useAnimatedStyle(() => {
    const side = sideBySide ? 1 - paneProgress.value : 0;
    const stacked = Math.max(0, (deckHeight - artSize - artworkRoom) / 2) + artSize + rhythm.artworkGap;
    return { transform: [{ translateX: contentWidth / 4 * side }, { translateY: (sideControlsTop() - stacked) * side }] };
  });
  const queueStyle = useAnimatedStyle(() => ({ opacity: withTiming(page === 'queue' ? 1 : 0, panelMotion) }));

  const togglePage = (next: DetailPage) => {
    selectionFeedback();
    if (next === 'queue') setSeenQueue(true);
    setPage(current => current === next ? 'player' : next);
  };
  const openTrackMenu = (id: string, albumId?: string | null) => router.push({ pathname: '/track-actions', params: { id, albumId: albumId ?? '' } });
  const toggleAlternate = (alternate: LyricAlternate) => setShownAlternates(current => ({ ...current, [alternate]: !current[alternate] }));
  const trackDetails = (compact: boolean) => (
    <>
      <View style={styles.trackCopy}>
        <TrackLinksMenu track={track} accessibilityLabel={[title, statusLabel ?? subtitle].filter(Boolean).join(', ')}>
          {/* One line, as Apple Music sets it (a featured artist has gone to the artist line); from
              xxLarge on it wraps rather than truncate (`titleLines`), and `metadataHeight` keeps room. */}
          <Text numberOfLines={compact ? 1 : lines} maxFontSizeMultiplier={compact ? displayFontScale : titleCap}
            style={compact ? styles.compactTrackTitle : [styles.trackTitle, large && styles.largeTitle]}>{title}</Text>
          {/* A status keeps two lines, its detail on the second. */}
          {status
            ? <Text numberOfLines={compact ? 1 : 2} maxFontSizeMultiplier={compact ? secondaryFontScale : titleCap}
              accessibilityLabel={statusLabel}
              style={[compact ? styles.compactTrackArtist : [styles.artist, large && styles.largeArtist], styles.status]}>
              {status.message}{!compact && status.detail ? <Text style={styles.statusDetail}>{`\n${status.detail}`}</Text> : null}
            </Text>
            : <Text numberOfLines={compact ? 1 : Math.min(lines, 2)} maxFontSizeMultiplier={compact ? secondaryFontScale : titleCap}
              style={compact ? styles.compactTrackArtist : [styles.artist, large && styles.largeArtist]}>{subtitle}</Text>}
        </TrackLinksMenu>
      </View>
      {/* A queue edit the status line tells can be taken back from here, beside what it says. */}
      {status?.action && <Pressable accessibilityRole="button" accessibilityLabel={status.action.label} onPress={status.action.run} hitSlop={6}
        style={({ pressed }) => [styles.statusAction, pressed && { opacity: 0.5 }]}>
        <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.statusActionLabel}>{status.action.label}</Text>
      </Pressable>}
      {/* The lyrics' translate button, in the header beside the heart rather than over the lines. */}
      {compact && page === 'lyrics' && lyricAlternates.length > 0
        && <LyricsAlternatesButton available={lyricAlternates} shown={shownAlternates} onToggle={toggleAlternate} />}
      {track && <PlayerButton
        icon={heart.icon}
        label={heart.label}
        selected={heart.selected}
        onPress={toggleLiked}
        // Small glass circles over the backdrop, as Apple Music's, in the compact header too (the
        // queue's song playing, which its list draws, has the same circles).
        glass
        // Filled purple once liked, as on every song row; outlined in the text colour otherwise.
        color={heart.selected && !heart.failed ? colors.liked : heartColor(heart, colors, colors.text)}
      />}
      {track && <TrackMenuButton track={track} glass onPress={() => openTrackMenu(track.id, track.album?.id)} />}
    </>
  );
  const queuePanel = seenQueue && <Animated.View pointerEvents={page === 'queue' ? 'auto' : 'none'}
    accessibilityElementsHidden={page !== 'queue'}
    importantForAccessibility={page === 'queue' ? 'auto' : 'no-hide-descendants'}
    style={[StyleSheet.absoluteFill, queueStyle]}>
    <QueuePage onTrackMenu={openTrackMenu} selected={page === 'queue'} nowPlaying={!docked && queueShowsNowPlaying}
      nowPlayingShift={docked ? undefined : nowPlayingShift} nowPlayingArtwork={docked ? undefined : queueArtworkShown} />
  </Animated.View>;
  const lyricsPanel = <Animated.View pointerEvents={page === 'lyrics' ? 'auto' : 'none'}
    accessibilityElementsHidden={page !== 'lyrics'}
    importantForAccessibility={page === 'lyrics' ? 'auto' : 'no-hide-descendants'}
    style={[StyleSheet.absoluteFill, lyricsStyle]}>
    <FollowingLyrics ref={lyricsPage} selected={page === 'lyrics'} keepControls={docked} coverMiddle={coverMiddle}
      onControlsHidden={setLyricsHideControls}
      {...docked ? {} : { alternates: shownAlternates, onAlternates: reportAlternates }} />
  </Animated.View>;

  return (
    <Overlay>
      {/* Outside the panel, which is laid out again on every frame of the morph. */}
      <ArtworkPrefetch size={artSize} />
      <ArtworkPause scale={artScale} />
      <Animated.View style={[styles.panel, panelStyle]}>
        <Glass tint="systemThinMaterial" animatedProps={glassProps} style={StyleSheet.absoluteFill} />
        <Animated.View style={[styles.page, { width, height }, pageStyle]}>
          <Stage style={styles.stage}>
          {/* The cover's colours, as behind its album's page: the text over them takes the artwork palette. */}
          <Animated.View style={[StyleSheet.absoluteFill, backdropStyle]} pointerEvents="none">
            <NowPlayingBackdrop artwork={artwork} />
          </Animated.View>
          {/* The footer reaches a little into the home indicator's margin, as Apple Music's does. */}
          <Animated.View style={[styles.safe, { paddingTop: top, paddingBottom: Math.max(0, bottom - 14), paddingLeft: insets.left,
            paddingRight: insets.right }, contentStyle]}>
            <GestureDetector gesture={grabberDismiss}>
              <Animated.View style={[styles.grabberTouch, { height: headerHeight }, grabberStyle]}>
                <View style={styles.collapse} pointerEvents="box-none"><CollapseButton onPress={close} /></View>
                {/* As on the pages under the player: only downloaded and cached songs play. */}
                <OfflineBadge style={styles.offline} />
                <SleepTimerBadge style={styles.sleepTimer} />
              </Animated.View>
            </GestureDetector>
            <View style={styles.playerStage}>
              <Animated.View style={[styles.deckFrame, tablet && deckWidthStyle]}>
                <View style={styles.deckFrame} onLayout={(event) => setAvailableHeight(event.nativeEvent.layout.height)}>
                  <GestureDetector gesture={artworkGesture} touchAction="none">
                    <View collapsable={false} style={[styles.nowPlaying, tablet && styles.tabletNowPlaying, { gap: rhythm.artworkGap }]}
                      pointerEvents={artworkPage ? 'auto' : 'none'} accessibilityElementsHidden={!artworkPage}
                      importantForAccessibility={artworkPage ? 'auto' : 'no-hide-descendants'}>
                      <Animated.View style={artworkSlotStyle} />
                      <Animated.View style={[styles.metadataSlot, tablet ? { maxWidth: Math.max(360, artSize) } : { height: metadataHeight, marginTop: titleDrop }, artworkDetailsStyle]}>
                        {/* Its own view for the side-by-side move: the slot's transform follows a swipe to skip. */}
                        <Animated.View style={[styles.metadata, tablet && styles.tabletMetadata, tablet && sideMetadataStyle]}
                          onLayout={tablet ? event => setTabletMetadataHeight(event.nativeEvent.layout.height) : undefined}>
                          {trackDetails(false)}
                        </Animated.View>
                      </Animated.View>
                    </View>
                  </GestureDetector>
                  {!docked && <Animated.View style={[styles.details, compactDetailsStyle]} pointerEvents={artworkPage ? 'none' : 'auto'}
                    accessibilityElementsHidden={artworkPage} importantForAccessibility={artworkPage ? 'no-hide-descendants' : 'auto'}>
                    <Animated.View style={[styles.metadata, styles.compactMetadata, compactNowPlayingStyle]}>{trackDetails(true)}</Animated.View>
                    <View style={styles.detailPanel}>
                      {lyricsPanel}
                      {!queueShowsNowPlaying && queuePanel}
                    </View>
                    {/* Over the song playing too, which scrolls with it. */}
                    {queueShowsNowPlaying && queuePanel}
                  </Animated.View>}
                </View>
                <Animated.View style={transportLiftStyle}>
                  <GestureDetector gesture={transportDismiss}>
                    {/* Lyrics left to play hide the transport; a touch on it keeps it up. */}
                    <Animated.View style={transportStyle} pointerEvents={controlsHidden ? 'none' : 'auto'}
                      accessibilityElementsHidden={controlsHidden} importantForAccessibility={controlsHidden ? 'no-hide-descendants' : 'auto'}
                      onLayout={(event) => setTransportHeight(event.nativeEvent.layout.height)}
                      onTouchStart={() => lyricsPage.current?.touchControls()}>
                      <Transport entryId={currentId} compact={smallScreen || (tablet && !large)} large={large}
                        tabletWidth={tabletTransport ? Math.max(408, artSize + 48) : undefined}
                        rhythm={rhythm} page={page} onToggle={togglePage}
                        onDevices={() => router.push('/devices')} />
                    </Animated.View>
                  </GestureDetector>
                </Animated.View>
              </Animated.View>
              {docked && <GestureDetector gesture={paneDismiss}>
                <Animated.View style={[styles.tabletPane, { width: paneWidth - 12 }, paneStyle]}
                  pointerEvents={paneOpen ? 'auto' : 'none'} accessibilityElementsHidden={!paneOpen}
                  importantForAccessibility={paneOpen ? 'auto' : 'no-hide-descendants'}>
                  <View style={styles.detailPanel}>{lyricsPanel}{queuePanel}</View>
                </Animated.View>
              </GestureDetector>}
            </View>
          </Animated.View>
          </Stage>
        </Animated.View>
        {/* The mini-player as it grows, over the glass rather than the backdrop: in the mini-player's colours. */}
        <ArtworkSurface on={false}>
          <Bubbles width={width} />
        </ArtworkSurface>
        <Animated.View pointerEvents="none" style={[styles.artwork, { width: artSize, height: artSize }, artworkStyle]}>
          {artworkImage
            ? <Image source={artworkImage.source} placeholder={artworkImage.placeholder} placeholderContentFit="cover"
              contentFit="cover" cachePolicy="memory-disk" allowDownscaling={false} transition={160} style={StyleSheet.absoluteFill} />
            : <NoArtwork base={artSize} frame={artworkFrame} motion={motion} detail={detail} trackDrag={trackDrag} pane={paneProgress} pause={artScale} />}
        </Animated.View>
      </Animated.View>
    </Overlay>
  );
}

/**
 * The lyrics of the song playing, fetched ahead of time and mounted behind Now Playing once it
 * settles open so revealing lyrics is immediate and already in position. Switching songs while
 * hidden waits past skip swipes and the panel's fade-out (`planLyricsPrepare`).
 */
function FollowingLyrics(props: Omit<LyricsProps, 'track'>) {
  const shown = usePlayerShown();
  const settled = usePlayerSettled();
  const visible = props.selected && shown;
  const entryId = useCurrentEntryId();
  const track = useCurrentTrack();
  // Fetched now, so the page has the lines even on the very first reveal.
  useTrackLyrics(track);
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

/**
 * Paused, the artwork draws back a little and springs out again on play, as Apple Music's does: a
 * cue that the music stopped that reaches past the play button. Under Reduce Motion it changes
 * size without the spring. On its own so play and pause re-render only this.
 */
function ArtworkPause({ scale }: { scale: SharedValue<number> }) {
  const playing = useIsPlaying();
  const reduceMotion = useReducedMotion();
  const placed = useRef(false);
  useEffect(() => {
    const target = playing ? 1 : pausedArtwork;
    // Opened already paused, it starts small rather than shrinking in front of the user.
    if (!placed.current || reduceMotion) scale.set(target);
    else scale.set(withSpring(target, artworkSpring));
    placed.current = true;
  }, [playing, reduceMotion, scale]);
  return null;
}

/** The note shown without artwork, kept at its size as the frame around it grows. */
function NoArtwork({ base, frame, motion, detail, trackDrag, pane, pause }: {
  base: number;
  frame: (bubble: Bubble | null, follow: number, d: number, drag: number, shift: number, pane: number, pause: number) => ArtworkFrame;
  motion: Motion;
  detail: SharedValue<number>;
  trackDrag: SharedValue<number>;
  pane: SharedValue<number>;
  pause: SharedValue<number>;
}) {
  const colors = useColors();
  const styles = useStyles();
  const style = useAnimatedStyle(() => ({
    transform: [{ scale: base / frame(motion.bubble.value, progress(motion).follow, detail.value, trackDrag.value, 0, pane.value, pause.value).size }],
  }));
  return <View style={styles.noArtwork}>
    <Animated.View style={style}><Icon name="music.note" size={48} color={colors.quiet} /></Animated.View>
  </View>;
}

/**
 * Covers the screen while the player is up. Touches are taken and released on the animation's
 * own thread, and React hears about the player only once it has settled, so nothing re-renders
 * while it is moving.
 */
function Overlay({ children }: PropsWithChildren) {
  const pathname = usePathname();
  const { motion, close } = usePlayerTransition();
  const [expanded, setExpanded] = useState(false);
  const sheetOpen = sheetRoutes.includes(pathname);

  useAnimatedReaction(
    () => {
      if (!motion.active.value) return false;
      return motion.expanding.value && !motion.dragging.value && motion.lead.value > 0.985 ? true : null;
    },
    (now, before) => {
      if (now !== null && now !== before) scheduleOnRN(setExpanded, now);
    },
  );

  useEffect(() => {
    if (!expanded || sheetOpen) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => back.remove();
  }, [close, expanded, sheetOpen]);

  // The stage is dark in either appearance, so the clock and battery are drawn light while it covers
  // the screen, and go back to the screen's own as soon as it starts to close or a finger drags it,
  // as the screen under it shows from then. Pushed onto React Native's stack of status bar styles
  // rather than rendered, so opening and closing mount nothing.
  const lightBar = useRef<ReturnType<typeof StatusBar.pushStackEntry> | null>(null);
  const setLightBar = useCallback((on: boolean) => {
    if (on && !lightBar.current) lightBar.current = StatusBar.pushStackEntry({ barStyle: 'light-content', animated: true });
    if (!on && lightBar.current) {
      StatusBar.popStackEntry(lightBar.current);
      lightBar.current = null;
    }
  }, []);
  useEffect(() => () => setLightBar(false), [setLightBar]);
  useAnimatedReaction(() => coversScreen(motion), (now, before) => {
    if (now !== before) scheduleOnRN(setLightBar, now);
  });

  const style = useAnimatedStyle(() => ({
    // Collapsed, the overlay draws exactly what the mini-player does. Linger a few frames so the
    // bubble is never empty while its own content comes back.
    opacity: motion.active.value ? 1 : withDelay(handover, withTiming(0, { duration: 0 })),
    // Let touches through to the tabs again once the player is most of the way back in the bubble.
    pointerEvents: motion.active.value && (motion.expanding.value || motion.lead.value > 0.25) ? 'auto' : 'none',
  }));

  return (
    <Animated.View style={[StyleSheet.absoluteFill, style]} aria-modal={expanded} aria-hidden={!expanded}>
      {children}
    </Animated.View>
  );
}

/** The mini-player's shapes as it grows; on its own so that the tab bar minimizing re-renders only this. */
function Bubbles({ width }: { width: number }) {
  return useBubbleVariants().map(variant => (
    <BubbleContent key={`${variant.native}-${variant.compact}`} variant={variant} width={width} />
  ));
}

/** The mini-player's own content, riding the top of the panel until the player has taken shape. */
function BubbleContent({ variant, width }: { variant: BubbleVariant; width: number }) {
  const styles = useStyles();
  const { motion } = usePlayerTransition();
  const style = useAnimatedStyle(() => {
    const bubble = motion.bubble.value;
    if (!bubble || bubble.compact !== variant.compact) return { opacity: 0, transform: [{ translateX: 0 }] };
    const { lead, follow } = progress(motion);
    return {
      opacity: bubbleShown(lead),
      transform: [{ translateX: bubble.x - sideInsets(bubble, follow, width).left }],
    };
  });
  return (
    <Animated.View pointerEvents="none" style={[styles.bubbleContent, { width: variant.width, height: variant.height }, style]}>
      <MiniPlayerContent native={variant.native} compact={variant.compact} preview />
    </Animated.View>
  );
}

/**
 * This phone's volume slider. Collapsed, Now Playing stays mounted but unseen, so the native
 * volume view is detached until Now Playing is open: side buttons show the system's volume
 * indicator while collapsed, and suppress it once Now Playing is on screen.
 */
function PlayerSystemVolume() {
  const styles = useStyles();
  const colors = useColors();
  const shown = usePlayerShown();
  if (!SystemVolumeSlider) return null;
  return <SystemVolumeSlider tint={colors.accent} trackTint={colors.sliderTrack} onScreen={shown} style={styles.systemVolume} />;
}

/**
 * The clock the scrubber shows. Where the native bar and times keep time themselves (iOS), the
 * clock as it moves, set again only when it does; elsewhere the position four times a second,
 * as a stopped clock, so the scrubber re-renders as it ticks.
 */
const useScrubberClock: (durationMs: number, enabled: boolean) => Clock = SliderBar && ScrubberTimes ? usePositionClock : usePolledClock;

function usePolledClock(durationMs: number, enabled: boolean): Clock {
  const position = usePosition(enabled);
  return useMemo(() => stoppedClock(position, durationMs), [durationMs, position]);
}

/**
 * The only part of the transport that follows the playback clock. On iOS the bar and the times
 * keep time natively, so nothing here re-renders as it ticks; elsewhere each tick redraws just this.
 */
function Scrubber({ large }: { large: boolean }) {
  const styles = useStyles();
  const colors = useColors();
  const reduceMotion = useReducedMotion();
  const { fontScale } = useWindowDimensions();
  const duration = useCurrentDurationMs();
  const current = useCurrentEntryId();
  const actions = usePlaybackActions();
  // Collapsed, Now Playing stays mounted but unseen; its clock waits until it opens again.
  const shownPlayer = usePlayerShown();
  const live = useScrubberClock(duration, shownPlayer);
  const [draft, setDraft] = useState<number | null>(null);
  // Where the last drag let go, shown until playback reports it, so the bar never flicks back meanwhile.
  const [landing, setLanding] = useState<number | null>(null);
  const pinned = draft ?? landing;
  const clock = useMemo(() => (pinned === null ? live : stoppedClock(pinned, duration)), [duration, live, pinned]);
  // Drawn here only without the native times, where the clock is stopped: this is where it stands.
  const shown = clockPosition(clock, clock.at);
  const elapsed = formatDuration(shown);
  const scrubbing = useSharedValue(0);
  // The pill between the times stays clear of them: room for "-12:34" (or "-1:23:45") at the times' size on each side.
  const timeSize = (large ? styles.largeTime.fontSize : styles.time.fontSize) * Math.min(fontScale, secondaryFontScale);
  const timeRoom = Math.ceil(timeSize * (duration >= 3_600_000 ? 4.4 : 3.5)) + 6;
  const timeCenter = [styles.timeCenter, { left: timeRoom, right: timeRoom }];
  const [active, setActive] = useState(false);

  useEffect(() => {
    if (landing !== null && seekLanded(clockPosition(live, Date.now()), landing)) setLanding(null);
  }, [landing, live]);
  useEffect(() => {
    if (landing === null) return;
    // A seek that never lands, such as one the server refused, lets go after a while.
    const timer = setTimeout(() => setLanding(null), 2500);
    return () => clearTimeout(timer);
  }, [landing]);

  // While a finger scrubs, the times grow a little and brighten, as Apple Music's do; with
  // Reduce Motion they only brighten.
  const timeStyle = useAnimatedStyle(() => ({
    color: interpolateColor(scrubbing.value, [0, 1], [colors.quiet, colors.text]),
    transform: [{ scale: reduceMotion ? 1 : 1 + 0.12 * scrubbing.value }],
  }));

  return (
    <>
      <TransportSlider
        label="Playback position"
        clock={clock}
        running={shownPlayer}
        accessibilityStep={10_000}
        valueText={elapsed}
        onChange={value => {
          if (!current) return;
          setLanding(value);
          actions.seek(value);
        }}
        onPreview={setDraft}
        previewStep={1000}
        onScrubbing={scrubs => {
          if (ScrubberTimes) return setActive(scrubs);
          scrubbing.set(withTiming(scrubs ? 1 : 0, { duration: scrubs ? 160 : 260 }));
        }}
      />
      {ScrubberTimes ? (
        <View style={styles.timeRow}>
          {/* Never seen: it gives the row the height of the times, at the system text size. */}
          <Text maxFontSizeMultiplier={secondaryFontScale} style={[styles.time, large && styles.largeTime, styles.timeSpacer]}
            accessibilityElementsHidden importantForAccessibility="no-hide-descendants">0:00</Text>
          <ScrubberTimes clock={clock} running={shownPlayer} active={active} pointerEvents="none" style={styles.nativeTimes}
            fontSize={(large ? styles.largeTime.fontSize : styles.time.fontSize) * Math.min(fontScale, secondaryFontScale)} color={colors.quiet}
            activeColor={colors.text} />
          <View style={timeCenter} pointerEvents="box-none"><StreamFormat /></View>
        </View>
      ) : (
        <View style={styles.timeRow}>
          <Animated.Text maxFontSizeMultiplier={secondaryFontScale} style={[styles.time, large && styles.largeTime, styles.timeStart, timeStyle]}>{elapsed}</Animated.Text>
          <View style={timeCenter} pointerEvents="box-none"><StreamFormat /></View>
          <Animated.Text maxFontSizeMultiplier={secondaryFontScale} style={[styles.time, large && styles.largeTime, styles.timeEnd, timeStyle]}>
            {formatRemaining(shown, duration)}
          </Animated.Text>
        </View>
      )}
    </>
  );
}

/**
 * What plays, in the pill between the times: drawn again when that changes, not with each tick of
 * the clock. Offline, a song that isn't on the phone says so there instead, in a pill of the same
 * kind, rather than over its artist.
 */
const StreamFormat = memo(function StreamFormat() {
  const router = useRouter();
  const styles = useStyles();
  const signal = usePlaybackSignal();
  const { aside } = useStatusLines();
  // Said when playback paused on a song that isn't on the phone, the aside stays until playback
  // resumes: it shows only while it is still true, not over another song or once back online.
  const playable = useCanPlay(useCurrentTrack());
  const format = useMemo(() => streamFormat(signal), [signal]);
  if (aside && !playable) {
    return <View accessible accessibilityLabel={aside.message} style={styles.asidePill}>
      <Icon name="wifi.slash" size={10} color={styles.asideLabel.color} />
      {/* At the largest sizes it shrinks a little to fit between the times, then is cut short. */}
      <Text maxFontSizeMultiplier={secondaryFontScale} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}
        style={styles.asideLabel}>{offlineAside}</Text>
    </View>;
  }
  return <FormatPill format={format} onPress={() => router.push('/track-info')} />;
});

/** The short form of the offline aside, for the pill; VoiceOver reads the whole sentence. */
const offlineAside = 'Not Available Offline';

function Transport({ entryId, compact, large, tabletWidth, rhythm, page, onToggle, onDevices }: {
  /** The current entry: a new one starts the scrubber afresh, forgetting a drag's landing. */
  entryId: string | null;
  compact: boolean;
  /** A regular-width iPad's: larger buttons, times and volume glyphs. */
  large: boolean;
  tabletWidth?: number;
  rhythm: Rhythm;
  page: PlayerPage;
  onToggle: (page: DetailPage) => void;
  onDevices: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const playing = useIsPlaying();
  const { output, volume, remote, detached } = usePlaybackOutput();
  // Apple Music's route button: AirPlay's symbol while this phone plays on its own speaker, the
  // output's own (AirPods, a car, another of the user's devices) and its name once it plays elsewhere.
  const route = useAudioRoute();
  const routed = !remote && !detached && route !== null;
  const outputIcon = detached ? DETACHED_SYMBOL : remote ? output.icon : route ? route.icon : 'airplay.audio';
  const outputName = detached ? DETACHED_LABEL : routed ? route.name : output.name;
  const hostControls = useHostControls();
  const actions = usePlaybackActions();
  const loading = useLoading();
  const [shownVolume, setVolume] = useVolumeSlider(volume, value => actions.setVolume(output.id, value));
  // In someone else's listening session the host plays, pauses and skips; the buttons say so.
  const control = (run: () => void) => () => {
    selectionFeedback();
    if (hostControls) return playbackStatus.report({ message: HOST_CONTROLS_MESSAGE });
    run();
  };
  const locked = hostControls ? styles.locked : undefined;

  return (
    <View style={[styles.transport, compact && styles.transportCompact, tabletWidth ? [styles.tabletTransport, { maxWidth: tabletWidth }] : undefined]}>
      <Scrubber key={entryId ?? 'none'} large={large} />
      <View style={[styles.transportButtons, { marginTop: rhythm.buttonsTop, marginBottom: rhythm.buttonsBottom }]}>
        <PlayerButton icon="backward.fill" label="Previous track" size={large ? 34 : 27} onPress={control(actions.previous)} style={locked} />
        <PlayerButton
          icon={playing ? 'pause.fill' : 'play.fill'}
          label={playPauseLabel(playing, loading)}
          busy={loading !== 'none'}
          size={large ? 52 : 40}
          color={colors.text}
          onPress={control(actions.playPause)}
          style={[styles.primaryButton, compact && styles.primaryButtonCompact, large && styles.primaryButtonLarge, locked]}
        />
        <PlayerButton icon="forward.fill" label="Next track" size={large ? 34 : 27} onPress={control(actions.next)} style={locked} />
      </View>
      {/* Choose the sound output in the device sheet. */}
      <View style={styles.volumeRow}>
        <Icon name="speaker.fill" size={large ? 16 : 13} color={colors.muted} style={styles.volumeLow} />
        <View style={styles.volumeSlider}>
          {/* This phone's volume is the system's, which the side buttons move too; another device's is the session's. */}
          {!remote && SystemVolumeSlider
            ? <PlayerSystemVolume />
            : <TransportSlider label={`Volume, ${output.name}`} value={shownVolume} maximum={1} accessibilityStep={0.1} onChange={setVolume} />}
        </View>
        <Icon name="speaker.wave.3.fill" size={large ? 19 : 15} color={colors.muted} style={styles.volumeHigh} />
      </View>
      <View style={[styles.footer, { paddingTop: rhythm.footerTop }]}>
        <View style={styles.footerSide}>
          <PlayerButton icon="quote.bubble"
            label={page === 'lyrics' ? 'Hide lyrics' : 'Show lyrics'}
            selected={page === 'lyrics'}
            filled={page === 'lyrics'}
            size={large ? 26 : 22}
            color={colors.muted}
            onPress={() => onToggle('lyrics')} />
        </View>
        <View style={styles.output}>
          <DeviceButton highlighted={remote || detached || routed} icon={outputIcon} name={outputName}
            onPress={() => { selectionFeedback(); onDevices(); }} />
        </View>
        <View style={styles.footerSide}>
          <PlayerButton icon="list.bullet"
            label={page === 'queue' ? 'Hide queue' : 'Show queue'}
            selected={page === 'queue'}
            filled={page === 'queue'}
            size={large ? 26 : 22}
            color={colors.muted}
            onPress={() => onToggle('queue')} />
        </View>
      </View>
    </View>
  );
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  panel: { position: 'absolute', overflow: 'hidden', borderCurve: 'continuous' },
  page: { position: 'absolute', top: 0, left: 0 },
  stage: { flex: 1 },
  bubbleContent: { position: 'absolute', top: 0, left: 0 },
  safe: { flex: 1 },
  grabberTouch: { alignItems: 'center' },
  collapse: { position: 'absolute', top: 0, left: 0, right: 0, alignItems: 'center' },
  offline: { position: 'absolute', top: 2, left: artworkInset },
  sleepTimer: { position: 'absolute', top: 2, right: artworkInset },
  playerStage: { flex: 1 },
  deckFrame: { flex: 1 },
  // The artwork at the top, the title's room under it; a tall screen's spare height goes half above the title, half below.
  nowPlaying: { flex: 1, justifyContent: 'flex-start', alignItems: 'center', paddingHorizontal: edgeInset },
  tabletNowPlaying: { justifyContent: 'center', paddingHorizontal: artworkInset },
  tabletPane: { position: 'absolute', right: 12, top: 0, bottom: 12, overflow: 'hidden' },
  artwork: { position: 'absolute', top: 0, left: 0, overflow: 'hidden', backgroundColor: colors.surface },
  noArtwork: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  details: { ...StyleSheet.absoluteFill, paddingTop: compactArtworkTop },
  detailPanel: { flex: 1 },
  compactMetadata: { alignSelf: 'stretch', width: 'auto', maxWidth: undefined, minHeight: compactArtworkSize,
    marginLeft: artworkInset + compactArtworkSize + 12, marginRight: artworkInset, marginBottom: 9 },
  // Headline and Subheadline, as Apple Music's compact header.
  compactTrackTitle: { color: colors.text, fontWeight: '600', fontSize: 17 },
  compactTrackArtist: { color: colors.muted, marginTop: 1, fontSize: 15 },
  metadataSlot: { width: '100%', maxWidth: 440, justifyContent: 'center' },
  metadata: { width: '100%', maxWidth: 440, flexDirection: 'row', alignItems: 'center', gap: 5 },
  tabletMetadata: { maxWidth: undefined },
  trackCopy: { minWidth: 0, flex: 1 },
  // Title 3 emphasized over the artist in Body, as Apple Music sets them (`metadataHeight` keeps their room).
  trackTitle: { fontSize: 20, lineHeight: 25, fontWeight: '700', color: colors.text },
  artist: { marginTop: 2, color: colors.muted, fontSize: 17, lineHeight: 22 },
  status: { color: colors.accent, fontWeight: '600' },
  statusAction: { minWidth: 44, minHeight: 44, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' },
  statusActionLabel: { color: colors.accent, fontSize: 15, fontWeight: '600' },
  statusDetail: { color: colors.muted, fontWeight: '500' },
  transport: { width: '100%', maxWidth: 500, alignSelf: 'center', paddingHorizontal: edgeInset, paddingTop: 8, paddingBottom: 6 },
  transportCompact: { paddingTop: 2, paddingBottom: 2 },
  tabletTransport: { paddingHorizontal: artworkInset },
  timeRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: -1, paddingHorizontal: 1 },
  time: { color: colors.quiet, fontVariant: ['tabular-nums'], fontSize: 12, fontWeight: '600' },
  // Each time grows from the end it sits at.
  timeStart: { transformOrigin: 'left top' },
  timeSpacer: { opacity: 0 },
  // Over the row's padding, as the times drawn with text sit.
  nativeTimes: { position: 'absolute', top: 0, bottom: 0, left: 1, right: 1 },
  timeEnd: { transformOrigin: 'right top' },
  // As the format pill (`FormatPill`): the text's colour, translucent, with a symbol.
  asidePill: {
    flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '100%', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 9,
    backgroundColor: `${colors.text}${formatPillAlpha.fill}`,
  },
  asideLabel: { flexShrink: 1, color: `${colors.text}${formatPillAlpha.label}`, fontSize: 11, lineHeight: 14, fontWeight: '600' },
  // The format pill, a little taller than the times, centred on their line.
  timeCenter: { position: 'absolute', left: 0, right: 0, top: -2, alignItems: 'center' },
  transportButtons: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly' },
  primaryButton: { width: 66, height: 66 },
  primaryButtonCompact: { width: 56, height: 56 },
  primaryButtonLarge: { width: 80, height: 80 },
  // A regular-width iPad's title and artist: Title 1 bold over Title 3, as Apple Music's there.
  largeTitle: { fontSize: 28, lineHeight: 34 },
  largeArtist: { fontSize: 22, lineHeight: 28 },
  largeTime: { fontSize: 15 },
  locked: { opacity: 0.4 },
  volumeRow: { flexDirection: 'row', alignItems: 'center' },
  // The speakers' outer edges at the scrubber's ends, and the same room between each and the track.
  // speaker.fill draws about 2 pt inside its 13 pt box; speaker.wave.3.fill about 1 pt inside its 15 pt one.
  volumeLow: { marginLeft: -2, marginRight: 10 },
  volumeHigh: { marginLeft: 11, marginRight: -1 },
  volumeSlider: { flex: 1 },
  // The whole bar takes touches, 44pt tall, laid out as the 28pt the other sliders take.
  systemVolume: { height: 44, marginVertical: -8 },
  footer: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  footerSide: { flex: 1, alignItems: 'center' },
  // The sides hold one 44 pt button each, centred under the previous and next buttons as in
  // Apple Music; the device's name, such as "Only on this device", gets the rest.
  output: { flex: 1.4, minWidth: 0 },
}));
