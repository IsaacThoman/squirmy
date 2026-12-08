import { MIX_SOURCE_KINDS, sourcePercentages, WEEKDAY_SHORT, type MixTemplateId } from '@squirmy/client-core';
import { CUSTOM_MIX_NAME_MAX_LENGTH, type MixDetail, type MixSource, type TrackSummary } from '@squirmy/contracts';
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { BackHandler, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChoiceItem, Note, SettingsSection, SwitchItem } from '../account/SettingsList';
import { useGenres } from '../data/queries';
import {
  Button, ChoiceDialog, Chip, DropdownMenu, IconButton, ListGroup, ListItem, LoadingIndicator, MenuAnchor, SectionHeader, Slider, Text, TextField,
  gutter, list, shape, useKeyboardInset, useM3Colors,
} from '../material';
import { Icon } from '../ui';
import { CustomMixHeader } from './CustomMixChrome';
import {
  availabilityChoices, cadenceChoices, choiceLabel, closest, cooldownChoices, dayOfMonthChoices, deviceTimeZone, fromPercent, hourChoices, mixTemplates,
  notPlayedChoices, orderChoices, parseWhole, percentText, perArtistChoices, sourceIcons, sourceLabel, sourceOptions, templateIcons, trackCountChoices, weekOrder,
  type DraftSource, type SeedKind, type SeedsSource,
} from './customMix';
import { useCustomMixEditor, useSeedName, useSeedSearch, type CustomMixEditor } from './useCustomMixEditor';

type Segment = { first: boolean; last: boolean };

/**
 * A custom mix's editor as a Material full-screen dialog, in the Settings vocabulary
 * (`SettingsList`): a new mix first picks where it starts from a list of starting points, then
 * the editor holds only what people choose (its name, the sources, each a group with its main
 * choice and, with more than one, how much of it; how many songs; when it refreshes), Save or
 * Create in the top bar, and a preview of what it finds. Everything else folds away under More
 * options. The same editor as iOS's form (`useCustomMixEditor`).
 */
export function CustomMixForm({ mix, template, onClose, onSaved }: {
  mix?: MixDetail; template?: MixTemplateId; onClose: () => void; onSaved: (mix: MixDetail, created: boolean) => void;
}) {
  const colors = useM3Colors();
  const { bottom } = useSafeAreaInsets();
  const [starting, setStarting] = useState(!mix && !template);
  // Each pick starts the editor's fields over with its name.
  const [round, setRound] = useState(0);
  const editor = useCustomMixEditor({ mix, template, onSaved, preview: !starting });
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const keyboard = useKeyboardInset(scroll);
  const backToStart = !mix && !template && !starting;
  // Back goes to the starting points from the editor of a new mix, as the bar's arrow does.
  useEffect(() => {
    if (!backToStart) return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      setStarting(true);
      return true;
    });
    return () => listener.remove();
  }, [backToStart]);
  const start = (id: MixTemplateId) => {
    editor.applyTemplate(id);
    setRound(count => count + 1);
    setStarting(false);
    scroll.current?.scrollTo({ y: 0, animated: false });
  };
  const label = mix ? 'Save' : 'Create';
  return <View style={[styles.page, { backgroundColor: colors.surface, paddingBottom: keyboard }]}>
    <CustomMixHeader title={mix ? 'Edit mix' : 'New mix'} icon={backToStart ? 'arrow.left' : 'xmark'} iconLabel={backToStart ? 'Back' : 'Close'}
      onClose={backToStart ? () => setStarting(true) : onClose}
      action={starting ? undefined : editor.saving ? <LoadingIndicator accessibilityLabel={`${label}, saving`} />
        : <Button variant="text" label={label} accessibilityHint={editor.blocker ?? undefined} disabled={Boolean(editor.blocker)} onPress={() => void editor.save()} style={styles.barAction} />} />
    {editor.failure ? <View style={[styles.problem, { backgroundColor: colors.errorContainer }]} accessibilityLiveRegion="polite">
      <Icon name="exclamationmark.circle" size={20} color={colors.onErrorContainer} />
      <Text variant="bodyMedium" color={colors.onErrorContainer} style={styles.flex}>{editor.failure}</Text>
    </View> : null}
    <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" style={styles.flex}
      contentContainerStyle={{ paddingBottom: bottom + 24 }}>
      {starting ? <StartPage onPick={start} /> : <EditPage key={round} editor={editor} />}
    </ScrollView>
  </View>;
}

