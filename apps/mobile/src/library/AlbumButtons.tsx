import { ActivityIndicator, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import type { RowAction } from './BrowseControls';
import { NavProgress } from '../downloads/DownloadMarkIcon';
import { useMenuSheet } from '../MenuSheet';
import { Icon } from '../ui';
import { createThemedStyles, useColors } from '../theme';
import { useBrowseBackLabel } from './links';

/**
 * One of the choices a nav button offers, such as a version of an album: `checked` on the one
 * in force; `subtitle` tells it from the others, on lines of its own. `id` keys it, since two
 * choices can share a title (one edition in two qualities).
 */
export type NavChoice = { id: string; title: string; subtitle?: string; checked: boolean; onPress: () => void };

export type AlbumNavProps = {
  icon: string;
  label: string;
  onPress?: () => void;
  /** The button opens these as a menu, such as an album's ⋯, instead of running `onPress`. */
  menu?: readonly RowAction[];
  /** The button opens these as a menu of choices instead: groups, each under its heading when it has one. */
  choices?: readonly { heading?: string; options: readonly NavChoice[] }[];
  selected?: boolean;
  /** Shows activity in place of the icon, such as an artist's songs being found to download. */
  busy?: boolean;
  /** A download under way, 0 to 1: a ring around the button fills as it goes, its icon in the accent colour. */
  progress?: number;
  /** What the button did failed (the server refused it, or a download did): its icon takes the error color. */
  failed?: boolean;
};

/** A nav button, or buttons that belong together drawn as one pill (`AlbumNavPill`). Left out where false. */
export type AlbumNavItem = AlbumNavProps | { group: readonly (AlbumNavProps | false)[] };

/** The buttons under a collection's title. The first is the prominent one. */
export type AlbumPlaybackProps = {
  title: string;
  /**
   * `busy`: the action has started and is still loading; a spinner shows in place of its symbol.
   * `disabled`: there is nothing for it to do yet, so it stays in its place, faded, and ignores taps.
   * `failed`: the server refused what it did; its symbol and label say so in the error color.
   * `spoken`: what VoiceOver says, when the label alone (with the title after it) would not read well.
   */
  actions: readonly { label: string; symbol: string; onPress: () => void; busy?: boolean; disabled?: boolean; failed?: boolean; spoken?: string }[];
};

export function AlbumNavButton(props: AlbumNavProps) {
  const styles = useStyles();
  return <NavPressable {...props} style={styles.nav} />;
}

/**
 * Nav buttons that belong together, such as an artist's heart and download, side by side in one
 * pill, each 44 across.
 */
export function AlbumNavPill({ buttons }: { buttons: readonly AlbumNavProps[] }) {
  const styles = useStyles();
  return <View style={styles.pill}>
    {buttons.map(button => <NavPressable key={button.label} {...button} style={styles.segment} ring={32} />)}
  </View>;
}

function NavPressable({ icon, label, onPress, menu, choices, selected, busy, progress, failed, style, ring }: AlbumNavProps & { style: ViewStyle; ring?: number }) {
  const colors = useColors();
  const styles = useStyles();
  const sheet = useMenuSheet();
  // The choices in one list, the chosen one checked; the first heading says what they choose.
  const open = menu ? () => sheet.open(label, menu)
    : choices ? () => sheet.open(label, choices.flatMap(group => group.options.map(choice => ({
      title: choice.title, subtitle: choice.subtitle, icon: choice.checked ? 'checkmark' : undefined, onPress: choice.onPress,
    }))), choices.find(group => group.heading)?.heading)
      : onPress;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={selected === undefined ? { busy } : { selected, busy }}
    style={({ pressed }) => [style, pressed && styles.pressed]} onPress={open}>
    {busy ? <ActivityIndicator color={colors.text} />
      : <Icon name={icon} size={progress === undefined ? 20 : 17} color={failed ? colors.danger : selected || progress !== undefined ? colors.accent : colors.text} />}
    {progress !== undefined && <NavProgress progress={progress} size={ring} />}
    {sheet.sheet}
  </Pressable>;
}

export function BrowseBackButton({ onPress }: { onPress: () => void }) {
  const source = useBrowseBackLabel();
  const colors = useColors();
  const styles = useStyles();
  if (!source) return <AlbumNavButton icon="chevron.left" label="Go back" onPress={onPress} />;
  return <Pressable accessibilityRole="button" accessibilityLabel={`Back to ${source}`} onPress={onPress}
    style={({ pressed }) => [styles.nav, styles.back, pressed && styles.pressed]}>
    <Icon name="chevron.left" size={16} color={colors.text} />
    <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={styles.backText}>{source}</Text>
  </Pressable>;
}

export function AlbumPlaybackButtons({ title, actions }: AlbumPlaybackProps) {
  const colors = useColors();
  const styles = useStyles();
  return <View style={styles.controls}>
    {actions.map(({ label, symbol, onPress, busy, disabled, failed, spoken }, index) => {
      const prominent = index === 0 && !failed;
      const color = failed ? colors.danger : prominent ? colors.onAccent : colors.text;
      return <Pressable key={index} accessibilityRole="button" accessibilityLabel={spoken ?? `${label} ${title}`} accessibilityState={{ busy, disabled }} disabled={disabled}
        style={({ pressed }) => [styles.action, prominent && styles.play, disabled && styles.disabled, pressed && styles.pressed]} onPress={onPress}>
        {busy ? <ActivityIndicator color={color} /> : <Icon name={symbol} size={17} color={color} />}
        <Text style={[styles.label, { color }]}>{label}</Text>
      </Pressable>;
    })}
  </View>;
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  nav: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  pill: { flexDirection: 'row', height: 44, borderRadius: 22, backgroundColor: colors.surface },
  segment: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  back: { width: 'auto', maxWidth: 112, flexDirection: 'row', gap: 4, paddingHorizontal: 10 },
  backText: { color: colors.text, fontSize: 14, fontWeight: '600', flexShrink: 1 },
  pressed: { opacity: 0.72 },
  disabled: { opacity: 0.45 },
  controls: { flexDirection: 'row', gap: 9, marginTop: 18, alignSelf: 'stretch' },
  action: { backgroundColor: colors.surface, borderRadius: 24, minHeight: 46, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 9, flex: 1 },
  play: { backgroundColor: colors.accent },
  label: { fontSize: 15, fontWeight: '700' },
}));
