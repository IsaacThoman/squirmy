import { Fragment, useImperativeHandle, useRef } from 'react';
import {
  Button, Divider, Grid, Host, HStack, Menu, RNHostView, Section, Spacer, Text, TextField, VStack, ZStack, useNativeState,
  type TextFieldRef,
} from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits, accessibilityHint, accessibilityLabel, autocorrectionDisabled, background, buttonBorderShape, buttonStyle, clipShape, disabled, dynamicTypeSize, fixedSize,
  font, foregroundStyle, frame, kerning, lineLimit, menuIndicator, offset, padding, shadow, truncationMode,
  rotationEffect, submitLabel, textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { isLiquidGlassAvailable } from 'expo-glass-effect';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { displayFontScale, isAccessibilitySize } from '../fontScale';
import { ActionMenu, type MenuEntry } from '../native/ActionMenu';
import { IconButton, Symbol, hitShape, plainButton } from '../native/Controls';
import type {
  BrowseButtonProps, CollectionButtonProps, CollectionGridRowProps, FilterProps, GenreCardProps, GenreGridProps,
  LinkedButtonProps, RowAction, SearchFieldProps, TileActionProps, TitleMenuProps,
} from './BrowseControls';
import { collectionLabel } from './collectionLabel';
import { radii, unavailableOpacity, useColors } from '../theme';
import { ZoomLink, ZoomSource } from './ZoomLink';

const footnote = font({ textStyle: 'footnote' });
const labelFont = font({ textStyle: 'subheadline', weight: 'semibold' });
const iconGlass = [buttonStyle('glass'), buttonBorderShape('circle')] as const;
/** Between the tiles of a grid row. */
const gridGap = 12;
/** Between a tile's cover and its titles, and between its title and subtitle. */
const tileSpacing = 6;
const titleSpacing = 2;
/**
 * A tile's titles at the default text size as most are: two lines of title (most wrap in a
 * tile's width) and one of subtitle.
 */
const typicalText = 54;

export function SearchField({ value, onChange, placeholder, autoFocus, inputRef }: SearchFieldProps) {
  const colors = useColors();
  const nativeRef = useRef<TextFieldRef>(null);
  const fieldText = useNativeState(value);
  const setText = (text: string) => {
    fieldText.value = text;
    onChange(text);
  };
  useImperativeHandle(inputRef, () => ({
    focus: () => { void nativeRef.current?.focus(); },
    blur: () => { void nativeRef.current?.blur(); },
    setText,
  }), [fieldText, onChange]);

  return <Host ignoreSafeArea="container" style={styles.search}>
    <HStack spacing={9} modifiers={[
      padding({ horizontal: 12 }), frame({ height: 46 }), background(colors.surface), clipShape('roundedRectangle', radii.row),
    ]}>
      <Symbol name="magnifyingglass" size={17} color={colors.muted} />
      <TextField ref={nativeRef} text={fieldText} onTextChange={onChange} placeholder={placeholder} autoFocus={autoFocus}
        modifiers={[accessibilityLabel(placeholder), autocorrectionDisabled(), textInputAutocapitalization('never'),
          submitLabel('search'), font({ textStyle: 'body' }), frame({ maxWidth: Infinity })]} />
      {!!value.length && <IconButton label="Clear search" symbol="xmark.circle.fill" size={17} width={44} height={44}
        color={colors.muted} onPress={() => setText('')} />}
    </HStack>
  </Host>;
}

/** A chevron that leads somewhere ("See all ›") follows its title, as the system's disclosure does. */
function trailingIcon(icon: string, title: string | undefined) {
  return Boolean(title) && icon === 'chevron.right';
}

export function BrowseButton({ label, icon, title, glass, onPress }: BrowseButtonProps) {
  const colors = useColors();
  const useGlass = glass && isLiquidGlassAvailable();
  return <Host ignoreSafeArea="container" matchContents>
    <Button modifiers={[...(useGlass ? iconGlass : [plainButton]), accessibilityLabel(label)]} onPress={onPress}>
      <HStack spacing={6} modifiers={[frame({ minWidth: useGlass ? 30 : 44, minHeight: useGlass ? 30 : 44 }), hitShape]}>
        {icon && !trailingIcon(icon, title) && <Symbol name={icon} size={title ? 14 : 19} color={title ? colors.accent : colors.text} />}
        {title && <Text modifiers={[labelFont, foregroundStyle(colors.accent)]}>{title}</Text>}
        {icon && trailingIcon(icon, title) && <Symbol name={icon} size={14} color={colors.accent} />}
      </HStack>
    </Button>
  </Host>;
}