/** The starting points as a list: a symbol, the name and one line each, From scratch on its own at the end. */
function StartPage({ onPick }: { onPick: (id: MixTemplateId) => void }) {
  const blank = mixTemplates.find(template => template.id === 'blank');
  const item = (id: MixTemplateId, name: string, description: string) => <ListItem key={id} headline={name} supporting={description} supportingLines={2}
    leading={{ icon: templateIcons[id] }} accessibilityLabel={`${name}, ${description}`} onPress={() => onPick(id)} />;
  return <>
    <SettingsSection title="Start from">
      {mixTemplates.filter(template => template !== blank).map(template => item(template.id, template.name, template.description))}
    </SettingsSection>
    {blank && <SettingsSection>{item(blank.id, blank.name, blank.description)}</SettingsSection>}
  </>;
}

/** The choices people make, then More options and the preview. */
function EditPage({ editor }: { editor: CustomMixEditor }) {
  const colors = useM3Colors();
  const { draft } = editor;
  const { schedule } = draft;
  const percents = sourcePercentages(draft.sources);
  const anchor = useRef<ComponentRef<typeof View>>(null);
  const [adding, setAdding] = useState(false);
  const [more, setMore] = useState(false);
  const otherZone = schedule.cadence !== 'manual' && schedule.timezone !== deviceTimeZone();
  return <>
    <View style={styles.name}>
      <TextField label="Name" value={draft.name} onChangeText={editor.setName} maxLength={CUSTOM_MIX_NAME_MAX_LENGTH} returnKeyType="done" />
    </View>

    <View style={styles.section}>
      <SectionHeader variant="list" title="Songs from" />
      <View style={styles.sources}>
        {draft.sources.map((source, index) => <SourceGroup key={source.key} source={source} percent={percents[index] ?? 0}
          blended={draft.sources.length > 1} editor={editor} />)}
        <MenuAnchor anchorRef={anchor}>
          <Button variant="tonal" icon="plus" label="Add source" disabled={!editor.canAddSource} onPress={() => setAdding(true)} style={styles.start} />
        </MenuAnchor>
        <DropdownMenu anchor={anchor} visible={adding} onDismiss={() => setAdding(false)}
          entries={MIX_SOURCE_KINDS.map(kind => ({ title: sourceLabel(kind), icon: sourceIcons[kind], onPress: () => editor.addSource(kind) }))} />
      </View>
    </View>

    <SettingsSection footer={otherZone ? `Times are in ${schedule.timezone.replace(/_/g, ' ')}.` : null}>
      <ChoiceItem headline="Songs" value={draft.trackCount} options={trackCountChoices} onChange={trackCount => editor.set({ trackCount })} />
      <ChoiceItem headline="Refresh" value={schedule.cadence} options={cadenceChoices} onChange={cadence => editor.setSchedule({ cadence })} />
      {schedule.cadence === 'weekly' && <SegmentRow label="On">
        <View style={styles.chips}>
          {weekOrder.map(day => <Chip key={day} label={WEEKDAY_SHORT[day]!} selected={schedule.daysOfWeek.includes(day)} onPress={() => editor.toggleWeekday(day)} />)}
        </View>
      </SegmentRow>}
      {schedule.cadence === 'monthly' && <ChoiceItem headline="On the" value={schedule.dayOfMonth} options={dayOfMonthChoices}
        onChange={dayOfMonth => editor.setSchedule({ dayOfMonth })} />}
      {schedule.cadence !== 'manual' && <ChoiceItem headline="At" value={schedule.hour} options={hourChoices} onChange={hour => editor.setSchedule({ hour })} />}
    </SettingsSection>

    <SettingsSection>
      <ListItem headline="More options" accessibilityLabel="More options" accessibilityHint={more ? 'Hides them' : 'Shows them'}
        trailing={<Icon name={more ? 'chevron.up' : 'chevron.down'} size={24} color={colors.onSurfaceVariant} />} onPress={() => setMore(!more)} />
    </SettingsSection>
    {more && <MoreOptions editor={editor} />}

    <Preview label={editor.preview.label} loading={editor.preview.loading} blocker={editor.blocker} tracks={editor.preview.tracks} />
  </>;
}

