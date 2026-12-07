import {
  AlertDialog,
  CircularProgressIndicator,
  CircularWavyProgressIndicator,
  ContainedLoadingIndicator,
  Host,
  LinearProgressIndicator,
  LinearWavyProgressIndicator,
  LoadingIndicator as ComposeLoadingIndicator,
  ModalBottomSheet,
  RNHostView,
  Slider as ComposeSlider,
  Switch as ComposeSwitch,
  Text as ComposeText,
  TextButton,
  type HostProps,
  type ModalBottomSheetRef,
} from '@expo/ui/jetpack-compose';
import { useMemo, type ReactNode, type Ref } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { haptics } from '../haptics';
import { useM3Scheme } from '../MaterialTheme';
import { fonts } from '../tokens';

/**
 * An Expo UI `Host` themed with the scheme in effect here (the wallpaper's, the brand's, or a
 * cover's inside `ContentScheme`), so Compose controls match the React Native ones exactly.
 * Mounting a `Host` costs a ComposeView and its composition: use one per control on a screen,
 * never one per row of a list (docs/android-design.md has the numbers).
 */
export function M3Host({ children, ...props }: Omit<HostProps, 'colorScheme' | 'seedColor' | 'colorOverrides'>) {
  const { colors, dark } = useM3Scheme();
  const overrides = useMemo(() => ({ ...colors }) as HostProps['colorOverrides'], [colors]);
  return <Host {...props} colorScheme={dark ? 'dark' : 'light'} colorOverrides={overrides}>{children}</Host>;
}

/**
 * Material's switch (Compose): 52 × 32, the handle growing from 16 to 24 dp as it turns on and
 * to 28 while pressed, on the spatial spring. Plays Android's toggle haptics.
 */
