import {
  Button, Divider, Grid, HStack, Menu, Picker, ProgressView, ScrollView, Section, Spacer, SwipeActions, Text, TextField, Toggle, VStack, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits, accessibilityHidden, accessibilityLabel, alignmentGuide, background, disabled, fixedSize, font, foregroundStyle, frame, keyboardType, lineLimit,
  listRowBackground, listRowInsets, menuIndicator, minimumScaleFactor, monospacedDigit, multilineTextAlignment, padding, pickerStyle, shapes, tag,
} from '@expo/ui/swift-ui/modifiers';
import { formatTotalDuration, MIX_SOURCE_KINDS, sourcePercentages, type MixTemplate, type MixTemplateId } from '@squirmy/client-core';
import {
  CUSTOM_MIX_MAX_TRACKS, CUSTOM_MIX_MIN_TRACKS, CUSTOM_MIX_NAME_MAX_LENGTH, type Artwork, type MixDetail, type MixSource, type TrackSummary,
} from '@squirmy/contracts';
import { usePreventRemove } from 'expo-router/react-navigation';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { useWindowDimensions } from 'react-native';
import { useAccentColor } from '../accentColor';
import { blendShades } from '../accentShades';
import { showAlert } from '../dialog';
import { useGenres } from '../data/queries';
import { isAccessibilitySize } from '../fontScale';
import { IconButton, NativeCover, Symbol, TrackCover, hitShape, plainButton } from '../native/Controls';
import { SheetLink, SheetPage, SheetStack, useProminentTint, useSheetNavigation } from '../SheetStack';
import { SheetAction, SheetPickerRow } from '../SheetUI';
import { iosSheetColors, radii, useAppearance, useColors } from '../theme';
import {
  activeMixVibes, availabilityChoices, blueprintMadeCover, cadenceChoices, choiceLabel, closest, cooldownChoices, dayOfMonthChoices, deviceTimeZone,
  discoveryBalanceChoices, discoveryBalanceOf, findTemplate, hourChoices, isSeedSimpleSources, MIX_ERA_DECADES, MIX_VIBE_OPTIONS, mixTemplates, notPlayedChoices,
  orderChoices, parseWhole, perArtistChoices, previewArtistCount, previewMadeCover, selectedEraDecades, sourceIcons, sourceLabel,
  sourceOptions, studioDockSummaries, templateCaption, templateIcons, titleCase, trackCountChoices, weekdayNames, weekOrder,
  type Choice, type DraftSource, type MixDiscoveryBalance, type SeedKind, type SeedsSource, type StarterSeed, type StudioDockId,
} from './customMix';
import { BlendBar, MadeCoverPicture, RangeSlider, SeedBubble } from './CustomMixStudio.ios';
import { useCustomMixEditor, useMixStarterData, useSeedName, useSeedSearch, type CustomMixEditor, type SeedResult } from './useCustomMixEditor';

type SFSymbol = ComponentProps<typeof Button>['systemImage'];

// Clear grouped rows so horizontal rails and the 2×2 Dock sit directly on the sheet without card corners or stray dividers.
const clearRow = [listRowBackground('clear'), listRowInsets({ top: 0, leading: 0, bottom: 0, trailing: 0 })];
const railPadding = padding({ horizontal: 4, vertical: 6 });

/** Choices in iOS's title case: the shared labels are sentence case. */
const titled = <T extends string | number>(options: readonly Choice<T>[]): Choice<T>[] =>
  options.map(option => ({ value: option.value, label: titleCase(option.label) }));

/** Whether the system text size is one of the accessibility sizes, where rows stack and grids drop a column. */
function useLargeText(): boolean {
  return isAccessibilitySize(useWindowDimensions().fontScale);
}

/**
 * A custom mix's editor as one iOS sheet (`SheetStack`). A new mix starts on the start page: a
 * search for artists, albums and songs, the listener's own artists as bubbles to pick, and the
 * blueprints (templates) as made covers. Picking seeds and building, or picking a blueprint,
 * pushes the studio: the mix's live cover and name, its sources (seeds and how far they reach, or
 * the full blend), vibes, a dock of what else it does (each pushing its page) and a preview.
 * Saving is the toolbar's ✓ on every page. The same editor as Android's dialog (`useCustomMixEditor`).
 */
