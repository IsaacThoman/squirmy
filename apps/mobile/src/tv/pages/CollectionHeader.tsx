import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Icon } from '../../ui';
import { createInkStyles, useInk } from '../ink';
import { type } from '../theme';

type Props = {
  title: string;
  /** Under the title: the album's artist, the playlist's owner. */
  credit?: string;
  /** A line of what it is: an album's type, genre and year; "Playlist". */
  facts?: string;
  /** Lines under the facts, such as the album's quality. */
  details?: ReactNode;
  /** `songCountLine`'s count, shown in spaced capitals. */
  count?: string | null;
  buttons?: ReactNode;
};

/**
 * The words beside a collection's cover, as Apple lays an album's out: the title, who made it,
 * what it is, then the count of its songs in small spaced capitals over the buttons. Over the
 * cover's backdrop it takes the artwork ink.
 */
export function CollectionHeader({ title, credit, facts, details, count, buttons }: Props) {
  const styles = useStyles();
  return <View>
    <Text accessibilityRole="header" style={styles.title} numberOfLines={2}>{title}</Text>
    {credit ? <Text style={styles.credit} numberOfLines={1}>{credit}</Text> : null}
    {facts ? <Text style={styles.facts} numberOfLines={1}>{facts}</Text> : null}
    {details}
    {count ? <Text style={styles.count} numberOfLines={1}>{count}</Text> : null}
    {buttons ? <View style={styles.buttons}>{buttons}</View> : null}
  </View>;
}

/** A line under the facts, with a symbol before it, such as Lossless with its waveform. */
export function HeaderLine({ icon, text }: { icon?: string; text: string }) {
  const styles = useStyles();
  const ink = useInk();
  return <View style={styles.line} accessible accessibilityLabel={text}>
    {icon && <Icon name={icon} size={26} color={ink.secondary} />}
    <Text style={styles.lineText} numberOfLines={1}>{text}</Text>
  </View>;
}

const useStyles = createInkStyles(ink => StyleSheet.create({
  title: { ...type.largeTitle, fontSize: 60, color: ink.text },
  credit: { ...type.title3, fontWeight: '500', color: ink.secondary, marginTop: 6 },
  facts: { ...type.callout, fontWeight: '400', color: ink.secondary, marginTop: 14 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8 },
  lineText: { ...type.callout, fontWeight: '400', color: ink.secondary },
  // Apple's song count: small, semibold, widely spaced capitals. Upper-cased in style, so VoiceOver reads the words.
  count: { ...type.footnote, fontWeight: '600', letterSpacing: 2, textTransform: 'uppercase', color: ink.secondary, marginTop: 18 },
  buttons: { flexDirection: 'row', alignItems: 'center', gap: 24, marginTop: 40 },
}));
