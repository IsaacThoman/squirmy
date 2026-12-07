import { formatBytes } from '@squirmy/client-core';
import { useRouter } from 'expo-router';
import { useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';
import { ActionItem, ChoiceItem, Note, SettingsEmpty, SettingsPage, SettingsSection, SwitchItem } from '../account/SettingsList';
import { closeSheet } from '../closeSheet';
import { CollectionCover } from '../library/shared';
import { Button, CircularProgress, IconButton, ListItem, Text, gutter, list, shape, useM3Colors, withAlpha } from '../material';
import { useStreamingCache } from '../streamingCache/context';
import type { CacheSummary } from '../streamingCache/manager';
import {
  capNote, capOptions, downloadQualityNote, downloadQualityOptions, useDownloadsScreen, wifiNote, type DownloadItem,
} from './screen';
import { storageBar } from './storageBar';

// No limit is 0 here: a choice's values are plain numbers.
const capChoices = capOptions.map(option => ({ value: option.value ?? 0, label: option.label }));
const noSubscription = () => () => undefined;
const noSummary = (): CacheSummary | null => null;

/**
 * Downloads on Android, a full page: how much of the phone they take (a segmented bar, as
 * Android's storage settings draw it), what is downloading with its progress, the downloads by
 * kind, and the download settings. A row opens its page; the button at its end removes it.
 */
export function DownloadsScreen() {
  const router = useRouter();
  const screen = useDownloadsScreen();
  const { settings, summary } = screen;
  const empty = summary && !summary.collections.length;
  // Opened over the account sheet: both close before the page opens beneath.
  const open = (item: DownloadItem) => {
    if (!item.href) return;
    router.dismissAll();
    router.navigate(item.href);
  };

  return <SettingsPage title="Downloads" onBack={() => closeSheet(router)}>
    <StorageSummary used={screen.usedBytes} free={screen.freeBytes} total={screen.totalBytes} songs={summary?.count ?? 0} device={screen.device} />
    {screen.status && <View style={styles.status}>
      <Note error={screen.status.retry}>{screen.status.text}</Note>
      {screen.status.retry && <Button label="Try again" variant="tonal" icon="arrow.clockwise" onPress={screen.retry} style={styles.retry} />}
    </View>}
    {empty && <SettingsEmpty icon="arrow.down.circle" title="Nothing downloaded yet"
      description={`Tap the download button on an album, a playlist or Liked Songs, or choose Download in a song’s menu, to keep it on this ${screen.device} and play it without a connection.`} />}
    <Items title="Albums" items={screen.albums} onOpen={open} />
    <Items title="Playlists" items={screen.playlists} onOpen={open} />
    <Items title="Songs" items={screen.songs} onOpen={open} />
    {settings && <SettingsSection title="Settings" footer={screen.cap ? capNote : null}>
      <ChoiceItem headline="Download quality" value={settings.downloadQuality} options={downloadQualityOptions} note={downloadQualityNote}
        onChange={screen.setQuality} />
      <SwitchItem headline="Wi-Fi only" supporting={wifiNote} value={settings.downloadOnWifiOnly} onChange={screen.setWifiOnly} />
      <ChoiceItem headline="Storage limit" value={screen.cap ?? 0} options={capChoices} note={capNote} onChange={value => screen.setCap(value || null)} />
    </SettingsSection>}
    {!empty && summary && <SettingsSection>
      <ActionItem headline="Remove all downloads" icon="trash" destructive onPress={screen.removeAll} />
    </SettingsSection>}
  </SettingsPage>;
}

/**
 * The share of this phone downloads take, beside the streaming cache, everything else and
 * what is free: Android's storage settings bar, rounded segments with gaps between them, and a
 * legend of the same colours. The headline is the downloads' own size (the page's subject), with
 * what is free of the whole phone under it, so neither reads as the other. An empty part has no
 * segment; a small one is at least a short pill wide, so it reads as a segment and not a stray mark.
 */
function StorageSummary({ used, free, total, songs, device }: { used: number; free: number; total: number; songs: number; device: string }) {
  const colors = useM3Colors();
  const cache = useStreamingCache();
  const cached = useSyncExternalStore(cache?.subscribe ?? noSubscription, cache?.summary ?? noSummary)?.usedBytes ?? 0;
  const { parts: bytes, weights } = storageBar({ downloads: used, cache: cached, free, total });
  const parts = [
    { key: 'downloads', label: songs ? `Downloads · ${songs.toLocaleString()} ${songs === 1 ? 'song' : 'songs'}` : 'Downloads', color: colors.primary },
    { key: 'cache', label: 'Streaming cache', color: colors.tertiary },
    { key: 'other', label: 'Apps and other files', color: colors.outline },
    { key: 'free', label: 'Available', color: colors.secondaryContainer },
  ] as const;
  return <View style={[styles.summary, { backgroundColor: colors.surfaceContainer }]}
    accessible accessibilityLabel={`${formatBytes(used)} of downloads. ${parts.slice(1).map(part => `${part.label}, ${formatBytes(bytes[part.key])}`).join('. ')}.`}>
    <Text variant="labelLarge" color={colors.onSurfaceVariant}>{`On this ${device}`}</Text>
    <View>
      <View style={styles.headline}>
        <Text variant="displaySmallEmphasized" maxFontSizeMultiplier={1.3}>{formatBytes(used)}</Text>
        <Text variant="bodyLarge" color={colors.onSurfaceVariant}>in downloads</Text>
      </View>
      <Text variant="bodyMedium" color={colors.onSurfaceVariant}>{`${formatBytes(free)} free of ${formatBytes(total)}`}</Text>
    </View>
    <View style={styles.bar}>
      {parts.map(part => weights[part.key] > 0 ? <View key={part.key}
        style={[styles.segment, { flexGrow: weights[part.key], backgroundColor: part.color }]} /> : null)}
    </View>
    <View style={styles.legend}>
      {parts.map(part => <View key={part.key} style={styles.legendRow}>
        <View style={[styles.dot, { backgroundColor: part.color }, part.key === 'free' && { borderWidth: 1, borderColor: withAlpha(colors.onSurfaceVariant, 0.4) }]} />
        <Text variant="bodyMedium" style={styles.legendLabel}>{part.label}</Text>
        <Text variant="bodyMedium" color={colors.onSurfaceVariant}>{formatBytes(bytes[part.key])}</Text>
      </View>)}
    </View>
  </View>;
}

/** A group of downloads. A row opens its page; its end shows the progress while it downloads (with Stop), or Remove. */
function Items({ title, items, onOpen }: { title: string; items: readonly DownloadItem[]; onOpen: (item: DownloadItem) => void }) {
  const colors = useM3Colors();
  if (!items.length) return null;
  return <SettingsSection title={title}>
    {items.map(item => <ListItem key={item.id} headline={item.title} supporting={item.subtitle}
      supportingColor={item.failed ? colors.error : undefined}
      accessibilityLabel={`${item.title}, ${item.subtitle}`} onPress={item.href ? () => onOpen(item) : undefined}
      leading={{ node: <CollectionCover item={{ ...item.collection, dim: false }} size={list.image} radius={item.collection.round ? list.image / 2 : shape.small} /> }}
      trailing={item.progress !== null
        ? <View style={styles.progress}>
          {/* A handful download at once, so these few Compose hosts never fill a long list. */}
          <CircularProgress progress={item.progress} style={StyleSheet.absoluteFill} />
          <IconButton icon="xmark" size="xs" accessibilityLabel={`Stop downloading ${item.title}`} onPress={item.remove} />
        </View>
        : <IconButton icon="trash" accessibilityLabel={`Remove ${item.title}`} onPress={item.remove} />} />)}
  </SettingsSection>;
}

const styles = StyleSheet.create({
  summary: { marginHorizontal: gutter, marginBottom: 8, borderRadius: shape.extraLarge, padding: 20, gap: 12 },
  headline: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 8 },
  bar: { flexDirection: 'row', height: 16, gap: 3, borderRadius: 8, overflow: 'hidden' },
  segment: { flexBasis: 0, minWidth: 8, borderRadius: 4 },
  legend: { gap: 6 },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  legendLabel: { flex: 1 },
  status: { paddingBottom: 8, gap: 4 },
  retry: { marginLeft: gutter + 16, marginTop: 4 },
  progress: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
});
