import { availableLyricAlternates, shownLyricAlternates } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ComponentType } from 'react';
import { ActivityIndicator, Animated, Pressable, ScrollView, StyleSheet, Text, TVTextScrollView, View, type ScrollViewProps } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { loadFailure } from '../../data/errors';
import { useLyrics } from '../../data/queries';
import { usePlaybackActions, usePositionEvery } from '../../playback';
import { activeLine, lyricCredits, lyricLines, type LyricLine } from '../../player/lyrics';
import { Icon } from '../../ui';
import { Button } from '../Button';
import { colors } from '../theme';

// The TV fork types this wrapper with the ScrollView class rather than its props.
const TextScroll = TVTextScrollView as unknown as ComponentType<ScrollViewProps>;

/** The sung line sits this far down the panel, with the ones coming up under it. */
const leadIn = 220;
const resumeAfterMs = 4500;
// Pressable forwards its View ref, whose tvOS method is missing from the generated Pressable type.
type LyricRowRef = ComponentRef<typeof Pressable> & { requestTVFocus(): void };

/**
 * The lyrics beside the cover, as the system's music app shows them on the TV: big bold lines,
 * the one being sung bright and the rest dim, moving up as the song goes. Unsynced lyrics are
 * a page the remote scrolls. Without lyrics it says why, in the phone's words.
 */
export const Lyrics = memo(function Lyrics({ track, live }: { track: TrackSummary | undefined; live: boolean }) {
  const lyrics = useLyrics(track);
  const { lines, synced } = useMemo(() => lyricLines(lyrics.data), [lyrics.data]);
  const credit = lyricCredits(lyrics.data);
  if (lines.length) {
    return synced ? <SyncedLyrics key={track?.id} lines={lines} credit={credit} live={live} /> : <PlainLyrics lines={lines} credit={credit} />;
  }
  return <NoLyrics lyrics={lyrics} />;
});