/**
 * One source as a group of its own: its name with its main choice (which opens the choices) and
 * Remove, its other choice or two, and with other sources beside it, how much of the mix it is.
 */
function SourceGroup({ source, percent, blended, editor }: { source: DraftSource; percent: number; blended: boolean; editor: CustomMixEditor }) {
  const colors = useM3Colors();
  const [choosing, setChoosing] = useState(false);
  const [main, ...rest] = sourceOptions(source);
  const label = sourceLabel(source.kind);
  const set = (patch: Partial<MixSource>) => editor.updateSource(source.key, patch);
  const value = main?.type === 'choice' ? choiceLabel(main.options, main.value) : '';
  return <>
    <ListGroup>
      <ListItem headline={label} supporting={value} leading={{ icon: sourceIcons[source.kind], color: colors.onSurfaceVariant }}
        accessibilityLabel={`${label}, ${value}`} accessibilityHint="Opens the choices" onPress={main ? () => setChoosing(true) : undefined}
        trailing={blended ? <IconButton icon="xmark" accessibilityLabel={`Remove ${label}`} onPress={() => editor.removeSource(source.key)} /> : undefined} />
      {rest.map(option => option.type === 'choice'
        ? <ChoiceItem key={option.id} headline={option.label} value={option.value} options={option.options} onChange={next => set(option.patch(next))} />
        : <SwitchItem key={option.id} headline={option.label} value={option.value} onChange={next => set(option.patch(next))} />)}
      {source.kind === 'trending' && source.scope === 'genre' && <SegmentRow label="Genre">
        <GenrePicker selected={source.genre ? [source.genre] : []} onToggle={genre => set({ genre: source.genre === genre ? null : genre })} />
      </SegmentRow>}
      {source.kind === 'seeds' && <SegmentRow><Seeds source={source} editor={editor} /></SegmentRow>}
      {blended && <SegmentRow>
        <View style={styles.share}>
          <Text variant="bodyMedium" color={colors.onSurfaceVariant}>Less</Text>
          <Slider value={source.weight} min={1} max={100} accessibilityLabel={`How much ${label}, ${percent}%`}
            onValueChange={weight => editor.setWeight(source.key, weight)} style={styles.flex} />
          <Text variant="bodyMedium" color={colors.onSurfaceVariant}>More</Text>
        </View>
      </SegmentRow>}
    </ListGroup>
    {main?.type === 'choice' && <ChoiceDialog visible={choosing} title={label} options={main.options} value={main.value}
      onChange={next => set(main.patch(next))} onDismiss={() => setChoosing(false)} />}
  </>;
}

/**
 * A tile of a segmented group that holds more than a list item can (a slider, chips): the same
 * `surfaceContainer` and corners as its neighbours, with an optional label over it.
 */
function SegmentRow({ label, children, segment }: { label?: string; children: ReactNode; segment?: Segment }) {
  const colors = useM3Colors();
  const corners = segment && {
    borderTopLeftRadius: segment.first ? list.segmentOuter : list.segmentInner,
    borderTopRightRadius: segment.first ? list.segmentOuter : list.segmentInner,
    borderBottomLeftRadius: segment.last ? list.segmentOuter : list.segmentInner,
    borderBottomRightRadius: segment.last ? list.segmentOuter : list.segmentInner,
  };
  return <View style={[styles.segment, { backgroundColor: colors.surfaceContainer }, corners]}>
    {label ? <Text variant="bodyLarge">{label}</Text> : null}
    {children}
  </View>;
}

/** A seeds source: what it starts from (input chips), a search to add more, and genres. */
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
    {picked.length > 0 && <View style={styles.chips}>
      {picked.map(seed => <SeedChip key={`${seed.kind}:${seed.id}`} kind={seed.kind} id={seed.id} known={editor.seedNames.get(seed.id)}
        onRemove={() => editor.removeSeed(source.key, seed.kind, seed.id)} />)}
    </View>}
    <TextField label="Find artists, albums or songs" value={query} onChangeText={setQuery} returnKeyType="search" />
    {search.loading && !search.results.length ? <LoadingIndicator /> : null}
    {search.results.length > 0 && <View style={[styles.results, { backgroundColor: colors.surfaceContainerHigh }]}>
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
    <Text variant="bodyMedium" color={colors.onSurfaceVariant}>Genres</Text>
    <GenrePicker selected={source.genres} onToggle={genre => (source.genres.includes(genre)
      ? editor.removeSeed(source.key, 'genres', genre) : editor.addSeed(source.key, 'genres', genre))} />
  </View>;
}

