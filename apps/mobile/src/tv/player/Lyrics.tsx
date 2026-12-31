import { availableLyricAlternates, shownLyricAlternates } from '@squirmy/client-core';
import type { LyricWord, TrackSummary } from '@squirmy/contracts';
import { Host, Text as SwiftText, VStack } from '@expo/ui/swift-ui';
import { animation, Animation, blur, fixedSize, font, foregroundStyle, frame, opacity } from '@expo/ui/swift-ui/modifiers';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ComponentType, type ReactNode } from 'react';
import {
  AccessibilityInfo, ActivityIndicator, Animated, Pressable, ScrollView, StyleSheet, Text, TVFocusGuideView, TVTextScrollView, useTVEventHandler, View,
  type ScrollViewProps, type TVRemoteEvent,
} from 'react-native';
import { useLyrics } from '../../data/queries';
import { useActiveLyricLine, usePlaybackActions, useWordsStarted } from '../../playback';
import {
  blurReachFor, edgeFade, lineLook, lyricCredits, lyricLines, lyricSpans, lyricTiming, sungLineTop, writtenBy, type LineBox, type LyricLine, type LineLook,
} from '../../player/lyrics';
import { lyricsEmptyState } from '../../player/lyricsEmptyState';
import { Icon } from '../../ui';
import { Button, SystemButton } from '../Button';
import { ink } from './ink';

// The TV fork types this wrapper with the ScrollView class rather than its props.
const TextScroll = Animated.createAnimatedComponent(TVTextScrollView as unknown as ComponentType<ScrollViewProps>);

/** Lines fade out over this much of the page at its top and bottom edges, instead of being cut. */
const edge = 150;
/** Extend the scroll view beyond the text so a row's rounded focus platter fits inside it. */
export const lyricInset = 14;
/** The phone's lyrics, scaled for a screen across the room: its 34 pt lines are 44 pt here, so its blur is too. */
const lineSize = 44;
const tvScale = lineSize / 34;
// Pressable forwards its View ref, whose tvOS method is missing from the generated Pressable type.
type LyricRowRef = ComponentRef<typeof Pressable> & { requestTVFocus(): void };

type Interaction = {
  idle?: boolean;
  controls: Animated.Value;
  awake: () => boolean;
  onExitToControls: () => void;
};

type Props = Interaction & {
  track: TrackSummary | undefined;
  live: boolean;
  onFocusableChange?: (focusable: boolean) => void;
  /** How far down the screen the lyrics may go: to the controls while they show, near the bottom once they fade. */
  height: number;
  /** The middle of the cover beside them, in points from the page's top: the sung line is centred on it. */
  middle: number;
};

/**
 * The lyrics beside the cover, drawn as the phone draws them: big bold lines, the one being sung
 * bright and sharp, level with the cover's middle, and lit word by word when the lyrics time
 * their words, the others dim and blurred more the farther they are, moving up as the song goes.
 * Select enters the lyrics. The remote then moves through the lines (all of them readable meanwhile) and Select seeks to one; a
 * few seconds after it rests the lyrics follow the song again. Lines fade out at the page's edges rather than being cut through.
 * Unsynced lyrics are a page the remote scrolls. Without lyrics it says why, in the phone's words.
 */
export const Lyrics = memo(function Lyrics({ track, live, height, middle, onFocusableChange, ...interaction }: Props) {
  const lyrics = useLyrics(track);
  const { lines, synced } = useMemo(() => lyricLines(lyrics.data), [lyrics.data]);
  const credit = lyricCredits(lyrics.data);
  const empty = lines.length ? null : lyricsEmptyState(lyrics, track?.hasLyrics);
  const focusable = lines.length > 0 || Boolean(empty?.retry);
  useEffect(() => onFocusableChange?.(focusable), [focusable, onFocusableChange]);
  return <View style={[styles.page, { height: lines.length ? height : middle * 2 }]}>
    {lines.length
      ? <LyricPage key={track?.id} lines={lines} synced={synced} credit={credit} live={live} middle={middle} {...interaction} />
      : <NoLyrics empty={empty} retry={() => void lyrics.refetch()} />}
  </View>;
});

type PageProps = Interaction & {
  lines: readonly LyricLine[]; credit: string | null; live: boolean; middle: number;
};

