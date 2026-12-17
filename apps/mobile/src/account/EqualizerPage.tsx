import {
  Button, HStack, NavigationLink, ProgressView, Section, Slider, Spacer, Text, TextField, Toggle, VStack, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits, accessibilityLabel, accessibilityValue, autocorrectionDisabled, background, disabled, font,
  foregroundStyle, frame, monospacedDigit, padding, shapes, submitLabel, tint,
} from '@expo/ui/swift-ui/modifiers';
import { EqualizerProfileInput, queryKeys, type EqualizerProfileChange, type UserSettings } from '@squirmy/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Alert, useWindowDimensions } from 'react-native';
import { nativeEqualizerPlot } from '../../modules/audio-engine';
import { isAccessibilitySize } from '../fontScale';
import { hitShape, plainButton, Symbol } from '../native/Controls';
import {
  automaticPreamp, chooseEqualizer, clampGain, customEqualizerNote, editableCurve, equalizerBands,
  equalizerChoices, equalizerLabel, equalizerRangeDb, formatGain, maxPreampDb, type EqualizerSetting,
} from '../player/engine/equalizer';
import {
  activeDevice, equalizerState, forgetOutput, previewEqualizer, saveOutput, setDefaultEqualizer, setEqualizerProfiles, setStoredEqualizer,
  storedEqualizer, useEqualizerState, type OutputPort,
} from '../player/engine/equalizerStore';
import { SheetPage, SheetRowLabel, useSheetNavigation } from '../SheetStack';
import { SheetAction, SheetPickerRow } from '../SheetUI';
import { useColors } from '../theme';
import { deviceNoun } from '../thisDevice';
import { useSignedInApi } from './AccountProvider';
import { saveFailure } from './settings';

const Plot = nativeEqualizerPlot();

function Footer({ children, error }: { children: string; error?: boolean }) {
  const colors = useColors();
  return <Text modifiers={[foregroundStyle(error ? colors.danger : colors.muted)]}>{children}</Text>;
}

function Curve({ bands, muted = false, pinned = false }: { bands: number[]; muted?: boolean; pinned?: boolean }) {
  const colors = useColors();
  if (!Plot) return null;
  const caption = [font({ textStyle: 'caption' }), foregroundStyle(colors.muted)];
  return <VStack spacing={6} modifiers={pinned ? [padding({ horizontal: 32, vertical: 8 })] : []}>
    <Plot bands={bands} color={muted ? colors.muted : colors.accent} />
    <HStack>
      <Text modifiers={caption}>Bass</Text><Spacer />
      <Text modifiers={caption}>Mids</Text><Spacer />
      <Text modifiers={caption}>Treble</Text>
    </HStack>
  </VStack>;
}

function Badge({ icon, color }: { icon: string; color: string }) {
  return <HStack modifiers={[frame({ width: 42, height: 42 }), background(color, shapes.circle())]}>
    <Symbol name={icon} color="#FFFFFF" size={21} />
  </HStack>;
}

/** The same editor opens from Settings and the Playback Device sheet. */
export function equalizerPage(page: string) {
  if (page === 'settings/equalizer') return <EqualizerPage />;
  if (page.startsWith('eq-profile/')) return <ProfilePage id={page.slice('eq-profile/'.length)} />;
  if (page.startsWith('eq-output/')) return <OutputPage uid={page.slice('eq-output/'.length)} />;
  return null;
}

export function EqualizerLink() {
  const state = useEqualizerState();
  const device = activeDevice(state);
  return <NavigationLink value="settings/equalizer">
    <SheetRowLabel title="Equalizer" icon="slider.horizontal.3" value={equalizerLabel(storedEqualizer(), state.profiles)} subtitle={device?.name} />
  </NavigationLink>;
}

