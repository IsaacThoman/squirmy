import {
  Button, HStack, Menu, ProgressView, RNHostView, Section, Slider, Spacer, Text, TextField, Toggle, VStack, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits, accessibilityHint, accessibilityLabel, autocorrectionDisabled, buttonStyle, disabled as disabledModifier, font, foregroundStyle, frame, lineLimit,
  listRowBackground, listRowInsets, menuIndicator, minimumScaleFactor, multilineTextAlignment, onSubmit as onSubmitModifier,
  keyboardType, submitLabel, textInputAutocapitalization, tint, truncationMode,
} from '@expo/ui/swift-ui/modifiers';
import { useContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { SystemVolumeSlider } from '../modules/now-playing';
import { BrandMark } from './BrandMark';
import { NativeCover, Symbol, TrackCover, hitShape, plainButton } from './native/Controls';
import type {
  SheetActionProps, SheetFactsProps, SheetFieldProps, SheetFrameProps, SheetLoadingProps, SheetNoteProps, SheetPickerRowProps, SheetScrollProps, SheetInfoProps, SheetRowProps, SheetRowsProps,
  SheetPictureProps, SheetSliderProps, SheetSwitchProps, TrackSummaryProps,
} from './SheetUI';
import { titleCase } from './dialogButtons';
import { isAccessibilitySize } from './fontScale';
import { ConfirmSlot, SheetPage, SheetRowLabel, SheetStack, useProminentTint } from './SheetStack';
import { radii, useColors } from './theme';

/*
 * iOS sheets as the system draws them (docs/ios-design.md, Sheets): a navigation stack with the
 * inline title, the system close button, and a prominent ✓ where the sheet has something to
 * confirm, over an inset-grouped form. The sheet is the same opaque gray at every height
 * (SheetStack.tsx), never glass at a partial height. Every part keeps the API of
 * Android's sheets (SheetUI.tsx), so the shared sheets (SessionSheets.tsx) take this look
 * without changing.
 */

/** Android puts a sheet in the scheme of what opened it; iOS sheets keep the system's colours. */
export function SheetScheme({ children }: { children: ReactNode }) {
  return children;
}

export function SheetFrame({ title, onClose, children }: SheetFrameProps) {
  return <SheetStack><SheetPage title={title} onClose={onClose}>{children}</SheetPage></SheetStack>;
}

/** A section of rows; `title` is its header, in the title case of iOS list headers, `footer` the sentence under it. */
export function SheetRows({ title, footer, children }: SheetRowsProps) {
  const colors = useColors();
  return <Section title={title && titleCase(title)}
    footer={footer ? <Text modifiers={[foregroundStyle(colors.muted)]}>{footer}</Text> : undefined}>{children}</Section>;
}

export function SheetSwitch({ label, value, onChange, disabled }: SheetSwitchProps) {
  const colors = useColors();
  return <Toggle label={titleCase(label)} isOn={value} onIsOnChange={onChange}
    modifiers={[tint(colors.accent), disabledModifier(Boolean(disabled))]} />;
}

/** Rows that scroll inside a sheet: the form scrolls already, so they are a section of it. */
export function SheetScroll({ children }: SheetScrollProps) {
  return <Section>{children}</Section>;
}

export function SheetRow({ title, subtitle, hint, icon, cover, selected, destructive, busy, onPress, onFrame }: SheetRowProps) {
  const colors = useColors();
  return <Button onPress={onPress} modifiers={[
    plainButton, accessibilityLabel(subtitle ? `${title}, ${subtitle}` : title),
    ...(hint ? [accessibilityHint(hint)] : []),
    ...(selected ? [accessibilityAddTraits(['isSelected'])] : []),
  ]}>
    <SheetRowLabel title={title} subtitle={subtitle} icon={cover ? undefined : icon} destructive={destructive} onFrame={onFrame}
      cover={cover && <RNHostView matchContents><View style={{ width: cover.size, height: cover.size }}>{cover.node}</View></RNHostView>}
      trailing={busy ? <ProgressView /> : selected ? <Symbol name="checkmark" size={16} color={colors.accent} /> : null} />
  </Button>;
}

/**
 * Small print between a sheet's sections, as a list's footer reads: what a section means, the
 * app's version (`mark`), or what the sheet tried and couldn't do (`error`).
 */
export function SheetNote({ mark, error, children }: SheetNoteProps) {
  const colors = useColors();
  const note = <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(error ? colors.danger : colors.muted),
    ...(mark ? [multilineTextAlignment('center')] : [])]}>{children}</Text>;
  return <Section modifiers={clearRow}>
    {mark
      ? <VStack spacing={6} modifiers={[frame({ maxWidth: Infinity })]}>
        <RNHostView matchContents>
          <View style={{ width: markSize, height: markSize }}><BrandMark size={markSize} /></View>
        </RNHostView>
        {note}
      </VStack>
      : <HStack modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' })]}>{note}</HStack>}
  </Section>;
}

