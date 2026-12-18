import { RNHostView } from '@expo/ui/swift-ui';
import type { Artwork } from '@squirmy/contracts';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { PanResponder, Pressable, StyleSheet, Text, useWindowDimensions, View, type AccessibilityActionEvent, type LayoutChangeEvent } from 'react-native';
import { radii, useColors } from '../theme';
import { Cover, Icon } from '../ui';
import type { MadeCover as Made } from './madeArt';
import { MadeCover } from './MadeCover';

/*
 * The custom mix studio's pictures and the two controls SwiftUI has no shape for, drawn in React
 * Native and hosted in the sheet's form (`CustomMixScreen.ios.tsx`): a made cover, a seed's round
 * bubble, the bar a blend's sources share, and a range with two thumbs. Each sizes itself, so a
 * form row fits it: fixed pictures match their contents, the bar and the ranges take the row's width.
 */

/** A made cover at `size`, as a form row's picture (the studio's live cover, a blueprint's card). */
export function MadeCoverPicture({ made, size, radius = radii.largeCover }: { made: Made; size: number; radius?: number }) {
  return <RNHostView matchContents>
    <View style={{ width: size, height: size }}><MadeCover made={made} size={size} radius={radius} /></View>
  </RNHostView>;
}

/**
 * A seed's picture on the start page: an artist's round photo (an album's or song's cover softly
 * rounded), ringed in the accent with a checkmark once picked. VoiceOver reads the button around it.
 */
export function SeedBubble({ artwork, size, round, picked }: { artwork: Artwork | null | undefined; size: number; round: boolean; picked: boolean }) {
  const colors = useColors();
  const ring = 3;
  const gap = 2;
  const outer = size + (ring + gap) * 2;
  const inner = round ? size / 2 : radii.tile;
  const badge = Math.round(size * 0.34);
  return <RNHostView matchContents>
    <View style={{ width: outer, height: outer }} accessible={false} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <View style={[StyleSheet.absoluteFill, {
        borderRadius: round ? outer / 2 : inner + ring + gap, borderWidth: ring, borderColor: picked ? colors.accent : 'transparent',
      }]} />
      <View style={{ position: 'absolute', left: ring + gap, top: ring + gap }}>
        <Cover artwork={artwork} size={size} radius={inner} icon={round ? 'music.mic' : 'music.note'} />
      </View>
      {picked && <View style={[styles.badge, {
        width: badge, height: badge, borderRadius: badge / 2, backgroundColor: colors.accent, borderColor: colors.background,
      }]}>
        <Icon name="checkmark" size={badge * 0.5} color="#FFFFFF" />
      </View>}
    </View>
  </RNHostView>;
}

/** One source's part of a blend, as the bar draws it. */
export type BlendSegment = { key: string; label: string; percent: number; color: string };

/**
 * How a blend's sources share the mix, as one bar of proportional parts with a handle on each
 * divider: dragging one moves share between the two sources beside it (`adjustBlendDivider`), and
 * VoiceOver adjusts it in steps of 5%. Takes the row's width.
 */
export function BlendBar({ segments, onAdjust }: { segments: readonly BlendSegment[]; onAdjust: (divider: number, delta: number) => void }) {
  const colors = useColors();
  const windowWidth = useWindowDimensions().width;
  // Estimate initial row width before `onLayout` refines it so handles and labels appear on frame 1.
  const [width, setWidth] = useState(() => Math.max(0, windowWidth - 72));
  const [drag, setDrag] = useState<{ divider: number; delta: number } | null>(null);
  useEffect(() => setDrag(null), [segments]);
  const shownSegments = drag ? segments.map((segment, index) => {
    if (index === drag.divider) return { ...segment, percent: segment.percent + drag.delta };
    if (index === drag.divider + 1) return { ...segment, percent: segment.percent - drag.delta };
    return segment;
  }) : segments;
  const height = 40;
  let start = 0;
  const edges = shownSegments.map(segment => {
    const left = start;
    start += segment.percent;
    return left;
  });
  return <RNHostView matchContents={{ vertical: true }}>
    <View style={{ height: height + 16, justifyContent: 'center' }} onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}>
      <View style={[styles.bar, { height, backgroundColor: colors.chip }]} accessible={false} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {shownSegments.map(segment => <View key={segment.key} style={[styles.segment, { width: `${segment.percent}%`, backgroundColor: segment.color }]}>
          {/* A part names its source where it has room, and always says its share. */}
          {width * (segment.percent / 100) >= 30 && <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={styles.segmentText}>
            {width * (segment.percent / 100) >= 96 ? `${segment.label} ${segment.percent}%` : `${segment.percent}%`}
          </Text>}
        </View>)}
      </View>
      {width > 0 && shownSegments.slice(0, -1).map((segment, index) => <BlendHandle key={`${segment.key}:${shownSegments[index + 1]!.key}`}
        x={(edges[index + 1]! / 100) * width} width={width} height={height} left={segment} right={shownSegments[index + 1]!}
        minDelta={-(segments[index]!.percent - 5)} maxDelta={segments[index + 1]!.percent - 5}
        onPreview={delta => setDrag(delta === null ? null : { divider: index, delta })}
        onAdjust={delta => { setDrag(null); onAdjust(index, delta); }} />)}
    </View>
  </RNHostView>;
}

