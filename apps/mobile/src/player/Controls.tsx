import type { TrackSummary } from '@squirmy/contracts';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Icon } from '../ui';
import { createThemedStyles, useColors } from '../theme';
import { writtenBy } from './lyrics';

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

export type DeviceButtonProps = { icon: string; name: string; highlighted: boolean; onPress: () => void };
export type TrackMenuButtonProps = { track: TrackSummary; onPress: () => void };
/** The title and artist, which open a menu of the pages they lead to. */
export type TrackLinksMenuProps = { track: TrackSummary | undefined; accessibilityLabel: string; children: React.ReactNode };
/**
 * Without `onPress` (plain lyrics) the line is only text. iOS draws the line at `opacity` and
 * blurred by `blur` points, easing to a new look; elsewhere the
 * active line is bright and the rest quiet.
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

/** Only iOS has the menu; elsewhere the "…" menu's sheet leads to the album and artists. */
export function TrackLinksMenu({ children }: TrackLinksMenuProps) {
  return <>{children}</>;
}

export function DeviceButton({ icon, name, highlighted, onPress }: DeviceButtonProps) {
  const colors = useColors();
  const styles = useStyles();
  const color = highlighted ? colors.accent : colors.muted;
  return <Pressable accessibilityRole="button" accessibilityLabel={`Playback device: ${name}`}
    style={({ pressed }) => [styles.device, pressed && styles.pressed]} onPress={onPress}>
    <View style={styles.deviceIcon}><Icon name={icon} size={21} color={color} /></View>
    <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={[styles.deviceName, { color }]}>{name}</Text>
  </Pressable>;
}

export function LyricButton({ line, active, onPress, words, sung = 0, translation }: LyricButtonProps) {
  const styles = useStyles();
  const text = <>
    {active && words?.length
      ? words.map((word, index) => <Text key={index} style={index < sung ? styles.lyricActive : styles.lyricComing}>{word.text}</Text>)
      : line}
    {translation ? <Text style={styles.translation}>{`\n${translation}`}</Text> : null}
  </>;
  if (!onPress) return <Text style={[styles.lyric, styles.lyricButton, active && styles.lyricActive]}>{text}</Text>;
  return <Pressable accessibilityRole="button" accessibilityHint="Seek to this line"
    accessibilityState={{ selected: active }} onPress={onPress} style={({ pressed }) => [styles.lyricButton, pressed && styles.pressed]}>
    <Text style={[styles.lyric, active && styles.lyricActive]}>{text}</Text>
  </Pressable>;
}

/** "Written By" after the last line, quieter and smaller than the lyrics. */
export function LyricCredits({ credits, opacity }: { credits: string; opacity: number }) {
  const styles = useStyles();
  return <Text style={[styles.credits, { opacity }]}>{writtenBy(credits)}</Text>;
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
  lyricButton: { paddingBottom: 21, maxWidth: 530 },
  lyric: { color: colors.quiet, fontWeight: '700', fontSize: 32, letterSpacing: -0.7 },
  lyricActive: { color: colors.text },
  // The words of the sung line still to come: lighter than the lines around it, dimmer than the words sung.
  lyricComing: { color: colors.muted },
  translation: { fontSize: 20, fontWeight: '600', letterSpacing: -0.2, color: colors.muted },
  credits: { color: colors.text, fontSize: 15, fontWeight: '600', paddingTop: 8, paddingBottom: 21, maxWidth: 530 },
}));
