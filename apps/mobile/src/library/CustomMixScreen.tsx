import { MIX_CADENCE_OPTIONS, MIX_ORDER_OPTIONS, MIX_SOURCE_INFO, MIX_SOURCE_KINDS, sourcePercentages, WEEKDAY_SHORT, formatMixSchedule, type MixTemplateId } from '@squirmy/client-core';
import { CUSTOM_MIX_NAME_MAX_LENGTH, type MixDetail, type MixScheduleCadence, type MixSource, type TrackSummary } from '@squirmy/contracts';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useGenres } from '../data/queries';
import {
  Button, Card, Chip, ConnectedButtonGroup, DropdownMenu, IconButton, ListItem, LoadingIndicator, MenuAnchor, SectionHeader, Slider, Switch, Text, TextField,
  gutter, haptics, shape, state, useM3Colors, withAlpha, type GroupOption, type M3Colors,
} from '../material';
import { Icon } from '../ui';
import { CustomMixHeader } from './CustomMixChrome';
import {
  availabilityChoices, cooldownChoices, dayOfMonthChoices, familiarityChoices, filtersSummary, fromPercent, historyModeChoices, hourChoices,
  libraryFocusChoices, libraryScopeChoices, lookbackChoices, mixTemplates, notPlayedChoices, parseWhole, percentText, perArtistChoices,
  quietChoices, seedModeChoices, sourceIcons, trackCountChoices, trendingScopeChoices, windowChoices,
  type Choice, type DraftSource, type SeedKind, type SeedsSource,
} from './customMix';
import { useCustomMixEditor, useSeedName, useSeedSearch, type CustomMixEditor } from './useCustomMixEditor';

type ViewRef = ComponentRef<typeof View>;

/** Called when a text field takes focus, so the form can scroll it clear of the keyboard. */
const RevealContext = createContext<(field: ViewRef | null) => void>(() => {});

/**
 * A custom mix's recipe as a Material full-screen dialog: the iOS form's sections
 * (`CustomMixScreen.ios.tsx`) with the same editor (`useCustomMixEditor`). A new mix starts from
 * a template, picked on a row of cards at the top. Sources are outlined cards, each with its
 * share of the mix as a slider and the bar above them; filters and the schedule fold away. What
 * the recipe finds now is pinned at the foot with Save, which waits until the mix can be saved.
 */
