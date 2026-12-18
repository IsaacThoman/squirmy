import {
  Button, ContentUnavailableView, HStack, LabeledContent, List, RNHostView, Section, Spacer, Text, Toggle, VStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, font, foregroundStyle, lineLimit, listRowBackground, tint,
} from '@expo/ui/swift-ui/modifiers';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { CollectionCover } from '../library/shared';
import { hitShape, plainButton } from '../native/Controls';
import { SheetLoading, SheetPickerRow } from '../SheetUI';
import { SheetPage } from '../SheetStack';
import { useColors } from '../theme';
import { capNote, capOptions, downloadQualityOptions, useDownloadsScreen, type DownloadItem } from './screen';

const coverSize = 44;
// No limit is 0 here: a menu's values are plain numbers.
const capChoices = capOptions.map(option => ({ value: option.value ?? 0, label: option.label }));

/**
 * Downloads on iOS: what this device keeps, a page of its own in the sheet that shows it (the
 * account sheet pushes it; Library opens it as a sheet). Nothing kept yet is the system's empty
 * state, above the download preferences.
 */
export function DownloadsPage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  const router = useRouter();
  const screen = useDownloadsScreen();
  const { settings, summary } = screen;
  // Opened in a sheet: it closes before the page opens beneath.
  const open = (item: DownloadItem) => {
    if (!item.href) return;
    router.dismissAll();
    router.navigate(item.href);
  };
  const empty = summary && !summary.collections.length;
  const value = foregroundStyle(colors.muted);

  return <SheetPage title="Downloads" onClose={onClose}>
    {!summary
      ? <SheetLoading label="Loading downloads" />
      : empty
      ? <Section modifiers={[listRowBackground('clear')]}>
        <ContentUnavailableView title="No Downloads" systemImage="arrow.down.circle"
          description={screen.canDownload ? 'Download an album, a playlist or Liked Songs to play it without a connection.'
            : 'This account can’t download new music.'} />
      </Section>
      : <Section>
        {/* The system's secondary color for a value is about 3:1 on these rows; the app's muted text is over 4.5:1. */}
        <LabeledContent label="Downloaded"><Text modifiers={[value]}>{screen.used}</Text></LabeledContent>
        <LabeledContent label={`Available on ${screen.device}`}><Text modifiers={[value]}>{screen.free}</Text></LabeledContent>
        {screen.status && <HStack>
          <Text modifiers={[foregroundStyle(screen.status.retry ? colors.danger : colors.muted)]}>{screen.status.text}</Text>
          <Spacer />
          {screen.status.retry && <Button label="Retry" onPress={screen.retry} />}
        </HStack>}
      </Section>}
    {screen.albums.length > 0 && <Items title="Albums" items={screen.albums} onOpen={open} />}
    {screen.playlists.length > 0 && <Items title="Playlists" items={screen.playlists} onOpen={open} />}
    {screen.songs.length > 0 && <Items title="Songs" items={screen.songs} onOpen={open} />}
    {/* Quality last, over the footer that explains it. */}
    {settings && <Section title="Preferences" footer={<Text modifiers={[value]}>A quality change applies to new downloads.</Text>}>
      <Toggle label="Wi-Fi Only" isOn={settings.downloadOnWifiOnly} onIsOnChange={screen.setWifiOnly} modifiers={[tint(colors.accent)]} />
      <SheetPickerRow label="Quality" value={settings.downloadQuality} options={downloadQualityOptions} onChange={screen.setQuality} />
    </Section>}
    {/* The note describes a limit, so it only shows once there is one. */}
    {screen.canDownload && <Section footer={screen.cap ? <Text modifiers={[value]}>{capNote}</Text> : undefined}>
      <SheetPickerRow label="Storage Limit" value={screen.cap ?? 0} options={capChoices} onChange={cap => screen.setCap(cap || null)} />
    </Section>}
    {!empty && summary && <Section>
      <Button label="Remove All Downloads" role="destructive" onPress={screen.removeAll} />
    </Section>}
  </SheetPage>;
}

/** A group of downloads; a row opens its page, a swipe removes it. */
function Items({ title, items, onOpen }: { title: string; items: readonly DownloadItem[]; onOpen: (item: DownloadItem) => void }) {
  const colors = useColors();
  return <Section title={title}>
    <List.ForEach data={items} keyExtractor={item => item.id} onDelete={indices => indices.forEach(index => items[index]?.removeNow())}>
      {({ item }) => <Button onPress={() => onOpen(item)} modifiers={[plainButton, accessibilityLabel(`${item.title}, ${item.subtitle}`)]}>
        <HStack spacing={12} modifiers={[hitShape]}>
          <RNHostView matchContents>
            <View style={{ width: coverSize, height: coverSize }}>
              <CollectionCover item={{ ...item.collection, dim: false }} size={coverSize} radius={item.collection.round ? coverSize / 2 : 8} />
            </View>
          </RNHostView>
          <VStack alignment="leading" spacing={2}>
            <Text modifiers={[font({ textStyle: 'body' }), lineLimit(1)]}>{item.title}</Text>
            <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(item.failed ? colors.danger : colors.muted), lineLimit(1)]}>{item.subtitle}</Text>
          </VStack>
          <Spacer minLength={4} />
        </HStack>
      </Button>}
    </List.ForEach>
  </Section>;
}
