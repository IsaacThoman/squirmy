import { availableLyricAlternates, shownLyricAlternates } from '@squirmy/client-core';
import type { LyricWord, TrackSummary } from '@squirmy/contracts';
import { memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type PropsWithChildren, type Ref } from 'react';
import { AccessibilityInfo, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';
import Animated, {
  cancelAnimation, Easing, ReduceMotion, scrollTo, useAnimatedReaction, useAnimatedRef, useAnimatedStyle, useScrollOffset, useSharedValue,
  withTiming, type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import { Chip } from '../material';
import { useActiveLyricLine, useIsPlaying, usePlaybackActions } from '../playback';
import { LyricButton, LyricCredits } from './Controls';
import {
  blurReachFor, chromeDeadline, initialChrome, lineSpacing, lyricCredits, lyricLines, lyricsChrome, scrollRun, scrollTurn, shouldAnimateLyricMove,
  springRemaining, sungLineTop, waveDuration, type ChromeEvent, type ChromeRules, type LineBox, type LyricScrollState,
} from './lyrics';
import LyricsEmpty from './LyricsEmpty';
import { lookIndex, lookTable, type LookTable } from './lyricsMotion';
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
};

/** How far a line change may visibly carry the lines, as a share of the page; a longer jump scrolls instead. */
const waveReach = 0.6;
/** With the transport hidden, the sung line's top sits this share of the page down. */
const hiddenAnchorShare = 0.22;
/** Just past the lyrics panel's fade-out, so hiding the page resets browsing only once it is off screen. */
const hideFadeMs = 250;
/** Lines ease to a new look (brighter, dimmer, sharper, softer) as iOS's do. */
const lookEase = { duration: 420, easing: Easing.inOut(Easing.ease), reduceMotion: ReduceMotion.Never };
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
type Looks = { from: SharedValue<number>; to: SharedValue<number>; progress: SharedValue<number>; browse: SharedValue<number> };

/**
 * Lyrics on Android, behaving as the iOS page does (`LyricsPage.ios.tsx`) and drawn in Material:
 * big bold lines with the sung one bright near the top, the rest dim and, from Android 12,
 * blurred more the farther they are, moving up together as the song moves on. Left untouched
 * while it plays, the page hides the transport and takes the screen; a tap, or scrolling back
 * up, brings it back. Scrolling by hand clears the blur, and a few seconds after the scroll
 * rests the page goes back to the sung line. The rules are `lyricsChrome`'s.
 */
export default memo(function LyricsPage({ track, selected, ref, onControlsHidden, keepControls, coverMiddle }: LyricsProps) {
  const shown = usePlayerShown();
  const visible = selected && shown;
  const { height: screenHeight, fontScale } = useWindowDimensions();
  const playing = useIsPlaying();
  const actions = usePlaybackActions();
  const lyrics = useTrackLyrics(track);
  const { lines, synced } = useMemo(() => lyricLines(lyrics.data), [lyrics.data]);
  const credits = useMemo(() => lyricCredits(lyrics.data), [lyrics.data]);
  const alternates = useMemo(() => availableLyricAlternates(lines), [lines]);
  const [shownAlternates, setShownAlternates] = useState({ translation: true, romanized: false });
  // Keep the sung line live whenever Now Playing is open, so revealing lyrics shows them already
  // scrolled and highlighted where they would be if the page had stayed open underneath the artwork.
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
  useEffect(() => onControlsHidden?.(controlsHidden), [controlsHidden, onControlsHidden]);
  useEffect(() => () => onControlsHidden?.(false), [onControlsHidden]);

  const scroll = useAnimatedRef<Animated.ScrollView>();
  const offset = useScrollOffset(scroll);
  const wave: Wave = { shift: useSharedValue(0), clock: useSharedValue(waveDuration) };
  const lineBoxes = useRef<LineBox[]>([]);
  const [viewport, setViewport] = useState(0);
  // Where the lines' scroll view starts on the page: below the translation chips, when there are any.
  const [scrollTop, setScrollTop] = useState(0);
  // Every line that fits on the page is blurred, however tall the page is.
  const reach = blurReachFor(viewport);
  const table = useMemo(() => lookTable(reach, { blur: blurs, timed }), [reach, blurs, timed]);
  // Bumped when the sung line is laid out (or laid out again, as when the text size changes).
  const [placed, setPlaced] = useState(0);
  const lastScrolled = useRef<LyricScrollState | null>(null);
  // The sung line's top sits this far down the page: enough for the line before it to show above,
  // and with the transport hidden (the page reaching the bottom of the screen) a quarter of the
  // way down, so the line read stays near the middle of the lyrics in view.
  const highest = Math.round(Math.min(40 + 26 * fontScale, viewport * 0.3 || Infinity));
  const lowered = Math.max(highest, Math.round(viewport * hiddenAnchorShare));
  const anchor = timed && controlsHidden ? lowered : highest;
  // Beside the cover, the sung line is centred on the cover's middle instead. Plain lyrics start at the top either way.
  const middle = timed && coverMiddle !== undefined ? coverMiddle - scrollTop : undefined;
  // The room above the first line: as far down as a sung line's top may sit, either way, so the
  // lines never move for a change of padding.
  const lead = Math.round(Math.max(timed ? lowered : highest, middle ?? 0));

  // The lines' looks follow the sung line and the reader, eased on the UI thread while the page is drawn.
  const from = useSharedValue(sung);
  const to = useSharedValue(sung);
  const progress = useSharedValue(1);
  const browse = useSharedValue(0);
  const looks = useMemo<Looks>(() => ({ from, to, progress, browse }), [from, to, progress, browse]);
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
      progress.value = 0;
      progress.value = eases ? withTiming(1, lookEase) : 1;
    });
  }, [sung, drawn, from, to, progress]);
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
  const seek = useCallback((startMs: number) => actionsRef.current.seek(startMs), []);
  const watched = Math.max(0, sung);
  const watchedRef = useRef(watched);
  watchedRef.current = watched;
  const lineLaidOut = useCallback((index: number, box: LineBox) => {
    if (!box.height) return;
    const before = lineBoxes.current[index];
    lineBoxes.current[index] = box;
    if (index === watchedRef.current && (before?.top !== box.top || before.height !== box.height)) setPlaced(count => count + 1);
  }, []);

  if (!lines.length) return <View style={styles.page}><LyricsEmpty lyrics={lyrics} track={track} /></View>;

  return (
    <View style={styles.page}
      // A tap anywhere on the lyrics, a line included, brings the transport back and the page to the sung line.
      onTouchStart={() => { dragged.current = false; }}
      onTouchEnd={() => { if (!dragged.current) dispatch({ type: 'tap' }); }}>
      {alternates.length > 0 && <View style={styles.alternates}>
        {alternates.map(({ field, label }) => <Chip key={field} kind="filter" label={label} selected={shownAlternates[field]}
          onPress={() => setShownAlternates(current => ({ ...current, [field]: !current[field] }))} />)}
      </View>}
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
        fadingEdgeLength={{ start: 24, end: 0 }}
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
              startMs={line.startMs} endMs={lines[index + 1]?.startMs ?? null} active={active} live={active && shown}
              table={table} looks={looks} onSeek={seek} onLayout={lineLaidOut} watched={index === watched} />;
          })}
          {credits && <Animated.View style={creditsStyle}><LyricCredits credits={credits} opacity={1} /></Animated.View>}
        </Riding>
      </Animated.ScrollView>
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
  onLayout: (index: number, box: LineBox) => void;
  /** The sung line reports where it is laid out, so the page can keep it in its place. */
  watched: boolean;
};

