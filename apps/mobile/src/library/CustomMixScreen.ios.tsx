import {
  Button, DisclosureGroup, Form, Host, HStack, Menu, ProgressView, Rectangle, ScrollView, Section, Slider, Spacer, Text, TextField, Toggle, VStack, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits, accessibilityLabel, background, clipShape, disabled, font, foregroundStyle, frame, keyboardType, lineLimit, listRowBackground,
  listRowInsets, menuIndicator, monospacedDigit, onGeometryChange, padding, scrollContentBackground, scrollDismissesKeyboard, scrollIndicators, tint,
} from '@expo/ui/swift-ui/modifiers';
import {
  formatMixSchedule, MIX_CADENCE_OPTIONS, MIX_ORDER_OPTIONS, MIX_SOURCE_INFO, MIX_SOURCE_KINDS, sourcePercentages, WEEKDAY_SHORT, type MixTemplateId,
} from '@squirmy/client-core';
import { CUSTOM_MIX_NAME_MAX_LENGTH, type MixDetail, type MixSource } from '@squirmy/contracts';
import { useState, type ComponentProps } from 'react';
import { KeyboardAvoidingView, StyleSheet } from 'react-native';
import { useGenres } from '../data/queries';
import { Symbol, TrackCover, hitShape, plainButton } from '../native/Controls';
import { SheetPickerRow } from '../SheetUI';
import { useColors } from '../theme';
import {
  availabilityChoices, cooldownChoices, dayOfMonthChoices, familiarityChoices, filtersSummary, fromPercent, historyModeChoices, hourChoices,
  libraryFocusChoices, libraryScopeChoices, lookbackChoices, mixTemplates, notPlayedChoices, parseWhole, percentText, perArtistChoices,
  quietChoices, seedModeChoices, sourceIcons, trackCountChoices, trendingScopeChoices, windowChoices,
  type Choice, type DraftSource, type SeedKind, type SeedsSource,
} from './customMix';
import { useCustomMixEditor, useSeedName, useSeedSearch, type CustomMixEditor } from './useCustomMixEditor';

type SFSymbol = ComponentProps<typeof Button>['systemImage'];

/** A row of the form with no inset or background of its own: the template cards, the share bar. */
const clearRow = [listRowBackground('clear'), listRowInsets({ top: 0, leading: 0, bottom: 0, trailing: 0 })];

/** The sources' shares, one colour each, in the system's palette after the app's accent. */
const shareColors = ['#FF375F', '#FF9F0A', '#30B0C7', '#34C759', '#AF52DE'];

/**
 * A custom mix's recipe in the sheet's form style, under a navigation bar with Cancel and Save:
 * a row of templates to start a new mix from, its name, the sources with their shares (a bar,
 * then a slider each), the songs' length and order, filters and the schedule folded away, and
 * what the recipe finds now with its first songs. The same editor as Android's dialog
 * (`useCustomMixEditor`).
 */
