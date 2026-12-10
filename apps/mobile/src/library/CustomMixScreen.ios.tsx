import {
  Button, Divider, HStack, Menu, ProgressView, Section, Slider, Spacer, SwipeActions, Text, TextField, Toggle, VStack, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityHidden, accessibilityLabel, accessibilityValue, disabled, font, foregroundStyle, frame, keyboardType, lineLimit, menuIndicator,
  monospacedDigit, multilineTextAlignment,
} from '@expo/ui/swift-ui/modifiers';
import { MIX_SOURCE_KINDS, sourcePercentages, type MixTemplateId } from '@squirmy/client-core';
import { CUSTOM_MIX_NAME_MAX_LENGTH, type MixDetail, type MixSource } from '@squirmy/contracts';
import { usePreventRemove } from 'expo-router/react-navigation';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { showAlert } from '../dialog';
import { useGenres } from '../data/queries';
import { Symbol, TrackCover, hitShape, plainButton } from '../native/Controls';
import { SheetLink, SheetPage, SheetStack, useSheetNavigation } from '../SheetStack';
import { SheetAction, SheetPickerRow } from '../SheetUI';
import { useColors } from '../theme';
import {
  availabilityChoices, cadenceChoices, choiceLabel, closest, cooldownChoices, dayOfMonthChoices, deviceTimeZone, fromPercent, hourChoices, mixTemplates,
  notPlayedChoices, orderChoices, parseWhole, percentText, perArtistChoices, sourceIcons, sourceLabel, sourceOptions, templateIcons, titleCase,
  trackCountChoices, weekdayNames, weekdaysLabel, weekOrder, type Choice, type DraftSource, type SeedKind, type SeedsSource,
} from './customMix';
import { useCustomMixEditor, useSeedName, useSeedSearch, type CustomMixEditor } from './useCustomMixEditor';

type SFSymbol = ComponentProps<typeof Button>['systemImage'];

/** Choices in iOS's title case: the shared labels are sentence case. */
const titled = <T extends string | number>(options: readonly Choice<T>[]): Choice<T>[] =>
  options.map(option => ({ value: option.value, label: titleCase(option.label) }));

/**
 * A custom mix's editor as an iOS sheet (`SheetStack`), as small as Apple Music's own: a new mix
 * first picks where it starts (a list of starting points, each a symbol, its name and one line),
 * then the editor, pushed, holds only what people choose (its name, the sources with their main
 * choice and, with more than one, each one's share of the mix; how many songs; when it
 * refreshes) and a preview of what it finds. Everything else is one More Options page pushed
 * from it. Saving is the toolbar's ✓. The same editor as Android's dialog (`useCustomMixEditor`).
 */
export function CustomMixForm({ mix, template, onClose, onSaved }: {
  mix?: MixDetail; template?: MixTemplateId; onClose: () => void; onSaved: (mix: MixDetail, created: boolean) => void;
}) {
  const fromStart = !mix && !template;
  // Each pick starts the editor's fields over with its name.
  const [round, setRound] = useState(0);
  const [picked, setPicked] = useState(!fromStart);
  // Back on the starting points, the changes are left behind: picking one starts over, and closing loses nothing.
  const [atStart, setAtStart] = useState(fromStart);
  // Once saved or discarded, closing is allowed and `preventRemove` flips to `false` in the same handler.
  const [closing, setClosing] = useState(false);
  const allowClose = useRef<() => void>(() => undefined);
  const editor = useCustomMixEditor({
    mix, template, preview: picked, titleNames: true,
    onSaved: (made, created) => {
      setClosing(true);
      allowClose.current();
      onSaved(made, created);
    },
  });
  // A swipe down or ✕ with changes made asks first, as Apple's editors do: Discard Changes or keep
  // editing. The system holds the sheet up while it asks (react-native-screens' preventNativeDismiss).
  allowClose.current = usePreventRemove(editor.changed && !atStart && !closing, ({ repeat }) => {
    showAlert('Discard Changes?', undefined, [
      {
        text: 'Discard Changes',
        style: 'destructive',
        onPress: () => {
          setClosing(true);
          repeat();
        },
      },
      { text: 'Keep Editing', style: 'cancel' },
    ], { sheet: true });
  });
  const save = <SheetAction title={mix ? 'Save' : 'Create'} confirms disabled={editor.saving || Boolean(editor.blocker)} onPress={() => void editor.save()} />;
  // Pushed from the starting points it has the system back button; opened on its own, the close button.
  const edit = <SheetPage key={round} title={mix ? 'Edit Mix' : 'New Mix'} onClose={fromStart ? undefined : onClose}>
    {save}
    <EditPage editor={editor} />
  </SheetPage>;
  const pages = (page: string) => (page === 'edit' ? edit
    : page === 'more' ? <SheetPage title="More Options">{save}<MorePage editor={editor} /></SheetPage> : null);
  return <SheetStack pages={pages}>
    {fromStart ? <SheetPage title="New Mix" onClose={onClose}>
      <StartPage onShown={setAtStart} onPick={id => {
        editor.applyTemplate(id);
        setRound(count => count + 1);
        setPicked(true);
      }} />
    </SheetPage> : edit}
  </SheetStack>;
}

