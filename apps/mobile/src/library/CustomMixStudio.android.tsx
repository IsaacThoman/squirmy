import { formatTotalDuration, MIX_SOURCE_KINDS, sourcePercentages, type MixTemplateId } from '@squirmy/client-core';
import { CUSTOM_MIX_NAME_MAX_LENGTH, type Artwork, type MixSource, type TrackSummary } from '@squirmy/contracts';
import { useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { PanResponder, ScrollView, StyleSheet, useWindowDimensions, View, type AccessibilityActionEvent } from 'react-native';
import { ChoiceItem, Note, SettingsSection, SwitchItem } from '../account/SettingsList';
import { useGenres } from '../data/queries';
import {
  Button, Card, ChoiceDialog, Chip, ConnectedButtonGroup, DropdownMenu, IconButton, ListGroup, ListItem, LoadingIndicator, MenuAnchor, SectionHeader,
  Text, TextField, Touchable, gutter, haptics, list, shape, useM3Colors,
} from '../material';
import { Cover, Icon } from '../ui';
import {
  activeMixVibes, availabilityChoices, blueprintMadeCover, choiceLabel, closest, cooldownChoices, dayOfMonthChoices, deviceTimeZone,
  discoveryBalanceChoices, discoveryBalanceOf, hourChoices, isSeedSimpleSources, MIX_ERA_DECADES, MIX_VIBE_OPTIONS, mixTemplates, notPlayedChoices,
  orderChoices, perArtistChoices, previewArtistCount, previewMadeCover, recipeProblem, selectedEraDecades, sourceIcons, sourceLabel,
  sourceOptions, studioDockSummaries, templateCaption, trackCountChoices, weekdayNames, weekOrder,
  type DraftSource, type SeedKind, type SeedsSource, type StarterSeed, type StudioDockId,
} from './customMix';
import { MadeCover } from './MadeCover';
import { useMixStarterData, useSeedName, useSeedSearch, type CustomMixEditor, type SeedResult, type StarterArtist } from './useCustomMixEditor';

/**
 * Android's custom mix studio, in Material 3 Expressive: the views of the full-screen dialog
 * (`CustomMixForm` in `CustomMixScreen.tsx`) holds in a stack. A new mix starts on the start
 * canvas (seeds or a blueprint), then the studio (its cover, name, sources, vibe and a dock of
 * what else it does), with Sound & filters, Refresh & order and the full preview each a step
 * deeper. Android only: never imported by an `.ios` file.
 */

export type StudioStep = 'start' | 'studio' | 'sound' | 'schedule' | 'preview';

/** Where the dialog opens: the start canvas for a new mix, the studio for one being edited or made from a named blueprint. */
export function initialSteps(editing: boolean, template: boolean): StudioStep[] {
  return editing || template ? ['studio'] : ['start'];
}

/** The dialog's title on each step. */
export function stepTitle(step: StudioStep, editing: boolean): string {
  switch (step) {
    case 'sound': return 'Sound & filters';
    case 'schedule': return 'Refresh & order';
    case 'preview': return 'Preview mix';
    default: return editing ? 'Edit mix' : 'New mix';
  }
}

/** The step a dock tile opens. */
export function dockStep(id: StudioDockId): StudioStep {
  return id === 'schedule' || id === 'order' ? 'schedule' : 'sound';
}

/** The start canvas's main action: "Build mix with 2 artists" when only artists are picked, else "Build mix". */
export function buildLabel(seeds: readonly Pick<StarterSeed, 'kind'>[]): string {
  if (!seeds.length || seeds.some(seed => seed.kind !== 'artists')) return 'Build mix';
  return `Build mix with ${seeds.length} ${seeds.length === 1 ? 'artist' : 'artists'}`;
}

/** Whether the blueprints lead the start canvas: with fewer than four artists to spark from, they come first. */
export function blueprintsFirst(artistCount: number): boolean {
  return artistCount < 4;
}

/** Adds or removes a picked seed; at most ten of a kind, as a seeds source takes. */
export function togglePick(picked: readonly StarterSeed[], seed: StarterSeed): StarterSeed[] {
  if (picked.some(item => item.kind === seed.kind && item.id === seed.id)) return picked.filter(item => !(item.kind === seed.kind && item.id === seed.id));
  if (picked.filter(item => item.kind === seed.kind).length >= 10) return [...picked];
  return [...picked, seed];
}

/** The value at `x` along a track `width` wide, from `min` to `max` in whole `step`s. */
export function rangeValueAt(x: number, width: number, min: number, max: number, step = 1): number {
  if (width <= 0) return min;
  const ratio = Math.min(1, Math.max(0, x / width));
  const stepped = Math.round((ratio * (max - min)) / step) * step + min;
  return Math.min(max, Math.max(min, stepped));
}

/** Moves one end of a range to `value` without crossing the other end. */
export function moveRangeEnd(range: readonly [number, number], end: 0 | 1, value: number): [number, number] {
  return end === 0 ? [Math.min(value, range[1]), range[1]] : [range[0], Math.max(value, range[0])];
}

/** A range as the filters hold it: an end at the track's own end is no limit (null). */
export function rangeLimits(range: readonly [number, number], min: number, max: number): [number | null, number | null] {
  return [range[0] <= min ? null : range[0], range[1] >= max ? null : range[1]];
}

/** Where each divider of the blend bar sits, in dp from the bar's start, for the sources' percentages. */
export function dividerOffsets(percents: readonly number[], width: number): number[] {
  const total = percents.reduce((sum, percent) => sum + percent, 0) || 1;
  const offsets: number[] = [];
  let run = 0;
  for (const percent of percents.slice(0, -1)) {
    run += percent;
    offsets.push((run / total) * width);
  }
  return offsets;
}

const seedIcon = (kind: SeedKind) => (kind === 'artists' ? 'music.mic' : kind === 'albums' ? 'square.stack' : 'music.note');

// ---------------------------------------------------------------------------
// Start canvas
// ---------------------------------------------------------------------------

/**
 * Where a new mix starts: a search for seeds, the artists people play as bubbles to pick, and
 * blueprints (the templates, each as the made cover it would wear) with From scratch. The picks
 * live in the dialog, which pins Build mix under the page once there are any.
 */
export function StartCanvas({ picked, onToggle, onTemplate }: {
  picked: readonly StarterSeed[]; onToggle: (seed: StarterSeed) => void; onTemplate: (id: MixTemplateId) => void;
}) {
  const [query, setQuery] = useState('');
  const search = useSeedSearch(query);
  const starter = useMixStarterData();
  const isPicked = (kind: SeedKind, id: string) => picked.some(seed => seed.kind === kind && seed.id === id);
  const full = (kind: SeedKind) => picked.filter(seed => seed.kind === kind).length >= 10;
  const bubbles = starter.artists.slice(0, 8);
  // Picks the bubbles don't show (from the search) are input chips, so each pick shows once.
  const extra = picked.filter(seed => !(seed.kind === 'artists' && bubbles.some(artist => artist.id === seed.id)));
  const sparse = blueprintsFirst(bubbles.length);
  const spark = bubbles.length > 0 ? <View key="spark">
    <SectionHeader title="Spark from your library" style={styles.heading} />
    <View style={styles.bubbles}>
      {bubbles.map(artist => <ArtistBubble key={artist.id} artist={artist} selected={isPicked('artists', artist.id)}
        disabled={!isPicked('artists', artist.id) && full('artists')}
        onPress={() => onToggle({ kind: 'artists', id: artist.id, name: artist.name, artwork: artist.artwork })} />)}
    </View>
  </View> : starter.loading ? <View key="spark" style={styles.loading}><LoadingIndicator /></View> : null;
  const blueprints = <Blueprints key="blueprints" covers={starter.covers} grid={sparse} onPick={onTemplate} />;
  return <View style={styles.startPage}>
    <View style={styles.padded}>
      <TextField label="Find artists, albums or songs" leadingIcon="magnifyingglass" value={query} onChangeText={setQuery} returnKeyType="search"
        autoCorrect={false} />
    </View>
    {search.loading && !search.results.length ? <View style={styles.loading}><LoadingIndicator size={36} /></View> : null}
    {search.results.length > 0 && <SeedResults results={search.results} isAdded={result => isPicked(result.kind, result.id)}
      isFull={result => full(result.kind)}
      onPress={result => onToggle({ kind: result.kind, id: result.id, name: result.title, artwork: result.artwork ?? null })} />}
    {extra.length > 0 && <View style={[styles.chips, styles.padded]}>
      {extra.map(seed => <Chip key={`${seed.kind}:${seed.id}`} kind="input" selected label={seed.name} icon={seedIcon(seed.kind)}
        onRemove={() => onToggle(seed)} />)}
    </View>}
    {sparse ? [blueprints, spark] : [spark, blueprints]}
    <View style={styles.padded}>
      <Button variant="outlined" icon="plus" label="From scratch" onPress={() => onTemplate('blank')} style={styles.start}
        accessibilityHint="Starts with no sources" />
    </View>
  </View>;
}

/** An artist to start from: their round picture, a ring and a check in `primary` once picked, their name under it. */
function ArtistBubble({ artist, selected, disabled, onPress }: { artist: StarterArtist; selected: boolean; disabled: boolean; onPress: () => void }) {
  const colors = useM3Colors();
  return <View style={styles.bubbleCell}>
    <Touchable radius={shape.small} contentColor={colors.onSurface} disabled={disabled}
      onPress={() => {
        if (selected) haptics.toggleOff();
        else haptics.toggleOn();
        onPress();
      }}
      accessibilityRole="togglebutton" accessibilityLabel={artist.name} accessibilityState={{ checked: selected, disabled }}
      contentStyle={styles.bubbleContent}>
      <View style={[styles.ring, { borderColor: selected ? colors.primary : 'transparent' }]}>
        <Cover artwork={artist.artwork} size={60} radius={30} icon="music.mic" />
      </View>
      {selected ? <View style={[styles.badge, { backgroundColor: colors.primary, borderColor: colors.surface }]}>
        <Icon name="checkmark" size={14} color={colors.onPrimary} />
      </View> : null}
      <Text variant="labelMedium" color={selected ? colors.onSurface : colors.onSurfaceVariant} numberOfLines={2} style={styles.bubbleName}>{artist.name}</Text>
    </Touchable>
  </View>;
}

/** The blueprints as made covers: a rail that scrolls, or a two-column grid when they lead the page. */
function Blueprints({ covers, grid, onPick }: { covers: readonly Artwork[]; grid: boolean; onPick: (id: MixTemplateId) => void }) {
  const { width } = useWindowDimensions();
  const templates = mixTemplates.filter(template => template.id !== 'blank');
  const size = grid ? Math.floor((width - gutter * 2 - 12) / 2) : 136;
  const cards = templates.map((template, index) => <BlueprintCard key={template.id} size={size} name={template.name} description={template.description}
    caption={templateCaption(template)} made={blueprintMadeCover(template, covers, index)} onPress={() => onPick(template.id)} />);
  return <View>
    <SectionHeader title={grid ? 'Start from a blueprint' : 'Or start from a blueprint'} style={styles.heading} />
    {grid
      ? <View style={[styles.grid, styles.padded]}>{cards}</View>
      : <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rail}>{cards}</ScrollView>}
  </View>;
}

