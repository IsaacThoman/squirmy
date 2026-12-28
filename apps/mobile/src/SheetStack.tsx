import {
  Button, Form, Group, Host, HStack, Image, NavigationDestination, NavigationStack, Spacer, Text, Toolbar, ToolbarItem, VStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityHidden, accessibilityLabel, background, buttonStyle, disabled, environment, font, foregroundStyle, frame, layoutPriority, lineLimit, listRowBackground,
  listSectionSpacing, navigationTitle, onDisappear, onGeometryChange, scrollContentBackground, scrollDismissesKeyboard, tint, toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { createContext, useContext, useMemo, useReducer, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, StyleSheet, useWindowDimensions } from 'react-native';
import { isAccessibilitySize } from './fontScale';
import { hitShape, plainButton, Symbol } from './native/Controls';
import { changeSheetPath } from './sheetPath';
import { iosSheetColors, useAppearance, useColors, type Palette } from './theme';

/*
 * iOS only (imported by `.ios` files and the iOS-only account screens): a sheet as the system
 * draws one (docs/ios-design.md, Sheets). A navigation stack with the inline title, the system
 * close button, and a prominent ✓ where the sheet has something to confirm, over an inset-grouped
 * form. The sheet is the same opaque gray at every height (`iosSheetColors`: the route's fill in
 * app/_layout.tsx, the rows' here), never glass at half height that turns gray as it is dragged
 * up. `SheetFrame` (SheetUI.ios.tsx) is a stack of one page.
 */

/**
 * The fill of the one prominent button on a screen, which carries white text. The accent itself
 * is a light lavender in dark mode, which made those buttons the only light ones there.
 */
export function prominentTint(colors: Palette, dark: boolean): string {
  return dark ? prominentDark : colors.accent;
}

/** The dark-mode accent's hue, deep enough for white text over it (5.6:1). */
const prominentDark = '#6A50C4';

export function useProminentTint(): string {
  return prominentTint(useColors(), useAppearance() === 'dark');
}

/** What a page's ✓ does; the ✓ is labelled with the action for VoiceOver. */
export type SheetConfirm = { title: string; disabled?: boolean; run: { current: () => void } };
/** Set by a `SheetAction` that `confirms`, to put its ✓ in the page's toolbar. */
export const ConfirmSlot = createContext<((confirm: SheetConfirm | null) => void) | null>(null);

/** The pages pushed inside a sheet, and a way to push or pop one from code. */
type SheetNavigation = { path: readonly string[]; push: (page: string) => void; pop: () => void };
const SheetNav = createContext<SheetNavigation>({ path: [], push: () => undefined, pop: () => undefined });

export function useSheetNavigation(): SheetNavigation {
  return useContext(SheetNav);
}

/**
 * A sheet's navigation stack in its host. `pages` draws each page pushed inside the sheet (the
 * account sheet's Settings, a setting's own page), so closing the sheet is one tap, never a
 * second sheet to close. Keep the outgoing destination mounted until SwiftUI has slid it away.
 */
export function SheetStack({ pages, children }: { pages?: (page: string) => ReactNode; children: ReactNode }) {
  const [{ path, leaving }, dispatch] = useReducer(changeSheetPath, { path: [] });
  const [navigation] = useState(() => ({
    push: (page: string) => dispatch({ type: 'push', page }),
    pop: () => dispatch({ type: 'pop' }),
  }));
  const destinations = leaving ? [...path, leaving] : path;
  const navValue = useMemo(() => ({ ...navigation, path }), [navigation, path]);
  // The form is hosted in a React Native view, which is what has to make room for the keyboard.
  return <KeyboardAvoidingView behavior="padding" style={styles.page}>
    <Host style={styles.page}>
      <SheetNav.Provider value={navValue}>
        <NavigationStack path={path} onPathChange={to => dispatch({ type: 'pop', to })}>
          {children}
          {pages && destinations.map(page => <NavigationDestination key={page} value={page}>
            <Group modifiers={[onDisappear(() => dispatch({ type: 'disappear', page }))]}>{pages(page)}</Group>
          </NavigationDestination>)}
        </NavigationStack>
      </SheetNav.Provider>
    </Host>
  </KeyboardAvoidingView>;
}

/**
 * One page of a sheet with an optional fixed header above the form and a trailing toolbar action.
 * A standalone empty state uses `centered` to fill the page outside the form.
 * A confirmation takes precedence over the trailing action. `onClose` puts the system
 * close button in the toolbar: trailing on its own, leading when a `SheetAction` that `confirms`
 * puts its ✓ trailing. A pushed page leaves it out and gets the system back button. `reorders`
 * keeps the form in edit mode, so a list that moves (`List.ForEach` with `onMove`) shows its
 * rows' reorder handles for as long as the page is open, as Settings' ordered lists do.
 */
export function SheetPage({ title, onClose, trailing, header, centered = false, reorders = false, children }: {
  title: string; onClose?: () => void; trailing?: ReactNode; header?: ReactNode; centered?: boolean; reorders?: boolean; children?: ReactNode;
}) {
  const colors = useColors();
  const prominent = useProminentTint();
  // The form fills the page with the sheet's gray and its rows take the full-height row colour
  // (a row that sets its own, a clear one, still does), so the system's half-height glass fills
  // never show.
  const appearance = useAppearance();
  const [confirm, setConfirm] = useState<SheetConfirm | null>(null);
  const close = onClose && <Button role="close" onPress={onClose} />;
  const fill = colors.sheetRow ? colors.sheet : iosSheetColors.background[appearance];
  const page = [navigationTitle(title), toolbarTitleDisplayMode('inline'), background(fill), tint(colors.accent)];
  const content = centered
    ? <VStack modifiers={[frame({ maxWidth: Infinity, maxHeight: Infinity }), ...page]}>{children}</VStack>
    : <Form modifiers={[scrollDismissesKeyboard('interactively'), listSectionSpacing('compact'), scrollContentBackground('hidden'), ...page,
      ...reorders ? [environment('editMode', 'active')] : []]}>
      <Group modifiers={[listRowBackground(colors.sheetRow ?? iosSheetColors.row[appearance])]}>
        <ConfirmSlot.Provider value={setConfirm}>{children}</ConfirmSlot.Provider>
      </Group>
    </Form>;
  return <Toolbar>
    {header === undefined ? content : <VStack spacing={0} modifiers={[background(fill)]}>
      {header}
      {content}
    </VStack>}
    <Toolbar.Content>
      {confirm
        ? <>
          {close && <ToolbarItem placement="cancellationAction">{close}</ToolbarItem>}
          <ToolbarItem placement="confirmationAction">
            <Button onPress={() => confirm.run.current()} modifiers={[buttonStyle('glassProminent'), tint(prominent),
              disabled(Boolean(confirm.disabled)), accessibilityLabel(confirm.title)]}>
              <Image systemName="checkmark" modifiers={[foregroundStyle(confirm.disabled ? colors.muted : 'white')]} />
            </Button>
          </ToolbarItem>
        </>
        : (close || trailing) && <ToolbarItem placement="topBarTrailing">{close ?? trailing}</ToolbarItem>}
    </Toolbar.Content>
  </Toolbar>;
}

/**
 * A row's icon, title and what it holds: the leading symbol in the secondary colour (chrome is
 * monochrome), then the title, an optional second line, and `value` or `trailing` at the end.
 */
export function SheetRowLabel({ title, subtitle, icon, cover, destructive, value, trailing, onFrame }: {
  title: string; subtitle?: string; icon?: string; destructive?: boolean; value?: string; trailing?: ReactNode;
  /** A picture (hosted React Native view) in the symbol's place, such as a playlist's cover. */
  cover?: ReactNode;
  /** Told the label's frame in the window whenever it moves. On the label, not the row: on the row it hides the row's traits from the list. */
  onFrame?: (frame: { x: number; y: number; width: number; height: number }) => void;
}) {
  const colors = useColors();
  // At accessibility sizes a title and its value side by side squeeze the title until it breaks
  // mid-word ("Normaliza-tion"), so the value goes under the title, as Apple's Settings do.
  const stacked = isAccessibilitySize(useWindowDimensions().fontScale);
  const valueText = value && <Text modifiers={[foregroundStyle(colors.muted), ...(stacked ? [] : [lineLimit(1)])]}>{value}</Text>;
  return <HStack spacing={cover ? 12 : 14} modifiers={[frame({ minHeight: 30 }), hitShape, ...(onFrame ? [onGeometryChange(onFrame)] : [])]}>
    {cover}
    {icon && <HStack modifiers={[frame({ width: 26 })]}>
      <Symbol name={icon} size={19} color={destructive ? colors.danger : colors.muted} />
    </HStack>}
    <VStack alignment="leading" spacing={2} modifiers={stacked ? [] : [layoutPriority(1)]}>
      <Text modifiers={[font({ textStyle: 'body' }), foregroundStyle(destructive ? colors.danger : colors.text), ...(stacked ? [] : [lineLimit(1)])]}>{title}</Text>
      {subtitle && <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(colors.muted)]}>{subtitle}</Text>}
      {stacked && valueText}
    </VStack>
    <Spacer minLength={8} />
    {!stacked && valueText}
    {trailing}
  </HStack>;
}

/**
 * A NavigationLink starts its push before React has mounted the destination, sliding in a blank
 * page. Push from the row's button so SwiftUI gets the path and its content in the same commit.
 */
export function SheetLink({ page, title, subtitle, icon, value, destructive, cover }: {
  page: string; title: string; subtitle?: string; icon?: string; value?: string; destructive?: boolean; cover?: ReactNode;
}) {
  const { push } = useSheetNavigation();
  return <Button onPress={() => push(page)} modifiers={[plainButton]}>
    <SheetRowLabel title={title} subtitle={subtitle} icon={icon} value={value} destructive={destructive} cover={cover}
      trailing={<Image systemName="chevron.forward" modifiers={[accessibilityHidden(true), font({ textStyle: 'footnote', weight: 'semibold' }),
        foregroundStyle({ type: 'hierarchical', style: 'tertiary' })]} />} />
  </Button>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
});
