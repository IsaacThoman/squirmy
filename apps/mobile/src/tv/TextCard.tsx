import { useState, type ComponentType } from 'react';
import { Modal, StyleSheet, Text, TVTextScrollView, View, type ScrollViewProps } from 'react-native';
import { Focusable } from './Focusable';
import { createInkStyles } from './ink';
import { colors, tv, type } from './theme';

const padding = 32;
const TextScroll = TVTextScrollView as unknown as ComponentType<ScrollViewProps>;

/** Only a biography or description that spills past the preview needs a stop for the remote. */
export function TextCard({ title, label, text, lines = 4 }: { title?: string; label: string; text: string; lines?: number }) {
  const styles = useStyles();
  const [lineCount, setLineCount] = useState(0);
  const [open, setOpen] = useState(false);
  const cut = lineCount > lines;
  const preview = <Text style={styles.text} numberOfLines={lines}>{text}</Text>;
  return <View style={styles.block}>
    {title ? <Text accessibilityRole="header" style={styles.title}>{title}</Text> : null}
    <View style={styles.preview}>
      {/* Measure an unclamped copy at the same width. UIKit only reports visible lines for the preview. */}
      <Text style={[styles.text, styles.measure]} onTextLayout={event => setLineCount(event.nativeEvent.lines.length)}
        pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{text}</Text>
      {cut ? <Focusable accessibilityRole="button" accessibilityLabel={label} accessibilityHint="Shows the whole text"
        onPress={() => setOpen(true)} scale={1.02} liftStyle={({ focused }) => [styles.card, focused && styles.focused]}>
        {preview}
        <Text style={styles.more}>More</Text>
      </Focusable> : <View style={styles.card}>{preview}</View>}
    </View>
    {open && <Modal animationType="fade" onRequestClose={() => setOpen(false)}>
      <View style={styles.reader}>
        <Text accessibilityRole="header" numberOfLines={2} style={styles.heading}>{label}</Text>
        <TextScroll style={styles.scroll}>
          <Text style={styles.text}>{text}</Text>
        </TextScroll>
      </View>
    </Modal>}
  </View>;
}

const useStyles = createInkStyles(ink => StyleSheet.create({
  block: { marginHorizontal: tv.gutter, marginBottom: tv.shelfGap },
  title: { ...type.section, color: ink.sectionTitle, marginBottom: 22 },
  preview: { maxWidth: 1300 },
  measure: { position: 'absolute', top: padding, left: padding, right: padding, opacity: 0 },
  card: { padding, borderRadius: 18, backgroundColor: colors.platter },
  focused: { backgroundColor: 'rgba(255,255,255,0.22)' },
  text: { ...type.body, color: ink.text, lineHeight: 42 },
  more: { ...type.caption, fontWeight: '600', color: ink.secondary, marginTop: 12 },
  reader: { flex: 1, backgroundColor: colors.background, paddingVertical: tv.gutter, alignItems: 'center' },
  heading: { ...type.title2, width: 1200, marginBottom: 32 },
  scroll: { flex: 1, width: 1200, paddingRight: 36 },
}));
