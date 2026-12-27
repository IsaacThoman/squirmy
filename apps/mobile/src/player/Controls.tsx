import type { LyricAlternate } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';
import type { Ref } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type HostInstance, type StyleProp, type ViewStyle } from 'react-native';
import { Icon } from '../ui';
import { createThemedStyles, useColors } from '../theme';
import { displayFontScale } from '../fontScale';
import { useM3Colors, withAlpha } from '../material';
import { writtenBy } from './lyrics';
import { keepTogether, keepWordsTogether } from './lyricBreaks';
import { blurPixels, canBlurLyrics, comingWordAlpha, lyricBreakStrategy, lyricPressDelay, lyricText } from './lyricText';
import type { OutputButtonAction } from './outputButtonActions';

export type PlayerButtonProps = {
  icon: string;
  label: string;
  size?: number;
  color?: string;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
  selected?: boolean;
  /** Shows an activity spinner in place of the icon, as while a track loads; the button still works. */
  busy?: boolean;
  /** Draws the icon knocked out of a filled circle, as Now Playing's lyrics and queue buttons while their page is open. */
  filled?: boolean;
};

export type DeviceButtonProps = {
  icon: string; name: string; highlighted: boolean; size?: number; onPress?: () => void;
  /** iOS: effective action on a short tap (`devices`, `airplay`, or `none`). */
  tapAction?: OutputButtonAction;
  /** iOS: effective action on a long press (`devices`, `airplay`, or `none`). */
  longPressAction?: OutputButtonAction;
  /** iOS: runs on a long press. */
  onLongPress?: () => void;
  /** iOS: the button's view, which the route picker's popover points at. */
  anchorRef?: Ref<HostInstance>;
};
export type TrackMenuButtonProps = { track: TrackSummary | undefined; onPress: () => void };
/** The translate button of the lyrics: each of `available` on or off, as `shown` has it. */
export type LyricsAlternatesButtonProps = {
  available: readonly LyricAlternate[];
  shown: Record<LyricAlternate, boolean>;
  onToggle: (alternate: LyricAlternate) => void;
};
/** The title and artist, which open a menu of the pages they lead to. */
export type TrackLinksMenuProps = { track: TrackSummary | undefined; accessibilityLabel: string; children: React.ReactNode };
/**
 * Without `onPress` (plain lyrics) the line is only text. Given a look, the line is drawn at
 * `opacity` and blurred by `blur` points: iOS eases to a new look itself; Android's lyrics page
 * animates the look around the line instead and draws every line in the text colour.
 */
export type LyricButtonProps = {
  line: string;
  active: boolean;
  onPress?: () => void;
  opacity?: number;
  blur?: number;
  /** The line's words, when the lyrics time them: the first `sung` are lit and the rest dim, while the line is active. */
  words?: readonly { text: string }[];
  sung?: number;
  /** A translation or romanization, smaller under the line. */
  translation?: string;
  /** The page draws the line's pressed state (`LyricsPage`): only when a press would seek. */
  onPressIn?: () => void;
  onPressOut?: () => void;
};

export function PlayerButton({ icon, label, size = 20, color, onPress, style, selected, busy, filled }: PlayerButtonProps) {
  const colors = useColors();
  const styles = useStyles();
  return <Pressable accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={selected === undefined ? { busy } : { selected, busy }} onPress={onPress}
    style={({ pressed }) => [styles.icon, style, pressed && styles.pressed]}>
    {filled && <View style={[styles.fill, { backgroundColor: color ?? colors.text }]} />}
    {busy ? <ActivityIndicator size={size >= 32 ? 'large' : 'small'} color={color ?? colors.text} />
      : <Icon name={icon} size={size} color={filled ? colors.background : color ?? colors.text} />}
  </Pressable>;
}

export function CollapseButton({ onPress }: { onPress: () => void }) {
  const styles = useStyles();
  return <Pressable accessibilityRole="button" accessibilityLabel="Collapse player" onPress={onPress} style={styles.grabberPress}>
    <View style={styles.grabber} />
  </Pressable>;
}

export function TrackMenuButton({ onPress }: TrackMenuButtonProps) {
  return <PlayerButton icon="ellipsis" label="Song options" onPress={onPress} />;
}

