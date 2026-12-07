import { useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { usePlaybackActions, usePlaybackSpeed, useSleepTimer } from '../playback';
import {
  BottomSheet, Button, ConnectedButtonGroup, haptics, ListGroup, ListItem, Slider, Text, gutter, useM3Colors, type ModalBottomSheetRef,
} from '../material';
import { Icon } from '../ui';
import { PLAYBACK_SPEEDS } from './speed';

/** How a speed reads: "1×", "1.25×". */
export function speedLabel(rate: number): string {
  return `${Number(rate.toFixed(2))}×`;
}

/** The speed nearest `value` that the session offers. */
export function nearestSpeed(value: number): number {
  return PLAYBACK_SPEEDS.reduce((best, speed) => Math.abs(speed - value) < Math.abs(best - value) ? speed : best, PLAYBACK_SPEEDS[0]);
}

/** Closes the sheet on its own motion, then runs what was chosen. */
function useClosing(onClose: () => void) {
  const sheet = useRef<ModalBottomSheetRef>(null);
  return {
    sheet,
    close: (then?: () => void) => {
      const done = () => {
        onClose();
        then?.();
      };
      const hiding = sheet.current?.hide();
      if (hiding) hiding.then(done, done);
      else done();
    },
  };
}

/**
 * Android's sleep timer, from Now Playing's top bar: the lengths and the ends to stop at as a
 * list with the one set checked, and Turn off timer while one is (iOS has the same choices in
 * Now Playing's ⋯ menu). The timer is the session's, so it stops whichever device plays.
 */
export function SleepTimerSheet({ onClose }: { onClose: () => void }) {
  const colors = useM3Colors();
  const sleep = useSleepTimer();
  const actions = usePlaybackActions();
  const { sheet, close } = useClosing(onClose);
  return <BottomSheet sheetRef={sheet} onDismiss={onClose}>
    <View style={styles.header}>
      <Text variant="headlineSmall" accessibilityRole="header">Sleep timer</Text>
      <Text variant="bodyMedium" color={colors.onSurfaceVariant} accessibilityLabel={sleep.spoken ?? undefined}>
        {sleep.label ? `Stops playback ${/^\d/.test(sleep.label) ? `in ${sleep.label}` : `at the ${sleep.label.toLowerCase()}`}` : 'Stop playback after a while, on whichever device plays.'}
      </Text>
    </View>
    <ListGroup style={styles.group}>
      {sleep.choices.map(choice => {
        const chosen = choice.id === sleep.chosen;
        return <ListItem key={choice.id} headline={choice.label} selected={chosen}
          leading={{ icon: choice.request.kind === 'time' ? 'timer' : 'moon.zzz' }}
          trailing={chosen ? <Icon name="checkmark" size={24} color={colors.onSecondaryContainer} /> : undefined}
          accessibilityLabel={chosen ? `${choice.label}, set` : choice.label}
          onPress={() => {
            haptics.confirm();
            close(() => actions.setSleepTimer(choice.request));
          }} />;
      })}
    </ListGroup>
    {sleep.timer && <View style={styles.footer}>
      <Button variant="tonal" icon="moon.zzz" label="Turn off timer" onPress={() => {
        haptics.toggleOff();
        close(() => actions.setSleepTimer(null));
      }} />
    </View>}
  </BottomSheet>;
}

/**
 * Android's playback speed, from Now Playing's top bar: the speed large, a stepped slider from
 * 0.5× to 2× and the common ones as a connected button group, applied as they are chosen. The
 * speed is the session's (iOS has it in Now Playing's ⋯ menu).
 */
export function PlaybackSpeedSheet({ onClose }: { onClose: () => void }) {
  const colors = useM3Colors();
  const { rate, setRate } = usePlaybackSpeed();
  const shown = rate ?? 1;
  const { sheet, close } = useClosing(onClose);
  const set = (value: number) => {
    const next = nearestSpeed(value);
    if (next === shown) return;
    setRate(next);
  };
  const presets = [0.75, 1, 1.25, 1.5, 2] as const;
  return <BottomSheet sheetRef={sheet} onDismiss={onClose}>
    <View style={styles.header}>
      <Text variant="headlineSmall" accessibilityRole="header">Playback speed</Text>
    </View>
    <Text variant="displayMediumEmphasized" style={styles.rate} accessibilityLiveRegion="polite">{speedLabel(shown)}</Text>
    <View style={styles.slider}>
      <Text variant="labelLarge" color={colors.onSurfaceVariant}>0.5×</Text>
      <Slider style={styles.flex} value={shown} min={PLAYBACK_SPEEDS[0]} max={PLAYBACK_SPEEDS[PLAYBACK_SPEEDS.length - 1]}
        steps={PLAYBACK_SPEEDS.length - 2} accessibilityLabel="Playback speed" onValueChange={set} />
      <Text variant="labelLarge" color={colors.onSurfaceVariant}>2×</Text>
    </View>
    <ConnectedButtonGroup style={styles.presets} fill value={presets.find(value => value === shown)?.toString() ?? null}
      options={presets.map(value => ({ key: value.toString(), label: speedLabel(value), accessibilityLabel: `${value} times` }))}
      onChange={key => {
        haptics.segmentTick();
        set(Number(key));
      }} />
    <View style={styles.footer}>
      <Button variant="text" label="Done" onPress={() => close()} />
    </View>
  </BottomSheet>;
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: gutter + 8, gap: 4, paddingBottom: 16 },
  group: { marginHorizontal: gutter },
  footer: { flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: gutter, paddingTop: 16, paddingBottom: 24 },
  rate: { textAlign: 'center', fontVariant: ['tabular-nums'], paddingVertical: 8 },
  slider: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: gutter + 8, paddingVertical: 8 },
  flex: { flex: 1 },
  presets: { marginHorizontal: gutter, marginTop: 8 },
});