function BlueprintCard({ size, name, description, caption, made, onPress }: {
  size: number; name: string; description: string; caption: string; made: ReturnType<typeof blueprintMadeCover>; onPress: () => void;
}) {
  const colors = useM3Colors();
  return <Touchable radius={shape.large} pressedRadius={shape.medium} contentColor={colors.onSurface} onPress={onPress}
    accessibilityLabel={`${name}, ${description}`} style={{ width: size }} contentStyle={styles.blueprint}>
    <MadeCover made={made} size={size} radius={shape.large} />
    <Text variant="bodySmall" color={colors.onSurfaceVariant} numberOfLines={1}>{caption}</Text>
  </Touchable>;
}

/** Seeds found by a search, each added or taken off with a tap. */
function SeedResults({ results, isAdded, isFull, onPress }: {
  results: readonly SeedResult[]; isAdded: (result: SeedResult) => boolean; isFull: (result: SeedResult) => boolean; onPress: (result: SeedResult) => void;
}) {
  const colors = useM3Colors();
  return <View style={[styles.results, { backgroundColor: colors.surfaceContainerHigh }]}>
    {results.map(result => {
      const added = isAdded(result);
      return <ListItem key={`${result.kind}:${result.id}`} headline={result.title} supporting={result.subtitle}
        leading={{ artwork: result.artwork, size: 40, round: result.kind === 'artists', placeholderIcon: seedIcon(result.kind) }}
        trailing={<Icon name={added ? 'checkmark' : 'plus'} size={24} color={added ? colors.primary : colors.onSurfaceVariant} />}
        selected={added} disabled={!added && isFull(result)}
        accessibilityLabel={`${result.title}, ${result.subtitle}`} accessibilityHint={added ? 'Takes it off' : 'Adds it'}
        onPress={() => {
          haptics.segmentTick();
          onPress(result);
        }} />;
    })}
  </View>;
}