function BlendHandle({ x, width, height, left, right, minDelta, maxDelta, onPreview, onAdjust }: {
  x: number; width: number; height: number; left: BlendSegment; right: BlendSegment;
  minDelta: number; maxDelta: number; onPreview: (delta: number | null) => void; onAdjust: (delta: number) => void;
}) {
  const colors = useColors();
  const pending = useRef(0);
  const latest = useRef({ minDelta, maxDelta, onPreview, onAdjust, span: width });
  latest.current = { minDelta, maxDelta, onPreview, onAdjust, span: width };
  const finish = () => {
    const delta = pending.current;
    pending.current = 0;
    if (delta !== 0) {
      void Haptics.selectionAsync();
      latest.current.onAdjust(delta);
    } else {
      latest.current.onPreview(null);
    }
  };
  const [responder] = useState(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      pending.current = 0;
    },
    onPanResponderMove: (_event, gesture) => {
      const { minDelta: lo, maxDelta: hi, span } = latest.current;
      const raw = Math.round((gesture.dx / Math.max(1, span)) * 100);
      const clamped = Math.max(lo, Math.min(hi, raw));
      if (clamped === pending.current) return;
      pending.current = clamped;
      latest.current.onPreview(clamped);
    },
    onPanResponderRelease: finish,
    onPanResponderTerminate: finish,
  }));
  const onAction = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === 'increment') onAdjust(5);
    if (event.nativeEvent.actionName === 'decrement') onAdjust(-5);
  };
  const hit = 44;
  return <View {...responder.panHandlers} hitSlop={{ top: 8, bottom: 8 }}
    accessible accessibilityRole="adjustable"
    accessibilityLabel={`${left.label} and ${right.label}`}
    accessibilityValue={{ text: `${left.label} ${left.percent}%, ${right.label} ${right.percent}%` }}
    accessibilityHint={`Swipe up or down to give ${left.label} more or less of the mix`}
    accessibilityActions={[{ name: 'increment', label: '+5%' }, { name: 'decrement', label: '-5%' }]}
    onAccessibilityAction={onAction}
    style={[styles.handleArea, { left: x - hit / 2, width: hit, top: 8 - 4, height: height + 8 }]}>
    <View style={[styles.handle, { height: height + 8, backgroundColor: '#FFFFFF', borderColor: colors.stroke }]} />
  </View>;
}

/**
 * A range with two thumbs (energy, tempo, danceability) in display units: its name and what it
 * holds, the reset when set, then the track. Either end left at its limit is no limit (null).
 * Drags show their value as they go and are kept when the finger lifts; VoiceOver adjusts each
 * thumb by `bigStep`.
 */
