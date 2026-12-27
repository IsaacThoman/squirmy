import { Button, HStack, Section, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityAddTraits, accessibilityLabel, background, disabled, frame, shapes } from '@expo/ui/swift-ui/modifiers';
import { parametricResponseDb } from '@squirmy/client-core';
import type { EqualizerProfile } from '@squirmy/contracts';
import { isParametricEqualizerProfile } from '@squirmy/contracts/runtime';
import { useState } from 'react';
import { Alert, useWindowDimensions } from 'react-native';
import { isAccessibilitySize } from '../fontScale';
import { hitShape, plainButton, Symbol } from '../native/Controls';
import {
  automaticPreamp, chooseEqualizer, clampGain, customEqualizerNote, editableCurve, editableParametricCurve, equalizerBands,
  equalizerChoices, equalizerLabel, equalizerRangeDb, maxPreampDb, type EqualizerSetting, type ParametricSetting,
} from '../player/engine/equalizer';
import {
  activeDevice, forgetOutput, saveOutput, setDefaultEqualizer, setStoredEqualizer, storedEqualizer, useEqualizerState, type OutputPort,
} from '../player/engine/equalizerStore';
import { SheetLink, SheetPage, SheetRowLabel, useSheetNavigation } from '../SheetStack';
import { SheetAction, SheetPickerRow } from '../SheetUI';
import { useColors } from '../theme';
import { deviceNoun } from '../thisDevice';
import { useSignedInApi } from './AccountProvider';
import { AutoEqEntryPage, AutoEqPage, ImportEqualizerPage } from './AutoEqPage';
import { Curve, Footer, GainSlider, NameField, Plot, PreviewToggles, ProfileNameSection } from './EqualizerControls';
import { useProfileEditor } from './equalizerProfiles';
import { ParametricEqualizerSection } from './ParametricEqualizerSection';

function OutputCurve({ setting, profiles }: { setting: EqualizerSetting; profiles: EqualizerProfile[] }) {
  const parametric = editableParametricCurve(setting, profiles);
  return parametric ? <Curve points={parametricResponseDb(parametric.filters)} />
    : <Curve muted={!setting.profileId && setting.preset === 'off'} bands={editableCurve(setting, profiles).bandsDb} />;
}

function Badge({ icon, color }: { icon: string; color: string }) {
  return <HStack modifiers={[frame({ width: 42, height: 42 }), background(color, shapes.circle())]}>
    <Symbol name={icon} color="#FFFFFF" size={21} />
  </HStack>;
}

/** The same editor opens from Settings and the Playback Device sheet. */
export function equalizerPage(page: string) {
  if (page === 'settings/equalizer') return <EqualizerPage />;
  if (page === 'eq-autoeq') return <AutoEqPage />;
  if (page.startsWith('eq-autoeq-entry/')) return <AutoEqEntryPage id={decodeURIComponent(page.slice('eq-autoeq-entry/'.length))} />;
  if (page === 'eq-import') return <ImportEqualizerPage />;
  if (page.startsWith('eq-profile/')) return <ProfilePage id={page.slice('eq-profile/'.length)} />;
  if (page.startsWith('eq-output/')) return <OutputPage uid={page.slice('eq-output/'.length)} />;
  return null;
}

export function EqualizerLink() {
  const state = useEqualizerState();
  const device = activeDevice(state);
  return <SheetLink page="settings/equalizer" title="Equalizer" icon="slider.horizontal.3"
    value={equalizerLabel(storedEqualizer(), state.profiles)} subtitle={device?.name} />;
}