export function CustomMixForm({ mix, template, onClose, onSaved }: {
  mix?: MixDetail; template?: MixTemplateId; onClose: () => void; onSaved: (mix: MixDetail, created: boolean) => void;
}) {
  const colors = useColors();
  const editor = useCustomMixEditor({ mix, template, onSaved });
  const { draft } = editor;
  const muted = foregroundStyle(colors.muted);
  return <KeyboardAvoidingView behavior="padding" style={styles.page}>
    <Host style={styles.page}>
      <VStack spacing={0}>
        <NavigationBar title={mix ? 'Edit Mix' : 'New Mix'} save={mix ? 'Save' : 'Create'} canSave={!editor.blocker && !editor.saving}
          saving={editor.saving} onCancel={onClose} onSave={() => void editor.save()} />
        <Form modifiers={[scrollContentBackground('hidden'), tint(colors.accent), scrollDismissesKeyboard('interactively')]}>
          {!editor.editing && <Section title="Start From" modifiers={clearRow}>
            <Templates editor={editor} />
          </Section>}
          {/* A template sets the name: the fields start over with it. */}
          <Section key={editor.templateId ?? 'mix'} footer={editor.failure
            ? <Text modifiers={[font({ textStyle: 'footnote', weight: 'semibold' }), foregroundStyle(colors.danger)]}>{editor.failure}</Text> : undefined}>
            <Field label="Name" value={draft.name} onChange={editor.setName} maxLength={CUSTOM_MIX_NAME_MAX_LENGTH} />
            <Field label="Description (optional)" value={draft.description} onChange={editor.setDescription} maxLength={500} />
          </Section>

          <Sources editor={editor} />

          <Section title="Songs" footer={<Text modifiers={[muted]}>{MIX_ORDER_OPTIONS.find(option => option.value === draft.order)?.hint ?? ''}</Text>}>
            <SheetPickerRow label="Length" value={draft.trackCount} options={trackCountChoices.map(count => ({ value: count, label: `${count} songs` }))}
              onChange={trackCount => editor.set({ trackCount })} />
            <SheetPickerRow label="Order" value={draft.order} options={MIX_ORDER_OPTIONS} onChange={order => editor.set({ order })} />
          </Section>
          <Section title="Variety" footer={<Text modifiers={[muted]}>Plays from a mix kept out of your taste don’t shape your recommendations or Home.</Text>}>
            <SheetPickerRow label="Songs per Artist" value={draft.maxPerArtist} options={perArtistChoices.map(count => ({ value: count, label: `At most ${count}` }))}
              onChange={maxPerArtist => editor.set({ maxPerArtist })} />
            <SheetPickerRow label="Songs per Album" value={draft.maxPerAlbum} options={perArtistChoices.map(count => ({ value: count, label: `At most ${count}` }))}
              onChange={maxPerAlbum => editor.set({ maxPerAlbum })} />
            <SheetPickerRow label="Skip Songs From" value={draft.cooldownRuns} options={cooldownChoices} onChange={cooldownRuns => editor.set({ cooldownRuns })} />
            <Toggle isOn={draft.excludeFromTaste} onIsOnChange={excludeFromTaste => editor.set({ excludeFromTaste })} modifiers={[tint(colors.accent)]}>
              <Text>Keep Out of My Taste</Text>
            </Toggle>
          </Section>

          <Filters editor={editor} />
          <Schedule editor={editor} />
          <Preview editor={editor} />
        </Form>
      </VStack>
    </Host>
  </KeyboardAvoidingView>;
}

/** The sheet's navigation bar: Cancel, the title, and Save (bold), which waits until the mix can be saved. */
function NavigationBar({ title, save, canSave, saving, onCancel, onSave }: {
  title: string; save: string; canSave: boolean; saving: boolean; onCancel: () => void; onSave: () => void;
}) {
  const colors = useColors();
  return <HStack spacing={8} modifiers={[padding({ top: 18, horizontal: 20, bottom: 8 })]}>
    <Button label="Cancel" onPress={onCancel} modifiers={[tint(colors.accent)]} />
    <Spacer minLength={8} />
    <Text modifiers={[font({ textStyle: 'headline' }), accessibilityAddTraits(['isHeader']), lineLimit(1)]}>{title}</Text>
    <Spacer minLength={8} />
    {saving ? <ProgressView />
      : <Button label={save} onPress={onSave} modifiers={[tint(colors.accent), font({ textStyle: 'body', weight: 'semibold' }), disabled(!canSave)]} />}
  </HStack>;
}

