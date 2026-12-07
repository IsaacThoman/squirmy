import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { displayFontScale } from '../../fontScale';
import { useM3Colors } from '../MaterialTheme';
import { gutter, shape } from '../tokens';
import { Icon } from '../../ui';
import { Text } from './Text';
import { Touchable } from './Touchable';

export type QuickAction = { key: string; title: string; icon: string; onPress: () => void; accessibilityLabel?: string };

/**
 * The few actions a sheet is mostly opened for, as one row of equal tonal buttons at its top,
 * the icon over its label (YouTube Music's and Google Photos' sheets): Play, Shuffle, Play next,
 * Add to queue. The rest of the sheet's actions stay list items under it. `secondaryContainer`
 * with 16 dp corners that square up a little while pressed.
 */
export function QuickActions({ actions }: { actions: readonly QuickAction[] }) {
  const colors = useM3Colors();
  // Equal widths from the window's: a sheet's content is measured without a width to share out.
  const { width } = useWindowDimensions();
  const itemWidth = (width - gutter * 2 - gap * (actions.length - 1)) / Math.max(1, actions.length);
  return <View style={styles.row}>
    {actions.map(action => <View key={action.key} style={{ width: itemWidth }}>
      <Touchable onPress={action.onPress} accessibilityLabel={action.accessibilityLabel ?? action.title}
        contentColor={colors.onSecondaryContainer} containerColor={colors.secondaryContainer} radius={shape.large} pressedRadius={shape.medium}
        style={styles.fill} contentStyle={styles.content}>
        <Icon name={action.icon} size={24} color={colors.onSecondaryContainer} />
        <Text variant="labelLarge" color={colors.onSecondaryContainer} numberOfLines={2} maxFontSizeMultiplier={displayFontScale} style={styles.label}>
          {action.title}
        </Text>
      </Touchable>
    </View>)}
  </View>;
}

const gap = 8;

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap, paddingHorizontal: gutter, paddingTop: 4, paddingBottom: 12 },
  fill: { flexGrow: 1 },
  content: { flexGrow: 1, minHeight: 72, alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 4, paddingVertical: 10 },
  label: { textAlign: 'center' },
});
