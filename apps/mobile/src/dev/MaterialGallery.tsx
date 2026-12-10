import { useRouter } from 'expo-router';
import { useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AppBarTitle, BottomSheet, Button, ButtonGroup, Card, ChoiceDialog, Chip, CircularProgress, ConnectedButtonGroup, ContentScheme, Dialog,
  DropdownMenu, elevation, Fab, IconButton, LinearProgress, ListGroup, ListItem, LoadingIndicator, MaterialShape, MenuAnchor, MenuSheet,
  motion, NavigationBar, QuickActions, SearchBar, SectionHeader, SegmentedButtons, shape, Slider, Switch, Symbol, Text, TextField, TopAppBar, type,
  useAppBarScroll, useM3Colors, useM3Scheme, type M3Role, type TypeRole,
} from '../material';
import { Icon } from '../ui';

const roleRows: readonly (readonly [M3Role, M3Role])[] = [
  ['primary', 'onPrimary'], ['primaryContainer', 'onPrimaryContainer'],
  ['secondary', 'onSecondary'], ['secondaryContainer', 'onSecondaryContainer'],
  ['tertiary', 'onTertiary'], ['tertiaryContainer', 'onTertiaryContainer'],
  ['error', 'onError'], ['errorContainer', 'onErrorContainer'],
  ['surfaceContainerLowest', 'onSurface'], ['surfaceContainerLow', 'onSurface'], ['surfaceContainer', 'onSurface'],
  ['surfaceContainerHigh', 'onSurface'], ['surfaceContainerHighest', 'onSurface'], ['surfaceVariant', 'onSurfaceVariant'],
  ['inverseSurface', 'inverseOnSurface'], ['primaryFixed', 'onPrimaryFixed'], ['outline', 'surface'], ['outlineVariant', 'onSurface'],
];

const coverSeeds = [
  { name: 'Pale Fruit', artwork: { thumbhash: null, color: '#F2A38C' } },
  { name: 'Afterglow Drive', artwork: { thumbhash: null, color: '#5A2A82' } },
  { name: 'Red Mesa', artwork: { thumbhash: null, color: '#B8462E' } },
  { name: 'Fog Signals', artwork: { thumbhash: null, color: '#3E7C8C' } },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <View style={styles.section}>
    <SectionHeader title={title} />
    <View style={styles.sectionBody}>{children}</View>
  </View>;
}

function Row({ children }: { children: ReactNode }) {
  return <View style={styles.row}>{children}</View>;
}

function Swatches() {
  const colors = useM3Colors();
  return <View style={styles.swatches}>
    {roleRows.map(([role, on]) => <View key={role} style={[styles.swatch, { backgroundColor: colors[role] }]}>
      <Text variant="labelMedium" color={colors[on]} numberOfLines={1}>{role}</Text>
      <Text variant="labelSmall" color={colors[on]}>{colors[role]}</Text>
    </View>)}
  </View>;
}

function SpringDemo({ name, spring }: { name: string; spring: (typeof motion.spatial)['fast'] }) {
  const colors = useM3Colors();
  const x = useSharedValue(0);
  const moved = useRef(false);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return <Pressable accessibilityRole="button" accessibilityLabel={`Play ${name}`} style={styles.springTrack} onPress={() => {
    moved.current = !moved.current;
    x.value = withSpring(moved.current ? 200 : 0, spring);
  }}>
    <Animated.View style={[styles.springDot, { backgroundColor: colors.primary }, style]} />
    <Text variant="labelMedium" color={colors.onSurfaceVariant}>{name}</Text>
  </Pressable>;
}