/** The templates as a row of cards that scrolls; the chosen one in the accent colour. */
function Templates({ editor }: { editor: CustomMixEditor }) {
  const colors = useColors();
  return <ScrollView axes="horizontal" modifiers={[scrollIndicators('hidden')]}>
    <HStack spacing={10} modifiers={[padding({ horizontal: 20, vertical: 4 })]}>
      {mixTemplates.map(template => {
        const selected = editor.templateId === template.id;
        return <Button key={template.id} onPress={() => editor.applyTemplate(template.id)} modifiers={[
          plainButton, accessibilityLabel(`${template.name}, ${template.tagline}`), ...selected ? [accessibilityAddTraits(['isSelected'])] : [],
        ]}>
          <VStack alignment="leading" spacing={6} modifiers={[
            frame({ width: 150, height: 112, alignment: 'topLeading' }), padding({ all: 14 }),
            background(selected ? colors.accent : colors.surface), clipShape('roundedRectangle', 16), hitShape,
          ]}>
            <Symbol name={template.id === 'blank' ? 'plus' : 'waveform'} size={18} color={selected ? colors.onAccent : colors.accent} />
            <Text modifiers={[font({ textStyle: 'subheadline', weight: 'semibold' }), foregroundStyle(selected ? colors.onAccent : colors.text), lineLimit(2)]}>
              {template.name}
            </Text>
            <Text modifiers={[font({ textStyle: 'caption' }), foregroundStyle(selected ? colors.onAccent : colors.muted), lineLimit(2)]}>{template.tagline}</Text>
          </VStack>
        </Button>;
      })}
    </HStack>
  </ScrollView>;
}

/** The sources: a bar of their shares, a section each, and Add Source. */
function Sources({ editor }: { editor: CustomMixEditor }) {
  const colors = useColors();
  const { sources } = editor.draft;
  const percents = sourcePercentages(sources);
  const palette = [colors.accent, ...shareColors];
  return <>
    <Section title="Sources" footer={<Text modifiers={[foregroundStyle(colors.muted)]}>
      {sources.map((source, index) => `${MIX_SOURCE_INFO[source.kind].label} ${percents[index]}%`).join(' · ')}
    </Text>}>
      <ShareBar percents={percents} colors={palette} />
    </Section>
    {sources.map((source, index) => <SourceSection key={source.key} source={source} percent={percents[index] ?? 0}
      color={palette[index % palette.length]!} removable={sources.length > 1} editor={editor} />)}
    <Section footer={editor.canAddSource ? undefined : <Text modifiers={[foregroundStyle(colors.muted)]}>A mix blends at most six sources.</Text>}>
      {/* The kinds, as a menu: each with its symbol. */}
      <Menu label="Add Source" systemImage="plus" modifiers={[disabled(!editor.canAddSource), tint(colors.accent)]}>
        {MIX_SOURCE_KINDS.map(kind => <Button key={kind} label={MIX_SOURCE_INFO[kind].label} systemImage={sourceIcons[kind] as SFSymbol}
          onPress={() => editor.addSource(kind)} />)}
      </Menu>
    </Section>
  </>;
}

/** Each source's share, side by side in its colour, as wide as the form. */
function ShareBar({ percents, colors }: { percents: readonly number[]; colors: readonly string[] }) {
  const [width, setWidth] = useState(0);
  const gap = 3;
  const room = Math.max(0, width - gap * (percents.length - 1));
  return <HStack spacing={gap} modifiers={[frame({ maxWidth: Infinity, minHeight: 10, maxHeight: 10 }), clipShape('capsule'),
    onGeometryChange(frame => setWidth(frame.width)), accessibilityLabel('Shares of the sources')]}>
    {width > 0 && percents.map((percent, index) => <Rectangle key={index}
      modifiers={[foregroundStyle(colors[index % colors.length]!), frame({ width: Math.max(2, (room * percent) / 100), height: 10 })]} />)}
  </HStack>;
}

