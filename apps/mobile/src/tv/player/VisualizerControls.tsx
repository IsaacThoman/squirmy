import { visualizerModes } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';
import { useCallback, useRef } from 'react';
import { Animated, StyleSheet, Text, TVFocusGuideView, useTVEventHandler, View, type TVRemoteEvent } from 'react-native';
import { ScopeLegend } from '../../player/Visualizer';
import { stepVisualizer } from '../../player/visualizerSettings';
import { Icon } from '../../ui';
import { Focusable } from '../Focusable';
import { colors, tv, type } from '../theme';
import { ink } from './ink';

type Props = {
  track: TrackSummary | undefined;
  mode: number;
  lyrics: boolean;
  live: boolean;
  awake: () => boolean;
  opacity: Animated.Value;
};

/** Horizontal presses belong to the preset selector only while it owns focus. The scrubber still seeks. */
export function VisualizerControls({ track, mode, lyrics, live, awake, opacity }: Props) {
  const focused = useRef(false);
  useTVEventHandler(useCallback((event: TVRemoteEvent) => {
    if (!focused.current || !live || !awake() || String(event.eventKeyAction) === '0') return;
    if (event.eventType === 'left' || event.eventType === 'swipeLeft') stepVisualizer(-1);
    if (event.eventType === 'right' || event.eventType === 'swipeRight') stepVisualizer(1);
  }, [awake, live]));
  const name = visualizerModes[mode];
  return <Animated.View style={[styles.header, lyrics && styles.aside, { opacity }]}>
    <TVFocusGuideView trapFocusLeft trapFocusRight>
      <Focusable hasTVPreferredFocus={live} accessibilityRole="adjustable" accessibilityLabel="Visualizer"
        accessibilityValue={{ text: name }} accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={event => stepVisualizer(event.nativeEvent.actionName === 'increment' ? 1 : -1)}
        onFocusChange={value => { focused.current = value; }} onPress={() => { if (awake()) stepVisualizer(1); }}
        liftStyle={({ focused }) => [styles.selector, { backgroundColor: focused ? colors.focused : colors.platter }]}>
        {({ focused }) => {
          const color = focused ? colors.onFocused : ink.text;
          return <>
            <Icon name="chevron.left" color={color} size={24} />
            <Text style={[styles.preset, { color }]}>{name}</Text>
            <Icon name="chevron.right" color={color} size={24} />
          </>;
        }}
      </Focusable>
    </TVFocusGuideView>
    <View style={styles.details}>
      <Text style={styles.track} numberOfLines={1}>{[track?.title, track?.artistCredit].filter(Boolean).join(' · ')}</Text>
      {name === 'Studio Scope' && <ScopeLegend />}
    </View>
  </Animated.View>;
}

const styles = StyleSheet.create({
  header: { position: 'absolute', top: 64, left: tv.gutter, right: tv.gutter, alignItems: 'center', gap: 20 },
  aside: { right: 1060 },
  selector: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', width: 440, height: 76, borderRadius: 38, paddingHorizontal: 24 },
  preset: { ...type.callout, fontWeight: '600' },
  details: { gap: 8, alignItems: 'center', maxWidth: '100%' },
  track: { ...type.callout, color: ink.text },
});
