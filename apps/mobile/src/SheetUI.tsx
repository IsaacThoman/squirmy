import { useIsFocused } from 'expo-router';
import { useState, type ReactElement, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Artwork, TrackSummary as Track } from '@squirmy/contracts';
import { SwitchItem } from './account/SettingsList';
import { volumePercent } from './material/playbackAccessibility';
import { useTalkBackFocus } from './material/useTalkBackFocus';
import { BrandMark } from './BrandMark';
import { displayFontScale } from './fontScale';
import {
  Button, ChoiceDialog, IconButton, ShownPageScheme, Slider, Text, TextField, gutter, list, shape, sheetSurface, state, useM3Colors, useM3Scheme, useVolumeSliderColors, withAlpha,
} from './material';
import { Cover, Icon } from './ui';

/**
 * `onClose` is how the sheet's own actions close it; Android's sheets have no close button (the
 * handle, the scrim and back close them). `onBack`: the sheet replaced another in place (Listen
 * together, opened from the device picker), which a back arrow before the title returns to.
 */
export type SheetFrameProps = { title: string; onClose: () => void; onBack?: () => void; children?: ReactNode };
/**
 * `destructive` colors the row for an action that ends something, such as signing out.
 * `busy`: what it started waits on the server; a spinner stands in for its checkmark's place.
 */
export type SheetRowProps = {
  title: string; subtitle?: string; icon: string; color?: string;
  selected?: boolean; destructive?: boolean; busy?: boolean; onPress: () => void;
  /** iOS: a picture in the symbol's place, such as a playlist's cover (`size` points square). Android shows the symbol. */
  cover?: { node: ReactNode; size: number };
  /**
   * What the row does, said under its title on Android. iOS lists keep a row to its title, so
   * there it is the row's VoiceOver hint instead.
   */
  hint?: string;
  /** iOS: told where the row is in the window whenever it moves, for a popover to point at it. */
  onFrame?: (frame: { x: number; y: number; width: number; height: number }) => void;
};
/** `address`: the subtitle is a server address, kept on one line and shortened in the middle, never wrapped (wrapped, iOS hyphenates a host name). */
export type SheetInfoProps = { icon: string; title: string; subtitle: string; address?: boolean };
/**
 * `mark` puts the mascot above the text, for the app's own version. `error`: what the sheet
 * tried was refused, said in the error color where it happened (the app has no toasts).
 */
export type SheetNoteProps = { mark?: boolean; error?: boolean; children: string };
export type SheetPictureProps = { children: ReactElement };
/** `collection`: an album shown in the track's place, for a sheet about all its songs. */
export type TrackSummaryProps = {
  track: Track | undefined; subtitle?: string; collection?: { title: string; artwork: Artwork | null | undefined };
  /** Whether the song plays: Android's playing glyph shows only while it does. */
  playing?: boolean;
};
export type SheetSliderProps = { label: string; value: number; onChange: (value: number) => void };
export type SheetFieldProps = {
  label: string; value: string; onChange: (value: string) => void; onSubmit: () => void; autoFocus?: boolean;
  /** The longest text the server takes; typing stops there. */
  maxLength?: number;
  /** iOS: a link, with the URL keyboard and no capitals or corrections. */
  url?: boolean;
};
/**
 * `confirms`: the action completes what the sheet is for (Save, Create). iOS shows it as the ✓
 * in the sheet's toolbar; Android keeps its filled button. `secondary`: another way out of the
 * same step (Enter Another Code), which iOS draws as a plain row so the sheet keeps one
 * prominent action.
 */
export type SheetActionProps = { title: string; disabled?: boolean; confirms?: boolean; secondary?: boolean; onPress: () => void };
/** A heading over label and value pairs, such as a song's file and how it plays. */
export type SheetFactsProps = { title: string; rows: readonly { label: string; value: string }[] };
export type SheetScrollProps = { height: number; children: ReactNode };
/**
 * `title`: a heading over the rows, as `SheetFacts` has, for rows that are a section of the
 * sheet. `footer`: an explanation under them, as a list section's footer.
 */
