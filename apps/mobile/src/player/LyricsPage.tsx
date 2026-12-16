import { availableLyricAlternates, shownLyricAlternates, type LyricAlternate } from '@squirmy/client-core';
import type { LyricWord, TrackSummary } from '@squirmy/contracts';
import { LinearGradient } from 'expo-linear-gradient';
import { memo, use, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type PropsWithChildren, type Ref } from 'react';
import { AccessibilityInfo, StyleSheet, useWindowDimensions, View, type HostInstance, type LayoutChangeEvent } from 'react-native';
import Animated, {
  cancelAnimation, Easing, ReduceMotion, scrollTo, useAnimatedReaction, useAnimatedRef, useAnimatedStyle, useScrollOffset, useSharedValue,
  withSequence, withSpring, withTiming, type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import { Chip, haptics, shape, state, useM3Colors, useM3Scheme, withAlpha } from '../material';
import { useActiveLyricLine, useHostControls, useIsPlaying, usePlaybackActions } from '../playback';
import { HOST_CONTROLS_MESSAGE } from './playbackStatus';
import { playbackStatus } from './usePlaybackStatus';
import { LyricButton, LyricCredits } from './Controls';
import {
  blurReachFor, chromeDeadline, initialChrome, lineSpacing, lyricCredits, lyricLines, lyricsChrome, scrollRun, scrollTurn, shouldAnimateLyricMove,
  springRemaining, sungLineTop, waveDuration, type ChromeEvent, type ChromeRules, type LineBox, type LyricScrollState,
} from './lyrics';
import { BackdropContext, backdropColorAt } from './backdrop';
import LyricsEmpty from './LyricsEmpty';
import { lookIndex, lookTable, sungLineAnchor, type LookTable } from './lyricsMotion';
import { blurPixels, canBlurLyrics } from './lyricText';
import { SungLyricButton } from './SungLyric';
import { useTrackLyrics } from './useTrackLyrics';
import { usePlayerShown } from './visibility';

/** What Now Playing can tell the lyrics page: a touch on the transport, which keeps it up. */
export type LyricsHandle = { touchControls: () => void };

export type LyricsProps = {
  /** The song whose lyrics the page shows: the one playing, held while the page is hidden. */
  track: TrackSummary | undefined;
  selected: boolean;
  ref?: Ref<LyricsHandle>;
  /** A side pane has its own room, so the transport can stay visible beside it. */
  keepControls?: boolean;
  /** In a side pane, the middle of the cover beside it, in points from the page's top: the sung line is centred on it. */
  coverMiddle?: number;
  /** The page hides the transport while lyrics play untouched, and shows it again; see `lyricsChrome`. */
  onControlsHidden?: (hidden: boolean) => void;
  /** How much of the page's top the song's row covers, in points: the lines run up under it. */
  topChrome?: number;
  /** How much of the page's bottom the transport covers while it shows, in points: the empty state centres above it. */
  bottomChrome?: number;
  /** How far down the screen the page starts, in points, open: the sung line sits a third of the way down the screen (`sungLineAnchor`). */
  screenTop?: number;
  /**
   * iOS: which of the lines' translation and romanization show, when Now Playing's header holds
   * the translate button rather than the page (`onAlternates` says which the song has).
   */
  alternates?: Record<LyricAlternate, boolean>;
  onAlternates?: (available: readonly LyricAlternate[]) => void;
};

/** How far a line change may visibly carry the lines, as a share of the page; a longer jump scrolls instead. */
const waveReach = 0.6;
/**
 * The chrome over the lines' top (the song's row, the chips) fades them out over this much under
 * it: about a line's height, so the line just sung fades away as it goes rather than being cut.
 */
const topFade = 40;
/** Just past the lyrics panel's fade-out, so hiding the page resets browsing only once it is off screen. */
const hideFadeMs = 250;
/** Lines ease to a new look (brighter, dimmer, sharper, softer) as iOS's do. */
const lookEase = { duration: 420, easing: Easing.inOut(Easing.ease), reduceMotion: ReduceMotion.Never };
/**
 * And grow or shrink to their new size on a gentle spring, the new sung line settling at full
 * size with the slightest overshoot, as the lines spring up into place (`waveDuration`).
 */
const scaleSpring = { dampingRatio: 0.72, duration: 650, reduceMotion: ReduceMotion.System };
/** Under the transport hidden, the lines fade out into the bottom edge over this much, rather than being cut by it. */
const bottomFade = 72;
/** A line's pressed state comes in quickly, and stays long enough after a quick tap to be seen. */
const pressIn = { duration: 90 };
const pressOut = { duration: 260 };
/** The pressed layer's inset from the screen's edges (half the lines' 24 dp text margin). */
const pressInset = 12;
/** Credits after the last line: quieter than the lines, a little brighter while a reader scrolls. */
const creditsOpacity = { following: 0.45, browsing: 0.62 };

type AccessibilitySetting = 'reduceMotionChanged' | 'screenReaderChanged';
const settingQuery = {
  reduceMotionChanged: () => AccessibilityInfo.isReduceMotionEnabled(),
  screenReaderChanged: () => AccessibilityInfo.isScreenReaderEnabled(),
} satisfies Record<AccessibilitySetting, () => Promise<boolean>>;

/** An accessibility setting, kept current as it is turned on and off. */
function useAccessibilitySetting(setting: AccessibilitySetting): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let live = true;
    void settingQuery[setting]().then(value => { if (live) setEnabled(value); });
    const subscription = AccessibilityInfo.addEventListener(setting, setEnabled);
    return () => { live = false; subscription.remove(); };
  }, [setting]);
  return enabled;
}