export function CustomMixForm({ mix, template, onClose, onSaved }: {
  mix?: MixDetail; template?: MixTemplateId; onClose: () => void; onSaved: (mix: MixDetail, created: boolean) => void;
}) {
  const fromStart = !mix && !template;
  // Each start (seeds or a blueprint) starts the studio's fields over.
  const [round, setRound] = useState(0);
  const [picked, setPicked] = useState(!fromStart);
  // Back on the start page, the changes are left behind: starting again starts over, and closing loses nothing.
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
  const started = () => {
    setRound(count => count + 1);
    setPicked(true);
  };
  // Pushed from the start page it has the system back button; opened on its own, the close button.
  const studio = <SheetPage key={round} title={mix ? 'Edit Mix' : 'New Mix'} onClose={fromStart ? undefined : onClose}>
    {save}
    <StudioPage editor={editor} />
  </SheetPage>;
  const failure = <FailureSection failure={editor.failure} />;
  const pages = (page: string) => page === 'edit' ? studio
    : page === 'sound' ? <SheetPage title="Sound & Filters">{save}{failure}<SoundPage editor={editor} /></SheetPage>
      : page === 'schedule' ? <SheetPage title="Refresh & Order">{save}{failure}<SchedulePage editor={editor} /></SheetPage>
        : page === 'preview' ? <SheetPage title="Preview Mix">{save}{failure}<PreviewPage editor={editor} /></SheetPage>
          : null;
  return <SheetStack pages={pages}>
    {fromStart ? <SheetPage title="New Mix" onClose={onClose}>
      <StartCanvas onShown={setAtStart}
        onSeeds={seeds => {
          editor.applySeeds(seeds, []);
          started();
        }}
        onTemplate={id => {
          editor.applyTemplate(id);
          started();
        }} />
    </SheetPage> : studio}
  </SheetStack>;
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

const sameSeed = (a: Pick<StarterSeed, 'kind' | 'id'>, b: Pick<StarterSeed, 'kind' | 'id'>) => a.kind === b.kind && a.id === b.id;

/** What the build button says: the artists it starts from, or just what it does when albums or songs are in it. */
export function buildTitle(picked: readonly Pick<StarterSeed, 'kind'>[]): string {
  if (picked.length === 0 || picked.some(seed => seed.kind !== 'artists')) return 'Build Mix';
  return `Build Mix with ${picked.length} ${picked.length === 1 ? 'Artist' : 'Artists'}`;
}

/**
 * Where a new mix starts: a search for anything on the server, the listener's own artists as
 * bubbles to pick (several at once), then the blueprints. With fewer than four artists to show,
 * the blueprints come first. Once something is picked, the one prominent button builds the mix.
 */
function StartCanvas({ onSeeds, onTemplate, onShown }: {
  onSeeds: (seeds: StarterSeed[]) => void; onTemplate: (id: MixTemplateId) => void; onShown: (shown: boolean) => void;
}) {
  const colors = useColors();
  const large = useLargeText();
  const { path, push } = useSheetNavigation();
  const shown = path.length === 0;
  useEffect(() => onShown(shown), [onShown, shown]);
  const starter = useMixStarterData();
  const [picked, setPicked] = useState<StarterSeed[]>([]);
  const isPicked = (seed: Pick<StarterSeed, 'kind' | 'id'>) => picked.some(item => sameSeed(item, seed));
  const toggle = (seed: StarterSeed) => setPicked(current => current.some(item => sameSeed(item, seed))
    ? current.filter(item => !sameSeed(item, seed))
    // A seeds source holds at most ten of each kind.
    : current.filter(item => item.kind === seed.kind).length >= 10 ? current : [...current, seed]);
  const pickTemplate = (id: MixTemplateId) => {
    onTemplate(id);
    push('edit');
  };
  // Picks from the search that aren't among the bubbles join them, first, so every pick shows in one place.
  const starters: StarterSeed[] = starter.artists.map(artist => ({ kind: 'artists', id: artist.id, name: artist.name, artwork: artist.artwork }));
  const bubbles = [...picked.filter(seed => !starters.some(item => sameSeed(item, seed))), ...starters];
  const sparse = !starter.loading && starter.artists.length < 4;
  const columns = large ? 3 : 4;
  const bubble = large ? 64 : 56;

  const searchSection = <Section>
    <SeedSearch placeholder="Artists, Albums or Songs" isPicked={isPicked} isFull={kind => picked.filter(seed => seed.kind === kind).length >= 10}
      onPick={result => toggle({ kind: result.kind, id: result.id, name: result.title, artwork: result.artwork ?? null })} keepQuery />
  </Section>;

  const bubbleSection = (bubbles.length > 0 || starter.loading) && <Section title="Spark From Your Library">
    {bubbles.length === 0
      ? <HStack modifiers={[frame({ maxWidth: Infinity, minHeight: 88 })]}><ProgressView /></HStack>
      : <Grid alignment="top" horizontalSpacing={8} verticalSpacing={14} modifiers={[padding({ vertical: 6 })]}>
        {chunk(bubbles, columns).map(row => <Grid.Row key={row.map(seed => seed.id).join()}>
          {row.map(seed => {
            const on = isPicked(seed);
            return <Button key={`${seed.kind}:${seed.id}`} onPress={() => toggle(seed)}
              modifiers={[plainButton, accessibilityLabel(seed.name), ...on ? [accessibilityAddTraits(['isSelected'])] : []]}>
              <VStack spacing={6} modifiers={[frame({ maxWidth: Infinity, alignment: 'top' }), hitShape]}>
                <SeedBubble artwork={seed.artwork} size={bubble} round={seed.kind === 'artists'} picked={on} />
                <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.text), multilineTextAlignment('center'), ...large ? [] : [lineLimit(2)]]}>
                  {seed.name}
                </Text>
              </VStack>
            </Button>;
          })}
        </Grid.Row>)}
      </Grid>}
  </Section>;

  const build = picked.length > 0 && <SheetAction title={buildTitle(picked)} onPress={() => {
    onSeeds(picked);
    push('edit');
  }} />;

  const blueprints = <Blueprints sparse={sparse} covers={starter.covers} onPick={pickTemplate} />;
  return sparse
    ? <>{blueprints}{searchSection}{bubbleSection}{build}</>
    : <>{searchSection}{bubbleSection}{build}{blueprints}</>;
}

/**
 * The templates as made covers, each with its one line: a rail beside the artists, or a grid of
 * two across when they lead the page. From Scratch is a row of its own under them.
 */
