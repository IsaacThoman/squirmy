import { Button, Host, HStack, Image, Menu, ProgressView, Text } from '@expo/ui/swift-ui';
import {
  accessibilityHidden, accessibilityLabel, background, buttonBorderShape, buttonStyle, clipShape, contentShape, controlSize, disabled as disabledModifier,
  dynamicTypeSize, font, foregroundStyle, frame, lineLimit, menuIndicator, menuOrder, opacity, padding, progressViewStyle, shapes, tint,
} from '@expo/ui/swift-ui/modifiers';
import { isLiquidGlassAvailable } from 'expo-glass-effect';
import type { ComponentProps } from 'react';
import { View } from 'react-native';
import { NavProgress } from '../downloads/DownloadMarkIcon';
import type { AlbumNavProps, AlbumPlaybackProps } from './AlbumButtons';
import { useColors } from '../theme';
import { useBrowseBackLabel } from './links';
import { rowMenuEntries, runRowEntry } from '../native/menuEntries';
import { NavChoices, navSymbolColor, PageMenuEntries, useGlassEdge } from './NavGroup';

type SymbolName = ComponentProps<typeof Image>['systemName'];
const hitShape = contentShape(shapes.rectangle());

export function AlbumNavButton({ icon, label, onPress, menu, choices, selected, busy, progress, failed }: AlbumNavProps) {
  const colors = useColors();
  const glass = isLiquidGlassAvailable();
  // The glass adds its own padding around the content: 30 inside makes the button 44 across,
  // the smallest target Apple recommends (26 made it 40).
  const size = frame(glass ? { width: 30, height: 30 } : { width: 44, height: 44 });
  // The host is 44 square whatever the text size. Left to grow with it, the spinner and the
  // glass around it drew 57 across at the largest size, over the buttons beside it.
  const fixedSize = dynamicTypeSize({ max: 'large' });
  const edge = useGlassEdge('circle');
  const look = glass
    ? [buttonStyle('glass'), buttonBorderShape('circle'), fixedSize, accessibilityLabel(label), ...edge]
    : [buttonStyle('plain'), background(colors.surface), clipShape('circle'), fixedSize, accessibilityLabel(label), ...edge];
  const content = busy
    ? <ProgressView modifiers={[progressViewStyle('circular'), controlSize('regular'), tint(colors.text), size, hitShape]} />
    // The button carries the label; left alone, the image would announce its symbol's name.
    : <Image systemName={icon as SymbolName} size={progress === undefined ? 20 : 17}
      color={navSymbolColor({ icon, failed, selected, progress }, colors)} modifiers={[size, hitShape, accessibilityHidden(true)]} />;
  const items = menu
    ? <PageMenuEntries entries={rowMenuEntries(menu)} run={id => runRowEntry(menu, id)} />
    : choices && <NavChoices choices={choices} />;
  const button = (
    // Over the safe area on iPad, in the tab bar's row (`useFloatingNav`): the host must not move its button out of it.
    <Host ignoreSafeArea="container" style={{ width: 44, height: 44 }}>
      {/* A menu, such as an album's ⋯, is the system's own, as on a song row. */}
      {items
        ? <Menu label={content} modifiers={[...look, menuIndicator('hidden'), menuOrder('fixed')]}>{items}</Menu>
        : <Button onPress={onPress} modifiers={look}>{content}</Button>}
    </Host>
  );
  // A download's ring goes over the button's edge, where it passes no touches on.
  return progress === undefined ? button : <View style={{ width: 44, height: 44 }}>{button}<NavProgress progress={progress} /></View>;
}

/**
 * Back: a chevron in a glass circle, as Apple Music's pages have it, the same on every page. It
 * names the page it returns to for VoiceOver ("Back to Library").
 */
export function BrowseBackButton({ onPress }: { onPress: () => void }) {
  const source = useBrowseBackLabel();
  return <AlbumNavButton icon="chevron.left" label={source ? `Back to ${source}` : 'Back'} onPress={onPress} />;
}

export function AlbumPlaybackButtons({ title, actions }: AlbumPlaybackProps) {
  const colors = useColors();
  return (
    // As wide as a phone's page at most: across an iPad's window two buttons would be bars.
    // The page handles its insets. Keep the buttons in their measured row as it passes the status bar.
    <Host ignoreSafeArea="container" matchContents={{ vertical: true }} style={{ marginTop: 18, alignSelf: 'stretch', maxWidth: 440 }}>
      <HStack spacing={9} modifiers={[dynamicTypeSize({ max: 'accessibility2' })]}>
        {actions.map(({ label, symbol, onPress, busy, disabled, failed, spoken }, index) => {
          // A failure keeps the button's place and shape; the error color says what went wrong.
          const color = failed ? colors.danger : index === 0 ? colors.onAccent : colors.text;
          return <Button key={index} onPress={onPress}
            modifiers={[buttonStyle('plain'), background(index === 0 && !failed ? colors.accent : colors.surface), clipShape('capsule'),
              accessibilityLabel(spoken ?? `${label} ${title}`),
              ...(disabled ? [disabledModifier(true), opacity(0.45)] : [])]}>
            <HStack spacing={8} modifiers={[frame({ maxWidth: Infinity }), frame({ minHeight: 46 }), padding({ vertical: 6 }), hitShape]}>
              {busy
                ? <ProgressView modifiers={[progressViewStyle('circular'), tint(color), frame({ width: 17, height: 17 })]} />
                : <Image systemName={symbol as SymbolName} color={color} size={17} />}
              <Text modifiers={[foregroundStyle(color), font({ textStyle: 'subheadline', weight: 'bold' }), lineLimit(1)]}>{label}</Text>
            </HStack>
          </Button>;
        })}
      </HStack>
    </Host>
  );
}
