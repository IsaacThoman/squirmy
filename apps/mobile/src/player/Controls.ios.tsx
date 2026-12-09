import { Button, Capsule, Divider, Host, Image, Menu, Rectangle, Section, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits, accessibilityHint, accessibilityLabel, animation, Animation, blur, dynamicTypeSize, font, foregroundStyle, frame,
  lineLimit, menuIndicator, menuOrder, minimumScaleFactor, opacity, padding,
} from '@expo/ui/swift-ui/modifiers';
import { memo, type ComponentProps } from 'react';
import { StyleSheet, View } from 'react-native';
import { trackActionKey, trackLinks } from '../library/trackActionList';
import { useRunTrackAction, useTrackActions } from '../library/trackActions';
import { usePlaybackActions, usePlaybackSpeed, useSleepTimer } from '../playback';
import { IconButton, Symbol, hitShape, plainButton } from '../native/Controls';
import { playerMenuSections, type PlayerMenuItem } from './playerMenu';
import { titleCase } from '../dialogButtons';
import type { DeviceButtonProps, LyricButtonProps, PlayerButtonProps, TrackLinksMenuProps, TrackMenuButtonProps } from './Controls';
import { useColors } from '../theme';
import { PLAYBACK_SPEEDS } from './speed';
import { lineSpacing, lyricSpans, writtenBy } from './lyrics';

// The heart and menu buttons ignore the safe area: inside the iOS queue's scroll view, where
// the song playing rides with the page, its insets pushed their symbols out of the 44 pt frame
// at accessibility text sizes.
export function PlayerButton({ icon, label, size, color, onPress, style, selected, busy, filled }: PlayerButtonProps) {
  const colors = useColors();
  const { width = 44, height = 44 } = StyleSheet.flatten(style) ?? {};
  return <Host ignoreSafeArea="container" style={[styles.icon, style]}>
    <IconButton symbol={icon} label={label} size={size} color={color ?? colors.text} onPress={onPress} selected={selected} busy={busy} filled={filled}
      width={Number(width)} height={Number(height)} />
  </Host>;
}

/** The grabber, 14 pt from the top of a 44 pt target that reaches below the 32 pt row it is drawn in. */
export function CollapseButton({ onPress }: { onPress: () => void }) {
  const colors = useColors();
  return <Host style={{ width: 105, height: 44 }}>
    <Button onPress={onPress} modifiers={[plainButton, accessibilityLabel('Collapse player')]}>
      <Capsule modifiers={[foregroundStyle(colors.grabber), frame({ width: 32, height: 4 }), padding({ top: 14 }),
        frame({ width: 105, height: 44, alignment: 'top' }), hitShape]} />
    </Button>
  </Host>;
}

/**
 * Now Playing's ⋯: a system menu in fixed order (it never turns upside down when it opens upward)
 * and in groups, as Apple's menus are: playing the song, then the player's own Playback Speed and
 * Sleep Timer, so both are in reach without scrolling, then the library, sharing, where the song
 * leads, and last, in red, blocking. The entries stay mounted with the player (it is mounted while
 * collapsed), so neither opening nor settling open renders them.
 */
export function TrackMenuButton({ track }: TrackMenuButtonProps) {
  return <TrackMenu track={track} />;
}

// Memoized on the song: the player renders its title row twice (full and compact) and re-renders on
// every page switch, which re-rendered every entry of both menus.
const TrackMenu = memo(function TrackMenu({ track }: Pick<TrackMenuButtonProps, 'track'>) {
  const colors = useColors();
  return <Host ignoreSafeArea="container" style={styles.icon}>
    <Menu label={<Image systemName="ellipsis" size={19} color={colors.text} modifiers={[frame({ width: 44, height: 44 }), hitShape]} />}
      modifiers={[plainButton, menuIndicator('hidden'), menuOrder('fixed'), accessibilityLabel('More options')]}>
      {track ? <PlayerMenuEntries track={track} /> : null}
    </Menu>
  </Host>;
});

function PlayerMenuEntries({ track }: { track: NonNullable<TrackMenuButtonProps['track']> }) {
  const actions = useTrackActions(track);
  const run = useRunTrackAction(false);
  const sections = playerMenuSections(actions);
  const [play, ...rest] = sections[0]?.group === 'play' ? sections : [null, ...sections];
  return <>
    {play && <Section>{play.items.map(item => <MenuItem key={item.key} item={item} onRun={run} />)}</Section>}
    <PlaybackOptions />
    {rest.map(section => section && <Section key={section.group}>
      {section.items.map(item => <MenuItem key={item.key} item={item} onRun={run} />)}
    </Section>)}
  </>;
}

