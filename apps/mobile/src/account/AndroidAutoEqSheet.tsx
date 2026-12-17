import { automaticParametricPreamp } from '@squirmy/client-core';
import type { ParametricEqualizerProfileInput } from '@squirmy/contracts';
import { useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomSheet, Button, gutter, ListItem, LoadingIndicator, SectionHeader, SegmentedButtons, sheetEnd, Text, TextField } from '../material';
import type { ParametricSetting } from '../player/engine/equalizer';
import { headphoneForms, parametricGain, useApoText, useAutoEqSearch, useProfileEditor } from './equalizerProfiles';
import { ChoiceItem, Note, SwitchItem } from './SettingsList';

export function AndroidAutoEqSheet({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<'search' | 'import'>('search');
  return <BottomSheet title="AutoEq headphone presets" onDismiss={onClose}>
    <Text variant="headlineSmallEmphasized" accessibilityRole="header" style={styles.title}>AutoEq headphone presets</Text>
    <SegmentedButtons fill style={styles.tabs} value={mode} onChange={setMode} accessibilityLabel="Profile source"
      options={[{ key: 'search', label: 'Headphones' }, { key: 'import', label: 'Paste text' }]} />
    {mode === 'search' ? <Catalog onClose={onClose} /> : <ImportText onClose={onClose} />}
  </BottomSheet>;
}

function SheetBody({ children }: { children: ReactNode }) {
  const { height } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  return <ScrollView style={{ maxHeight: height * 0.6 }} contentContainerStyle={[styles.body, { paddingBottom: sheetEnd(bottom) }]}
    keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
    {children}
  </ScrollView>;
}

function Catalog({ onClose }: { onClose: () => void }) {
  const { catalog, failed, search, setSearch, form, setForm, results, suggestions, output } = useAutoEqSearch();
  const [preset, setPreset] = useState<ParametricEqualizerProfileInput>();
  if (preset) return <SheetBody key="preview">
    <Button variant="text" label="Back to results" onPress={() => setPreset(undefined)} />
    <Review curve={preset} initialName={preset.name} onClose={onClose} />
  </SheetBody>;
  const renderEntry = (entry: NonNullable<typeof catalog> extends never ? never : (typeof results)[number]) => (
    <ListItem key={entry.id} headline={entry.name} headlineLines={0}
      supporting={catalog?.autoEqSourceLabel(entry)} supportingLines={0}
      onPress={() => catalog && setPreset(catalog.autoEqToProfileInput(entry))} />
  );
  return <SheetBody key="results">
    <TextField label="Search 8,850+ headphones…" value={search} onChangeText={setSearch} autoCapitalize="none" autoCorrect={false}
      leadingIcon="magnifyingglass" returnKeyType="search" />
    <ChoiceItem headline="Form factor" value={form} options={headphoneForms} onChange={setForm} />
    {failed ? <Note error>Couldn’t load headphone presets.</Note> : !catalog ? <LoadingIndicator />
      : !results.length && !suggestions.length ? <Note>No matching headphones.</Note> : <>
        {suggestions.length > 0 && <>
          <SectionHeader title={`Suggested for ${output}`} />
          {suggestions.map(renderEntry)}
        </>}
        {results.length > 0 && <>
          {suggestions.length > 0 && <SectionHeader title={search.trim() ? 'Results' : 'Headphones'} />}
          {results.map(renderEntry)}
        </>}
      </>}
  </SheetBody>;
}

function ImportText({ onClose }: { onClose: () => void }) {
  const apo = useApoText();
  return <SheetBody>
    <TextField label="Equalizer APO text" value={apo.text} onChangeText={apo.setText} multiline numberOfLines={5}
      autoCapitalize="none" autoCorrect={false} error={Boolean(apo.error)}
      supportingText={apo.error ?? apo.note ?? 'Paste parametric EQ text from Equalizer APO, AutoEq or Squiglink.'} />
    <Review curve={apo.curve} initialName="" onClose={onClose} />
  </SheetBody>;
}

function Review({ curve, initialName, onClose }: { curve: ParametricSetting | null; initialName: string; onClose: () => void }) {
  const editor = useProfileEditor(curve, initialName, onClose);
  return <>
    <TextField label="Profile name" value={editor.name} maxLength={60} onChangeText={editor.setName} error={editor.duplicate}
      supportingText={editor.duplicate ? 'You already have a profile with this name.' : undefined} />
    {curve && <>
      {curve.source && <Text variant="bodyMedium">{curve.source}</Text>}
      <Text variant="bodyMedium">{`${curve.filters.length} ${curve.filters.length === 1 ? 'filter' : 'filters'} · Preamp ${parametricGain(curve.preampDb ?? automaticParametricPreamp(curve.filters))}`}</Text>
      {editor.samePort ? <SwitchItem headline="Live preview" value={editor.preview} onChange={editor.setPreview} />
        : <Note>The output changed. Choose where to use this profile after saving.</Note>}
      {editor.samePort && editor.preview && <SwitchItem headline="Bypass EQ" value={editor.bypass} onChange={editor.setBypass} />}
      <Note>{editor.external ? 'This profile stays on this device.' : 'This profile syncs across your account.'}</Note>
    </>}
    {editor.error && <Note error>{editor.error}</Note>}
    <Button label="Save profile" fill busy={editor.pending} disabled={!editor.canSave} onPress={editor.save} />
  </>;
}

const styles = StyleSheet.create({
  title: { paddingHorizontal: gutter, paddingBottom: 12 },
  tabs: { marginHorizontal: gutter, marginBottom: 8 },
  body: { paddingHorizontal: gutter, paddingTop: 8, gap: 12 },
});