function Blueprints({ sparse, covers, onPick }: { sparse: boolean; covers: readonly Artwork[]; onPick: (id: MixTemplateId) => void }) {
  const colors = useColors();
  const { width } = useWindowDimensions();
  const templates = mixTemplates.filter(template => template.id !== 'blank');
  const blank = findTemplate('blank');
  // Two across the row: the sheet's width less the form's margins and the gap, held to a tile's size on an iPad.
  const gridSize = Math.max(120, Math.min(180, Math.floor((width - 72 - 12) / 2)));
  const card = (template: MixTemplate, index: number, size: number) =>
    <BlueprintCard key={template.id} template={template} index={index} covers={covers} size={size} onPick={onPick} />;
  return <>
    <Section title={sparse ? 'Start From a Blueprint' : 'Or Start From a Blueprint'}>
      {sparse
        ? <Grid alignment="topLeading" horizontalSpacing={12} verticalSpacing={16} modifiers={[padding({ vertical: 6 })]}>
          {chunk(templates, 2).map((row, rowIndex) => <Grid.Row key={row[0]!.id}>
            {row.map((template, index) => card(template, rowIndex * 2 + index, gridSize))}
          </Grid.Row>)}
        </Grid>
        : <ScrollView axes="horizontal" showsIndicators={false} modifiers={clearRow}>
          <HStack alignment="top" spacing={12} modifiers={[railPadding]}>
            {templates.map((template, index) => card(template, index, 132))}
          </HStack>
        </ScrollView>}
    </Section>
    {blank && <Section>
      <Button onPress={() => onPick(blank.id)} modifiers={[plainButton, accessibilityLabel(`${titleCase(blank.name)}, ${blank.description}`)]}>
        <HStack spacing={14} modifiers={[frame({ minHeight: 52 }), hitShape]}>
          <HStack modifiers={[frame({ width: 26 })]}><Symbol name={templateIcons.blank} size={19} color={colors.muted} /></HStack>
          <VStack alignment="leading" spacing={2}>
            <Text modifiers={[foregroundStyle(colors.text)]}>{titleCase(blank.name)}</Text>
            <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted)]}>{blank.description}</Text>
          </VStack>
          <Spacer minLength={8} />
          <Symbol name="chevron.right" size={13} color={colors.quiet} />
        </HStack>
      </Button>
    </Section>}
  </>;
}

/** One blueprint: its made cover (its name is on it) and its line under it. */
function BlueprintCard({ template, index, covers, size, onPick }: {
  template: MixTemplate; index: number; covers: readonly Artwork[]; size: number; onPick: (id: MixTemplateId) => void;
}) {
  const colors = useColors();
  const made = blueprintMadeCover(template, covers, index, { titleCased: true });
  const caption = templateCaption(template);
  return <Button onPress={() => onPick(template.id)} modifiers={[plainButton, accessibilityLabel(`${made.name}, ${caption}`)]}>
    <VStack alignment="leading" spacing={6} modifiers={[frame({ width: size, alignment: 'leading' }), hitShape]}>
      <MadeCoverPicture made={made} size={size} />
      <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted)]}>{caption}</Text>
    </VStack>
  </Button>;
}

/**
 * A search field for artists, albums and songs on the server, then what it finds, each with its
 * picture: a tap picks it (or, with `keepQuery`, takes it off again). Rows of the section it's in.
 */
function SeedSearch({ placeholder, isPicked, isFull, onPick, keepQuery = false }: {
  placeholder: string; isPicked: (seed: { kind: SeedKind; id: string }) => boolean; isFull: (kind: SeedKind) => boolean;
  onPick: (result: SeedResult) => void; keepQuery?: boolean;
}) {
  const colors = useColors();
  const [query, setQuery] = useState('');
  // A new field after a pick that empties it, so it starts empty again.
  const [searches, setSearches] = useState(0);
  const search = useSeedSearch(query);
  return <>
    <HStack spacing={8}>
      <Symbol name="magnifyingglass" size={15} color={colors.muted} />
      <Field key={searches} label={placeholder} value="" onChange={setQuery} />
      {search.loading && <ProgressView />}
    </HStack>
    {search.results.map(result => {
      const added = isPicked(result);
      return <Button key={`${result.kind}:${result.id}`} onPress={() => {
        onPick(result);
        if (keepQuery) return;
        setQuery('');
        setSearches(count => count + 1);
      }} modifiers={[plainButton, disabled(keepQuery ? !added && isFull(result.kind) : added || isFull(result.kind)),
        accessibilityLabel(`${result.title}, ${result.subtitle}`), ...added ? [accessibilityAddTraits(['isSelected'])] : []]}>
        <HStack spacing={12} modifiers={[hitShape]}>
          <NativeCover artwork={result.artwork} size={40} radius={result.kind === 'artists' ? 20 : radii.rowCover} />
          <VStack alignment="leading" spacing={1}>
            <Text modifiers={[lineLimit(1)]}>{result.title}</Text>
            <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted), lineLimit(1)]}>{result.subtitle}</Text>
          </VStack>
          <Spacer minLength={8} />
          <Symbol name={added ? 'checkmark.circle.fill' : 'plus.circle.fill'} size={20} color={added ? colors.accent : colors.muted} />
        </HStack>
      </Button>;
    })}
  </>;
}

// ---------------------------------------------------------------------------
// Studio
// ---------------------------------------------------------------------------

/**
 * The studio: the live cover and name, the sources, the vibes, the dock of what else it does, and
 * the preview. A mix of one seeds source (and what it reaches into) shows its seeds and the
 * three-way reach; any other blend, or Edit Blend, shows the bar the sources share and each one.
 */
function StudioPage({ editor }: { editor: CustomMixEditor }) {
  const { draft } = editor;
  const simple = isSeedSimpleSources(draft.sources);
  // Once the blend shows it stays, so removing a source doesn't swap the page under the finger.
  const [blendOpen, setBlendOpen] = useState(!simple);
  const blend = blendOpen || !simple;
  useEffect(() => {
    if (!simple) setBlendOpen(true);
  }, [simple]);
  const seeds = draft.sources[0];
  return <>
    <Hero editor={editor} />
    {!blend && seeds?.kind === 'seeds'
      ? <SeedsAndReach editor={editor} source={seeds} onEditBlend={() => setBlendOpen(true)} />
      : <Blend editor={editor} />}
    <Vibes editor={editor} />
    <Dock editor={editor} />
    <PreviewSection editor={editor} />
  </>;
}

