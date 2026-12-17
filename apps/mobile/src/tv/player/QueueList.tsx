import { formatDuration, headingTitle } from '@squirmy/client-core';
import type { QueueEntry } from '@squirmy/contracts';
import { memo, useMemo } from 'react';
import { SectionList, StyleSheet, Text, View } from 'react-native';
import { useTrack } from '../../data/library';
import { useRealtime } from '../../data/realtime';
import { useCanPlay, useViewer } from '../../downloads/DownloadsProvider';
import { useAddedBy, usePlaybackActions, usePlaybackModes, useSessionQueue } from '../../playback';
import { joinsQueue, pendingQueueRow, queuedEntryActions, queueRow, type QueuePosition } from '../../player/session';
import { Artwork } from '../Artwork';
import { ExplicitMark } from '../ExplicitMark';
import { Focusable } from '../Focusable';
import { MarqueeText } from '../MarqueeText';
import { Menu } from '../Menu';
import { colors, radii, type } from '../theme';
import { upcomingSections, type UpcomingSection } from './model';

export function QueueList({ awake, focusable = true }: { awake: () => boolean; focusable?: boolean }) {
  const queue = useSessionQueue();
  const modes = usePlaybackModes();
  const sections = useMemo(() => upcomingSections(queue, modes), [queue, modes]);
  return <View style={styles.list}>
    <Text accessibilityRole="header" style={styles.title}>Up Next</Text>
    <SectionList<QueueEntry, UpcomingSection> sections={sections} keyExtractor={item => item.id}
      stickySectionHeadersEnabled={false} showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}
      renderSectionHeader={({ section }) => <Text numberOfLines={1} accessibilityRole="header" style={styles.section}>{headingTitle(section.title)}</Text>}
      renderItem={({ item, section, index }) => <QueueRow entry={item} list={section.key} index={index} total={section.data.length} awake={awake} focusable={focusable} />}
      ListEmptyComponent={<Text style={styles.empty}>Add a song to the queue to hear it next.</Text>} />
  </View>;
}

const QueueRow = memo(function QueueRow({ entry, list, index, total, awake, focusable }: QueuePosition & { entry: QueueEntry; awake: () => boolean; focusable: boolean }) {
  const track = useTrack(entry.trackId, entry.albumId);
  const actions = usePlaybackActions();
  const addedBy = useAddedBy(entry);
  const { offline } = useRealtime();
  const row = queueRow(entry, track, { playable: useCanPlay(track), offline, viewer: useViewer() });
  const pending = track ? null : pendingQueueRow(offline);
  const playable = !pending && !row.unavailable;
  const title = track?.title ?? pending?.title ?? '';
  const artist = [pending?.detail || row.detail, addedBy && `Added by ${addedBy}`].filter(Boolean).join(' · ');
  const duration = formatDuration(entry.durationMs || track?.durationMs || 0);
  const items = queuedEntryActions([
    { id: 'next', title: 'Play Next', image: 'text.line.first.and.arrowtriangle.forward', disabled: !playable },
    { id: 'remove', title: 'Remove from Queue', image: 'trash', destructive: true },
  ], { list, index, total });
  const choose = (id: string) => {
    if (id === 'next') actions.promote(entry, track, joinsQueue(list));
    if (id === 'remove') actions.removeWithUndo(entry.id, track?.title);
  };
  return <Menu actions={items} onAction={choose} title={title}>
    <Focusable scale={1.02} focusable={focusable} accessibilityRole="button" accessibilityLabel={[title, track?.explicit && 'Explicit', artist, duration].filter(Boolean).join(', ')}
      onPress={() => { if (awake() && playable) actions.playQueueEntry(entry.id); }}
      liftStyle={({ focused }) => [styles.row, focused && styles.focused]}>
      {({ focused }) => <>
        <Artwork artwork={track?.album?.artwork} size={64} radius={radii.row} dim={!playable} focusEffect={false} />
        <View style={styles.words}>
          <View style={styles.line}>
            <MarqueeText active={focused} style={[styles.song, !playable && styles.dim, focused && styles.onFocus]}>{title}</MarqueeText>
            {track?.explicit && <ExplicitMark size={22} color={focused ? colors.onFocusedSecondary : colors.sectionTitle} />}
          </View>
          <Text numberOfLines={1} style={[styles.secondary, focused && styles.onFocusSecondary]}>{artist}</Text>
        </View>
        <Text style={[styles.secondary, styles.duration, focused && styles.onFocusSecondary]}>{duration}</Text>
      </>}
    </Focusable>
  </Menu>;
});

const styles = StyleSheet.create({
  list: { flex: 1 },
  title: { ...type.playingTitle, marginLeft: 38, marginBottom: 8 },
  content: { paddingHorizontal: 20, paddingBottom: 24 },
  section: { ...type.caption, color: colors.sectionTitle, fontWeight: '600', marginLeft: 18, marginTop: 18, marginBottom: 12 },
  empty: { ...type.caption, marginTop: 24, marginLeft: 18 },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, paddingVertical: 12, gap: 20, borderRadius: radii.card },
  focused: { backgroundColor: colors.focused },
  words: { flex: 1, gap: 4 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  song: { fontSize: 25, fontWeight: '600', color: colors.text, flexShrink: 1 },
  secondary: { fontSize: 20, color: 'rgba(255,255,255,0.78)' },
  duration: { fontVariant: ['tabular-nums'] },
  dim: { color: colors.secondary },
  onFocus: { color: colors.onFocused },
  onFocusSecondary: { color: colors.onFocusedSecondary },
});