export type SheetRowsProps = { title?: string; footer?: string; children: ReactNode };
export type SheetSwitchProps = { label: string; value: boolean; disabled?: boolean; onChange: (value: boolean) => void };
export type SheetPickerRowProps<T extends string | number> = {
  label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void;
};
export type SheetLoadingProps = { label?: string };

/*
 * Android's sheets in Material 3 Expressive: the drag handle, a headlineSmall title (no close
 * button: a bottom sheet goes by its handle, its scrim and back), rows as a segmented list (16 dp outer corners, 4 dp inner, 2 dp apart) on
 * `surfaceContainer` over the sheet's surface (`sheetSurface`), the error colour for an action that
 * ends something, and a filled button for the sheet's one action. The API is the iOS sheets'
 * (SheetUI.ios.tsx), so every sheet takes this look without changing.
 */

/**
 * A sheet route in the scheme of what it was opened from: Now Playing while it is open (the
 * device picker, Listen together), else the cover-coloured page on screen, else the app's
 * (`ShownPageScheme`). The sheet's own window is filled in the app's colours by the stack, so
 * its content paints the sheet's container in the scheme it takes.
 */
export function SheetScheme({ children }: { children: ReactNode }) {
  return <ShownPageScheme sheet><SchemeFill>{children}</SchemeFill></ShownPageScheme>;
}

function SchemeFill({ children }: { children: ReactNode }) {
  const { colors, dark } = useM3Scheme();
  return <View style={{ backgroundColor: sheetSurface(colors, dark) }}>{children}</View>;
}

/**
 * The handle and title; content taller than the screen scrolls under them. The
 * scroll area stops where the whole sheet (handle, header, the scroll area and the room over the
 * gesture bar) still fits under the gap the system keeps above a full-height sheet, so its last
 * line, such as the account sheet's version, is never cut off by the sheet's edge.
 */
export function SheetFrame({ title, onClose, onBack, children }: SheetFrameProps) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const bottom = Math.max(16, insets.bottom + 8);
  return (
    <View style={[styles.sheet, { paddingBottom: bottom }]}>
      <DragHandle />
      <SheetFormHeader title={title} onClose={onClose} onBack={onBack} />
      <ScrollView style={{ maxHeight: height - insets.top - sheetTopGap - sheetChrome - bottom }} contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled" bounces={false}>
        {children}
      </ScrollView>
    </View>
  );
}

/** The room the system leaves above a form sheet at its tallest (measured 31 dp on Android 16), and a little more. */
const sheetTopGap = 40;
/** The handle's slot and the header above the scroll area. */
const sheetChrome = 28 + 56;

function DragHandle() {
  const colors = useM3Colors();
  return <View style={styles.handleSlot} importantForAccessibility="no-hide-descendants">
    <View style={[styles.handle, { backgroundColor: withAlpha(colors.onSurfaceVariant, 0.4) }]} />
  </View>;
}

/**
 * A sheet's title, fixed above content that scrolls beneath it, after a back arrow when the
 * sheet took another's place. No close button: that is iOS's sheet; Material's bottom sheet
 * closes by its handle, its scrim and back.
 */
function SheetFormHeader({ title, onBack }: SheetFrameProps) {
  const heading = useTalkBackFocus(useIsFocused());
  return <View style={[styles.header, onBack ? styles.headerWithBack : null]}>
    {onBack ? <IconButton icon="arrow.left" accessibilityLabel="Back" onPress={onBack} /> : null}
    <Text ref={heading} variant="headlineSmallEmphasized" accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} style={styles.flex}>{title}</Text>
  </View>;
}

export function SheetRows({ title, footer, children }: SheetRowsProps) {
  return <View>
    {title ? <SectionTitle title={title} /> : null}
    <View style={[styles.rows, footer ? styles.aboveFooter : null]}>{children}</View>
    {footer && <SheetNote>{footer}</SheetNote>}
  </View>;
}

export function SheetSwitch({ label, ...props }: SheetSwitchProps) {
  return <SwitchItem headline={label} {...props} segment={{ first: true, last: true }} />;
}

function SectionTitle({ title }: { title: string }) {
  const colors = useM3Colors();
  return <Text variant="titleSmall" color={colors.primary} accessibilityRole="header" style={styles.sectionTitle}>{title}</Text>;
}