export function LibrarySort<T extends string>({ options, value, onChange }: FilterProps<T>) {
  const colors = useColors();
  return <Host ignoreSafeArea="container" matchContents>
    <Menu modifiers={[plainButton, menuIndicator('hidden'), accessibilityLabel(`Sort library, ${value}`)]}
      label={<HStack spacing={6} modifiers={[frame({ minHeight: 44 }), hitShape, dynamicTypeSize({ max: 'accessibility1' })]}>
        <Symbol name="arrow.up.arrow.down" size={14} color={colors.muted} />
        {/* Stops growing before it would push the grid/list switch beside it off the screen. */}
        <Text modifiers={[labelFont, foregroundStyle(colors.muted), lineLimit(1)]}>{value}</Text>
      </HStack>}>
      {options.map(option => <Button key={option} label={option} systemImage={option === value ? 'checkmark' : undefined}
        onPress={() => onChange(option)} />)}
    </Menu>
  </Host>;
}

/**
 * A page's large title that is also a menu of what the page shows: tapping it lists the
 * `sections`' options, and the title names the one chosen. It is as large as the other pages'
 * titles, and grows with the reader's text size as far as they do.
 */
export function TitleMenu<T extends string>({ title, hint, sections, value, onChange, label = String }: TitleMenuProps<T>) {
  const colors = useColors();
  const { fontScale } = useWindowDimensions();
  const size = 37 * Math.min(fontScale, displayFontScale);
  const buttons = (options: readonly T[]) => options.map(option => <Button key={option} label={label(option)}
    systemImage={option === value ? 'checkmark' : undefined} onPress={() => onChange(option)} />);
  return <Host ignoreSafeArea="container" matchContents={{ vertical: true }} style={styles.title}>
    <HStack spacing={0}>
      <Menu modifiers={[plainButton, menuIndicator('hidden'), accessibilityLabel(title), accessibilityHint(hint), accessibilityAddTraits(['isHeader'])]}
        label={<HStack spacing={7} modifiers={[frame({ minHeight: 48 }), hitShape]}>
          <Text modifiers={[font({ size, weight: 'heavy' }), kerning(-1.65), foregroundStyle(colors.text), lineLimit(2)]}>{title}</Text>
          <Symbol name="chevron.down" size={Math.round(size * 0.45)} color={colors.accent} />
        </HStack>}>
        {sections.map((section, index) => section.title
          ? <Section key={section.title} title={section.title}>{buttons(section.options)}</Section>
          : <Fragment key={index}>{buttons(section.options)}</Fragment>)}
      </Menu>
      <Spacer minLength={0} />
    </HStack>
  </Host>;
}

/**
 * A React Native cover inside SwiftUI. With `zoom`, the linked page grows out of it. A `dim`
 * cover fades, as a gray song's does; the text beside it takes `fadedTitle` and `fadedCredit`
 * instead, which stay readable (3:1).
 */
function HostedCover({ cover, size, zoom, dim }: { cover: React.ReactElement; size: number; zoom?: boolean; dim?: boolean }) {
  const frame = { width: size, height: size, opacity: dim ? unavailableOpacity : 1 };
  return <RNHostView matchContents>
    {zoom ? <ZoomSource style={frame}>{cover}</ZoomSource> : <View style={frame}>{cover}</View>}
  </RNHostView>;
}

/** A collection's actions as `ActionMenu` entries; titles name them, as they are unique in a menu. */
function menuEntries(actions: readonly RowAction[]): MenuEntry[] {
  return actions.map(action => ({ id: action.title, title: action.title, icon: action.icon, destructive: action.destructive }));
}

function runAction(actions: readonly RowAction[], title: string) {
  actions.find(action => action.title === title)?.onPress();
}