/** The mix's made cover from the songs it finds now, beside its name and what the preview says. */
function Hero({ editor }: { editor: CustomMixEditor }) {
  const colors = useColors();
  const large = useLargeText();
  const { draft, preview } = editor;
  const cover = <MadeCoverPicture made={previewMadeCover(draft.name, preview.tracks, 'New Mix')} size={80} />;
  const status = <HStack spacing={6}>
    <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted), ...large ? [] : [lineLimit(2)]]}>{preview.label}</Text>
    <Spacer minLength={4} />
    {preview.loading
      ? <ProgressView modifiers={[frame({ width: 44, height: 44 })]} />
      : <Button onPress={editor.refreshPreview} modifiers={[plainButton, accessibilityLabel('Refresh Preview'), disabled(preview.tracks.length === 0 && !preview.failed)]}>
        <HStack modifiers={[frame({ width: 44, height: 44 }), hitShape]}>
          <Symbol name="arrow.clockwise" size={15} color={colors.accent} />
        </HStack>
      </Button>}
  </HStack>;
  const fields = <VStack alignment="leading" spacing={6}>
    <Field label="Name" value={draft.name} onChange={editor.setName} maxLength={CUSTOM_MIX_NAME_MAX_LENGTH} headline />
    <Divider />
    {status}
  </VStack>;
  return <Section footer={editor.failure
    ? <Text modifiers={[font({ textStyle: 'footnote', weight: 'semibold' }), foregroundStyle(colors.danger)]}>{editor.failure}</Text> : undefined}>
    {large
      ? <VStack alignment="leading" spacing={12}>{cover}{fields}</VStack>
      : <HStack spacing={14}>{cover}{fields}</HStack>}
  </Section>;
}

const reachFooters: Record<MixDiscoveryBalance, string> = {
  library: 'Songs like your picks, from your own library.',
  balanced: 'Your picks and artists like them, some new to you.',
  discover: 'Mostly artists like your picks that you haven’t heard.',
};

/** A seed-led mix: its seeds as chips (each removable, and a search to add more), how far it reaches, and Edit Blend. */
function SeedsAndReach({ editor, source, onEditBlend }: { editor: CustomMixEditor; source: DraftSource & SeedsSource; onEditBlend: () => void }) {
  const colors = useColors();
  const [adding, setAdding] = useState(false);
  const balance = discoveryBalanceOf(editor.draft.sources) ?? 'balanced';
  const seeds = seedList(source);
  return <>
    <Section title="Based On">
      <ScrollView axes="horizontal" showsIndicators={false} modifiers={[listRowInsets({ top: 10, leading: 0, bottom: 10, trailing: 0 })]}>
        <HStack spacing={8} modifiers={[padding({ horizontal: 20 })]}>
          {seeds.map(seed => <SeedChip key={`${seed.kind}:${seed.id}`} kind={seed.kind} id={seed.id} known={seed.kind === 'genres' ? seed.id : editor.seedNames.get(seed.id)}
            artwork={seed.kind === 'genres' ? undefined : editor.seedArtworks.get(seed.id)} onRemove={() => editor.removeSeed(source.key, seed.kind, seed.id)} />)}
          <Button onPress={() => setAdding(open => !open)} modifiers={[plainButton, accessibilityLabel(adding ? 'Done Adding' : 'Add Artists, Albums or Songs')]}>
            <HStack spacing={4} modifiers={[padding({ horizontal: 14, vertical: 8 }), frame({ minHeight: 44 }), background(colors.chip, shapes.capsule()), hitShape]}>
              <Symbol name={adding ? 'checkmark' : 'plus'} size={13} color={colors.accent} />
              <Text modifiers={[font({ textStyle: 'subheadline', weight: 'semibold' }), foregroundStyle(colors.accent)]}>{adding ? 'Done' : 'Add'}</Text>
            </HStack>
          </Button>
        </HStack>
      </ScrollView>
      {adding && <SeedSearch placeholder="Add Artists, Albums or Songs" isPicked={seed => source[seed.kind].includes(seed.id)}
        isFull={kind => source[kind].length >= 10}
        onPick={result => editor.addSeed(source.key, result.kind, result.id, result.title, result.artwork ?? null)} />}
    </Section>
    <Section title="Mix In" footer={<Text modifiers={[foregroundStyle(colors.muted)]}>{reachFooters[balance]}</Text>}>
      <Picker selection={balance} onSelectionChange={(next: MixDiscoveryBalance) => editor.setDiscoveryBalance(next)}
        modifiers={[pickerStyle('segmented'), accessibilityLabel('Mix In')]}>
        {titled(discoveryBalanceChoices).map(choice => <Text key={choice.value} modifiers={[tag(choice.value)]}>{choice.label}</Text>)}
      </Picker>
    </Section>
    <Section>
      <Button label="Edit Blend" systemImage="slider.horizontal.3" onPress={onEditBlend} />
    </Section>
  </>;
}

type SeedEntry = { kind: SeedKind | 'genres'; id: string };

function seedList(source: SeedsSource): SeedEntry[] {
  return [
    ...source.artists.map(id => ({ kind: 'artists' as const, id })),
    ...source.albums.map(id => ({ kind: 'albums' as const, id })),
    ...source.tracks.map(id => ({ kind: 'tracks' as const, id })),
    ...source.genres.map(id => ({ kind: 'genres' as const, id })),
  ];
}

/** A seed as a chip: its picture where it has one, its name, and ✕ to take it off. */
function SeedChip({ kind, id, known, artwork, onRemove }: {
  kind: SeedKind | 'genres'; id: string; known?: string; artwork?: Artwork | null; onRemove: () => void;
}) {
  const colors = useColors();
  const name = useSeedName(kind === 'genres' ? 'artists' : kind, id, kind === 'genres' ? id : known);
  return <HStack spacing={0} modifiers={[padding({ leading: artwork ? 8 : 14 }),
    background(colors.chip, shapes.capsule())]}>
    {artwork && <NativeCover artwork={artwork} size={28} radius={kind === 'artists' ? 14 : radii.rowCover} />}
    <Text modifiers={[font({ textStyle: 'subheadline' }), lineLimit(1), padding({ leading: artwork ? 6 : 0 })]}>{name}</Text>
    <IconButton symbol="xmark.circle.fill" label={`Remove ${name}`} size={17} color={colors.muted} onPress={onRemove} />
  </HStack>;
}