/** One stop on the way to the sidebar. Only Select hands focus to the scroll view. */
function LyricPage({ synced, ...props }: PageProps & { synced: boolean }) {
  const [entered, setEntered] = useState(false);
  const active = entered && props.live && !props.idle;
  const inside = useRef(false);
  useEffect(() => {
    if (!active) setEntered(false);
  }, [active]);
  return <>
    <View style={styles.scroll} onFocusCapture={() => { inside.current = true; }}
      onBlurCapture={() => {
        inside.current = false;
        // Moving between lines delivers blur before the next focus.
        requestAnimationFrame(() => { if (!inside.current) setEntered(false); });
      }}>
      {synced ? <SyncedLyrics {...props} active={active} />
        : <PlainLyrics key={String(active)} lines={props.lines} credit={props.credit} active={active} />}
    </View>
    {!active && props.live && !props.idle && <Pressable accessibilityRole="button" accessibilityLabel="Browse lyrics"
      accessibilityHint="Select to scroll. Press Back to return to playback controls."
      tvParallaxProperties={{ enabled: false }} onPress={() => { if (props.awake()) setEntered(true); }}
      style={({ focused }) => [StyleSheet.absoluteFill, styles.reader, focused && styles.readerFocused]} />}
  </>;
}

/** Blur is motion and transparency both, as on the phone: either setting leaves the lines only dimmed. */
function useBlurs(): boolean {
  const [blocked, setBlocked] = useState({ motion: false, transparency: false });
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(motion => { if (live) setBlocked(current => ({ ...current, motion })); }, () => undefined);
    void AccessibilityInfo.isReduceTransparencyEnabled().then(transparency => { if (live) setBlocked(current => ({ ...current, transparency })); }, () => undefined);
    const motion = AccessibilityInfo.addEventListener('reduceMotionChanged', value => setBlocked(current => ({ ...current, motion: value })));
    const transparency = AccessibilityInfo.addEventListener('reduceTransparencyChanged', value => setBlocked(current => ({ ...current, transparency: value })));
    return () => { live = false; motion.remove(); transparency.remove(); };
  }, []);
  return !blocked.motion && !blocked.transparency;
}

/** The page's scroll offset on the native driver, and its height, for the lines' edge fades; `top` is where it starts. */
function useScrollFrame() {
  const scrollY = useRef(new Animated.Value(0)).current;
  const onScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: true }), [scrollY]);
  const [{ top, viewport }, setFrame] = useState({ top: 0, viewport: 0 });
  return {
    scrollY, onScroll, top, viewport,
    onLayout: (event: { nativeEvent: { layout: { y: number; height: number } } }) => {
      const { y, height } = event.nativeEvent.layout;
      setFrame({ top: y, viewport: height });
    },
  };
}

