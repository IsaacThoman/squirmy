import type { QueueEntry } from '@squirmy/contracts';
import { memo, useEffect, useLayoutEffect, useRef } from 'react';
import { Animated, StyleSheet } from 'react-native';
import { useTrack } from '../../data/library';
import { Artwork } from '../Artwork';
import { Focusable } from '../Focusable';
import { Menu } from '../Menu';
import { useTrackMenu } from '../menus';
import { tvRadii } from '../theme';
import { coverGeometry, slideFrom, type Slot } from './model';
import { SongWords } from './SongWords';

/** The system's music app: 524 pt covers 40 pt apart, the one playing centred. */
const { size: coverSize, centreLeft, toSide } = coverGeometry('carousel');
const stride = coverSize + 40;
/** How far the covers settle while the controls are away. */
const settleBy = 40;
/** Focus lifts a cover toward the viewer; its words step down out of the way. */
const wordsShift = 16;

type Props = {
  slots: readonly Slot[];
  /** 0 for the carousel, 1 with a panel open: the neighbours fade and the cover moves aside. */
  aside: Animated.Value;
  /** 1 while the controls are away: the covers settle lower. */
  settled: Animated.Value;
  panelOpen: boolean;
  /** Whether the remote's press counts, or only wakes the faded controls. */
  awake: () => boolean;
  onSelect: (slot: Slot) => void;
};

/**
 * The covers around the song playing: the last ones played to the left, what comes next to the
 * right, each with its title and artist under it. When the song changes the strip slides along
 * to the new one, as the system's music app's does. The song before, the one playing and the
 * next can be focused: selecting one plays it (the one playing plays and pauses), and holding
 * the click opens its menu.
 */
export const Carousel = memo(function Carousel({ slots, aside, settled, panelOpen, awake, onSelect }: Props) {
  const slide = useRef(new Animated.Value(0)).current;
  const appear = useRef(new Animated.Value(1)).current;
  const previous = useRef<readonly Slot[]>(slots);
  const currentId = slots.find(slot => slot.offset === 0)?.entry.id;

  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = slots;
    const wasCurrent = before.find(slot => slot.offset === 0)?.entry.id;
    if (!currentId || wasCurrent === currentId) return;
    const from = slideFrom(before, currentId);
    if (from) {
      // The covers are keyed by entry, so each is drawn at its new place: start the strip where they were.
      slide.setValue(from * stride);
      Animated.spring(slide, { toValue: 0, speed: 10, bounciness: 0, useNativeDriver: true }).start();
    } else {
      appear.setValue(0);
      Animated.timing(appear, { toValue: 1, duration: 450, useNativeDriver: true }).start();
    }
  }, [appear, currentId, slide, slots]);

  const shift = Animated.add(slide, aside.interpolate({ inputRange: [0, 1], outputRange: [0, toSide] }));
  const neighbours = aside.interpolate({ inputRange: [0, 0.6], outputRange: [1, 0], extrapolate: 'clamp' });
  const lower = settled.interpolate({ inputRange: [0, 1], outputRange: [0, settleBy] });
  return <Animated.View style={[styles.strip, { opacity: appear, transform: [{ translateX: shift }, { translateY: lower }] }]}>
    {slots.map(slot => <Animated.View key={slot.entry.id}
      style={[styles.slot, { left: centreLeft + slot.offset * stride }, slot.offset !== 0 && { opacity: neighbours }]}>
      <Cover entry={slot.entry} offset={slot.offset} focusable={!panelOpen && Math.abs(slot.offset) <= 1} awake={awake} onSelect={onSelect} />
    </Animated.View>)}
  </Animated.View>;
});

const Cover = memo(function Cover({ entry, offset, focusable, awake, onSelect }: {
  entry: QueueEntry;
  offset: number;
  focusable: boolean;
  awake: () => boolean;
  onSelect: (slot: Slot) => void;
}) {
  const track = useTrack(entry.trackId, entry.albumId);
  const menu = useTrackMenu(track);
  const shift = useRef(new Animated.Value(0)).current;
  useEffect(() => () => shift.stopAnimation(), [shift]);
  const current = offset === 0;
  const title = track?.title ?? '';
  const label = [current ? 'Now playing' : offset < 0 ? 'Previous' : 'Next', title, track?.artistCredit].filter(Boolean).join(', ');
  return <Menu actions={menu.actions} onAction={menu.onAction} title={title}>
    <Focusable
      accessibilityLabel={label}
      focusable={focusable}
      onPress={() => { if (awake()) onSelect({ entry, offset }); }}
      scale={1}
      shadow={false}
      onFocusChange={focused => Animated.spring(shift, { toValue: focused ? wordsShift : 0, speed: 18, bounciness: 2, useNativeDriver: true }).start()}
      style={styles.cover}
    >
      <Artwork artwork={track?.album?.artwork} size={coverSize} radius={tvRadii.playerCover} dim={entry.state === 'failed'} />
      {/* The covers at the edges are cut off by the screen; their words would be too. */}
      {Math.abs(offset) <= 1 && <Animated.View style={[styles.words, { transform: [{ translateY: shift }] }]}>
        <SongWords track={track} current={current} />
      </Animated.View>}
    </Focusable>
  </Menu>;
});

const styles = StyleSheet.create({
  strip: { position: 'absolute', left: 0, top: 170, width: 1920, height: 640 },
  slot: { position: 'absolute', top: 0, width: coverSize },
  cover: { width: coverSize },
  words: { marginTop: 16, paddingHorizontal: 12 },
});
