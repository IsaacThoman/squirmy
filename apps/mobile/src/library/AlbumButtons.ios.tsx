import { Button, GlassEffectContainer, Host, HStack, Image, Menu, ProgressView, Section, Text, Toggle } from '@expo/ui/swift-ui';
import {
  accessibilityHidden, accessibilityLabel, background, buttonBorderShape, buttonStyle, clipShape, contentShape, controlSize, disabled as disabledModifier,
  dynamicTypeSize, font, foregroundStyle, frame, glassEffect, lineLimit, menuIndicator, opacity, padding, progressViewStyle, shapes, tint,
} from '@expo/ui/swift-ui/modifiers';
import { isLiquidGlassAvailable } from 'expo-glass-effect';
import type { ComponentProps } from 'react';
import { View } from 'react-native';
import { NavProgress } from '../downloads/DownloadMarkIcon';
import type { AlbumNavProps, AlbumPlaybackProps } from './AlbumButtons';
import { useColors } from '../theme';
import { useBrowseBackLabel } from './links';

type SymbolName = ComponentProps<typeof Image>['systemName'];
const hitShape = contentShape(shapes.rectangle());

/** What a nav button shows: a spinner while `busy`, else its symbol in the colour of its state. */
function NavContent({ icon, busy, progress, failed, selected, side, height = side }: AlbumNavProps & { side: number; height?: number }) {
  const colors = useColors();
  const size = frame({ width: side, height });
  return busy
    ? <ProgressView modifiers={[progressViewStyle('circular'), controlSize('regular'), tint(colors.text), size, hitShape]} />
    // The button carries the label; left alone, the image would announce its symbol's name.
    : <Image systemName={icon as SymbolName} size={progress === undefined ? 20 : 17}
      color={failed ? colors.danger : selected || progress !== undefined ? colors.accent : colors.text} modifiers={[size, hitShape, accessibilityHidden(true)]} />;
}

/** A menu's items: the button's actions, such as an album's ⋯, or its choices. */
function navItems({ menu, choices }: AlbumNavProps) {
  return menu
    ? menu.map(action => <Button key={action.title} label={action.title} systemImage={action.icon as SymbolName}
      role={action.destructive ? 'destructive' : undefined} onPress={action.onPress} />)
    : choices && <NavChoices choices={choices} />;
}

export function AlbumNavButton(props: AlbumNavProps) {
  const { label, onPress, progress } = props;
  const colors = useColors();
  const glass = isLiquidGlassAvailable();
  // The host is 44 square whatever the text size. Left to grow with it, the spinner and the
  // glass around it drew 57 across at the largest size, over the buttons beside it.
  const fixedSize = dynamicTypeSize({ max: 'large' });
  const look = glass
    ? [buttonStyle('glass'), buttonBorderShape('circle'), fixedSize, accessibilityLabel(label)]
    : [buttonStyle('plain'), background(colors.surface), clipShape('circle'), fixedSize, accessibilityLabel(label)];
  // The glass adds its own padding around the content: 30 inside makes the button 44 across,
  // the smallest target Apple recommends (26 made it 40).
  const content = <NavContent {...props} side={glass ? 30 : 44} />;
  const items = navItems(props);
  const button = (
    // Over the safe area on iPad, in the tab bar's row (`useFloatingNav`): the host must not move its button out of it.
    <Host ignoreSafeArea="container" style={{ width: 44, height: 44 }}>
      {/* A menu, such as an album's ⋯, is the system's own, as on a song row. */}
      {items
        ? <Menu label={content} modifiers={[...look, menuIndicator('hidden')]}>{items}</Menu>
        : <Button onPress={onPress} modifiers={look}>{content}</Button>}
    </Host>
  );
  // A download's ring goes over the button's edge, where it passes no touches on.
  return progress === undefined ? button : <View style={{ width: 44, height: 44 }}>{button}<NavProgress progress={progress} /></View>;
}

/**
 * Nav buttons that belong together, such as an artist's heart and download, side by side in one
 * capsule, as a toolbar groups its items. On glass the system draws the capsule (`glassEffect`,
 * interactive, in a `GlassEffectContainer`) with its own rim, shadow and press response; nothing
 * clips it. Each segment is 40 across inside 4 of padding at either end, 44 tall.
 */
export function AlbumNavPill({ buttons }: { buttons: readonly AlbumNavProps[] }) {
  const colors = useColors();
  const glass = isLiquidGlassAvailable();
  const width = buttons.length * pillSegment + 2 * pillPadding;
  const row = <HStack spacing={0} modifiers={[dynamicTypeSize({ max: 'large' }), padding({ horizontal: pillPadding }), frame({ width, height: 44 }),
    ...(glass ? [glassEffect({ glass: { variant: 'regular', interactive: true }, shape: 'capsule' })] : [background(colors.surface), clipShape('capsule')])]}>
    {buttons.map(button => {
      const look = [buttonStyle('plain'), accessibilityLabel(button.label)];
      const content = <NavContent {...button} side={pillSegment} height={44} />;
      const items = navItems(button);
      return items
        ? <Menu key={button.label} label={content} modifiers={[...look, menuIndicator('hidden')]}>{items}</Menu>
        : <Button key={button.label} onPress={button.onPress} modifiers={look}>{content}</Button>;
    })}
  </HStack>;
  return <View style={{ width, height: 44 }}>
    <Host ignoreSafeArea="container" style={{ width, height: 44 }}>
      {glass ? <GlassEffectContainer>{row}</GlassEffectContainer> : row}
    </Host>
    {/* A download's ring sits inside its segment, round the symbol, clear of the capsule's edge. */}
    {buttons.map((button, index) => button.progress !== undefined && <View key={button.label} pointerEvents="none"
      style={{ position: 'absolute', top: 0, left: pillPadding + index * pillSegment + (pillSegment - 44) / 2, width: 44, height: 44 }}>
      <NavProgress progress={button.progress} size={32} />
    </View>)}
  </View>;
}

const pillSegment = 40;
const pillPadding = 4;

/**
 * A menu's choices as the system draws a picker's: the chosen one checked, each subtitle under
 * its title. A toggle is how a SwiftUI menu checks an item; choosing the checked one again
 * leaves it so.
 */
function NavChoices({ choices }: Pick<Required<AlbumNavProps>, 'choices'>) {
  return choices.map((group, index) => <Section key={index} title={group.heading}>
    {group.options.map(choice => <Toggle key={choice.id} isOn={choice.checked} onIsOnChange={choice.onPress}>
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