function EqualizerPage() {
  const state = useEqualizerState();
  const { port, profiles, devices, fallback } = state;
  const device = activeDevice(state);
  const api = useSignedInApi();
  const { push } = useSheetNavigation();
  const colors = useColors();
  const setting = storedEqualizer();
  const other = devices.filter(d => d !== device);
  const current = device ?? port;
  const active = setting.profileId ?? setting.preset;
  const create = () => push('eq-profile/new');
  const custom = active === 'custom';
  return <SheetPage title="Equalizer" header={custom ? <Curve pinned bands={setting.custom.bandsDb} /> : null} trailing={
    <Button onPress={create} modifiers={[accessibilityLabel('New Profile')]}><Symbol name="plus" color={colors.text} size={19} /></Button>
  }>
    <Section title="Current Output" footer={port && !device
      ? <Footer>Save this output to give it its own EQ. Other outputs use the default.</Footer> : undefined}>
      {current && <SheetLink page={`eq-output/${current.uid}`} title={current.name} subtitle={device ? 'Edit Device' : 'Save Device'}
        cover={<Badge icon={current.icon} color={device?.color ?? colors.muted} />} />}
      {!custom && <OutputCurve setting={setting} profiles={profiles} />}
      <SheetPickerRow label={device ? 'Device EQ' : 'Default EQ'} value={active} options={equalizerChoices(profiles)}
        onChange={value => setStoredEqualizer(chooseEqualizer(setting, value))} />
    </Section>
    {custom && <CustomEqualizer setting={setting} onChange={setStoredEqualizer} saveAsProfile={create} />}
    <Section title="My Profiles" footer={<Footer>{api?.external
      ? `Profiles for this server stay on this ${deviceNoun()}.`
      : 'Profiles sync across your account.'}</Footer>}>
      {profiles.map(profile => <HStack key={profile.id} spacing={8}>
        <Button onPress={() => setStoredEqualizer(chooseEqualizer(setting, profile.id))}
          modifiers={[plainButton, accessibilityLabel(`Use ${profile.name}`), ...(profile.id === active ? [accessibilityAddTraits(['isSelected'])] : [])]}>
          <SheetRowLabel title={profile.name}
            subtitle={isParametricEqualizerProfile(profile) ? profile.source || `Parametric · ${profile.filters.length} ${profile.filters.length === 1 ? 'filter' : 'filters'}` : undefined}
            cover={Plot && <Plot compact
              bands={isParametricEqualizerProfile(profile) ? [] : profile.bandsDb}
              points={isParametricEqualizerProfile(profile) ? parametricResponseDb(profile.filters) : []}
              color={profile.id === active ? colors.accent : colors.muted} />}
            trailing={profile.id === active ? <Symbol name="checkmark" color={colors.accent} size={16} /> : null} />
        </Button>
        <Button onPress={() => push(`eq-profile/${profile.id}`)} modifiers={[plainButton, accessibilityLabel(`Edit ${profile.name}`)]}>
          <HStack modifiers={[frame({ width: 44, height: 44 }), hitShape]}><Symbol name="pencil.circle" color={colors.muted} size={23} /></HStack>
        </Button>
      </HStack>)}
      <Button label="Find Headphones (AutoEq)" systemImage="headphones" onPress={() => push('eq-autoeq')} />
      <Button label="Import Parametric EQ" systemImage="doc.text" onPress={() => push('eq-import')} />
      <Button label="New Profile" systemImage="plus" onPress={create} />
    </Section>
    {devices.length > 0 && <Section title="Other Outputs" footer={<Footer>Unsaved outputs use the default EQ.</Footer>}>
      {device && <SheetPickerRow label="Default EQ" options={equalizerChoices(profiles)} value={fallback.profileId ?? fallback.preset}
        onChange={value => setDefaultEqualizer(chooseEqualizer(fallback, value))} />}
      {other.map(d => <SheetLink key={d.uid} page={`eq-output/${d.uid}`} title={d.name} subtitle={equalizerLabel(d.setting, profiles)}
        cover={<Badge icon={d.icon} color={d.color} />} />)}
    </Section>}
  </SheetPage>;
}