function SyncedLyrics({ lines, credit, live, middle, active, controls, awake, onExitToControls }: PageProps & {
  active: boolean;
}) {
  const alternates = useMemo(() => availableLyricAlternates(lines), [lines]);
  const [shown, setShown] = useState({ translation: true, romanized: false });
  // The page draws again only when the sung line changes; the sung line itself follows its words (`SungText`).
  const sung = useActiveLyricLine(lines, 150, live);
  const { seek } = usePlaybackActions();
  const blurs = useBlurs();
  const frame = useScrollFrame();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const rows = useRef(new Map<number, LyricRowRef>());
  const boxes = useRef<LineBox[]>([]);
  const focused = useRef<number | null>(null);
  const followingFocus = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The line the remote is on while it reads ahead or back; null while the lyrics follow the song.
  const [reading, setReading] = useState<number | null>(null);
  // Bumped when the line to show is laid out, so the page can go to it once it has a place.
  const [placed, setPlaced] = useState(0);
  const reach = blurReachFor(frame.viewport / tvScale);

  const browse = useCallback((index: number) => {
    setReading(index);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setReading(null), lyricTiming.tvResumeFollow);
  }, []);
  const onFocus = useCallback((index: number) => {
    focused.current = index;
    const following = followingFocus.current === index;
    followingFocus.current = null;
    if (!following) browse(index);
  }, [browse]);
  const onBlur = useCallback((index: number) => {
    if (focused.current === index) focused.current = null;
  }, []);
  const resume = useCallback(() => {
    clearTimeout(timer.current);
    setReading(null);
  }, []);
  useEffect(() => {
    if (!active) {
      focused.current = followingFocus.current = null;
      resume();
      return;
    }
    const frame = requestAnimationFrame(() => rows.current.get(targetRef.current)?.requestTVFocus());
    return () => cancelAnimationFrame(frame);
  }, [active, resume]);
  const onSelect = useCallback((index: number) => {
    if (!active || !awake()) return;
    const line = lines[index];
    if (line?.startMs == null) return;
    seek(line.startMs);
    resume();
  }, [active, awake, lines, resume, seek]);

  // UIKit may keep scrolling into the space needed to centre the last line instead of leaving.
  useTVEventHandler(useCallback(({ eventType }: TVRemoteEvent) => {
    if (!live || focused.current === null) return;
    const left = eventType === 'left' || eventType === 'swipeLeft';
    const down = eventType === 'down' || eventType === 'swipeDown';
    if (!left && !(down && focused.current === lines.length - 1)) return;
    onExitToControls();
    resume();
  }, [lines.length, live, onExitToControls, resume]));
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (boxes.current.length > lines.length) boxes.current.length = lines.length;
  }, [lines.length]);

  const target = reading ?? Math.max(0, sung);
  const following = reading === null;
  const targetRef = useRef(target);
  const lastTarget = useRef<number | null>(null);
  targetRef.current = target;
  // The cover's middle from the top of the scroll view, which starts lower under the translation toggles.
  const centre = middle - frame.top;
  const onLineLayout = useCallback((index: number, box: LineBox) => {
    boxes.current[index] = box;
    if (index === targetRef.current) setPlaced(count => count + 1);
  }, []);
  useEffect(() => {
    if (!live) return;
    const box = boxes.current[target];
    if (!box) return;
    const moveFocus = following && focused.current !== null && focused.current !== target;
    // Adjacent lines are already visible. Only snap on first placement or a long jump back to the song.
    const animated = blurs && lastTarget.current !== null && (!moveFocus || Math.abs(target - lastTarget.current) <= 1);
    lastTarget.current = target;
    const y = Math.max(0, box.top - sungLineTop(box.height, 0, centre));
    // An immediate jump can precede the native scroll listener, leaving the visible lines
    // faded out until the next cue (indefinitely while paused or on the last line).
    if (!animated) frame.scrollY.setValue(y);
    scroll.current?.scrollTo({ y, animated });
    if (!moveFocus) return;
    const previous = focused.current;
    const next = requestAnimationFrame(() => {
      if (focused.current !== previous) return;
      followingFocus.current = target;
      try {
        rows.current.get(target)?.requestTVFocus();
      } catch {
        followingFocus.current = null;
      }
    });
    return () => cancelAnimationFrame(next);
  }, [blurs, centre, following, frame.scrollY, live, placed, target]);

  return <>
    {active && alternates.length > 0 && <Animated.View style={[styles.alternates, { opacity: controls }]}>
      {alternates.map(({ field, label }) => <SystemButton key={field} label={label}
        accessibilityLabel={`${label}, ${shown[field] ? 'shown' : 'hidden'}`} selected={shown[field]}
        onPress={() => { if (awake()) setShown(current => ({ ...current, [field]: !current[field] })); }} />)}
    </Animated.View>}
    <Animated.ScrollView scrollEnabled={active} ref={scroll} style={styles.scroll} contentContainerStyle={styles.synced}
      showsVerticalScrollIndicator={false} removeClippedSubviews={false} scrollEventThrottle={16}
      onScroll={frame.onScroll} onLayout={frame.onLayout}>
      {lines.map((line, index) => {
        const look = lineLook(index - sung, { browsing: !following, blur: blurs, reach });
        return <Line active={active} key={index} index={index} line={line} alternate={shownLyricAlternates(line, shown).join('\n')}
          browsing={!following} dim={look.opacity} blurred={look.blur} sung={index === sung} live={live}
          scrollY={frame.scrollY} viewport={frame.viewport}
          rows={rows.current} onLayout={onLineLayout} onFocus={onFocus} onBlur={onBlur} onSelect={onSelect} />;
      })}
      {credit && <Fading scrollY={frame.scrollY} viewport={frame.viewport}>
        <Text style={[styles.credit, { opacity: following ? 0.45 : 0.62 }]}>{writtenBy(credit)}</Text>
      </Fading>}
    </Animated.ScrollView>
  </>;
}

/**
 * Something on a lyrics page, faded at the page's edges as it scrolls (`edgeFade`). It measures
 * itself, so a line that wraps again (a translation shown) fades by its new height.
 */
