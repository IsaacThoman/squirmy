import type { QueueEntry, TrackSummary } from '@squirmy/contracts';
import { useIsFocused } from 'expo-router';
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type Ref } from 'react';
import { ActivityIndicator, Alert, Animated, Pressable, StyleSheet, Text, useTVEventHandler, View, type TVRemoteEvent } from 'react-native';
import { useTrack } from '../../data/library';
import { useCanPlay } from '../../downloads/DownloadsProvider';
import { useAddedBy, useIsPlaying, useLoading, usePlaybackActions } from '../../playback';
import { queuedEntryActions, queuedEntryCommand } from '../../player/session';
import { Artwork } from '../Artwork';
import { Focusable } from '../Focusable';
import { Menu, type MenuAction } from '../Menu';
import { useTrackMenu } from '../menus';
import { type } from '../theme';
import { ink } from './ink';
import {
  browsedOffset, canFocusCover, carouselReturnMs, carouselWindow, queuePlace, slideFrom, type Panel, type Slot,
} from './model';

/** The system's music app: 524 pt covers 40 pt apart, the one playing centred. */
export const coverSize = 524;
const stride = coverSize + 40;
const centreLeft = (1920 - coverSize) / 2;
/** With the lyrics shown the cover playing moves to the left, beside them. */
export const sideLeft = 148;
const toSide = sideLeft - centreLeft;
/** How far the covers settle while the controls are away. */
const settleBy = 40;
/** Focus lifts a cover toward the viewer; its words step down out of the way. */
const wordsShift = 16;
/** After a press down, focus not on a cover within this long has left the carousel for the controls. */
const leaveMs = 250;

export type CoverRef = ComponentRef<typeof Pressable> & { requestTVFocus(): void };

type Props = {
  slots: readonly Slot[];
  /** How many of the songs ahead are in the queue, and how many autoplay suggestions follow them. */
  queued: number;
  suggested: number;
  view: Panel;
  /** 1 with the queue shown: the covers beside the one playing are there. */
  spread: Animated.Value;
  /** 1 with the lyrics shown: the cover playing moves aside. */
  aside: Animated.Value;
  /** 1 while the controls are away: the covers settle lower. */
  settled: Animated.Value;
  /** Whether the remote's press counts, or only wakes the faded controls. */
  awake: () => boolean;
  onSelect: (slot: Slot, track: TrackSummary | undefined) => void;
  /** The cover of the song playing, for the focus guide that leads up to it. */
  onCurrentCover?: (cover: CoverRef | null) => void;
};

/**
 * The covers of Now Playing. With the queue shown: what was played to the left, what comes next to
 * the right, each with its title and artist under it, and the strip slides along when the song
 * changes, as the system's music app's does. Without it, the cover playing stays alone in the
 * middle (or beside the lyrics), and a new song fades in.
 *
 * Focus moves along the whole history and queue: the strip scrolls to keep the focused cover in
 * the middle, and only the covers near it are drawn. Selecting one plays it (the one playing
 * plays and pauses), and holding the click opens its menu, which moves a queued song. When focus
 * leaves the covers, or rests for `carouselReturnMs`, the strip goes back to the song playing.
 */