const iconColumns = 6;
const icons = [
  ['headphones', 'Headphones'], ['airpods.max', 'Over-Ear Headphones'], ['airpods', 'AirPods'],
  ['airpods.pro', 'AirPods Pro'], ['earbuds.stemless', 'Wireless Earbuds'], ['beats.powerbeats.pro', 'Sport Earbuds'],
  ['hifispeaker.fill', 'Speaker'], ['hifispeaker.2.fill', 'Stereo Speakers'], ['homepod.fill', 'HomePod'],
  ['homepodmini.fill', 'HomePod mini'], ['beats.pill.fill', 'Portable Speaker'], ['hifireceiver.fill', 'Receiver'],
  ['amplifier', 'Amplifier'], ['audio.jack.stereo', 'Aux'], ['radio.fill', 'Radio'],
  ['tv.and.hifispeaker.fill', 'Home Theater'], ['tv', 'TV'], ['gamecontroller.fill', 'Gaming'],
  ['car.fill', 'Car'], ['iphone', 'Phone'], ['ipad', 'iPad'],
  ['laptopcomputer', 'Laptop'], ['desktopcomputer', 'Desktop'], ['hearingdevice.ear', 'Hearing Device'],
] as const;
const swatches = [
  ['#7052BE', 'Purple'], ['#276CC6', 'Blue'], ['#138370', 'Teal'], ['#C6651F', 'Orange'],
  ['#BE406C', 'Pink'], ['#556075', 'Slate'],
] as const;

function sameCurve(a: EqualizerSetting['custom'], b: EqualizerSetting['custom']) {
  return a.preampDb === b.preampDb && a.bandsDb.every((gain, index) => gain === b.bandsDb[index]);
}

function OutputPage({ uid }: { uid: string }) {
  const { devices, port, profiles, fallback } = useEqualizerState();
  const saved = devices.find(d => d.uid === uid);
  // A route change during editing must never redirect a save to the new output.
  const [original] = useState<OutputPort | null>(() => saved ?? (port?.uid === uid ? port : null));
  const [detectedIcon] = useState<string | null>(() => (port?.uid === uid ? port.icon : null));
  const [name, setName] = useState(() => original?.name.slice(0, 60) ?? '');
  const [icon, setIcon] = useState(original?.icon ?? 'headphones');
  const [color, setColor] = useState<string>(saved?.color ?? swatches[0][0]);
  const [choice, setChoice] = useState<string>();
  const [custom, setCustom] = useState<EqualizerSetting['custom']>();
  const { pop } = useSheetNavigation();
  const base = saved?.setting ?? fallback;
  const value = choice ?? base.profileId ?? base.preset;
  const setting = chooseEqualizer(custom ? { ...base, custom } : base, value);
  const options = equalizerChoices(profiles);
  const changed = !saved || saved.name !== name.trim() || saved.icon !== icon || saved.color !== color
    || value !== (base.profileId ?? base.preset) || !sameCurve(setting.custom, base.custom);
  const valid = changed && Boolean(name.trim()) && options.some(option => option.value === value);
  const colors = useColors();
  if (!original) return <SheetPage title="Device"><Section><Text>Output unavailable.</Text></Section></SheetPage>;
  const save = () => {
    if (!valid) return;
    saveOutput({ uid, name: name.trim(), icon, color, setting });
    pop();
  };
  const forget = () => Alert.alert('Forget Device?', `“${saved?.name}” will use the default EQ. Your profiles will stay saved.`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Forget', style: 'destructive', onPress: () => { forgetOutput(uid); pop(); } },
  ]);
  const originalIcon = [original.icon, detectedIcon].find(
    (id): id is string => Boolean(id) && !icons.some(([known]) => known === id),
  );
  const choices: readonly (readonly [string, string])[] = originalIcon
    ? [[originalIcon, 'Original'], ...icons]
    : icons;
  const iconRows: (readonly [string, string])[][] = [];
  for (let i = 0; i < choices.length; i += iconColumns) iconRows.push(choices.slice(i, i + iconColumns));
  return <SheetPage title={saved ? 'Edit Device' : 'Save Device'}
    header={value === 'custom' ? <Curve pinned bands={setting.custom.bandsDb} /> : null}>
    <Section title="Name">
      <HStack spacing={12}>
        <Badge icon={icon} color={color} />
        <NameField value={name} label="Device Name" onChange={setName} />
      </HStack>
    </Section>
    <Section title="Icon">
      <VStack spacing={10}>
        {iconRows.map((row, rowIndex) => <HStack key={rowIndex} spacing={0}>
          {row.map(([id, label]) => <Button key={id} onPress={() => setIcon(id)}
            modifiers={[plainButton, accessibilityLabel(label), ...id === icon ? [accessibilityAddTraits(['isSelected'])] : []]}>
            <HStack modifiers={[frame({ maxWidth: Infinity, minHeight: 44 }), hitShape]}>
              {icon === id ? <Badge icon={id} color={color} /> : <Symbol name={id} size={21} color={colors.muted} />}
            </HStack>
          </Button>)}
          {Array.from({ length: iconColumns - row.length }, (_, empty) => (
            <HStack key={`empty-${empty}`} modifiers={[frame({ maxWidth: Infinity, minHeight: 44 })]}>{null}</HStack>
          ))}
        </HStack>)}
      </VStack>
    </Section>
    <Section title="Color">
      <HStack spacing={0}>
        {swatches.map(([hex, label]) => <Button key={hex} onPress={() => setColor(hex)}
          modifiers={[plainButton, accessibilityLabel(label), ...hex === color ? [accessibilityAddTraits(['isSelected'])] : []]}>
          <HStack modifiers={[frame({ maxWidth: Infinity, minHeight: 44 }), hitShape]}>
            <HStack modifiers={[frame({ width: 32, height: 32 }), background(hex, shapes.circle())]}>
              {hex === color && <Symbol name="checkmark" size={17} color="#FFFFFF" />}
            </HStack>
          </HStack>
        </Button>)}
      </HStack>
    </Section>
    <Section footer={<Footer>Applied automatically when audio plays through this output.</Footer>}>
      {value !== 'custom' && <OutputCurve setting={setting} profiles={profiles} />}
      <SheetPickerRow label="Device EQ" options={options} value={value} onChange={setChoice} />
    </Section>
    {value === 'custom' && <CustomEqualizer setting={setting} onChange={next => setCustom(next.custom)} />}
    {saved && <Section><Button label="Forget Device" role="destructive" onPress={forget} /></Section>}
    <SheetAction confirms title="Save Device" onPress={save} disabled={!valid} />
  </SheetPage>;
}