function Fading({ scrollY, viewport, onPlace, children }: {
  scrollY: Animated.Value; viewport: number; onPlace?: (box: LineBox) => void; children: ReactNode;
}) {
  const [box, setBox] = useState<LineBox | null>(null);
  const fade = useMemo(() => box && viewport ? scrollY.interpolate({ ...edgeFade(box.top, box.height, viewport, edge), extrapolate: 'clamp' }) : 0,
    [box, scrollY, viewport]);
  return <Animated.View style={{ opacity: fade }} onLayout={event => {
    const { y, height } = event.nativeEvent.layout;
    setBox(current => current?.top === y && current.height === height ? current : { top: y, height });
    onPlace?.({ top: y, height });
  }}>{children}</Animated.View>;
}

/** The sung line and the remote's focus are shown independently: a focused line is clear and on a platter. */
const Line = memo(function Line({ active, index, line, alternate, browsing, dim, blurred, sung, live, scrollY, viewport, rows, onLayout, onFocus, onBlur, onSelect }: {
  active: boolean; index: number; line: LyricLine; alternate: string;
  /** The line's look (`lineLook`) as two numbers, so a line whose look holds does not draw again. */
  browsing: boolean; dim: number; blurred: number; sung: boolean; live: boolean;
  scrollY: Animated.Value; viewport: number; rows: Map<number, LyricRowRef>;
  onLayout: (index: number, box: LineBox) => void;
  onFocus: (index: number) => void; onBlur: (index: number) => void; onSelect: (index: number) => void;
}) {
  const [focused, setFocused] = useState(false);
  const shown = browsing && focused ? { opacity: 1, blur: 0 } : { opacity: dim, blur: blurred };
  return <Fading scrollY={scrollY} viewport={viewport} onPlace={box => onLayout(index, box)}>
    <Pressable focusable={active} accessible={active} ref={row => { if (row) rows.set(index, row as LyricRowRef); else rows.delete(index); }}
      accessibilityRole="button" accessibilityLabel={line.text} accessibilityHint="Seek to this line" tvParallaxProperties={{ enabled: false }}
      onFocus={() => { setFocused(true); onFocus(index); }} onBlur={() => { setFocused(false); onBlur(index); }}
      onPress={() => onSelect(index)} style={[styles.lyricRow, browsing && focused && styles.lyricFocused]}>
      {sung && line.words?.length
        ? <SungText text={line.text} words={line.words} live={live} alternate={alternate} look={shown} />
        : <LineText text={line.text} words={line.words} alternate={alternate} look={shown} />}
    </Pressable>
  </Fading>;
});

/** The sung line of lyrics that time their words, lit word by word; only it follows the words. */
function SungText({ text, words, live, alternate, look }: {
  text: string; words: readonly LyricWord[]; live: boolean; alternate: string; look: LineLook;
}) {
  const lit = useWordsStarted(words, live);
  return <LineText text={text} words={words} sung lit={lit} alternate={alternate} look={look} />;
}

/** The words still to come in the sung line: white, dimmed, as on the phone. */
const coming = `${ink.text}73`;

/**
 * One line as SwiftUI text, as the phone's `LyricButton` draws it, so it can blur: dimmed by
 * opacity and blurred in one ease as it comes into song or leaves it. A line timed word by word
 * is always runs (`lyricSpans`), sung or not, so its text never flips between a plain string and
 * runs (which printed lines twice in Expo UI); phonetics and translation stack under it apart.
 */
function LineText({ text, words, sung = false, lit = 0, alternate, look }: {
  text: string; words?: readonly LyricWord[]; sung?: boolean; lit?: number; alternate: string; look: LineLook;
}) {
  const blurred = look.blur * tvScale;
  const spelled = Boolean(sung && words?.length);
  const spans = lyricSpans(text, words, spelled ? lit : null);
  const runs = words?.length
    ? spans.map((span, index) => <SwiftText key={index} modifiers={span.sung ? [] : [foregroundStyle(coming)]}>{span.text}</SwiftText>)
    : text;
  const verticalWrap = fixedSize({ horizontal: false, vertical: true });
  const lookModifiers = [
    frame({ maxWidth: Infinity, alignment: 'leading' as const }),
    blur(blurred), opacity(look.opacity), animation(Animation.easeInOut({ duration: 0.42 }), look.opacity * 100 + blurred),
  ];
  const lineModifiers = [
    font({ size: lineSize, weight: 'heavy' }), foregroundStyle(ink.text), verticalWrap,
    ...(spelled ? [animation(Animation.easeOut({ duration: 0.24 }), lit)] : []),
  ];
  const body = alternate
    ? <VStack alignment="leading" spacing={10} modifiers={lookModifiers}>
      <SwiftText modifiers={lineModifiers}>{runs}</SwiftText>
      <SwiftText modifiers={[font({ size: 34, weight: 'semibold' }), foregroundStyle(ink.muted), verticalWrap]}>{alternate}</SwiftText>
    </VStack>
    : <SwiftText modifiers={[...lineModifiers, ...lookModifiers]}>{runs}</SwiftText>;
  // Disable the hosting controller's overscan insets even as a row crosses the top 60 pt.
  return <Host ignoreSafeArea="all" matchContents={{ vertical: true }} style={styles.host}>{body}</Host>;
}