export function CustomMixForm({ mix, template, onClose, onSaved }: {
  mix?: MixDetail; template?: MixTemplateId; onClose: () => void; onSaved: (mix: MixDetail, created: boolean) => void;
}) {
  const colors = useM3Colors();
  const editor = useCustomMixEditor({ mix, template, onSaved });
  const keyboard = useKeyboardReveal();
  const { draft } = editor;
  return <View style={[styles.page, { backgroundColor: colors.surface }]}>
    <CustomMixHeader title={mix ? 'Edit mix' : 'New mix'} onClose={onClose} />
    {editor.failure ? <View style={[styles.problem, { backgroundColor: colors.errorContainer }]} accessibilityLiveRegion="polite">
      <Icon name="exclamationmark.circle" size={20} color={colors.onErrorContainer} />
      <Text variant="bodyMedium" color={colors.onErrorContainer} style={styles.flex}>{editor.failure}</Text>
    </View> : null}
    <RevealContext.Provider value={keyboard.focus}>
      <ScrollView ref={keyboard.scroll} onScroll={keyboard.onScroll} scrollEventThrottle={32}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" style={styles.flex}
        contentContainerStyle={[styles.content, { paddingBottom: 32 + keyboard.inset }]}>
        {!editor.editing && <Templates editor={editor} />}

        <View style={styles.section}>
          <Field label="Name" value={draft.name} onChange={editor.setName} maxLength={CUSTOM_MIX_NAME_MAX_LENGTH} />
          <Field label="Description (optional)" value={draft.description} onChange={editor.setDescription} maxLength={500} multiline />
        </View>

        <Sources editor={editor} />

        <View style={styles.section}>
          <SectionHeader variant="list" title="Songs" style={styles.sectionHeader} />
          <View style={styles.pair}>
            <View style={styles.flex}>
              <DropdownField label="Length" value={draft.trackCount}
                options={trackCountChoices.map(count => ({ value: count, label: `${count} songs` }))} onChange={trackCount => editor.set({ trackCount })} />
            </View>
            <View style={styles.flex}>
              <DropdownField label="Order" value={draft.order} options={MIX_ORDER_OPTIONS} onChange={order => editor.set({ order })} />
            </View>
          </View>
          <Text variant="bodySmall" color={colors.onSurfaceVariant}>{MIX_ORDER_OPTIONS.find(option => option.value === draft.order)?.hint}</Text>
          <View style={styles.pair}>
            <View style={styles.flex}>
              <DropdownField label="Per artist" value={draft.maxPerArtist}
                options={perArtistChoices.map(count => ({ value: count, label: `At most ${count}` }))} onChange={maxPerArtist => editor.set({ maxPerArtist })} />
            </View>
            <View style={styles.flex}>
              <DropdownField label="Per album" value={draft.maxPerAlbum}
                options={perArtistChoices.map(count => ({ value: count, label: `At most ${count}` }))} onChange={maxPerAlbum => editor.set({ maxPerAlbum })} />
            </View>
          </View>
          <DropdownField label="Leave out songs from the" value={draft.cooldownRuns} options={cooldownChoices} onChange={cooldownRuns => editor.set({ cooldownRuns })} />
          <SwitchRow label="Keep out of my taste" supporting="Plays from this mix don’t shape your recommendations or Home."
            value={draft.excludeFromTaste} onChange={excludeFromTaste => editor.set({ excludeFromTaste })} />
        </View>

        <Collapsible title="Filters" summary={filtersSummary(draft.filters)}>
          <Filters editor={editor} />
        </Collapsible>

        <Collapsible title="Schedule" summary={formatMixSchedule(draft.schedule)}>
          <Schedule editor={editor} />
        </Collapsible>

        <Preview tracks={editor.preview.tracks} />
      </ScrollView>
    </RevealContext.Provider>
    <SaveBar summary={editor.preview.label} loading={editor.preview.loading} blocker={editor.blocker} saving={editor.saving}
      label={mix ? 'Save' : 'Create'} onSave={() => void editor.save()} />
  </View>;
}

/** The templates a new mix starts from, as a row of cards; the chosen one is filled. */
function Templates({ editor }: { editor: CustomMixEditor }) {
  const colors = useM3Colors();
  return <View style={styles.section}>
    <SectionHeader variant="list" title="Start from" style={styles.sectionHeader} />
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={styles.templates}>
      {mixTemplates.map(template => {
        const selected = editor.templateId === template.id;
        return <Pressable key={template.id} onPress={() => { haptics.segmentTick(); editor.applyTemplate(template.id); }}
          accessibilityRole="radio" accessibilityState={{ selected }} accessibilityLabel={`${template.name}, ${template.tagline}`}
          android_ripple={{ color: withAlpha(colors.onSurface, state.pressed), foreground: true }}
          style={[styles.template, {
            backgroundColor: selected ? colors.secondaryContainer : colors.surfaceContainerLow,
            borderColor: selected ? colors.secondaryContainer : colors.outlineVariant,
          }]}>
          <Icon name={template.id === 'blank' ? 'plus' : 'waveform'} size={20} color={selected ? colors.onSecondaryContainer : colors.primary} />
          <Text variant="titleSmall" color={selected ? colors.onSecondaryContainer : colors.onSurface} numberOfLines={2}>{template.name}</Text>
          <Text variant="bodySmall" color={selected ? colors.onSecondaryContainer : colors.onSurfaceVariant} numberOfLines={2}>{template.tagline}</Text>
        </Pressable>;
      })}
    </ScrollView>
  </View>;
}

/** The colours of the sources' shares, in order: one per source, up to the six a mix holds. */
function shareColors(colors: M3Colors): string[] {
  return [colors.primary, colors.tertiary, colors.secondary, colors.onPrimaryContainer, colors.onTertiaryContainer, colors.outline];
}

