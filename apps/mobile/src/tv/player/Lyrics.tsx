import { availableLyricAlternates, shownLyricAlternates } from '@squirmy/client-core';
import type { LyricWord, TrackSummary } from '@squirmy/contracts';
import { Host, Text as SwiftText } from '@expo/ui/swift-ui';
import { animation, Animation, blur, font, foregroundStyle, frame, opacity } from '@expo/ui/swift-ui/modifiers';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ComponentType, type ReactNode } from 'react';
import {
  AccessibilityInfo, ActivityIndicator, Animated, Pressable, ScrollView, StyleSheet, Text, TVTextScrollView, View, type ScrollViewProps,
} from 'react-native';
import { loadFailure } from '../../data/errors';
import { useLyrics } from '../../data/queries';
import { useActiveLyricLine, usePlaybackActions, useWordsStarted } from '../../playback';
import {
  blurReachFor, edgeFade, lineLook, lyricCredits, lyricLines, lyricTiming, writtenBy, type LyricLine, type LineLook,
} from '../../player/lyrics';
import { Icon } from '../../ui';
import { Button } from '../Button';
import { ink } from './ink';

// The TV fork types this wrapper with the ScrollView class rather than its props.
const TextScroll = Animated.createAnimatedComponent(TVTextScrollView as unknown as ComponentType<ScrollViewProps>);

/** The sung line's top sits this far down the page, with the line before it fading out above. */
const anchor = 250;
/** Lines fade out over this much of the page at its top and bottom edges, instead of being cut. */
const edge = 150;
/** The phone's lyrics, scaled for a screen across the room: its 34 pt lines are 62 pt here, so its blur is too. */
const tvScale = 62 / 34;
const lineSize = 62;
// Pressable forwards its View ref, whose tvOS method is missing from the generated Pressable type.
type LyricRowRef = ComponentRef<typeof Pressable> & { requestTVFocus(): void };

type Props = {
  track: TrackSummary | undefined;
  live: boolean;
  /** How far down the screen the lyrics may go: to the controls while they show, near the bottom once they fade. */
  height: number;
};

/**
 * The lyrics beside the cover, drawn as the phone draws them: big bold lines, the one being sung
 * bright and sharp and lit word by word when the lyrics time their words, the others dim and
 * blurred more the farther they are, moving up as the song goes. The remote moves through the
 * lines (all of them readable meanwhile) and Select seeks to one; a few seconds after it rests the
 * lyrics follow the song again. Lines fade out at the page's edges rather than being cut through.
 * Unsynced lyrics are a page the remote scrolls. Without lyrics it says why, in the phone's words.
 */
export const Lyrics = memo(function Lyrics({ track, live, height }: Props) {
  const lyrics = useLyrics(track);
  const { lines, synced } = useMemo(() => lyricLines(lyrics.data), [lyrics.data]);
  const credit = lyricCredits(lyrics.data);
  return <View style={[styles.page, { height }]}>
    {lines.length
      ? synced ? <SyncedLyrics key={track?.id} lines={lines} credit={credit} live={live} /> : <PlainLyrics key={track?.id} lines={lines} credit={credit} />
      : <NoLyrics lyrics={lyrics} />}
  </View>;
});

/** Blur is motion and transparency both, as on the phone: either setting leaves the lines only dimmed. */
function useBlurs(): boolean {
  const [blocked, setBlocked] = useState({ motion: false, transparency: false });
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(motion => { if (live) setBlocked(current => ({ ...current, motion })); });
    void AccessibilityInfo.isReduceTransparencyEnabled().then(transparency => { if (live) setBlocked(current => ({ ...current, transparency })); });
    const motion = AccessibilityInfo.addEventListener('reduceMotionChanged', value => setBlocked(current => ({ ...current, motion: value })));
    const transparency = AccessibilityInfo.addEventListener('reduceTransparencyChanged', value => setBlocked(current => ({ ...current, transparency: value })));
    return () => { live = false; motion.remove(); transparency.remove(); };
  }, []);
  return !blocked.motion && !blocked.transparency;
}

/** The page's scroll offset on the native driver, and its height, for the lines' edge fades. */
function useScrollFrame() {
  const scrollY = useRef(new Animated.Value(0)).current;
  const onScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: true }), [scrollY]);
  const [viewport, setViewport] = useState(0);
  return { scrollY, onScroll, viewport, onLayout: (event: { nativeEvent: { layout: { height: number } } }) => setViewport(event.nativeEvent.layout.height) };
}