/** Every source of the mix: the bar they share (with more than one), each one's rows, and Add Source. */
function Blend({ editor }: { editor: CustomMixEditor }) {
  const { draft } = editor;
  const percents = sourcePercentages(draft.sources);
  const blended = draft.sources.length > 1;
  const shades = blendShades[useAccentColor()];
  const color = (index: number) => shades[index % shades.length]!;
  return <>
    {blended && <Section title="Songs From">
      <BlendBar segments={draft.sources.map((source, index) => ({
        key: source.key, label: titleCase(sourceLabel(source.kind)), percent: percents[index] ?? 0, color: color(index),
      }))} onAdjust={editor.adjustBlendDivider} />
    </Section>}
    {draft.sources.map((source, index) => <Section key={source.key} title={!blended && index === 0 ? 'Songs From' : undefined}>
      <SourceRows source={source} percent={percents[index] ?? 0} blended={blended} editor={editor} />
    </Section>)}
    <Section>
      <Menu label="Add Source" systemImage="plus" modifiers={[disabled(!editor.canAddSource)]}>
        {MIX_SOURCE_KINDS.map(kind => <Button key={kind} label={titleCase(sourceLabel(kind))} systemImage={sourceIcons[kind] as SFSymbol}
          onPress={() => editor.addSource(kind)} />)}
      </Menu>
    </Section>
  </>;
}

/**
 * One source: its row (monochrome symbol, name, share and its main choice as a menu, which also
 * removes it), then its other choices. A swipe removes it too.
 */
function SourceRows({ source, percent, blended, editor }: {
  source: DraftSource; percent: number; blended: boolean; editor: CustomMixEditor;
}) {
  const colors = useColors();
  const label = titleCase(sourceLabel(source.kind));
  const [main, ...rest] = sourceOptions(source);
  const set = (patch: Partial<MixSource>) => editor.updateSource(source.key, patch);
  const remove = () => editor.removeSource(source.key);
  const value = main?.type === 'choice' ? titleCase(choiceLabel(main.options, main.value)) : '';
  const stacked = useLargeText();
  const lines = stacked ? [] : [lineLimit(1)];
  const choice = <HStack spacing={5}>
    <Text modifiers={[foregroundStyle(colors.muted), ...lines]}>{value}</Text>
    <Symbol name="chevron.up.chevron.down" size={12} color={colors.muted} />
  </HStack>;
  const header = <Menu modifiers={[plainButton, menuIndicator('hidden'), accessibilityLabel(blended ? `${label}, ${percent}%, ${value}` : `${label}, ${value}`)]}
    label={<HStack spacing={12} modifiers={[frame({ maxWidth: Infinity, minHeight: 32, alignment: 'leading' }), hitShape]}>
      <HStack modifiers={[frame({ width: 24 })]}><Symbol name={sourceIcons[source.kind]} size={17} color={colors.muted} /></HStack>
      <VStack alignment="leading" spacing={1}>
        <Text modifiers={[foregroundStyle(colors.text), ...lines]}>{label}</Text>
        {blended && <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted), monospacedDigit()]}>{`${percent}% of the mix`}</Text>}
        {stacked && choice}
      </VStack>
      {!stacked && <Spacer minLength={8} />}
      {!stacked && choice}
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
  </>;
}

/** A seeds source in the blend: its picks (each with Remove), the search to add more, and genres. */
function Seeds({ source, editor }: { source: SeedsSource & { key: string }; editor: CustomMixEditor }) {
  const picked = seedList(source).filter((seed): seed is { kind: SeedKind; id: string } => seed.kind !== 'genres');
  return <>
    {picked.map(seed => <SeedRow key={`${seed.kind}:${seed.id}`} kind={seed.kind} id={seed.id} known={editor.seedNames.get(seed.id)}
      onRemove={() => editor.removeSeed(source.key, seed.kind, seed.id)} />)}
    <SeedSearch placeholder="Add Artists, Albums or Songs" isPicked={seed => source[seed.kind].includes(seed.id)} isFull={kind => source[kind].length >= 10}
      onPick={result => editor.addSeed(source.key, result.kind, result.id, result.title, result.artwork ?? null)} />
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
    <IconButton symbol="xmark.circle.fill" label={`Remove ${name}`} size={18} color={colors.muted} onPress={onRemove} />
  </HStack>;
}

/** One-tap vibes, on when the mix's filters already say so. */
function Vibes({ editor }: { editor: CustomMixEditor }) {
  const active = activeMixVibes(editor.draft);
  return <Section title="Vibe">
    <ScrollView axes="horizontal" showsIndicators={false} modifiers={clearRow}>
      <HStack spacing={8} modifiers={[railPadding]}>
        {MIX_VIBE_OPTIONS.map(vibe => <Pill key={vibe.id} label={titleCase(vibe.label)} on={active[vibe.id]} onPress={() => editor.toggleVibe(vibe.id)} />)}
      </HStack>
    </ScrollView>
  </Section>;
}

const dockPages: Record<StudioDockId, 'schedule' | 'sound'> = { schedule: 'schedule', order: 'schedule', sound: 'sound', filters: 'sound' };

/** What else the mix does, as four tiles that each open their page: Refresh and Order, Sound and Filters. */
function Dock({ editor }: { editor: CustomMixEditor }) {
  const colors = useColors();
  const large = useLargeText();
  const appearance = useAppearance();
  const { push } = useSheetNavigation();
  const tiles = studioDockSummaries(editor.draft, { titleCased: true });
  const tile = (item: (typeof tiles)[number]) => <Button key={item.id} onPress={() => push(dockPages[item.id])}
    modifiers={[plainButton, accessibilityLabel(`${item.title}, ${item.value}, ${item.badge}`)]}>
    <VStack alignment="leading" spacing={3} modifiers={[
      padding({ horizontal: 14, vertical: 12 }), frame({ maxWidth: Infinity, minHeight: 84, alignment: 'topLeading' }),
      background(iosSheetColors.row[appearance], shapes.roundedRectangle({ cornerRadius: radii.card })),
      hitShape,
    ]}>
      <HStack spacing={4}>
        <Text modifiers={[font({ textStyle: 'subheadline', weight: 'semibold' }), foregroundStyle(item.active ? colors.accent : colors.text)]}>{item.title}</Text>
        <Spacer minLength={4} />
        <Symbol name="chevron.right" size={11} color={colors.quiet} />
      </HStack>
      <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(colors.text), ...large ? [] : [lineLimit(2)]]}>{item.value}</Text>
      <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted), ...large ? [] : [lineLimit(1)]]}>{item.badge}</Text>
    </VStack>
  </Button>;
  return <Section>
    <Grid horizontalSpacing={10} verticalSpacing={10} modifiers={clearRow}>
      {chunk(tiles, large ? 1 : 2).map(row => <Grid.Row key={row[0]!.id}>{row.map(tile)}</Grid.Row>)}
    </Grid>
  </Section>;
}