const markSize = 36;
const clearRow = [listRowBackground('clear'), listRowInsets({ top: 0, leading: 20, bottom: 0, trailing: 20 })];

/** A fixed-size picture, such as a QR code, centred across the form. */
export function SheetPicture({ children }: SheetPictureProps) {
  return <Section modifiers={clearRow}>
    <VStack modifiers={[frame({ maxWidth: Infinity })]}>
      <RNHostView matchContents>{children}</RNHostView>
    </VStack>
  </Section>;
}

/**
 * A form row that picks one of a few values from a menu, the value in secondary text with the
 * system's up-and-down chevron. SwiftUI's own menu picker tints its value only once it has been
 * changed, so the value here is drawn by hand.
 */
export function SheetPickerRow<T extends string | number>({ label, value, options, onChange }: SheetPickerRowProps<T>) {
  const colors = useColors();
  const { fontScale } = useWindowDimensions();
  const current = options.find(option => option.value === value)?.label ?? '';
  // At accessibility sizes the label and the value do not fit side by side, so the value goes under the label.
  const stacked = isAccessibilitySize(fontScale);
  const choice = <HStack spacing={5}>
    <Text modifiers={[foregroundStyle(colors.muted), ...(stacked ? [] : [lineLimit(1)])]}>{current}</Text>
    <Symbol name="chevron.up.chevron.down" size={12} color={colors.muted} />
  </HStack>;
  // The whole row opens the menu, as a native picker's does.
  return <Menu modifiers={[plainButton, menuIndicator('hidden'), accessibilityLabel(`${label}, ${current}`)]}
    label={stacked
      ? <VStack alignment="leading" spacing={4} modifiers={[frame({ maxWidth: Infinity, minHeight: 44, alignment: 'leading' }), hitShape]}>
        <Text modifiers={[foregroundStyle(colors.text)]}>{titleCase(label)}</Text>
        {choice}
      </VStack>
      : <HStack spacing={5} modifiers={[frame({ maxWidth: Infinity, minHeight: 30 }), hitShape]}>
        <Text modifiers={[foregroundStyle(colors.text)]}>{titleCase(label)}</Text>
        <Spacer minLength={8} />
        {choice}
      </HStack>}>
    {options.map(option => <Button key={String(option.value)} label={option.label}
      systemImage={option.value === value ? 'checkmark' : undefined} onPress={() => onChange(option.value)} />)}
  </Menu>;
}

/**
 * One line for a summary's title and subtitle, except at accessibility sizes: there one line
 * holds a word or two, and the form scrolls, so they wrap instead.
 */
function useSummaryLines() {
  const { fontScale } = useWindowDimensions();
  return isAccessibilitySize(fontScale) ? [] : [lineLimit(1)];
}

/** The song or album a sheet is about, as the first row of its own section. */
export function TrackSummary({ track, subtitle, collection }: TrackSummaryProps) {
  const colors = useColors();
  const lines = useSummaryLines();
  return <Section>
    <HStack spacing={12}>
      {collection ? <NativeCover artwork={collection.artwork} size={48} radius={radii.largeCover} /> : <TrackCover track={track} size={48} radius={radii.largeCover} />}
      <VStack alignment="leading" spacing={2}>
        <Text modifiers={[font({ textStyle: 'headline' }), ...lines]}>{collection?.title ?? track?.title ?? 'Not Playing'}</Text>
        <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(colors.muted), ...lines]}>{subtitle ?? track?.artistCredit ?? ''}</Text>
      </VStack>
      <Spacer minLength={0} />
    </HStack>
  </Section>;
}

/** A server address as sign-in shows it: one line, shrunk to fit, then shortened in the middle. */
const addressLines = [lineLimit(1), minimumScaleFactor(0.5), truncationMode('middle')];

/** A row that says something and does nothing: who is listening, where a device plays. */
export function SheetInfo({ icon, title, subtitle, address }: SheetInfoProps) {
  const colors = useColors();
  const lines = useSummaryLines();
  return <HStack spacing={14}>
    <HStack modifiers={[frame({ width: 26 })]}><Symbol name={icon} size={19} color={colors.muted} /></HStack>
    <VStack alignment="leading" spacing={2}>
      <Text modifiers={[font({ textStyle: 'body' }), ...lines]}>{title}</Text>
      <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(colors.muted), ...(address ? addressLines : lines)]}>{subtitle}</Text>
    </VStack>
    <Spacer minLength={0} />
  </HStack>;
}

