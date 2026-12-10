import { Button, Capsule, Host, Image, Menu, Rectangle, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits, accessibilityHidden, accessibilityHint, accessibilityLabel, animation, Animation, background, blur,
  dynamicTypeSize, font, foregroundStyle, frame, lineLimit, menuIndicator, menuOrder, minimumScaleFactor, onLongPressGesture, onTapGesture, opacity,
  padding, shapes,
} from '@expo/ui/swift-ui/modifiers';
import { memo, useMemo, type ComponentProps } from 'react';
import { StyleSheet, View } from 'react-native';
import { trackActionKey, trackLinks } from '../library/trackActionList';
import { useRunTrackAction } from '../library/trackActions';
import { IconButton, Symbol, hitShape, plainButton } from '../native/Controls';
import { ActionMenu } from '../native/ActionMenu';
import { useNowPlayingMenu } from './useNowPlayingMenu';
import type {
  DeviceButtonProps, LyricButtonProps, LyricsAlternatesButtonProps, PlayerButtonProps, TrackLinksMenuProps, TrackMenuButtonProps,
} from './Controls';
import { lyricAlternates } from '@squirmy/client-core';
import { useColors } from '../theme';
import { lineSpacing, lyricSpans, writtenBy } from './lyrics';

// The heart and menu buttons ignore the safe area: inside the iOS queue's scroll view, where
// the song playing rides with the page, its insets pushed their symbols out of the 44 pt frame
// at accessibility text sizes.
export function PlayerButton({ icon, label, size, color, onPress, style, selected, busy, filled, circle }: PlayerButtonProps) {
  const colors = useColors();
  const { width = 44, height = 44 } = StyleSheet.flatten(style) ?? {};
  if (circle) {
    return <Host ignoreSafeArea="container" style={[styles.icon, style]}>
      <Button onPress={onPress} modifiers={[...circleButton, accessibilityLabel(label), ...(selected ? [accessibilityAddTraits(['isSelected'])] : [])]}>
        <Image systemName={icon as SymbolName} size={circleSymbol} color={color ?? colors.text}
          modifiers={[...circleLook(colors.chip), hitShape, accessibilityHidden(true)]} />
      </Button>
    </Host>;
  }
  return <Host ignoreSafeArea="container" style={[styles.icon, style]}>
    <IconButton symbol={icon} label={label} size={size} color={color ?? colors.text} onPress={onPress} selected={selected} busy={busy} filled={filled}
      width={Number(width)} height={Number(height)} />
  </Host>;
}

/**
 * Now Playing's heart and ⋯ over its backdrop: the symbol on a small translucent circle (the palette's
 * `chip`, stronger with Increase Contrast), as Apple Music's sit on its stage. Not Liquid Glass: they are part of the page, not
 * controls floating over it. A 32 pt circle in the 44 pt target, held at the default text size, as
 * the system's own circular buttons are. The queue's song playing (`NowPlayingCell`, `modules/lists`)
 * draws the same circles.
 */
const circleButton = [plainButton, dynamicTypeSize({ max: 'large' })];
const circleSymbol = 16;
const circleLook = (fill: string) => [frame({ width: 32, height: 32 }), background(fill, shapes.circle()), frame({ width: 44, height: 44 })];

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
 * in three groups (`nowPlayingMenuSections`): a row of symbols for what keeps the song or shares
 * it, one list of where it leads and the player's Playback Speed and Sleep Timer, and last, in
 * red, Block. Its entries go to the native menu as one prop and become items only as it opens.
 */
export function TrackMenuButton({ track, circle = false }: TrackMenuButtonProps) {
  return <TrackMenu track={track} circle={circle} />;
}

const noEntries: [] = [];

