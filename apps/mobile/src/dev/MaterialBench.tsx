import { Switch as ComposeSwitch } from '@expo/ui/jetpack-compose';
import { useLocalSearchParams } from 'expo-router';
import { memo, useEffect, useState } from 'react';
import { FlatList, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { IconButton, ListItem, M3Host, Text, useM3Colors } from '../material';

/**
 * What a Compose `Host` costs per row of a list, against the same row in React Native views:
 * `/dev/material-bench?mode=rn|compose&layout=static|list`. `static` mounts 100 rows at once
 * and shows how long that took to reach the screen; `list` is a 1,000-row FlatList to fling
 * while `adb shell dumpsys gfxinfo` counts janky frames. Numbers: docs/android-design.md.
 */
const Row = memo(function Row({ index, compose }: { index: number; compose: boolean }) {
  return <ListItem headline={`Song ${index + 1}`} supporting="Glass Orchard · Pale Fruit" leading={{ artwork: null, size: 48 }}
    onPress={() => undefined}
    trailing={compose
      ? <M3Host style={styles.host}><ComposeSwitch value={index % 2 === 0} /></M3Host>
      : <IconButton icon="ellipsis" accessibilityLabel="More" onPress={() => undefined} />} />;
});

export function MaterialBench() {
  const { mode = 'rn', layout = 'static' } = useLocalSearchParams<{ mode?: string; layout?: string }>();
  const compose = mode === 'compose';
  const colors = useM3Colors();
  const { top } = useSafeAreaInsets();
  const [started] = useState(() => performance.now());
  const [mountMs, setMountMs] = useState<number | null>(null);
  useEffect(() => {
    // Two frames after the commit: the rows have been drawn.
    requestAnimationFrame(() => requestAnimationFrame(() => setMountMs(performance.now() - started)));
  }, [started]);
  const label = `${compose ? 'Compose Host per row' : 'React Native rows'} · ${layout === 'list' ? '1,000-row FlatList' : '100 rows mounted at once'}`;
  return <View style={[styles.root, { backgroundColor: colors.surface, paddingTop: top }]}>
    <View style={styles.header}>
      <Text variant="titleMedium">{label}</Text>
      <Text variant="bodyMedium" color={colors.onSurfaceVariant} testID="bench-result">
        {mountMs === null ? 'Measuring…' : `First frame with the rows: ${mountMs.toFixed(0)} ms`}
      </Text>
    </View>
    {layout === 'list'
      ? <FlatList data={Array.from({ length: 1000 }, (_, index) => index)} keyExtractor={String}
        renderItem={({ item }) => <Row index={item} compose={compose} />} windowSize={11} />
      : <ScrollView>{Array.from({ length: 100 }, (_, index) => <Row key={index} index={index} compose={compose} />)}</ScrollView>}
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { padding: 16, gap: 4 },
  host: { width: 52, height: 32 },
});
