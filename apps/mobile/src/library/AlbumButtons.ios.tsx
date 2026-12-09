import { Button, Host, HStack, Image, Menu, ProgressView, Section, Text, Toggle } from '@expo/ui/swift-ui';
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
import { rowMenuEntries, type MenuEntry } from '../native/menuEntries';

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
  const look = glass
    ? [buttonStyle('glass'), buttonBorderShape('circle'), fixedSize, accessibilityLabel(label)]
    : [buttonStyle('plain'), background(colors.surface), clipShape('circle'), fixedSize, accessibilityLabel(label)];
  const content = busy
    ? <ProgressView modifiers={[progressViewStyle('circular'), controlSize('regular'), tint(colors.text), size, hitShape]} />
    // The button carries the label; left alone, the image would announce its symbol's name.
    : <Image systemName={icon as SymbolName} size={progress === undefined ? 20 : 17}
      color={failed ? colors.danger : selected || progress !== undefined ? colors.accent : colors.text} modifiers={[size, hitShape, accessibilityHidden(true)]} />;
  const items = menu
    ? <PageMenuEntries entries={rowMenuEntries(menu)} run={title => menu.find(action => action.title === title)?.onPress()} />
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

/** A page's ⋯ entries (`rowMenuEntries`): its sections, then buttons, destructive ones red. */
function PageMenuEntries({ entries, run }: { entries: readonly MenuEntry[]; run: (id: string) => void }) {
  return entries.map(entry => (entry.children
    ? <Section key={entry.id}><PageMenuEntries entries={entry.children} run={run} /></Section>
    : <Button key={entry.id} label={entry.title} systemImage={entry.icon as SymbolName}
      role={entry.destructive ? 'destructive' : undefined} onPress={() => run(entry.id)} />));
}

/**
 * A menu's choices as the system draws a picker's: the chosen one checked, each subtitle under
 * its title. A toggle is how a SwiftUI menu checks an item; choosing the checked one again
 * leaves it so.
 */
function NavChoices({ choices }: Pick<Required<AlbumNavProps>, 'choices'>) {
  return choices.map((group, index) => <Section key={index} title={group.heading}>
    {group.options.map(choice => choice.checked === undefined
      ? <Button key={choice.id} label={choice.title} onPress={choice.onPress} />
      : <Toggle key={choice.id} isOn={choice.checked} onIsOnChange={choice.onPress}>
        <Text>{choice.title}</Text>
        {choice.subtitle ? <Text>{choice.subtitle}</Text> : null}
      </Toggle>)}
  </Section>);
}

/** Back, naming the page it returns to ("‹ Library") when there is one; a plain chevron otherwise. */
export function BrowseBackButton({ onPress }: { onPress: () => void }) {
  const source = useBrowseBackLabel();
  const colors = useColors();
  const glass = isLiquidGlassAvailable();
  if (!source) return <AlbumNavButton icon="chevron.left" label="Go back" onPress={onPress} />;
  // 44 tall like the round buttons beside it, and as wide as its label up to 112. The glass pads
  // its content by 7 on each side, so the plain button pads itself to match.
  const fixedSize = dynamicTypeSize({ max: 'large' });
  return (
    <Host ignoreSafeArea="container" matchContents={{ horizontal: true }} style={{ height: 44 }}>
      <Button onPress={onPress} modifiers={glass
        ? [buttonStyle('glass'), buttonBorderShape('capsule'), fixedSize, accessibilityLabel(`Back to ${source}`)]
        : [buttonStyle('plain'), background(colors.surface), clipShape('capsule'), fixedSize, accessibilityLabel(`Back to ${source}`)]}>
        <HStack spacing={4} modifiers={[padding({ horizontal: glass ? 3 : 10 }), frame({ height: glass ? 30 : 44 }), frame({ maxWidth: glass ? 98 : 112 }), hitShape]}>
          <Image systemName="chevron.left" size={16} color={colors.text} modifiers={[accessibilityHidden(true)]} />
          <Text modifiers={[foregroundStyle(colors.text), font({ textStyle: 'subheadline', weight: 'semibold' }), lineLimit(1)]}>{source}</Text>
        </HStack>
      </Button>
    </Host>
  );
}

export function AlbumPlaybackButtons({ title, actions }: AlbumPlaybackProps) {
  const colors = useColors();
  return (
    // The page handles its insets. Keep the buttons in their measured row as it passes the status bar.
    <Host ignoreSafeArea="container" matchContents={{ vertical: true }} style={{ marginTop: 18, alignSelf: 'stretch' }}>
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