function ProfilePage({ id }: { id: string }) {
  const state = useEqualizerState();
  const { profiles } = state;
  const device = activeDevice(state);
  const { pop } = useSheetNavigation();
  const [opened] = useState(() => ({ profile: profiles.find(p => p.id === id), setting: storedEqualizer() }));
  const { profile } = opened;
  const [mode, setMode] = useState(() => id === 'new-parametric' || (profile && isParametricEqualizerProfile(profile)) ? 'parametric' : 'graphic');
  const parametric = mode === 'parametric';
  const [parametricDraft, setParametricDraft] = useState<ParametricSetting>(() => {
    if (profile && isParametricEqualizerProfile(profile)) return { filters: profile.filters, preampDb: profile.preampDb, source: profile.source };
    return { filters: [], preampDb: null };
  });
  const [draft, setDraft] = useState<EqualizerSetting>(() => ({
    preset: 'custom', custom: profile && !isParametricEqualizerProfile(profile)
      ? { bandsDb: profile.bandsDb, preampDb: profile.preampDb } : editableCurve(opened.setting, profiles),
  }));
  const editor = useProfileEditor(parametric ? parametricDraft : draft.custom, profile?.name ?? '', pop, profile);
  const [source, setSource] = useState(profile ? id : opened.setting.profileId ?? opened.setting.preset);
  const remove = () => Alert.alert('Delete Profile?',
    `“${profile?.name}” will be deleted ${editor.external ? 'from this device' : 'from your account'}. Outputs using it will switch EQ off.`, [
    { text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: editor.remove },
  ]);
  const local = opened.setting.custom;
  const graphic = profiles.filter(p => !isParametricEqualizerProfile(p));
  const options = equalizerChoices(graphic, local.preampDb !== null || local.bandsDb.some(gain => gain !== 0))
    .map(o => o.value === 'off' ? { value: o.value, label: 'Flat' } : o);
  const modified = source === 'modified';
  const load = (value: string) => {
    if (value === 'modified') return;
    const replace = () => {
      setSource(value);
      setDraft({ preset: 'custom', custom: editableCurve(chooseEqualizer(opened.setting, value), profiles) });
    };
    if (!modified) return replace();
    Alert.alert('Replace Your Changes?', 'This will replace the bands and preamp you just adjusted.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Replace', onPress: replace },
    ]);
  };
  return <SheetPage title={profile ? 'Edit Profile' : 'New Profile'} header={parametric
    ? <Curve pinned points={parametricResponseDb(parametricDraft.filters)} /> : <Curve pinned bands={draft.custom.bandsDb} />}>
    <ProfileNameSection editor={editor} />
    <Section footer={<Footer>{!editor.samePort ? 'The output changed. Save this profile, then choose where to use it.'
      : profile ? 'Saving changes the sound on every device using this profile.'
        : device ? `Saving applies this profile to ${device.name}.`
          : 'Saving sets the default EQ for all unsaved outputs.'}</Footer>}>
      {!profile && <SheetPickerRow label="Type" value={mode} onChange={setMode}
        options={[{ label: '10-Band Graphic', value: 'graphic' }, { label: 'Parametric', value: 'parametric' }]} />}
      {!parametric && <SheetPickerRow label={modified ? 'Curve' : profile ? 'Copy Curve From' : 'Start From'}
        value={modified || options.some(o => o.value === source) ? source : 'off'}
        options={modified ? [{ label: 'Modified', value: 'modified' }, ...options] : options} onChange={load} />}
      <PreviewToggles editor={editor} />
    </Section>
    {parametric ? <ParametricEqualizerSection curve={parametricDraft} onChange={setParametricDraft} />
      : <CustomEqualizer setting={draft} onChange={next => { setSource('modified'); setDraft(next); }} />}
    {profile && <Section><Button label="Delete Profile" role="destructive" onPress={remove} modifiers={[disabled(editor.pending)]} /></Section>}
    <SheetAction title="Save Profile" confirms onPress={editor.save} disabled={!editor.canSave} />
  </SheetPage>;
}