// ---------------------------------------------------------------------------
// Studio
// ---------------------------------------------------------------------------

/** The live cover studio: the mix's cover and name, where its songs come from, its vibe, a dock of the rest, and its first songs. */
export function StudioView({ editor, onOpen }: { editor: CustomMixEditor; onOpen: (step: StudioStep) => void }) {
  const colors = useM3Colors();
  const { draft, preview } = editor;
  const vibes = activeMixVibes(draft);
  const tiles = studioDockSummaries(draft);
  return <View style={styles.studio}>
    <View style={styles.padded}>
      <Card variant="elevated" contentStyle={styles.hero}>
        <MadeCover made={previewMadeCover(draft.name, preview.tracks, 'New mix')} size={80} radius={shape.medium} />
        <View style={styles.heroText}>
          <TextField label="Name" value={draft.name} onChangeText={editor.setName} maxLength={CUSTOM_MIX_NAME_MAX_LENGTH} returnKeyType="done" />
          <View style={styles.heroLine} accessible accessibilityLiveRegion="polite">
            <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={2} style={styles.flex}>{preview.label}</Text>
            {preview.loading ? <LoadingIndicator size={24} /> : null}
          </View>
          <Button variant="tonal" size="xs" icon="list.bullet" label="Preview" onPress={() => onOpen('preview')} style={styles.start} />
        </View>
      </Card>
    </View>

    <SourceCard editor={editor} />

    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRail} accessibilityLabel="Vibe">
      {MIX_VIBE_OPTIONS.map(vibe => <Chip key={vibe.id} label={vibe.label} selected={vibes[vibe.id]} onPress={() => editor.toggleVibe(vibe.id)} />)}
    </ScrollView>

    <View style={[styles.dock, styles.padded]}>
      {tiles.map(tile => <DockTile key={tile.id} id={tile.id} title={tile.title} value={tile.value} badge={tile.badge} active={tile.active}
        onPress={() => onOpen(dockStep(tile.id))} />)}
    </View>

    <LivePreview editor={editor} onSeeAll={() => onOpen('preview')} />
  </View>;
}

const dockIcons: Record<StudioDockId, string> = {
  schedule: 'calendar', order: 'arrow.up.arrow.down', sound: 'waveform', filters: 'line.3.horizontal.decrease',
};

/** A tile of the dock: what it sets, its value and a short note, tonal (`secondaryContainer`) while it changes the mix. */
function DockTile({ id, title, value, badge, active, onPress }: {
  id: StudioDockId; title: string; value: string; badge: string; active: boolean; onPress: () => void;
}) {
  const colors = useM3Colors();
  const content = active ? colors.onSecondaryContainer : colors.onSurface;
  const quiet = active ? colors.onSecondaryContainer : colors.onSurfaceVariant;
  return <Touchable radius={shape.large} pressedRadius={shape.medium} contentColor={content}
    containerColor={active ? colors.secondaryContainer : colors.surfaceContainer} onPress={onPress}
    accessibilityLabel={`${title}, ${value}, ${badge}`} accessibilityHint={`Opens ${dockStep(id) === 'schedule' ? 'Refresh & order' : 'Sound & filters'}`}
    style={styles.tile} contentStyle={styles.tileContent}>
    <View style={styles.tileHead}>
      <Icon name={dockIcons[id]} size={20} color={quiet} filled={active} />
      <Text variant="labelLarge" color={quiet} numberOfLines={1} style={styles.flex}>{title}</Text>
    </View>
    <Text variant="titleMediumEmphasized" color={content} numberOfLines={1}>{value}</Text>
    <Text variant="bodySmall" color={quiet} numberOfLines={1}>{badge}</Text>
  </Touchable>;
}

/**
 * Where the songs come from. A mix of seeds (alone, or with Discover or your library) shows its
 * seeds and how far it reaches; anything richer, or Edit blend, shows every source and the bar
 * that shares the mix between them.
 */
function SourceCard({ editor }: { editor: CustomMixEditor }) {
  const colors = useM3Colors();
  const { sources } = editor.draft;
  const simple = isSeedSimpleSources(sources);
  const [blend, setBlend] = useState(!simple);
  const seeds = sources[0]?.kind === 'seeds' ? sources[0] as SeedsSource & { key: string } : null;
  if (simple && !blend && seeds) {
    return <View style={styles.padded}>
      <SectionHeader variant="list" title="Songs from" style={styles.flush} />
      <View style={[styles.sourceCard, { backgroundColor: colors.surfaceContainer }]}>
        <SeedPicker source={seeds} editor={editor} compact />
        <Text variant="labelLarge" color={colors.onSurfaceVariant}>Discovery balance</Text>
        <ConnectedButtonGroup fill size="s" accessibilityLabel="Discovery balance" value={discoveryBalanceOf(sources)}
          options={discoveryBalanceChoices.map(choice => ({ key: choice.value, label: choice.label }))} onChange={editor.setDiscoveryBalance} />
        <Button variant="text" icon="slider.horizontal.3" label="Edit blend" onPress={() => setBlend(true)} style={styles.start} />
      </View>
    </View>;
  }
  return <BlendSources editor={editor} onSimple={simple ? () => setBlend(false) : undefined} />;
}

