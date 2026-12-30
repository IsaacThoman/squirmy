import { useRef, useState, type ComponentRef } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ProgressRing } from '../downloads/DownloadMarkIcon';
import { secondaryFontScale } from '../fontScale';
import {
  BarButtonBacking, BottomSheet, Button, DropdownMenu, IconButton, inkTone, ListItem, LoadingIndicator, MenuAnchor, QuickActions, SectionHeader, sheetEnd, sheetSurface, splitQuick, Text, Touchable,
  useBarOverArt, useM3Colors, useM3Scheme, type ModalBottomSheetRef,
} from '../material';
import { Icon } from '../ui';
import type { AlbumNavProps, AlbumPlaybackProps, NavChoice } from './AlbumButtons';
import type { RowAction } from './BrowseControls';
import { anchoredMenu, overflowMenu, type HeaderActionPlan } from './headerActions';
import { CollectionCover, type Collection } from './shared';

/**
 * Android's pieces of a collection page's header (`PageChrome.tsx`): the artist line, the
 * page's actions in its top app bar, and the sheets they open. Nothing here is used on iOS.
 */

const noLinks: readonly { name: string; open: () => void }[] = [];

/**
 * The artist under a title, in `primary` at a deep enough tone to read as type (`inkTone`: a
 * warm cover's mustard or lime `primary` is too faint on its pale page), at most two lines: a
 * link to their page, or to a choice of the credited artists. `small` (beside a long title)
 * steps it down to titleSmall, so the header stays a header.
 */
export function ArtistLine({ artist, artistLinks = noLinks, small = false, oneLine = false, size = null }: {
  artist: string; artistLinks?: readonly { name: string; open: () => void }[]; small?: boolean;
  /** Under a stacked title: one line across the full width, ending in an ellipsis if it still runs over. */
  oneLine?: boolean;
  /** A size in sp to shrink the line to so it fits (`headerTitle.ts`), in place of the variant's. */
  size?: number | null;
}) {
  const colors = useM3Colors();
  const { dark } = useM3Scheme();
  const [choosing, setChoosing] = useState(false);
  const ink = inkTone(colors.primary, dark);
  const text = <Text variant={small ? 'titleSmallEmphasized' : 'titleMediumEmphasized'} color={artistLinks.length ? ink : colors.onSurfaceVariant}
    numberOfLines={oneLine ? 1 : 2} maxFontSizeMultiplier={secondaryFontScale}
    style={size ? { fontSize: size, lineHeight: Math.round(size * 1.5) } : undefined}>{artist}</Text>;
  if (!artistLinks.length) return text;
  return <>
    <Touchable onPress={() => (artistLinks.length === 1 ? artistLinks[0]!.open() : setChoosing(true))} accessibilityRole="link"
      contentColor={ink} radius={8} style={styles.artistTouch} contentStyle={styles.artist}>{text}</Touchable>
    {choosing && <ActionSheet title={artist} actions={artistLinks.map(link => ({ title: link.name, icon: 'music.mic', onPress: link.open }))}
      onClose={() => setChoosing(false)} />}
  </>;
}

/**
 * A collection's actions in its top app bar, where they stay in reach as the page scrolls: the
 * heart, the download (a ring fills around it as it goes) and ⋮, as standard icon buttons, the
 * heart and a finished download filled in `primary`. ⋮ opens the collection's menu (playing
 * and shuffling it, as the buttons under the header do but in reach once they have scrolled away,
 * the queue and the rest), with reordering, sharing and the audio format moved into it (`headerActions.ts`).
 * A ⋮ with few actions (an artist's) opens as a menu anchored to it (`anchoredMenu`), on the
 * page's tinted sheet surface; a longer one is a sheet.
 */
