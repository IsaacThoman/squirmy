import { NavigationLink, ProgressView, Section, Text, TextField, useNativeState } from '@expo/ui/swift-ui';
import { accessibilityLabel, autocorrectionDisabled, submitLabel, textInputAutocapitalization } from '@expo/ui/swift-ui/modifiers';
import { automaticParametricPreamp, parametricResponseDb } from '@squirmy/client-core';
import type { AutoEqEntry } from '@squirmy/client-core/autoeq';
import { memo, useMemo, type ReactNode } from 'react';
import type { ParametricSetting } from '../player/engine/equalizer';
import { SheetPage, SheetRowLabel, useSheetNavigation } from '../SheetStack';
import { SheetAction, SheetPickerRow } from '../SheetUI';
import { useColors } from '../theme';
import { Curve, Footer, Plot, PreviewToggles, ProfileNameSection } from './EqualizerControls';
import { headphoneForms, parametricGain, useApoText, useAutoEqCatalog, useAutoEqSearch, useProfileEditor } from './equalizerProfiles';
import { ApoField, filterSummary } from './ParametricEqualizerSection';

const responseCache = new WeakMap<readonly unknown[], number[]>();
function cachedResponseDb(filters: AutoEqEntry['filters']): number[] {
  let points = responseCache.get(filters);
  if (!points) {
    points = parametricResponseDb(filters);
    responseCache.set(filters, points);
  }
  return points;
}

const AutoEqRow = memo(function AutoEqRow({ entry, subtitle, color }: { entry: AutoEqEntry; subtitle?: string; color: string }) {
  return <NavigationLink value={`eq-autoeq-entry/${encodeURIComponent(entry.id)}`}>
    <SheetRowLabel title={entry.name} subtitle={subtitle}
      cover={Plot && <Plot compact points={cachedResponseDb(entry.filters)} color={color} />} />
  </NavigationLink>;
});

export function AutoEqPage() {
  const { catalog, failed, search, setSearch, form, setForm, suggestions, output, results } = useAutoEqSearch();
  const text = useNativeState('');
  const colors = useColors();
  const row = (entry: AutoEqEntry) => <AutoEqRow key={entry.id} entry={entry} subtitle={catalog?.autoEqSourceLabel(entry)} color={colors.accent} />;
  return <SheetPage title="Headphone AutoEq">
    <Section>
      <TextField text={text} onTextChange={setSearch} placeholder="Search 8,850+ headphones…"
        modifiers={[accessibilityLabel('Search headphones'), textInputAutocapitalization('never'), autocorrectionDisabled(), submitLabel('search')]} />
      <SheetPickerRow label="Form Factor" options={headphoneForms} value={form} onChange={setForm} />
    </Section>
    {suggestions.length > 0 && <Section title={`Suggested for ${output}`}>{suggestions.map(row)}</Section>}
    <Section title={search.trim() ? 'Results' : 'Headphones'}>
      {failed ? <Footer error>Couldn’t load headphone presets.</Footer> : !catalog ? <ProgressView />
        : results.length ? results.map(row) : <Text>No matching headphones.</Text>}
    </Section>
  </SheetPage>;
}

export function AutoEqEntryPage({ id }: { id: string }) {
  const { catalog, failed } = useAutoEqCatalog();
  const preset = useMemo(() => {
    const entry = catalog?.getAutoEqEntry(id);
    return entry && catalog?.autoEqToProfileInput(entry);
  }, [catalog, id]);
  if (!preset) return <SheetPage title="Headphone AutoEq">
    <Section>{failed || catalog ? <Footer error>Headphone preset unavailable.</Footer> : <ProgressView />}</Section>
  </SheetPage>;
  return <ReviewPage title="Headphone AutoEq" initialName={preset.name} curve={preset} />;
}

export function ImportEqualizerPage() {
  const apo = useApoText();
  return <ReviewPage title="Import Parametric EQ" initialName="" curve={apo.curve}>
    <Section title="Equalizer APO" footer={<Footer>Paste the contents of a parametric EQ text file from Equalizer APO, AutoEq or Squiglink.</Footer>}>
      <ApoField apo={apo} />
    </Section>
  </ReviewPage>;
}

function ReviewPage({ title, initialName, curve, children }: {
  title: string; initialName: string; curve: ParametricSetting | null; children?: ReactNode;
}) {
  const { pop } = useSheetNavigation();
  const editor = useProfileEditor(curve, initialName, pop);
  return <SheetPage title={title} header={curve ? <Curve points={parametricResponseDb(curve.filters)} pinned /> : null}>
    <ProfileNameSection editor={editor} />
    {children}
    {curve && <>
      <Section footer={<Footer>{!editor.samePort ? 'The output changed. Save this profile, then choose where to use it.'
        : editor.external ? 'This profile stays on this device.' : 'This profile syncs across your account.'}</Footer>}>
        <PreviewToggles editor={editor} compare />
        {curve.source && <SheetRowLabel title="Source" subtitle={curve.source} />}
        <SheetRowLabel title="Preamp" value={parametricGain(curve.preampDb ?? automaticParametricPreamp(curve.filters))} />
      </Section>
      <Section title="Filters">
        {curve.filters.map((filter, index) => <Text key={index}>{filterSummary(filter)}</Text>)}
      </Section>
    </>}
    <SheetAction title="Save Profile" confirms onPress={editor.save} disabled={!editor.canSave} />
  </SheetPage>;
}
