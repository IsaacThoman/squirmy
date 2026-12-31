import { memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Divider, Host, HStack, Image, RNHostView, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, disabled, font, foregroundStyle, frame, lineLimit, menuIndicator, padding, truncationMode,
} from '@expo/ui/swift-ui/modifiers';
import { isLiquidGlassAvailable } from 'expo-glass-effect';
import { Pressable, StyleSheet, Text as RNText, useWindowDimensions, View } from 'react-native';
import { BrowseButtonView, GenreGridView, SearchFieldView, SortMenuView, TitleMenuView } from '../../modules/lists/controls';
import { artTone, headingTitle } from '@squirmy/client-core';
import { useArtworkSources } from '../data/artwork';
import { useGenrePreviews } from '../data/artworkPreview';
import { displayFontScale } from '../fontScale';
import { ActionMenu } from '../native/ActionMenu';
import { findRowAction, rowMenuEntries } from '../native/menuEntries';
import { Symbol, hitShape, plainButton } from '../native/Controls';
import type {
  AccountButtonProps, BarButtonsProps, BrowseButtonProps, CollectionButtonProps, CollectionGridRowProps, FilterProps, GenreGridProps, LibraryViewMenuProps, LinkedButtonProps, RowAction,
  SearchFieldProps, TileActionProps, TitleMenuProps,
} from './BrowseControls';
import { collectionLabel } from './collectionLabel';
import { largeTextScale, libraryViewIcons, libraryViewTitles, wrapGridScale, type LibraryViewOption } from './gridLayout';
import { iosTileLines } from './tileLines';
import { radii, unavailableOpacity, useColors } from '../theme';
import { onKeyboardDismiss } from '../keyboard';
import { NavGroup } from './NavGroup';
import { tabRowTitleSize } from './tabTitleRow';
import { ZoomLink, ZoomSource } from './ZoomLink';

const footnote = font({ textStyle: 'footnote' });
const labelFont = font({ textStyle: 'subheadline', weight: 'semibold' });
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
/** The system's large title, in points at the default text size. */
const largeTitleSize = 34;
/** iOS's names for the views, with their symbols. */
const viewLabels = libraryViewTitles;

/**
 * The search field, drawn natively (`SearchFieldView`): it keeps its own text as the person types
 * and says each change (`onChange`); `inputRef` focuses it, puts the keyboard away, or sets its
 * text.
 */
export function SearchField({ value, onChange, placeholder, autoFocus, inputRef, onFocusChange, cancels }: SearchFieldProps) {
  const colors = useColors();
  const [initialText] = useState(value);
  const [requests, setRequests] = useState<{ focus: number; blur: number; text?: { request: number; text: string } }>({ focus: 0, blur: 0 });
  const focused = useRef(Boolean(autoFocus));
  useImperativeHandle(inputRef, () => ({
    focus: () => setRequests(last => ({ ...last, focus: last.focus + 1 })),
    blur: () => setRequests(last => ({ ...last, blur: last.blur + 1 })),
    setText: (text: string) => {
      setRequests(last => ({ ...last, text: { request: (last.text?.request ?? 0) + 1, text } }));
      onChange(text);
    },
  }), [onChange]);
  useEffect(() => onKeyboardDismiss(() => {
    if (focused.current) setRequests(last => ({ ...last, blur: last.blur + 1 }));
  }), []);
  return <Host ignoreSafeArea="container" style={styles.search}>
    {SearchFieldView && <SearchFieldView placeholder={placeholder} initialText={initialText} autoFocus={autoFocus} textRequest={requests.text}
      focusRequest={requests.focus} blurRequest={requests.blur} cancels={cancels} surfaceColor={colors.surface} textColor={colors.text}
      mutedColor={colors.muted} radius={radii.row} onChangeText={event => onChange(event.nativeEvent.text)}
      onFocusChange={event => {
        focused.current = event.nativeEvent.focused;
        onFocusChange?.(event.nativeEvent.focused);
      }} />}
  </Host>;
}