/** One source: its name, share and slider, what it draws from, and Remove. */
function SourceSection({ source, percent, color, removable, editor }: {
  source: DraftSource; percent: number; color: string; removable: boolean; editor: CustomMixEditor;
}) {
  const colors = useColors();
  const info = MIX_SOURCE_INFO[source.kind];
  const set = (patch: Record<string, unknown>) => editor.updateSource(source.key, patch as Partial<MixSource>);
  return <Section footer={<Text modifiers={[foregroundStyle(colors.muted)]}>{info.description}</Text>}>
    <HStack spacing={10}>
      <Symbol name={sourceIcons[source.kind]} size={17} color={color} />
      <Text modifiers={[font({ textStyle: 'body', weight: 'semibold' })]}>{info.label}</Text>
      <Spacer />
      <Text modifiers={[foregroundStyle(colors.muted), monospacedDigit()]}>{`${percent}%`}</Text>
    </HStack>
    <Slider value={source.weight} min={1} max={100} step={1} onValueChange={weight => editor.setWeight(source.key, weight)}
      modifiers={[tint(color), accessibilityLabel(`${info.label} share`)]} />
    {source.kind === 'discover' && <SheetPickerRow label="Artists" value={source.familiarity} options={familiarityChoices} onChange={familiarity => set({ familiarity })} />}
    {source.kind === 'library' && <>
      <SheetPickerRow label="From" value={source.scope} options={libraryScopeChoices} onChange={scope => set({ scope })} />
      <SheetPickerRow label="Focus" value={source.focus} options={libraryFocusChoices} onChange={focus => set({ focus })} />
    </>}
    {(source.kind === 'releases' || source.kind === 'recentlyAdded') && <>
      <SheetPickerRow label={source.kind === 'releases' ? 'Released In' : 'Added In'} value={closest(source.windowDays, windowChoices)} options={windowChoices}
        onChange={days => set({ windowDays: Number(days) })} />
      {source.kind === 'releases' && <Toggle isOn={source.includeSingles} onIsOnChange={includeSingles => set({ includeSingles })} modifiers={[tint(colors.accent)]}>
        <Text>Include Singles</Text>
      </Toggle>}
    </>}
    {source.kind === 'trending' && <>
      <SheetPickerRow label="Charts" value={source.scope} options={trendingScopeChoices} onChange={scope => set({ scope })} />
      {source.scope === 'genre' && <GenreRow label="Genre" selected={source.genre ? [source.genre] : []} single
        onChange={genres => set({ genre: genres[0] ?? null })} />}
    </>}
    {source.kind === 'history' && <>
      <SheetPickerRow label="Songs" value={source.mode} options={historyModeChoices} onChange={mode => set({ mode })} />
      <SheetPickerRow label="Looking Back" value={closest(source.lookbackDays, lookbackChoices)} options={lookbackChoices}
        onChange={days => set({ lookbackDays: Number(days) })} />
      <SheetPickerRow label="Not Played In" value={closest(source.notPlayedInDays ?? 0, quietChoices)} options={quietChoices}
        onChange={days => set({ notPlayedInDays: Number(days) || null })} />
    </>}
    {source.kind === 'seeds' && <Seeds source={source} editor={editor} />}
    {removable && <Button label={`Remove ${info.label}`} systemImage="minus.circle" role="destructive" onPress={() => editor.removeSource(source.key)} />}
  </Section>;
}

/** A seeds source's picks (each with Remove), a search to add more, genres, and how closely it follows them. */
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
    <SheetPickerRow label="Songs" value={source.mode} options={seedModeChoices} onChange={mode => editor.updateSource(source.key, { mode })} />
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

/**
 * The server's genres as a menu of the row, the chosen ones checked, as `SheetPickerRow` draws
 * one: picking a genre adds or takes it off (`single`: picks it instead).
 */
function GenreRow({ label, selected, onChange, single }: { label: string; selected: readonly string[]; onChange: (genres: string[]) => void; single?: boolean }) {
  const colors = useColors();
  const genres = useGenres();
  const names = [...selected.filter(genre => !genres.data?.some(item => item.name === genre)), ...genres.data?.map(item => item.name) ?? []];
  const summary = selected.length === 0 ? 'Any' : selected.length <= 2 ? selected.join(', ') : `${selected.length} genres`;
  const pick = (genre: string) => {
    if (single) return onChange(selected.includes(genre) ? [] : [genre]);
    onChange(selected.includes(genre) ? selected.filter(item => item !== genre) : [...selected, genre]);
  };
  return <Menu modifiers={[plainButton, menuIndicator('hidden'), accessibilityLabel(`${label}, ${summary}`)]}
    label={<HStack spacing={5} modifiers={[frame({ maxWidth: Infinity, minHeight: 32 }), hitShape]}>
      <Text modifiers={[foregroundStyle(colors.text)]}>{label}</Text>
      <Spacer minLength={8} />
      <Text modifiers={[foregroundStyle(colors.muted), lineLimit(1)]}>{summary}</Text>
      <Symbol name="chevron.up.chevron.down" size={12} color={colors.muted} />
    </HStack>}>
    {selected.length > 0 && <Button label="Any Genre" systemImage="xmark" onPress={() => onChange([])} />}
    {names.map(name => <Button key={name} label={name} systemImage={selected.includes(name) ? 'checkmark' : undefined} onPress={() => pick(name)} />)}
  </Menu>;
}