/** The mix's first few songs now, and See All. */
function PreviewSection({ editor }: { editor: CustomMixEditor }) {
  const colors = useColors();
  const { preview, blocker } = editor;
  const count = preview.trackCount || preview.tracks.length;
  const sample = preview.tracks.slice(0, 4);
  return <Section title="Preview" footer={blocker && blocker !== preview.label
    ? <Text modifiers={[foregroundStyle(colors.muted)]}>{blocker}</Text> : undefined}>
    {preview.tracks.length === 0 && <HStack spacing={8}>
      <Text modifiers={[foregroundStyle(colors.muted)]}>{preview.label}</Text>
      <Spacer />
      {preview.loading && <ProgressView />}
    </HStack>}
    {sample.map((track, index) => <TrackRow key={track.id} track={track} beforeLink={index === sample.length - 1} />)}
    {preview.tracks.length > 0 && <SheetLink page="preview" title={`See All ${count}`} />}
  </Section>;
}

function TrackRow({ track, beforeLink }: { track: TrackSummary; beforeLink?: boolean }) {
  const colors = useColors();
  return <HStack spacing={12} modifiers={[accessibilityLabel(`${track.title}, ${track.artistCredit}`),
    ...beforeLink ? [alignmentGuide('listRowSeparatorLeading', 0)] : []]}>
    <TrackCover track={track} size={40} />
    <VStack alignment="leading" spacing={2}>
      <Text modifiers={[lineLimit(1)]}>{track.title}</Text>
      <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted), lineLimit(1)]}>{track.artistCredit}</Text>
    </VStack>
    <Spacer />
  </HStack>;
}

// ---------------------------------------------------------------------------
// Pushed pages
// ---------------------------------------------------------------------------

/** A save failure on a pushed options page (the studio shows it under the hero). */
function FailureSection({ failure }: { failure: string | null }) {
  const colors = useColors();
  if (!failure) return null;
  return <Section>
    <Text modifiers={[font({ textStyle: 'footnote', weight: 'semibold' }), foregroundStyle(colors.danger)]}>{failure}</Text>
  </Section>;
}

/** How it sounds (energy, tempo, danceability), when it's from, which genres, and which songs. */
function SoundPage({ editor }: { editor: CustomMixEditor }) {
  const colors = useColors();
  const { draft } = editor;
  const { filters } = draft;
  const set = editor.setFilters;
  const percent = (value: number | null | undefined) => (value == null ? null : Math.round(value * 100));
  const fraction = (value: number | null) => (value == null ? null : value / 100);
  const decades = selectedEraDecades(filters);
  // The year fields keep what was typed; a decade chip sets new years, so they start over with those.
  const [eraPicks, setEraPicks] = useState(0);
  return <>
    <Section title="Sound">
      <RangeSlider label="Energy" min={0} max={100} step={5} bigStep={10} unit="%" low={percent(filters.energyMin)} high={percent(filters.energyMax)}
        onChange={(low, high) => set({ energyMin: fraction(low), energyMax: fraction(high) })} />
      <RangeSlider label="Tempo" min={30} max={260} step={5} bigStep={10} unit=" BPM" low={filters.bpmMin ?? null} high={filters.bpmMax ?? null}
        onChange={(bpmMin, bpmMax) => set({ bpmMin, bpmMax })} />
      <RangeSlider label="Danceability" min={0} max={100} step={5} bigStep={10} unit="%" low={percent(filters.danceabilityMin)} high={percent(filters.danceabilityMax)}
        onChange={(low, high) => set({ danceabilityMin: fraction(low), danceabilityMax: fraction(high) })} />
    </Section>
    <Section title="Era">
      <ScrollView axes="horizontal" showsIndicators={false} modifiers={[listRowInsets({ top: 10, leading: 0, bottom: 10, trailing: 0 })]}>
        <HStack spacing={8} modifiers={[padding({ horizontal: 20 })]}>
          {MIX_ERA_DECADES.map(decade => <Pill key={decade.id} label={decade.label} accessibility={`${decade.from}s`} on={decades.includes(decade.id)}
            onPress={() => {
              editor.toggleDecade(decade.id);
              setEraPicks(count => count + 1);
            }} />)}
        </HStack>
      </ScrollView>
      <RangeRow key={eraPicks} label="Years" low={filters.yearFrom} high={filters.yearTo} digits={4} ends={['From', 'To']} onChange={(yearFrom, yearTo) => set({ yearFrom, yearTo })} />
    </Section>
    <Section title="Genres">
      <GenreRow label="Only Genres" selected={filters.includeGenres} onChange={includeGenres => set({ includeGenres })} />
      <GenreRow label="Leave Out Genres" selected={filters.excludeGenres} onChange={excludeGenres => set({ excludeGenres })} />
    </Section>
    <Section title="Songs">
      <SheetPickerRow label="Songs" value={filters.availability} options={titled(availabilityChoices)} onChange={availability => set({ availability })} />
      <SheetPickerRow label="Not Played In" value={closest(filters.notPlayedInDays ?? 0, notPlayedChoices)} options={titled(notPlayedChoices)}
        onChange={days => set({ notPlayedInDays: Number(days) || null })} />
      <Toggle isOn={filters.likedOnly} onIsOnChange={likedOnly => set({ likedOnly })}><Text>Liked Songs Only</Text></Toggle>
      <Toggle isOn={filters.unplayedOnly} onIsOnChange={unplayedOnly => set({ unplayedOnly })}><Text>Songs I Haven’t Played</Text></Toggle>
      <Toggle isOn={filters.losslessOnly} onIsOnChange={losslessOnly => set({ losslessOnly })}><Text>Lossless Only</Text></Toggle>
      <Toggle isOn={filters.excludeSkipped} onIsOnChange={excludeSkipped => set({ excludeSkipped })}><Text>Leave Out Songs I Skip</Text></Toggle>
    </Section>
    <Section footer={<Text modifiers={[foregroundStyle(colors.muted)]}>Playing this mix won’t change your recommendations.</Text>}>
      <Toggle isOn={draft.excludeFromTaste} onIsOnChange={excludeFromTaste => editor.set({ excludeFromTaste })}><Text>Keep Out of My Taste</Text></Toggle>
    </Section>
  </>;
}