/** iOS only: Android's lyrics page has its own Translation and Romanization chips. */
export const LyricsAlternatesButton: (props: LyricsAlternatesButtonProps) => null = () => null;

/** Only iOS has the menu; elsewhere the "…" menu's sheet leads to the album and artists. */
export function TrackLinksMenu({ children }: TrackLinksMenuProps) {
  return <>{children}</>;
}

export function DeviceButton({ icon, name, highlighted, size = 21, onPress }: DeviceButtonProps) {
  const colors = useColors();
  const styles = useStyles();
  const color = highlighted ? colors.accent : colors.muted;
  if (!onPress) {
    return <View accessible accessibilityRole="text" accessibilityLabel={`Playback device: ${name}`} style={styles.device}>
      <View style={styles.deviceIcon}><Icon name={icon} size={size} color={color} /></View>
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={[styles.deviceName, { color }]}>{name}</Text>
    </View>;
  }
  return <Pressable accessibilityRole="button" accessibilityLabel={`Playback device: ${name}`}
    style={({ pressed }) => [styles.device, pressed && styles.pressed]} onPress={onPress}>
    <View style={styles.deviceIcon}><Icon name={icon} size={size} color={color} /></View>
    <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={[styles.deviceName, { color }]}>{name}</Text>
  </Pressable>;
}

export function LyricButton({ line, active, onPress, onPressIn, onPressOut, opacity, blur = 0, words, sung = 0, translation }: LyricButtonProps) {
  const colors = useM3Colors();
  const lit = colors.onSurface;
  const coming = withAlpha(lit, comingWordAlpha);
  // Every line is drawn in the text colour; a look (`opacity`, `blur`) dims and softens it.
  const look = opacity === undefined ? undefined
    : { opacity, filter: canBlurLyrics && blur > 0 ? [{ blur: blurPixels(blur) }] : undefined };
  const content = <>
    {/* Built from the words when the line has them, as the sung line is, so it wraps alike when its turn comes. */}
    <Text maxFontSizeMultiplier={displayFontScale} textBreakStrategy={lyricBreakStrategy} style={[lyricText.line, { color: lit }]}>
      {active && words?.length
        ? keepWordsTogether(words.map(word => word.text)).map((text, index) => <Text key={index} style={{ color: index < sung ? lit : coming }}>{text}</Text>)
        : words?.length ? keepWordsTogether(words.map(word => word.text)).join('') : keepTogether(line)}
    </Text>
    {translation ? <Text maxFontSizeMultiplier={displayFontScale} textBreakStrategy={lyricBreakStrategy}
      style={[lyricText.translation, { color: colors.onSurfaceVariant }]}>{keepTogether(translation)}</Text> : null}
  </>;
  const label = translation ? `${line}\n${translation}` : line;
  if (!onPress) return <View style={[lyricText.row, look]} accessible accessibilityLabel={label}>{content}</View>;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint="Seek to this line" accessibilityState={{ selected: active }} onPress={onPress}
    onPressIn={onPressIn} onPressOut={onPressOut} unstable_pressDelay={lyricPressDelay} style={[lyricText.row, look]}>
    {content}
  </Pressable>;
}

/** "Written By" after the last line, quieter and smaller than the lyrics. */
export function LyricCredits({ credits, opacity }: { credits: string; opacity: number }) {
  const colors = useM3Colors();
  return <Text maxFontSizeMultiplier={displayFontScale} style={[lyricText.row, lyricText.credits, { color: colors.onSurface, opacity }]}>{writtenBy(credits)}</Text>;
}


const useStyles = createThemedStyles(colors => StyleSheet.create({
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  fill: { position: 'absolute', width: 36, height: 36, borderRadius: 18 },
  pressed: { opacity: 0.65 },
  // 44 pt to touch, with the grabber where it sits in Now Playing's 32 pt row.
  grabberPress: { width: 105, height: 44, alignItems: 'center', paddingTop: 14 },
  grabber: { width: 32, height: 4, borderRadius: 2, backgroundColor: colors.grabber },
  device: { height: 56, alignItems: 'center' },
  deviceIcon: { height: 38, justifyContent: 'center' },
  deviceName: { fontSize: 11, fontWeight: '600' },
}));