export const Carousel = memo(function Carousel(
  { slots, queued, suggested, view, spread, aside, settled, awake, onSelect, onCurrentCover }: Props,
) {
  const slide = useRef(new Animated.Value(0)).current;
  const scroll = useRef(new Animated.Value(0)).current;
  const appear = useRef(new Animated.Value(1)).current;
  const previous = useRef<readonly Slot[]>(slots);
  const currentId = slots.find(slot => slot.offset === 0)?.entry.id;
  const currentCover = useRef<CoverRef | null>(null);
  const setCurrentCover = useCallback((cover: CoverRef | null) => {
    currentCover.current = cover;
    onCurrentCover?.(cover);
  }, [onCurrentCover]);
  const shownView = useRef(view);
  shownView.current = view;

  // The entry of the cover focus is on, which is in the middle of the screen; null for the song playing.
  const [browsed, setBrowsed] = useState<string | null>(null);
  const centre = browsedOffset(slots, browsed);
  const focusedId = useRef<string | null>(null);
  const playingId = useRef(currentId);
  playingId.current = currentId;
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const returning = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refocus = useRef(false);
  const blurredAt = useRef(0);

  // Resting on another song, the strip goes back to the one playing after a while, and focus with
  // it once its cover can take focus again. A cover's menu takes focus while it is open, which
  // stops the count; focus coming back starts it again.
  const onCoverFocus = useCallback((entryId: string, focused: boolean) => {
    clearTimeout(returning.current);
    if (!focused) {
      if (focusedId.current === entryId) focusedId.current = null;
      blurredAt.current = Date.now();
      return;
    }
    focusedId.current = entryId;
    const playing = entryId === playingId.current;
    setBrowsed(playing ? null : entryId);
    if (playing) return;
    returning.current = setTimeout(() => {
      if (!focusedId.current) return;
      refocus.current = true;
      setBrowsed(null);
    }, carouselReturnMs);
  }, []);
  // Down from the covers goes to the controls, and the strip goes back to the song playing. A
  // press down inside a cover's menu leaves the strip where it is: the cover lost focus long before.
  useTVEventHandler(useCallback((event: TVRemoteEvent) => {
    if (event.eventType !== 'down') return;
    clearTimeout(leaving.current);
    leaving.current = setTimeout(() => {
      if (!focusedId.current && Date.now() - blurredAt.current < leaveMs * 2) setBrowsed(null);
    }, leaveMs);
  }, []));
  useEffect(() => () => {
    clearTimeout(leaving.current);
    clearTimeout(returning.current);
  }, []);
  useEffect(() => {
    if (browsed || !refocus.current) return;
    refocus.current = false;
    currentCover.current?.requestTVFocus();
  }, [browsed]);
  // The song browsed became the one playing, or left the queue, or the queue was put away.
  const over = browsed !== null && (view !== 'queue' || browsed === currentId || !slots.some(slot => slot.entry.id === browsed));
  useEffect(() => { if (over) setBrowsed(null); }, [over]);

  // The strip keeps the cover browsed in the middle. The covers are laid out around it at once,
  // since the focus engine finds a cover by where it is laid out, and only inside the strip's
  // bounds, not where a transform draws it; the transform then carries them from where they were. When the songs move under the
  // cover browsed (a new song plays), the covers and the strip move together and nothing shows.
  const drawnScroll = useRef(0);
  useEffect(() => {
    const id = scroll.addListener(({ value }) => { drawnScroll.current = value; });
    return () => scroll.removeListener(id);
  }, [scroll]);
  const placed = useRef({ browsed, centre });
  useLayoutEffect(() => {
    const was = placed.current;
    placed.current = { browsed, centre };
    if (was.browsed === browsed || was.centre === centre) return;
    scroll.stopAnimation();
    scroll.setValue(drawnScroll.current + (centre - was.centre) * stride);
    Animated.spring(scroll, { toValue: 0, speed: 16, bounciness: 0, useNativeDriver: true }).start();
  }, [browsed, centre, scroll]);

  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = slots;
    const wasCurrent = before.find(slot => slot.offset === 0)?.entry.id;
    // Browsing, the strip stays on the cover focused (above).
    if (!currentId || wasCurrent === currentId || browsed) return;
    const from = shownView.current === 'queue' ? slideFrom(before, currentId) : 0;
    if (from) {
      // The covers are keyed by entry, so each is drawn at its new place: start the strip where they were.
      slide.setValue(from * stride);
      Animated.spring(slide, { toValue: 0, speed: 10, bounciness: 0, useNativeDriver: true }).start();
    } else {
      appear.setValue(0);
      Animated.timing(appear, { toValue: 1, duration: 450, useNativeDriver: true }).start();
    }
  }, [appear, browsed, currentId, slide, slots]);

  const shift = Animated.add(Animated.add(slide, scroll), aside.interpolate({ inputRange: [0, 1], outputRange: [0, toSide] }));
  const lower = settled.interpolate({ inputRange: [0, 1], outputRange: [0, settleBy] });
  return <Animated.View style={[styles.strip, { opacity: appear, transform: [{ translateX: shift }, { translateY: lower }] }]}>
    {carouselWindow(slots, centre).map(slot => <Animated.View key={slot.entry.id}
      style={[styles.slot, { left: centreLeft + (slot.offset - centre) * stride }, slot.offset !== 0 && { opacity: spread }]}>
      <Cover entry={slot.entry} offset={slot.offset} focusable={canFocusCover(slot.offset, centre, view)}
        words={slot.offset === 0 || canFocusCover(slot.offset, centre)} {...queuePlace(slot.offset, queued, suggested)}
        coverRef={slot.offset === 0 ? setCurrentCover : undefined} awake={awake} onSelect={onSelect} onFocusChange={onCoverFocus} />
    </Animated.View>)}
  </Animated.View>;
});

