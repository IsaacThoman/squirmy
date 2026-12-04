import { availableLyricAlternates, shownLyricAlternates } from '@squirmy/client-core';
import type { LyricWord } from '@squirmy/contracts';
import { memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';
import Animated, {
  cancelAnimation, Easing, ReduceMotion, scrollTo, useAnimatedReaction, useAnimatedRef, useAnimatedStyle, useScrollOffset, useSharedValue,
  withTiming, type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import { useTrackLyrics } from './useTrackLyrics';
import { useActiveLyricLine, useIsPlaying, usePlaybackActions } from '../playback';
import { LyricButton, LyricCredits } from './Controls';
import { SungLyricButton } from './SungLyric';
import { useColors } from '../theme';
import { selectionFeedback } from './design';
import {
  blurReachFor, chromeDeadline, initialChrome, lineLook, lyricCredits, lyricLines, lyricsChrome, scrollRun, scrollTurn, shouldAnimateLyricMove,
  springRemaining, waveDuration, type ChromeEvent, type ChromeRules, type LyricScrollState,
} from './lyrics';
import LyricsEmpty from './LyricsEmpty';
import type { LyricsProps } from './LyricsPage';
import { usePlayerShown } from './visibility';

/** How far a line change may visibly carry the lines, as a share of the page; a longer jump scrolls instead. */
const waveReach = 0.6;
/** Just past the lyrics panel's fade-out, so hiding the page resets browsing only once it is off screen. */
const hideFadeMs = 250;


type AccessibilitySetting = 'reduceMotionChanged' | 'reduceTransparencyChanged' | 'screenReaderChanged';
const settingQuery = {
  reduceMotionChanged: () => AccessibilityInfo.isReduceMotionEnabled(),
  reduceTransparencyChanged: () => AccessibilityInfo.isReduceTransparencyEnabled(),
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
 * Lyrics as Apple Music draws them: big, bold lines with the sung one bright near the top
 * and the rest dim and blurred more the farther they are, moving up together as the song moves on.
 * Left untouched while it plays, the page hides the transport and takes the screen; a tap,
 * or scrolling back up, brings it back. Scrolling by hand clears the blur, and a few seconds after the scroll rests
 * the page goes back to the sung line. The rules are `lyricsChrome`'s.
 */
export default memo(function LyricsPage({ track, selected, ref, onControlsHidden, keepControls }: LyricsProps) {
  const colors = useColors();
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
  const reduceTransparency = useAccessibilitySetting('reduceTransparencyChanged');
  const screenReader = useAccessibilitySetting('screenReaderChanged');
  // Blur is motion and transparency both; VoiceOver's users may still read the screen, so it goes too.
  const blurs = !reduceMotion && !reduceTransparency && !screenReader;
  const timed = synced && lines.length > 0;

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
  const lineTops = useRef<number[]>([]);
  const [viewport, setViewport] = useState(0);
  // Every line that fits on the page is blurred, however tall the page is.
  const reach = blurReachFor(viewport);
  // Bumped when the sung line is laid out (or laid out again, as when the text size changes).
  const [placed, setPlaced] = useState(0);
  const lastScrolled = useRef<LyricScrollState | null>(null);
  // The sung line's top sits this far down the page: enough for the line before it to show above.
  const anchor = Math.round(Math.min(40 + 26 * fontScale, viewport * 0.3 || Infinity));

  useEffect(() => {
    if (!shown) lastScrolled.current = null;
  }, [shown]);

  useEffect(() => {
    if (!shown) return;
    if (!following) {
      if (lastScrolled.current) lastScrolled.current = { sung, following: false };
      return;
    }
    const top = lineTops.current[Math.max(0, sung)];
    if (!viewport || top === undefined) return;
    // Tops are measured inside the lines' block, which starts `anchor` down the page: the sung
    // line's top is where the page scrolls to put it `anchor` from the top.
    const target = Math.max(0, top);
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
  }, [sung, shown, drawn, following, viewport, placed, anchor, reduceMotion]);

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
  const seek = useCallback((startMs: number) => {
    selectionFeedback();
    actionsRef.current.seek(startMs);
  }, []);
  const watched = Math.max(0, sung);
  const watchedRef = useRef(watched);
  watchedRef.current = watched;
  const lineLaidOut = useCallback((index: number, top: number) => {
    const changed = lineTops.current[index] !== top;
    lineTops.current[index] = top;
    if (changed && index === watchedRef.current) setPlaced(count => count + 1);
  }, []);

  if (!lines.length) return <View style={styles.page}><LyricsEmpty lyrics={lyrics} track={track} /></View>;

  return (
    <View style={styles.page}
      // A tap anywhere on the lyrics, a line included, brings the transport back and the page to the sung line.
      onTouchStart={() => { dragged.current = false; }}
      onTouchEnd={() => { if (!dragged.current) dispatch({ type: 'tap' }); }}>
      {alternates.length > 0 && <View style={styles.alternates}>
        {alternates.map(({ field, label }) => <Pressable key={field} accessibilityRole="togglebutton"
          accessibilityState={{ checked: shownAlternates[field] }}
          onPress={() => { selectionFeedback(); setShownAlternates(current => ({ ...current, [field]: !current[field] })); }}
          style={[styles.alternate, shownAlternates[field] && { backgroundColor: colors.overlay }]}>
          <Text style={{ color: shownAlternates[field] ? colors.text : colors.muted, fontWeight: '600' }}>{label}</Text>
        </Pressable>)}
      </View>}
      <Animated.ScrollView
        ref={scroll}
        contentInsetAdjustmentBehavior="never"
        onLayout={(event) => {
          setViewport(event.nativeEvent.layout.height);
          scrollable.value = contentHeight.current - event.nativeEvent.layout.height;
        }}
        onContentSizeChange={(_, height) => {
          const changed = contentHeight.current !== height;
          contentHeight.current = height;
          scrollable.value = height - viewport;
          // A scroll issued while content was still growing may have been clamped; re-check once it grows.
          if (changed) setPlaced(count => count + 1);
        }}
        contentContainerStyle={[styles.content, { paddingTop: anchor, paddingBottom: screenHeight * 0.6 }]}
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
          {lines.map((line, index) => {
            // Before the first line is sung (`sung` is -1), it waits dim at the top like the rest.
            const look = lineLook(timed ? index - sung : null, { browsing, blur: blurs, reach });
            const active = timed && index === sung;
            return <LyricRow key={index} index={index} text={line.text} words={line.words} translation={shownLyricAlternates(line, shownAlternates).join('\n')}
              startMs={line.startMs} active={active} live={active && shown}
              opacity={look.opacity} blur={look.blur}
              onSeek={seek} onLayout={lineLaidOut} watched={index === watched} />;
          })}
          {credits && <LyricCredits credits={credits} opacity={browsing ? 0.62 : 0.45} />}
        </Riding>
      </Animated.ScrollView>
    </View>
  );
});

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
  onLayout: (index: number, top: number) => void;
  /** The sung line reports where it is laid out, so the page can keep it at the top. */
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
  const top = useRef<number | null>(null);
  const laidOut = (event: LayoutChangeEvent) => {
    top.current = event.nativeEvent.layout.y;
    onLayout(index, top.current);
  };
  // A line laid out before it was sung reports its place once its turn comes.
  useEffect(() => {
    if (watched && top.current !== null) onLayout(index, top.current);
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

const styles = StyleSheet.create({
  page: { flex: 1 },
  alternates: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, paddingHorizontal: 25, marginBottom: 4 },
  alternate: { justifyContent: 'center', borderRadius: 20, minHeight: 44, paddingHorizontal: 12 },
  content: { paddingHorizontal: 25 },
});
