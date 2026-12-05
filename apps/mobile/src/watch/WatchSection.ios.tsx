import { LabeledContent, List, ProgressView, Section, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, font, foregroundStyle, lineLimit, tint } from '@expo/ui/swift-ui/modifiers';
import { useAccountKey } from '../account/AccountProvider';
import { useColors } from '../theme';
import { downloadMessage, downloadRows, formatBytes, statusFor, watchSummary, type WatchDownloadRow } from './model';
import { useWatchSnapshot, watchStore } from './store';

const none = new Map<string, never>();

/**
 * Settings' Apple Watch sections, while one is paired: whether Squirmy runs on it, who it is
 * signed in as and what it keeps, then each download with its progress; a swipe removes one
 * from the watch. Values and notes take `muted`, as Settings' other rows do.
 */
export function WatchSection() {
  const colors = useColors();
  const accountKey = useAccountKey();
  const { watch, requests, titles } = useWatchSnapshot();
  if (!watch?.paired || !accountKey) return null;
  const muted = foregroundStyle(colors.muted);
  const summary = watchSummary(watch, accountKey);
  const status = statusFor(watch, accountKey);
  const rows = downloadRows(status, requests.get(accountKey) ?? none, titles);
  const remove = (row: WatchDownloadRow) => void watchStore.request(row.target, accountKey, downloadMessage(row.target, accountKey, false)).catch(() => undefined);
  return <>
    <Section title="Apple Watch" footer={summary.note ? <Text modifiers={[muted]}>{summary.note}</Text> : undefined}>
      <LabeledContent label="Squirmy"><Text modifiers={[muted]}>{summary.app}</Text></LabeledContent>
      {watch.installed && <LabeledContent label="Signed In As"><Text modifiers={[muted]}>{summary.account}</Text></LabeledContent>}
      {status && <LabeledContent label="Downloaded"><Text modifiers={[muted]}>{status.storageBytes ? formatBytes(status.storageBytes) : 'Nothing yet'}</Text></LabeledContent>}
    </Section>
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