function MenuItem({ item, onRun }: { item: PlayerMenuItem; onRun: (action: PlayerMenuItem['action']) => void }) {
  const icon = (item.checked ? 'checkmark' : item.icon) as SymbolName | undefined;
  if (item.children) {
    return <Menu label={item.title} systemImage={icon}>
      {item.children.map(child => <MenuItem key={child.key} item={child} onRun={onRun} />)}
    </Menu>;
  }
  const role = item.destructive ? 'destructive' : undefined;
  if (item.subtitle && icon) {
    return <Button role={role} onPress={() => onRun(item.action)}>
      <Text>{item.title}</Text>
      <Text>{item.subtitle}</Text>
      <Image systemName={icon} />
    </Button>;
  }
  if (item.subtitle) {
    return <Button role={role} onPress={() => onRun(item.action)}>
      <Text>{item.title}</Text>
      <Text>{item.subtitle}</Text>
    </Button>;
  }
  return <Button role={role} label={item.title} systemImage={icon} onPress={() => onRun(item.action)} />;
}

/** Playback Speed and Sleep Timer, a group of their own under the play entries. */
function PlaybackOptions() {
  const speed = usePlaybackSpeed();
  const sleep = useSleepTimer();
  const actions = usePlaybackActions();
  if (!speed.available && !sleep.canSet) return null;
  return <Section>
    {/* The setting's value under its name, as a system menu's subtitle, so neither wraps. */}
    {speed.available && <Menu label={<>
      <Text>Playback Speed</Text>
      <Text>{`${speed.rate}×`}</Text>
      <Image systemName="gauge.with.dots.needle.67percent" />
    </>}>
      {PLAYBACK_SPEEDS.map(value => <Button key={value} label={`${value}×`}
        systemImage={value === speed.rate ? 'checkmark' : undefined} onPress={() => speed.setRate(value)} />)}
    </Menu>}
    {sleep.canSet && <Menu label={sleep.label ? <>
      <Text>Sleep Timer</Text>
      <Text>{sleep.label}</Text>
      <Image systemName="moon.zzz" />
    </> : 'Sleep Timer'} systemImage={sleep.label ? undefined : 'moon.zzz'}
      modifiers={sleep.spoken ? [accessibilityLabel(sleep.spoken)] : []}>
      {sleep.choices.map(choice => <Button key={choice.id} label={titleCase(choice.label)}
        systemImage={choice.id === sleep.chosen ? 'checkmark' : undefined} onPress={() => actions.setSleepTimer(choice.request)} />)}
      {sleep.timer && <Divider />}
      {sleep.timer && <Button label="Turn Off Timer" systemImage="moon.zzz" onPress={() => actions.setSleepTimer(null)} />}
    </Menu>}
  </Section>;
}

/**
 * The title and artist as drawn by React Native, with a system menu over them, as in Apple
 * Music: "Go to album" and "Go to artist" (one for each credited artist), each naming where it
 * goes, and only for pages that exist. Choosing one closes Now Playing and opens the page.
 */
export function TrackLinksMenu({ track, accessibilityLabel: label, children }: TrackLinksMenuProps) {
  if (!track || !trackLinks(track).length) return <>{children}</>;
  return <View style={styles.links}>
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{children}</View>
    <LinksMenu track={track} label={label} />
  </View>;
}

/** The menu over the title, memoized apart from the title it covers (see `TrackMenu`). */
const LinksMenu = memo(function LinksMenu({ track, label }: { track: NonNullable<TrackLinksMenuProps['track']>; label: string }) {
  const run = useRunTrackAction(false);
  const links = trackLinks(track);
  return <Host style={StyleSheet.absoluteFill}>
    <Menu label={<Rectangle modifiers={[foregroundStyle('transparent'), frame({ maxWidth: Infinity, maxHeight: Infinity }), hitShape]} />}
      // The album first, then the artists, whichever way the menu opens.
      modifiers={[plainButton, menuIndicator('hidden'), menuOrder('fixed'), accessibilityLabel(label), accessibilityHint('Shows the album and artist')]}>
      {links.map(link => <Button key={trackActionKey(link)} onPress={() => run(link)}>
        <Text>{link.id === 'album' ? 'Go to album' : 'Go to artist'}</Text>
        <Text>{link.subtitle ?? ''}</Text>
        <Image systemName={link.icon as SymbolName} />
      </Button>)}
    </Menu>
  </Host>;
});

type SymbolName = ComponentProps<typeof Image>['systemName'];