export function EqualizerPage({ onClose }: { onClose?: () => void }) {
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
  return <SheetPage title="Equalizer" onClose={onClose} header={custom ? <Curve pinned bands={setting.custom.bandsDb} /> : null} trailing={
    <Button onPress={create} modifiers={[accessibilityLabel('New Profile')]}><Symbol name="plus" color={colors.accent} size={19} /></Button>
  }>
    <Section title="Current Output" footer={port && !device
      ? <Footer>Save this output to give it its own EQ. Other outputs use the default.</Footer> : undefined}>
      {current && <NavigationLink value={`eq-output/${current.uid}`}>
        <SheetRowLabel title={current.name} subtitle={device ? 'Edit Device' : 'Save Device'}
          cover={<Badge icon={current.icon} color={device?.color ?? colors.muted} />} />
      </NavigationLink>}
      {!custom && <Curve muted={active === 'off'} bands={editableCurve(setting, profiles).bandsDb} />}
      <SheetPickerRow label={device ? 'Device EQ' : 'Default EQ'} value={active} options={equalizerChoices(profiles)}
        onChange={value => setStoredEqualizer(chooseEqualizer(setting, value))} />
    </Section>
    {custom && <CustomEqualizer setting={setting} onChange={setStoredEqualizer} saveAsProfile={create} />}
    {(!custom || profiles.length > 0) && <Section title="My Profiles" footer={<Footer>{api?.external
      ? `Profiles for this server stay on this ${deviceNoun()}.`
      : 'Profiles sync across your account.'}</Footer>}>
      {profiles.map(profile => <HStack key={profile.id} spacing={8}>
        <Button onPress={() => setStoredEqualizer(chooseEqualizer(setting, profile.id))}
          modifiers={[plainButton, accessibilityLabel(`Use ${profile.name}`), ...(profile.id === active ? [accessibilityAddTraits(['isSelected'])] : [])]}>
          <SheetRowLabel title={profile.name}
            cover={Plot && <Plot compact bands={profile.bandsDb} color={profile.id === active ? colors.accent : colors.muted} />}
            trailing={profile.id === active ? <Symbol name="checkmark" color={colors.accent} size={16} /> : null} />
        </Button>
        <Button onPress={() => push(`eq-profile/${profile.id}`)} modifiers={[plainButton, accessibilityLabel(`Edit ${profile.name}`)]}>
          <HStack modifiers={[frame({ width: 44, height: 44 }), hitShape]}><Symbol name="pencil.circle" color={colors.muted} size={23} /></HStack>
        </Button>
      </HStack>)}
      {!custom && <Button label="New Profile" systemImage="plus" onPress={create} />}
    </Section>}
    {devices.length > 0 && <Section title="Other Outputs" footer={<Footer>Unsaved outputs use the default EQ.</Footer>}>
      {device && <SheetPickerRow label="Default EQ" options={equalizerChoices(profiles)} value={fallback.profileId ?? fallback.preset}
        onChange={value => setDefaultEqualizer(chooseEqualizer(fallback, value))} />}
      {other.map(d => <NavigationLink key={d.uid} value={`eq-output/${d.uid}`}>
        <SheetRowLabel title={d.name} subtitle={equalizerLabel(d.setting, profiles)} cover={<Badge icon={d.icon} color={d.color} />} />
      </NavigationLink>)}
    </Section>}
  </SheetPage>;
}

const icons = [
  ['headphones', 'Headphones'], ['airpods', 'Earbuds'], ['car.fill', 'Car'], ['hifispeaker.fill', 'Speaker'],
  ['iphone', 'Phone'], ['tv', 'TV'],
] as const;
const swatches = [
  ['#7052BE', 'Purple'], ['#276CC6', 'Blue'], ['#138370', 'Teal'], ['#C6651F', 'Orange'],
  ['#BE406C', 'Pink'], ['#556075', 'Slate'],
] as const;