/** Every source as a group of its own under the bar that shares the mix between them, and Add source. */
function BlendSources({ editor, onSimple }: { editor: CustomMixEditor; onSimple?: () => void }) {
  const { sources } = editor.draft;
  const percents = sourcePercentages(sources);
  const anchor = useRef<ComponentRef<typeof View>>(null);
  const [adding, setAdding] = useState(false);
  const blended = sources.length > 1;
  return <View style={styles.padded}>
    <SectionHeader variant="list" title="Songs from" style={styles.flush} />
    <View style={styles.sources}>
      {blended && <BlendBar labels={sources.map(source => sourceLabel(source.kind))} percents={percents} onAdjust={editor.adjustBlendDivider} />}
      {sources.map((source, index) => <SourceGroup key={source.key} source={source} percent={percents[index] ?? 0}
        blended={blended} editor={editor} />)}
      <View style={styles.actions}>
        <MenuAnchor anchorRef={anchor}>
          <Button variant="tonal" icon="plus" label="Add source" disabled={!editor.canAddSource} onPress={() => setAdding(true)} />
        </MenuAnchor>
        {onSimple ? <Button variant="text" label="Simple view" onPress={onSimple} /> : null}
      </View>
      <DropdownMenu anchor={anchor} visible={adding} onDismiss={() => setAdding(false)}
        entries={MIX_SOURCE_KINDS.map(kind => ({ title: sourceLabel(kind), icon: sourceIcons[kind], onPress: () => editor.addSource(kind) }))} />
    </View>
  </View>;
}

/** Tonal fills drawn from the screen's single Material 3 colour scheme (never a fixed rainbow). */
const schemeSegments = (colors: ReturnType<typeof useM3Colors>) => [
  colors.primary,
  colors.secondary,
  colors.primaryContainer,
  colors.secondaryContainer,
  colors.tertiary,
  colors.outline,
] as const;

/**
 * The share of each source as one bar of rounded segments: dragging a divider moves share between
 * the two sources beside it (`adjustBlendDivider`), and TalkBack adjusts each divider in steps of 5%.
 */
function BlendBar({ labels, percents, onAdjust }: { labels: readonly string[]; percents: readonly number[]; onAdjust: (divider: number, delta: number) => void }) {
  const colors = useM3Colors();
  const fills = schemeSegments(colors);
  const [width, setWidth] = useState(0);
  const offsets = dividerOffsets(percents, width);
  return <View style={styles.bar} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    <View style={styles.segments} importantForAccessibility="no-hide-descendants">
      {percents.map((percent, index) => <View key={index} style={[styles.segmentFill, { flex: Math.max(percent, 1), backgroundColor: fills[index % fills.length] }]} />)}
    </View>
    {width > 0 && offsets.map((offset, index) => <BlendDivider key={index} index={index} offset={offset} width={width}
      before={`${labels[index]} ${percents[index]}%`} after={`${labels[index + 1]} ${percents[index + 1]}%`}
      handle={colors.onSurface} ground={colors.surface} onAdjust={onAdjust} />)}
  </View>;
}

function BlendDivider({ index, offset, width, before, after, handle, ground, onAdjust }: {
  index: number; offset: number; width: number; before: string; after: string; handle: string; ground: string; onAdjust: (divider: number, delta: number) => void;
}) {
  const latest = useRef({ width, onAdjust, applied: 0 });
  latest.current.width = width;
  latest.current.onAdjust = onAdjust;
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      latest.current.applied = 0;
      haptics.gestureStart();
    },
    onPanResponderMove: (_, gesture) => {
      const { width: span, applied } = latest.current;
      if (span <= 0) return;
      const total = Math.round((gesture.dx / span) * 100);
      if (total === applied) return;
      latest.current.applied = total;
      latest.current.onAdjust(index, total - applied);
      haptics.frequentTick();
    },
    onPanResponderRelease: () => haptics.gestureEnd(),
    onPanResponderTerminate: () => haptics.gestureEnd(),
  }), [index]);
  const step = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === 'increment') onAdjust(index, 5);
    else if (event.nativeEvent.actionName === 'decrement') onAdjust(index, -5);
  };
  return <View {...responder.panHandlers} style={[styles.divider, { left: offset - 24 }]}
    accessible accessibilityRole="adjustable" accessibilityLabel={`Share between ${before.replace(/ \d+%$/, '')} and ${after.replace(/ \d+%$/, '')}`}
    accessibilityValue={{ text: `${before}, ${after}` }}
    accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]} onAccessibilityAction={step}>
    <View style={[styles.dividerHandle, { backgroundColor: handle, borderColor: ground }]} />
  </View>;
}

/**
 * One source as a group of its own: its name, share and main choice (which opens the choices),
 * Remove when there are others, then its other choices, and a seeds source's picks or a trending
 * source's genre.
 */
function SourceGroup({ source, percent, blended, editor }: {
  source: DraftSource; percent: number; blended: boolean; editor: CustomMixEditor;
}) {
  const colors = useM3Colors();
  const [choosing, setChoosing] = useState(false);
  const [main, ...rest] = sourceOptions(source);
  const label = sourceLabel(source.kind);
  const set = (patch: Partial<MixSource>) => editor.updateSource(source.key, patch);
  const value = main?.type === 'choice' ? choiceLabel(main.options, main.value) : '';
  const supporting = blended ? `${percent}% · ${value}` : value;
  return <>
    <ListGroup>
      <ListItem headline={label} supporting={supporting}
        leading={{ icon: sourceIcons[source.kind], color: colors.onSurfaceVariant }}
        accessibilityLabel={`${label}, ${supporting}`} accessibilityHint="Opens the choices" onPress={main ? () => setChoosing(true) : undefined}
        trailing={blended ? <IconButton icon="xmark" accessibilityLabel={`Remove ${label}`} onPress={() => editor.removeSource(source.key)} /> : undefined} />
      {rest.map(option => option.type === 'choice'
        ? <ChoiceItem key={option.id} headline={option.label} value={option.value} options={option.options} onChange={next => set(option.patch(next))} />
        : <SwitchItem key={option.id} headline={option.label} value={option.value} onChange={next => set(option.patch(next))} />)}
      {source.kind === 'trending' && source.scope === 'genre' && <SegmentRow label="Genre">
        <GenrePicker selected={source.genre ? [source.genre] : []} onToggle={genre => set({ genre: source.genre === genre ? null : genre })} />
      </SegmentRow>}
      {source.kind === 'seeds' && <SegmentRow><SeedPicker source={source} editor={editor} /></SegmentRow>}
    </ListGroup>
    {main?.type === 'choice' && <ChoiceDialog visible={choosing} title={label} options={main.options} value={main.value}
      onChange={next => set(main.patch(next))} onDismiss={() => setChoosing(false)} />}
  </>;
}

