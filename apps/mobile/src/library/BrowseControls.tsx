import type { AlbumNavProps } from './AlbumButtons';
import type { Artwork } from '@squirmy/contracts';
import type { Href } from 'expo-router';
import type { PagePreview } from '../data/handoff';
import { useArtworkPreview } from '../data/artworkPreview';
import { useImperativeHandle, useRef, useState, type ComponentRef, type ReactElement, type Ref } from 'react';
import { Pressable, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useMenuSheet } from '../MenuSheet';
import { DownloadMarkIcon } from '../downloads/DownloadMarkIcon';
import { useCollectionDownload } from '../downloads/DownloadsProvider';
import { collectionMark, downloadStatus, type DownloadMark } from '../downloads/model';
import { Icon } from '../ui';
import { isAccessibilitySize } from '../fontScale';
import {
  Button, DropdownMenu, IconButton, SearchBar, Text, haptics, listPressDelay, shape, state, tileColor, useM3Colors, useM3Scheme, withAlpha, type MenuEntry,
} from '../material';
import { collectionLabel } from './collectionLabel';
import { libraryViewLabels, type GridSize, type LibraryViewOption } from './gridLayout';
import { tileLines } from './tileLines';
import { radii, unavailableOpacity } from '../theme';
import { ZoomLink, ZoomSource } from './ZoomLink';

export type SearchHandle = Pick<ComponentRef<typeof TextInput>, 'focus' | 'blur'> & { setText: (text: string) => void };

export type SearchFieldProps = {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  autoFocus?: boolean;
  inputRef?: Ref<SearchHandle>;
  /** The field took the keyboard (true), or gave it up. */
  onFocusChange?: (focused: boolean) => void;
  /** iOS: a ✕ beside the field while it has the keyboard, which empties it and puts the keyboard away (Search's field). */
  cancels?: boolean;
};

/** `tonal` (Android): a labelled tonal button, for a page's main way to make something (New playlist). */
/** `muted`: a titled button in the muted colour, as a section title's See All is (iOS). */
export type BrowseButtonProps = { label: string; icon?: string; title?: string; glass?: boolean; tonal?: boolean; muted?: boolean; onPress: () => void };
export type FilterProps<T extends string> = { options: readonly T[]; value: T; onChange: (option: T) => void };
/** `sizes`: the grid sizes the window offers (`gridSizesFor`). */
export type LibraryViewMenuProps = { sizes: readonly GridSize[]; value: LibraryViewOption; onChange: (option: LibraryViewOption) => void };
/** A group of a title menu's options, under its own heading when it has a `title`. */
export type TitleMenuSection<T extends string> = { title?: string; options: readonly T[] };
/**
 * A page title that chooses what the page shows. `title` names the choice (in a playlist folder,
 * the folder's name); `label` names an option in the menu, the option itself unless given;
 * `hint` says what choosing does, for VoiceOver.
 */
export type TitleMenuProps<T extends string> = {
  title: string; hint: string; sections: readonly TitleMenuSection<T>[]; value: T; onChange: (option: T) => void; label?: (option: T) => string;
  /** iOS: an SF Symbol beside an option in the menu. */
  icon?: (option: T) => string | undefined;
  /** iOS: beside the iPad's tabs (`tabTitleRow`): one line, at the size the row takes. */
  inline?: boolean;
  /** Match a section heading when choosing a list inside a page. */
  section?: boolean;
};
/** An entry of a row's menu. `icon` is an SF Symbol name. `destructive`: it deletes something, and is drawn in red. */
/** `quick`: one of the few actions a menu is mostly opened for (play, shuffle, queue), drawn as a button row atop Android's sheets. */
export type RowAction = {
  title: string; icon: string; onPress: () => void; destructive?: boolean; quick?: boolean;
  /** What a collection page offers beside its menu too, as a button under its header (Android: a custom mix's Edit mix). */
  featured?: boolean;
  /** iOS: a submenu of these in place of `onPress` (Share's link lifetimes, `useShareChoices`). */
  children?: readonly RowAction[];
  /**
   * iOS: a submenu of these choices in place of `onPress`, the one in force checked, each group
   * under its heading (an album's Audio Format).
   */
  choices?: readonly RowChoiceGroup[];
};
/** A group of an action's choices (`RowAction.choices`), as a nav button's (`AlbumNavProps.choices`). */
export type RowChoiceGroup = {
  heading?: string;
  options: readonly { id: string; title: string; subtitle?: string; checked?: boolean; onPress: () => void }[];
};
/**
 * A collection that opens `href` when pressed. On iOS the page zooms out of its cover. `dim`
 * grays it: the cover fades, and the title and subtitle take the faded colors, which stay
 * readable. `onSelect` runs as it opens. `actions` give it a menu: a long press, and on a row
 * the ellipsis that replaces its chevron. `pinned` puts a pin before the subtitle.
 */