export function MaterialGallery() {
  const router = useRouter();
  const colors = useM3Colors();
  const { source, dark } = useM3Scheme();
  const { bottom } = useSafeAreaInsets();
  const { scrollY, onScroll } = useAppBarScroll();
  const [toggle, setToggle] = useState(true);
  const [heart, setHeart] = useState(false);
  const [view, setView] = useState<'songs' | 'albums' | 'artists'>('songs');
  const [repeat, setRepeat] = useState<string[]>(['shuffle']);
  const [quality, setQuality] = useState<'low' | 'high' | 'lossless'>('high');
  const [chips, setChips] = useState<string[]>(['Albums']);
  const [switchOn, setSwitchOn] = useState(true);
  const [slider, setSlider] = useState(0.4);
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState(false);
  const [choice, setChoice] = useState(false);
  const [field, setField] = useState('');
  const [sheet, setSheet] = useState(false);
  const [menu, setMenu] = useState(false);
  const [dropdown, setDropdown] = useState(false);
  const [tab, setTab] = useState('home');
  const [sort, setSort] = useState('Recently added');
  const anchor = useRef<ComponentRef<typeof View>>(null);

  return <View style={[styles.root, { backgroundColor: colors.surface }]}>
    <Animated.ScrollView onScroll={onScroll} scrollEventThrottle={16} contentContainerStyle={{ paddingBottom: bottom + 96 }}>
      <AppBarTitle title="Material gallery" subtitle={`${source} scheme · ${dark ? 'dark' : 'light'}`} />

      <Section title="Colour roles"><Swatches /></Section>

      <Section title="Content colour">
        <Text variant="bodyMedium" color={colors.onSurfaceVariant}>Schemes grown from a cover (SchemeContent).</Text>
        {coverSeeds.map(cover => <ContentScheme key={cover.name} artwork={cover.artwork}><CoverSchemeCard name={cover.name} /></ContentScheme>)}
      </Section>

      <Section title="Type scale">
        {(Object.keys(type) as TypeRole[]).filter(role => !role.endsWith('Emphasized')).map(role => <View key={role} style={styles.typeRow}>
          <Text variant={role} numberOfLines={1}>{role}</Text>
          <Text variant={`${role}Emphasized` as TypeRole} numberOfLines={1} color={colors.primary}>Emphasized</Text>
        </View>)}
      </Section>

      <Section title="Shape">
        <View style={styles.wrap}>
          {(Object.entries(shape) as [string, number][]).map(([name, radius]) => <View key={name} style={styles.shapeCell}>
            <View style={[styles.shape, { borderRadius: Math.min(radius, 36), backgroundColor: colors.primaryContainer }]} />
            <Text variant="labelSmall" color={colors.onSurfaceVariant}>{name}</Text>
          </View>)}
        </View>
        <Row>
          <MaterialShape name="Cookie9Sided" size={72} color={colors.primaryContainer} />
          <MaterialShape name="Clover4Leaf" size={72} color={colors.secondaryContainer} />
          <MaterialShape name="SoftBurst" size={72} color={colors.tertiaryContainer}>
            <Icon name="music.note" size={28} color={colors.onTertiaryContainer} />
          </MaterialShape>
        </Row>
      </Section>

      <Section title="Motion (tap)">
        <SpringDemo name="spatial.fast" spring={motion.spatial.fast} />
        <SpringDemo name="spatial.default" spring={motion.spatial.default} />
        <SpringDemo name="spatial.slow" spring={motion.spatial.slow} />
        <SpringDemo name="effects.default" spring={motion.effects.default} />
      </Section>

      <Section title="Elevation">
        <View style={styles.wrap}>
          {(Object.entries(elevation) as [string, number][]).map(([name, level]) => <View key={name} style={[styles.elevation, { elevation: level, backgroundColor: colors.surfaceContainerLow }]}>
            <Text variant="labelSmall">{name}</Text>
          </View>)}
        </View>
      </Section>

      <Section title="Icons">
        <Row>
          {['home', 'library_music', 'search', 'favorite', 'play_arrow', 'queue_music', 'download', 'more_vert'].map(name => <Symbol key={name} name={name} color={colors.onSurface} />)}
        </Row>
        <Row>
          {['home', 'library_music', 'search', 'favorite', 'play_arrow', 'queue_music', 'download', 'more_vert'].map(name => <Symbol key={name} name={name} color={colors.primary} filled />)}
        </Row>
      </Section>

      <Section title="Buttons">
        <Row>
          <Button label="Filled" onPress={() => undefined} />
          <Button label="Tonal" variant="tonal" onPress={() => undefined} />
          <Button label="Outlined" variant="outlined" onPress={() => undefined} />
        </Row>
        <Row>
          <Button label="Text" variant="text" onPress={() => undefined} />
          <Button label="Elevated" variant="elevated" icon="plus" onPress={() => undefined} />
          <Button label="Disabled" disabled />
        </Row>
        <Row>
          <Button label="Signing in…" busy onPress={() => undefined} />
          <Button label="Delete" destructive onPress={() => undefined} />
          <Button label="Remove" variant="text" destructive onPress={() => undefined} />
        </Row>
        <Row>
          <Button label="XS" size="xs" icon="play.fill" onPress={() => undefined} />
          <Button label="Small" size="s" icon="play.fill" onPress={() => undefined} />
          <Button label="Medium" size="m" icon="play.fill" onPress={() => undefined} />
        </Row>
        <Button label="Large" size="l" icon="shuffle" variant="tonal" onPress={() => undefined} />
        <Row>
          <Button label={toggle ? 'Following' : 'Follow'} variant="tonal" selected={toggle} onPress={() => setToggle(!toggle)} />
          <Button label="Square" shape="square" variant="outlined" onPress={() => undefined} />
        </Row>
        <Button label="Full width" fill size="m" onPress={() => undefined} />
      </Section>

      <Section title="Icon buttons">
        <Row>
          <IconButton icon="ellipsis" accessibilityLabel="More" onPress={() => undefined} />
          <IconButton icon="shuffle" variant="filled" accessibilityLabel="Shuffle" onPress={() => undefined} />
          <IconButton icon="repeat" variant="tonal" accessibilityLabel="Repeat" onPress={() => undefined} />
          <IconButton icon="plus" variant="outlined" accessibilityLabel="Add" onPress={() => undefined} />
          <IconButton icon="heart" variant="standard" selected={heart} accessibilityLabel="Like" onPress={() => setHeart(!heart)} />
        </Row>
        <Row>
          <IconButton icon="backward.end.fill" size="m" variant="tonal" accessibilityLabel="Previous" onPress={() => undefined} />
          <IconButton icon="play.fill" size="l" width="wide" variant="filled" shape="square" accessibilityLabel="Play" onPress={() => undefined} />
          <IconButton icon="forward.end.fill" size="m" variant="tonal" accessibilityLabel="Next" onPress={() => undefined} />
        </Row>
      </Section>

      <Section title="Button groups">
        <ButtonGroup>
          <Button label="Play" icon="play.fill" onPress={() => undefined} />
          <Button label="Shuffle" icon="shuffle" variant="tonal" onPress={() => undefined} />
          <IconButton icon="arrow.down.circle" variant="tonal" accessibilityLabel="Download" onPress={() => undefined} />
        </ButtonGroup>
        <ConnectedButtonGroup fill value={view} onChange={setView} options={[
          { key: 'songs', label: 'Songs' }, { key: 'albums', label: 'Albums' }, { key: 'artists', label: 'Artists' },
        ]} />
        <ConnectedButtonGroup multiple value={repeat} onChange={setRepeat} options={[
          { key: 'shuffle', icon: 'shuffle', accessibilityLabel: 'Shuffle' }, { key: 'repeat', icon: 'repeat', accessibilityLabel: 'Repeat' },
          { key: 'autoplay', icon: 'infinity', accessibilityLabel: 'Autoplay' },
        ]} />
        <SegmentedButtons fill value={quality} onChange={setQuality} options={[
          { key: 'low', label: 'Low' }, { key: 'high', label: 'High' }, { key: 'lossless', label: 'Lossless' },
        ]} />
      </Section>

      <Section title="Chips">
        <View style={styles.wrap}>
          {['Playlists', 'Albums', 'Artists', 'Songs'].map(label => <Chip key={label} label={label} selected={chips.includes(label)}
            onPress={() => setChips(current => current.includes(label) ? current.filter(item => item !== label) : [...current, label])} />)}
        </View>
        <View style={styles.wrap}>
          <Chip kind="assist" label="Add to playlist" icon="text.badge.plus" />
          <Chip kind="input" label="Glass Orchard" selected onRemove={() => undefined} />
          <Chip kind="suggestion" label="synthwave" />
        </View>
      </Section>

      <Section title="Cards">
        <Card><View style={styles.cardBody}><Text variant="titleMedium">Filled card</Text><Text variant="bodyMedium" color={colors.onSurfaceVariant}>surfaceContainerHighest</Text></View></Card>
        <Card variant="elevated" onPress={() => undefined}><View style={styles.cardBody}><Text variant="titleMedium">Elevated card</Text><Text variant="bodyMedium" color={colors.onSurfaceVariant}>Pressable</Text></View></Card>
        <Card variant="outlined"><View style={styles.cardBody}><Text variant="titleMedium">Outlined card</Text></View></Card>
      </Section>

      <Section title="Lists">
        <ListItem headline="One line" leading={{ icon: 'music.note' }} onPress={() => undefined} />
        <ListItem headline="Afterglow Drive" supporting="Neon Harbor · 2019" leading={{ artwork: null }} trailing="4:12" onPress={() => undefined} />
        <ListItem headline="Three lines" overline="Overline" supporting="Supporting text that wraps onto a second line when it is long enough to need it."
          supportingLines={2} leading={{ avatar: 'Glass Orchard' }} trailing={<IconButton icon="ellipsis" accessibilityLabel="More" />} onPress={() => undefined} />
        <ListItem headline="Selected row" supporting="secondaryContainer" selected leading={{ icon: 'waveform' }} onPress={() => undefined} />
        <SectionHeader variant="list" title="Segmented group" />
        <ListGroup style={styles.group}>
          <ListItem headline="Streaming quality" supporting="High" leading={{ icon: 'waveform' }} onPress={() => undefined} />
          <ListItem headline="Crossfade" trailing={<Switch value={switchOn} onValueChange={setSwitchOn} accessibilityLabel="Crossfade" />} leading={{ icon: 'shuffle' }} />
          <ListItem headline="Downloads" supporting="12 albums" leading={{ icon: 'arrow.down.circle' }} onPress={() => undefined} />
        </ListGroup>
      </Section>

      <Section title="Search">
        <SearchBar value={query} onChangeText={setQuery} placeholder="Songs, albums, artists" onBack={() => setQuery('')}
          trailing={<IconButton icon="person.crop.circle" accessibilityLabel="Account" />} />
      </Section>

      <Section title="Text fields">
        <TextField label="Username" value={field} onChangeText={setField} supportingText="Letters, numbers and dots" />
        <TextField label="Password" value="" secureTextEntry error supportingText="That password isn’t right."
          trailing={{ icon: 'eye', accessibilityLabel: 'Show password', onPress: () => undefined }} />
        <TextField label="Search" leadingIcon="magnifyingglass" />
        <TextField label="Description" multiline maxLength={200} counter supportingText="Wraps, and counts towards its limit" />
      </Section>

      <Section title="Selection controls (Compose)">
        <Row><Switch value={switchOn} onValueChange={setSwitchOn} accessibilityLabel="Switch" /><Switch value={!switchOn} onValueChange={next => setSwitchOn(!next)} accessibilityLabel="Switch 2" /><Switch value disabled onValueChange={() => undefined} /></Row>
        <Slider value={slider} onValueChange={setSlider} accessibilityLabel="Volume" />
        <Slider value={slider} steps={9} onValueChange={setSlider} accessibilityLabel="Stepped" />
      </Section>

      <Section title="Progress (Compose)">
        <Row><LoadingIndicator /><LoadingIndicator contained /><CircularProgress progress={null} /><CircularProgress progress={slider} wavy /></Row>
        <LinearProgress progress={null} />
        <LinearProgress progress={slider} />
        <LinearProgress progress={slider} wavy />
      </Section>

      <Section title="Overlays">
        <Row>
          <Button label="Dialog" variant="tonal" onPress={() => setDialog(true)} />
          <Button label="Choice" variant="tonal" onPress={() => setChoice(true)} />
          <Button label="Sheet" variant="tonal" onPress={() => setSheet(true)} />
          <Button label="Menu sheet" variant="tonal" onPress={() => setMenu(true)} />
        </Row>
        <View style={styles.bleed}><QuickActions actions={[
          { key: 'play', title: 'Play', icon: 'play.fill', onPress: () => undefined },
          { key: 'shuffle', title: 'Shuffle', icon: 'shuffle', onPress: () => undefined },
          { key: 'next', title: 'Play next', icon: 'text.line.first.and.arrowtriangle.forward', onPress: () => undefined },
        ]} /></View>
        <Row>
          <MenuAnchor anchorRef={anchor}>
            <Button label={sort} variant="outlined" icon="arrow.up.arrow.down" onPress={() => setDropdown(true)} />
          </MenuAnchor>
        </Row>
      </Section>

      <Section title="FAB">
        <Row>
          <Fab icon="plus" accessibilityLabel="New playlist" />
          <Fab icon="shuffle" size="medium" color="tertiaryContainer" accessibilityLabel="Shuffle" />
        </Row>
        <Fab icon="plus" label="New playlist" color="primary" />
      </Section>

      <Section title="Navigation bar">
        <NavigationBar selected={tab} onSelect={setTab} style={styles.navSample} items={[
          { key: 'home', label: 'Home', icon: 'music.note.house' },
          { key: 'library', label: 'Library', icon: 'music.note.list' },
          { key: 'search', label: 'Search', icon: 'magnifyingglass' },
        ]} />
      </Section>

      <Section title="Performance">
        <Button label="Row benchmark: React Native" variant="tonal" onPress={() => router.push('/dev/material-bench?mode=rn')} />
        <Button label="Row benchmark: Compose Host per row" variant="tonal" onPress={() => router.push('/dev/material-bench?mode=compose')} />
      </Section>
    </Animated.ScrollView>

    <TopAppBar title="Material gallery" variant="large" scrollY={scrollY}
      navigation={{ accessibilityLabel: 'Back', onPress: () => router.back() }}
      actions={[{ icon: 'magnifyingglass', accessibilityLabel: 'Search', onPress: () => undefined }]} />

    <Dialog visible={dialog} title="Remove download?" text="Pale Fruit will no longer be kept on this phone."
      confirm={{ label: 'Remove', destructive: true, onPress: () => setDialog(false) }} dismiss={{ label: 'Cancel', onPress: () => setDialog(false) }}
      onDismiss={() => setDialog(false)} />
    <ChoiceDialog visible={choice} title="Streaming quality" value={quality} onChange={setQuality} onDismiss={() => setChoice(false)}
      options={[{ value: 'low', label: 'Low' }, { value: 'high', label: 'High', description: 'AAC 256 kbps' }, { value: 'lossless', label: 'Lossless' }]} />
    {sheet && <BottomSheet title="Bottom sheet" onDismiss={() => setSheet(false)}>
      <View style={styles.sheetBody}>
        <Text variant="titleLarge">Bottom sheet</Text>
        <Text variant="bodyMedium" color={colors.onSurfaceVariant}>React Native content in Compose's modal sheet: drag it down, tap the scrim, or swipe back.</Text>
        <Button label="Done" fill onPress={() => setSheet(false)} />
      </View>
    </BottomSheet>}
    {menu && <MenuSheet title="Pale Fruit" message="Glass Orchard · 2024" onClose={() => setMenu(false)} entries={[
      { title: 'Play', icon: 'play.fill', quick: true, onPress: () => undefined },
      { title: 'Shuffle', icon: 'shuffle', quick: true, onPress: () => undefined },
      { title: 'Play next', icon: 'text.line.first.and.arrowtriangle.forward', quick: true, onPress: () => undefined },
      { title: 'Add to queue', icon: 'text.line.last.and.arrowtriangle.forward', quick: true, onPress: () => undefined },
      { title: 'Add to playlist…', icon: 'text.badge.plus', onPress: () => undefined },
      { title: 'Download', subtitle: 'FLAC · 24-bit', icon: 'arrow.down.circle', onPress: () => undefined },
      { title: 'Go to artist', icon: 'music.mic', onPress: () => undefined },
      { title: 'Remove from library', icon: 'trash', destructive: true, onPress: () => undefined },
    ]} />}
    <DropdownMenu anchor={anchor} visible={dropdown} onDismiss={() => setDropdown(false)}
      entries={[
        ...['Recently added', 'Title', 'Artist', 'Release date'].map(title => ({ title, selected: title === sort, onPress: () => setSort(title) })),
        { title: 'Folders', heading: 'Browse by', onPress: () => undefined },
        { title: 'Genres', onPress: () => undefined },
      ]} />
  </View>;
}