type Segment = { first: boolean; last: boolean };

/**
 * A tile of a segmented group that holds more than a list item can (a slider, chips): the same
 * `surfaceContainer` and corners as its neighbours, with an optional label over it.
 */
export function SegmentRow({ label, value, children, segment }: { label?: string; value?: string; children: ReactNode; segment?: Segment }) {
  const colors = useM3Colors();
  const corners = segment && {
    borderTopLeftRadius: segment.first ? list.segmentOuter : list.segmentInner,
    borderTopRightRadius: segment.first ? list.segmentOuter : list.segmentInner,
    borderBottomLeftRadius: segment.last ? list.segmentOuter : list.segmentInner,
    borderBottomRightRadius: segment.last ? list.segmentOuter : list.segmentInner,
  };
  return <View style={[styles.segment, { backgroundColor: colors.surfaceContainer }, corners]}>
    {label ? <View style={styles.segmentHead}>
      <Text variant="bodyLarge" style={styles.flex}>{label}</Text>
      {value ? <Text variant="bodyMedium" color={colors.onSurfaceVariant}>{value}</Text> : null}
    </View> : null}
    {children}
  </View>;
}

/**
 * A seeds source's picks as input chips, and a search to add more. `compact` (the studio's seed
 * view): the search opens from an Add chip; otherwise it shows, with the genres under it.
 */
function SeedPicker({ source, editor, compact = false }: { source: SeedsSource & { key: string }; editor: CustomMixEditor; compact?: boolean }) {
  const colors = useM3Colors();
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(!compact);
  const search = useSeedSearch(searching ? query : '');
  const picked: { kind: SeedKind; id: string }[] = [
    ...source.artists.map(id => ({ kind: 'artists' as const, id })),
    ...source.albums.map(id => ({ kind: 'albums' as const, id })),
    ...source.tracks.map(id => ({ kind: 'tracks' as const, id })),
  ];
  return <View style={styles.seeds}>
    {picked.length > 0 || compact ? <View style={styles.chips}>
      {picked.map(seed => <SeedChip key={`${seed.kind}:${seed.id}`} kind={seed.kind} id={seed.id} known={editor.seedNames.get(seed.id)}
        onRemove={() => editor.removeSeed(source.key, seed.kind, seed.id)} />)}
      {compact && source.genres.map(genre => <Chip key={`genre:${genre}`} kind="input" selected label={genre} icon="guitars"
        onRemove={() => editor.removeSeed(source.key, 'genres', genre)} />)}
      {compact && !searching ? <Chip kind="assist" icon="plus" label="Add" accessibilityLabel="Add artists, albums or songs" onPress={() => setSearching(true)} /> : null}
    </View> : null}
    {searching ? <TextField label="Find artists, albums or songs" leadingIcon="magnifyingglass" value={query} onChangeText={setQuery} returnKeyType="search"
      autoFocus={compact} autoCorrect={false}
      trailing={compact ? { icon: 'xmark', accessibilityLabel: 'Close search', onPress: () => { setQuery(''); setSearching(false); } } : undefined} /> : null}
    {search.loading && !search.results.length ? <LoadingIndicator size={36} /> : null}
    {search.results.length > 0 && <SeedResults results={search.results} isAdded={result => source[result.kind].includes(result.id)}
      isFull={result => source[result.kind].length >= 10}
      onPress={result => {
        if (source[result.kind].includes(result.id)) editor.removeSeed(source.key, result.kind, result.id);
        else editor.addSeed(source.key, result.kind, result.id, result.title, result.artwork ?? null);
        setQuery('');
      }} />}
    {!compact && <>
      <Text variant="bodyMedium" color={colors.onSurfaceVariant}>Genres</Text>
      <GenrePicker selected={source.genres} onToggle={genre => (source.genres.includes(genre)
        ? editor.removeSeed(source.key, 'genres', genre) : editor.addSeed(source.key, 'genres', genre))} />
    </>}
  </View>;
}

function SeedChip({ kind, id, known, onRemove }: { kind: SeedKind; id: string; known?: string; onRemove: () => void }) {
  const name = useSeedName(kind, id, known);
  return <Chip kind="input" selected label={name} icon={seedIcon(kind)} onRemove={onRemove} />;
}

/** The server's genres as filter chips, most albums first, in a row that scrolls. */
function GenrePicker({ selected, onToggle }: { selected: readonly string[]; onToggle: (genre: string) => void }) {
  const genres = useGenres();
  const names = genres.data?.map(genre => genre.name) ?? [];
  // A genre kept from before that the server no longer lists stays, so it can be taken off.
  const shown = [...selected.filter(genre => !names.includes(genre)), ...names];
  if (!genres.data) return genres.isError ? null : <LoadingIndicator size={36} />;
  if (!shown.length) return null;
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.genreBleed} contentContainerStyle={styles.genreRow}>
    {shown.map(genre => <Chip key={genre} label={genre} selected={selected.includes(genre)} onPress={() => onToggle(genre)} />)}
  </ScrollView>;
}