export function HeaderBarActions({ plan, title, item, subtitle }: {
  plan: HeaderActionPlan;
  title: string;
  item: Pick<Collection, 'artwork' | 'artworks' | 'special' | 'round' | 'dim'>;
  subtitle?: string;
}) {
  const { colors, dark } = useM3Scheme();
  const [open, setOpen] = useState<'menu' | AlbumNavProps | null>(null);
  const anchor = useRef<ComponentRef<typeof View>>(null);
  const { bar, menu, moved } = plan;
  const entries = menu?.menu ? overflowMenu(menu.menu, moved, button => setOpen(button)) : null;
  const anchored = entries && anchoredMenu(entries);
  return <View style={styles.bar}>
    {bar.map(action => <BarAction key={action.label} action={action} />)}
    {menu && <MenuAnchor anchorRef={anchor}><BarAction action={entries ? { ...menu, onPress: () => setOpen('menu') } : menu} /></MenuAnchor>}
    {anchored && <DropdownMenu anchor={anchor} visible={open === 'menu'} onDismiss={() => setOpen(null)} entries={anchored}
      surface={sheetSurface(colors, dark)} />}
    {open === 'menu' && entries && !anchored && <ActionSheet title={title} subtitle={subtitle} item={item} actions={entries} onClose={() => setOpen(null)} />}
    {open && open !== 'menu' && open.choices && <ChoiceSheet title={open.label} heading={choiceHeading(open.role)} icon={choiceIcon(open.role)} groups={open.choices} onClose={() => setOpen(null)} />}
  </View>;
}

/** One button of the bar: a toggle, a download with its progress, a press, or a menu it opens. */
function BarAction({ action }: { action: AlbumNavProps }) {
  const colors = useM3Colors();
  const overArt = useBarOverArt();
  const [open, setOpen] = useState(false);
  const { icon, label, onPress, menu, choices, selected, busy, progress, failed } = action;
  const press = (menu || choices) && !onPress ? () => setOpen(true) : onPress;
  return <View style={styles.slot}>
    <BarButtonBacking />
    {busy
      ? <View style={styles.slot} accessible accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ busy: true }}>
        <LoadingIndicator size={32} accessibilityLabel={label} />
      </View>
      : <IconButton icon={icon === 'ellipsis' ? 'ellipsis.vertical' : icon} accessibilityLabel={label} onPress={press} selected={selected}
        color={failed ? colors.error : selected || progress !== undefined ? colors.primary : overArt ? colors.onSecondaryContainer : colors.onSurfaceVariant} />}
    {progress !== undefined && <ProgressRing progress={progress} size={40} thickness={2.5} color={colors.primary} track="transparent"
      style={styles.ring} />}
    {open && menu && <ActionSheet title={label} actions={menu} onClose={() => setOpen(false)} />}
    {open && choices && <ChoiceSheet title={label} heading={choiceHeading(action.role)} icon={choiceIcon(action.role)} groups={choices} onClose={() => setOpen(false)} />}
  </View>;
}

/** Labelled buttons under the header: Play (filled, the page's main action) and Shuffle, a mix's Edit, or adding an album nobody can play to the wantlist. */
export function HeaderButtons({ buttons, title }: { buttons: AlbumPlaybackProps['actions']; title: string }) {
  if (!buttons.length) return null;
  return <View style={styles.buttons}>
    {buttons.map(button => <Button key={button.label} variant={button.failed ? 'outlined' : button.main ? 'filled' : 'tonal'} size="s" icon={button.symbol} label={button.label}
      accessibilityLabel={button.spoken ?? `${button.label} ${title}`} disabled={button.disabled} busy={button.busy} onPress={button.onPress} />)}
  </View>;
}

/** A sheet closes before what was chosen runs, so an action that opens something else is not under it. */
function useCloseThen(onClose: () => void) {
  const sheet = useRef<ModalBottomSheetRef>(null);
  const done = useRef(false);
  const finish = (then?: () => void) => {
    if (done.current) return;
    done.current = true;
    onClose();
    then?.();
  };
  const choose = (then: () => void) => {
    const hiding = sheet.current?.hide();
    if (hiding) hiding.then(() => finish(then), () => finish(then));
    else finish(then);
  };
  return { sheet, finish, choose };
}

/**
 * A collection's ⋯ menu as a modal bottom sheet: the collection at the top (its cover, title
 * and artist), Play, Shuffle, Play next and Add to queue as a row of buttons (`QuickActions`),
 * then its other actions as list items, a destructive one (Delete Playlist) after a divider in
 * `error`. It scrolls when it is taller than the screen allows.
 */
