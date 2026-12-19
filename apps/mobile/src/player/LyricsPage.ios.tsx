import { availableLyricAlternates, shownLyricAlternates } from '@squirmy/client-core';
import type { LyricWord } from '@squirmy/contracts';
import MaskedViewClass from '@react-native-masked-view/masked-view';
import { LinearGradient } from 'expo-linear-gradient';
import { memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ComponentType, type PropsWithChildren, type ReactElement } from 'react';
import { AccessibilityInfo, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent, type ViewProps } from 'react-native';
import Animated, {
  cancelAnimation, Easing, ReduceMotion, scrollTo, useAnimatedReaction, useAnimatedRef, useAnimatedStyle, useScrollOffset, useSharedValue,
  withTiming, type DerivedValue, type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import { useTrackLyrics } from './useTrackLyrics';
import { useActiveLyricLine, useIsPlaying, usePlaybackActions } from '../playback';
import { LyricButton, LyricCredits } from './Controls';
import { SungLyricButton } from './SungLyric';
import { AlbumNavButton } from '../library/AlbumButtons';
import { useAccessibilityLook } from '../theme';
import { selectionFeedback } from './design';
import {
  blurReachFor, chromeDeadline, initialChrome, lineLook, lineSpacing, lyricCredits, lyricLines, lyricsChrome, scrollRun, scrollTurn, shouldAnimateLyricMove,
  springRemaining, sungLineTop, waveDuration, type ChromeEvent, type ChromeRules, type LineBox, type LyricScrollState,
} from './lyrics';
import LyricsEmpty from './LyricsEmpty';
import type { LyricsProps } from './LyricsPage';
export type { LyricsProps };
import { usePlayerShown } from './visibility';
import { withBreaks } from './lyricBreaks';
import { LyricBreaks } from '../../modules/now-playing';

/** The lines' margins: the leading one on the header's artwork, a narrower trailing one, so a line runs nearly the page's width. */
const leading = 24;
const trailing = 16;
/** The widest a line runs, the readable width on an iPad's pane. */
const lineMax = 530;

/** How far a line change may visibly carry the lines, as a share of the page; a longer jump scrolls instead. */
const waveReach = 0.6;
/** Just past the lyrics panel's fade-out, so hiding the page resets browsing only once it is off screen. */
const hideFadeMs = 250;
/**
 * Lines mounted at a time while the page is hidden, and how far apart. Each line is a SwiftUI
 * host: a song's sixty-odd at once held the main thread for about 95 ms just as Now Playing
 * settled open (or as a skip landed). A few per step, two frames apart, so each step is mounted
 * before the next is sent; shown, the page mounts what is left at once.
 */
const linesPerStep = 6;
const lineStepMs = 34;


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
 * Lyrics as Apple Music draws them: big, bold lines with the sung one bright, near the top on
 * the phone and level with the cover's middle in the iPad's side pane (`coverMiddle`), and the
 * rest dim and blurred more the farther they are, moving up together as the song moves on.
 * Left untouched while it plays, the page hides the transport and takes the screen; a tap,
 * or scrolling back up, brings it back. Scrolling by hand clears the blur, and a few seconds
 * after the scroll rests the page goes back to the sung line. The rules are `lyricsChrome`'s.
 */
export default memo(function LyricsPage({ track, selected, ref, onControlsHidden, keepControls, coverMiddle, alternates: headerShown, onAlternates, expansion }: LyricsProps) {
  const shown = usePlayerShown();
  const visible = selected && shown;
  const { height: screenHeight, fontScale } = useWindowDimensions();
  const playing = useIsPlaying();
  const actions = usePlaybackActions();
  const lyrics = useTrackLyrics(track);
  const { lines: given, synced } = useMemo(() => lyricLines(lyrics.data), [lyrics.data]);
  // Japanese, Chinese and Korean lines that need two lines are set as two of about the same length
  // at a phrase's end (`LyricBreaks`), rather than leave a character or two alone on the second.
  const [pageWidth, setPageWidth] = useState(0);
  const lineWidth = Math.min(lineMax, pageWidth - leading - trailing);
  const lines = useMemo(() => {
    const breaker = LyricBreaks;
    if (!breaker || lineWidth <= 0) return given;
    return given.map(line => {
      // Measured in the lines' type as `LyricButton` draws it, at the reader's text size.
      const breaks = breaker.balanced(line.text, lineWidth, fontScale);
      if (!breaks.length) return line;
      const set = withBreaks(line.text, line.words, breaks);
      return { ...line, text: set.text, ...set.words ? { words: set.words as typeof line.words } : {} };
    });
  }, [given, lineWidth, fontScale]);
  const credits = useMemo(() => lyricCredits(lyrics.data), [lyrics.data]);
  const alternates = useMemo(() => availableLyricAlternates(lines), [lines]);
  const [ownAlternates, setShownAlternates] = useState({ translation: true, romanized: false });
  // In Now Playing's compact header, the translate button is the header's, beside the heart: the page only shows what it chose.
  const shownAlternates = headerShown ?? ownAlternates;
  useEffect(() => {
    if (!onAlternates) return;
    onAlternates(alternates.map(({ field }) => field));
    return () => onAlternates([]);
  }, [alternates, onAlternates]);
  // Stay drawn until the panel finishes fading out so hiding lyrics never snaps browsing or a wave mid-fade.
  const [lingering, setLingering] = useState(visible);
  if (visible && !lingering) setLingering(true);
  const drawn = visible || (shown && lingering);
  // Poll the active lyric line only while drawn: `useActiveLyricLine` computes the live line
  // synchronously on reveal, avoiding 250ms polling and offscreen SwiftUI blur updates on Cover/Queue.
  const sung = useActiveLyricLine(synced ? lines : undefined, 250, drawn && synced);
  const reduceMotion = useAccessibilitySetting('reduceMotionChanged');
  const screenReader = useAccessibilitySetting('screenReaderChanged');
  const { contrast, reduceTransparency } = useAccessibilityLook();
  // Blur is motion and transparency both; VoiceOver's users may still read the screen, so it goes too.
  const blurs = !reduceMotion && !reduceTransparency && !screenReader;
  const timed = synced && lines.length > 0;
  const mountedLines = useStaggeredCount(lines.length, visible);

  // Plain lyrics have no sung line to keep up with, so the transport stays for them, and while
  // paused, and while VoiceOver runs: its users find the controls where they left them.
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
  useEffect(() => dispatch({ type: 'rules' }), [rules.canHide, dispatch]);
  useEffect(() => {
    const deadline = chromeDeadline(chrome);
    if (deadline === null) return;
    const timer = setTimeout(() => dispatch({ type: 'tick' }), Math.max(0, deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [chrome, dispatch]);
  const controlsHidden = visible && !keepControls && !chrome.controls;
  useEffect(() => onControlsHidden?.(controlsHidden), [controlsHidden, onControlsHidden]);
  useEffect(() => () => onControlsHidden?.(false), [onControlsHidden]);

  const scroll = useAnimatedRef<Animated.ScrollView>();
  const offset = useScrollOffset(lines.length ? scroll : null);
  const wave: Wave = { shift: useSharedValue(0), clock: useSharedValue(waveDuration) };
  const lineBoxes = useRef<LineBox[]>([]);
  const [viewport, setViewport] = useState(0);
  const viewportRef = useRef(0);
  const viewportTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (viewportTimer.current) clearTimeout(viewportTimer.current); }, []);
  // Every line that fits on the page is blurred, however tall the page is.
  const reach = blurReachFor(viewport);
  // Bumped when the sung line is laid out (or laid out again, as when the text size changes).
  const [placed, setPlaced] = useState(0);
  const lastScrolled = useRef<LyricScrollState | null>(null);
  // The sung line's top sits this far down the page: enough for the line before it to show above.
  const anchor = Math.round(Math.min(40 + 26 * fontScale, viewport * 0.3 || Infinity));
  // Beside the cover, the sung line is centred on the cover's middle instead. Plain lyrics start at the top either way.
  const middle = timed && coverMiddle !== undefined ? coverMiddle : undefined;
  // The room above the first line: as far down as a sung line's top may sit.
  const lead = Math.round(Math.max(anchor, middle ?? 0));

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
    // The bounce past either end springs back the other way; it is not the reader turning.
    if (now < 0 || before < 0 || now > scrollable.value || before > scrollable.value) return;
    run.value = scrollRun(run.value, now - before);
    if (Math.abs(run.value) < scrollTurn) return;
    const way = Math.sign(run.value);
    if (way === heading.value) return;
    heading.value = way;
    scheduleOnRN(dispatch, { type: way > 0 ? 'scroll' : 'scrollBack' });
  });

  const momentum = useRef(false);
  const dragged = useRef(false);
  const contentHeight = useRef(0);
  const rest = () => {
    reading.value = false;
    dispatch({ type: 'rest' });
  };
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  // Tapping a line goes there and, as Apple Music does, brings the controls back and follows the
  // line again. The line is a SwiftUI button, whose taps the page's touch handlers never see.
  const seek = useCallback((startMs: number) => {
    selectionFeedback();
    actionsRef.current.seek(startMs);
    dispatch({ type: 'tap' });
  }, [dispatch]);
  const watched = Math.max(0, sung);
  const watchedRef = useRef(watched);
  watchedRef.current = watched;
  const lineLaidOut = useCallback((index: number, box: LineBox) => {
    // A row whose text SwiftUI has yet to measure has no height to centre on.
    if (!box.height) return;
    const before = lineBoxes.current[index];
    lineBoxes.current[index] = box;
    if (index === watchedRef.current && (before?.top !== box.top || before.height !== box.height)) setPlaced(count => count + 1);
  }, []);

  // The page's width is known before lyrics arrive, so their first frame is already set at its breaks.
  const measurePage = (event: LayoutChangeEvent) => setPageWidth(event.nativeEvent.layout.width);
  if (!lines.length) return <View style={styles.page} onLayout={measurePage}><LyricsEmpty lyrics={lyrics} track={track} /></View>;

  return (
    <View style={styles.page} onLayout={measurePage}
      // A tap anywhere on the lyrics, a line included, brings the transport back and the page to the sung line.
      onTouchStart={() => { dragged.current = false; }}
      onTouchEnd={() => { if (!dragged.current) dispatch({ type: 'tap' }); }}>
      {/* One translate button, as Apple Music has, only when there is something to show: a system
          menu of the line's romanization and translation, each on or off. Over the lines' corner only
          where Now Playing has no compact header to hold it (the iPad's side pane). */}
      {alternates.length > 0 && !headerShown && <View style={styles.alternates}>
        <AlbumNavButton icon="translate" label="Translation and romanization"
          choices={[{ options: alternates.map(({ field, label }) => ({
            id: field, title: label, checked: shownAlternates[field],
            onPress: () => setShownAlternates(current => ({ ...current, [field]: !current[field] })),
          })) }]} />
      </View>}
      <MaskedView style={styles.page} maskElement={<LyricsMask expansion={expansion} docked={keepControls} />}>
      <Animated.ScrollView
        ref={scroll}
        contentInsetAdjustmentBehavior="never"
        onLayout={(event) => {
          const { height } = event.nativeEvent.layout;
          scrollable.value = contentHeight.current - height;
          // Apply the first measurement immediately, then debounce animated `bottom` resizes
          // (when controls auto-hide) so the 260ms transition settles in one React render instead of 15-30.
          if (viewportRef.current === 0) {
            viewportRef.current = height;
            setViewport(height);
            return;
          }
          if (Math.abs(height - viewportRef.current) < 1) return;
          viewportRef.current = height;
          if (viewportTimer.current) clearTimeout(viewportTimer.current);
          viewportTimer.current = setTimeout(() => {
            viewportTimer.current = null;
            setViewport(viewportRef.current);
          }, 120);
        }}
        onContentSizeChange={(_, height) => {
          const changed = contentHeight.current !== height;
          contentHeight.current = height;
          scrollable.value = height - viewport;
          // A scroll issued while content was still growing may have been clamped; re-check once it grows.
          if (changed && drawn) setPlaced(count => count + 1);
        }}
        // Room under the last line for it to reach its place, which in the side pane is further down.
        contentContainerStyle={[styles.content, { paddingTop: lead, paddingBottom: middle === undefined ? screenHeight * 0.6 : Math.max(screenHeight * 0.6, viewport) }]}
        scrollsToTop={false}
        onScrollBeginDrag={() => {
          dragged.current = true;
          run.value = 0;
          heading.value = 0;
          reading.value = true;
          dispatch({ type: 'grab' });
        }}
        onMomentumScrollBegin={() => { momentum.current = true; }}
        // A drag that ends without a fling has come to rest; one with a fling rests when its momentum ends.
        onScrollEndDrag={({ nativeEvent }) => {
          momentum.current = false;
          if (!nativeEvent.velocity?.y) rest();
        }}
        onMomentumScrollEnd={() => {
          if (!momentum.current) return;
          momentum.current = false;
          rest();
        }}
      >
        {/* The lines and the credits all ride the wave together, so one transform carries them. */}
        <Riding wave={wave}>
          {lines.slice(0, mountedLines).map((line, index) => {
            // Before the first line is sung (`sung` is -1), it waits dim at the top like the rest.
            const look = lineLook(timed ? index - sung : null, { browsing, blur: blurs, reach, legible: { contrast } });
            const active = timed && index === sung;
            return <LyricRow key={index} index={index} text={line.text} words={line.words} translation={shownLyricAlternates(line, shownAlternates).join('\n')}
              startMs={line.startMs} active={active} live={active && drawn}
              opacity={look.opacity} blur={look.blur}
              onSeek={seek} onLayout={lineLaidOut} watched={index === watched} />;
          })}
          {credits && mountedLines >= lines.length && <LyricCredits credits={credits} opacity={browsing ? 0.62 : 0.45} />}
        </Riding>
      </Animated.ScrollView>
      </MaskedView>
    </View>
  );
});