function SeedChip({ kind, id, known, onRemove }: { kind: SeedKind; id: string; known?: string; onRemove: () => void }) {
  const name = useSeedName(kind, id, known);
  return <Chip kind="input" selected label={name} icon={kind === 'artists' ? 'music.mic' : kind === 'albums' ? 'square.stack' : 'music.note'} onRemove={onRemove} />;
}

/** The server's genres as filter chips, most albums first, in a row that scrolls. */
function GenrePicker({ selected, onToggle }: { selected: readonly string[]; onToggle: (genre: string) => void }) {
  const genres = useGenres();
  const names = genres.data?.map(genre => genre.name) ?? [];
  // A genre kept from before that the server no longer lists stays, so it can be taken off.
  const shown = [...selected.filter(genre => !names.includes(genre)), ...names];
  if (!genres.data) return genres.isError ? null : <LoadingIndicator />;
  if (!shown.length) return null;
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.genreBleed} contentContainerStyle={styles.genreRow}>
    {shown.map(genre => <Chip key={genre} label={genre} selected={selected.includes(genre)} onPress={() => onToggle(genre)} />)}
  </ScrollView>;
}

/** Everything else the mix can do, in Settings sections: order and variety, filters, sound and taste. */
function MoreOptions({ editor }: { editor: CustomMixEditor }) {
  const { draft } = editor;
  const { filters } = draft;
  const set = editor.setFilters;
  const toggled = (list: readonly string[], value: string) => (list.includes(value) ? list.filter(item => item !== value) : [...list, value]);
  return <>
    <SettingsSection title="Songs">
      <ChoiceItem headline="Order" value={draft.order} options={orderChoices} onChange={order => editor.set({ order })} />
      <ChoiceItem headline="Songs per artist" value={draft.maxPerArtist} options={perArtistChoices} onChange={maxPerArtist => editor.set({ maxPerArtist })} />
      <ChoiceItem headline="Songs per album" value={draft.maxPerAlbum} options={perArtistChoices} onChange={maxPerAlbum => editor.set({ maxPerAlbum })} />
      <ChoiceItem headline="Skip songs from" value={draft.cooldownRuns} options={cooldownChoices} onChange={cooldownRuns => editor.set({ cooldownRuns })} />
    </SettingsSection>
    <SettingsSection title="Filters">
      <SegmentRow label="Only these genres">
        <GenrePicker selected={filters.includeGenres} onToggle={genre => set({ includeGenres: toggled(filters.includeGenres, genre) })} />
      </SegmentRow>
      <SegmentRow label="Leave out genres">
        <GenrePicker selected={filters.excludeGenres} onToggle={genre => set({ excludeGenres: toggled(filters.excludeGenres, genre) })} />
      </SegmentRow>
      <SegmentRow label="Years">
        <RangeFields low={filters.yearFrom} high={filters.yearTo} ends={['From', 'To']} digits={4} onChange={(yearFrom, yearTo) => set({ yearFrom, yearTo })} />
      </SegmentRow>
      <ChoiceItem headline="Songs" value={filters.availability} options={availabilityChoices} onChange={availability => set({ availability })} />
      <ChoiceItem headline="Not played in" value={closest(filters.notPlayedInDays ?? 0, notPlayedChoices)} options={notPlayedChoices}
        onChange={days => set({ notPlayedInDays: Number(days) || null })} />
      <SwitchItem headline="Liked songs only" value={filters.likedOnly} onChange={likedOnly => set({ likedOnly })} />
      <SwitchItem headline="Songs I haven’t played" value={filters.unplayedOnly} onChange={unplayedOnly => set({ unplayedOnly })} />
      <SwitchItem headline="Lossless only" value={filters.losslessOnly} onChange={losslessOnly => set({ losslessOnly })} />
      <SwitchItem headline="Leave out songs I skip" value={filters.excludeSkipped} onChange={excludeSkipped => set({ excludeSkipped })} />
    </SettingsSection>
    <SettingsSection title="Sound">
      <SegmentRow label="Tempo (BPM)">
        <RangeFields low={filters.bpmMin} high={filters.bpmMax} onChange={(bpmMin, bpmMax) => set({ bpmMin, bpmMax })} />
      </SegmentRow>
      <SegmentRow label="Energy (%)">
        <RangeFields low={filters.energyMin} high={filters.energyMax} percent onChange={(energyMin, energyMax) => set({ energyMin, energyMax })} />
      </SegmentRow>
      <SegmentRow label="Danceability (%)">
        <RangeFields low={filters.danceabilityMin} high={filters.danceabilityMax} percent
          onChange={(danceabilityMin, danceabilityMax) => set({ danceabilityMin, danceabilityMax })} />
      </SegmentRow>
    </SettingsSection>
    <SettingsSection>
      <SwitchItem headline="Keep out of my taste" supporting="Playing it won’t change your recommendations" value={draft.excludeFromTaste}
        onChange={excludeFromTaste => editor.set({ excludeFromTaste })} />
      {draft.schedule.cadence !== 'manual' && <SwitchItem headline="Pause refreshing" value={draft.schedule.paused}
        onChange={paused => editor.setSchedule({ paused })} />}
    </SettingsSection>
  </>;
}

