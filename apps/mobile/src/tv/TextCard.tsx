import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Focusable } from './Focusable';
import { createInkStyles } from './ink';
import { colors, tv, type } from './theme';

/**
 * A long text, a few lines of it, as a card focus can reach (an artist's biography, an album's
 * description); choosing it shows all of it, and again fewer.
 */
export function TextCard({ title, label, text, lines = 4 }: { title?: string; label: string; text: string; lines?: number }) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  return <View style={styles.block}>
    {title ? <Text accessibilityRole="header" style={styles.title}>{title}</Text> : null}
    <Focusable accessibilityLabel={label} accessibilityHint={open ? 'Shows less' : 'Shows the whole text'} onPress={() => setOpen(!open)}
      scale={1.02} liftStyle={({ focused }) => [styles.card, focused && styles.focused]}>
      <Text style={styles.text} numberOfLines={open ? undefined : lines}>{text}</Text>
    </Focusable>
  </View>;
}

const useStyles = createInkStyles(ink => StyleSheet.create({
  block: { marginHorizontal: tv.gutter, marginBottom: tv.shelfGap },
  title: { ...type.section, color: ink.sectionTitle, marginBottom: 22 },
  card: { maxWidth: 1300, padding: 32, borderRadius: 18, backgroundColor: colors.platter },
  focused: { backgroundColor: 'rgba(255,255,255,0.22)' },
  text: { ...type.body, color: ink.text, lineHeight: 42 },
}));