/** The lines' shared motion: they all ride `shift` back to their places together, on a spring `clock` ms in. */
type Wave = { shift: SharedValue<number>; clock: SharedValue<number> };

/**
 * The lines' looks, eased on the UI thread: each line looks as it does `from` lines from the sung
 * line until `progress` reaches 1, when it looks as it does from `to`, and `browse` (0 to 1)
 * eases every line to its look while a reader scrolls. One change moves every line, and no line re-renders for it.
 */
type Looks = {
  from: SharedValue<number>; to: SharedValue<number>; progress: SharedValue<number>; browse: SharedValue<number>;
  /** How far the lines have grown or shrunk from their size `from` lines away to their size `to` lines away: on a spring, so it overshoots 1 a little. */
  sized: SharedValue<number>;
};

/**
 * Lyrics on Android, behaving as the iOS page does (`LyricsPage.ios.tsx`) and drawn in Material:
 * big bold lines with the sung one bright and full size near the top, the rest smaller, dimmer
 * and, from Android 12, more blurred the farther they are, moving up together as the song moves
 * on. Left untouched while it plays, the page hides the transport and the lines take its room,
 * the sung line staying where it is; the song's row and the chips stay, as on iOS. A tap, or
 * scrolling back up, brings the transport back. Scrolling by hand clears the blur, and a few seconds after the scroll
 * rests the page goes back to the sung line. The rules are `lyricsChrome`'s.
 */