/** Rows that scroll inside a sheet of this height, for lists that would not fit. */
export function SheetScroll({ height, children }: SheetScrollProps) {
  return <ScrollView style={{ maxHeight: height }} contentContainerStyle={styles.rows} keyboardShouldPersistTaps="handled">{children}</ScrollView>;
}

export function SheetRow({ title, subtitle: shown, hint, icon, color, selected, destructive, busy, onPress }: SheetRowProps) {
  const subtitle = shown ?? hint;
  const colors = useM3Colors();
  const tone = destructive ? colors.error : undefined;
  // The chosen row is marked by a quiet tint of `secondaryContainer`, its filled icon and the
  // check; its text stays the page's, so the row is not the heaviest thing on the sheet.
  return (
    <Pressable accessibilityRole="button" accessibilityState={selected === undefined && !busy ? undefined : { selected, busy }}
      onPress={onPress} android_ripple={{ color: withAlpha(colors.onSurface, state.pressed), foreground: true }}
      style={[styles.row, { backgroundColor: selected ? withAlpha(colors.secondaryContainer, selectedFill) : colors.surfaceContainer }]}>
      <Icon name={icon} size={list.icon} color={tone ?? color ?? (selected ? colors.onSecondaryContainer : colors.onSurfaceVariant)} filled={selected} />
      <View style={styles.flex}>
        <Text variant="bodyLarge" color={tone ?? colors.onSurface}>{title}</Text>
        {subtitle ? <Text variant="bodyMedium" color={colors.onSurfaceVariant}>{subtitle}</Text> : null}
      </View>
      {busy ? <ActivityIndicator color={colors.primary} /> : selected && <Icon name="checkmark" size={24} color={colors.onSecondaryContainer} />}
    </Pressable>
  );
}

/** How much of `secondaryContainer` a chosen row takes over the sheet. */
const selectedFill = 0.6;

/** Small print in a sheet, such as the app's version, or a refusal in `error`. */
export function SheetNote({ mark, error, children }: SheetNoteProps) {
  const colors = useM3Colors();
  const text = <Text variant={error ? 'bodyMediumEmphasized' : 'bodyMedium'} color={error ? colors.error : colors.onSurfaceVariant}
    accessibilityLiveRegion={error ? 'polite' : 'none'} style={[styles.note, mark && styles.centered]}>{children}</Text>;
  if (!mark) return text;
  return <View style={styles.markedNote}>
    <BrandMark size={40} />
    {text}
  </View>;
}

export function SheetPicture({ children }: SheetPictureProps) {
  return <View style={styles.markedNote}>{children}</View>;
}

/** A row that picks one of a few values: the current one under its name, the choices in a radio dialog. */
export function SheetPickerRow<T extends string | number>({ label, value, options, onChange }: SheetPickerRowProps<T>) {
  const [open, setOpen] = useState(false);
  const current = options.find(option => option.value === value)?.label ?? '';
  return <>
    <SheetRow title={label} subtitle={current} icon="chevron.up.chevron.down" onPress={() => setOpen(true)} />
    <ChoiceDialog visible={open} title={label} options={options} value={value} onChange={onChange} onDismiss={() => setOpen(false)} />
  </>;
}

export function TrackSummary({ track, subtitle, collection, playing = true }: TrackSummaryProps) {
  const colors = useM3Colors();
  return (
    <View style={styles.summary}>
      <Cover artwork={collection ? collection.artwork : track?.album?.artwork} size={56} radius={shape.medium} />
      <View style={styles.flex}>
        <Text variant="titleMediumEmphasized" numberOfLines={1}>{collection?.title ?? track?.title ?? 'Not Playing'}</Text>
        <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={1}>{subtitle ?? track?.artistCredit ?? ''}</Text>
      </View>
      {playing && <Icon name="waveform" size={24} color={colors.primary} />}
    </View>
  );
}

export function SheetInfo({ icon, title, subtitle, address }: SheetInfoProps) {
  const colors = useM3Colors();
  return (
    <View style={styles.summary} accessible>
      <View style={[styles.infoIcon, { backgroundColor: colors.secondaryContainer }]}>
        <Icon name={icon} size={24} color={colors.onSecondaryContainer} />
      </View>
      <View style={styles.flex}>
        <Text variant="titleMediumEmphasized" numberOfLines={1}>{title}</Text>
        <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={address ? 1 : 2} ellipsizeMode={address ? 'middle' : 'tail'}>{subtitle}</Text>
      </View>
    </View>
  );
}