/** The sources: the bar of their shares, a card each, and Add source. */
function Sources({ editor }: { editor: CustomMixEditor }) {
  const colors = useM3Colors();
  const { sources } = editor.draft;
  const percents = sourcePercentages(sources);
  const palette = shareColors(colors);
  const anchor = useRef<ViewRef>(null);
  const [adding, setAdding] = useState(false);
  return <View style={styles.section}>
    <SectionHeader variant="list" title="Sources" style={styles.sectionHeader} />
    <View style={styles.shareBar} accessible accessibilityLabel={`Shares: ${sources.map((source, index) => `${MIX_SOURCE_INFO[source.kind].label} ${percents[index]}%`).join(', ')}`}>
      {sources.map((source, index) => <View key={source.key} style={{ flex: Math.max(1, percents[index] ?? 0), backgroundColor: palette[index % palette.length] }} />)}
    </View>
    {sources.map((source, index) => <SourceCard key={source.key} source={source} percent={percents[index] ?? 0} color={palette[index % palette.length]!}
      removable={sources.length > 1} editor={editor} />)}
    <MenuAnchor anchorRef={anchor}>
      <Button variant="tonal" icon="plus" label="Add source" disabled={!editor.canAddSource} onPress={() => setAdding(true)} style={styles.start} />
    </MenuAnchor>
    <DropdownMenu anchor={anchor} visible={adding} onDismiss={() => setAdding(false)}
      entries={MIX_SOURCE_KINDS.map(kind => ({ title: MIX_SOURCE_INFO[kind].label, subtitle: MIX_SOURCE_INFO[kind].description, icon: sourceIcons[kind],
        onPress: () => editor.addSource(kind) }))} />
  </View>;
}

/** One source: its name and share, Remove, the share as a slider, then what it draws from. */
function SourceCard({ source, percent, color, removable, editor }: {
  source: DraftSource; percent: number; color: string; removable: boolean; editor: CustomMixEditor;
}) {
  const colors = useM3Colors();
  const info = MIX_SOURCE_INFO[source.kind];
  const set = (patch: Record<string, unknown>) => editor.updateSource(source.key, patch as Partial<MixSource>);
  return <Card variant="outlined" contentStyle={styles.card}>
    <View style={styles.cardHeader}>
      <View style={[styles.swatch, { backgroundColor: color }]} />
      <Icon name={sourceIcons[source.kind]} size={20} color={colors.onSurfaceVariant} />
      <Text variant="titleMediumEmphasized" accessibilityRole="header" numberOfLines={1} style={styles.flex}>{info.label}</Text>
      <Text variant="labelLarge" color={colors.primary}>{`${percent}%`}</Text>
      {removable && <IconButton icon="trash" accessibilityLabel={`Remove ${info.label}`} onPress={() => editor.removeSource(source.key)} />}
    </View>
    <Text variant="bodySmall" color={colors.onSurfaceVariant}>{info.description}</Text>
    <Slider value={source.weight} min={1} max={100} accessibilityLabel={`${info.label} share`}
      onValueChange={weight => editor.setWeight(source.key, weight)} />
    {source.kind === 'discover' && <Choices label="Artists" value={source.familiarity} options={familiarityChoices} onChange={familiarity => set({ familiarity })} />}
    {source.kind === 'library' && <>
      <Choices label="From" value={source.scope} options={libraryScopeChoices} onChange={scope => set({ scope })} />
      <DropdownField label="Focus" value={source.focus} options={libraryFocusChoices} onChange={focus => set({ focus })} />
    </>}
    {(source.kind === 'releases' || source.kind === 'recentlyAdded') && <>
      <DropdownField label="Released or added in the" value={closest(source.windowDays, windowChoices)} options={windowChoices}
        onChange={days => set({ windowDays: Number(days) })} />
      {source.kind === 'releases' && <SwitchRow label="Include singles" value={source.includeSingles} onChange={includeSingles => set({ includeSingles })} />}
    </>}
    {source.kind === 'trending' && <>
      <Choices label="Charts" value={source.scope} options={trendingScopeChoices} onChange={scope => set({ scope })} />
      {source.scope === 'genre' && <GenrePicker selected={source.genre ? [source.genre] : []} single
        onToggle={genre => set({ genre: source.genre === genre ? null : genre })} />}
    </>}
    {source.kind === 'history' && <>
      <DropdownField label="Songs" value={source.mode} options={historyModeChoices} onChange={mode => set({ mode })} />
      <View style={styles.pair}>
        <View style={styles.flex}>
          <DropdownField label="Looking back" value={closest(source.lookbackDays, lookbackChoices)} options={lookbackChoices}
            onChange={days => set({ lookbackDays: Number(days) })} />
        </View>
        <View style={styles.flex}>
          <DropdownField label="Not played in" value={closest(source.notPlayedInDays ?? 0, quietChoices)} options={quietChoices}
            onChange={days => set({ notPlayedInDays: Number(days) || null })} />
        </View>
      </View>
    </>}
    {source.kind === 'seeds' && <Seeds source={source} editor={editor} />}
  </Card>;
}