function SyncedLyrics({ lines, credit, live }: { lines: readonly LyricLine[]; credit: string | null; live: boolean }) {
  const alternates = useMemo(() => availableLyricAlternates(lines), [lines]);
  const [shown, setShown] = useState({ translation: true, romanized: false });
  const position = usePositionEvery(200, live);
  const active = activeLine(lines, position);
  const { seek } = usePlaybackActions();
  const reduceMotion = useReducedMotion();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const rows = useRef(new Map<number, LyricRowRef>());
  const tops = useRef<number[]>([]);
  const focused = useRef<number | null>(null);
  const followingFocus = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [reading, setReading] = useState<number | null>(null);
  const [laidOut, setLaidOut] = useState(0);

  const browse = useCallback((index: number) => {
    setReading(index);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setReading(null), resumeAfterMs);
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
  const target = reading ?? Math.max(0, active);
  const following = reading === null;
  useEffect(() => {
    if (!live || !laidOut) return;
    const top = tops.current[target];
    if (top === undefined) return;
    const moveFocus = following && focused.current !== null && focused.current !== target;
    // Put the sung line on screen before giving focus back to it, so the remote can
    // still move to adjacent lines and Select never acts on a line that has scrolled away.
    scroll.current?.scrollTo({ y: Math.max(0, top - leadIn), animated: !reduceMotion && !moveFocus });
    if (!moveFocus) return;
    const previous = focused.current;
    const frame = requestAnimationFrame(() => {
      if (focused.current !== previous) return;
      followingFocus.current = target;
      rows.current.get(target)?.requestTVFocus();
    });
    return () => cancelAnimationFrame(frame);
  }, [following, laidOut, live, reduceMotion, target]);

  return <View style={styles.panel}>
    {alternates.length > 0 && <View style={styles.alternates}>
      {alternates.map(({ field, label }) => <Button key={field} label={label}
        accessibilityLabel={`${label}, ${shown[field] ? 'shown' : 'hidden'}`} active={shown[field]}
        onPress={() => setShown(current => ({ ...current, [field]: !current[field] }))} />)}
    </View>}
    <ScrollView ref={scroll} style={styles.panel} contentContainerStyle={styles.synced}
      showsVerticalScrollIndicator={false} removeClippedSubviews={false}
      onContentSizeChange={() => setLaidOut(count => count + 1)}>
      {lines.map((line, index) => <Line key={index} index={index} text={line.text} alternate={shownLyricAlternates(line, shown).join('\n')} look={lookOf(index - active)}
        reduceMotion={reduceMotion} rows={rows.current} tops={tops.current} onFocus={onFocus} onBlur={onBlur} onSelect={onSelect} />)}
      {credit && <Text style={styles.credit}>{`Written by ${credit}`}</Text>}
    </ScrollView>
  </View>;
}

/**
 * How bright a line is `distance` lines from the sung one: the sung line full, the next two
 * readable, those after fading out toward the controls, and the ones already sung faint as they
 * scroll away, as the system's lyrics do.
 */
function lookOf(distance: number): number {
  if (distance === 0) return 1;
  if (distance < 0) return 0.18;
  return distance <= 2 ? 0.34 : 0.14;
}

/** The sung line and the remote's focus are highlighted independently. */
const Line = memo(function Line({ index, text, alternate, look, reduceMotion, rows, tops, onFocus, onBlur, onSelect }: {
  index: number; text: string; alternate: string; look: number; reduceMotion: boolean;
  rows: Map<number, LyricRowRef>; tops: number[];
  onFocus: (index: number) => void; onBlur: (index: number) => void; onSelect: (index: number) => void;
}) {
  const [focused, setFocused] = useState(false);
  const opacity = useRef(new Animated.Value(look)).current;
  useEffect(() => {
    const value = focused ? 1 : look;
    if (reduceMotion) return opacity.setValue(value);
    const animation = Animated.timing(opacity, { toValue: value, duration: 350, useNativeDriver: true, isInteraction: false });
    animation.start();
    return () => animation.stop();
  }, [focused, look, opacity, reduceMotion]);
  return <Pressable ref={row => { if (row) rows.set(index, row as LyricRowRef); else rows.delete(index); }}
    accessibilityRole="button" accessibilityHint="Seek to this line" tvParallaxProperties={{ enabled: false }}
    onLayout={event => { tops[index] = event.nativeEvent.layout.y; }}
    onFocus={() => { setFocused(true); onFocus(index); }} onBlur={() => { setFocused(false); onBlur(index); }}
    onPress={() => onSelect(index)} style={[styles.lyricRow, focused && styles.lyricFocused]}>
    <Animated.Text style={[styles.line, { opacity }]}>{text}</Animated.Text>
    {alternate ? <Animated.Text style={[styles.alternate, { opacity }]}>{alternate}</Animated.Text> : null}
  </Pressable>;
});

function PlainLyrics({ lines, credit }: { lines: readonly LyricLine[]; credit: string | null }) {
  return <TextScroll style={styles.panel} contentContainerStyle={styles.plain} showsVerticalScrollIndicator={false}>
    {lines.map((line, index) => <Text key={index} style={styles.plainLine}>{line.text}</Text>)}
    {credit && <Text style={styles.credit}>{`Written by ${credit}`}</Text>}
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
      <ActivityIndicator size="large" color={colors.secondary} />
    </View>;
  }
  const empty: { icon: string; title: string; detail?: string; retry?: boolean } = lyrics.data?.instrumental
    ? { icon: 'music.note', title: 'Instrumental' }
    : failure ? { icon: failure.connection ? 'wifi.exclamationmark' : 'exclamationmark.circle', title: 'Couldn’t load lyrics',
      detail: failure.description, retry: failure.retry }
      : { icon: 'quote.bubble', title: 'No lyrics available' };
  return <View style={styles.empty}>
    <Icon name={empty.icon} size={64} color={colors.secondary} />
    <Text style={styles.emptyTitle}>{empty.title}</Text>
    {empty.detail ? <Text style={styles.emptyDetail}>{empty.detail}</Text> : null}
    {empty.retry && <Button label="Try again" icon="arrow.clockwise" onPress={() => void lyrics.refetch()} />}
  </View>;
}

const styles = StyleSheet.create({
  panel: { flex: 1, overflow: 'hidden' },
  alternates: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, padding: 12 },
  alternate: { fontSize: 32, lineHeight: 42, fontWeight: '600', color: colors.secondary },
  synced: { paddingTop: leadIn, paddingBottom: 900, gap: 34 },
  lyricRow: { borderRadius: 18, paddingHorizontal: 14, marginHorizontal: -14 },
  lyricFocused: { backgroundColor: colors.platter },
  line: { fontSize: 62, lineHeight: 74, fontWeight: '800', color: colors.text, letterSpacing: -0.6 },
  plain: { paddingVertical: 20, gap: 18 },
  plainLine: { fontSize: 44, lineHeight: 56, fontWeight: '700', color: colors.text },
  credit: { fontSize: 27, fontWeight: '500', color: colors.secondary, marginTop: 30 },
  empty: { flex: 1, alignItems: 'flex-start', justifyContent: 'center', gap: 20 },
  emptyTitle: { fontSize: 48, fontWeight: '700', color: colors.text },
  emptyDetail: { fontSize: 29, color: colors.secondary, maxWidth: 820 },
});