/** The first songs the mix finds, or why it finds none, with the way to all of them. */
function LivePreview({ editor, onSeeAll }: { editor: CustomMixEditor; onSeeAll: () => void }) {
  const colors = useM3Colors();
  const { preview, blocker } = editor;
  return <View>
    <SectionHeader variant="list" title="Preview" />
    {preview.loading && !preview.tracks.length ? <View style={styles.loading}><LoadingIndicator /></View> : null}
    {blocker && blocker !== preview.label ? <Note>{blocker}</Note> : null}
    {!preview.tracks.length && !preview.loading ? <Text variant="bodyMedium" color={colors.onSurfaceVariant} style={styles.previewNote}>{preview.label}</Text> : null}
    <TrackRows tracks={preview.tracks.slice(0, 4)} />
    {preview.tracks.length > 0 && <View style={styles.padded}>
      <Button variant="text" label={`See all ${preview.trackCount || preview.tracks.length}`} onPress={onSeeAll} style={styles.start} />
    </View>}
  </View>;
}

function TrackRows({ tracks }: { tracks: readonly TrackSummary[] }) {
  return <>
    {tracks.map(track => <ListItem key={track.id} headline={track.title} supporting={track.artistCredit}
      leading={{ artwork: track.album?.artwork, size: 40 }} style={styles.track} />)}
  </>;
}

// ---------------------------------------------------------------------------
// Sound & filters
// ---------------------------------------------------------------------------

/** How the songs sound (energy, tempo, danceability on range sliders), their era and genres, and the filters. */
export function SoundView({ editor }: { editor: CustomMixEditor }) {
  const { draft } = editor;
  const { filters } = draft;
  const set = editor.setFilters;
  const eras = selectedEraDecades(filters);
  const toggled = (items: readonly string[], value: string) => (items.includes(value) ? items.filter(item => item !== value) : [...items, value]);
  const percent = (value: number | null | undefined) => (value == null ? null : Math.round(value * 100));
  const fraction = (value: number | null) => (value == null ? null : value / 100);
  return <>
    <SettingsSection title="Sound">
      <RangeSlider label="Energy" min={0} max={100} low={percent(filters.energyMin)} high={percent(filters.energyMax)} format={value => `${value}%`}
        onChange={(low, high) => set({ energyMin: fraction(low), energyMax: fraction(high) })} />
      <RangeSlider label="Tempo" min={30} max={260} low={filters.bpmMin ?? null} high={filters.bpmMax ?? null} format={value => `${value} BPM`}
        onChange={(bpmMin, bpmMax) => set({ bpmMin, bpmMax })} />
      <RangeSlider label="Danceability" min={0} max={100} low={percent(filters.danceabilityMin)} high={percent(filters.danceabilityMax)}
        format={value => `${value}%`} onChange={(low, high) => set({ danceabilityMin: fraction(low), danceabilityMax: fraction(high) })} />
    </SettingsSection>
    <SettingsSection title="Era">
      <SegmentRow>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.genreBleed} contentContainerStyle={styles.genreRow}>
          {MIX_ERA_DECADES.map(decade => <Chip key={decade.id} label={decade.label} selected={eras.includes(decade.id)}
            accessibilityLabel={`${decade.from}s`} onPress={() => editor.toggleDecade(decade.id)} />)}
        </ScrollView>
      </SegmentRow>
    </SettingsSection>
    <SettingsSection title="Genres">
      <SegmentRow label="Only these genres">
        <GenrePicker selected={filters.includeGenres} onToggle={genre => set({ includeGenres: toggled(filters.includeGenres, genre) })} />
      </SegmentRow>
      <SegmentRow label="Leave out genres">
        <GenrePicker selected={filters.excludeGenres} onToggle={genre => set({ excludeGenres: toggled(filters.excludeGenres, genre) })} />
      </SegmentRow>
    </SettingsSection>
    <SettingsSection title="Filters">
      <ChoiceItem headline="Songs" value={filters.availability} options={availabilityChoices} onChange={availability => set({ availability })} />
      <ChoiceItem headline="Not played in" value={closest(filters.notPlayedInDays ?? 0, notPlayedChoices)} options={notPlayedChoices}
        onChange={days => set({ notPlayedInDays: Number(days) || null })} />
      <SwitchItem headline="Liked songs only" value={filters.likedOnly} onChange={likedOnly => set({ likedOnly })} />
      <SwitchItem headline="Songs I haven’t played" value={filters.unplayedOnly} onChange={unplayedOnly => set({ unplayedOnly })} />
      <SwitchItem headline="Lossless only" value={filters.losslessOnly} onChange={losslessOnly => set({ losslessOnly })} />
      <SwitchItem headline="Leave out songs I skip" value={filters.excludeSkipped} onChange={excludeSkipped => set({ excludeSkipped })} />
    </SettingsSection>
    <SettingsSection>
      <SwitchItem headline="Keep out of my taste" supporting="Playing it won’t change your recommendations" value={draft.excludeFromTaste}
        onChange={excludeFromTaste => editor.set({ excludeFromTaste })} />
    </SettingsSection>
  </>;
}

const trackHeight = 16;
const handleWidth = 4;
const handleGap = 6;

/**
 * A range on Expressive's slider: a 16 dp track, `primary` between two 4 dp handles that leave a
 * gap in it. A drag moves the nearer handle (both stay in step, never crossing) and the range is
 * set as the finger lifts; an end at the track's own end is no limit. TalkBack adjusts each
 * handle on its own.
 */