export function BrowseButton({ label, icon, title, glass, muted, onPress }: BrowseButtonProps) {
  const colors = useColors();
  return <Host ignoreSafeArea="container" matchContents>
    {BrowseButtonView && <BrowseButtonView label={label} icon={icon} title={title} glass={Boolean(glass) && isLiquidGlassAvailable()}
      textColor={colors.text} accentColor={muted ? colors.muted : colors.accent} onButtonPress={onPress} />}
  </Host>;
}

/**
 * A tab's buttons in its top bar: plain symbols on one glass capsule, as a navigation bar groups
 * neighbouring items (`NavGroup`).
 */
/**
 * The page's bar buttons as one glass group. The page builds them afresh each render, so the group
 * (its menus' SwiftUI entries among them) redraws only when what it shows changes; its buttons and
 * choices run the page's latest handlers.
 */
export function BarButtons({ buttons }: BarButtonsProps) {
  const latest = useRef(buttons);
  useLayoutEffect(() => { latest.current = buttons; });
  const shown = barButtonsShown(buttons);
  const stable = useMemo(() => buttons.map((button, index) => ({
    icon: button.icon, label: button.label,
    onPress: button.onPress && (() => latest.current[index]?.onPress?.()),
    choices: button.choices?.map((group, groupIndex) => ({
      heading: group.heading,
      options: group.options.map((option, optionIndex) => ({
        ...option, onPress: () => latest.current[index]?.choices?.[groupIndex]?.options[optionIndex]?.onPress(),
      })),
    })),
  // `shown` stands for everything the group draws from `buttons`.
  })), [shown]);
  return <StillNavGroup buttons={stable} />;
}

const StillNavGroup = memo(NavGroup);

/** What a group of bar buttons draws: their symbols, labels and choices, not their handlers. */
function barButtonsShown(buttons: BarButtonsProps['buttons']): string {
  return JSON.stringify(buttons.map(button => [button.icon, button.label, Boolean(button.onPress),
    button.choices?.map(group => [group.heading, group.options.map(option => [option.id, option.title, option.subtitle, option.icon, option.checked])])]));
}

/**
 * The account button: the signed-in person's initial on a plain circle, with no glass of its
 * own, as Apple's apps show the account in their top bar.
 */
export function AccountButton({ name, onPress }: AccountButtonProps) {
  const colors = useColors();
  const letter = [...name.trim()][0]?.toLocaleUpperCase() ?? '?';
  return <Pressable accessibilityRole="button" accessibilityLabel="Account" hitSlop={4} onPress={onPress}
    style={({ pressed }) => [styles.account, pressed && styles.accountPressed]}>
    <View style={[styles.monogram, { backgroundColor: colors.muted }]}>
      <RNText maxFontSizeMultiplier={1} style={styles.monogramText}>{letter}</RNText>
    </View>
  </Pressable>;
}

export function LibrarySort<T extends string>({ options, value, onChange }: FilterProps<T>) {
  const colors = useColors();
  // Title case, as the system's menus are ("Recently Played").
  const entries = useMemo(() => options.map(option => ({ value: option, label: headingTitle(option) })), [options]);
  return <Host ignoreSafeArea="container" matchContents>
    {SortMenuView && <SortMenuView options={entries} value={value} mutedColor={colors.muted} onSelect={event => onChange(event.nativeEvent.value as T)} />}
  </Host>;
}

/**
 * The grid/list button, a menu of the grid's tile sizes, then the list, each with its symbol and
 * the one in use checked. It looks as `BrowseButton` does, showing the view in use.
 */
export function LibraryViewMenu({ sizes, value, onChange }: LibraryViewMenuProps) {
  const colors = useColors();
  const entry = (option: LibraryViewOption) => ({ id: option, title: viewLabels[option], icon: libraryViewIcons[option], ...option === value ? { checked: true } : {} });
  const entries = useMemo(() => [
    { id: 'grids', title: '', inline: true, children: sizes.map(entry) },
    { id: 'lists', title: '', inline: true, children: [entry('list')] },
  ], [sizes, value]);
  return <Host ignoreSafeArea="container" matchContents>
    <ActionMenu trigger="tap" entries={entries} onSelect={id => onChange(id as LibraryViewOption)}
      anchor={<Image systemName={value === 'list' ? 'list.bullet' : 'square.grid.2x2'} size={19} color={colors.text}
        modifiers={[frame({ width: 44, height: 44 }), hitShape]} />}
      modifiers={[plainButton, menuIndicator('hidden'), accessibilityLabel(`View, ${viewLabels[value]}`)]} />
  </Host>;
}