const cadenceShort: Record<string, string> = { manual: 'Manually', daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' };
const quickCounts = [20, 30, 40, 50, 75].filter(count => count >= CUSTOM_MIX_MIN_TRACKS && count <= CUSTOM_MIX_MAX_TRACKS);

/** When it refreshes (and on which days, at what hour), then how many songs and in what order. */
function SchedulePage({ editor }: { editor: CustomMixEditor }) {
  const colors = useColors();
  const { width, fontScale } = useWindowDimensions();
  // Keep the seven touch targets whole between the form margins and the row's six-point insets.
  const stacked = isAccessibilitySize(fontScale) || width < weekOrder.length * 44 + 2 * (22 + 6);
  const prominent = useProminentTint();
  const { draft } = editor;
  const { schedule } = draft;
  const muted = foregroundStyle(colors.muted);
  return <>
    <Section title="Refresh" footer={schedule.cadence !== 'manual' && schedule.timezone !== deviceTimeZone()
      ? <Text modifiers={[muted]}>{`Times are in ${schedule.timezone.replace(/_/g, ' ')}.`}</Text> : undefined}>
      {stacked
        ? <SheetPickerRow label="Refresh" value={schedule.cadence} options={titled(cadenceChoices)} onChange={cadence => editor.setSchedule({ cadence })} />
        : <Picker selection={schedule.cadence} onSelectionChange={(cadence: typeof schedule.cadence) => editor.setSchedule({ cadence })}
          modifiers={[pickerStyle('segmented'), accessibilityLabel('Refresh')]}>
          {cadenceChoices.map(choice => <Text key={choice.value} modifiers={[tag(choice.value)]}>{cadenceShort[choice.value] ?? titleCase(choice.label)}</Text>)}
        </Picker>}
      {schedule.cadence === 'weekly' && (stacked
        ? weekOrder.map(day => <Toggle key={day} isOn={schedule.daysOfWeek.includes(day)} onIsOnChange={() => editor.toggleWeekday(day)}>
          <Text>{weekdayNames[day]}</Text>
        </Toggle>)
        : <HStack spacing={0} modifiers={[frame({ maxWidth: Infinity }), listRowInsets({ top: 6, leading: 6, bottom: 6, trailing: 6 })]}>
          {weekOrder.map(day => {
            const on = schedule.daysOfWeek.includes(day);
            const name = weekdayNames[day]!;
            return <Button key={day} onPress={() => editor.toggleWeekday(day)}
              modifiers={[plainButton, accessibilityLabel(name), ...on ? [accessibilityAddTraits(['isSelected'])] : []]}>
              <HStack modifiers={[frame({ width: 44, height: 44 }), hitShape]}>
                <Text modifiers={[font({ textStyle: 'subheadline', weight: 'semibold' }), foregroundStyle(on ? '#FFFFFF' : colors.text),
                  frame({ width: 38, height: 38 }), background(on ? prominent : colors.chip, shapes.circle())]}>
                  {name.slice(0, 1)}
                </Text>
              </HStack>
            </Button>;
          })}
        </HStack>)}
      {schedule.cadence === 'monthly' && <SheetPickerRow label="On the" value={schedule.dayOfMonth} options={dayOfMonthChoices}
        onChange={dayOfMonth => editor.setSchedule({ dayOfMonth })} />}
      {schedule.cadence !== 'manual' && <SheetPickerRow label="At" value={schedule.hour} options={hourChoices} onChange={hour => editor.setSchedule({ hour })} />}
    </Section>
    {schedule.cadence !== 'manual' && <Section>
      <Toggle isOn={schedule.paused} onIsOnChange={paused => editor.setSchedule({ paused })}><Text>Pause Refreshing</Text></Toggle>
    </Section>}
    <Section title="Songs">
      <ScrollView axes="horizontal" showsIndicators={false} modifiers={[listRowInsets({ top: 10, leading: 0, bottom: 10, trailing: 0 })]}>
        <HStack spacing={8} modifiers={[padding({ horizontal: 20 })]}>
          {quickCounts.map(count => <Pill key={count} label={String(count)} accessibility={`${count} Songs`} on={draft.trackCount === count}
            onPress={() => editor.set({ trackCount: count })} />)}
        </HStack>
      </ScrollView>
      <SheetPickerRow label="Songs" value={draft.trackCount} options={titled(trackCountChoices)} onChange={trackCount => editor.set({ trackCount })} />
      <SheetPickerRow label="Order" value={draft.order} options={titled(orderChoices)} onChange={order => editor.set({ order })} />
      <SheetPickerRow label="Songs per Artist" value={draft.maxPerArtist} options={titled(perArtistChoices)} onChange={maxPerArtist => editor.set({ maxPerArtist })} />
      <SheetPickerRow label="Songs per Album" value={draft.maxPerAlbum} options={titled(perArtistChoices)} onChange={maxPerAlbum => editor.set({ maxPerAlbum })} />
      <SheetPickerRow label="Skip Songs From" value={draft.cooldownRuns} options={titled(cooldownChoices)} onChange={cooldownRuns => editor.set({ cooldownRuns })} />
    </Section>
  </>;
}

/** What the mix finds now in full: how many songs, how long and how many artists, a new sample, and every song. */
function PreviewPage({ editor }: { editor: CustomMixEditor }) {
  const colors = useColors();
  const large = useLargeText();
  const { preview, blocker } = editor;
  const count = preview.trackCount || preview.tracks.length;
  const stats = [
    { label: 'Songs', value: count ? String(count) : '–' },
    { label: 'Duration', value: preview.durationMs ? formatTotalDuration(preview.durationMs) : '–' },
    { label: 'Artists', value: preview.tracks.length ? String(previewArtistCount(preview.tracks)) : '–' },
  ];
  const stat = (item: (typeof stats)[number]) => <VStack key={item.label} spacing={2} modifiers={[frame({ maxWidth: Infinity }), accessibilityLabel(`${item.label}, ${item.value}`)]}>
    <Text modifiers={[font({ textStyle: 'title3', weight: 'bold' }), monospacedDigit(), lineLimit(1), minimumScaleFactor(0.7)]}>{item.value}</Text>
    <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted)]}>{item.label}</Text>
  </VStack>;
  return <>
    <Section>
      {large ? <VStack spacing={12}>{stats.map(stat)}</VStack> : <HStack spacing={8} modifiers={[padding({ vertical: 4 })]}>{stats.map(stat)}</HStack>}
    </Section>
    <Section>
      <HStack spacing={8}>
        <Button label="Refresh Sample" systemImage="arrow.clockwise" onPress={editor.refreshPreview} modifiers={[disabled(preview.loading)]} />
        <Spacer />
        {preview.loading && <ProgressView />}
      </HStack>
    </Section>
    <Section footer={blocker && blocker !== preview.label ? <Text modifiers={[foregroundStyle(colors.muted)]}>{blocker}</Text> : undefined}>
      {preview.tracks.length === 0 && <Text modifiers={[foregroundStyle(colors.muted)]}>{preview.label}</Text>}
      {preview.tracks.map(track => <TrackRow key={track.id} track={track} />)}
    </Section>
  </>;
}