/**
 * One line, dimmed and blurred by its distance from the sung line on the UI thread. It renders
 * again only when it becomes or stops being the sung line, or its text changes.
 */
const LyricRow = memo(function LyricRow({ index, text, words, translation, startMs, endMs, active, live, table, looks, onSeek, onLayout, watched }: LyricRowProps) {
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
  const look = useAnimatedStyle(() => {
    const { from, to, progress, browse } = looks;
    const was = lookIndex(table, index - from.value);
    const is = lookIndex(table, index - to.value);
    const eased = progress.value;
    const read = browse.value;
    const followed = table.opacity[was]! + (table.opacity[is]! - table.opacity[was]!) * eased;
    const opacity = followed + (table.browsedOpacity[is]! - followed) * read;
    if (!canBlurLyrics) return { opacity };
    // Scrolling by hand clears the blur.
    const blur = (table.blur[was]! + (table.blur[is]! - table.blur[was]!) * eased) * (1 - read);
    // No effect at all on a sharp line: a zero blur still renders the line through a RenderEffect layer.
    return { opacity, filter: blur > 0.01 ? [{ blur: blurPixels(blur) }] : [] };
  });
  const press = startMs === null ? undefined : () => onSeek(startMs);
  return (
    <Animated.View onLayout={laidOut} style={look}>
      {active && words?.length
        ? <SungLyricButton line={text} words={words} translation={translation} active live={live} endMs={endMs} onPress={press} />
        : <LyricButton line={text} translation={translation} active={active} onPress={press} />}
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  page: { flex: 1 },
  alternates: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 24, paddingBottom: 8 },
});