/** A seeds source: what it starts from (input chips), a search to add more, genres, and how closely it follows them. */
function Seeds({ source, editor }: { source: SeedsSource & { key: string }; editor: CustomMixEditor }) {
  const colors = useM3Colors();
  const [query, setQuery] = useState('');
  const search = useSeedSearch(query);
  const picked: { kind: SeedKind; id: string }[] = [
    ...source.artists.map(id => ({ kind: 'artists' as const, id })),
    ...source.albums.map(id => ({ kind: 'albums' as const, id })),
    ...source.tracks.map(id => ({ kind: 'tracks' as const, id })),
  ];
  return <View style={styles.seeds}>
    <Choices label="Songs" value={source.mode} options={seedModeChoices} onChange={mode => editor.updateSource(source.key, { mode })} />
    {picked.length > 0 && <View style={styles.chips}>
      {picked.map(seed => <SeedChip key={`${seed.kind}:${seed.id}`} kind={seed.kind} id={seed.id} known={editor.seedNames.get(seed.id)}
        onRemove={() => editor.removeSeed(source.key, seed.kind, seed.id)} />)}
    </View>}
    <Field label="Find artists, albums or songs" value={query} onChange={setQuery} />
    {search.loading && !search.results.length ? <LoadingIndicator /> : null}
    {search.results.length > 0 && <View style={[styles.results, { backgroundColor: colors.surfaceContainerLow }]}>
      {search.results.map(result => {
        const added = source[result.kind].includes(result.id);
        return <ListItem key={`${result.kind}:${result.id}`} headline={result.title} supporting={result.subtitle}
          leading={{ icon: result.kind === 'artists' ? 'music.mic' : result.kind === 'albums' ? 'square.stack' : 'music.note' }}
          trailing={<Icon name={added ? 'checkmark' : 'plus'} size={24} color={added ? colors.primary : colors.onSurfaceVariant} />}
          disabled={added || source[result.kind].length >= 10}
          onPress={() => {
            editor.addSeed(source.key, result.kind, result.id, result.title);
            setQuery('');
          }} />;
      })}
    </View>}
    <Text variant="labelLarge" color={colors.onSurfaceVariant}>Genres</Text>
    <GenrePicker selected={source.genres} onToggle={genre => (source.genres.includes(genre)
      ? editor.removeSeed(source.key, 'genres', genre) : editor.addSeed(source.key, 'genres', genre))} />
  </View>;
}

function SeedChip({ kind, id, known, onRemove }: { kind: SeedKind; id: string; known?: string; onRemove: () => void }) {
  const name = useSeedName(kind, id, known);
  return <Chip kind="input" selected label={name} icon={kind === 'artists' ? 'music.mic' : kind === 'albums' ? 'square.stack' : 'music.note'} onRemove={onRemove} />;
}

/** The server's genres as filter chips, most albums first, in a row that scrolls. */
function GenrePicker({ selected, onToggle, single }: { selected: readonly string[]; onToggle: (genre: string) => void; single?: boolean }) {
  const genres = useGenres();
  const names = genres.data?.map(genre => genre.name) ?? [];
  // A genre kept from before that the server no longer lists stays, so it can be taken off.
  const shown = [...selected.filter(genre => !names.includes(genre)), ...names];
  if (!genres.data) return genres.isError ? null : <LoadingIndicator />;
  if (!shown.length) return null;
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={styles.genreRow}
    accessibilityLabel={single ? 'Genre' : 'Genres'}>
    {shown.map(genre => <Chip key={genre} label={genre} selected={selected.includes(genre)} onPress={() => onToggle(genre)} />)}
  </ScrollView>;
}