export type CollectionButtonProps = {
  title: string; subtitle: string; cover: ReactElement; size: number; href: Href; dim?: boolean;
  onSelect?: () => void; actions?: readonly RowAction[]; pinned?: boolean;
  /** Downloaded collections only. A track in the streaming cache isn't a download. */
  downloadId?: string | null;
  /** The collection's summary, which the page it opens draws its header from at once (`Collection.preview`). */
  preview?: PagePreview;
};
/** The button a `ZoomLink` wraps. The link supplies `onPress`. */
/** What a `ZoomLink` hands its button: the tap, and a finger landing on it (which starts loading the page). */
export type LinkedButtonProps<T> = Omit<T, 'href' | 'preview'> & { onPress?: () => void; onTouchStart?: () => void };
/** `cover` is drawn by React Native; iOS draws `artwork` natively. */
export type GenreCardProps = {
  title: string; color: string; width: number; cover: ReactElement; artwork?: Artwork | null; onPress: () => void;
  /** Android: the genre's page, which grows out of the card (its container transform) in place of `onPress`. */
  href?: Href;
  /** Gray, as an unavailable tile is: offline, where only the server has the genre's page. */
  dim?: boolean;
};
/** One row of a grid of collections; a long grid is a virtualized list of these. */
/** `gap`: between the tiles (`gridLayout`), which fills the row on iOS; Android keeps its own. */
export type CollectionGridRowProps = { items: readonly (CollectionButtonProps & { id: string })[]; gap?: number };
/** `columns`: two, or one when large text needs the width. */
export type GenreGridProps = { items: readonly (GenreCardProps & { id: string })[]; columns?: number };

/*
 * Android's browse controls, in Material 3 Expressive (src/material): the search bar, text and
 * icon buttons, anchored dropdown menus for the sort, the view and a title's choices, and the
 * tiles, rows and genre cards of Home, Library and Search. iOS draws its own (`.ios.tsx`).
 */

/** Material's search bar, for finding within a page (the Library's search). */
export function SearchField({ value, onChange, placeholder, autoFocus, inputRef }: SearchFieldProps) {
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  useImperativeHandle(inputRef, () => ({
    focus: () => field.current?.focus(),
    blur: () => field.current?.blur(),
    setText: onChange,
  }), [onChange]);
  return <SearchBar inputRef={field} value={value} onChangeText={onChange} placeholder={placeholder} accessibilityLabel={placeholder}
    autoFocus={autoFocus} autoCorrect={false} autoCapitalize="none" />;
}

/**
 * A text button (with `title`), or a standard icon button. "See all ›" is the text alone, as
 * Material's text buttons go without a trailing chevron.
 */
export function BrowseButton({ label, icon, title, tonal, onPress }: BrowseButtonProps) {
  if (title) {
    return <Button variant={tonal ? 'tonal' : 'text'} label={title} accessibilityLabel={label} icon={icon === 'chevron.right' ? undefined : icon} onPress={onPress} />;
  }
  return <IconButton icon={icon ?? 'ellipsis'} accessibilityLabel={label} onPress={onPress} />;
}

/** iOS: a tab's buttons in its top bar, as one glass group. Android's tabs have their app bar's actions instead. */
/** Each button runs `onPress`, or opens its `choices` as a menu (iOS: sort and view under ⋯). */
export type BarButtonsProps = { buttons: readonly Pick<AlbumNavProps, 'icon' | 'label' | 'onPress' | 'choices'>[] };
export function BarButtons(_props: BarButtonsProps) {
  return null;
}

/** iOS: the account button, the signed-in person's initial. Android's account button is in its app bar. */
export type AccountButtonProps = { name: string; onPress: () => void };
export function AccountButton(_props: AccountButtonProps) {
  return null;
}

/** A control that opens an anchored menu of `entries` (`DropdownMenu`). */
function useDropdown() {
  const anchor = useRef<ComponentRef<typeof View>>(null);
  const [open, setOpen] = useState(false);
  return { anchor, open, show: () => setOpen(true), hide: () => setOpen(false) };
}

