import { Button, HStack, Section, Spacer, Text, TextField, Toggle, VStack, useNativeState } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, autocorrectionDisabled, disabled, keyboardType, lineLimit, monospacedDigit, multilineTextAlignment, textInputAutocapitalization, tint,
} from '@expo/ui/swift-ui/modifiers';
import { automaticParametricPreamp, formatEqualizerApo } from '@squirmy/client-core';
import type { ParametricFilter } from '@squirmy/contracts';
import { MAX_PARAMETRIC_FILTERS } from '@squirmy/contracts/runtime';
import * as Clipboard from 'expo-clipboard';
import { Fragment, useState } from 'react';
import { useWindowDimensions } from 'react-native';
import { isAccessibilitySize } from '../fontScale';
import { plainButton, Symbol } from '../native/Controls';
import { maxParametricPreampDb, minParametricPreampDb, type ParametricSetting } from '../player/engine/equalizer';
import { SheetRowLabel } from '../SheetStack';
import { SheetPickerRow } from '../SheetUI';
import { useColors } from '../theme';
import { Footer, GainSlider } from './EqualizerControls';
import { parametricGain, useApoText } from './equalizerProfiles';

const types = [
  { label: 'Peak', value: 'peaking' }, { label: 'Low Shelf', value: 'lowshelf' }, { label: 'High Shelf', value: 'highshelf' },
] as const;

export function filterSummary(filter: ParametricFilter) {
  const type = types.find(option => option.value === filter.type)!.label;
  const q = filter.q.toFixed(3).replace(/0$/, '');
  return `${filter.frequencyHz} Hz · ${type} · ${parametricGain(filter.gainDb)} · Q ${q}${filter.enabled === false ? ' · Off' : ''}`;
}

export function ApoField({ apo }: { apo: ReturnType<typeof useApoText> }) {
  const text = useNativeState(apo.text);
  return <>
    <TextField text={text} axis="vertical" placeholder="Paste Equalizer APO text" onTextChange={apo.setText}
      modifiers={[accessibilityLabel('Equalizer APO text'), lineLimit({ min: 3, max: 7 }), autocorrectionDisabled(), textInputAutocapitalization('never')]} />
    {apo.error && <Footer error>{apo.error}</Footer>}
    {apo.note && <Footer>{apo.note}</Footer>}
  </>;
}

// Keep incomplete decimal input in the field while typing. Only valid values reach the engine.
function NumberField({ label, value, min, max, stacked, onChange }: {
  label: string; value: number; min: number; max: number; stacked: boolean; onChange: (next: number) => void;
}) {
  const text = useNativeState(String(value));
  const [invalid, setInvalid] = useState(false);
  const update = (raw: string) => {
    const next = Number(raw.replace(',', '.'));
    const valid = next >= min && next <= max;
    setInvalid(!valid);
    if (valid) onChange(next);
  };
  const field = <TextField text={text} placeholder={label} onTextChange={update}
    onFocusChange={focused => { if (!focused && invalid) { text.set(String(value)); setInvalid(false); } }}
    modifiers={[accessibilityLabel(label), keyboardType('decimal-pad'), monospacedDigit(), multilineTextAlignment(stacked ? 'leading' : 'trailing')]} />;
  return <>
    {stacked
      ? <VStack alignment="leading" spacing={4}><Text>{label}</Text>{field}</VStack>
      : <HStack spacing={5}><Text>{label}</Text><Spacer minLength={8} />{field}</HStack>}
    {invalid && <Footer error>{`Enter a value from ${min} to ${max}. The last valid value is ${value}.`}</Footer>}
  </>;
}

function FilterEditor({ filter, onChange, onDelete }: {
  filter: ParametricFilter; onChange: (patch: Partial<ParametricFilter>) => void; onDelete: () => void;
}) {
  const colors = useColors();
  const stacked = isAccessibilitySize(useWindowDimensions().fontScale);
  return <>
    <Toggle isOn={filter.enabled !== false} onIsOnChange={enabled => onChange({ enabled })} modifiers={[tint(colors.accent)]}>
      <Text>Enabled</Text>
    </Toggle>
    <SheetPickerRow label="Filter Type" value={filter.type} options={types} onChange={type => onChange({ type })} />
    <NumberField label="Frequency (Hz)" value={filter.frequencyHz} min={10} max={24000} stacked={stacked} onChange={frequencyHz => onChange({ frequencyHz })} />
    <GainSlider label="Gain" spoken="Gain" min={-24} max={24} step={0.1} value={filter.gainDb} format={parametricGain}
      stacked={stacked} onChange={gainDb => onChange({ gainDb: Math.round(gainDb * 10) / 10 })} />
    <NumberField label="Q" value={filter.q} min={0.1} max={20} stacked={stacked} onChange={q => onChange({ q })} />
    <Button label="Delete Filter" role="destructive" onPress={onDelete} />
  </>;
}