/** The starting points, as a plain list: a symbol, the name and one line each, From Scratch on its own at the end. */
function StartPage({ onPick, onShown }: { onPick: (id: MixTemplateId) => void; onShown: (shown: boolean) => void }) {
  const colors = useColors();
  const { path, push } = useSheetNavigation();
  const shown = path.length === 0;
  useEffect(() => onShown(shown), [onShown, shown]);
  const pick = (id: MixTemplateId) => {
    onPick(id);
    push('edit');
  };
  const row = (id: MixTemplateId, name: string, description: string) => <Button key={id} onPress={() => pick(id)}
    modifiers={[plainButton, accessibilityLabel(`${name}, ${description}`)]}>
    <HStack spacing={14} modifiers={[frame({ minHeight: 52 }), hitShape]}>
      <HStack modifiers={[frame({ width: 26 })]}><Symbol name={templateIcons[id]} size={19} color={colors.muted} /></HStack>
      <VStack alignment="leading" spacing={2}>
        <Text modifiers={[foregroundStyle(colors.text)]}>{name}</Text>
        <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted), lineLimit(2)]}>{description}</Text>
      </VStack>
      <Spacer minLength={8} />
      <Symbol name="chevron.right" size={13} color={colors.quiet} />
    </HStack>
  </Button>;
  const blank = mixTemplates.find(template => template.id === 'blank');
  return <>
    <Section title="Start From">
      {mixTemplates.filter(template => template !== blank).map(template => row(template.id, titleCase(template.name), template.description))}
    </Section>
    {blank && <Section>{row(blank.id, titleCase(blank.name), blank.description)}</Section>}
  </>;
}

/** The choices people make: the name, the sources, how many songs and when it refreshes; then More Options and the preview. */
function EditPage({ editor }: { editor: CustomMixEditor }) {
  const colors = useColors();
  const { draft } = editor;
  const muted = foregroundStyle(colors.muted);
  const percents = sourcePercentages(draft.sources);
  return <>
    <Section footer={editor.failure
      ? <Text modifiers={[font({ textStyle: 'footnote', weight: 'semibold' }), foregroundStyle(colors.danger)]}>{editor.failure}</Text> : undefined}>
      <Field label="Name" value={draft.name} onChange={editor.setName} maxLength={CUSTOM_MIX_NAME_MAX_LENGTH} />
    </Section>

    {draft.sources.map((source, index) => <Section key={source.key} title={index === 0 ? 'Songs From' : undefined}>
      <SourceRows source={source} percent={percents[index] ?? 0} blended={draft.sources.length > 1} editor={editor} />
    </Section>)}
    <Section>
      <Menu label="Add Source" systemImage="plus" modifiers={[disabled(!editor.canAddSource)]}>
        {MIX_SOURCE_KINDS.map(kind => <Button key={kind} label={titleCase(sourceLabel(kind))} systemImage={sourceIcons[kind] as SFSymbol}
          onPress={() => editor.addSource(kind)} />)}
      </Menu>
    </Section>

    <Section footer={draft.schedule.cadence !== 'manual' && draft.schedule.timezone !== deviceTimeZone()
      ? <Text modifiers={[muted]}>{`Times are in ${draft.schedule.timezone.replace(/_/g, ' ')}.`}</Text> : undefined}>
      <SheetPickerRow label="Songs" value={draft.trackCount} options={titled(trackCountChoices)} onChange={trackCount => editor.set({ trackCount })} />
      <Schedule editor={editor} />
    </Section>

    <Section>
      <SheetLink page="more" title="More Options" />
    </Section>

    <Preview editor={editor} />
  </>;
}