/** The sort: a text button naming the order, opening an anchored menu with a check on the current one. */
export function LibrarySort<T extends string>({ options, value, onChange }: FilterProps<T>) {
  const menu = useDropdown();
  return <View ref={menu.anchor} collapsable={false} style={styles.sort}>
    <Button variant="text" icon="arrow.up.arrow.down" label={value} accessibilityLabel={`Sort library, ${value}`} accessibilityHint="Opens the sort orders"
      onPress={menu.show} />
    <DropdownMenu anchor={menu.anchor} visible={menu.open} onDismiss={menu.hide}
      entries={options.map(option => ({ title: option, selected: option === value, onPress: () => { haptics.segmentTick(); onChange(option); } }))} />
  </View>;
}

const viewIcons: Record<LibraryViewOption, string> = { large: 'square.grid.2x2', medium: 'square.grid.3x3', small: 'square.grid.4x3.fill', list: 'list.bullet' };

/** The grid/list button: an icon button showing the current view, opening a menu of the grid's sizes and the list. */
export function LibraryViewMenu({ sizes, value, onChange }: LibraryViewMenuProps) {
  const menu = useDropdown();
  return <View ref={menu.anchor} collapsable={false}>
    <IconButton icon={viewIcons[value]} accessibilityLabel={`View, ${libraryViewLabels[value]}`} accessibilityHint="Opens the views" onPress={menu.show} />
    <DropdownMenu anchor={menu.anchor} visible={menu.open} onDismiss={menu.hide}
      entries={([...sizes, 'list'] as const).map(option => ({
        title: libraryViewLabels[option], icon: viewIcons[option], selected: option === value, onPress: () => onChange(option),
      }))} />
  </View>;
}

/** A page's large title that is also a menu of what the page shows: an anchored menu, its sections under their headings. */
export function TitleMenu<T extends string>({ title, hint, sections, value, onChange, label = String, section = false }: TitleMenuProps<T>) {
  const colors = useM3Colors();
  const menu = useDropdown();
  const entries = sections.flatMap(section => section.options.map((option, index): MenuEntry => ({
    title: label(option), selected: option === value, heading: index === 0 ? section.title : undefined, onPress: () => onChange(option),
  })));
  return <View ref={menu.anchor} collapsable={false} style={styles.titleSlot}>
    <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityHint={hint} onPress={menu.show}
      android_ripple={{ color: withAlpha(colors.onSurface, state.pressed * 1.6), foreground: true }} style={styles.titleMenu}>
      <Text variant={section ? 'titleLargeEmphasized' : 'displaySmallEmphasized'} numberOfLines={2} style={styles.shrink}>{title}</Text>
      <Icon name="chevron.down" size={section ? 20 : 28} color={colors.onSurfaceVariant} />
    </Pressable>
    <DropdownMenu anchor={menu.anchor} visible={menu.open} onDismiss={menu.hide} entries={entries} />
  </View>;
}

export type TileActionProps = LinkedButtonProps<CollectionButtonProps> & { busy?: boolean; disabled?: boolean };

export function CollectionTile(props: CollectionButtonProps | TileActionProps) {
  if ('href' in props && props.href !== undefined) {
    const { href, preview, ...tile } = props;
    return <ZoomLink href={href} preview={preview}><TileButton {...tile} /></ZoomLink>;
  }
  return <TileButton {...props} />;
}

/**
 * The corners a tile's cover is drawn with (an artist's is round), which the page it opens
 * starts its container transform from. A tile's frame rounds a square cover to `frame`.
 */
function coverRadius(cover: ReactElement, size: number, frame: number): number {
  const { item, radius } = cover.props as { item?: { round?: boolean }; radius?: number };
  return item?.round ? size / 2 : Math.min(frame, radius ?? frame);
}

/** A menu of `actions` under `title`, for a long press: `open` is undefined when there are none. */
function useActionMenu(title: string, actions: readonly RowAction[] | undefined) {
  const menu = useMenuSheet();
  return {
    open: actions?.length ? () => { haptics.longPress(); menu.open(title, actions); } : undefined,
    sheet: menu.sheet,
  };
}

/** Android's download_done icon promises the entire collection. Flag missing songs separately. */
function useDownloadBadge(id: string | null | undefined) {
  const download = useCollectionDownload(id);
  const mark: DownloadMark | null = download?.state === 'incomplete'
    ? { symbol: 'exclamationmark.circle', tone: 'quiet' } : collectionMark(download);
  const label = !download ? undefined : download.state === 'done' && !download.gone ? 'Downloaded' : downloadStatus(download).text;
  return { mark, label };
}