function NameField({ value, label, onChange }: { value: string; label: string; onChange: (value: string) => void }) {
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

function sameCurve(a: EqualizerSetting['custom'], b: EqualizerSetting['custom']) {
  return a.preampDb === b.preampDb && a.bandsDb.every((gain, index) => gain === b.bandsDb[index]);
}

function OutputPage({ uid }: { uid: string }) {
  const { devices, port, profiles, fallback } = useEqualizerState();
  const saved = devices.find(d => d.uid === uid);
  // A route change during editing must never redirect a save to the new output.
  const [original] = useState<OutputPort | null>(() => saved ?? (port?.uid === uid ? port : null));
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
  const choices = icons.some(([id]) => id === original.icon) ? icons : [[original.icon, 'Original'], ...icons.slice(0, 5)];
  return <SheetPage title={saved ? 'Edit Device' : 'Save Device'}
    header={value === 'custom' ? <Curve pinned bands={setting.custom.bandsDb} /> : null}>
    <Section title="Name">
      <HStack spacing={12}>
        <Badge icon={icon} color={color} />
        <NameField value={name} label="Device Name" onChange={setName} />
      </HStack>
    </Section>
    <Section title="Icon">
      <HStack spacing={0}>
        {choices.map(([id, label]) => <Button key={id} onPress={() => setIcon(id)}
          modifiers={[plainButton, accessibilityLabel(label), ...id === icon ? [accessibilityAddTraits(['isSelected'])] : []]}>
          <HStack modifiers={[frame({ maxWidth: Infinity, minHeight: 44 }), hitShape]}>
            {icon === id ? <Badge icon={id} color={color} /> : <Symbol name={id} size={21} color={colors.muted} />}
          </HStack>
        </Button>)}
      </HStack>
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
      {value !== 'custom' && <Curve muted={value === 'off'} bands={editableCurve(setting, profiles).bandsDb} />}
      <SheetPickerRow label="Device EQ" options={options} value={value} onChange={setChoice} />
    </Section>
    {value === 'custom' && <CustomEqualizer setting={setting} onChange={next => setCustom(next.custom)} />}
    {saved && <Section><Button label="Forget Device" role="destructive" onPress={forget} /></Section>}
    <SheetAction confirms title="Save Device" onPress={save} disabled={!valid} />
  </SheetPage>;
}

function ProfilePage({ id }: { id: string }) {
  const state = useEqualizerState();
  const { account, profiles, port } = state;
  const device = activeDevice(state);
  const api = useSignedInApi();
  const query = useQueryClient();
  const { pop } = useSheetNavigation();
  const colors = useColors();
  const [opened] = useState(() => ({ profile: profiles.find(p => p.id === id), uid: port?.uid, setting: storedEqualizer() }));
  const { profile } = opened;
  const [name, setName] = useState(profile?.name ?? '');
  const [draft, setDraft] = useState<EqualizerSetting>(() => ({
    preset: 'custom', custom: profile ? { bandsDb: profile.bandsDb, preampDb: profile.preampDb } : editableCurve(opened.setting, profiles),
  }));
  const [preview, setPreview] = useState(!profile || id === opened.setting.profileId);
  const samePort = port?.uid === opened.uid;
  const [source, setSource] = useState(profile ? id : opened.setting.profileId ?? opened.setting.preset);
  const input = EqualizerProfileInput.safeParse({ name, ...draft.custom });
  const unchanged = profile && profile.name === name.trim() && sameCurve(profile, draft.custom);
  const duplicate = profiles.some(p => p.id !== id && p.name.toLowerCase() === name.trim().toLowerCase());
  useEffect(() => () => previewEqualizer(null), []);
  useEffect(() => {
    previewEqualizer(preview && samePort ? draft : null);
  }, [draft, preview, samePort]);
  const change = useMutation({
    networkMode: 'always',
    mutationFn: (action: EqualizerProfileChange) => {
      if (action.kind === 'delete') return api!.userdata.deleteEqualizerProfile(action.id);
      if (action.kind === 'update') return api!.userdata.updateEqualizerProfile(action.id, action.input);
      return api!.userdata.createEqualizerProfile(action.input);
    },
    onSuccess: async settings => {
      if (!account || equalizerState().account !== account) return;
      await query.cancelQueries({ queryKey: queryKeys.settings() });
      if (equalizerState().account !== account) return;
      query.setQueryData<UserSettings>(queryKeys.settings(), current => current ? { ...current, equalizerProfiles: settings.equalizerProfiles } : settings);
      setEqualizerProfiles(account, settings.equalizerProfiles ?? []);
    },
  });
  const save = () => {
    if (!input.success || unchanged || duplicate || change.isPending) return;
    change.mutate(profile ? { kind: 'update', id, input: input.data } : { kind: 'create', input: input.data }, {
      onSuccess: settings => {
        const created = settings.equalizerProfiles?.at(-1);
        if (!profile && created && account === equalizerState().account && opened.uid === equalizerState().port?.uid) {
          setStoredEqualizer(chooseEqualizer(storedEqualizer(), created.id));
        }
        pop();
      },
    });
  };
  const remove = () => Alert.alert('Delete Profile?',
    `“${profile?.name}” will be deleted ${api?.external ? 'from this device' : 'from your account'}. Outputs using it will switch EQ off.`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: () => change.mutate({ kind: 'delete', id }, { onSuccess: pop }) },
  ]);
  const local = opened.setting.custom;
  const options = equalizerChoices(profiles, local.preampDb !== null || local.bandsDb.some(gain => gain !== 0))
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
  return <SheetPage title={profile ? 'Edit Profile' : 'New Profile'} header={<Curve pinned bands={draft.custom.bandsDb} />}>
    <Section title="Name" footer={duplicate ? <Footer error>You already have a profile with this name.</Footer> : undefined}>
      <NameField value={name} label="Profile Name" onChange={setName} />
      {change.isPending && <ProgressView />}
      {change.isError && <Footer error>{saveFailure(change.error)}</Footer>}
    </Section>
    <Section footer={<Footer>{!samePort ? 'The output changed. Save this profile, then choose where to use it.'
      : profile ? 'Saving changes the sound on every device using this profile.'
        : device ? `Saving applies this profile to ${device.name}.`
          : 'Saving sets the default EQ for all unsaved outputs.'}</Footer>}>
      <SheetPickerRow label={modified ? 'Curve' : profile ? 'Copy Curve From' : 'Start From'}
        value={modified || options.some(o => o.value === source) ? source : 'off'}
        options={modified ? [{ label: 'Modified', value: 'modified' }, ...options] : options} onChange={load} />
      {samePort && <Toggle isOn={preview} onIsOnChange={setPreview} modifiers={[tint(colors.accent)]}><Text>Live Preview</Text></Toggle>}
    </Section>
    <CustomEqualizer setting={draft} onChange={next => { setSource('modified'); setDraft(next); }} />
    {profile && <Section><Button label="Delete Profile" role="destructive" onPress={remove} modifiers={[disabled(change.isPending)]} /></Section>}
    <SheetAction title="Save Profile" confirms onPress={save} disabled={!input.success || unchanged || duplicate || change.isPending} />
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

