import { Button, Host, HStack, Image, Menu, ProgressView, Section, Text, Toggle } from '@expo/ui/swift-ui';
import {
  accessibilityHidden, accessibilityLabel, background, buttonBorderShape, buttonStyle, clipShape, contentShape, controlSize,
  dynamicTypeSize, frame, glassEffect, menuIndicator, menuOrder, progressViewStyle, shapes, strokeBorder, tint,
} from '@expo/ui/swift-ui/modifiers';
import { isLiquidGlassAvailable } from 'expo-glass-effect';
import type { ComponentProps } from 'react';
import { View } from 'react-native';
import { ProgressRing } from '../downloads/DownloadMarkIcon';
import { isChoiceEntry, rowMenuEntries, runRowEntry, type MenuEntry } from '../native/menuEntries';
import { prominentTint } from '../SheetStack';
import { useAccessibilityLook, useAppearance, useColors } from '../theme';
import type { AlbumNavProps } from './AlbumButtons';

/*
 * The iPhone's and iPad's top-bar pieces for a collection page (`PageChrome.ios.tsx`), in SwiftUI:
 * the trailing group of buttons as one glass capsule, the prominent Done of an edit, and the
 * entries of their menus. Only iOS draws them; Android's page has its own bar.
 */

type SymbolName = ComponentProps<typeof Image>['systemName'];
const hitShape = contentShape(shapes.rectangle());

/**
 * A page's ⋯ entries (`rowMenuEntries`): its sections, submenus (Share's link lifetimes, an
 * album's Audio Format), then buttons, destructive ones red. A submenu's choices are drawn as a
 * picker's: the one in force checked, its subtitle under it.
 */
export function PageMenuEntries({ entries, run }: { entries: readonly MenuEntry[]; run: (id: string) => void }) {
  return entries.map(entry => (entry.children && entry.inline
    ? <Section key={entry.id} title={entry.title || undefined}><PageMenuEntries entries={entry.children} run={run} /></Section>
    : entry.children
      ? <Menu key={entry.id} label={entry.title} systemImage={entry.icon as SymbolName}>
        <PageMenuEntries entries={entry.children} run={run} />
      </Menu>
      : isChoiceEntry(entry.id)
        // A toggle is how a SwiftUI menu checks an item; choosing the checked one again leaves it so.
        ? <Toggle key={entry.id} isOn={entry.checked ?? false} onIsOnChange={() => run(entry.id)}>
          <Text>{entry.title}</Text>
          {entry.subtitle ? <Text>{entry.subtitle}</Text> : null}
        </Toggle>
        : <Button key={entry.id} label={entry.title} systemImage={entry.icon as SymbolName}
          role={entry.destructive ? 'destructive' : undefined} onPress={() => run(entry.id)} />));
}

/**
 * A menu's choices as the system draws a picker's: the chosen one checked, each subtitle under
 * its title. A toggle is how a SwiftUI menu checks an item; choosing the checked one again
 * leaves it so.
 */
export function NavChoices({ choices }: Pick<Required<AlbumNavProps>, 'choices'>) {
  return choices.map((group, index) => <Section key={index} title={group.heading}>
    {group.options.map(choice => choice.checked === undefined
      ? <Button key={choice.id} label={choice.title} systemImage={choice.icon as SymbolName} onPress={choice.onPress} />
      // A symbol beside the title (the Library's views); a toggle with a subtitle has its two lines instead.
      : choice.icon && !choice.subtitle
        ? <Toggle key={choice.id} label={choice.title} systemImage={choice.icon as SymbolName} isOn={choice.checked} onIsOnChange={choice.onPress} />
        : <Toggle key={choice.id} isOn={choice.checked} onIsOnChange={choice.onPress}>
          <Text>{choice.title}</Text>
          {choice.subtitle ? <Text>{choice.subtitle}</Text> : null}
        </Toggle>)}
  </Section>);
}

/** A button's symbol in a group: a liked heart in its colour, a failure in the error colour, a chosen one or a running download in the accent. */
export function navSymbolColor(button: Pick<AlbumNavProps, 'icon' | 'failed' | 'selected' | 'progress'>, colors: ReturnType<typeof useColors>): string {
  if (button.failed) return colors.danger;
  if (button.icon === 'heart.fill') return colors.liked;
  return button.selected || button.progress !== undefined ? colors.accent : colors.text;
}

/**
 * The edge Increase Contrast and Reduce Transparency give the system's bar buttons: a hairline
 * round a top-bar capsule or circle drawn by hand, so it stands off what is under it. None
 * otherwise, where the glass's own rim is the edge.
 */