/** Pins and download status share a line with the subtitle, as on song rows. */
function Subtitle({ subtitle, pinned, mark, dim, lines }: { subtitle: string; pinned?: boolean; mark: DownloadMark | null; dim?: boolean; lines: number }) {
  const colors = useM3Colors();
  const tone = dim ? withAlpha(colors.onSurfaceVariant, 0.7) : colors.onSurfaceVariant;
  const text = <Text variant="bodyMedium" color={tone} numberOfLines={lines} style={styles.shrink}>{subtitle}</Text>;
  return pinned || mark ? <View style={styles.pinnedLine}>
    {pinned && <Icon name="pin.fill" size={14} color={colors.primary} />}
    {mark && <DownloadMarkIcon mark={mark} size={14} />}
    {text}
  </View> : text;
}

/**
 * A few large cards' press: the ripple (Android's own, on the render thread) and the card easing
 * down a little, as a CSS transition Reanimated runs on the UI thread. Tiles, of which a grid has
 * hundreds, take the ripple and the scale without the transition: no animated view per tile.
 */
const pressScale = { transitionProperty: 'transform', transitionDuration: 160, transitionTimingFunction: 'ease-out' } as const;

function TileButton({ title, subtitle, cover, size, dim, pinned, downloadId, onPress, onTouchStart, actions, busy, disabled }: TileActionProps) {
  const colors = useM3Colors();
  const menu = useActionMenu(title, actions);
  const lines = tileLines(isAccessibilitySize(useWindowDimensions().fontScale));
  const { mark, label } = useDownloadBadge(downloadId);
  return <Pressable accessibilityRole="button" accessibilityLabel={collectionLabel({ title, subtitle, pinned, download: label })} onPress={onPress} onLongPress={menu.open}
    onTouchStart={onTouchStart} disabled={disabled} unstable_pressDelay={listPressDelay} accessibilityState={{ busy, disabled }}
    android_ripple={{ color: withAlpha(colors.onSurface, state.pressed * 1.6), foreground: true }}
    style={[styles.tile, { width: size }]}>
    {({ pressed }) => <View style={pressed && styles.tilePressed}>
      <ZoomSource radius={coverRadius(cover, size, shape.medium)} style={[styles.tileCover, dim && styles.dim]}>{cover}</ZoomSource>
      <View style={styles.tileText}>
        <Text variant="titleSmall" color={dim ? withAlpha(colors.onSurface, 0.6) : colors.onSurface} numberOfLines={lines.title}>{title}</Text>
        <Subtitle subtitle={subtitle} pinned={pinned} mark={mark} dim={dim} lines={lines.subtitle} />
      </View>
      {menu.sheet}
    </View>}
  </Pressable>;
}

export function CollectionGridRow({ items }: CollectionGridRowProps) {
  return <View style={styles.collectionGrid}>
    {items.map(({ id, ...item }) => <CollectionTile key={id} {...item} />)}
  </View>;
}

export function CollectionRow({ href, preview, ...props }: CollectionButtonProps) {
  return <ZoomLink href={href} preview={preview}><RowButton {...props} /></ZoomLink>;
}

/**
 * A list row, laid out as a song row is (`songListRows.tsx`) so the two line up in one list
 * (search results, a library list with songs): the cover 16 dp in, the title (bodyLarge,
 * emphasized) over the subtitle 16 dp after it, and the menu's button in the
 * same 44 dp column at the end (empty when there is no menu). No separators, as between song rows.
 */
function RowButton({ title, subtitle, cover, size, dim, pinned, downloadId, onPress, onTouchStart, onSelect, actions }: LinkedButtonProps<CollectionButtonProps>) {
  const colors = useM3Colors();
  const { open: menu, sheet } = useActionMenu(title, actions);
  const { mark, label } = useDownloadBadge(downloadId);
  const lines = isAccessibilitySize(useWindowDimensions().fontScale) ? 2 : 1;
  return <Pressable accessibilityRole="button" accessibilityLabel={collectionLabel({ title, subtitle, pinned, download: label })}
    onPress={() => { onSelect?.(); onPress?.(); }} onTouchStart={onTouchStart} onLongPress={menu} unstable_pressDelay={listPressDelay}
    android_ripple={{ color: withAlpha(colors.onSurface, state.pressed * 1.6), foreground: true }}
    style={styles.collectionRow}>
    <ZoomSource radius={coverRadius(cover, size, radii.tile)} style={dim && styles.dim}>{cover}</ZoomSource>
    <View style={styles.rowText}>
      <Text variant="bodyLargeEmphasized" color={dim ? withAlpha(colors.onSurface, 0.6) : colors.onSurface} numberOfLines={lines}>{title}</Text>
      <Subtitle subtitle={subtitle} pinned={pinned} mark={mark} dim={dim} lines={lines} />
    </View>
    {menu
      ? <Pressable onPress={menu} accessibilityRole="button" accessibilityLabel={`More options for ${title}`}
        android_ripple={{ color: withAlpha(colors.onSurfaceVariant, 0.12), borderless: true, radius: 20 }} style={styles.rowMenu}>
        <Icon name="ellipsis.vertical" size={24} color={colors.onSurfaceVariant} />
      </Pressable>
      // Without a menu (offline), the column stays empty: Android's rows have no disclosure chevron.
      : <View style={styles.rowMenu} />}
    {sheet}
  </Pressable>;
}