export function DeviceButton({ icon, name, highlighted, onPress }: DeviceButtonProps) {
  const colors = useColors();
  const color = highlighted ? colors.accent : colors.muted;
  return <Host style={styles.device}>
    <Button onPress={onPress} modifiers={[plainButton, accessibilityLabel(`Playback device: ${name}`)]}>
      {/* The footer is a fixed 56 pt tall, so the label stops growing before it overflows it. */}
      <VStack spacing={5} modifiers={[frame({ maxWidth: Infinity, minHeight: 44 }), hitShape, dynamicTypeSize({ max: 'xxxLarge' })]}>
        <Symbol name={icon} size={21} color={color} />
        {/* Named only when the sound goes somewhere other than this phone, as in Apple Music. Shrinks a
            little rather than cut "Only on this device" short at the largest sizes. */}
        {highlighted && <Text modifiers={[foregroundStyle(color), font({ textStyle: 'caption2', weight: 'semibold' }), lineLimit(1),
          minimumScaleFactor(0.8)]}>{name}</Text>}
      </VStack>
    </Button>
  </Host>;
}

/**
 * One line of lyrics: the line in large bold type, and under it, apart and quieter, its
 * romanization and translation when they are shown. The line is always one text of runs
 * (`lyricSpans`), lit word by word while it is sung, so it wraps the same before, while and after
 * it is sung and is never drawn twice; the runs under it never change its length.
 */
export function LyricButton({ line, active, onPress, opacity: shown, blur: blurred = 0, words, sung = 0, translation }: LyricButtonProps) {
  const colors = useColors();
  // Given a look, the line is drawn in the text color and dimmed by opacity, so a line coming
  // into song brightens and sharpens in one ease, with the rest of the lines.
  const look = shown === undefined ? [] : [
    blur(blurred), opacity(shown),
    animation(Animation.easeInOut({ duration: 0.42 }), shown * 100 + blurred),
  ];
  const spelled = Boolean(active && words?.length);
  const spans = lyricSpans(line, words, spelled ? sung : null);
  // Only the words take a tap, so a tap beside or between lines can bring the controls back without seeking.
  const layout = [hitShape, frame({ maxWidth: Infinity, alignment: 'leading' as const }), padding({ bottom: lineSpacing }), ...look];
  // A line timed word by word is always runs, sung or not, so its text never turns from a plain
  // string into runs (which printed it twice); one without word times is never anything but its string.
  const runs = words?.length ? spans.map((span, index) => <Text key={index}
    modifiers={span.sung ? [] : [foregroundStyle(comingColor(colors.text))]}>{span.text}</Text>) : line;
  const lineLook = [
    foregroundStyle(active || shown !== undefined ? colors.text : colors.quiet), font({ textStyle: 'largeTitle', weight: 'bold' }),
    ...(spelled ? [animation(Animation.easeOut({ duration: 0.24 }), sung)] : []),
  ];
  // A line without a translation or romanization is the one text (as many views as before);
  // with them, they stack under it apart.
  const body = translation
    ? <VStack alignment="leading" spacing={6} modifiers={layout}>
      <Text modifiers={lineLook}>{runs}</Text>
      <Text modifiers={[font({ textStyle: 'title3', weight: 'semibold' }), foregroundStyle(colors.muted)]}>{translation}</Text>
    </VStack>
    : <Text modifiers={[...lineLook, ...layout]}>{runs}</Text>;
  return <View style={styles.lyricRow}>
    <Host ignoreSafeArea="container" matchContents={{ vertical: true }}>
      {onPress ? <Button onPress={onPress} modifiers={[
        plainButton, accessibilityHint('Seek to this line'),
        ...(active ? [accessibilityAddTraits(['isSelected'])] : []),
      ]}>{body}</Button> : body}
    </Host>
  </View>;
}

/** The words of the sung line still to come: the text's color, dimmed, over the player's backdrop. */
const comingColor = (text: string) => `${text}73`;

/** "Written By" after the last line, quieter and smaller than the lyrics. */
export function LyricCredits({ credits, opacity: shown }: { credits: string; opacity: number }) {
  const colors = useColors();
  return <View style={styles.lyricRow}>
    <Host ignoreSafeArea="container" matchContents={{ vertical: true }}>
      <Text modifiers={[
        foregroundStyle(colors.text), font({ textStyle: 'subheadline', weight: 'semibold' }), opacity(shown),
        frame({ maxWidth: Infinity, alignment: 'leading' }), padding({ top: 8, bottom: 20 }),
      ]}>{writtenBy(credits)}</Text>
    </Host>
  </View>;
}

const styles = StyleSheet.create({
  icon: { width: 44, height: 44 },
  device: { height: 56 },
  // At least 44 pt to touch, however short the lines.
  links: { minHeight: 44, justifyContent: 'center' },
  lyricRow: { width: '100%', maxWidth: 530 },
});