const move = { left: 'queue:left', right: 'queue:right', remove: 'queue:remove', clear: 'queue:clear', clearHistory: 'history:clear' } as const;

const Cover = memo(function Cover({ entry, offset, focusable, words, index, total, autoplay, coverRef, awake, onSelect, onFocusChange }: {
  entry: QueueEntry;
  offset: number;
  focusable: boolean;
  /** In the middle or beside it: its title and artist show. The covers further out are cut off by the screen; their words would be too. */
  words: boolean;
  /** A song ahead: its place in the queue, or among the autoplay suggestions with `autoplay`, and that list's length. */
  index?: number;
  total?: number;
  autoplay?: boolean;
  coverRef: Ref<CoverRef> | undefined;
  awake: () => boolean;
  onSelect: (slot: Slot, track: TrackSummary | undefined) => void;
  onFocusChange: (entryId: string, focused: boolean) => void;
}) {
  const track = useTrack(entry.trackId, entry.albumId);
  const playable = useCanPlay(track);
  const addedBy = useAddedBy(entry);
  const artist = [track?.artistCredit, addedBy && `Added by ${addedBy}`].filter(Boolean).join(' · ');
  const menu = useQueuedMenu(entry, track, offset, index === undefined || total === undefined ? undefined : { index, total, autoplay: autoplay ?? false });
  const shift = useRef(new Animated.Value(0)).current;
  useEffect(() => () => shift.stopAnimation(), [shift]);
  const current = offset === 0;
  const title = track?.title ?? '';
  const label = [current ? 'Now playing' : offset < 0 ? 'Played' : 'Up next', title, artist].filter(Boolean).join(', ');
  return <Menu actions={menu.actions} onAction={menu.onAction} title={title}>
    <Focusable
      ref={coverRef as Ref<ComponentRef<typeof Pressable>> | undefined}
      accessibilityLabel={label}
      focusable={focusable}
      onPress={() => { if (awake() && (current || playable)) onSelect({ entry, offset }, track); }}
      scale={1}
      shadow={false}
      onFocusChange={focused => {
        onFocusChange(entry.id, focused);
        Animated.spring(shift, { toValue: focused ? wordsShift : 0, speed: 18, bounciness: 2, useNativeDriver: true }).start();
      }}
      style={styles.cover}
    >
      <Artwork artwork={track?.album?.artwork} size={coverSize} radius={18} dim={entry.state === 'failed'} />
      {words && <Animated.View style={[styles.words, { transform: [{ translateY: shift }] }]}>
        <View style={styles.titleLine}>
          {current && <NowIndicator color={ink.text} />}
          <Text numberOfLines={1} style={styles.title}>{title}</Text>
          {track?.explicit && <Text style={styles.explicit}>E</Text>}
        </View>
        <Text numberOfLines={1} style={styles.artist}>{artist}</Text>
      </Animated.View>}
    </Focusable>
  </Menu>;
});

/**
 * A cover's menu: the song's menu, and for a song ahead the queue's moves, as the phone's queue
 * has them. An action that places the song moves this entry instead of queueing it again, and
 * Move left and Move right move it one place along the queue. A song played offers to clear the
 * history (after asking, as the phone does), a queued one to clear the queue.
 */