export function Switch({ value, onValueChange, disabled = false, accessibilityLabel, style }: {
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return <View style={[styles.switch, style]} accessible accessibilityRole="switch" accessibilityLabel={accessibilityLabel}
    accessibilityState={{ checked: value, disabled }}
    accessibilityActions={[{ name: 'activate' }]} onAccessibilityAction={() => !disabled && onValueChange(!value)}>
    <M3Host style={styles.fill}>
      <ComposeSwitch value={value} enabled={!disabled} onCheckedChange={next => {
        (next ? haptics.toggleOn : haptics.toggleOff)();
        onValueChange(next);
      }} />
    </M3Host>
  </View>;
}

/**
 * Material 3 Expressive's slider (Compose): a 16 dp track with a 4 dp handle that thins while
 * dragged, the gap around the handle and the stop indicator at the end. `steps` adds ticks
 * with a segment haptic at each. Values report while dragging; `onSlidingComplete` at the end.
 */
export function Slider({ value, onValueChange, onSlidingComplete, min = 0, max = 1, steps = 0, disabled = false, accessibilityLabel, style }: {
  value: number;
  onValueChange?: (value: number) => void;
  onSlidingComplete?: () => void;
  min?: number;
  max?: number;
  steps?: number;
  disabled?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return <View style={[styles.slider, style]} accessibilityLabel={accessibilityLabel}>
    <M3Host style={styles.fill}>
      <ComposeSlider value={value} min={min} max={max} steps={steps} enabled={!disabled}
        onValueChange={next => {
          if (steps > 0) haptics.segmentTick();
          onValueChange?.(next);
        }}
        onValueChangeFinished={onSlidingComplete} />
    </M3Host>
  </View>;
}

/**
 * Expressive's loading indicator: a shape morphing through the `MaterialShapes` (soft burst,
 * cookie, pentagon, pill, sunny…) as it turns, for waits under a few seconds (a page's first
 * load, a sheet fetching). `contained` puts it in a `primaryContainer` circle, over content.
 * 48 dp. For progress you can measure, use `LinearProgress` or `CircularProgress`.
 */
export function LoadingIndicator({ contained = false, size = 48, accessibilityLabel = 'Loading', style }: {
  contained?: boolean;
  size?: number;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useM3Scheme();
  return <View style={[{ width: size, height: size }, style]} accessible accessibilityRole="progressbar" accessibilityLabel={accessibilityLabel}>
    <M3Host style={styles.fill}>
      {contained
        ? <ContainedLoadingIndicator containerColor={colors.primaryContainer} color={colors.onPrimaryContainer} />
        : <ComposeLoadingIndicator color={colors.primary} />}
    </M3Host>
  </View>;
}

/**
 * A linear progress indicator: `primary` on a `secondaryContainer` track with the 4 dp gap and
 * stop dot. `wavy` (Expressive) for something the user waits on actively (a download, a scan);
 * flat for quiet, ambient progress. `progress` null is indeterminate.
 */
export function LinearProgress({ progress, wavy = false, style }: { progress: number | null; wavy?: boolean; style?: StyleProp<ViewStyle> }) {
  const { colors } = useM3Scheme();
  return <View style={[wavy ? styles.wavyLinear : styles.linear, style]} accessible accessibilityRole="progressbar"
    accessibilityValue={progress === null ? undefined : { min: 0, max: 100, now: Math.round(progress * 100) }}>
    <M3Host style={styles.fill}>
      {wavy
        ? <LinearWavyProgressIndicator progress={progress} color={colors.primary} trackColor={colors.secondaryContainer} />
        : <LinearProgressIndicator progress={progress} color={colors.primary} trackColor={colors.secondaryContainer} />}
    </M3Host>
  </View>;
}

/** A circular progress indicator (40 dp; 48 wavy), as `LinearProgress`. */
export function CircularProgress({ progress, wavy = false, style }: { progress: number | null; wavy?: boolean; style?: StyleProp<ViewStyle> }) {
  const { colors } = useM3Scheme();
  const size = wavy ? 48 : 40;
  return <View style={[{ width: size, height: size }, style]} accessible accessibilityRole="progressbar"
    accessibilityValue={progress === null ? undefined : { min: 0, max: 100, now: Math.round(progress * 100) }}>
    <M3Host style={styles.fill}>
      {wavy
        ? <CircularWavyProgressIndicator progress={progress} color={colors.primary} trackColor={colors.secondaryContainer} />
        : <CircularProgressIndicator progress={progress} color={colors.primary} trackColor={colors.secondaryContainer} />}
    </M3Host>
  </View>;
}

export type { ModalBottomSheetRef };

export type DialogAction = { label: string; onPress: () => void };

/**
 * Material's basic dialog (Compose `AlertDialog`): 28 dp corners on `surfaceContainerHigh`, a
 * headlineSmall title, bodyMedium text and text-button actions, with the platform's dialog
 * window (scrim, back to dismiss, TalkBack focus). For a decision that must interrupt, such as
 * a destructive confirmation; menus and choices go in a sheet. Render it while `visible`.
 */
export function Dialog({ visible, title, text, confirm, dismiss, onDismiss }: {
  visible: boolean;
  title: string;
  text?: string;
  confirm: DialogAction;
  dismiss?: DialogAction;
  onDismiss: () => void;
}) {
  const { colors } = useM3Scheme();
  if (!visible) return null;
  return <M3Host style={styles.zero}>
    <AlertDialog onDismissRequest={onDismiss} colors={{ containerColor: colors.surfaceContainerHigh, titleContentColor: colors.onSurface, textContentColor: colors.onSurfaceVariant }}>
      <AlertDialog.Title>
        <ComposeText style={{ fontFamily: fonts.text, fontSize: 24, lineHeight: 32 }}>{title}</ComposeText>
      </AlertDialog.Title>
      {text ? <AlertDialog.Text>
        <ComposeText style={{ fontFamily: fonts.text, fontSize: 14, lineHeight: 20 }}>{text}</ComposeText>
      </AlertDialog.Text> : null}
      <AlertDialog.ConfirmButton>
        <TextButton onClick={confirm.onPress}>
          <ComposeText style={{ fontFamily: fonts.text, fontSize: 14, fontWeight: '500' }}>{confirm.label}</ComposeText>
        </TextButton>
      </AlertDialog.ConfirmButton>
      {dismiss ? <AlertDialog.DismissButton>
        <TextButton onClick={dismiss.onPress}>
          <ComposeText style={{ fontFamily: fonts.text, fontSize: 14, fontWeight: '500' }}>{dismiss.label}</ComposeText>
        </TextButton>
      </AlertDialog.DismissButton> : null}
    </AlertDialog>
  </M3Host>;
}

/**
 * A modal bottom sheet: Compose's own (`surfaceContainerLow`, 28 dp top corners, the drag
 * handle, the scrim, M3's settle motion, and the predictive back gesture that shrinks it as
 * the user swipes back) holding React Native content. Render it while open; `onDismiss` runs
 * once it has animated away (a drag down, the scrim, back). Content is laid out at its own
 * height; a long list inside should be a `ScrollView` with a max height.
 */
export function BottomSheet({ children, onDismiss, fullHeight = false, sheetRef }: {
  children: ReactNode;
  onDismiss: () => void;
  fullHeight?: boolean;
  /** `hide()` animates it away (then call what follows yourself: it does not call `onDismiss`). */
  sheetRef?: Ref<ModalBottomSheetRef>;
}) {
  const { colors } = useM3Scheme();
  return <M3Host style={styles.zero}>
    <ModalBottomSheet ref={sheetRef} onDismissRequest={onDismiss} skipPartiallyExpanded={!fullHeight}
      containerColor={colors.surfaceContainerLow} contentColor={colors.onSurface} showDragHandle>
      <RNHostView matchContents={{ vertical: true }}>
        <View>{children}</View>
      </RNHostView>
    </ModalBottomSheet>
  </M3Host>;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  zero: { position: 'absolute', width: 0, height: 0 },
  switch: { width: 52, height: 32 },
  slider: { height: 44, alignSelf: 'stretch' },
  linear: { height: 4, alignSelf: 'stretch' },
  wavyLinear: { height: 10, alignSelf: 'stretch' },
});