/**
 * The custom curve: a slider for each band, as the system's own audio settings have them, and
 * the preamp, automatic until it is moved.
 */
function CustomEqualizer({ setting, onChange, saveAsProfile }: {
  setting: EqualizerSetting; onChange: (setting: EqualizerSetting) => void; saveAsProfile?: () => void;
}) {
  const { fontScale } = useWindowDimensions();
  const stacked = isAccessibilitySize(fontScale);
  const { bandsDb, preampDb } = setting.custom;
  const change = (custom: Partial<EqualizerSetting['custom']>) => onChange({ ...setting, custom: { ...setting.custom, ...custom } });
  const automatic = automaticPreamp(bandsDb);
  const untouched = preampDb === null && bandsDb.every(gain => gain === 0);
  return <>
    {saveAsProfile && <Section><Button label="Save as Profile" systemImage="plus" onPress={saveAsProfile} /></Section>}
    <Section title="Bands">
      {equalizerBands.map((band, index) => <GainSlider key={band.label} label={band.label} spoken={band.spoken}
        value={bandsDb[index]} min={-equalizerRangeDb} max={equalizerRangeDb} stacked={stacked}
        onChange={gain => change({ bandsDb: bandsDb.map((old, at) => at === index ? clampGain(gain) : old) })} />)}
    </Section>
    <Section title="Preamp (−12 to +6 dB)" footer={<Footer>{customEqualizerNote}</Footer>}>
      <GainSlider label="Preamp" spoken="Preamp" value={preampDb ?? automatic} min={-equalizerRangeDb} max={maxPreampDb} stacked={stacked}
        note={preampDb === null ? 'Automatic' : undefined}
        onChange={gain => change({ preampDb: Math.min(maxPreampDb, clampGain(gain)) })} />
      {preampDb !== null && <Button label="Automatic Preamp" onPress={() => change({ preampDb: null })} />}
    </Section>
    <Section><Button label="Reset" onPress={() => change({ bandsDb: bandsDb.map(() => 0), preampDb: null })} modifiers={[disabled(untouched)]} /></Section>
  </>;
}