/**
 * One source: its row (symbol, name, and its main choice as a menu, which also removes it), its
 * other choice or two, and with other sources beside it, a slider for how much of the mix it is.
 * A swipe removes it too.
 */
function SourceRows({ source, percent, blended, editor }: { source: DraftSource; percent: number; blended: boolean; editor: CustomMixEditor }) {
  const colors = useColors();
  const label = titleCase(sourceLabel(source.kind));
  const [main, ...rest] = sourceOptions(source);
  const set = (patch: Partial<MixSource>) => editor.updateSource(source.key, patch);
  const remove = () => editor.removeSource(source.key);
  const value = main?.type === 'choice' ? titleCase(choiceLabel(main.options, main.value)) : '';
  const header = <Menu modifiers={[plainButton, menuIndicator('hidden'), accessibilityLabel(`${label}, ${value}`)]}
    label={<HStack spacing={12} modifiers={[frame({ maxWidth: Infinity, minHeight: 32 }), hitShape]}>
      <HStack modifiers={[frame({ width: 24 })]}><Symbol name={sourceIcons[source.kind]} size={17} color={colors.muted} /></HStack>
      <Text modifiers={[foregroundStyle(colors.text), lineLimit(1)]}>{label}</Text>
      <Spacer minLength={8} />
      <HStack spacing={5}>
        <Text modifiers={[foregroundStyle(colors.muted), lineLimit(1)]}>{value}</Text>
        <Symbol name="chevron.up.chevron.down" size={12} color={colors.muted} />
      </HStack>
    </HStack>}>
    {main?.type === 'choice' && main.options.map(option => <Button key={option.value} label={titleCase(option.label)}
      systemImage={option.value === main.value ? 'checkmark' : undefined} onPress={() => set(main.patch(option.value))} />)}
    {blended && <Divider />}
    {blended && <Button label="Remove" systemImage="trash" role="destructive" onPress={remove} />}
  </Menu>;
  return <>
    {blended ? <SwipeActions>
      {header}
      <SwipeActions.Actions edge="trailing">
        <Button label="Remove" systemImage="trash" role="destructive" onPress={remove} />
      </SwipeActions.Actions>
    </SwipeActions> : header}
    {rest.map(option => option.type === 'choice'
      ? <SheetPickerRow key={option.id} label={titleCase(option.label)} value={option.value} options={titled(option.options)}
        onChange={next => set(option.patch(next))} />
      : <Toggle key={option.id} isOn={option.value} onIsOnChange={next => set(option.patch(next))}><Text>{titleCase(option.label)}</Text></Toggle>)}
    {source.kind === 'trending' && source.scope === 'genre' && <GenreRow label="Genre" selected={source.genre ? [source.genre] : []} single
      onChange={genres => set({ genre: genres[0] ?? null })} />}
    {source.kind === 'seeds' && <Seeds source={source} editor={editor} />}
    {/* With other sources beside it, its share of the mix: the number, then the slider that sets it. */}
    {blended && <VStack alignment="leading" spacing={4}>
      <HStack modifiers={[accessibilityHidden(true)]}>
        <Text>Share of Mix</Text>
        <Spacer />
        <Text modifiers={[foregroundStyle(colors.muted), monospacedDigit()]}>{`${percent}%`}</Text>
      </HStack>
      <Slider value={source.weight} min={1} max={100} step={1} onValueChange={weight => editor.setWeight(source.key, weight)}
        modifiers={[accessibilityLabel(`${label}, share of mix`), accessibilityValue(`${percent}%`)]} />
    </VStack>}
  </>;
}