// Memoized on the song: the player renders its title row twice (full and compact) and re-renders on every page switch.
const TrackMenu = memo(function TrackMenu({ track, circle }: Pick<TrackMenuButtonProps, 'track'> & { circle: boolean }) {
  const colors = useColors();
  const { entries, select } = useNowPlayingMenu(track);
  // The same modifiers from render to render, so a new menu (a speed or timer changed) is the one prop that changes.
  const modifiers = useMemo(() => [...circle ? circleButton : [plainButton], menuIndicator('hidden'), accessibilityLabel('More options')], [circle]);
  const label = circle
    ? <Image systemName="ellipsis" size={circleSymbol} color={colors.text} modifiers={[...circleLook(colors.chip), hitShape]} />
    : <Image systemName="ellipsis" size={19} color={colors.text} modifiers={[frame({ width: 44, height: 44 }), hitShape]} />;
  return <Host ignoreSafeArea="container" style={styles.icon}>
    <ActionMenu trigger="tap" entries={track ? entries : noEntries} onSelect={select} anchor={label} modifiers={modifiers} />
  </Host>;
});

/**
 * The lyrics' one translate button, as Apple Music has, in Now Playing's compact header beside the
 * heart: a system menu of the lines' translation and romanization, each on or off with a check mark.
 */
export function LyricsAlternatesButton({ available, shown, onToggle }: LyricsAlternatesButtonProps) {
  const colors = useColors();
  return <Host ignoreSafeArea="container" style={styles.icon}>
    {/* A circle as the heart's and the ⋯'s beside it. */}
    <Menu label={<Image systemName="translate" size={circleSymbol} color={colors.text} modifiers={[...circleLook(colors.chip), hitShape]} />}
      modifiers={[...circleButton, menuIndicator('hidden'), menuOrder('fixed'), accessibilityLabel('Translation and romanization')]}>
      {lyricAlternates.filter(({ field }) => available.includes(field)).map(({ field, label }) =>
        <Button key={field} label={label} systemImage={shown[field] ? 'checkmark' : undefined} onPress={() => onToggle(field)} />)}
    </Menu>
  </Host>;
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

/**
 * Where the sound plays. A tap opens the system's AirPlay and Bluetooth picker and a long press
 * Squirmy's Playback Device sheet (`onLongPress`), as Apple Music's button does. VoiceOver reads
 * one button with both: activating it is the tap, its "Playback Devices" action the long press.
 */
export function DeviceButton({ icon, name, highlighted, onPress, onLongPress }: DeviceButtonProps) {
  const colors = useColors();
  const color = highlighted ? colors.accent : colors.muted;
  const label = `Playback device: ${name}`;
  // The footer is a fixed 56 pt tall, so the label stops growing before it overflows it.
  const content = <VStack spacing={5} modifiers={[frame({ maxWidth: Infinity, minHeight: 44 }), hitShape, dynamicTypeSize({ max: 'xxxLarge' }),
    ...onLongPress ? [onTapGesture(onPress), onLongPressGesture(onLongPress, 0.4)] : []]}>
    <Symbol name={icon} size={21} color={color} />
    {/* Named only when the sound goes somewhere other than this phone, as in Apple Music. Shrinks a
        little rather than cut "Only on this device" short at the largest sizes. */}
    {highlighted && <Text modifiers={[foregroundStyle(color), font({ textStyle: 'caption2', weight: 'semibold' }), lineLimit(1),
      minimumScaleFactor(0.8)]}>{name}</Text>}
  </VStack>;
  if (!onLongPress) {
    return <Host style={styles.device}>
      <Button onPress={onPress} modifiers={[plainButton, accessibilityLabel(label)]}>{content}</Button>
    </Host>;
  }
  return <View style={styles.device} accessible accessibilityRole="button" accessibilityLabel={label}
    accessibilityHint="Chooses AirPlay or Bluetooth" accessibilityActions={deviceActions}
    onAccessibilityAction={event => event.nativeEvent.actionName === 'activate' ? onPress() : onLongPress()}>
    <Host style={StyleSheet.absoluteFill}>{content}</Host>
  </View>;
}
const deviceActions = [{ name: 'activate' }, { name: 'devices', label: 'Playback Devices' }];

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
      {/* A step under the line, not the muted grey: under a coming line's dim it still reads ahead. */}
      <Text modifiers={[font({ textStyle: 'title3', weight: 'semibold' }), foregroundStyle(`${colors.text}D9`)]}>{translation}</Text>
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
