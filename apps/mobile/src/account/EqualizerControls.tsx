import { Button, Divider, HStack, ProgressView, Section, Slider, Spacer, Text, TextField, Toggle, VStack, useNativeState } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, accessibilityValue, autocorrectionDisabled, font, foregroundStyle, frame, monospacedDigit,
  padding, submitLabel, tint,
} from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';
import { nativeEqualizerPlot } from '../../modules/audio-engine';
import { plainButton, Symbol } from '../native/Controls';
import { formatGain } from '../player/engine/equalizer';
import { useColors } from '../theme';
import type { ProfileEditor } from './equalizerProfiles';

export const Plot = nativeEqualizerPlot();

export function Footer({ children, error }: { children: string; error?: boolean }) {
  const colors = useColors();
  return <Text modifiers={[foregroundStyle(error ? colors.danger : colors.muted)]}>{children}</Text>;
}

export function Curve({ bands, points, muted = false, pinned = false }: { bands?: number[]; points?: number[]; muted?: boolean; pinned?: boolean }) {
  const colors = useColors();
  if (!Plot) return null;
  const caption = [font({ textStyle: 'caption' }), foregroundStyle(colors.muted)];
  const curve = <VStack spacing={6} modifiers={pinned ? [padding({ horizontal: 32, top: 8, bottom: 12 })] : []}>
    <Plot key={points ? 'parametric' : 'graphic'} bands={bands ?? []} points={points ?? []} color={muted ? colors.muted : colors.accent} />
    <HStack>
      <Text modifiers={caption}>Bass</Text><Spacer />
      <Text modifiers={caption}>Mids</Text><Spacer />
      <Text modifiers={caption}>Treble</Text>
    </HStack>
  </VStack>;
  return pinned ? <VStack spacing={0}>{curve}<Divider /></VStack> : curve;
}

export function NameField({ value, label, onChange }: { value: string; label: string; onChange: (value: string) => void }) {
  const text = useNativeState(value);
  const colors = useColors();
  const [focused, setFocused] = useState(false);
  return <HStack>
    <TextField text={text} onTextChange={onChange} onFocusChange={setFocused} placeholder={label} maxLength={60}
      modifiers={[accessibilityLabel(label), autocorrectionDisabled(), submitLabel('done')]} />
    {focused && value.length > 0 && <Button modifiers={[plainButton, accessibilityLabel('Clear Name')]}
      onPress={() => { text.set(''); onChange(''); }}>
      <Symbol name="xmark.circle.fill" color={colors.muted} size={19} />
    </Button>}
  </HStack>;
}

export function ProfileNameSection({ editor }: { editor: ProfileEditor }) {
  return <Section title="Name" footer={editor.duplicate ? <Footer error>You already have a profile with this name.</Footer> : undefined}>
    <NameField value={editor.name} label="Profile Name" onChange={editor.setName} />
    {editor.pending && <ProgressView />}
    {editor.error && <Footer error>{editor.error}</Footer>}
  </Section>;
}

export function PreviewToggles({ editor, compare = false }: { editor: ProfileEditor; compare?: boolean }) {
  const colors = useColors();
  if (!editor.samePort) return null;
  return <>
    <Toggle isOn={editor.preview} onIsOnChange={editor.setPreview} modifiers={[tint(colors.accent)]}><Text>Live Preview</Text></Toggle>
    {compare && editor.preview && <Toggle isOn={editor.bypass} onIsOnChange={editor.setBypass} modifiers={[tint(colors.accent)]}>
      <Text>A/B Bypass</Text>
    </Toggle>}
  </>;
}

/**
 * One band's slider, with its frequency on the left and its gain on the right, in half
 * decibels; `note` goes under the label (the preamp's "Automatic"), so every slider is as wide.
 */
export function GainSlider({ label, spoken, value, min, max, step = 0.5, note, stacked, format = formatGain, onChange }: {
  label: string; spoken: string; value: number; min: number; max: number; step?: number; note?: string;
  stacked: boolean; format?: (value: number) => string; onChange: (value: number) => void;
}) {
  const colors = useColors();
  const text = format(value);
  const caption = <VStack alignment="leading" spacing={1} modifiers={stacked ? [] : [frame({ width: 66, alignment: 'leading' })]}>
    <Text modifiers={[font({ textStyle: 'subheadline' }), monospacedDigit()]}>{label}</Text>
    {note && <Text modifiers={[font({ textStyle: 'caption' }), foregroundStyle(colors.muted)]}>{note}</Text>}
  </VStack>;
  const gain = <Text modifiers={[font({ textStyle: 'subheadline' }), monospacedDigit(), foregroundStyle(colors.muted),
    ...(stacked ? [] : [frame({ width: 62, alignment: 'trailing' })])]}>{text}</Text>;
  const slider = <Slider value={value} min={min} max={max} step={step} onValueChange={onChange}
    modifiers={[tint(colors.accent), accessibilityLabel(spoken), accessibilityValue(`${note ? `${note}, ` : ''}${text.replace('−', 'minus ')}`)]} />;
  return stacked
    ? <VStack alignment="leading" spacing={6}>
      <HStack spacing={8}>{caption}<Spacer minLength={8} />{gain}</HStack>
      {slider}
    </VStack>
    : <HStack spacing={10}>{caption}{slider}{gain}</HStack>;
}