/**
 * A page's large title that is also a menu of what the page shows: tapping it lists the
 * `sections`' options, and the title names the one chosen. It is as large as the other pages'
 * titles, and grows with the reader's text size as far as they do.
 */
export function TitleMenu<T extends string>({ title, hint, sections, value, onChange, label = String, icon, inline = false, section = false }: TitleMenuProps<T>) {
  const colors = useColors();
  const { fontScale } = useWindowDimensions();
  // Beside the iPad's tabs the title keeps to their row: it shrinks with the text size, never grows.
  const size = inline ? tabRowTitleSize * Math.min(fontScale, 1) : (section ? 22 : largeTitleSize) * Math.min(fontScale, displayFontScale);
  const menu = useMemo(() => sections.map(section => ({
    ...section.title ? { title: section.title } : {},
    options: section.options.map(option => ({ value: option, label: label(option), ...icon?.(option) ? { icon: icon(option) } : {} })),
  })), [icon, label, sections]);
  return <Host ignoreSafeArea="container" matchContents={{ vertical: true }} style={styles.title}>
    {TitleMenuView && <TitleMenuView title={title} hint={hint} size={size} singleLine={inline} sections={menu} value={value} textColor={colors.text} chevronColor={colors.muted}
      onSelect={event => onChange(event.nativeEvent.value as T)} />}
  </Host>;
}


/**
 * A React Native cover inside SwiftUI. With `zoom`, the linked page grows out of it. A `dim`
 * cover fades; the title and subtitle beside it keep their colours, so what can't play now is
 * still read at a glance (as the native list's tiles do).
 */
function HostedCover({ cover, size, zoom, dim }: { cover: React.ReactElement; size: number; zoom?: boolean; dim?: boolean }) {
  const frame = { width: size, height: size, opacity: dim ? unavailableOpacity : 1 };
  return <RNHostView matchContents>
    {zoom ? <ZoomSource style={frame}>{cover}</ZoomSource> : <View style={frame}>{cover}</View>}
  </RNHostView>;
}