/**
 * A genre's card: its name over a corner of a cover, on the cover's dominant colour at full
 * chroma (`tileColor`), deep enough for its white name at 4.5:1 in light and dark, as iOS's
 * art-coloured tiles are, rather than a pastel container that greys the art.
 */
function GenreCard({ href, onPress, ...card }: GenreCardProps) {
  return href ? <ZoomLink href={href}><GenreButton {...card} /></ZoomLink> : <GenreButton {...card} onPress={onPress} />;
}

/**
 * The card itself, the source of its page's container transform: the page's header band is
 * the card's colour, so the card grows into it (`CollectionGridPage`'s `band`).
 */
function GenreButton({ title, width, cover, artwork: original, dim, onPress }: Omit<GenreCardProps, 'href' | 'onPress'> & { onPress?: () => void }) {
  const artwork = useArtworkPreview(original);
  const { dark } = useM3Scheme();
  // Offline, the card's colour greys and its cover fades, at the same tone, so the white name on
  // it keeps its contrast rather than fading with the card.
  const fill = tileColor(artwork?.thumbhash, artwork?.color, dark, dim);
  // Taller with larger text, so the name keeps its line clear of the cover tucked into the corner below it.
  const { fontScale } = useWindowDimensions();
  return <Pressable accessibilityRole="button" accessibilityLabel={`Browse ${title}`} onPress={onPress}
    android_ripple={{ color: withAlpha('#FFFFFF', state.pressed * 2), foreground: true }}
    style={[styles.genre, { width, minHeight: genreHeight + genreTitleLine * (Math.min(fontScale, 2) - 1) }]}>
    {({ pressed }) => <ZoomSource radius={shape.large} style={[styles.genreFill, { backgroundColor: fill }]}>
      <Animated.View style={[styles.genreBody, pressScale, { transform: [{ scale: pressed ? 0.97 : 1 }] }]}>
        <View pointerEvents="none" style={[styles.genreCover, dim && styles.dim]}>{cover}</View>
        <Text variant="titleMediumEmphasized" color="#FFFFFF" numberOfLines={2}>{title}</Text>
      </Animated.View>
    </ZoomSource>}
  </Pressable>;
}

const genreHeight = 112;
const genreTitleLine = 24;

export function GenreGrid({ items }: GenreGridProps) {
  return <View style={styles.genreGrid}>
    {items.map(({ id, ...item }) => <GenreCard key={id} {...item} />)}
  </View>;
}

const styles = StyleSheet.create({
  dim: { opacity: unavailableOpacity },
  flex: { flex: 1 },
  shrink: { flexShrink: 1 },
  sort: { marginStart: -12 },
  titleSlot: { flex: 1, alignItems: 'flex-start' },
  titleMenu: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 48, flexShrink: 1, borderRadius: shape.medium, overflow: 'hidden' },
  tile: { borderRadius: shape.medium, overflow: 'hidden' },
  tileCover: { borderRadius: shape.medium, overflow: 'hidden' },
  tilePressed: { transform: [{ scale: 0.97 }] },
  tileText: { paddingTop: 8, paddingBottom: 4, gap: 2 },
  pinnedLine: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  // The song row's geometry (`songListRows.tsx`), so the two line up in a mixed list (search results).
  collectionRow: { minHeight: 64, flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 4, gap: 16 },
  rowText: { flex: 1, justifyContent: 'center', paddingVertical: 8 },
  rowMenu: { width: 44, height: 48, alignItems: 'center', justifyContent: 'center' },
  collectionGrid: { flexDirection: 'row', columnGap: 12, marginBottom: 16 },
  genreGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  genre: { borderRadius: shape.large, overflow: 'hidden' },
  genreFill: { flex: 1, borderRadius: shape.large, overflow: 'hidden' },
  genreBody: { flex: 1, padding: 16 },
  genreCover: { position: 'absolute', bottom: -30, right: -10, transform: [{ rotate: '19deg' }] },
});
