import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, FlatList, StyleSheet, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { useLiked, useTrack } from '../../data/library';
import { useRealtime } from '../../data/realtime';
import { useCanPlay, useViewer } from '../../downloads/DownloadsProvider';
import { useAddedBy, useCurrentFromAutoplay, useCurrentTrackId, usePlaybackActions, usePlaybackModes, useSessionQueue } from '../../playback';
import type { QueuePageItem } from '../../player/queueLayout';
import { autoplayHint, queueHistoryPrompt } from '../../player/queueList';
import { pendingQueueRow, queuedEntryActions, queuePlacementEntries, queueRow, runQueuedEntry, type QueuePosition } from '../../player/session';
import { Icon } from '../../ui';
import { Artwork } from '../Artwork';
import { ExplicitMark } from '../ExplicitMark';
import { Focusable } from '../Focusable';
import { Menu, type MenuAction } from '../Menu';
import { useTrackMenu } from '../menus';
import { type } from '../theme';
import { ink } from './ink';
import { queueBarState, queuePaneItems, sameQueueBarState, type QueueBarState, type SongItem } from './queuePaneItems';

type Props = { awake: () => boolean; idle: boolean; live: boolean };
const rowHeight = 104;
const itemLayout = (_: unknown, index: number) => ({ length: rowHeight, offset: index * rowHeight, index });

/** Start at Up Next, leaving history one swipe above it. */
export function QueuePane({ awake, idle, live }: Props) {
  const queue = useSessionQueue();
  const { autoplay, context } = usePlaybackModes();
  const currentTrackId = useCurrentTrackId();
  const currentFromAutoplay = useCurrentFromAutoplay();
  const pane = useMemo(
    () => queuePaneItems({ queue, autoplay, context, currentTrackId, currentFromAutoplay }),
    [queue, autoplay, context, currentTrackId, currentFromAutoplay],
  );
  const { items, home, pastCount } = pane;
  const list = useRef<FlatList<QueuePageItem>>(null);
  const inQueue = useRef(false);
  const scrollIndexRef = useRef(home);
  const paneRef = useRef(pane);
  paneRef.current = pane;
  const [bar, setBar] = useState<QueueBarState>(() => queueBarState(items, pane, home));
  useEffect(() => {
    if (idle || !live || !inQueue.current) {
      list.current?.scrollToOffset({ offset: home * rowHeight, animated: false });
      scrollIndexRef.current = home;
    }
    const next = queueBarState(items, pane, scrollIndexRef.current);
    setBar(current => (sameQueueBarState(current, next) ? current : next));
  }, [home, idle, items, live, pane]);
  // Evaluate the active heading against the ≤5 precomputed intervals and only trigger a React
  // state update when `heading.title`, `heading.detail`, `heading.autoplay`, or `inPast` changes.
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const index = event.nativeEvent.contentOffset.y / rowHeight;
    scrollIndexRef.current = index;
    const currentPane = paneRef.current;
    const next = queueBarState(currentPane.items, currentPane, index);
    setBar(current => (sameQueueBarState(current, next) ? current : next));
  }, []);
  // Reserve the rest of the six-row viewport even when only a heading is left.
  const paddingBottom = Math.max(0, 6 - (items.length - home)) * rowHeight;
  const empty = items.length === home + 1 && home > 0;

  const render = useCallback(({ item }: { item: QueuePageItem }) => {
    if (item.kind === 'row') return <Song item={item} awake={awake} idle={idle} />;
    const title = item.kind === 'heading' ? item.title : item.kind === 'autoplay' ? 'Autoplay' : 'Nothing up next';
    const detail = item.kind === 'heading' ? item.detail : item.kind === 'autoplay' ? autoplayHint(item.on) : 'Songs you add to the queue appear here.';
    return <View focusable={empty && (item.kind === 'empty' || item.kind === 'autoplay')} style={styles.heading} accessible accessibilityRole="header">
      <View style={styles.line}>
        {item.kind === 'autoplay' && <Icon name="infinity" color={ink.text} size={27} />}
        <Text numberOfLines={1} style={styles.section}>{title}</Text>
      </View>
      {detail && <Text numberOfLines={1} style={styles.detail}>{detail}</Text>}
    </View>;
  }, [awake, idle, empty]);

  return <View style={styles.pane}>
    <View style={styles.bar}>
      <View style={styles.barTitle}>
        {bar.heading && (bar.heading.detail || bar.heading.autoplay ? <>
          <View style={styles.line}>
            {bar.heading.autoplay && <Icon name="infinity" color={ink.text} size={27} />}
            <Text accessibilityRole="header" numberOfLines={1} style={styles.section}>{bar.heading.title}</Text>
          </View>
          {bar.heading.detail && <Text numberOfLines={1} style={styles.detail}>{bar.heading.detail}</Text>}
        </> : <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>{bar.heading.title}</Text>)}
      </View>
      {pastCount > 0 && !idle && <View style={styles.history}>
        <Text style={styles.switchLabel}>{bar.inPast ? 'Up next' : 'History'}</Text>
        <Icon name={bar.inPast ? 'chevron.down' : 'chevron.up'} size={20} color={ink.text} />
      </View>}
    </View>
    <View style={styles.viewport} onFocusCapture={() => { inQueue.current = true; }}
      onBlurCapture={() => { inQueue.current = false; }}>
      <FlatList ref={list} data={items} initialScrollIndex={home} onScroll={onScroll} scrollEventThrottle={16}
        getItemLayout={itemLayout} renderItem={render} windowSize={5} initialNumToRender={8}
        showsVerticalScrollIndicator={false} contentContainerStyle={[styles.list, { paddingBottom }]} />
    </View>
  </View>;
}