// ---------------------------------------------------------------------------
// Shared rows
// ---------------------------------------------------------------------------

/** A choice that sits on the page (a vibe, a decade, a song count): a capsule, filled in the accent when on. */
function Pill({ label, accessibility, on, onPress }: { label: string; accessibility?: string; on: boolean; onPress: () => void }) {
  const colors = useColors();
  const prominent = useProminentTint();
  return <Button onPress={onPress} modifiers={[plainButton, accessibilityLabel(accessibility ?? label), ...on ? [accessibilityAddTraits(['isSelected'])] : []]}>
    <HStack spacing={5} modifiers={[padding({ horizontal: 13, vertical: 8 }), frame({ minHeight: 44 }), fixedSize({ horizontal: true, vertical: false }), background(on ? prominent : colors.chip, shapes.capsule()), hitShape]}>
      {on && <Symbol name="checkmark" size={12} color="#FFFFFF" />}
      <Text modifiers={[font({ textStyle: 'subheadline', weight: on ? 'semibold' : 'regular' }), foregroundStyle(on ? '#FFFFFF' : colors.text), lineLimit(1), fixedSize({ horizontal: true, vertical: false })]}>{label}</Text>
    </HStack>
  </Button>;
}

/**
 * A row of the form whose value is a few of many (genres), as a menu of them, the chosen ones
 * checked, drawn as `SheetPickerRow` draws one: picking one adds or takes it off.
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

/** A text field of the form, its label as the placeholder; `headline` for the mix's name beside its cover. */
function Field({ label, value, onChange, maxLength, headline }: { label: string; value: string; onChange: (value: string) => void; maxLength?: number; headline?: boolean }) {
  const text = useNativeState(value);
  return <TextField text={text} onTextChange={onChange} placeholder={label} maxLength={maxLength}
    modifiers={[accessibilityLabel(label), ...headline ? [font({ textStyle: 'headline' })] : []]} />;
}

/** A small number field at the end of a row; empty is no limit. */
function NumberField({ label, placeholder, value, digits, onChange }: {
  label: string; placeholder: string; value: string; digits: number; onChange: (text: string) => void;
}) {
  const text = useNativeState(value);
  return <TextField text={text} onTextChange={onChange} placeholder={placeholder} maxLength={digits}
    modifiers={[keyboardType('numeric'), multilineTextAlignment('center'), frame({ width: 56 }), accessibilityLabel(label)]} />;
}

/** A range of whole numbers as one row: its name, then the lowest and highest (either may be empty). */
function RangeRow({ label, low, high, digits, ends, onChange }: {
  label: string; low: number | null | undefined; high: number | null | undefined; digits: number; ends: readonly [string, string];
  onChange: (low: number | null, high: number | null) => void;
}) {
  const colors = useColors();
  const show = (value: number | null | undefined) => (value == null ? '' : String(value));
  return <HStack spacing={6}>
    <Text>{label}</Text>
    <Spacer minLength={8} />
    <NumberField label={`${label}, ${ends[0]}`} placeholder={ends[0]} value={show(low)} digits={digits} onChange={next => onChange(parseWhole(next), high ?? null)} />
    <Text modifiers={[foregroundStyle(colors.muted), accessibilityHidden(true)]}>–</Text>
    <NumberField label={`${label}, ${ends[1]}`} placeholder={ends[1]} value={show(high)} digits={digits} onChange={next => onChange(low ?? null, parseWhole(next))} />
  </HStack>;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += size) rows.push(items.slice(index, index + size));
  return rows;
}
