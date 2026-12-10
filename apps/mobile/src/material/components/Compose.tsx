import {
  AlertDialog,
  Box,
  CircularProgressIndicator,
  CircularWavyProgressIndicator,
  Column,
  FlowRow,
  ContainedLoadingIndicator,
  Host,
  LinearProgressIndicator,
  LinearWavyProgressIndicator,
  LoadingIndicator as ComposeLoadingIndicator,
  ModalBottomSheet,
  RadioButton,
  Row,
  RNHostView,
  Slider as ComposeSlider,
  Switch as ComposeSwitch,
  Text as ComposeText,
  TextButton,
  type HostProps,
  type ModalBottomSheetRef,
} from '@expo/ui/jetpack-compose';
import { background, clip, defaultMinSize, size as sized, fillMaxWidth, padding, semantics, selectable, selectableGroup, Shapes, verticalScroll, weight, type ModifierConfig } from '@expo/ui/jetpack-compose/modifiers';
import { useMemo, useState, type ReactNode, type Ref } from 'react';
import { StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { sentenceCase } from '../../dialogButtons';
import { materialSymbol } from '../../ui';
import { haptics } from '../haptics';
import { useM3Scheme } from '../MaterialTheme';
import { sheetSurface, withAlpha } from '../scheme';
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

export type MaterialShapeName = keyof typeof Shapes.Material;

/**
 * One of Expressive's `MaterialShapes` (a cookie, a clover, a burst…) filled with `color`, with
 * React Native children centred on it: a hero's brand mark, an empty state's icon. Decoration,
 * so a single one on a screen, never per row.
 */
export function MaterialShape({ name, size, color, children, style }: {
  name: MaterialShapeName;
  size: number;
  color: string;
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return <View style={[styles.shape, { width: size, height: size }, style]}>
    <M3Host style={StyleSheet.absoluteFill} pointerEvents="none">
      <Box modifiers={[sized(size, size), clip(Shapes.Material[name]), background(color)]} />
    </M3Host>
    {children}
  </View>;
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
export function Slider({ value, onValueChange, onSlidingComplete, min = 0, max = 1, steps = 0, disabled = false, accessibilityLabel, valueDescription, style, colors, size = 'default' }: {
  value: number;
  onValueChange?: (value: number) => void;
  onSlidingComplete?: () => void;
  min?: number;
  max?: number;
  steps?: number;
  disabled?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  valueDescription?: string;
  /**
   * The roles' colours by default. On a cover-coloured page the inactive track
   * (`secondaryContainer`) can sit at the page's own tone and vanish: give it one that shows.
   */
  colors?: { active?: string; inactive?: string };
  /**
   * `quiet`: a thin track (6 dp) and a short handle, for a slider under more important controls
   * (Now Playing's volume under the transport). Material's 16 dp track otherwise.
   */
  size?: 'default' | 'quiet';
}) {
  const sliderColors = useMemo(() => colors && {
    thumbColor: colors.active, activeTrackColor: colors.active, activeTickColor: colors.inactive,
    inactiveTrackColor: colors.inactive, inactiveTickColor: colors.active,
  }, [colors]);
  return <View style={[styles.slider, style]}>
    <M3Host style={styles.fill}>
      <ComposeSlider modifiers={[semantics({ contentDescription: accessibilityLabel, stateDescription: valueDescription })]} value={value} min={min} max={max} steps={steps} enabled={!disabled} colors={sliderColors}
        {...size === 'quiet' ? quietSlider : null}
        onValueChange={next => {
          if (steps > 0) haptics.segmentTick();
          onValueChange?.(next);
        }}
        onValueChangeFinished={onSlidingComplete} />
    </M3Host>
  </View>;
}

const quietSlider = { trackHeight: 6, thumbHeight: 24 } as const;

/**
 * A volume slider's colours: the active track in `secondary` over a faint `onSurfaceVariant`
 * track (the device picker's), or with `quiet` (Now Playing's, under the transport) all in the
 * neutral `onSurfaceVariant`, so it reads as a setting beside the song's progress and play,
 * never a bar in the page's colour.
 */
export function useVolumeSliderColors(quiet = false): { active: string; inactive: string } {
  const { colors } = useM3Scheme();
  return useMemo(() => ({ active: quiet ? colors.onSurfaceVariant : colors.secondary, inactive: withAlpha(colors.onSurfaceVariant, quiet ? 0.16 : 0.2) }), [colors, quiet]);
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

/** A dialog's button. `destructive` draws it in `error`, for an action that deletes or ends something. */
export type DialogAction = { label: string; onPress: () => void; destructive?: boolean };

const buttonText = { fontFamily: fonts.text, fontSize: 14, lineHeight: 20, fontWeight: '500' } as const;
/**
 * Every dialog's headline: headlineSmall emphasized, as every other title in the app (a sheet's,
 * a page's, Share's dialog drawn in React Native), so no dialog reads lighter than the next.
 */
const dialogTitle = { fontFamily: fonts.text, fontSize: 24, lineHeight: 32, fontWeight: '700' } as const;

/**
 * The button as a single accessibility node, a button named `label` that presses as a tap does
 * (`buttonSemantics` in the root patch to `@expo/ui`). Compose gives a node its role's class only
 * when it has no children: a text button kept its label as a child, and every accessibility
 * client but TalkBack saw a nameless group with a button and a name inside it.
 */
const buttonSemantics = (label: string, onPress: () => void): ModifierConfig =>
  ({ $type: 'buttonSemantics', label, eventListener: onPress });

/**
 * A choice in a radio list as a single accessibility node: a radio button named `label`, checked
 * when `selected`, that picks as a tap does (`radioSemantics` in the root patch to `@expo/ui`).
 * Without it the row read as a nameless group holding a nameless radio button and its label.
 */
const radioSemantics = (label: string, selected: boolean, onPress: () => void): ModifierConfig =>
  ({ $type: 'radioSemantics', label, selected, eventListener: onPress });

function DialogButton({ action }: { action: DialogAction }) {
  const { colors } = useM3Scheme();
  return <TextButton onClick={action.onPress} colors={{ contentColor: action.destructive ? colors.error : colors.primary }}
    modifiers={[buttonSemantics(action.label, action.onPress)]}>
    <ComposeText style={buttonText}>{action.label}</ComposeText>
  </TextButton>;
}

/**
 * Material's basic dialog (Compose `AlertDialog`): 28 dp corners on `surfaceContainerHigh`, an
 * optional icon over a headlineSmall title (centred under an icon, as M3 has it), bodyMedium
 * text and text-button actions at the end, with the platform's dialog window (scrim, back to
 * dismiss, TalkBack focus). For a decision that must interrupt, such as a destructive
 * confirmation; menus go in a sheet. Render it while `visible`.
 *
 * `dismiss` sits before `confirm`; `actions` (rare: a third choice) go between them. Back and a
 * tap on the scrim call `onDismiss`, unless `dismissible` is false (a dialog that must be
 * answered with one of its buttons).
 */
export function Dialog({ visible, title, text, icon, confirm, dismiss, actions, onDismiss, dismissible = true }: {
  visible: boolean;
  title: string;
  text?: string;
  /** An SF Symbol name, drawn as its Material Symbol in `secondary` above the title. */
  icon?: string;
  confirm: DialogAction;
  dismiss?: DialogAction;
  actions?: readonly DialogAction[];
  onDismiss: () => void;
  dismissible?: boolean;
}) {
  const { colors } = useM3Scheme();
  if (!visible) return null;
  const buttons = [...dismiss ? [dismiss] : [], ...actions ?? [], confirm];
  return <M3Host style={styles.zero}>
    <AlertDialog onDismissRequest={onDismiss}
      properties={{ dismissOnBackPress: dismissible, dismissOnClickOutside: dismissible }}
      colors={{ containerColor: colors.surfaceContainerHigh, titleContentColor: colors.onSurface, textContentColor: colors.onSurfaceVariant, iconContentColor: colors.secondary }}>
      {icon ? <AlertDialog.Icon>
        <ComposeText style={{ fontFamily: 'MaterialSymbolsRounded', fontSize: 24, lineHeight: 24 }}>{materialSymbol(icon)}</ComposeText>
      </AlertDialog.Icon> : null}
      <AlertDialog.Title>
        <ComposeText style={{ ...dialogTitle, textAlign: icon ? 'center' : undefined }}>{title}</ComposeText>
      </AlertDialog.Title>
      {text ? <AlertDialog.Text>
        <ComposeText style={{ fontFamily: fonts.text, fontSize: 14, lineHeight: 20 }}>{text}</ComposeText>
      </AlertDialog.Text> : null}
      {/* All the buttons in the confirm slot, wrapping to a second line when they do not fit
          (three buttons, a large font): Compose's own two slots hold one button each. */}
      <AlertDialog.ConfirmButton>
        <FlowRow horizontalArrangement={{ spacedBy: 8 }}>
          {buttons.map(action => <DialogButton key={action.label} action={action} />)}
        </FlowRow>
      </AlertDialog.ConfirmButton>
    </AlertDialog>
  </M3Host>;
}

export type ChoiceOption<T extends string | number> = { value: T; label: string; description?: string };

/**
 * Material's single-choice dialog: a radio list (each row 56 dp, the whole row the target), the
 * current value checked. Picking one applies it and closes the dialog, as Android's own settings
 * do; Cancel closes it unchanged. For a setting with a handful of values (a quality, a limit).
 * `stops`: for an ordered scale (a length of time), a slider with a stop at each value instead,
 * the choice in large type above it, applied with OK. Labels are put in sentence case.
 */
export function ChoiceDialog<T extends string | number>({ visible, ...props }: ChoiceDialogProps<T> & { visible: boolean }) {
  if (!visible) return null;
  return props.stops ? <StopsDialog {...props} /> : <RadioDialog {...props} />;
}

type ChoiceDialogProps<T extends string | number> = {
  title: string;
  /** Under the title, above the choices: what the setting does. */
  text?: string;
  options: readonly ChoiceOption<T>[];
  value: T;
  onChange: (value: T) => void;
  onDismiss: () => void;
  stops?: boolean;
};

const dialogText = { fontFamily: fonts.text, fontSize: 14, lineHeight: 20 } as const;

function RadioDialog<T extends string | number>({ title, options, value, onChange, onDismiss, text }: ChoiceDialogProps<T>) {
  const { colors } = useM3Scheme();
  const pick = (next: T) => {
    if (next !== value) haptics.segmentTick();
    onDismiss();
    if (next !== value) onChange(next);
  };
  return <M3Host style={styles.zero}>
    <AlertDialog onDismissRequest={onDismiss}
      colors={{ containerColor: colors.surfaceContainerHigh, titleContentColor: colors.onSurface, textContentColor: colors.onSurface }}>
      <AlertDialog.Title>
        <ComposeText style={dialogTitle}>{sentenceCase(title)}</ComposeText>
      </AlertDialog.Title>
      <AlertDialog.Text>
        <Column modifiers={[selectableGroup(), verticalScroll()]}>
          {text ? <ComposeText color={colors.onSurfaceVariant} style={dialogText}
            modifiers={[padding(0, 0, 0, 8)]}>{sentenceCase(text)}</ComposeText> : null}
          {options.map(option => <Row key={String(option.value)} verticalAlignment="center" horizontalArrangement={{ spacedBy: 16 }}
            modifiers={[fillMaxWidth(), defaultMinSize({ minHeight: 56 }), clip(Shapes.RoundedCorner(12)),
              radioSemantics(option.description ? `${sentenceCase(option.label)}, ${sentenceCase(option.description)}` : sentenceCase(option.label),
                option.value === value, () => pick(option.value)),
              selectable(option.value === value, () => pick(option.value), 'radioButton')]}>
            <RadioButton selected={option.value === value}
              colors={{ selectedColor: colors.primary, unselectedColor: colors.onSurfaceVariant }} />
            <Column modifiers={[weight(1)]}>
              <ComposeText color={colors.onSurface} style={{ fontFamily: fonts.text, fontSize: 16, lineHeight: 24 }}>{sentenceCase(option.label)}</ComposeText>
              {option.description ? <ComposeText color={colors.onSurfaceVariant}
                style={dialogText}>{sentenceCase(option.description)}</ComposeText> : null}
            </Column>
          </Row>)}
        </Column>
      </AlertDialog.Text>
      <AlertDialog.ConfirmButton>
        <DialogButton action={{ label: 'Cancel', onPress: onDismiss }} />
      </AlertDialog.ConfirmButton>
    </AlertDialog>
  </M3Host>;
}

function StopsDialog<T extends string | number>({ title, options, value, onChange, onDismiss, text }: ChoiceDialogProps<T>) {
  const { colors } = useM3Scheme();
  const [index, setIndex] = useState(() => Math.max(0, options.findIndex(option => option.value === value)));
  const last = options.length - 1;
  const apply = () => {
    onDismiss();
    if (options[index].value !== value) onChange(options[index].value);
  };
  return <M3Host style={styles.zero}>
    <AlertDialog onDismissRequest={onDismiss}
      colors={{ containerColor: colors.surfaceContainerHigh, titleContentColor: colors.onSurface, textContentColor: colors.onSurface }}>
      <AlertDialog.Title>
        <ComposeText style={dialogTitle}>{sentenceCase(title)}</ComposeText>
      </AlertDialog.Title>
      <AlertDialog.Text>
        <Column modifiers={[verticalScroll()]}>
          {text ? <ComposeText color={colors.onSurfaceVariant} style={dialogText}
            modifiers={[padding(0, 0, 0, 16)]}>{sentenceCase(text)}</ComposeText> : null}
          <ComposeText color={colors.onSurface} style={{ fontFamily: fonts.text, fontSize: 32, lineHeight: 40, textAlign: 'center' }}
            modifiers={[fillMaxWidth()]}>{sentenceCase(options[index].label)}</ComposeText>
          <ComposeSlider value={index} min={0} max={last} steps={Math.max(0, last - 1)} modifiers={[fillMaxWidth(), padding(0, 8, 0, 0)]}
            onValueChange={next => {
              const step = Math.round(next);
              if (step === index) return;
              haptics.segmentTick();
              setIndex(step);
            }} />
          <Row horizontalArrangement="spaceBetween" modifiers={[fillMaxWidth()]}>
            <ComposeText color={colors.onSurfaceVariant} style={dialogText}>{sentenceCase(options[0].label)}</ComposeText>
            <ComposeText color={colors.onSurfaceVariant} style={dialogText}>{sentenceCase(options[last].label)}</ComposeText>
          </Row>
        </Column>
      </AlertDialog.Text>
      <AlertDialog.ConfirmButton>
        <FlowRow horizontalArrangement={{ spacedBy: 8 }}>
          <DialogButton action={{ label: 'Cancel', onPress: onDismiss }} />
          <DialogButton action={{ label: 'OK', onPress: apply }} />
        </FlowRow>
      </AlertDialog.ConfirmButton>
    </AlertDialog>
  </M3Host>;
}

/**
 * How much a modal sheet's scrim dims what is under it. Material's 32 % barely shows over a pale
 * page, and the sheet's surface is pale too; a darker scrim sets the sheet apart in both.
 */
const sheetScrim = { light: 0.4, dark: 0.5 } as const;
/** Compose's `BottomSheetDefaults.SheetMaxWidth`. */
const sheetMaxWidth = 640;

/**
 * The room under a bottom sheet's last row: the gesture bar, which Compose's sheet draws under,
 * and 16 dp more, so the last row never sits on the bar and reads as the end of the list. Every
 * sheet pads its list's end by it (inside the scroll, so a long list scrolls its end clear).
 */
export const sheetEnd = (bottomInset: number) => bottomInset + 16;

/**
 * A modal bottom sheet: Compose's own (`sheetSurface`, 28 dp top corners, the drag
 * handle, the scrim, M3's settle motion, and the predictive back gesture that shrinks it as
 * the user swipes back) holding React Native content. Render it while open; `onDismiss` runs
 * once it has animated away (a drag down, the scrim, back). Content is laid out at its own
 * height; a long list inside should be a `ScrollView` with a max height.
 *
 * `halfDetent`: a sheet taller than half the screen opens at half height, and a drag up
 * anywhere on it (the `@expo/ui` patch hands the drag to the sheet) grows it to its full
 * height, as Material's sheets with a partially expanded state do. A drag down still dismisses
 * it from either height. `detent` moves where it rests (its height there, in dp from the screen's
 * foot) and fades its content into its surface over the bottom `bottomFade` dp while it runs on
 * below the screen (`halfDetent` in `songSheet.ts`); the fade goes as the sheet rises to its end.
 */
export function BottomSheet({ children, title, onDismiss, halfDetent = false, detent, sheetRef }: {
  children: ReactNode;
  onDismiss: () => void;
  title: string;
  halfDetent?: boolean;
  detent?: { partialHeight: number; bottomFade: number } | null;
  /** `hide()` animates it away (then call what follows yourself: it does not call `onDismiss`). */
  sheetRef?: Ref<ModalBottomSheetRef>;
}) {
  const { colors, dark } = useM3Scheme();
  // Content is laid out at the sheet's width (Compose's sheet is at most 640 dp wide), never its
  // natural width: measured unbounded, a long title or subtitle ran off the sheet's edge rather
  // than ending in an ellipsis.
  const { width } = useWindowDimensions();
  return <M3Host style={styles.zero}>
    <ModalBottomSheet modifiers={[semantics({ paneTitle: title })]} ref={sheetRef} onDismissRequest={onDismiss} skipPartiallyExpanded={!halfDetent}
      partialHeight={halfDetent ? detent?.partialHeight : undefined} bottomFade={halfDetent ? detent?.bottomFade : undefined}
      containerColor={sheetSurface(colors, dark)} contentColor={colors.onSurface} showDragHandle
      scrimColor={withAlpha(colors.scrim.slice(0, 7), dark ? sheetScrim.dark : sheetScrim.light)}>
      <RNHostView matchContents={{ vertical: true }}>
        <View style={{ width: Math.min(width, sheetMaxWidth) }}>{children}</View>
      </RNHostView>
    </ModalBottomSheet>
  </M3Host>;
}

const styles = StyleSheet.create({
  shape: { alignItems: 'center', justifyContent: 'center' },
  fill: { flex: 1 },
  zero: { position: 'absolute', width: 0, height: 0 },
  switch: { width: 52, height: 32 },
  slider: { height: 44, alignSelf: 'stretch' },
  linear: { height: 4, alignSelf: 'stretch' },
  wavyLinear: { height: 10, alignSelf: 'stretch' },
});
