import { useRef, useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { ProgressRing } from '../downloads/DownloadMarkIcon';
import { secondaryFontScale } from '../fontScale';
import {
  BottomSheet, Button, gutter, IconButton, ListItem, LoadingIndicator, QuickActions, SectionHeader, splitQuick, Text, Touchable, useM3Colors,
  type ModalBottomSheetRef,
} from '../material';
import { Icon } from '../ui';
import type { AlbumNavProps, AlbumPlaybackProps, NavChoice } from './AlbumButtons';
import type { RowAction } from './BrowseControls';
import { CollectionCover, type Collection } from './shared';

/**
 * Android's pieces of a collection page's header (`PageChrome.tsx`): the artist line, the
 * page's actions as an Expressive button group, and the sheets its buttons open. Nothing here
 * is used on iOS.
 */

/** Gap between the buttons of a standard button group. */
const noLinks: readonly { name: string; open: () => void }[] = [];
const noButtons: AlbumPlaybackProps['actions'] = [];
const groupGap = 12;

/** The artist under a title, in `primary`: a link to their page, or to a choice of the credited artists. */
export function ArtistLine({ artist, artistLinks = noLinks }: { artist: string; artistLinks?: readonly { name: string; open: () => void }[] }) {
  const colors = useM3Colors();
  const [choosing, setChoosing] = useState(false);
  const text = <Text variant="titleMedium" color={artistLinks.length ? colors.primary : colors.onSurfaceVariant}
    maxFontSizeMultiplier={secondaryFontScale} style={styles.centered} numberOfLines={2}>{artist}</Text>;
  if (!artistLinks.length) return text;
  return <>
    <Touchable onPress={() => (artistLinks.length === 1 ? artistLinks[0]!.open() : setChoosing(true))} accessibilityRole="link"
      contentColor={colors.primary} radius={8} contentStyle={styles.artist}>{text}</Touchable>
    {choosing && <ActionSheet title={artist} actions={artistLinks.map(link => ({ title: link.name, icon: 'music.mic', onPress: link.open }))}
      onClose={() => setChoosing(false)} />}
  </>;
}

/**
 * The page's actions under its facts, as one button group: the heart, the download, the audio
 * format, reordering and sharing as tonal icon buttons, and the ⋯ menu (play, shuffle, the
 * queue and the rest: collections play from it, as the owner decided on 2026-11-25). A
 * wantlist button (`buttons`) keeps its label. The group narrows its buttons rather than wrap.
 */
export function CollectionHeaderActions({ actions, buttons = noButtons, title, menu, item, subtitle }: {
  actions: readonly AlbumNavProps[];
  buttons?: AlbumPlaybackProps['actions'];
  title: string;
  menu?: AlbumNavProps;
  item: Pick<Collection, 'artwork' | 'artworks' | 'special' | 'round' | 'dim'>;
  subtitle?: string;
}) {
  const { width } = useWindowDimensions();
  const count = actions.length + (menu ? 1 : 0);
  const room = width - gutter * 2 - buttons.length * 160;
  const narrow = count * 56 + (count - 1) * groupGap > room;
  return <View style={styles.group}>
    {buttons.map(button => <Button key={button.label} variant={button.failed ? 'outlined' : 'tonal'} size="m" icon={button.symbol} label={button.label}
      accessibilityLabel={button.spoken ?? `${button.label} ${title}`} disabled={button.disabled} onPress={button.onPress} />)}
    {actions.map(action => <HeaderAction key={action.label} action={action} narrow={narrow} item={item} title={title} subtitle={subtitle} />)}
    {menu && <HeaderAction action={menu} narrow={narrow} item={item} title={title} subtitle={subtitle} />}
  </View>;
}

/** One button of the group: a toggle, a download with its progress, or a menu or choice it opens. */
function HeaderAction({ action, narrow, item, title, subtitle }: {
  action: AlbumNavProps; narrow: boolean;
  item: Pick<Collection, 'artwork' | 'artworks' | 'special' | 'round' | 'dim'>; title: string; subtitle?: string;
}) {
  const colors = useM3Colors();
  const [open, setOpen] = useState(false);
  const { icon, label, onPress, menu, choices, selected, busy, progress, failed } = action;
  const press = menu || choices ? () => setOpen(true) : onPress;
  const size = narrow ? 48 : 56;
  return <View style={{ width: size, height: size }}>
    {busy
      ? <View style={[styles.busy, { width: size, height: size, borderRadius: size / 2, backgroundColor: colors.secondaryContainer }]}
        accessible accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ busy: true }}>
        <LoadingIndicator size={36} accessibilityLabel={label} />
      </View>
      : <IconButton icon={icon === 'ellipsis' ? 'ellipsis.vertical' : icon} accessibilityLabel={label} onPress={press} variant="tonal" size="m"
        width={narrow ? 'narrow' : 'default'} selected={selected} color={failed ? colors.error : undefined} />}
    {progress !== undefined && <ProgressRing progress={progress} size={size} thickness={3} color={colors.primary} track="transparent"
      style={StyleSheet.absoluteFill} />}
    {open && menu && <ActionSheet title={title} subtitle={subtitle} item={item} actions={menu} onClose={() => setOpen(false)} />}
    {open && choices && <ChoiceSheet title={label} groups={choices} onClose={() => setOpen(false)} />}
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
  const { sheet, finish, choose } = useCloseThen(onClose);
  const { quick, rest } = splitQuick(actions);
  return <BottomSheet sheetRef={sheet} onDismiss={() => finish()}>
    <View style={styles.sheetHeader}>
      {item && <CollectionCover item={item} size={56} radius={item.round ? 28 : 12} />}
      <View style={styles.flex}>
        <Text variant="titleMedium" numberOfLines={2} accessibilityRole="header">{title}</Text>
        {subtitle ? <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={1}>{subtitle}</Text> : null}
      </View>
    </View>
    {quick.length > 0 && <QuickActions actions={quick.map(action => ({ key: action.title, title: action.title, icon: action.icon, onPress: () => choose(action.onPress) }))} />}
    <View style={[styles.divider, { backgroundColor: colors.outlineVariant }]} />
    <ScrollView style={{ maxHeight: height * 0.62 }} contentContainerStyle={styles.sheetRows}>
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