function PlainLyrics({ lines, credit, active }: { active: boolean; lines: readonly LyricLine[]; credit: string | null }) {
  const frame = useScrollFrame();
  const [focused, setFocused] = useState(false);
  const Reader = active ? TextScroll : Animated.ScrollView;
  return <Reader scrollEnabled={active} hasTVPreferredFocus={active && !focused} style={[styles.scroll, styles.reader, focused && styles.readerFocused]} contentContainerStyle={styles.plain} showsVerticalScrollIndicator
    onFocus={() => setFocused(true)}
    scrollEventThrottle={16} onScroll={frame.onScroll} onLayout={frame.onLayout}>
    {lines.map((line, index) => <Fading key={index} scrollY={frame.scrollY} viewport={frame.viewport}>
      <Text style={styles.plainText}>{line.text}</Text>
    </Fading>)}
    {credit && <Fading scrollY={frame.scrollY} viewport={frame.viewport}>
      <Text style={[styles.credit, { opacity: 0.62 }]}>{writtenBy(credit)}</Text>
    </Fading>}
  </Reader>;
}

/**
 * No lines to show. Loading, none and failed look different: a failed request is not a song
 * without lyrics, and a request waiting for the connection has failed for now, too.
 */
function NoLyrics({ empty, retry }: { empty: ReturnType<typeof lyricsEmptyState>; retry: () => void }) {
  if (!empty) {
    return <View style={styles.empty} accessible accessibilityLabel="Loading lyrics">
      <ActivityIndicator size="large" color={ink.muted} />
    </View>;
  }
  // Up from the playback buttons on the right would otherwise pass the narrow
  // retry button on the left and open the sidebar.
  return <TVFocusGuideView autoFocus={Boolean(empty.retry)} style={styles.empty}>
    <Icon name={empty.icon} size={64} color={ink.muted} />
    <Text style={styles.emptyTitle}>{empty.title}</Text>
    {empty.detail ? <Text style={styles.emptyDetail}>{empty.detail}</Text> : null}
    {empty.retry && <Button label="Try again" icon="arrow.clockwise" onPress={retry} />}
  </TVFocusGuideView>;
}

const styles = StyleSheet.create({
  page: { width: '100%' },
  scroll: { flex: 1 },
  alternates: { paddingHorizontal: lyricInset, flexDirection: 'row', flexWrap: 'wrap', gap: 16, paddingTop: 16, paddingBottom: 12 },
  // Stable insets keep line coordinates unchanged as the controls fade and the viewport expands.
  synced: { gap: 14, paddingHorizontal: lyricInset, paddingTop: 540, paddingBottom: 720 },
  lyricRow: { borderRadius: 18, paddingHorizontal: lyricInset, paddingVertical: 4 },
  lyricFocused: { backgroundColor: ink.selection },
  host: { width: '100%' },
  reader: { borderLeftWidth: 4, borderColor: 'transparent' },
  readerFocused: { borderColor: ink.selection },
  plainText: { fontSize: lineSize, fontWeight: '800', color: ink.text },
  plain: { paddingHorizontal: lyricInset, paddingTop: edge, paddingBottom: edge, gap: 18 },
  credit: { fontSize: 29, fontWeight: '600', color: ink.text, marginTop: 30 },
  empty: { paddingHorizontal: lyricInset, flex: 1, alignItems: 'flex-start', justifyContent: 'center', gap: 20 },
  emptyTitle: { fontSize: 48, fontWeight: '700', color: ink.text },
  emptyDetail: { fontSize: 29, color: ink.muted, maxWidth: 820 },
});
