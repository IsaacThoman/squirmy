import { Button, Capsule, Divider, Host, Image, Menu, Rectangle, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits, accessibilityHint, accessibilityLabel, animation, Animation, blur, dynamicTypeSize, font, foregroundStyle, frame,
  lineLimit, menuIndicator, menuOrder, minimumScaleFactor, opacity, padding,
} from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';
import { StyleSheet, View } from 'react-native';
import { trackActionKey, trackLinks } from '../library/trackActionList';
import { useRunTrackAction } from '../library/trackActions';
import { usePlaybackActions, usePlaybackSpeed, useSleepTimer } from '../playback';
import { IconButton, Symbol, TrackMenu, hitShape, plainButton } from '../native/Controls';
import type { DeviceButtonProps, LyricButtonProps, PlayerButtonProps, TrackLinksMenuProps, TrackMenuButtonProps } from './Controls';
import { useColors } from '../theme';
import { PLAYBACK_SPEEDS } from './speed';
import { lineSpacing, writtenBy } from './lyrics';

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

export function TrackMenuButton({ track }: TrackMenuButtonProps) {
  const colors = useColors();
  return <Host ignoreSafeArea="container" style={styles.icon}>
    <TrackMenu track={track} label="Song options" color={colors.text}><PlaybackSpeedMenu /><SleepTimerMenu /></TrackMenu>
  </Host>;
}

function PlaybackSpeedMenu() {
  const { available, rate, setRate } = usePlaybackSpeed();
  if (!available) return null;
  return <>
    <Divider />
    <Menu label={`Playback speed, ${rate}×`}>
      {PLAYBACK_SPEEDS.map(value => <Button key={value} label={`${value}×`}
        systemImage={value === rate ? 'checkmark' : undefined} onPress={() => setRate(value)} />)}
    </Menu>
  </>;
}

/**
 * Sleep timer, at the end of Now Playing's ellipsis menu as in Apple Music: the lengths and the
 * ends to stop at, a check mark on the one set, and Turn off timer while one is. The timer is
 * the session's, so it stops whichever device plays. Absent when the server does not take one.
 */
function SleepTimerMenu() {
  const sleep = useSleepTimer();
  const actions = usePlaybackActions();
  if (!sleep.canSet) return null;
  return <>
    <Divider />
    <Menu label={sleep.label ? `Sleep timer, ${sleep.label}` : 'Sleep timer'} systemImage="moon.zzz"
      modifiers={sleep.spoken ? [accessibilityLabel(sleep.spoken)] : []}>
      {sleep.choices.map(choice => <Button key={choice.id} label={choice.label}
        systemImage={choice.id === sleep.chosen ? 'checkmark' : undefined} onPress={() => actions.setSleepTimer(choice.request)} />)}
      {sleep.timer && <Divider />}
      {sleep.timer && <Button label="Turn off timer" systemImage="moon.zzz" onPress={() => actions.setSleepTimer(null)} />}
    </Menu>
  </>;
}

/**
 * The title and artist as drawn by React Native, with a system menu over them, as in Apple
 * Music: "Go to album" and "Go to artist" (one for each credited artist), each naming where it
 * goes, and only for pages that exist. Choosing one closes Now Playing and opens the page.
 */
export function TrackLinksMenu({ track, accessibilityLabel: label, children }: TrackLinksMenuProps) {
  const run = useRunTrackAction(false);
  const links = track ? trackLinks(track) : [];
  if (!links.length) return <>{children}</>;
  return <View style={styles.links}>
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{children}</View>
    <Host style={StyleSheet.absoluteFill}>
      <Menu label={<Rectangle modifiers={[foregroundStyle('transparent'), frame({ maxWidth: Infinity, maxHeight: Infinity }), hitShape]} />}
        // The album first, then the artists, whichever way the menu opens.
        modifiers={[plainButton, menuIndicator('hidden'), menuOrder('fixed'), accessibilityLabel(label), accessibilityHint('Shows the album and artist')]}>
        {links.map(link => <Button key={trackActionKey(link)} onPress={() => run(link)}>
          <Text>{link.id === 'album' ? 'Go to album' : 'Go to artist'}</Text>
          <Text>{link.subtitle ?? ''}</Text>
          <Image systemName={link.icon as SymbolName} />
        </Button>)}
      </Menu>
    </Host>
  </View>;
}

type SymbolName = ComponentProps<typeof Image>['systemName'];

export function DeviceButton({ icon, name, highlighted, onPress }: DeviceButtonProps) {
  const colors = useColors();
  const color = highlighted ? colors.accent : colors.muted;
  return <Host style={styles.device}>
    <Button onPress={onPress} modifiers={[plainButton, accessibilityLabel(`Playback device: ${name}`)]}>
      {/* The footer is a fixed 56 pt tall, so the label stops growing before it overflows it. */}
      <VStack spacing={5} modifiers={[frame({ maxWidth: Infinity, minHeight: 44 }), hitShape, dynamicTypeSize({ max: 'xxxLarge' })]}>
        <Symbol name={icon} size={21} color={color} />
        {/* Shrinks a little rather than cut "Only on this device" short at the largest sizes. */}
        <Text modifiers={[foregroundStyle(color), font({ textStyle: 'caption2', weight: 'semibold' }), lineLimit(1),
          minimumScaleFactor(0.8)]}>{name}</Text>
      </VStack>
    </Button>
  </Host>;
}

export function LyricButton({ line, active, onPress, opacity: shown, blur: blurred = 0, words, sung = 0, translation }: LyricButtonProps) {
  const colors = useColors();
  // Given a look, the line is drawn in the text color and dimmed by opacity, so a line coming
  // into song brightens and sharpens in one ease, with the rest of the lines.
  const look = shown === undefined ? [] : [
    blur(blurred), opacity(shown),
    animation(Animation.easeInOut({ duration: 0.42 }), shown * 100 + blurred),
  ];
  const spelled = active && words?.length;
  // The sung line's words are one SwiftUI text of a span each, so the line wraps exactly as it
  // did before it was sung; a word lights as it starts, eased by SwiftUI.
  const spans = spelled ? words.map((word, index) => <Text key={index}
    modifiers={[foregroundStyle(index < sung ? colors.text : comingColor(colors.text))]}>{word.text}</Text>) : [];
  const second = translation ? [<Text key="translation" modifiers={[font({ textStyle: 'title3', weight: 'semibold' }),
    foregroundStyle(colors.muted)]}>{`\n${translation}`}</Text>] : [];
  const text = <Text modifiers={[
    foregroundStyle(active || shown !== undefined ? colors.text : colors.quiet), font({ textStyle: 'largeTitle', weight: 'bold' }),
    // Only the words take a tap, so a tap beside or between lines can bring the controls back without seeking.
    hitShape, frame({ maxWidth: Infinity, alignment: 'leading' }), padding({ bottom: lineSpacing }), ...look,
    ...(spelled ? [animation(Animation.easeOut({ duration: 0.24 }), sung)] : []),
  ]}>{spans.length || second.length ? [...(spans.length ? spans : [<Text key="line">{line}</Text>]), ...second] : line}</Text>;
  return <View style={styles.lyricRow}>
    <Host ignoreSafeArea="container" matchContents={{ vertical: true }}>
      {onPress ? <Button onPress={onPress} modifiers={[
        plainButton, accessibilityHint('Seek to this line'),
        ...(active ? [accessibilityAddTraits(['isSelected'])] : []),
      ]}>{text}</Button> : text}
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