/** Filters across every source. */
function Filters({ editor }: { editor: CustomMixEditor }) {
  const colors = useM3Colors();
  const { filters } = editor.draft;
  const set = editor.setFilters;
  return <View style={styles.section}>
    <Text variant="labelLarge" color={colors.onSurfaceVariant}>Only these genres</Text>
    <GenrePicker selected={filters.includeGenres} onToggle={genre => set({ includeGenres: toggled(filters.includeGenres, genre) })} />
    <Text variant="labelLarge" color={colors.onSurfaceVariant}>Leave out genres</Text>
    <GenrePicker selected={filters.excludeGenres} onToggle={genre => set({ excludeGenres: toggled(filters.excludeGenres, genre) })} />
    <View style={styles.pair}>
      <View style={styles.flex}><NumberField label="From year" value={filters.yearFrom} onChange={yearFrom => set({ yearFrom })} /></View>
      <View style={styles.flex}><NumberField label="To year" value={filters.yearTo} onChange={yearTo => set({ yearTo })} /></View>
    </View>
    <Choices label="Songs" value={filters.availability} options={availabilityChoices} onChange={availability => set({ availability })} />
    <SwitchRow label="Liked songs only" value={filters.likedOnly} onChange={likedOnly => set({ likedOnly })} />
    <SwitchRow label="Songs I haven’t played" value={filters.unplayedOnly} onChange={unplayedOnly => set({ unplayedOnly })} />
    <SwitchRow label="Lossless only" value={filters.losslessOnly} onChange={losslessOnly => set({ losslessOnly })} />
    <SwitchRow label="Leave out songs I skip" value={filters.excludeSkipped} onChange={excludeSkipped => set({ excludeSkipped })} />
    <DropdownField label="Not played in" value={closest(filters.notPlayedInDays ?? 0, notPlayedChoices)} options={notPlayedChoices}
      onChange={days => set({ notPlayedInDays: Number(days) || null })} />
    <Text variant="labelLarge" color={colors.onSurfaceVariant}>Sound</Text>
    <View style={styles.pair}>
      <View style={styles.flex}><NumberField label="Min BPM" value={filters.bpmMin} onChange={bpmMin => set({ bpmMin })} /></View>
      <View style={styles.flex}><NumberField label="Max BPM" value={filters.bpmMax} onChange={bpmMax => set({ bpmMax })} /></View>
    </View>
    <View style={styles.pair}>
      <View style={styles.flex}><PercentField label="Min energy %" value={filters.energyMin} onChange={energyMin => set({ energyMin })} /></View>
      <View style={styles.flex}><PercentField label="Max energy %" value={filters.energyMax} onChange={energyMax => set({ energyMax })} /></View>
    </View>
    <View style={styles.pair}>
      <View style={styles.flex}><PercentField label="Min danceability %" value={filters.danceabilityMin} onChange={danceabilityMin => set({ danceabilityMin })} /></View>
      <View style={styles.flex}><PercentField label="Max danceability %" value={filters.danceabilityMax} onChange={danceabilityMax => set({ danceabilityMax })} /></View>
    </View>
  </View>;
}

const cadenceOptions: GroupOption<MixScheduleCadence>[] = MIX_CADENCE_OPTIONS.map(option => ({ key: option.value, label: option.value === 'manual' ? 'Manual' : option.label }));

/** When the mix makes itself again: how often, which days, the hour, and Paused. */
function Schedule({ editor }: { editor: CustomMixEditor }) {
  const colors = useM3Colors();
  const { schedule } = editor.draft;
  return <View style={styles.section}>
    <ConnectedButtonGroup fill accessibilityLabel="Refresh" options={cadenceOptions} value={schedule.cadence}
      onChange={cadence => editor.setSchedule({ cadence })} />
    {schedule.cadence === 'manual'
      ? <Text variant="bodyMedium" color={colors.onSurfaceVariant}>It changes only when you refresh it.</Text>
      : <>
        {schedule.cadence === 'weekly' && <View style={styles.chips} accessibilityLabel="Days">
          {WEEKDAY_SHORT.map((day, index) => <Chip key={day} label={day} selected={schedule.daysOfWeek.includes(index)}
            onPress={() => editor.toggleWeekday(index)} />)}
        </View>}
        <View style={styles.pair}>
          {schedule.cadence === 'monthly' && <View style={styles.flex}>
            <DropdownField label="Day" value={schedule.dayOfMonth} options={dayOfMonthChoices} onChange={dayOfMonth => editor.setSchedule({ dayOfMonth })} />
          </View>}
          <View style={styles.flex}>
            <DropdownField label="At" value={schedule.hour} options={hourChoices} onChange={hour => editor.setSchedule({ hour })} />
          </View>
        </View>
        <SwitchRow label="Pause refreshing" supporting={`Times are in ${schedule.timezone.replace(/_/g, ' ')}.`}
          value={schedule.paused} onChange={paused => editor.setSchedule({ paused })} />
      </>}
  </View>;
}

