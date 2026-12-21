import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Animated, FlatList, StyleSheet, Text, View } from 'react-native';
import { useLiked, useTrack } from '../../data/library';
import { useRealtime } from '../../data/realtime';
import { useCanPlay, useViewer } from '../../downloads/DownloadsProvider';
import { useAddedBy, useCurrentTrackId, usePlaybackActions, usePlaybackModes, useSessionQueue } from '../../playback';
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
import { queuePaneItems, type SongItem } from './queuePaneItems';

type Props = { awake: () => boolean; idle: boolean; live: boolean };
const rowHeight = 104;
const itemLayout = (_: unknown, index: number) => ({ length: rowHeight, offset: index * rowHeight, index });

/** Keep the history switch in place so changing lists never takes focus off it. */
export function QueuePane({ awake, idle, live }: Props) {
  const queue = useSessionQueue();
  const { autoplay, context } = usePlaybackModes();
  const currentTrackId = useCurrentTrackId();
  const { upcoming, history } = useMemo(() => queuePaneItems({ queue, autoplay, context, currentTrackId }),
    [queue, autoplay, context, currentTrackId]);
  const [past, setPast] = useState(false);
  const list = useRef<FlatList<QueuePageItem>>(null);
  const opacity = useRef(new Animated.Value(idle ? 0 : 1)).current;
  useEffect(() => {
    Animated.timing(opacity, { toValue: idle ? 0 : 1, duration: idle ? 550 : 200, useNativeDriver: true }).start();
  }, [idle, opacity]);
  useEffect(() => {
    if (idle || !live || !history.length) setPast(false);
    if (idle || !live) list.current?.scrollToOffset({ offset: 0, animated: false });
  }, [idle, live, history.length]);

  const render = useCallback(({ item }: { item: QueuePageItem }) => {
    if (item.kind === 'row') return <Song item={item} awake={awake} idle={idle} />;
    const title = item.kind === 'heading' ? item.title : item.kind === 'autoplay' ? 'Autoplay' : 'Nothing up next';
    const detail = item.kind === 'heading' ? item.detail : item.kind === 'autoplay' ? autoplayHint(item.on) : 'Songs you add to the queue appear here.';
    return <View style={styles.heading} accessible accessibilityRole="header">
      <View style={styles.line}>
        {item.kind === 'autoplay' && <Icon name="infinity" color={ink.text} size={27} />}
        <Text numberOfLines={1} style={styles.section}>{title}</Text>
      </View>
      {detail && <Text numberOfLines={1} style={styles.detail}>{detail}</Text>}
    </View>;
  }, [awake, idle]);

  return <View style={styles.pane}>
    <View style={styles.bar}>
      <Text accessibilityRole="header" style={styles.title}>Queue</Text>
      {!!history.length && <Animated.View style={{ opacity }}>
        <Focusable onPress={() => { if (awake()) setPast(!past); }} accessibilityLabel={past ? 'Up next' : 'History'}
          scale={1.05} liftStyle={({ focused }) => [styles.switch, focused && styles.focused]}>
          <Text style={styles.switchLabel}>{past ? 'Up next' : 'History'}</Text>
          <Icon name={past ? 'chevron.down' : 'chevron.up'} size={20} color={ink.text} />
        </Focusable>
      </Animated.View>}
    </View>
    <View style={styles.viewport}>
      <FlatList key={past ? 'history' : 'upcoming'} ref={list} data={past ? history : upcoming}
        getItemLayout={itemLayout} renderItem={render} windowSize={5} initialNumToRender={8}
        showsVerticalScrollIndicator={false} contentContainerStyle={styles.list} />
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
  bar: { height: 78, paddingLeft: 24, paddingRight: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    borderBottomColor: 'rgba(255,255,255,0.16)', borderBottomWidth: 1 },
  title: { ...type.title3, color: ink.text },
  switch: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 18, height: 58, borderRadius: 16 },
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
