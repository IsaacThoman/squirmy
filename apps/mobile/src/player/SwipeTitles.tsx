import { useState, type ReactNode } from 'react';
import {
  StyleSheet, Text, View, type AccessibilityActionEvent, type AccessibilityActionInfo, type LayoutChangeEvent, type StyleProp, type TextStyle,
} from 'react-native';
import Animated from 'react-native-reanimated';
import type { QueueEntry } from '@squirmy/contracts';
import { useTrack } from '../data/library';
import { StripPage, useSkipEntries, useSwipePage, type SkipSwipe } from './SwipeStrip';

export type TitleLine = { key: string; title: string; subtitle: string };

/**
 * VoiceOver's way to do what the swipe does: the bubble's actions rotor offers Next track and
 * Previous track while there is a song that way. Activating the bubble still opens Now Playing.
 */
export function skipActions(swipe: SkipSwipe | undefined, open: (() => void) | undefined, hasPrevious: boolean, hasNext: boolean) {
  const accessibilityActions: AccessibilityActionInfo[] = [
    { name: 'activate' },
    ...(swipe && hasNext ? [{ name: 'next', label: 'Next track' }] : []),
    ...(swipe && hasPrevious ? [{ name: 'previous', label: 'Previous track' }] : []),
  ];
  const onAccessibilityAction = ({ nativeEvent }: AccessibilityActionEvent) => {
    if (nativeEvent.actionName === 'activate') open?.();
    else if (nativeEvent.actionName === 'next') swipe?.skip(1);
    else if (nativeEvent.actionName === 'previous') swipe?.skip(-1);
  };
  return { accessibilityActions, onAccessibilityAction };
}

function useLine(entry: QueueEntry | null): TitleLine | null {
  const track = useTrack(entry?.trackId, entry?.albumId);
  if (!entry) return null;
  return { key: entry.id, title: track?.title ?? '', subtitle: track?.artistCredit ?? '' };
}

export function useSkipNeighbours() {
  const { previous, next } = useSkipEntries();
  return { previous: useLine(previous), next: useLine(next) };
}

/**
 * The bubble's title and subtitle, between the cover and the buttons, with the songs before
 * and after on the pages either side, clipped out of sight until a swipe brings one in. A
 * subtitle the neighbours share (the same artist, or a playback status, which is about the
 * session rather than the song) stays where it is while the titles slide.
 */
export function SwipeTitles({
  swipe, current, previous, next, twoLines, statusShown, titleStyle, subtitleStyle, maxFontSizeMultiplier, onlyInView = false,
  currentTitle, leadingInset = 0,
}: {
  swipe?: SkipSwipe;
  current: TitleLine;
  previous: TitleLine | null;
  next: TitleLine | null;
  twoLines: boolean;
  /** The subtitle is a playback status rather than the song's artist. */
  statusShown: boolean;
  titleStyle: StyleProp<TextStyle>;
  subtitleStyle: StyleProp<TextStyle>;
  maxFontSizeMultiplier?: number;
  /** The iOS marquee runs only on the current page, fading into the space beside the cover. */
  currentTitle?: ReactNode;
  leadingInset?: number;
  /**
   * Draw a neighbour's title only while the strip brings it into view. The iOS accessory changes
   * width as the tab bar minimizes, a frame or two before the strip hears of it, which uncovered
   * the next song's title beside the one playing.
   */
  onlyInView?: boolean;
}) {
  const [width, setWidth] = useState(0);
  const { page, slide } = useSwipePage(swipe, current.key, width, previous !== null, next !== null);
  const neighbours = width > 0 && swipe ? [{ slot: -1, line: previous }, { slot: 1, line: next }] : [];
  const pages = [{ slot: 0, line: current }, ...neighbours].filter((item): item is { slot: number; line: TitleLine } => item.line !== null);
  const fixedSubtitle = twoLines && (statusShown || pages.every(item => item.line.subtitle === current.subtitle));
  const hidden = styles.hidden;
  const lines = (line: TitleLine, subtitleShown: boolean, titleShown = true) => <>
    {titleShown && line === current && currentTitle ? currentTitle
      : <Text numberOfLines={1} maxFontSizeMultiplier={maxFontSizeMultiplier} style={[titleStyle, !titleShown && hidden]}>{line.title || ' '}</Text>}
    {twoLines && <Text numberOfLines={1} maxFontSizeMultiplier={maxFontSizeMultiplier}
      style={[subtitleStyle, !subtitleShown && hidden]}>{line.subtitle || ' '}</Text>}
  </>;

  const inset = { paddingLeft: leadingInset };
  const onLayout = (event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width));

  return <View style={styles.clip} onLayout={onLayout} pointerEvents="none"
    accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    {/* Sizes the strip, and holds a subtitle that stays put. */}
    <View style={[styles.lines, inset]}>{lines(current, fixedSubtitle, false)}</View>
    <Animated.View style={[StyleSheet.absoluteFill, slide]}>
      {pages.map(({ slot, line }) => (
        <StripPage key={page + slot} index={page + slot} swipe={onlyInView && slot !== 0 ? swipe : undefined}
          style={[styles.page, inset, width > 0 ? { left: (page + slot) * width, width } : styles.fill]}>
          {lines(line, !fixedSubtitle)}
        </StripPage>
      ))}
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  clip: { flex: 1, overflow: 'hidden', justifyContent: 'center' },
  lines: { gap: 1 },
  page: { position: 'absolute', top: 0, bottom: 0, justifyContent: 'center', gap: 1 },
  fill: { left: 0, right: 0 },
  hidden: { opacity: 0 },
});