const Song = memo(function Song({ item, awake, idle }: { item: SongItem; awake: Props['awake']; idle: boolean }) {
  const { entry, index, total, part } = item;
  const track = useTrack(entry.trackId, entry.albumId);
  const liked = useLiked('track', track?.id, track?.liked);
  const { offline } = useRealtime();
  const playable = useCanPlay(track);
  const viewer = useViewer();
  const addedBy = useAddedBy(entry);
  const row = queueRow(entry, track, { playable, offline, viewer });
  const pending = track ? undefined : pendingQueueRow(offline);
  const title = track?.title ?? pending?.title;
  const detail = [pending?.detail || row.detail, addedBy && `Added by ${addedBy}`].filter(Boolean).join(' · ');
  const actions = usePlaybackActions();
  const menu = useTrackMenu(track, { playlists: 'deferred' });
  const position: QueuePosition | undefined = part === 'history' || part === 'previous'
    ? undefined : { index, total, list: part === 'upNext' ? 'context' : part };
  const choices: MenuAction[] = position ? [
    ...queuedEntryActions(menu.actions, position),
    ...queuePlacementEntries(position).map(({ icon, ...action }) => ({ ...action, image: icon })),
    ...(part === 'manual' ? [{ id: 'queue:clear', title: 'Clear queue', image: 'xmark.circle', destructive: true }] : []),
  ] : [
    ...menu.actions,
    { id: 'history:remove', title: 'Remove from history', image: 'trash', destructive: true },
    ...(part === 'history' ? [{ id: 'history:clear', title: 'Clear history', image: 'clock.arrow.circlepath', destructive: true }] : []),
  ];
  const onAction = (id: string) => {
    if (id === 'history:clear') return Alert.alert(queueHistoryPrompt.label, queueHistoryPrompt.detail, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Clear history', style: 'destructive', onPress: actions.clearHistory },
    ]);
    if (id === 'history:remove') return actions.removeWithUndo(entry.id, track?.title, 'history');
    if (id === 'queue:remove') return actions.removeWithUndo(entry.id, track?.title);
    if (id === 'queue:clear') return actions.clearQueue();
    if (id === 'queue:up' || id === 'queue:down') return actions.moveInQueue(entry.id, index + (id === 'queue:up' ? -1 : 1));
    if (track && position && runQueuedEntry(actions, entry, track, id, position, total)) return;
    menu.onAction(id);
  };
  const label = [title, detail, track?.explicit && 'Explicit', liked && 'Saved'].filter(Boolean).join(', ');
  return <Menu title={title} actions={choices} onAction={onAction}>
    <Focusable accessibilityLabel={label} accessibilityHint="Hold for song options" scale={idle ? 1 : 1.02} shadow={!idle}
      onPress={() => { if (awake() && track && !row.unavailable) actions.playQueueEntry(entry.id); }}
      liftStyle={({ focused }) => [styles.row, focused && !idle && styles.focused]}>
      <Artwork artwork={track?.album?.artwork} size={76} radius={9} focusEffect={false} />
      <View style={styles.words}>
        <View style={styles.line}>
          <Text numberOfLines={1} style={[styles.song, row.unavailable && styles.unavailable]}>{title}</Text>
          {track?.explicit && <ExplicitMark color={ink.muted} />}
        </View>
        <Text numberOfLines={1} style={styles.detail}>{detail}</Text>
      </View>
      {liked && <Icon name="heart.fill" size={24} color={ink.text} />}
    </Focusable>
  </Menu>;
});

const styles = StyleSheet.create({
  pane: { flex: 1 },
  // tvOS lets focused list children draw outside a scroll view, across the transport below.
  viewport: { flex: 1, overflow: 'hidden' },
  bar: { height: 88, paddingLeft: 24, paddingRight: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16,
    borderBottomColor: 'rgba(255,255,255,0.16)', borderBottomWidth: 1 },
  barTitle: { flex: 1, justifyContent: 'center', gap: 2 },
  title: { ...type.title3, color: ink.text },
  history: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 18, height: 58, borderRadius: 16 },
  switchLabel: { ...type.caption, color: ink.text },
  list: { paddingHorizontal: 10 },
  heading: { height: rowHeight, justifyContent: 'center', paddingHorizontal: 14, gap: 3 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  section: { ...type.callout, flexShrink: 1, fontWeight: '600', color: ink.text },
  row: { height: rowHeight, flexDirection: 'row', alignItems: 'center', gap: 20, paddingHorizontal: 14, borderRadius: 16 },
  focused: { backgroundColor: 'rgba(255,255,255,0.24)' },
  words: { flex: 1, gap: 2 },
  song: { ...type.body, flexShrink: 1, fontWeight: '500', color: ink.text },
  unavailable: { color: ink.muted },
  detail: { ...type.caption, color: ink.muted },
});