/** A seeds source's picks (each with Remove), a search to add more, and genres. */
function Seeds({ source, editor }: { source: SeedsSource & { key: string }; editor: CustomMixEditor }) {
  const colors = useColors();
  const [query, setQuery] = useState('');
  // A new field after each pick, so it starts empty again.
  const [searches, setSearches] = useState(0);
  const search = useSeedSearch(query);
  const picked: { kind: SeedKind; id: string }[] = [
    ...source.artists.map(id => ({ kind: 'artists' as const, id })),
    ...source.albums.map(id => ({ kind: 'albums' as const, id })),
    ...source.tracks.map(id => ({ kind: 'tracks' as const, id })),
  ];
  return <>
    {picked.map(seed => <SeedRow key={`${seed.kind}:${seed.id}`} kind={seed.kind} id={seed.id} known={editor.seedNames.get(seed.id)}
      onRemove={() => editor.removeSeed(source.key, seed.kind, seed.id)} />)}
    <HStack spacing={8}>
      <Symbol name="magnifyingglass" size={15} color={colors.muted} />
      <Field key={searches} label="Add Artists, Albums or Songs" value="" onChange={setQuery} />
      {search.loading && <ProgressView />}
    </HStack>
    {search.results.map(result => {
      const added = source[result.kind].includes(result.id);
      return <Button key={`${result.kind}:${result.id}`} onPress={() => {
        editor.addSeed(source.key, result.kind, result.id, result.title);
        setQuery('');
        setSearches(count => count + 1);
      }} modifiers={[plainButton, disabled(added || source[result.kind].length >= 10), accessibilityLabel(`Add ${result.title}, ${result.subtitle}`)]}>
        <HStack spacing={10} modifiers={[hitShape]}>
          <Symbol name={added ? 'checkmark' : 'plus.circle.fill'} size={18} color={colors.accent} />
          <VStack alignment="leading" spacing={1}>
            <Text modifiers={[lineLimit(1)]}>{result.title}</Text>
            <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted), lineLimit(1)]}>{result.subtitle}</Text>
          </VStack>
          <Spacer />
        </HStack>
      </Button>;
    })}
    <GenreRow label="Genres" selected={source.genres} onChange={genres => editor.updateSource(source.key, { genres })} />
  </>;
}

function SeedRow({ kind, id, known, onRemove }: { kind: SeedKind; id: string; known?: string; onRemove: () => void }) {
  const colors = useColors();
  const name = useSeedName(kind, id, known);
  return <HStack spacing={10}>
    <Symbol name={kind === 'artists' ? 'music.mic' : kind === 'albums' ? 'square.stack' : 'music.note'} size={16} color={colors.muted} />
    <Text modifiers={[lineLimit(1)]}>{name}</Text>
    <Spacer />
    <Button onPress={onRemove} modifiers={[plainButton, accessibilityLabel(`Remove ${name}`)]}>
      <Symbol name="xmark.circle.fill" size={18} color={colors.muted} />
    </Button>
  </HStack>;
}

/** How often it refreshes, and on which days and at what time when it does by itself. */
function Schedule({ editor }: { editor: CustomMixEditor }) {
  const { schedule } = editor.draft;
  return <>
    <SheetPickerRow label="Refresh" value={schedule.cadence} options={titled(cadenceChoices)} onChange={cadence => editor.setSchedule({ cadence })} />
    {schedule.cadence === 'weekly' && <MultiRow label="On" summary={weekdaysLabel(schedule.daysOfWeek)}
      options={weekOrder.map(day => ({ value: String(day), label: weekdayNames[day]! }))} selected={schedule.daysOfWeek.map(String)}
      onToggle={day => editor.toggleWeekday(Number(day))} />}
    {schedule.cadence === 'monthly' && <SheetPickerRow label="On the" value={schedule.dayOfMonth} options={dayOfMonthChoices}
      onChange={dayOfMonth => editor.setSchedule({ dayOfMonth })} />}
    {schedule.cadence !== 'manual' && <SheetPickerRow label="At" value={schedule.hour} options={hourChoices} onChange={hour => editor.setSchedule({ hour })} />}
  </>;
}

/** What the mix finds now, then its first songs. */
function Preview({ editor }: { editor: CustomMixEditor }) {
  const colors = useColors();
  const { preview, blocker } = editor;
  return <Section title="Preview" footer={blocker && blocker !== preview.label
    ? <Text modifiers={[foregroundStyle(colors.muted)]}>{blocker}</Text> : undefined}>
    <HStack spacing={8}>
      <Text modifiers={[foregroundStyle(colors.muted)]}>{preview.label}</Text>
      <Spacer />
      {preview.loading && <ProgressView />}
    </HStack>
    {preview.tracks.slice(0, 5).map(track => <HStack key={track.id} spacing={12}>
      <TrackCover track={track} size={40} />
      <VStack alignment="leading" spacing={2}>
        <Text modifiers={[lineLimit(1)]}>{track.title}</Text>
        <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted), lineLimit(1)]}>{track.artistCredit}</Text>
      </VStack>
      <Spacer />
    </HStack>)}
  </Section>;
}