export function RangeSlider({ label, min, max, step = 1, bigStep, low, high, unit, onChange }: {
  label: string; min: number; max: number; step?: number; bigStep: number; low: number | null; high: number | null;
  /** After the number: "%", " BPM". */
  unit: string;
  onChange: (low: number | null, high: number | null) => void;
}) {
  const colors = useColors();
  const windowWidth = useWindowDimensions().width;
  const [width, setWidth] = useState(() => Math.max(0, windowWidth - 72));
  // The values as drawn: the editor's, or a drag's until it ends.
  const [drag, setDrag] = useState<{ low: number; high: number } | null>(null);
  const lo = drag?.low ?? low ?? min;
  const hi = drag?.high ?? high ?? max;
  const set = low != null || high != null;
  const thumb = 28;
  const track = Math.max(1, width - thumb);
  const toX = (value: number) => ((value - min) / (max - min)) * track;
  const snap = (value: number) => Math.min(max, Math.max(min, Math.round(value / step) * step));
  const commit = (next: { low: number; high: number }) => onChange(next.low <= min ? null : next.low, next.high >= max ? null : next.high);
  const readout = !set && !drag ? 'Any'
    : lo <= min ? `Up to ${hi}${unit}` : hi >= max ? `${lo}${unit} or more` : `${lo}–${hi}${unit}`;

  // Kept in refs so the responders, made once, see the latest values.
  const latest = useRef({ lo, hi, track, commit });
  latest.current = { lo, hi, track, commit };
  const makeResponder = (end: 'low' | 'high') => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      origin.current = { low: latest.current.lo, high: latest.current.hi };
      setDrag(origin.current);
    },
    onPanResponderMove: (_event, gesture) => {
      const from = origin.current;
      const moved = from[end] + (gesture.dx / latest.current.track) * (max - min);
      const value = snap(moved);
      setDrag(end === 'low'
        ? { low: Math.min(value, from.high - step), high: from.high }
        : { low: from.low, high: Math.max(value, from.low + step) });
    },
    onPanResponderRelease: () => finish(),
    onPanResponderTerminate: () => finish(),
  });
  const origin = useRef({ low: lo, high: hi });
  const dragged = useRef<{ low: number; high: number } | null>(null);
  dragged.current = drag;
  const finish = () => {
    const done = dragged.current;
    setDrag(null);
    if (!done) return;
    void Haptics.selectionAsync();
    latest.current.commit(done);
  };
  const [lowResponder] = useState(() => makeResponder('low'));
  const [highResponder] = useState(() => makeResponder('high'));
  // A drag in progress ends if the editor's values change under it (a vibe chip, Reset).
  useEffect(() => setDrag(null), [low, high]);

  const adjust = (end: 'low' | 'high') => (event: AccessibilityActionEvent) => {
    const delta = event.nativeEvent.actionName === 'increment' ? bigStep : event.nativeEvent.actionName === 'decrement' ? -bigStep : 0;
    if (!delta) return;
    if (end === 'low') commit({ low: Math.min(snap(lo + delta), hi - step), high: hi });
    else commit({ low: lo, high: Math.max(snap(hi + delta), lo + step) });
  };
  const thumbStyle = [styles.thumb, { top: (44 - thumb) / 2, width: thumb, height: thumb, borderRadius: thumb / 2, borderColor: colors.stroke }];
  const actions = [{ name: 'increment' as const }, { name: 'decrement' as const }];
  const lowThumb = <View key="low" {...lowResponder.panHandlers} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
    accessible accessibilityRole="adjustable" accessibilityLabel={`${label}, lowest`} accessibilityValue={{ text: lo <= min ? 'No limit' : `${lo}${unit}` }}
    accessibilityActions={actions} onAccessibilityAction={adjust('low')}
    style={[thumbStyle, { left: toX(lo) }]} />;
  const highThumb = <View key="high" {...highResponder.panHandlers} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
    accessible accessibilityRole="adjustable" accessibilityLabel={`${label}, highest`} accessibilityValue={{ text: hi >= max ? 'No limit' : `${hi}${unit}` }}
    accessibilityActions={actions} onAccessibilityAction={adjust('high')}
    style={[thumbStyle, { left: toX(hi) }]} />;
  return <RNHostView matchContents={{ vertical: true }}>
    <View style={styles.range}>
      <View style={styles.rangeHeader}>
        <Text style={[styles.rangeLabel, { color: colors.text }]}>{label}</Text>
        <Text style={[styles.rangeValue, { color: colors.muted }]} accessibilityElementsHidden importantForAccessibility="no">{readout}</Text>
        {set && <Pressable onPress={() => onChange(null, null)} accessibilityRole="button" accessibilityLabel={`Reset ${label}`}
          hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}>
          {({ pressed }) => <Text style={[styles.rangeReset, { color: colors.accent, opacity: pressed ? 0.5 : 1 }]}>Reset</Text>}
        </Pressable>}
      </View>
      <View style={{ height: 44, justifyContent: 'center' }} onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}>
        <View style={[styles.track, { marginHorizontal: thumb / 2, backgroundColor: colors.sliderTrack }]} />
        {width > 0 && <>
          <View style={[styles.fill, { top: 20, left: thumb / 2 + toX(lo), width: Math.max(0, toX(hi) - toX(lo)), backgroundColor: colors.accent }]} />
          {/* Near the top end the low thumb goes over the high one, so whichever can still move is the one under the finger. */}
          {(lo > (min + max) / 2 ? [highThumb, lowThumb] : [lowThumb, highThumb])}
        </>}
      </View>
    </View>
  </RNHostView>;
}

const styles = StyleSheet.create({
  badge: { position: 'absolute', right: 0, bottom: 0, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  bar: { flexDirection: 'row', borderRadius: radii.row, overflow: 'hidden' },
  segment: { height: '100%', justifyContent: 'center', alignItems: 'center', paddingHorizontal: 6 },
  segmentText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  handleArea: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  handle: {
    width: 6, borderRadius: 3, borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000000', shadowOpacity: 0.3, shadowRadius: 3, shadowOffset: { width: 0, height: 1 },
  },
  range: { paddingVertical: 4 },
  rangeHeader: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 8 },
  rangeLabel: { fontSize: 17, flexGrow: 1 },
  rangeValue: { fontSize: 17, fontVariant: ['tabular-nums'] },
  rangeReset: { fontSize: 17 },
  track: { height: 4, borderRadius: 2 },
  fill: { position: 'absolute', height: 4, borderRadius: 2 },
  thumb: {
    position: 'absolute', backgroundColor: '#FFFFFF', borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000000', shadowOpacity: 0.2, shadowRadius: 4, shadowOffset: { width: 0, height: 2 },
  },
});