/** The lowest and highest of a range side by side, either empty for no limit: the field keeps what is typed while the draft holds the number. */
function RangeFields({ low, high, ends = minMax, digits = 3, percent, onChange }: {
  low: number | null | undefined; high: number | null | undefined; ends?: readonly [string, string]; digits?: number; percent?: boolean;
  onChange: (low: number | null, high: number | null) => void;
}) {
  const show = (value: number | null | undefined) => (percent ? percentText(value) : value == null ? '' : String(value));
  const read = (text: string) => (percent ? fromPercent(text) : parseWhole(text));
  const [texts, setTexts] = useState(() => [show(low), show(high)] as const);
  return <View style={styles.pair}>
    <View style={styles.flex}>
      <TextField label={ends[0]} value={texts[0]} keyboardType="number-pad" maxLength={digits} returnKeyType="done"
        onChangeText={next => { setTexts([next, texts[1]]); onChange(read(next), high ?? null); }} />
    </View>
    <View style={styles.flex}>
      <TextField label={ends[1]} value={texts[1]} keyboardType="number-pad" maxLength={digits} returnKeyType="done"
        onChangeText={next => { setTexts([texts[0], next]); onChange(low ?? null, read(next)); }} />
    </View>
  </View>;
}

/** What the mix finds now (or why it can't yet), then its first songs. */
function Preview({ label, loading, blocker, tracks }: { label: string; loading: boolean; blocker: string | null; tracks: readonly TrackSummary[] }) {
  const colors = useM3Colors();
  return <View style={styles.section}>
    <SectionHeader variant="list" title="Preview" />
    <View style={styles.previewLine} accessible accessibilityLiveRegion="polite">
      <Text variant="bodyMedium" color={colors.onSurfaceVariant} style={styles.flex}>{label}</Text>
      {loading ? <LoadingIndicator /> : null}
    </View>
    {blocker && blocker !== label ? <Note>{blocker}</Note> : null}
    {tracks.slice(0, 5).map(track => <ListItem key={track.id} headline={track.title} supporting={track.artistCredit}
      leading={{ artwork: track.album?.artwork, size: 40 }} style={styles.track} />)}
  </View>;
}

const minMax = ['Min', 'Max'] as const;

const styles = StyleSheet.create({
  page: { flex: 1 },
  flex: { flex: 1 },
  start: { alignSelf: 'flex-start' },
  barAction: { alignSelf: 'center' },
  problem: { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: gutter, marginBottom: 8, paddingHorizontal: 16, paddingVertical: 12, borderRadius: shape.medium },
  name: { paddingHorizontal: gutter, paddingTop: 8, paddingBottom: 8 },
  section: { paddingBottom: 8 },
  sources: { marginHorizontal: gutter, gap: 12 },
  segment: { paddingHorizontal: list.padding, paddingVertical: 12, gap: 8 },
  share: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  seeds: { gap: 12 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  genreBleed: { marginHorizontal: -list.padding },
  genreRow: { paddingHorizontal: list.padding, gap: 8 },
  results: { borderRadius: shape.large, overflow: 'hidden' },
  pair: { flexDirection: 'row', gap: 8 },
  previewLine: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: gutter + 16, minHeight: 40 },
  track: { paddingHorizontal: gutter },
});
