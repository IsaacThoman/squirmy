import { StyleSheet, Text, View } from 'react-native';
import { useRealtime } from '../data/realtime';
import { Icon } from '../ui';
import { createInkStyles, useInk } from './ink';
import { tv, type } from './theme';

/**
 * The phone's Offline badge, at the top right of a page while the server can't be reached:
 * only what the streaming cache holds plays.
 */
export function OfflineMark() {
  const styles = useStyles();
  const ink = useInk();
  const { offline } = useRealtime();
  if (!offline) return null;
  return <View pointerEvents="none" style={styles.mark} accessible accessibilityRole="text" accessibilityLabel="Offline. Only cached music plays.">
    <Icon name="wifi.slash" size={26} color={ink.secondary} />
    <Text style={styles.text}>Offline</Text>
  </View>;
}

const useStyles = createInkStyles(ink => StyleSheet.create({
  mark: {
    position: 'absolute', top: 50, right: tv.gutter, zIndex: 2, flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 20, height: 52, borderRadius: 26, backgroundColor: 'rgba(0,0,0,0.35)',
  },
  text: { ...type.caption, color: ink.secondary },
}));