function runAction(actions: readonly RowAction[], title: string) {
  findRowAction(actions, title)?.onPress();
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
export function CollectionGridRow({ items, gap = gridGap }: CollectionGridRowProps) {
  const { fontScale } = useWindowDimensions();
  // The height of most rows, until SwiftUI has measured this one and its height replaces this.
  // Before that, React Native lays the row's views out in a column, a cover above each other
  // cover, about twice the row's height: the list then took a few new rows for a screenful,
  // dropped the others it had just mounted, and mounted them again once the rows shrank, which
  // doubled the tiles a fling mounted. The closer the guess, the fewer rows the list mounts that
  // it then finds it did not need.
  const estimate = (items[0]?.size ?? 0) + tileSpacing + titleSpacing + typicalText * fontScale;
  return <Host ignoreSafeArea="container" matchContents={{ vertical: true }} style={[styles.gridRow, { height: estimate }]}>
    <HStack alignment="top" spacing={gap} modifiers={[frame({ maxWidth: Infinity, alignment: 'topLeading' })]}>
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
function Subtitle({ subtitle, pinned, lines }: { subtitle: string; pinned?: boolean; lines: number }) {
  const colors = useColors();
  const text = <Text modifiers={[footnote, foregroundStyle(colors.muted), lineLimit(lines)]}>{subtitle}</Text>;
  return pinned ? <HStack spacing={4}><Symbol name="pin.fill" size={10} color={colors.muted} />{text}</HStack> : text;
}

function TileButton({ title, subtitle, cover, size, dim, pinned, onPress, actions, disabled: off, zoom }: TileActionProps & { zoom?: boolean }) {
  const lines = iosTileLines(wrapGridScale(useWindowDimensions().fontScale) >= largeTextScale);
  const button = <Button modifiers={[plainButton, accessibilityLabel(collectionLabel({ title, subtitle, pinned })), disabled(Boolean(off))]} onPress={onPress}>
    <VStack alignment="leading" spacing={tileSpacing} modifiers={[frame({ width: size, alignment: 'leading' }), hitShape]}>
      <HostedCover cover={cover} size={size} zoom={zoom} dim={dim} />
      <VStack alignment="leading" spacing={titleSpacing}>
        {/* Cut at the end, as Apple's titles are, once it has wrapped as far as it may (`iosTileLines`). */}
        <Text modifiers={[labelFont, lineLimit(lines.title), truncationMode('tail')]}>{title}</Text>
        <Subtitle subtitle={subtitle} pinned={pinned} lines={lines.subtitle} />
      </VStack>
    </VStack>
  </Button>;
  // A long press shows what can be done with it, as on a song row, rather than opening it.
  return actions?.length
    ? <ActionMenu trigger="longPress" entries={rowMenuEntries(actions)} onSelect={title => runAction(actions, title)} anchor={button} />
    : button;
}

export function CollectionRow({ href, preview, ...props }: CollectionButtonProps) {
  return <Host ignoreSafeArea="container" matchContents={{ vertical: true }}>
    <ZoomLink href={href} preview={preview}><RowButton {...props} /></ZoomLink>
  </Host>;
}

function RowButton({ title, subtitle, cover, size, dim, pinned, onPress, onSelect, actions }: LinkedButtonProps<CollectionButtonProps>) {
  const colors = useColors();
  const menu = actions?.length ? rowMenuEntries(actions) : null;
  const select = (title: string) => actions && runAction(actions, title);
  const button = <Button modifiers={[plainButton, accessibilityLabel(collectionLabel({ title, subtitle, pinned }))]} onPress={() => { onSelect?.(); onPress?.(); }}>
    <HStack spacing={12} modifiers={[padding({ vertical: 7 }), hitShape]}>
      <HostedCover cover={cover} size={size} zoom dim={dim} />
      <VStack alignment="leading" spacing={3}>
        <Text modifiers={[labelFont, lineLimit(2), truncationMode('tail')]}>{title}</Text>
        <Subtitle subtitle={subtitle} pinned={pinned} lines={1} />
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

/** Search's genres, drawn natively (`GenreGridView`): one view for the grid and its covers. */
export function GenreGrid({ items: genres, columns = 2 }: GenreGridProps) {
  const items = useGenrePreviews(genres);
  const colors = useColors();
  const source = useArtworkSources();
  // The cover fills the card, so it is asked for at the card's width.
  const cards = useMemo(() => items.map(({ id, title, width, artwork, dim }) => {
    const cover = artwork ? source(artwork, width) : undefined;
    // The name's band takes one colour of the art, deep enough for white text (`artTone`).
    return { id, title, color: artTone(artwork), width, ...cover ? { cover } : {}, ...dim ? { dim } : {} };
  }), [items, source]);
  const press = useMemo(() => new Map(items.map(item => [item.id, item.onPress])), [items]);
  return <Host alignment="topLeading" ignoreSafeArea="container" matchContents={{ vertical: true }}>
    {GenreGridView && <GenreGridView items={cards} columns={columns} quietColor={colors.onAccent} radius={radii.card}
      onItemPress={event => press.get(event.nativeEvent.id)?.()} />}
  </Host>;
}

const styles = StyleSheet.create({
  search: { height: 46 },
  title: { flex: 1 },
  gridRow: { marginBottom: 19 },
  // 44 points to touch, the circle 36 across, as an avatar in a navigation bar.
  // The circle, not its tap area, meets the page's margin, as the other bar buttons' glass does.
  account: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -4 },
  accountPressed: { opacity: 0.6 },
  monogram: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  monogramText: { color: '#FFFFFF', fontSize: 17, fontWeight: '600' },
});