/**
 * Choices such as an album's audio format: each group under its heading, the one in force
 * marked (`secondaryContainer`, a check), each choice's subtitle under it.
 */
function ChoiceSheet({ title, groups, onClose }: {
  title: string; groups: readonly { heading?: string; options: readonly NavChoice[] }[]; onClose: () => void;
}) {
  const colors = useM3Colors();
  const { height } = useWindowDimensions();
  const { sheet, finish, choose } = useCloseThen(onClose);
  return <BottomSheet sheetRef={sheet} onDismiss={() => finish()}>
    <View style={styles.sheetTitle}>
      <Icon name="square.stack" size={24} color={colors.onSurfaceVariant} />
      <Text variant="titleMediumEmphasized" accessibilityRole="header" style={styles.flex} numberOfLines={2}>Audio format</Text>
    </View>
    <ScrollView style={{ maxHeight: height * 0.62 }} contentContainerStyle={styles.sheetRows} accessibilityLabel={title}>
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
  centered: { textAlign: 'center' },
  artist: { paddingHorizontal: 8, paddingVertical: 2 },
  group: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: groupGap },
  busy: { alignItems: 'center', justifyContent: 'center' },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 24, paddingBottom: 16 },
  sheetTitle: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 24, paddingBottom: 8 },
  divider: { height: StyleSheet.hairlineWidth * 2, marginHorizontal: 0 },
  innerDivider: { marginHorizontal: 16, marginVertical: 8 },
  sheetRows: { paddingTop: 8, paddingBottom: 16 },
  choiceGroup: { paddingHorizontal: 8 },
  choice: { marginVertical: 1 },
});