export function RangeSlider({ label, min, max, step = 1, accessibilityStep = 5, low, high, format, onChange, segment }: {
  label: string; min: number; max: number; step?: number; accessibilityStep?: number;
  low: number | null; high: number | null; format: (value: number) => string;
  onChange: (low: number | null, high: number | null) => void;
  segment?: Segment;
}) {
  const colors = useM3Colors();
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState<[number, number] | null>(null);
  const range: [number, number] = drag ?? [Math.max(min, low ?? min), Math.min(max, high ?? max)];
  const latest = useRef({ width, range, onChange, end: 0 as 0 | 1, start: 0, moved: null as [number, number] | null });
  latest.current.width = width;
  latest.current.range = range;
  latest.current.onChange = onChange;
  const x = (value: number) => ((value - min) / (max - min)) * width;
  const responder = useMemo(() => {
    const move = (at: number) => {
      const state = latest.current;
      const base = state.moved ?? state.range;
      const next = moveRangeEnd(base, state.end, rangeValueAt(at, state.width, min, max, step));
      if (next[0] === base[0] && next[1] === base[1]) return;
      state.moved = next;
      setDrag(next);
    };
    const finish = () => {
      const state = latest.current;
      if (state.moved) {
        const [lo, hi] = rangeLimits(state.moved, min, max);
        state.onChange(lo, hi);
        haptics.segmentTick();
      }
      state.moved = null;
      setDrag(null);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: event => {
        const state = latest.current;
        const at = event.nativeEvent.locationX;
        const span = state.width;
        const [lo, hi] = state.range;
        const loX = ((lo - min) / (max - min)) * span;
        const hiX = ((hi - min) / (max - min)) * span;
        // The nearer handle; with both together, the one the finger is beside.
        state.end = Math.abs(at - loX) < Math.abs(at - hiX) ? 0 : Math.abs(at - loX) > Math.abs(at - hiX) ? 1 : at < loX ? 0 : 1;
        state.start = at;
        state.moved = null;
        move(at);
      },
      onPanResponderMove: (_, gesture) => move(latest.current.start + gesture.dx),
      onPanResponderRelease: finish,
      onPanResponderTerminate: finish,
    });
  }, [max, min, step]);
  const adjust = (end: 0 | 1, event: AccessibilityActionEvent) => {
    const delta = event.nativeEvent.actionName === 'increment' ? accessibilityStep : event.nativeEvent.actionName === 'decrement' ? -accessibilityStep : 0;
    if (!delta) return;
    const value = Math.min(max, Math.max(min, range[end] + delta));
    const [lo, hi] = rangeLimits(moveRangeEnd(range, end, value), min, max);
    onChange(lo, hi);
  };
  const shown = low == null && high == null && !drag ? 'Any' : `${format(range[0])}–${format(range[1])}`;
  const [loX, hiX] = [x(range[0]), x(range[1])];
  const inactive = colors.secondaryContainer;
  const piece = (from: number, to: number, color: string, key: string, radii: { start: number; end: number }) => (to - from > 0
    ? <View key={key} style={[styles.trackPiece, {
      left: from, width: to - from, backgroundColor: color,
      borderTopLeftRadius: radii.start, borderBottomLeftRadius: radii.start, borderTopRightRadius: radii.end, borderBottomRightRadius: radii.end,
    }]} />
    : null);
  const handle = (end: 0 | 1, at: number) => <View key={end} accessible accessibilityRole="adjustable"
    accessibilityLabel={`${label}, ${end === 0 ? 'lowest' : 'highest'}`}
    accessibilityValue={{ min, max, now: range[end], text: format(range[end]) }}
    accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]} onAccessibilityAction={event => adjust(end, event)}
    style={[styles.handle, { left: at - handleWidth / 2, backgroundColor: colors.primary }]} />;
  return <SegmentRow label={label} value={shown} segment={segment}>
    <View {...responder.panHandlers} pointerEvents="box-only" style={styles.slider} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      {width > 0 && [
        piece(0, loX - handleGap, inactive, 'before', { start: trackHeight / 2, end: 2 }),
        piece(loX + handleGap, hiX - handleGap, colors.primary, 'between', { start: 2, end: 2 }),
        piece(hiX + handleGap, width, inactive, 'after', { start: 2, end: trackHeight / 2 }),
        handle(0, loX),
        handle(1, hiX),
      ]}
    </View>
  </SegmentRow>;
}

// ---------------------------------------------------------------------------
// Refresh & order
// ---------------------------------------------------------------------------

const cadenceOptions = [
  { key: 'manual', label: 'Manual' }, { key: 'daily', label: 'Daily' }, { key: 'weekly', label: 'Weekly' }, { key: 'monthly', label: 'Monthly' },
] as const;
const quickCounts = [20, 30, 40, 50, 75] as const;

