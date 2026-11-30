import { useState } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Focusable } from './Focusable';
import { createInkStyles } from './ink';
import { colors, tvRadii, type } from './theme';

/**
 * A few lines of a longer text on a frosted card, such as an artist's biography or an album's
 * description; choosing it shows all of it, and again fewer.
 */
export function AboutCard({ title, label, text, lines = 4, style }: {
  /** A heading over the card. */
  title?: string;
  /** What VoiceOver calls the card. */
  label: string;
  text: string;
  lines?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  return <View style={style}>
    {title ? <Text accessibilityRole="header" style={styles.title}>{title}</Text> : null}
    <Focusable accessibilityLabel={label} accessibilityHint={open ? 'Shows less' : 'Shows all of it'} onPress={() => setOpen(!open)}
      scale={1.02} liftStyle={({ focused }) => [styles.card, focused && styles.focused]}>
      <Text style={styles.text} numberOfLines={open ? undefined : lines}>{text}</Text>
    </Focusable>
  </View>;
}

const useStyles = createInkStyles(ink => StyleSheet.create({
  title: { ...type.section, color: ink.sectionTitle, marginBottom: 22 },
  card: { maxWidth: 1300, padding: 32, borderRadius: tvRadii.card, backgroundColor: colors.platter },
  focused: { backgroundColor: 'rgba(255,255,255,0.22)' },
  text: { ...type.body, color: ink.text, lineHeight: 42 },
}));