/** The first songs the recipe finds now. */
function Preview({ tracks }: { tracks: readonly TrackSummary[] }) {
  const colors = useM3Colors();
  if (!tracks.length) return null;
  return <View style={styles.section}>
    <SectionHeader variant="list" title="Preview" style={styles.sectionHeader} />
    <View style={[styles.results, { backgroundColor: colors.surfaceContainerLow }]}>
      {tracks.slice(0, 6).map(track => <ListItem key={track.id} headline={track.title} supporting={track.artistCredit}
        leading={{ artwork: track.album?.artwork, size: 40 }} />)}
    </View>
  </View>;
}

/** A section that folds away: its title and what it holds now, and a chevron. */
function Collapsible({ title, summary, children }: { title: string; summary: string; children: ReactNode }) {
  const colors = useM3Colors();
  const [open, setOpen] = useState(false);
  return <View style={styles.section}>
    <Pressable onPress={() => { haptics.segmentTick(); setOpen(!open); }} accessibilityRole="button" accessibilityState={{ expanded: open }}
      accessibilityLabel={`${title}, ${summary}`} android_ripple={{ color: withAlpha(colors.onSurface, state.pressed), foreground: true }}
      style={[styles.collapsible, { backgroundColor: colors.surfaceContainer }]}>
      <View style={styles.flex}>
        <Text variant="titleMedium">{title}</Text>
        <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={1}>{summary}</Text>
      </View>
      <Icon name={open ? 'chevron.up' : 'chevron.down'} size={24} color={colors.onSurfaceVariant} />
    </Pressable>
    {open && children}
  </View>;
}

/** A few choices, as Expressive's connected button group, with its label above. */
function Choices<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly Choice<T>[]; onChange: (value: T) => void }) {
  const colors = useM3Colors();
  return <View style={styles.choices}>
    <Text variant="labelLarge" color={colors.onSurfaceVariant}>{label}</Text>
    <ConnectedButtonGroup fill accessibilityLabel={label} options={options.map(option => ({ key: option.value, label: option.label }))} value={value} onChange={onChange} />
  </View>;
}

/** A switch row whose title may wrap at large text sizes rather than cut off. */
function SwitchRow({ label, supporting, value, onChange }: { label: string; supporting?: string; value: boolean; onChange: (value: boolean) => void }) {
  const colors = useM3Colors();
  return <View style={[styles.switchBox, { backgroundColor: colors.surfaceContainer }]}>
    <Pressable accessible={false} onPress={() => {
      (value ? haptics.toggleOff : haptics.toggleOn)();
      onChange(!value);
    }} android_ripple={{ color: withAlpha(colors.onSurface, state.pressed), foreground: true }} style={styles.switchRow}>
      <View style={styles.flex}>
        <Text variant="bodyLarge">{label}</Text>
        {supporting ? <Text variant="bodyMedium" color={colors.onSurfaceVariant}>{supporting}</Text> : null}
      </View>
      <Switch value={value} onValueChange={onChange} accessibilityLabel={label} />
    </Pressable>
  </View>;
}

/**
 * The foot of the form, pinned over the gesture bar: what the recipe finds now (or why it can't
 * yet), and Save, which stays disabled until the mix can be saved.
 */
function SaveBar({ summary, loading, blocker, saving, label, onSave }: {
  summary: string; loading: boolean; blocker: string | null; saving: boolean; label: string; onSave: () => void;
}) {
  const colors = useM3Colors();
  const { bottom } = useSafeAreaInsets();
  const supporting = blocker && blocker !== summary ? blocker : null;
  return <View style={[styles.saveBar, { backgroundColor: colors.surfaceContainer, paddingBottom: bottom + 12 }]}>
    <View style={styles.flex} accessible accessibilityLiveRegion="polite" accessibilityLabel={supporting ? `${summary}. ${supporting}` : summary}>
      <Text variant="titleMediumEmphasized" numberOfLines={2}>{summary}</Text>
      {supporting ? <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={2}>{supporting}</Text> : null}
    </View>
    {loading ? <LoadingIndicator /> : null}
    <Button label={saving ? 'Saving…' : label} accessibilityLabel={saving ? `${label}, saving` : label}
      accessibilityHint={blocker ?? undefined} disabled={Boolean(blocker) || saving} onPress={onSave} />
  </View>;
}