/** When the mix refreshes, then how many songs and in what order. */
export function ScheduleView({ editor }: { editor: CustomMixEditor }) {
  const colors = useM3Colors();
  const { draft } = editor;
  const { schedule } = draft;
  const otherZone = schedule.cadence !== 'manual' && schedule.timezone !== deviceTimeZone();
  return <>
    <SettingsSection title="Refresh" footer={otherZone ? `Times are in ${schedule.timezone.replace(/_/g, ' ')}.` : null}>
      <SegmentRow>
        <ConnectedButtonGroup fill size="s" accessibilityLabel="Refresh" value={schedule.cadence} options={cadenceOptions}
          onChange={cadence => editor.setSchedule({ cadence })} />
      </SegmentRow>
      {schedule.cadence === 'weekly' && <SegmentRow label="On">
        <View style={styles.days}>
          {weekOrder.map(day => {
            const on = schedule.daysOfWeek.includes(day);
            const name = weekdayNames[day]!;
            return <Touchable key={day} radius={shape.full} contentColor={on ? colors.onSecondaryContainer : colors.onSurfaceVariant}
              containerColor={on ? colors.secondaryContainer : undefined} borderColor={on ? 'transparent' : colors.outlineVariant} borderWidth={1}
              onPress={() => {
                haptics.segmentTick();
                editor.toggleWeekday(day);
              }}
              accessibilityRole="togglebutton" accessibilityLabel={name} accessibilityState={{ checked: on }} contentStyle={styles.day}>
              <Text variant={on ? 'labelLargeEmphasized' : 'labelLarge'} color={on ? colors.onSecondaryContainer : colors.onSurfaceVariant}>{name.charAt(0)}</Text>
            </Touchable>;
          })}
        </View>
      </SegmentRow>}
      {schedule.cadence === 'monthly' && <ChoiceItem headline="On the" value={schedule.dayOfMonth} options={dayOfMonthChoices}
        onChange={dayOfMonth => editor.setSchedule({ dayOfMonth })} />}
      {schedule.cadence !== 'manual' && <ChoiceItem headline="At" value={schedule.hour} options={hourChoices} onChange={hour => editor.setSchedule({ hour })} />}
      {schedule.cadence !== 'manual' && <SwitchItem headline="Pause refreshing" value={schedule.paused} onChange={paused => editor.setSchedule({ paused })} />}
    </SettingsSection>
    <SettingsSection title="Songs">
      <SegmentRow>
        <View style={styles.chips}>
          {quickCounts.map(count => <Chip key={count} label={String(count)} accessibilityLabel={`${count} songs`} selected={draft.trackCount === count}
            onPress={() => editor.set({ trackCount: count })} />)}
        </View>
      </SegmentRow>
      <ChoiceItem headline="Songs" value={draft.trackCount} options={trackCountChoices} onChange={trackCount => editor.set({ trackCount })} />
      <ChoiceItem headline="Order" value={draft.order} options={orderChoices} onChange={order => editor.set({ order })} />
      <ChoiceItem headline="Songs per artist" value={draft.maxPerArtist} options={perArtistChoices} onChange={maxPerArtist => editor.set({ maxPerArtist })} />
      <ChoiceItem headline="Songs per album" value={draft.maxPerAlbum} options={perArtistChoices} onChange={maxPerAlbum => editor.set({ maxPerAlbum })} />
      <ChoiceItem headline="Skip songs from" value={draft.cooldownRuns} options={cooldownChoices} onChange={cooldownRuns => editor.set({ cooldownRuns })} />
    </SettingsSection>
  </>;
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

/** What the mix finds now: its songs, length and artists, a fresh sample, and every song. */
export function PreviewView({ editor }: { editor: CustomMixEditor }) {
  const colors = useM3Colors();
  const { preview, blocker } = editor;
  const stats = [
    { label: 'Songs', value: String(preview.trackCount) },
    { label: 'Duration', value: preview.durationMs ? formatTotalDuration(preview.durationMs) : '–' },
    { label: 'Artists', value: String(previewArtistCount(preview.tracks)) },
  ];
  return <View style={styles.studio}>
    <View style={[styles.stats, styles.padded]}>
      {stats.map(stat => <View key={stat.label} accessible accessibilityLabel={`${stat.label}, ${stat.value}`}
        style={[styles.stat, { backgroundColor: colors.secondaryContainer }]}>
        <Text variant="titleLargeEmphasized" color={colors.onSecondaryContainer} numberOfLines={1}>{stat.value}</Text>
        <Text variant="labelMedium" color={colors.onSecondaryContainer}>{stat.label}</Text>
      </View>)}
    </View>
    <View style={[styles.previewHead, styles.padded]} accessible accessibilityLiveRegion="polite">
      <Text variant="bodyMedium" color={colors.onSurfaceVariant} style={styles.flex}>{preview.label}</Text>
      {preview.loading ? <LoadingIndicator size={24} /> : null}
      <Button variant="tonal" icon="arrow.clockwise" label="Refresh sample" onPress={editor.refreshPreview} disabled={Boolean(recipeProblem(editor.draft))} />
    </View>
    {blocker && blocker !== preview.label ? <Note>{blocker}</Note> : null}
    <View>
      <TrackRows tracks={preview.tracks} />
    </View>
  </View>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  start: { alignSelf: 'flex-start' },
  padded: { paddingHorizontal: gutter },
  flush: { paddingHorizontal: 0 },
  heading: { paddingTop: 16 },
  loading: { alignItems: 'center', paddingVertical: 12 },
  startPage: { gap: 8, paddingTop: 8 },
  bubbles: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: gutter - 4, rowGap: 8 },
  bubbleCell: { width: '25%', paddingHorizontal: 4 },
  bubbleContent: { alignItems: 'center', paddingVertical: 6, gap: 6 },
  ring: { width: 68, height: 68, borderRadius: 34, borderWidth: 3, padding: 1 },
  badge: { position: 'absolute', top: 52, right: '50%', marginRight: -32, width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  bubbleName: { textAlign: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  rail: { paddingHorizontal: gutter, gap: 12 },
  blueprint: { gap: 8, paddingBottom: 4 },
  results: { borderRadius: shape.large, overflow: 'hidden', marginHorizontal: gutter },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  studio: { gap: 16, paddingTop: 8 },
  hero: { flexDirection: 'row', gap: 16, padding: 16, alignItems: 'flex-start' },
  heroText: { flex: 1, gap: 8 },
  heroLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sourceCard: { borderRadius: shape.large, padding: 16, gap: 12 },
  sources: { gap: 12 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chipRail: { paddingHorizontal: gutter, gap: 8 },
  dock: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: { width: '48.5%', flexGrow: 1 },
  tileContent: { padding: 16, gap: 4, minHeight: 104 },
  tileHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  bar: { height: 48, justifyContent: 'center' },
  segments: { flexDirection: 'row', height: 32, gap: 4 },
  segmentFill: { borderRadius: shape.small },
  divider: { position: 'absolute', top: 0, width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  dividerHandle: { width: 8, height: 44, borderRadius: 4, borderWidth: 2 },
  segment: { paddingHorizontal: list.padding, paddingVertical: 12, gap: 8 },
  segmentHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  seeds: { gap: 12 },
  genreBleed: { marginHorizontal: -list.padding },
  genreRow: { paddingHorizontal: list.padding, gap: 8 },
  previewNote: { paddingHorizontal: gutter + 16, paddingVertical: 8 },
  track: { paddingHorizontal: gutter },
  slider: { height: 44, justifyContent: 'center' },
  trackPiece: { position: 'absolute', top: (44 - trackHeight) / 2, height: trackHeight },
  handle: { position: 'absolute', top: 0, width: handleWidth, height: 44, borderRadius: 2 },
  days: { flexDirection: 'row', justifyContent: 'space-between' },
  day: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  stats: { flexDirection: 'row', gap: 8 },
  stat: { flex: 1, borderRadius: shape.large, paddingVertical: 16, paddingHorizontal: 12, gap: 2 },
  previewHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
});
