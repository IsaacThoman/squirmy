import { Pressable, StyleSheet, Text } from 'react-native';
import { secondaryFontScale } from '../fontScale';
import { useMenuSheet } from '../MenuSheet';
import { createThemedStyles, useColors } from '../theme';
import { Icon } from '../ui';

/**
 * A small inline picker on a collection header's facts line (such as Most Played's
 * "Mix · Last 90 Days ⌄"): keeps the page's header free of extra chrome while showing the
 * active choice and letting the user switch it in one tap.
 */
export type InfoMenu = {
  /** Leading label shown before the choice, separated by a middot (e.g. "Mix"). */
  prefix?: string;
  /** The active choice's label (e.g. "Last 90 Days"). */
  value: string;
  /** Screen-reader label naming what this picker controls and its active value. */
  label: string;
  /** Heading for sheet-based pickers (Android / fallback). */
  heading: string;
  /** SF Symbol for sheet-based pickers (Android). */
  icon: string;
  choices: readonly { id: string; title: string; checked?: boolean; onPress: () => void }[];
};

export function InfoMenuButton({ menu, beside, wide }: { menu: InfoMenu; beside: boolean; wide: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  const sheet = useMenuSheet();
  const text = menu.prefix ? `${menu.prefix}\u00a0· ${menu.value}` : menu.value;
  return <>
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={menu.label}
      hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
      style={({ pressed }) => [styles.trigger, beside ? styles.beside : styles.centered, wide && styles.wide, pressed && styles.pressed]}
      onPress={() => sheet.open(menu.heading, menu.choices.map(choice => ({
        title: choice.title,
        icon: choice.checked ? 'checkmark' : undefined,
        onPress: choice.onPress,
      })))}
    >
      <Text maxFontSizeMultiplier={secondaryFontScale} style={[styles.label, wide && styles.wideLabel]} numberOfLines={1}>
        {text}
      </Text>
      <Icon name="chevron.down" size={wide ? 11 : 10} color={colors.muted} />
    </Pressable>
    {sheet.sheet}
  </>;
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  trigger: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  beside: { alignSelf: 'flex-start', marginTop: 8 },
  centered: { alignSelf: 'center', marginTop: 2 },
  wide: { marginTop: 10 },
  label: { color: colors.muted, fontSize: 13, lineHeight: 18, fontWeight: '600', letterSpacing: -0.08 },
  wideLabel: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2 },
  pressed: { opacity: 0.6 },
}));