/**
 * An exposed dropdown field, filled like the form's text fields: its label small at the top, the
 * choice under it, ▾ at the end and an indicator line along the bottom (2 dp in `primary` while
 * open). It opens the choices as a menu the field's width, at most six and a half rows tall.
 */
function DropdownField<T extends string | number>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly Choice<T>[]; onChange: (value: T) => void;
}) {
  const colors = useM3Colors();
  const anchor = useRef<ViewRef>(null);
  const [open, setOpen] = useState(false);
  const current = options.find(option => option.value === value)?.label ?? '';
  const accent = open ? colors.primary : colors.onSurfaceVariant;
  // The menu measures where the field is, so it opens once the keyboard has gone.
  const show = () => {
    if (!Keyboard.isVisible()) return setOpen(true);
    const hidden = Keyboard.addListener('keyboardDidHide', () => {
      hidden.remove();
      requestAnimationFrame(() => setOpen(true));
    });
    Keyboard.dismiss();
  };
  return <>
    <MenuAnchor anchorRef={anchor}>
      <Pressable onPress={show}
        accessibilityRole="button" accessibilityLabel={`${label}, ${current}`} accessibilityHint="Shows the choices" accessibilityState={{ expanded: open }}
        android_ripple={{ color: withAlpha(colors.onSurface, state.pressed), foreground: true }}
        style={[styles.dropdown, {
          backgroundColor: colors.surfaceContainerHighest,
          borderBottomColor: open ? colors.primary : colors.onSurfaceVariant, borderBottomWidth: open ? 2 : 1,
          paddingBottom: open ? 7 : 8,
        }]}>
        <View style={styles.flex}>
          <Text variant="bodySmall" color={accent} numberOfLines={1}>{label}</Text>
          <Text variant="bodyLarge" numberOfLines={1}>{current}</Text>
        </View>
        <Icon name="arrowtriangle.down.fill" size={24} color={accent} />
      </Pressable>
    </MenuAnchor>
    <DropdownMenu anchor={anchor} visible={open} onDismiss={() => setOpen(false)} matchAnchorWidth maxItems={6.5}
      entries={options.map(option => ({ title: option.label, selected: option.value === value, onPress: () => onChange(option.value) }))} />
  </>;
}

/** A text field of the form, which scrolls itself clear of the keyboard when it takes focus. */
function Field({ label, value, onChange, maxLength, numeric, multiline }: {
  label: string; value: string; onChange: (value: string) => void; maxLength?: number; numeric?: boolean; multiline?: boolean;
}) {
  const reveal = useContext(RevealContext);
  const box = useRef<ViewRef>(null);
  return <View ref={box} collapsable={false}>
    <TextField label={label} value={value} onChangeText={onChange} maxLength={maxLength} multiline={multiline}
      keyboardType={numeric ? 'number-pad' : 'default'} returnKeyType={multiline ? 'default' : 'done'} onFocus={() => reveal(box.current)} />
  </View>;
}

/** A whole number, or nothing: the field keeps what is typed while the draft holds the number. */
function NumberField({ label, value, onChange }: { label: string; value: number | null | undefined; onChange: (value: number | null) => void }) {
  const [text, setText] = useState(value == null ? '' : String(value));
  return <Field label={label} value={text} numeric maxLength={4} onChange={next => {
    setText(next);
    onChange(parseWhole(next));
  }} />;
}

/** A 0–1 feature as a whole percent. */
function PercentField({ label, value, onChange }: { label: string; value: number | null | undefined; onChange: (value: number | null) => void }) {
  const [text, setText] = useState(percentText(value));
  return <Field label={label} value={text} numeric maxLength={3} onChange={next => {
    setText(next);
    onChange(fromPercent(next));
  }} />;
}

function toggled(list: readonly string[], value: string): string[] {
  return list.includes(value) ? list.filter(item => item !== value) : [...list, value];
}

/** The choice nearest a number of days the server holds, so a value set elsewhere still shows. */
function closest<T extends string>(days: number, options: readonly Choice<T>[]): T {
  return options.reduce((best, option) => (Math.abs(Number(option.value) - days) < Math.abs(Number(best.value) - days) ? option : best)).value;
}

