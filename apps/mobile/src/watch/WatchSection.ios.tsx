import { Button, ContentUnavailableView, LabeledContent, List, ProgressView, Section, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, font, foregroundStyle, lineLimit, listRowBackground, tint } from '@expo/ui/swift-ui/modifiers';
import { Alert } from 'react-native';
import { useAccountKey } from '../account/AccountProvider';
import { useColors } from '../theme';
import { deliveriesFooter, deliveryDetail, downloadMessage, downloadRows, formatBytes, statusFor, watchDeliveries, watchSummary, type WatchDownloadRow } from './model';
import { useWatchSnapshot, watchStore } from './store';

/**
 * Settings' Apple Watch sections, while one is paired: whether Squirmy runs on it, who it is
 * signed in as and what it keeps, then each download with its progress; a swipe removes one
 * from the watch. Values and notes take `muted`, as Settings' other rows do.
 */
export function WatchSection() {
  const colors = useColors();
  const accountKey = useAccountKey();
  const watch = useWatchSnapshot();
  if (!watch?.paired) {
    return <Section modifiers={[listRowBackground('clear')]}>
      <ContentUnavailableView title="No Apple Watch Paired" systemImage="applewatch.slash"
        description="Pair an Apple Watch with this iPhone to send downloads and control playback from your wrist." />
    </Section>;
  }
  const muted = foregroundStyle(colors.muted);
  const summary = watchSummary(watch, accountKey);
  const status = statusFor(watch, accountKey);
  const rows = downloadRows(status);
  const deliveries = watchDeliveries(watch, accountKey);
  const deliveryNote = deliveriesFooter(deliveries);
  const unavailable = () => Alert.alert('Couldn’t send to your Apple Watch', 'Open Squirmy on your watch and try again.');
  const remove = (row: WatchDownloadRow) => {
    if (accountKey) void watchStore.request(downloadMessage(row.target, accountKey, false)).catch(unavailable);
  };
  return <>
    <Section footer={summary.note ? <Text modifiers={[muted]}>{summary.note}</Text> : undefined}>
      <LabeledContent label="Squirmy"><Text modifiers={[muted]}>{summary.app}</Text></LabeledContent>
      {watch.status?.deviceName && <LabeledContent label="Connect Name"><Text modifiers={[muted]}>{watch.status.deviceName}</Text></LabeledContent>}
      {watch.installed && <LabeledContent label="Signed In As"><Text modifiers={[muted]}>{summary.account}</Text></LabeledContent>}
      {status && <LabeledContent label="Downloaded"><Text modifiers={[muted]}>{status.storageBytes ? formatBytes(status.storageBytes) : 'Nothing yet'}</Text></LabeledContent>}
    </Section>
    {deliveries.length > 0 && <Section title="Watch Delivery"
      footer={deliveryNote ? <Text modifiers={[muted]}>{deliveryNote}</Text> : undefined}>
      {deliveries.map(item => {
        const detail = deliveryDetail(item);
        const title = item.t === 'signOut' ? 'Sign Out' : item.t === 'download.add' ? `Download ${item.title}` : `Remove ${item.title}`;
        return <VStack key={item.deliveryId} alignment="leading" spacing={5}>
          <Text>{title}</Text>
          <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(item.state === 'failed' ? colors.danger : colors.muted)]}>{detail.message}</Text>
          {detail.canRetry && <Button label="Try Again" onPress={() => void watchStore.retry(item.deliveryId).catch(unavailable)}
            modifiers={[accessibilityLabel(`Try again: ${title}`)]} />}
        </VStack>;
      })}
    </Section>}
    {rows.length > 0 && <Section title="On Apple Watch"
      footer={<Text modifiers={[muted]}>Your watch downloads these from your server and keeps playlists and Liked Songs up to date.</Text>}>
      <List.ForEach data={rows} keyExtractor={row => row.key} onDelete={indices => indices.forEach(index => rows[index] && remove(rows[index]))}>
        {({ item }) => <VStack alignment="leading" spacing={4} modifiers={[accessibilityLabel(`${item.title}, ${item.detail}`)]}>
          <Text modifiers={[font({ textStyle: 'body', weight: 'medium' }), lineLimit(1)]}>{item.title}</Text>
          <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(item.failed ? colors.danger : colors.muted), lineLimit(1)]}>{item.detail}</Text>
          {item.progress !== null && <ProgressView value={item.progress} modifiers={[tint(colors.accent)]} />}
        </VStack>}
      </List.ForEach>
    </Section>}
  </>;
}