/** Everything else the mix can do, in Settings rows: order and variety, filters, sound and taste. */
function MorePage({ editor }: { editor: CustomMixEditor }) {
  const colors = useColors();
  const { draft } = editor;
  const { filters } = draft;
  const set = editor.setFilters;
  const muted = foregroundStyle(colors.muted);
  return <>
    <Section title="Songs">
      <SheetPickerRow label="Order" value={draft.order} options={titled(orderChoices)} onChange={order => editor.set({ order })} />
      <SheetPickerRow label="Songs per Artist" value={draft.maxPerArtist} options={titled(perArtistChoices)} onChange={maxPerArtist => editor.set({ maxPerArtist })} />
      <SheetPickerRow label="Songs per Album" value={draft.maxPerAlbum} options={titled(perArtistChoices)} onChange={maxPerAlbum => editor.set({ maxPerAlbum })} />
      <SheetPickerRow label="Skip Songs From" value={draft.cooldownRuns} options={titled(cooldownChoices)} onChange={cooldownRuns => editor.set({ cooldownRuns })} />
    </Section>
    <Section title="Filters">
      <GenreRow label="Only Genres" selected={filters.includeGenres} onChange={includeGenres => set({ includeGenres })} />
      <GenreRow label="Leave Out Genres" selected={filters.excludeGenres} onChange={excludeGenres => set({ excludeGenres })} />
      <RangeRow label="Years" low={filters.yearFrom} high={filters.yearTo} digits={4} ends={['From', 'To']} onChange={(yearFrom, yearTo) => set({ yearFrom, yearTo })} />
      <SheetPickerRow label="Songs" value={filters.availability} options={titled(availabilityChoices)} onChange={availability => set({ availability })} />
      <SheetPickerRow label="Not Played In" value={closest(filters.notPlayedInDays ?? 0, notPlayedChoices)} options={titled(notPlayedChoices)}
        onChange={days => set({ notPlayedInDays: Number(days) || null })} />
      <Toggle isOn={filters.likedOnly} onIsOnChange={likedOnly => set({ likedOnly })}><Text>Liked Songs Only</Text></Toggle>
      <Toggle isOn={filters.unplayedOnly} onIsOnChange={unplayedOnly => set({ unplayedOnly })}><Text>Songs I Haven’t Played</Text></Toggle>
      <Toggle isOn={filters.losslessOnly} onIsOnChange={losslessOnly => set({ losslessOnly })}><Text>Lossless Only</Text></Toggle>
      <Toggle isOn={filters.excludeSkipped} onIsOnChange={excludeSkipped => set({ excludeSkipped })}><Text>Leave Out Songs I Skip</Text></Toggle>
    </Section>
    <Section title="Sound">
      <RangeRow label="Tempo (BPM)" low={filters.bpmMin} high={filters.bpmMax} digits={3} onChange={(bpmMin, bpmMax) => set({ bpmMin, bpmMax })} />
      <RangeRow label="Energy (%)" low={filters.energyMin} high={filters.energyMax} percent onChange={(energyMin, energyMax) => set({ energyMin, energyMax })} />
      <RangeRow label="Danceability (%)" low={filters.danceabilityMin} high={filters.danceabilityMax} percent
        onChange={(danceabilityMin, danceabilityMax) => set({ danceabilityMin, danceabilityMax })} />
    </Section>
    <Section footer={<Text modifiers={[muted]}>Playing this mix won’t change your recommendations.</Text>}>
      <Toggle isOn={draft.excludeFromTaste} onIsOnChange={excludeFromTaste => editor.set({ excludeFromTaste })}><Text>Keep Out of My Taste</Text></Toggle>
    </Section>
    {draft.schedule.cadence !== 'manual' && <Section>
      <Toggle isOn={draft.schedule.paused} onIsOnChange={paused => editor.setSchedule({ paused })}><Text>Pause Refreshing</Text></Toggle>
    </Section>}
  </>;
}