/**
 * Keeps the focused field above the keyboard: the form pads its end by the part the keyboard
 * covers and scrolls the focused field into the space left. Android's ScrollView has no
 * `automaticallyAdjustKeyboardInsets`.
 */
function useKeyboardReveal() {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const offset = useRef(0);
  const focused = useRef<ViewRef | null>(null);
  const keyboardTop = useRef<number | null>(null);
  const [keyboard, setKeyboard] = useState({ inset: 0, shown: 0 });

  const reveal = useCallback(() => {
    const field = focused.current;
    const view = scroll.current;
    const top = keyboardTop.current;
    if (!field || !view || top === null) return;
    view.measureInWindow((_x, viewY, _width, viewHeight) => field.measureInWindow((_fx, fieldY, _fw, fieldHeight) => {
      const visibleTop = viewY + 8;
      const visibleBottom = Math.min(viewY + viewHeight, top) - 16;
      let delta = fieldY + fieldHeight > visibleBottom ? fieldY + fieldHeight - visibleBottom : 0;
      if (fieldY - delta < visibleTop) delta = fieldY - visibleTop;
      if (delta) view.scrollTo({ y: Math.max(0, offset.current + delta), animated: true });
    }));
  }, []);

  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', event => {
      keyboardTop.current = event.endCoordinates.screenY;
      const measure = scroll.current;
      if (!measure) return;
      measure.measureInWindow((_x, y, _width, height) => setKeyboard(current => ({
        inset: Math.max(0, Math.min(event.endCoordinates.height, y + height - event.endCoordinates.screenY)),
        shown: current.shown + 1,
      })));
    });
    const hidden = Keyboard.addListener('keyboardDidHide', () => {
      keyboardTop.current = null;
      setKeyboard(current => ({ ...current, inset: 0 }));
    });
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  useEffect(() => {
    if (!keyboard.shown) return;
    const timer = setTimeout(reveal, 32);
    return () => clearTimeout(timer);
  }, [keyboard, reveal]);

  return {
    scroll,
    inset: keyboard.inset,
    focus: useCallback((field: ViewRef | null) => {
      focused.current = field;
      reveal();
    }, [reveal]),
    onScroll: useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
      offset.current = event.nativeEvent.contentOffset.y;
    }, []),
  };
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  flex: { flex: 1 },
  start: { alignSelf: 'flex-start' },
  problem: { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: gutter, marginBottom: 8, paddingHorizontal: 16, paddingVertical: 12, borderRadius: shape.medium },
  content: { paddingHorizontal: gutter, paddingTop: 8, gap: 28 },
  section: { gap: 16 },
  sectionHeader: { paddingHorizontal: 0, paddingTop: 0, paddingBottom: 0 },
  bleed: { marginHorizontal: -gutter },
  templates: { paddingHorizontal: gutter, gap: 8 },
  template: { width: 156, minHeight: 112, padding: 16, gap: 6, borderRadius: shape.large, borderWidth: 1, overflow: 'hidden' },
  shareBar: { flexDirection: 'row', height: 12, gap: 3, borderRadius: shape.full, overflow: 'hidden' },
  card: { padding: 16, gap: 12 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: -6, marginRight: -8, marginBottom: -4, minHeight: 48 },
  swatch: { width: 4, height: 24, borderRadius: 2 },
  seeds: { gap: 12 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  genreRow: { paddingHorizontal: gutter, gap: 8 },
  results: { borderRadius: shape.large, overflow: 'hidden' },
  choices: { gap: 8 },
  pair: { flexDirection: 'row', gap: 8 },
  collapsible: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingLeft: 16, paddingRight: 16, paddingVertical: 12, minHeight: 72, borderRadius: shape.large, overflow: 'hidden' },
  switchBox: { borderRadius: shape.large, overflow: 'hidden' },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingLeft: 16, paddingRight: 24, paddingVertical: 12, minHeight: 64 },
  saveBar: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: gutter + 8, paddingTop: 12 },
  dropdown: {
    minHeight: 56, borderTopLeftRadius: shape.extraSmall, borderTopRightRadius: shape.extraSmall,
    flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 16, paddingRight: 12, paddingTop: 8, overflow: 'hidden',
  },
});