/** Filters across every source, folded away under how many are on. */
function Filters({ editor }: { editor: CustomMixEditor }) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const { filters } = editor.draft;
  const set = editor.setFilters;
  return <Section>
    <DisclosureGroup isExpanded={open} onIsExpandedChange={setOpen}>
      <DisclosureGroup.Label>
        <HStack>
          <Text>Filters</Text>
          <Spacer />
          <Text modifiers={[foregroundStyle(colors.muted)]}>{filtersSummary(filters)}</Text>
        </HStack>
      </DisclosureGroup.Label>
      <GenreRow label="Only Genres" selected={filters.includeGenres} onChange={includeGenres => set({ includeGenres })} />
      <GenreRow label="Leave Out Genres" selected={filters.excludeGenres} onChange={excludeGenres => set({ excludeGenres })} />
      <NumberField label="From Year" value={filters.yearFrom} onChange={yearFrom => set({ yearFrom })} />
      <NumberField label="To Year" value={filters.yearTo} onChange={yearTo => set({ yearTo })} />
      <SheetPickerRow label="Songs" value={filters.availability} options={availabilityChoices} onChange={availability => set({ availability })} />
      <SheetPickerRow label="Not Played In" value={closest(filters.notPlayedInDays ?? 0, notPlayedChoices)} options={notPlayedChoices}
        onChange={days => set({ notPlayedInDays: Number(days) || null })} />
      <FilterToggle label="Liked Songs Only" value={filters.likedOnly} onChange={likedOnly => set({ likedOnly })} />
      <FilterToggle label="Songs I Haven’t Played" value={filters.unplayedOnly} onChange={unplayedOnly => set({ unplayedOnly })} />
      <FilterToggle label="Lossless Only" value={filters.losslessOnly} onChange={losslessOnly => set({ losslessOnly })} />
      <FilterToggle label="Leave Out Songs I Skip" value={filters.excludeSkipped} onChange={excludeSkipped => set({ excludeSkipped })} />
      <NumberField label="Min BPM" value={filters.bpmMin} onChange={bpmMin => set({ bpmMin })} />
      <NumberField label="Max BPM" value={filters.bpmMax} onChange={bpmMax => set({ bpmMax })} />
      <PercentField label="Min Energy %" value={filters.energyMin} onChange={energyMin => set({ energyMin })} />
      <PercentField label="Max Energy %" value={filters.energyMax} onChange={energyMax => set({ energyMax })} />
      <PercentField label="Min Danceability %" value={filters.danceabilityMin} onChange={danceabilityMin => set({ danceabilityMin })} />
      <PercentField label="Max Danceability %" value={filters.danceabilityMax} onChange={danceabilityMax => set({ danceabilityMax })} />
    </DisclosureGroup>
  </Section>;
}

function FilterToggle({ label, value, onChange }: { label: string; value: boolean; onChange: (value: boolean) => void }) {
  const colors = useColors();
  return <Toggle isOn={value} onIsOnChange={onChange} modifiers={[tint(colors.accent)]}><Text>{label}</Text></Toggle>;
}