/** How many of `total` lines to mount: all while `all`, otherwise `linesPerStep` more every `lineStepMs`. */
function useStaggeredCount(total: number, all: boolean): number {
  const [count, setCount] = useState(() => (all ? total : Math.min(total, linesPerStep)));
  const target = all ? total : count;
  if (target !== count) setCount(target);
  useEffect(() => {
    if (count >= total) return;
    const timer = setTimeout(() => setCount(current => Math.min(total, current + linesPerStep)), lineStepMs);
    return () => clearTimeout(timer);
  }, [count, total]);
  return Math.min(count, total);
}

type LyricRowProps = {
  index: number;
  text: string;
  words?: readonly LyricWord[];
  translation?: string;
  startMs: number | null;
  active: boolean;
  live: boolean;
  opacity: number;
  blur: number;
  onSeek: (startMs: number) => void;
  onLayout: (index: number, box: LineBox) => void;
  /** The sung line reports where it is laid out, so the page can keep it in its place. */
  watched: boolean;
};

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

const LyricRow = memo(function LyricRow({ index, text, words, translation, startMs, active, live, opacity, blur, onSeek, onLayout, watched }: LyricRowProps) {
  const box = useRef<LineBox | null>(null);
  const laidOut = (event: LayoutChangeEvent) => {
    const { y, height } = event.nativeEvent.layout;
    box.current = { top: y, height };
    onLayout(index, box.current);
  };
  // A line laid out before it was sung reports its place once its turn comes.
  useEffect(() => {
    if (watched && box.current) onLayout(index, box.current);
  }, [watched, index, onLayout]);
  return (
    <View onLayout={laidOut}>
      {active && words?.length
        ? <SungLyricButton line={text} words={words} translation={translation} active live={live} opacity={opacity} blur={blur}
          onPress={startMs === null ? undefined : () => onSeek(startMs)} />
        : <LyricButton line={text} translation={translation} active={active} opacity={opacity} blur={blur}
          onPress={startMs === null ? undefined : () => onSeek(startMs)} />}
    </View>
  );
}, (before, after) => before.text === after.text && before.words === after.words && before.translation === after.translation && before.startMs === after.startMs && before.active === after.active &&
  before.live === after.live && before.opacity === after.opacity && before.blur === after.blur && before.watched === after.watched &&
  before.index === after.index && before.onSeek === after.onSeek && before.onLayout === after.onLayout);