export function useGlassEdge(shape: 'capsule' | 'circle') {
  const colors = useColors();
  const { contrast, reduceTransparency } = useAccessibilityLook();
  return contrast || reduceTransparency ? [strokeBorder({ content: colors.stroke, style: { lineWidth: 1 }, shape })] : [];
}

/** Stable React key for a nav-group slot so state transitions (heart save/remove, download progress) update in place instead of remounting the SwiftUI button. */
export function navButtonKey(button: Pick<AlbumNavProps, 'id' | 'icon' | 'menu' | 'choices'>, index: number): string {
  if (button.id) return button.id;
  if (button.menu) return 'menu';
  if (button.choices) return `choices:${button.icon}`;
  if (button.icon === 'heart' || button.icon === 'heart.fill') return 'heart';
  return `slot:${index}`;
}

/** How wide each button of a group is: 44, Apple's least target, the glass around them drawn as one capsule. */
export const navGroupSlot = 44;

/**
 * A page's buttons in the top bar's trailing corner as one glass capsule, as a navigation bar
 * groups its items: the heart, the download and the ⋯, each a symbol 44 points
 * wide, the glass shared (`glassEffect` over the row, not one per button). A download's ring
 * goes around its symbol.
 */
export function NavGroup({ buttons }: { buttons: readonly AlbumNavProps[] }) {
  const colors = useColors();
  const glass = isLiquidGlassAvailable();
  const edge = useGlassEdge('capsule');
  const fixedSize = dynamicTypeSize({ max: 'large' });
  const slot = frame({ width: navGroupSlot, height: navGroupSlot });
  const width = buttons.length * navGroupSlot;
  return <View style={{ width, height: navGroupSlot }}>
    <Host ignoreSafeArea="container" style={{ width, height: navGroupSlot }}>
      <HStack spacing={0} modifiers={[fixedSize, ...glass
        ? [glassEffect({ glass: { variant: 'regular', interactive: true }, shape: 'capsule' })]
        : [background(colors.surface), clipShape('capsule')], ...edge]}>
        {buttons.map((button, index) => {
          const key = navButtonKey(button, index);
          const content = button.busy
            ? <ProgressView modifiers={[progressViewStyle('circular'), controlSize('regular'), tint(colors.text), slot, hitShape]} />
            : <Image systemName={button.icon as SymbolName} size={button.progress === undefined ? 19 : 15} color={navSymbolColor(button, colors)}
              modifiers={[slot, hitShape, accessibilityHidden(true)]} />;
          const look = [buttonStyle('plain'), accessibilityLabel(button.label)];
          const items = button.menu
            ? <PageMenuEntries entries={rowMenuEntries(button.menu)} run={id => runRowEntry(button.menu!, id)} />
            : button.choices && <NavChoices choices={button.choices} />;
          return items
            ? <Menu key={key} label={content} modifiers={[...look, menuIndicator('hidden'), menuOrder('fixed')]}>{items}</Menu>
            : <Button key={key} onPress={button.onPress} modifiers={look}>{content}</Button>;
        })}
      </HStack>
    </Host>
    {/* A download's ring, around its symbol: inside the capsule, over no touches. */}
    {buttons.map((button, index) => button.progress !== undefined
      && <View key={navButtonKey(button, index)} pointerEvents="none" style={{ position: 'absolute', top: 7, left: index * navGroupSlot + 7, width: 30, height: 30 }}>
        <ProgressRing progress={button.progress} size={30} thickness={2.5} color={colors.accent} track={colors.stroke} />
      </View>)}
  </View>;
}

/**
 * Done, while a page is being edited (a playlist's songs reordered): the bar's one prominent
 * button, a checkmark in the accent's glass, where the page's other buttons were.
 */
export function NavDone({ label, onPress }: { label: string; onPress: () => void }) {
  const colors = useColors();
  const glass = isLiquidGlassAvailable();
  // The app's purple even over a cover, whose palette makes the accent black or white: the liked
  // heart's, or in dark mode the deeper one white reads on (`prominentTint`).
  const fill = prominentTint({ ...colors, accent: colors.liked }, useAppearance() === 'dark');
  return <Host ignoreSafeArea="container" style={{ width: 44, height: 44 }}>
    <Button onPress={onPress} modifiers={[
      ...glass ? [buttonStyle('glassProminent'), buttonBorderShape('circle')] : [buttonStyle('plain'), background(fill), clipShape('circle')],
      tint(fill), dynamicTypeSize({ max: 'large' }), accessibilityLabel(label)]}>
      <Image systemName="checkmark" size={18} color="#FFFFFF"
        modifiers={[frame(glass ? { width: 30, height: 30 } : { width: 44, height: 44 }), hitShape, accessibilityHidden(true)]} />
    </Button>
  </Host>;
}