function CoverSchemeCard({ name }: { name: string }) {
  const colors = useM3Colors();
  return <View style={[styles.coverCard, { backgroundColor: colors.surfaceContainer }]}>
    <View style={[styles.coverArt, { backgroundColor: colors.primaryContainer }]}>
      <Icon name="music.note" size={28} color={colors.onPrimaryContainer} />
    </View>
    <View style={styles.coverText}>
      <Text variant="titleMediumEmphasized">{name}</Text>
      <Text variant="bodyMedium" color={colors.onSurfaceVariant}>Content scheme</Text>
    </View>
    <IconButton icon="play.fill" variant="filled" accessibilityLabel={`Play ${name}`} onPress={() => undefined} />
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  section: { paddingTop: 16 },
  sectionBody: { paddingHorizontal: 16, gap: 12 },
  // A sample sized from the window (QuickActions) spans the page, as in a sheet.
  bleed: { marginHorizontal: -16 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  swatch: { width: '48%', padding: 10, borderRadius: 12, gap: 2 },
  typeRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
  shapeCell: { alignItems: 'center', gap: 4, width: 72 },
  shape: { width: 56, height: 56 },
  springTrack: { height: 48, justifyContent: 'center', paddingLeft: 248 },
  springDot: { position: 'absolute', left: 0, width: 32, height: 32, borderRadius: 16 },
  elevation: { width: 92, height: 56, borderRadius: 12, alignItems: 'center', justifyContent: 'center', margin: 4 },
  cardBody: { padding: 16, gap: 4 },
  group: { marginHorizontal: -0 },
  navSample: { marginHorizontal: -16 },
  sheetBody: { paddingHorizontal: 24, paddingBottom: 24, gap: 16 },
  coverCard: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 16 },
  coverArt: { width: 56, height: 56, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  coverText: { flex: 1 },
});