function ReplaceFilters({ onReplace, onCancel }: { onReplace: (curve: ParametricSetting) => void; onCancel: () => void }) {
  const apo = useApoText();
  return <>
    <ApoField apo={apo} />
    <Button label="Replace Filters and Preamp" modifiers={[disabled(!apo.curve)]} onPress={() => {
      if (apo.curve) onReplace({ filters: apo.curve.filters, preampDb: apo.curve.preampDb });
    }} />
    <Button label="Cancel" onPress={onCancel} />
  </>;
}

export function ParametricEqualizerSection({ curve, onChange }: {
  curve: ParametricSetting; onChange: (curve: ParametricSetting) => void;
}) {
  const colors = useColors();
  const stacked = isAccessibilitySize(useWindowDimensions().fontScale);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [importing, setImporting] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const { filters, preampDb } = curve;
  const automatic = automaticParametricPreamp(filters);
  const add = () => {
    if (filters.length >= MAX_PARAMETRIC_FILTERS) return;
    setExpanded(filters.length);
    onChange({ ...curve, filters: [...filters, { type: 'peaking', frequencyHz: 1000, gainDb: 0, q: 1.41 }] });
  };
  const copy = async () => {
    try {
      const ok = await Clipboard.setStringAsync(formatEqualizerApo(curve));
      setCopyStatus(ok ? 'copied' : 'failed');
    } catch {
      setCopyStatus('failed');
    }
  };
  return <>
    <Section title="Preamp (−24 to +12 dB)" footer={curve.source ? <Footer>{curve.source}</Footer> : undefined}>
      <Toggle isOn={preampDb === null} modifiers={[tint(colors.accent)]}
        onIsOnChange={auto => onChange({ ...curve, preampDb: auto ? null : automatic })}><Text>Automatic</Text></Toggle>
      <GainSlider label="Preamp" spoken="Preamp" min={minParametricPreampDb} max={maxParametricPreampDb} step={0.1}
        value={preampDb ?? automatic} stacked={stacked} format={parametricGain}
        onChange={gain => onChange({ ...curve, preampDb: Math.round(gain * 10) / 10 })} />
    </Section>
    <Section title="Filters">
      {filters.map((filter, index) => <Fragment key={index}>
        <Button modifiers={[plainButton]} onPress={() => setExpanded(expanded === index ? null : index)}>
          <SheetRowLabel title={`Filter ${index + 1}`} subtitle={filterSummary(filter)}
            trailing={<Symbol name={expanded === index ? 'chevron.up' : 'chevron.down'} size={14} color={colors.muted} />} />
        </Button>
        {expanded === index && <FilterEditor filter={filter}
          onChange={patch => onChange({ ...curve, filters: filters.map((f, i) => i === index ? { ...f, ...patch } : f) })}
          onDelete={() => { setExpanded(null); onChange({ ...curve, filters: filters.filter((_, i) => i !== index) }); }} />}
      </Fragment>)}
      <Button label="Add Filter" onPress={add} modifiers={[disabled(filters.length >= MAX_PARAMETRIC_FILTERS)]} />
    </Section>
    <Section title="Equalizer APO">
      {importing ? <ReplaceFilters onCancel={() => setImporting(false)}
        onReplace={next => { setExpanded(null); setImporting(false); onChange(next); }} />
        : <Button label="Import EQ Text" systemImage="doc.text" onPress={() => setImporting(true)} />}
      <Button label={copyStatus === 'copied' ? 'Copied EQ Text' : 'Copy EQ Text'}
        systemImage={copyStatus === 'copied' ? 'checkmark' : 'doc.on.doc'}
        onPress={copy} modifiers={[disabled(!filters.length)]} />
      {copyStatus === 'failed' && <Footer error>Couldn’t copy EQ text.</Footer>}
    </Section>
  </>;
}