/**
 * One band's slider, with its frequency on the left and its gain on the right, in half
 * decibels; `note` goes under the label (the preamp's "Automatic"), so every slider is as wide.
 */
function GainSlider({ label, spoken, value, min, max, note, stacked, onChange }: {
  label: string; spoken: string; value: number; min: number; max: number; note?: string;
  stacked: boolean; onChange: (value: number) => void;
}) {
  const colors = useColors();
  const text = formatGain(value);
  const caption = <VStack alignment="leading" spacing={1} modifiers={stacked ? [] : [frame({ width: 66, alignment: 'leading' })]}>
    <Text modifiers={[font({ textStyle: 'subheadline' }), monospacedDigit()]}>{label}</Text>
    {note && <Text modifiers={[font({ textStyle: 'caption' }), foregroundStyle(colors.muted)]}>{note}</Text>}
  </VStack>;
  const gain = <Text modifiers={[font({ textStyle: 'subheadline' }), monospacedDigit(), foregroundStyle(colors.muted),
    ...(stacked ? [] : [frame({ width: 62, alignment: 'trailing' })])]}>{text}</Text>;
  const slider = <Slider value={value} min={min} max={max} step={0.5} onValueChange={onChange}
    modifiers={[tint(colors.accent), accessibilityLabel(spoken), accessibilityValue(`${note ? `${note}, ` : ''}${text.replace('−', 'minus ')}`)]} />;
  return stacked
    ? <VStack alignment="leading" spacing={6}>
      <HStack spacing={8}>{caption}<Spacer minLength={8} />{gain}</HStack>
      {slider}
    </VStack>
    : <HStack spacing={10}>{caption}{slider}{gain}</HStack>;
}