export function CollectionTile(props: CollectionButtonProps | TileActionProps) {
  // As for the grid below: near the screen's edges the host would otherwise take the safe
  // area into its height, and the last rows of a long grid would overlap.
  return <Host ignoreSafeArea="container" matchContents={{ vertical: true }} style={{ width: props.size }}>
    <CollectionTileButton {...props} />
  </Host>;
}

/**
 * One host for the row's tiles, side by side and top-aligned as separate tiles were: a host is
 * a hosting controller of its own, which made a tile's host most of what it cost to show.
 */
export function CollectionGridRow({ items }: CollectionGridRowProps) {
  const { fontScale } = useWindowDimensions();
  // The height of most rows, until SwiftUI has measured this one and its height replaces this.
  // Before that, React Native lays the row's views out in a column, a cover above each other
  // cover, about twice the row's height: the list then took a few new rows for a screenful,
  // dropped the others it had just mounted, and mounted them again once the rows shrank, which
  // doubled the tiles a fling mounted. The closer the guess, the fewer rows the list mounts that
  // it then finds it did not need.
  const estimate = (items[0]?.size ?? 0) + tileSpacing + titleSpacing + typicalText * fontScale;
  return <Host ignoreSafeArea="container" matchContents={{ vertical: true }} style={[styles.gridRow, { height: estimate }]}>
    <HStack alignment="top" spacing={gridGap} modifiers={[frame({ maxWidth: Infinity, alignment: 'topLeading' })]}>
      {items.map(({ id, ...item }) => <CollectionTileButton key={id} {...item} />)}
    </HStack>
  </Host>;
}

function CollectionTileButton(props: CollectionButtonProps | TileActionProps) {
  if ('href' in props && props.href !== undefined) {
    const { href, preview, ...tile } = props;
    return <ZoomLink href={href} preview={preview}><TileButton {...tile} zoom /></ZoomLink>;
  }
  return <TileButton {...props} />;
}

/** A collection's subtitle; a pinned one's starts with a pin. */
function Subtitle({ subtitle, pinned, dim, lines }: { subtitle: string; pinned?: boolean; dim?: boolean; lines: number }) {
  const colors = useColors();
  const text = <Text modifiers={[footnote, foregroundStyle(dim ? colors.fadedCredit : colors.muted), lineLimit(lines)]}>{subtitle}</Text>;
  return pinned ? <HStack spacing={4}><Symbol name="pin.fill" size={10} color={colors.accent} />{text}</HStack> : text;
}

function TileButton({ title, subtitle, cover, size, dim, pinned, onPress, actions, disabled: off, zoom }: TileActionProps & { zoom?: boolean }) {
  const colors = useColors();
  const large = isAccessibilitySize(useWindowDimensions().fontScale);
  const button = <Button modifiers={[plainButton, accessibilityLabel(collectionLabel({ title, subtitle, pinned })), disabled(Boolean(off))]} onPress={onPress}>
    <VStack alignment="leading" spacing={tileSpacing} modifiers={[frame({ width: size, alignment: 'leading' }), hitShape]}>
      <HostedCover cover={cover} size={size} zoom={zoom} dim={dim} />
      <VStack alignment="leading" spacing={titleSpacing}>
        {/* Up to four lines (five at accessibility sizes), cut in the middle: editions of one
            release differ at the end of the title ("… (Acoustic Version)"), which a cut at the
            end would hide, and in a narrow grid tile the qualifier alone can take two lines. */}
        <Text modifiers={[labelFont, ...(dim ? [foregroundStyle(colors.fadedTitle)] : []), lineLimit(large ? 5 : 4), truncationMode('middle')]}>{title}</Text>
        <Subtitle subtitle={subtitle} pinned={pinned} dim={dim} lines={large ? 2 : 1} />
      </VStack>
    </VStack>
  </Button>;
  // A long press shows what can be done with it, as on a song row, rather than opening it.
  return actions?.length
    ? <ActionMenu trigger="longPress" entries={menuEntries(actions)} onSelect={title => runAction(actions, title)} anchor={button} />
    : button;
}

export function CollectionRow({ href, preview, ...props }: CollectionButtonProps) {
  return <Host ignoreSafeArea="container" matchContents={{ vertical: true }}>
    <ZoomLink href={href} preview={preview}><RowButton {...props} /></ZoomLink>
  </Host>;
}