/** A volume slider in its own section, headed by what it sets. */
export function SheetSlider({ label, value, onChange }: SheetSliderProps) {
  const colors = useColors();
  return <Section title={label}>
    <HStack spacing={10}>
      <Symbol name="speaker.fill" size={13} color={colors.muted} />
      <Slider value={value} min={0} max={1} onValueChange={onChange} modifiers={[tint(colors.accent), accessibilityLabel(label)]} />
      <Symbol name="speaker.wave.3.fill" size={15} color={colors.muted} />
    </HStack>
  </Section>;
}

/** Label and value pairs under a heading, as the system's info sheets list them. */
export function SheetFacts({ title, rows }: SheetFactsProps) {
  const colors = useColors();
  return <Section title={title && titleCase(title)}>
    {rows.map(row => <HStack key={row.label} spacing={12} modifiers={[accessibilityLabel(`${row.label}, ${row.value}`)]}>
      <Text>{titleCase(row.label)}</Text>
      <Spacer minLength={12} />
      <Text modifiers={[foregroundStyle(colors.muted), multilineTextAlignment('trailing')]}>{row.value}</Text>
    </HStack>)}
  </Section>;
}

/** This phone's volume, which is the system's: the system slider, which the side buttons move too. */
export function SheetSystemVolume({ label }: { label: string }) {
  const colors = useColors();
  if (!SystemVolumeSlider) return null;
  return <Section title={label}>
    {/* Keep the 44 pt touch height and take the width from the row. */}
    <RNHostView matchContents={{ vertical: true }}>
      <View style={{ height: 44 }}>
        <SystemVolumeSlider tint={colors.accent} trackTint={colors.sliderTrack} style={{ flex: 1 }} />
      </View>
    </RNHostView>
  </Section>;
}

/** A text field in a section of its own, with its label as the placeholder. */
export function SheetField({ label, value, onChange, onSubmit, autoFocus, maxLength, url }: SheetFieldProps) {
  const text = useNativeState(value);
  return <Section>
    <TextField text={text} onTextChange={onChange} placeholder={label} autoFocus={autoFocus} maxLength={maxLength}
      modifiers={[accessibilityLabel(label), submitLabel('done'), onSubmitModifier(onSubmit),
        ...url ? [keyboardType('url'), textInputAutocapitalization('never'), autocorrectionDisabled()] : []]} />
  </Section>;
}

/**
 * The sheet's one prominent action. `confirms`: it completes what the sheet is for (Save,
 * Create), so it is the ✓ in the toolbar, as in the system's sheets. Otherwise a prominent
 * capsule under the sections, for an action that starts something (Start listening together).
 */
export function SheetAction({ title, disabled, confirms, secondary, onPress }: SheetActionProps) {
  const setConfirm = useContext(ConfirmSlot);
  const run = useRef(onPress);
  run.current = onPress;
  const toolbar = Boolean(confirms && setConfirm);
  useLayoutEffect(() => {
    if (!toolbar) return;
    setConfirm?.({ title, disabled, run });
    return () => setConfirm?.(null);
  }, [toolbar, setConfirm, title, disabled]);
  const prominent = useProminentTint();
  if (toolbar) return null;
  if (secondary) {
    return <Section><Button label={title} onPress={onPress} modifiers={[disabledModifier(Boolean(disabled))]} /></Section>;
  }
  return <Section modifiers={[listRowBackground('clear'), listRowInsets({ top: 0, leading: 0, bottom: 0, trailing: 0 })]}>
    <Button onPress={onPress} modifiers={[buttonStyle('glassProminent'), tint(prominent), disabledModifier(Boolean(disabled)),
      accessibilityLabel(title)]}>
      <Text modifiers={[font({ textStyle: 'headline' }), foregroundStyle('#FFFFFF'), multilineTextAlignment('center'),
        frame({ maxWidth: Infinity, minHeight: 34 })]}>{title}</Text>
    </Button>
  </Section>;
}

/** Centered loading indicator inside a sheet's form while its data loads. */
export function SheetLoading({ label = 'Loading' }: SheetLoadingProps) {
  return <Section modifiers={clearRow}>
    <HStack><Spacer /><ProgressView modifiers={[accessibilityLabel(label)]} /><Spacer /></HStack>
  </Section>;
}