function useQueuedMenu(entry: QueueEntry, track: TrackSummary | undefined, offset: number, position: { index: number; total: number; autoplay: boolean } | undefined) {
  const menu = useTrackMenu(track);
  const actions = usePlaybackActions();
  if (offset < 0) {
    return {
      actions: [...menu.actions, { id: move.clearHistory, title: 'Clear history', image: 'clock.arrow.circlepath', destructive: true }],
      onAction: (id: string) => {
        if (id !== move.clearHistory) return menu.onAction(id);
        Alert.alert('Clear listening history?', undefined, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Clear history', style: 'destructive', onPress: actions.clearHistory },
        ]);
      },
    };
  }
  if (!position) return menu;
  const items: MenuAction[] = [
    ...(track ? queuedEntryActions(menu.actions, position) : []),
    ...(position.autoplay ? [] : [
      ...(position.index > 0 ? [{ id: move.left, title: 'Move left', image: 'chevron.left' }] : []),
      ...(position.index + 1 < position.total ? [{ id: move.right, title: 'Move right', image: 'chevron.right' }] : []),
    ]),
    { id: move.remove, title: 'Remove from queue', image: 'trash', destructive: true },
    ...(position.autoplay ? [] : [{ id: move.clear, title: 'Clear queue', image: 'xmark.circle', destructive: true }]),
  ];
  const onAction = (id: string) => {
    if (id === move.left) return actions.moveInQueue(entry.id, position.index - 1);
    if (id === move.right) return actions.moveInQueue(entry.id, position.index + 1);
    if (id === move.remove) return actions.removeFromQueue(entry.id);
    if (id === move.clear) return actions.clearQueue();
    switch (queuedEntryCommand(id)) {
      case 'playEntry': return actions.playQueueEntry(entry.id);
      case 'promote': return actions.promote(entry, track, position.autoplay);
      case 'moveToEnd':
        if (!position.autoplay) return actions.moveInQueue(entry.id, position.total - 1);
        // A suggestion joins the end of the queue and leaves the suggestions.
        if (track) actions.enqueue([track], 'last');
        return actions.removeFromQueue(entry.id);
    }
    menu.onAction(id);
  };
  return { actions: items, onAction };
}

const bars = [430, 570, 370, 500];

/**
 * Before the title of the song playing, as in the system's music app: bars that move while it
 * plays, four dots while it is paused, and a spinner while it waits for its audio. The bars
 * hold still while Now Playing is not on screen (the tab stays mounted).
 */
function NowIndicator({ color }: { color: string }) {
  const loading = useLoading();
  const playing = useIsPlaying();
  const onScreen = useIsFocused();
  if (loading !== 'none') return <ActivityIndicator color={color} style={styles.spinner} />;
  if (!playing) return <View style={styles.dots}>{bars.map(ms => <View key={ms} style={[styles.dot, { backgroundColor: color }]} />)}</View>;
  return <View style={styles.bars}>{bars.map(ms => <Bar key={ms} period={ms} color={color} moving={onScreen} />)}</View>;
}

function Bar({ period, color, moving }: { period: number; color: string; moving: boolean }) {
  const level = useRef(new Animated.Value(0.4)).current;
  useEffect(() => {
    if (!moving) return;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(level, { toValue: 1, duration: period, useNativeDriver: true }),
      Animated.timing(level, { toValue: 0.3, duration: period, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [level, moving, period]);
  return <Animated.View style={[styles.bar, { backgroundColor: color, transform: [{ scaleY: level }] }]} />;
}

const styles = StyleSheet.create({
  strip: { position: 'absolute', left: 0, top: 170, width: 1920, height: 640 },
  slot: { position: 'absolute', top: 0, width: coverSize },
  cover: { width: coverSize },
  words: { marginTop: 16, alignItems: 'center', gap: 2, paddingHorizontal: 12 },
  titleLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, maxWidth: '100%' },
  title: { ...type.body, fontSize: 29, fontWeight: '500', color: ink.text, flexShrink: 1, textAlign: 'center' },
  artist: { ...type.body, fontSize: 29, color: ink.muted, textAlign: 'center' },
  explicit: { fontSize: 18, fontWeight: '800', color: ink.onAccent, backgroundColor: ink.muted, borderRadius: 4, paddingHorizontal: 6, overflow: 'hidden' },
  spinner: { transform: [{ scale: 0.8 }] },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: 22 },
  bar: { width: 4, height: 22, borderRadius: 1, transformOrigin: 'bottom' },
  dots: { flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: 22, paddingBottom: 2 },
  dot: { width: 4, height: 4, borderRadius: 1 },
});