export function ActionSheet({ title, subtitle, item, actions, onClose }: {
  title: string; subtitle?: string; item?: Pick<Collection, 'artwork' | 'artworks' | 'special' | 'round' | 'dim'>;
  actions: readonly RowAction[]; onClose: () => void;
}) {
  const colors = useM3Colors();
  const { height } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const { sheet, finish, choose } = useCloseThen(onClose);
  const { quick, rest } = splitQuick(actions);
  return <BottomSheet title={title} sheetRef={sheet} onDismiss={() => finish()}>
    <View style={styles.sheetHeader}>
      {item && <CollectionCover item={item} size={56} radius={item.round ? 28 : 12} />}
      <View style={styles.flex}>
        <Text variant="titleMediumEmphasized" numberOfLines={2} accessibilityRole="header">{title}</Text>
        {subtitle ? <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={1}>{subtitle}</Text> : null}
      </View>
    </View>
    {quick.length > 0 && <QuickActions actions={quick.map(action => ({ key: action.title, title: action.title, icon: action.icon, onPress: () => choose(action.onPress) }))} />}
    <View style={[styles.divider, { backgroundColor: colors.outlineVariant }]} />
    <ScrollView style={{ maxHeight: height * 0.62 }} contentContainerStyle={[styles.sheetRows, { paddingBottom: sheetEnd(bottom) }]}>
      {rest.map((action, index) => {
        const tone = action.destructive ? colors.error : undefined;
        const before = action.destructive && index > 0 && !rest[index - 1]!.destructive;
        return <View key={`${action.title}${index}`}>
          {before && <View style={[styles.divider, styles.innerDivider, { backgroundColor: colors.outlineVariant }]} />}
          <ListItem headline={action.title} headlineColor={tone}
            leading={{ icon: action.icon, color: tone ?? colors.onSurfaceVariant }} onPress={() => choose(action.onPress)} />
        </View>;
      })}
    </ScrollView>
  </BottomSheet>;
}

function choiceHeading(role: AlbumNavProps['role']): string {
  return role === 'timeRange' ? 'Time range' : 'Audio format';
}

function choiceIcon(role: AlbumNavProps['role']): string {
  return role === 'timeRange' ? 'clock' : 'square.stack';
}

/**
 * Choices such as an album's audio format or Most played's time range: each group under its
 * heading, the one in force marked (`secondaryContainer`, a check), each choice's subtitle under it.
 */
export function ChoiceSheet({ title, heading = 'Audio format', icon = 'square.stack', groups, onClose }: {
  title: string; heading?: string; icon?: string; groups: readonly { heading?: string; options: readonly NavChoice[] }[]; onClose: () => void;
}) {
  const colors = useM3Colors();
  const { height } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const { sheet, finish, choose } = useCloseThen(onClose);
  return <BottomSheet title={heading} sheetRef={sheet} onDismiss={() => finish()}>
    <View style={styles.sheetTitle}>
      <Icon name={icon} size={24} color={colors.onSurfaceVariant} />
      <Text variant="titleMediumEmphasized" accessibilityRole="header" style={styles.flex} numberOfLines={2}>{heading}</Text>
    </View>
    <ScrollView style={{ maxHeight: height * 0.62 }} contentContainerStyle={[styles.sheetRows, { paddingBottom: sheetEnd(bottom) }]} accessibilityLabel={title}>
      {groups.map((group, index) => <View key={group.heading ?? `group${index}`} style={styles.choiceGroup}>
        {group.heading ? <SectionHeader variant="list" title={group.heading} /> : null}
        {group.options.map(choice => <ListItem key={choice.id} headline={choice.title} supporting={choice.subtitle} supportingLines={2}
          selected={choice.checked} style={styles.choice} accessibilityLabel={[choice.title, choice.subtitle].filter(Boolean).join(', ')}
          trailing={choice.checked ? <Icon name="checkmark" size={24} color={colors.onSecondaryContainer} /> : undefined}
          onPress={() => choose(choice.onPress)} />)}
      </View>)}
    </ScrollView>
  </BottomSheet>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  artistTouch: { alignSelf: 'flex-start', marginHorizontal: -6 },
  artist: { paddingHorizontal: 6, paddingVertical: 2 },
  bar: { flexDirection: 'row', alignItems: 'center' },
  slot: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', left: 4, top: 4 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 24, paddingBottom: 16 },
  sheetTitle: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 24, paddingBottom: 8 },
  divider: { height: StyleSheet.hairlineWidth * 2, marginHorizontal: 0 },
  innerDivider: { marginHorizontal: 16, marginVertical: 8 },
  sheetRows: { paddingTop: 8, paddingBottom: 16 },
  choiceGroup: { paddingHorizontal: 8 },
  choice: { marginVertical: 1 },
});