function SyncedLyrics({ lines, credit, live }: { lines: readonly LyricLine[]; credit: string | null; live: boolean }) {
  const alternates = useMemo(() => availableLyricAlternates(lines), [lines]);
  const [shown, setShown] = useState({ translation: true, romanized: false });
  // The page draws again only when the sung line changes; the sung line itself follows its words (`SungText`).
  const sung = useActiveLyricLine(lines, 150, live);
  const { seek } = usePlaybackActions();
  const blurs = useBlurs();
  const frame = useScrollFrame();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const rows = useRef(new Map<number, LyricRowRef>());
  const tops = useRef<number[]>([]);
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
  const onSelect = useCallback((index: number) => {
    const line = lines[index];
    if (line?.startMs == null) return;
    browse(index);
    seek(line.startMs);
  }, [browse, lines, seek]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const target = reading ?? Math.max(0, sung);
  const following = reading === null;
  const targetRef = useRef(target);
  targetRef.current = target;
  const onLineLayout = useCallback((index: number, top: number) => {
    tops.current[index] = top;
    if (index === targetRef.current) setPlaced(count => count + 1);
  }, []);
  useEffect(() => {
    if (!live) return;
    const top = tops.current[target];
    if (top === undefined) return;
    const moveFocus = following && focused.current !== null && focused.current !== target;
    // Put the sung line in place before giving focus back to it, so the remote can still move to
    // the lines beside it and Select never acts on a line that has scrolled away.
    scroll.current?.scrollTo({ y: Math.max(0, top - anchor), animated: blurs && !moveFocus });
    if (!moveFocus) return;
    const previous = focused.current;
    const next = requestAnimationFrame(() => {
      if (focused.current !== previous) return;
      followingFocus.current = target;
      rows.current.get(target)?.requestTVFocus();
    });
    return () => cancelAnimationFrame(next);
  }, [blurs, following, live, placed, target]);

  return <>
    {alternates.length > 0 && <View style={styles.alternates}>
      {alternates.map(({ field, label }) => <Button key={field} label={label}
        accessibilityLabel={`${label}, ${shown[field] ? 'shown' : 'hidden'}`} active={shown[field]}
        onPress={() => setShown(current => ({ ...current, [field]: !current[field] }))} />)}
    </View>}
    <Animated.ScrollView ref={scroll} style={styles.scroll} contentContainerStyle={[styles.synced, { paddingBottom: Math.max(frame.viewport, 600) }]}
      showsVerticalScrollIndicator={false} removeClippedSubviews={false} scrollEventThrottle={16}
      onScroll={frame.onScroll} onLayout={frame.onLayout}>
      {lines.map((line, index) => {
        const look = lineLook(index - sung, { browsing: !following, blur: blurs, reach });
        return <Line key={index} index={index} line={line} alternate={shownLyricAlternates(line, shown).join('\n')}
          dim={look.opacity} blurred={look.blur} sung={index === sung}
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
function Fading({ scrollY, viewport, onTop, children }: {
  scrollY: Animated.Value; viewport: number; onTop?: (top: number) => void; children: ReactNode;
}) {
  const [box, setBox] = useState<{ top: number; height: number } | null>(null);
  const fade = useMemo(() => box && viewport ? scrollY.interpolate({ ...edgeFade(box.top, box.height, viewport, edge), extrapolate: 'clamp' }) : 0,
    [box, scrollY, viewport]);
  return <Animated.View style={{ opacity: fade }} onLayout={event => {
    const { y, height } = event.nativeEvent.layout;
    setBox(current => current?.top === y && current.height === height ? current : { top: y, height });
    onTop?.(y);
  }}>{children}</Animated.View>;
}

/** The sung line and the remote's focus are shown independently: a focused line is clear and on a platter. */
const Line = memo(function Line({ index, line, alternate, dim, blurred, sung, scrollY, viewport, rows, onLayout, onFocus, onBlur, onSelect }: {
  index: number; line: LyricLine; alternate: string;
  /** The line's look (`lineLook`) as two numbers, so a line whose look holds does not draw again. */
  dim: number; blurred: number; sung: boolean;
  scrollY: Animated.Value; viewport: number; rows: Map<number, LyricRowRef>;
  onLayout: (index: number, top: number) => void;
  onFocus: (index: number) => void; onBlur: (index: number) => void; onSelect: (index: number) => void;
}) {
  const [focused, setFocused] = useState(false);
  const shown = focused ? { opacity: 1, blur: 0 } : { opacity: dim, blur: blurred };
  return <Fading scrollY={scrollY} viewport={viewport} onTop={top => onLayout(index, top)}>
    <Pressable ref={row => { if (row) rows.set(index, row as LyricRowRef); else rows.delete(index); }}
      accessibilityRole="button" accessibilityLabel={line.text} accessibilityHint="Seek to this line" tvParallaxProperties={{ enabled: false }}
      onFocus={() => { setFocused(true); onFocus(index); }} onBlur={() => { setFocused(false); onBlur(index); }}
      onPress={() => onSelect(index)} style={[styles.lyricRow, focused && styles.lyricFocused]}>
      {sung && line.words?.length
        ? <SungText text={line.text} words={line.words} alternate={alternate} look={shown} />
        : <LineText text={line.text} alternate={alternate} look={shown} />}
    </Pressable>
  </Fading>;
});

/** The sung line of lyrics that time their words, lit word by word; only it follows the words. */
function SungText({ text, words, alternate, look }: { text: string; words: readonly LyricWord[]; alternate: string; look: LineLook }) {
  const lit = useWordsStarted(words, true);
  return <LineText text={text} words={words} lit={lit} alternate={alternate} look={look} />;
}

/** The words still to come in the sung line: white, dimmed, as on the phone. */
const coming = `${ink.text}73`;

/**
 * One line as SwiftUI text, as the phone's `LyricButton` draws it, so it can blur: dimmed by
 * opacity and blurred in one ease as it comes into song or leaves it. A line that times its words
 * is one text of a span each, so it wraps the same as it lights.
 */
function LineText({ text, words, lit = 0, alternate, look }: {
  text: string; words?: readonly LyricWord[]; lit?: number; alternate: string; look: LineLook;
}) {
  const blurred = look.blur * tvScale;
  const spans = words?.length ? words.map((word, index) => <SwiftText key={index} modifiers={[foregroundStyle(index < lit ? ink.text : coming)]}>{word.text}</SwiftText>) : null;
  const second = alternate ? [<SwiftText key="alternate" modifiers={[font({ size: 34, weight: 'semibold' }), foregroundStyle(ink.muted)]}>{`\n${alternate}`}</SwiftText>] : [];
  return <Host matchContents={{ vertical: true }} style={styles.host}>
    <SwiftText modifiers={[
      font({ size: lineSize, weight: 'heavy' }), foregroundStyle(ink.text), frame({ maxWidth: Infinity, alignment: 'leading' }),
      blur(blurred), opacity(look.opacity), animation(Animation.easeInOut({ duration: 0.42 }), look.opacity * 100 + blurred),
      ...(spans ? [animation(Animation.easeOut({ duration: 0.24 }), lit)] : []),
    ]}>{spans || second.length ? [...(spans ?? [<SwiftText key="line">{text}</SwiftText>]), ...second] : text}</SwiftText>
  </Host>;
}

/** Plain lyrics have no sung line: all of them bright and sharp, as on the phone. */
const bright: LineLook = { opacity: 1, blur: 0 };

function PlainLyrics({ lines, credit }: { lines: readonly LyricLine[]; credit: string | null }) {
  const frame = useScrollFrame();
  return <TextScroll style={styles.scroll} contentContainerStyle={styles.plain} showsVerticalScrollIndicator={false}
    scrollEventThrottle={16} onScroll={frame.onScroll} onLayout={frame.onLayout}>
    {lines.map((line, index) => <Fading key={index} scrollY={frame.scrollY} viewport={frame.viewport}>
      <LineText text={line.text} alternate="" look={bright} />
    </Fading>)}
    {credit && <Fading scrollY={frame.scrollY} viewport={frame.viewport}>
      <Text style={[styles.credit, { opacity: 0.62 }]}>{writtenBy(credit)}</Text>
    </Fading>}
  </TextScroll>;
}

/**
 * No lines to show. Loading, none and failed look different: a failed request is not a song
 * without lyrics, and a request waiting for the connection has failed for now, too.
 */
function NoLyrics({ lyrics }: { lyrics: ReturnType<typeof useLyrics> }) {
  const failure = lyrics.isError || (lyrics.isPending && lyrics.fetchStatus === 'paused') ? loadFailure(lyrics.error) : null;
  if (!lyrics.data?.instrumental && !failure && lyrics.isLoading) {
    return <View style={styles.empty} accessible accessibilityLabel="Loading lyrics">
      <ActivityIndicator size="large" color={ink.muted} />
    </View>;
  }
  const empty: { icon: string; title: string; detail?: string; retry?: boolean } = lyrics.data?.instrumental
    ? { icon: 'music.note', title: 'Instrumental' }
    : failure ? { icon: failure.connection ? 'wifi.exclamationmark' : 'exclamationmark.circle', title: 'Couldn’t load lyrics',
      detail: failure.description, retry: failure.retry }
      : { icon: 'quote.bubble', title: 'No lyrics available' };
  return <View style={styles.empty}>
    <Icon name={empty.icon} size={64} color={ink.muted} />
    <Text style={styles.emptyTitle}>{empty.title}</Text>
    {empty.detail ? <Text style={styles.emptyDetail}>{empty.detail}</Text> : null}
    {empty.retry && <Button label="Try again" icon="arrow.clockwise" onPress={() => void lyrics.refetch()} />}
  </View>;
}

const styles = StyleSheet.create({
  page: { width: '100%' },
  scroll: { flex: 1 },
  alternates: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, paddingTop: 60, paddingBottom: 12 },
  synced: { paddingTop: anchor, gap: 34 },
  lyricRow: { borderRadius: 18, paddingHorizontal: 14, paddingVertical: 4, marginHorizontal: -14 },
  lyricFocused: { backgroundColor: ink.selection },
  host: { width: '100%' },
  plain: { paddingTop: edge, paddingBottom: edge, gap: 34 },
  credit: { fontSize: 29, fontWeight: '600', color: ink.text, marginTop: 30 },
  empty: { flex: 1, alignItems: 'flex-start', justifyContent: 'center', gap: 20 },
  emptyTitle: { fontSize: 48, fontWeight: '700', color: ink.text },
  emptyDetail: { fontSize: 29, color: ink.muted, maxWidth: 820 },
});