function RowButton({ title, subtitle, cover, size, dim, pinned, onPress, onSelect, actions }: LinkedButtonProps<CollectionButtonProps>) {
  const colors = useColors();
  const menu = actions?.length ? menuEntries(actions) : null;
  const select = (title: string) => actions && runAction(actions, title);
  const button = <Button modifiers={[plainButton, accessibilityLabel(collectionLabel({ title, subtitle, pinned }))]} onPress={() => { onSelect?.(); onPress?.(); }}>
    <HStack spacing={12} modifiers={[padding({ vertical: 7 }), hitShape]}>
      <HostedCover cover={cover} size={size} zoom dim={dim} />
      <VStack alignment="leading" spacing={3}>
        {/* Cut in the middle, as on tiles: editions differ at the end of a title. */}
        <Text modifiers={[labelFont, ...(dim ? [foregroundStyle(colors.fadedTitle)] : []), lineLimit(2), truncationMode('middle')]}>{title}</Text>
        <Subtitle subtitle={subtitle} pinned={pinned} dim={dim} lines={1} />
      </VStack>
      <Spacer minLength={4} />
      {!menu && <Symbol name="chevron.right" size={12} color={colors.muted} />}
    </HStack>
  </Button>;
  return <VStack spacing={0}>
    {menu ? <HStack spacing={0}>
      <ActionMenu trigger="longPress" entries={menu} onSelect={select} anchor={button} />
      <ActionMenu trigger="tap" entries={menu} onSelect={select} anchor={<Symbol name="ellipsis" size={19} color={colors.muted} />}
        modifiers={[plainButton, menuIndicator('hidden'), accessibilityLabel(`More options for ${title}`), frame({ width: 44, height: 44 }), hitShape]} />
    </HStack> : button}
    <Divider modifiers={[padding({ leading: size + 12 })]} />
  </VStack>;
}

export function GenreGrid({ items, columns = 2 }: GenreGridProps) {
  return <TileGrid items={items} columns={columns} verticalSpacing={12} render={item => <GenreTileButton {...item} />} />;
}

function TileGrid<T extends { id: string }>({ items, columns, verticalSpacing, render }: {
  items: readonly T[]; columns: number; verticalSpacing: number; render: (item: T) => React.ReactElement;
}) {
  const rows = Array.from({ length: Math.ceil(items.length / columns) },
    (_, index) => items.slice(index * columns, (index + 1) * columns));
  // React Native handles screen insets. Keep the grid anchored while its host scrolls through them.
  return <Host alignment="topLeading" ignoreSafeArea="container" matchContents={{ vertical: true }}>
    <Grid alignment="topLeading" horizontalSpacing={12} verticalSpacing={verticalSpacing}>
      {rows.map(row => <Grid.Row key={row[0].id}>
        {row.map(item => <Fragment key={item.id}>{render(item)}</Fragment>)}
      </Grid.Row>)}
    </Grid>
  </Host>;
}

function GenreTileButton({ title, color, width, cover, onPress }: GenreCardProps) {
  return <Button onPress={onPress} modifiers={[plainButton, accessibilityLabel(`Browse ${title}`)]}>
    {/* At least 106 tall, taller when the name needs it: a large text size wraps it instead of cutting it. */}
    <ZStack alignment="bottomTrailing" modifiers={[
      frame({ minWidth: width, maxWidth: width, minHeight: 106 }), background(color), clipShape('roundedRectangle', radii.row), hitShape,
    ]}>
      <ZStack modifiers={[rotationEffect(19), offset({ x: 8, y: 16 })]}>
        <HostedCover cover={cover} size={85} />
      </ZStack>
      <Text modifiers={[font({ textStyle: 'headline' }), foregroundStyle('#F5F2FF'), padding({ top: 12, leading: 12, trailing: 8, bottom: 12 }),
        frame({ maxWidth: Infinity, alignment: 'topLeading' }), fixedSize({ horizontal: false, vertical: true }),
        frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: 'topLeading' }), shadow({ radius: 6, color: '#00000080' })]}>{title}</Text>
    </ZStack>
  </Button>;
}

const styles = StyleSheet.create({
  search: { height: 46 },
  title: { flex: 1 },
  gridRow: { marginBottom: 19 },
});