/** When the mix makes itself again, folded away under its summary. */
function Schedule({ editor }: { editor: CustomMixEditor }) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const { schedule } = editor.draft;
  return <Section footer={open && schedule.cadence !== 'manual'
    ? <Text modifiers={[foregroundStyle(colors.muted)]}>{`Times are in ${schedule.timezone.replace(/_/g, ' ')}.`}</Text> : undefined}>
    <DisclosureGroup isExpanded={open} onIsExpandedChange={setOpen}>
      <DisclosureGroup.Label>
        <HStack>
          <Text>Schedule</Text>
          <Spacer />
          <Text modifiers={[foregroundStyle(colors.muted), lineLimit(1)]}>{formatMixSchedule(schedule)}</Text>
        </HStack>
      </DisclosureGroup.Label>
      <SheetPickerRow label="Refresh" value={schedule.cadence} options={MIX_CADENCE_OPTIONS} onChange={cadence => editor.setSchedule({ cadence })} />
      {schedule.cadence === 'weekly' && <HStack spacing={6}>
        {WEEKDAY_SHORT.map((day, index) => {
          const on = schedule.daysOfWeek.includes(index);
          return <Button key={day} onPress={() => editor.toggleWeekday(index)} modifiers={[plainButton, accessibilityLabel(day),
            ...on ? [accessibilityAddTraits(['isSelected'])] : []]}>
            <Text modifiers={[font({ textStyle: 'footnote', weight: 'semibold' }), foregroundStyle(on ? colors.onAccent : colors.text),
              frame({ maxWidth: Infinity, minHeight: 34 }), background(on ? colors.accent : colors.surface), clipShape('capsule'), hitShape]}>
              {day.slice(0, 2)}
            </Text>
          </Button>;
        })}
      </HStack>}
      {schedule.cadence === 'monthly' && <SheetPickerRow label="Day" value={schedule.dayOfMonth} options={dayOfMonthChoices}
        onChange={dayOfMonth => editor.setSchedule({ dayOfMonth })} />}
      {schedule.cadence !== 'manual' && <>
        <SheetPickerRow label="Time" value={schedule.hour} options={hourChoices} onChange={hour => editor.setSchedule({ hour })} />
        <Toggle isOn={schedule.paused} onIsOnChange={paused => editor.setSchedule({ paused })} modifiers={[tint(colors.accent)]}>
          <Text>Pause Refreshing</Text>
        </Toggle>
      </>}
    </DisclosureGroup>
  </Section>;
}

/** What the recipe finds now, then its first songs. */
function Preview({ editor }: { editor: CustomMixEditor }) {
  const colors = useColors();
  const { preview, blocker } = editor;
  return <Section title="Preview" footer={blocker && blocker !== preview.label
    ? <Text modifiers={[foregroundStyle(colors.muted)]}>{blocker}</Text> : undefined}>
    <HStack spacing={8}>
      <Text modifiers={[font({ textStyle: 'body', weight: 'semibold' })]}>{preview.label}</Text>
      <Spacer />
      {preview.loading && <ProgressView />}
    </HStack>
    {preview.tracks.slice(0, 6).map(track => <HStack key={track.id} spacing={12}>
      <TrackCover track={track} size={40} />
      <VStack alignment="leading" spacing={2}>
        <Text modifiers={[lineLimit(1)]}>{track.title}</Text>
        <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted), lineLimit(1)]}>{track.artistCredit}</Text>
      </VStack>
      <Spacer />
    </HStack>)}
  </Section>;
}

/** A text field of the form, its label as the placeholder. */
function Field({ label, value, onChange, maxLength, numeric }: {
  label: string; value: string; onChange: (value: string) => void; maxLength?: number; numeric?: boolean;
}) {
  const text = useNativeState(value);
  return <TextField text={text} onTextChange={onChange} placeholder={label} maxLength={maxLength}
    modifiers={[accessibilityLabel(label), ...(numeric ? [keyboardType('numeric')] : [])]} />;
}

/** A whole number, or nothing. */
function NumberField({ label, value, onChange }: { label: string; value: number | null | undefined; onChange: (value: number | null) => void }) {
  return <Field label={label} value={value == null ? '' : String(value)} numeric maxLength={4} onChange={next => onChange(parseWhole(next))} />;
}

/** A 0–1 feature as a whole percent. */
function PercentField({ label, value, onChange }: { label: string; value: number | null | undefined; onChange: (value: number | null) => void }) {
  return <Field label={label} value={percentText(value)} numeric maxLength={3} onChange={next => onChange(fromPercent(next))} />;
}

/** The choice nearest a number of days the server holds, so a value set elsewhere still shows. */
function closest<T extends string>(days: number, options: readonly Choice<T>[]): T {
  return options.reduce((best, option) => (Math.abs(Number(option.value) - days) < Math.abs(Number(best.value) - days) ? option : best)).value;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
});