export default memo(function LyricsPage({ track, selected, ref, onControlsHidden, keepControls, coverMiddle, topChrome = 0, bottomChrome = 0, screenTop = 0 }: LyricsProps) {
  const shown = usePlayerShown();
  const visible = selected && shown;
  const { height: screenHeight, fontScale } = useWindowDimensions();
  const playing = useIsPlaying();
  const hostControls = useHostControls();
  const hostControlsRef = useRef(hostControls);
  hostControlsRef.current = hostControls;
  const actions = usePlaybackActions();
  const lyrics = useTrackLyrics(track);
  const { lines, synced } = useMemo(() => lyricLines(lyrics.data), [lyrics.data]);
  const credits = useMemo(() => lyricCredits(lyrics.data), [lyrics.data]);
  const alternates = useMemo(() => availableLyricAlternates(lines), [lines]);
  const [shownAlternates, setShownAlternates] = useState({ translation: true, romanized: false });
  // Keep the page scrolled to the sung line behind the artwork. Only follow individual words
  // while drawn (including fade-out). useWordsStarted reads the current word on reveal.
  const sung = useActiveLyricLine(synced ? lines : undefined, 250, shown && synced);
  const reduceMotion = useAccessibilitySetting('reduceMotionChanged');
  const screenReader = useAccessibilitySetting('screenReaderChanged');
  // Blur is motion; a screen reader's users may still read the screen, so it goes for them too.
  const blurs = canBlurLyrics && !reduceMotion && !screenReader;
  const timed = synced && lines.length > 0;

  // Plain lyrics have no sung line to keep up with, so the transport stays for them, and while
  // paused, and while TalkBack runs: its users find the controls where they left them.
  const rules: ChromeRules = { canHide: visible && timed && playing && !screenReader && !keepControls, synced: timed };
  const rulesRef = useRef(rules);
  rulesRef.current = rules;
  const [chrome, setChrome] = useState(initialChrome);
  const dispatch = useCallback((event: ChromeEvent) => {
    const now = Date.now();
    setChrome(state => lyricsChrome(state, event, now, rulesRef.current));
  }, []);
  const following = chrome.following || !timed;
  const browsing = !following;

  useImperativeHandle(ref, () => ({ touchControls: () => dispatch({ type: 'touchControls' }) }), [dispatch]);
  // Stay drawn until the panel finishes fading out so hiding lyrics never snaps browsing or a wave mid-fade.
  const [lingering, setLingering] = useState(visible);
  if (visible && !lingering) setLingering(true);
  useEffect(() => {
    if (visible) {
      dispatch({ type: 'show' });
      return;
    }
    if (!shown) {
      setLingering(false);
      dispatch({ type: 'hide' });
      return;
    }
    if (!lingering) return;
    const timer = setTimeout(() => {
      setLingering(false);
      dispatch({ type: 'hide' });
    }, hideFadeMs);
    return () => clearTimeout(timer);
  }, [visible, shown, lingering, dispatch]);
  const drawn = visible || (shown && lingering);
  useEffect(() => dispatch({ type: 'rules' }), [rules.canHide, dispatch]);
  useEffect(() => {
    const deadline = chromeDeadline(chrome);
    if (deadline === null) return;
    const timer = setTimeout(() => dispatch({ type: 'tick' }), Math.max(0, deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [chrome, dispatch]);
  const controlsHidden = visible && !keepControls && !chrome.controls;
  const controlsHiddenRef = useRef(controlsHidden);
  controlsHiddenRef.current = controlsHidden;
  useEffect(() => onControlsHidden?.(controlsHidden), [controlsHidden, onControlsHidden]);
  useEffect(() => () => onControlsHidden?.(false), [onControlsHidden]);

  const scroll = useAnimatedRef<Animated.ScrollView>();
  const offset = useScrollOffset(lines.length ? scroll : null);
  const wave: Wave = { shift: useSharedValue(0), clock: useSharedValue(waveDuration) };
  const lineBoxes = useRef<LineBox[]>([]);
  const [viewport, setViewport] = useState(0);
  // Where the lines' scroll view starts on the page.
  const [scrollTop, setScrollTop] = useState(0);
  // The translation chips' height, under the song's row; the lines run up under both.
  const [chipsHeight, setChipsHeight] = useState(0);
  // Where the page sits in the window, for the wash under its top chrome to match the backdrop there.
  const [windowTop, setWindowTop] = useState<number | null>(null);
  const pageRef = useRef<HostInstance>(null);
  // Every line that fits on the page is blurred, however tall the page is.
  const reach = blurReachFor(viewport);
  const { dark } = useM3Scheme();
  const table = useMemo(() => lookTable(reach, { blur: blurs, timed, dark }), [reach, blurs, timed, dark]);
  // Bumped when the sung line is laid out (or laid out again, as when the text size changes).
  const [placed, setPlaced] = useState(0);
  const lastScrolled = useRef<LyricScrollState | null>(null);
  // The chrome over the top of the lines while the transport shows: the song's row, then the chips.
  const chromeHeight = topChrome + chipsHeight;
  // The sung line's top sits about a third of the way down the page, under the chrome with room
  // for the lines before it to show above and the ones to come filling the page below it. The
  // same whether the transport shows or not, so the line read never moves when it comes and goes.
  const anchor = sungLineAnchor({ page: viewport, chrome: chromeHeight, fontScale, screen: screenHeight, pageTop: screenTop + scrollTop });
  // Beside the cover, the sung line is centred on the cover's middle instead. Plain lyrics start at the top either way.
  const middle = timed && coverMiddle !== undefined ? coverMiddle - scrollTop : undefined;
  // The room above the first line: as far down as a sung line's top may sit, so the lines never move for a change of padding.
  const lead = Math.round(Math.max(anchor, middle ?? 0));
  // Under the chrome, the page's own colour, so no line shows through the song's row or the chips.
  const backdrop = use(BackdropContext);
  const { height: windowHeight } = useWindowDimensions();
  const wash = backdrop && windowTop !== null && chromeHeight > 0 ? (() => {
    const at = (y: number) => backdropColorAt(backdrop, (windowTop + y) / windowHeight);
    return [at(0), at(chromeHeight), withAlpha(at(chromeHeight + topFade), 0)] as const;
  })() : null;

  // The lines' looks follow the sung line and the reader, eased on the UI thread while the page is drawn.
  const from = useSharedValue(sung);
  const to = useSharedValue(sung);
  const progress = useSharedValue(1);
  const browse = useSharedValue(0);
  const sized = useSharedValue(1);
  const looks = useMemo<Looks>(() => ({ from, to, progress, browse, sized }), [from, to, progress, browse, sized]);
  const lookedAt = useRef(sung);
  useEffect(() => {
    if (lookedAt.current === sung) return;
    lookedAt.current = sung;
    const eases = drawn;
    scheduleOnUI(() => {
      'worklet';
      // Caught mid-ease, lines start from whichever look they are nearer.
      if (progress.value >= 0.5) from.value = to.value;
      to.value = sung;
      cancelAnimation(progress);
      cancelAnimation(sized);
      progress.value = 0;
      progress.value = eases ? withTiming(1, lookEase) : 1;
      sized.value = 0;
      sized.value = eases ? withSpring(1, scaleSpring) : 1;
    });
  }, [sung, drawn, from, to, progress, sized]);
  useEffect(() => {
    const target = browsing ? 1 : 0;
    const eases = drawn;
    scheduleOnUI(() => {
      'worklet';
      browse.value = eases ? withTiming(target, lookEase) : target;
    });
  }, [browsing, drawn, browse]);
  const creditsStyle = useAnimatedStyle(() => ({
    opacity: creditsOpacity.following + (creditsOpacity.browsing - creditsOpacity.following) * browse.value,
  }));

  useEffect(() => {
    if (!shown) lastScrolled.current = null;
  }, [shown]);

  useEffect(() => {
    if (!shown) return;
    if (!following) {
      if (lastScrolled.current) lastScrolled.current = { sung, following: false };
      return;
    }
    const box = lineBoxes.current[Math.max(0, sung)];
    if (!viewport || !box) return;
    // Tops are measured inside the lines' block, which starts `lead` down the page.
    const target = Math.max(0, box.top + lead - sungLineTop(box.height - lineSpacing, anchor, middle));
    const animate = shouldAnimateLyricMove(lastScrolled.current, { sung, following }, drawn);
    lastScrolled.current = { sung, following };
    const { shift, clock } = wave;
    const reach = viewport * waveReach;
    scheduleOnUI(() => {
      'worklet';
      const delta = target - offset.value;
      if (!animate) {
        // Already at target: leave an active wave alone (e.g. a re-layout or fade-out mid-wave).
        if (Math.abs(delta) < 1) return;
        cancelAnimation(clock);
        shift.value = 0;
        clock.value = waveDuration;
        scrollTo(scroll, 0, target, false);
        return;
      }
      if (Math.abs(delta) < 1) {
        scrollTo(scroll, 0, target, false);
        return;
      }
      if (reduceMotion || Math.abs(delta) > reach) {
        // A long way (a seek, or back from reading ahead) scrolls there; Reduce Motion jumps.
        cancelAnimation(clock);
        shift.value = 0;
        clock.value = waveDuration;
        scrollTo(scroll, 0, target, !reduceMotion);
        return;
      }
      // Jump the page there and hold each line where it was, then let them spring into place.
      const left = shift.value * springRemaining(clock.value);
      scrollTo(scroll, 0, target, false);
      shift.value = Math.max(-reach, Math.min(reach, delta + left));
      clock.value = 0;
      clock.value = withTiming(waveDuration, { duration: waveDuration, easing: Easing.linear, reduceMotion: ReduceMotion.Never },
        (finished) => { if (finished) shift.value = 0; });
    });
    // `wave`'s values and `scroll` are stable; `placed` re-runs this once the sung line has a place.
  }, [sung, shown, drawn, following, viewport, placed, anchor, lead, middle, reduceMotion]);

  // Which way a reader scrolls, read on the UI thread: on through the lyrics hides the
  // transport and back up brings it back, told to JS only when the way turns.
  const reading = useSharedValue(false);
  const run = useSharedValue(0);
  const heading = useSharedValue(0);
  const scrollable = useSharedValue(0);
  useAnimatedReaction(() => offset.value, (now, before) => {
    if (!reading.value || before === null) return;
    // The overscroll past either end springs back the other way; it is not the reader turning.
    if (now < 0 || before < 0 || now > scrollable.value || before > scrollable.value) return;
    run.value = scrollRun(run.value, now - before);
    if (Math.abs(run.value) < scrollTurn) return;
    const way = Math.sign(run.value);
    if (way === heading.value) return;
    heading.value = way;
    scheduleOnRN(dispatch, { type: way > 0 ? 'scroll' : 'scrollBack' });
  });

  // Android sends a momentum begin and end after every drag, fling or not; a drag the momentum
  // never follows still comes to rest after `restWait`.
  const momentum = useRef(false);
  const restTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(restTimer.current), []);
  const dragged = useRef(false);
  const contentHeight = useRef(0);
  const rest = () => {
    clearTimeout(restTimer.current);
    reading.value = false;
    dispatch({ type: 'rest' });
  };
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  // With the transport hidden, a touch only brings it back, a line included: a reader reaching
  // for the controls must not move the song. A line seeks only while the transport shows.
  const revealing = useRef(false);
  const seek = useCallback((startMs: number) => {
    if (revealing.current) return;
    if (hostControlsRef.current) {
      haptics.reject();
      playbackStatus.report({ message: HOST_CONTROLS_MESSAGE });
      return;
    }
    actionsRef.current.seek(startMs);
  }, []);
  // So a line shows it is pressed only when the press will seek: the tap that brings the
  // transport back is the page's, not the line's.
  const canSeek = useCallback(() => !controlsHiddenRef.current && !hostControlsRef.current, []);
  const watched = Math.max(0, sung);
  const watchedRef = useRef(watched);
  watchedRef.current = watched;
  const lineLaidOut = useCallback((index: number, box: LineBox) => {
    if (!box.height) return;
    const before = lineBoxes.current[index];
    lineBoxes.current[index] = box;
    if (index === watchedRef.current && (before?.top !== box.top || before.height !== box.height)) setPlaced(count => count + 1);
  }, []);

  if (!lines.length) {
    return <View style={[styles.page, { paddingTop: topChrome, paddingBottom: bottomChrome }]}><LyricsEmpty lyrics={lyrics} track={track} /></View>;
  }

  return (
    <View ref={pageRef} style={styles.page}
      onLayout={() => pageRef.current?.measureInWindow((_, y) => setWindowTop(Math.round(y)))}
      // A tap anywhere on the lyrics brings the transport back and the page to the sung line;
      // while the transport is hidden that is all it does (`seek`).
      onTouchStart={() => { dragged.current = false; revealing.current = controlsHiddenRef.current; }}
      onTouchEnd={() => { if (!dragged.current) dispatch({ type: 'tap' }); }}>
      <Animated.ScrollView
        ref={scroll}
        onLayout={(event) => {
          const { y, height } = event.nativeEvent.layout;
          setScrollTop(y);
          setViewport(height);
          scrollable.value = contentHeight.current - height;
        }}
        onContentSizeChange={(_, height) => {
          const changed = contentHeight.current !== height;
          contentHeight.current = height;
          scrollable.value = height - viewport;
          // A scroll issued while content was still growing may have been clamped; re-check once it grows.
          if (changed) setPlaced(count => count + 1);
        }}
        // Room under the last line for it to reach its place, which in a side pane is further down.
        contentContainerStyle={{ paddingTop: lead, paddingBottom: middle === undefined ? screenHeight * 0.6 : Math.max(screenHeight * 0.6, viewport) }}
        showsVerticalScrollIndicator={false}
        // Lines going under the chips (or the header) fade out rather than being cut through.
        // At the bottom (seen once the transport hides) they fade into the edge, as on iOS.
        fadingEdgeLength={{ start: 24, end: bottomFade }}
        onScrollBeginDrag={() => {
          clearTimeout(restTimer.current);
          dragged.current = true;
          run.value = 0;
          heading.value = 0;
          reading.value = true;
          dispatch({ type: 'grab' });
        }}
        onMomentumScrollBegin={() => {
          clearTimeout(restTimer.current);
          momentum.current = true;
        }}
        onScrollEndDrag={() => {
          momentum.current = false;
          clearTimeout(restTimer.current);
          restTimer.current = setTimeout(() => { if (!momentum.current) rest(); }, restWait);
        }}
        onMomentumScrollEnd={() => {
          if (!momentum.current) return;
          momentum.current = false;
          rest();
        }}
      >
        {/* The lines and the credits all ride the wave together, so one transform carries them. */}
        <Riding wave={wave}>
          {lines.map((line, index) => {
            const active = timed && index === sung;
            return <LyricRow key={index} index={index} text={line.text} words={line.words}
              translation={shownLyricAlternates(line, shownAlternates).join('\n')}
              startMs={line.startMs} endMs={lines[index + 1]?.startMs ?? null} active={active} live={active && drawn}
              table={table} looks={looks} onSeek={seek} canSeek={canSeek} onLayout={lineLaidOut} watched={index === watched} />;
          })}
          {credits && <Animated.View style={creditsStyle}><LyricCredits credits={credits} opacity={1} /></Animated.View>}
        </Riding>
      </Animated.ScrollView>
      {wash && <View pointerEvents="none" style={[styles.wash, { height: chromeHeight + topFade }]}>
        <LinearGradient style={StyleSheet.absoluteFill} colors={wash} locations={[0, chromeHeight / (chromeHeight + topFade), 1]} />
      </View>}
      {alternates.length > 0 && <View style={[styles.alternates, { top: topChrome }]}
        onLayout={event => setChipsHeight(Math.round(event.nativeEvent.layout.height))}>
        {alternates.map(({ field, label }) => <Chip key={field} kind="filter" label={label} selected={shownAlternates[field]}
          onPress={() => setShownAlternates(current => ({ ...current, [field]: !current[field] }))} />)}
      </View>}
    </View>
  );
});

/** How long after a drag ends the page waits for its momentum before calling the scroll at rest. */
const restWait = 150;

/**
 * The lines and what follows them (the credits), riding the wave: held where they were, then
 * sprung home together. Every line moves alike, so one style on their block moves them all.
 */
function Riding({ wave, children }: PropsWithChildren<{ wave: Wave }>) {
  const style = useAnimatedStyle(() => {
    const shift = wave.shift.value;
    if (!shift) return { transform: [{ translateY: 0 }] };
    return { transform: [{ translateY: shift * springRemaining(wave.clock.value) }] };
  });
  return <Animated.View style={style}>{children}</Animated.View>;
}

type LyricRowProps = {
  index: number;
  text: string;
  words?: readonly LyricWord[];
  translation?: string;
  startMs: number | null;
  /** When the next line starts: how long the sung line's last word lasts. */
  endMs: number | null;
  active: boolean;
  live: boolean;
  table: LookTable;
  looks: Looks;
  onSeek: (startMs: number) => void;
  /** Whether a press on the line would seek now (not while the transport is hidden). */
  canSeek: () => boolean;
  onLayout: (index: number, box: LineBox) => void;
  /** The sung line reports where it is laid out, so the page can keep it in its place. */
  watched: boolean;
};

/**
 * One line, dimmed and blurred by its distance from the sung line on the UI thread. It renders
 * again only when it becomes or stops being the sung line, or its text changes.
 */
const LyricRow = memo(function LyricRow({ index, text, words, translation, startMs, endMs, active, live, table, looks, onSeek, canSeek, onLayout, watched }: LyricRowProps) {
  const colors = useM3Colors();
  const box = useRef<LineBox | null>(null);
  const rowWidth = useSharedValue(0);
  const laidOut = (event: LayoutChangeEvent) => {
    const { y, height, width } = event.nativeEvent.layout;
    rowWidth.set(width);
    box.current = { top: y, height };
    onLayout(index, box.current);
  };
  // A line laid out before it was sung reports its place once its turn comes.
  useEffect(() => {
    if (watched && box.current) onLayout(index, box.current);
  }, [watched, index, onLayout]);
  const sizeOf = () => {
    'worklet';
    const was = lookIndex(table, index - looks.from.value);
    const is = lookIndex(table, index - looks.to.value);
    return table.scale[was]! + (table.scale[is]! - table.scale[was]!) * looks.sized.value;
  };
  const look = useAnimatedStyle(() => {
    const { from, to, progress, browse } = looks;
    const was = lookIndex(table, index - from.value);
    const is = lookIndex(table, index - to.value);
    const eased = progress.value;
    const read = browse.value;
    const followed = table.opacity[was]! + (table.opacity[is]! - table.opacity[was]!) * eased;
    const opacity = followed + (table.browsedOpacity[is]! - followed) * read;
    const scale = sizeOf();
    if (!canBlurLyrics) return { opacity, transform: [{ scale }] };
    // Scrolling by hand clears the blur.
    const blur = (table.blur[was]! + (table.blur[is]! - table.blur[was]!) * eased) * (1 - read);
    // No effect at all on a sharp line: a zero blur still renders the line through a RenderEffect layer.
    return { opacity, transform: [{ scale }], filter: blur > 0.01 ? [{ blur: blurPixels(blur) }] : [] };
  });
  const press = startMs === null ? undefined : () => seekFrom(startMs);
  // The line's pressed state: a rounded state layer behind it, inset from the page's edges like a
  // list item's, rather than a ripple across the whole row.
  const pressed = useSharedValue(0);
  // The row is drawn scaled (the sung line larger, the others smaller); the layer is laid out
  // against that scale, so on screen it always spans the row less 12 dp each side, with 16 dp
  // corners, whatever size the line is drawn at. Scaling the layer itself left it running off
  // the screen's edge behind a larger line, its corners cut square.
  const pressedStyle = useAnimatedStyle(() => {
    if (pressed.value <= 0) return { opacity: 0 };
    const size = sizeOf();
    return { opacity: pressed.value, left: pressInset / size, width: Math.max(0, rowWidth.value - 2 * pressInset) / size, borderRadius: shape.large / size };
  });
  const armed = useRef(false);
  const pressStart = () => {
    armed.current = canSeek();
    if (armed.current) pressed.set(withTiming(1, pressIn));
  };
  // A quick tap still shows the layer coming in before it goes.
  const pressEnd = () => {
    if (armed.current) pressed.set(withSequence(withTiming(1, pressIn), withTiming(0, pressOut)));
    armed.current = false;
  };
  // The seek makes the tapped line the sung one, and it is drawn by another button, which never
  // hears the finger lift: the layer goes with the seek, and whenever the line becomes or stops
  // being the sung one, rather than staying on it as it scrolls away.
  const seekFrom = (startMs: number) => {
    pressEnd();
    onSeek(startMs);
  };
  const wasActive = useRef(active);
  useEffect(() => {
    // A fresh row cannot be pressed. Avoid synchronously reading the UI thread for every line on mount.
    if (wasActive.current === active) return;
    wasActive.current = active;
    armed.current = false;
    if (pressed.get() > 0) pressed.set(withTiming(0, pressOut));
  }, [active, pressed]);
  return (
    <Animated.View onLayout={laidOut} style={[styles.line, look]}>
      {press && <Animated.View pointerEvents="none" style={[styles.pressed, { backgroundColor: withAlpha(colors.onSurface, state.pressed) }, pressedStyle]} />}
      {active && words?.length
        ? <SungLyricButton line={text} words={words} translation={translation} active live={live} endMs={endMs} onPress={press}
          onPressIn={pressStart} onPressOut={pressEnd} />
        : <LyricButton line={text} words={words} translation={translation} active={active} onPress={press}
          onPressIn={pressStart} onPressOut={pressEnd} />}
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  page: { flex: 1 },
  // A line smaller than the sung one shrinks toward its start, keeping its top where it is laid out.
  line: { transformOrigin: 'left top' },
  // Inset from the row's 24 dp text edges by half (laid out in `pressedStyle`), and a little above and below the text.
  pressed: { position: 'absolute', top: -8, bottom: 12 },
  alternates: { position: 'absolute', left: 0, right: 0, flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 24, paddingBottom: 8 },
  wash: { position: 'absolute', top: 0, left: 0, right: 0 },
});