/**
 * A row of the form whose value is a few of many (genres, weekdays), as a menu of them, the
 * chosen ones checked, drawn as `SheetPickerRow` draws one: picking one adds or takes it off.
 */
function MultiRow({ label, summary, options, selected, onToggle, onClear }: {
  label: string; summary: string; options: readonly Choice<string>[]; selected: readonly string[]; onToggle: (value: string) => void; onClear?: () => void;
}) {
  const colors = useColors();
  return <Menu modifiers={[plainButton, menuIndicator('hidden'), accessibilityLabel(`${label}, ${summary}`)]}
    label={<HStack spacing={5} modifiers={[frame({ maxWidth: Infinity, minHeight: 32 }), hitShape]}>
      <Text modifiers={[foregroundStyle(colors.text)]}>{label}</Text>
      <Spacer minLength={8} />
      <Text modifiers={[foregroundStyle(colors.muted), lineLimit(1)]}>{summary}</Text>
      <Symbol name="chevron.up.chevron.down" size={12} color={colors.muted} />
    </HStack>}>
    {onClear && selected.length > 0 && <Button label="Any" systemImage="xmark" onPress={onClear} />}
    {options.map(option => <Button key={option.value} label={option.label} systemImage={selected.includes(option.value) ? 'checkmark' : undefined}
      onPress={() => onToggle(option.value)} />)}
  </Menu>;
}

/** The server's genres as a `MultiRow`; `single` picks one instead of adding it. */
function GenreRow({ label, selected, onChange, single }: { label: string; selected: readonly string[]; onChange: (genres: string[]) => void; single?: boolean }) {
  const genres = useGenres();
  // A genre kept from before that the server no longer lists stays, so it can be taken off.
  const names = [...selected.filter(genre => !genres.data?.some(item => item.name === genre)), ...genres.data?.map(item => item.name) ?? []];
  const summary = selected.length === 0 ? 'Any' : selected.length <= 2 ? selected.join(', ') : `${selected.length} Genres`;
  return <MultiRow label={label} summary={summary} options={names.map(name => ({ value: name, label: name }))} selected={selected}
    onClear={() => onChange([])}
    onToggle={genre => onChange(single ? (selected.includes(genre) ? [] : [genre])
      : selected.includes(genre) ? selected.filter(item => item !== genre) : [...selected, genre])} />;
}

/** A text field of the form, its label as the placeholder. */
function Field({ label, value, onChange, maxLength }: { label: string; value: string; onChange: (value: string) => void; maxLength?: number }) {
  const text = useNativeState(value);
  return <TextField text={text} onTextChange={onChange} placeholder={label} maxLength={maxLength} modifiers={[accessibilityLabel(label)]} />;
}

/** A small number field at the end of a row; empty is no limit. */
function NumberField({ label, placeholder, value, digits, onChange }: {
  label: string; placeholder: string; value: string; digits: number; onChange: (text: string) => void;
}) {
  const text = useNativeState(value);
  return <TextField text={text} onTextChange={onChange} placeholder={placeholder} maxLength={digits}
    modifiers={[keyboardType('numeric'), multilineTextAlignment('center'), frame({ width: 56 }), accessibilityLabel(label)]} />;
}

/** A range as one row: its name, then the lowest and highest (either may be empty), as whole numbers or percents. */
function RangeRow({ label, low, high, digits = 3, percent, ends = minMax, onChange }: {
  label: string; low: number | null | undefined; high: number | null | undefined; digits?: number; percent?: boolean; ends?: readonly [string, string];
  onChange: (low: number | null, high: number | null) => void;
}) {
  const colors = useColors();
  const show = (value: number | null | undefined) => (percent ? percentText(value) : value == null ? '' : String(value));
  const read = (text: string) => (percent ? fromPercent(text) : parseWhole(text));
  return <HStack spacing={6}>
    <Text>{label}</Text>
    <Spacer minLength={8} />
    <NumberField label={`${label}, ${ends[0]}`} placeholder={ends[0]} value={show(low)} digits={digits} onChange={next => onChange(read(next), high ?? null)} />
    <Text modifiers={[foregroundStyle(colors.muted)]}>–</Text>
    <NumberField label={`${label}, ${ends[1]}`} placeholder={ends[1]} value={show(high)} digits={digits} onChange={next => onChange(low ?? null, read(next))} />
  </HStack>;
}

const minMax = ['Min', 'Max'] as const;