export function SheetFacts({ title, rows }: SheetFactsProps) {
  const colors = useM3Colors();
  return (
    <View accessibilityRole="summary">
      <SectionTitle title={title} />
      <View style={[styles.facts, { backgroundColor: colors.surfaceContainer }]}>
        {rows.map(row => (
          <View key={row.label} style={styles.fact}>
            <Text variant="bodyMedium" color={colors.onSurfaceVariant}>{row.label}</Text>
            <Text variant="bodyMedium" style={styles.factValue}>{row.value}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

/** This phone's system volume; only iOS has one the app can show. */
export function SheetSystemVolume(_props: { label: string }) {
  return null;
}

/** A volume: Expressive's slider in the volume colours, as Now Playing's, between the quiet and loud speaker icons. */
export function SheetSlider({ label, value, onChange }: SheetSliderProps) {
  const colors = useM3Colors();
  const volume = useVolumeSliderColors();
  return (
    <View style={styles.slider}>
      <Text variant="labelLarge" color={colors.onSurfaceVariant}>{label}</Text>
      <View style={styles.sliderRow}>
        <Icon name="speaker.fill" size={20} color={colors.onSurfaceVariant} />
        <Slider style={styles.flex} value={value} valueDescription={volumePercent(value)} accessibilityLabel={label} onValueChange={onChange} colors={volume} />
        <Icon name="speaker.wave.3.fill" size={20} color={colors.onSurfaceVariant} />
      </View>
    </View>
  );
}

export function SheetField({ label, value, onChange, onSubmit, autoFocus, maxLength }: SheetFieldProps) {
  return <TextField label={label} value={value} onChangeText={onChange} autoFocus={autoFocus} maxLength={maxLength}
    returnKeyType="done" onSubmitEditing={onSubmit} />;
}

/** The sheet's one prominent button. */
export function SheetAction({ title, disabled, onPress }: SheetActionProps) {
  return <Button label={title} size="m" fill disabled={disabled} onPress={onPress} />;
}

/** Centered loading indicator inside a sheet while its data loads. */
export function SheetLoading({ label = 'Loading' }: SheetLoadingProps) {
  const colors = useM3Colors();
  return <View style={styles.loading} accessibilityLabel={label}>
    <ActivityIndicator color={colors.primary} />
  </View>;
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: gutter },
  handleSlot: { alignItems: 'center', paddingTop: 16, paddingBottom: 8 },
  handle: { width: 32, height: 4, borderRadius: 2 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 56, paddingHorizontal: 8 },
  // The arrow's 48 dp target starts at the sheet's edge, its glyph on the content's keyline.
  headerWithBack: { paddingLeft: 0, marginLeft: -4 },
  body: { gap: 16, paddingTop: 8, paddingBottom: 8 },
  flex: { flex: 1, gap: 2 },
  rows: { gap: 2, borderRadius: shape.large, overflow: 'hidden' },
  aboveFooter: { marginBottom: 8 },
  sectionTitle: { paddingHorizontal: 8, paddingBottom: 8 },
  row: { minHeight: list.height.one, flexDirection: 'row', gap: list.gap, alignItems: 'center', paddingHorizontal: list.padding, paddingVertical: list.verticalPadding, borderRadius: shape.extraSmall },
  note: { paddingHorizontal: 8 },
  centered: { textAlign: 'center' },
  markedNote: { alignItems: 'center', gap: 8, paddingTop: 8 },
  summary: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 8, paddingVertical: 4 },
  infoIcon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  facts: { borderRadius: shape.large, paddingHorizontal: 16, paddingVertical: 8 },
  fact: { flexDirection: 'row', justifyContent: 'space-between', gap: 16, minHeight: 36, alignItems: 'center' },
  factValue: { flexShrink: 1, textAlign: 'right' },
  slider: { gap: 4, paddingHorizontal: 8 },
  sliderRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  loading: { alignItems: 'center', paddingVertical: 24 },
});