/** The package's own types predate this React Native's (they extend `NativeMethods`); its props are these. */
const MaskedView = MaskedViewClass as unknown as ComponentType<ViewProps & { maskElement: ReactElement }>;

const styles = StyleSheet.create({
  page: { flex: 1 },
  solid: { flex: 1, backgroundColor: '#000' },
  topFade: { height: 24 },
  // Its right edge on the header's above, the ⋯'s (`artworkInset`); the first line starts below it.
  alternates: { position: 'absolute', top: 0, right: 24, zIndex: 1 },
  content: { paddingLeft: leading, paddingRight: trailing },
});

/** Match Queue's 28 pt fade above the transport. In a side pane the controls are beside the lines. */
const LyricsMask = memo(function LyricsMask({ expansion, docked }: { expansion?: DerivedValue<number>; docked?: boolean }) {
  const bottomFade = useAnimatedStyle(() => ({ height: 28 * (1 - (expansion?.value ?? 0)) }));
  return <View style={styles.page}>
    <LinearGradient colors={['#00000000', '#000000']} style={styles.topFade} />
    <View style={styles.solid} />
    {!docked && <Animated.View style={bottomFade}>
      <LinearGradient colors={['#000000', '#00000000']} style={styles.page} />
    </Animated.View>}
  </View>;
});
