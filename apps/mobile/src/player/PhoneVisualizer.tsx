import { VISUALIZER_SCENES, visualizerScene } from '@squirmy/client-core';
import { LinearGradient } from 'expo-linear-gradient';
import { useSegments } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Modal, Platform, Pressable, StatusBar, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SensorType, useAnimatedReaction, useAnimatedSensor, useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { nativeVisualizer } from '../../modules/audio-engine';
import { announce } from '../inlineFeedback';
import { haptics } from '../material/haptics';
import { useActiveLyricLine, useAppActive, useCurrentEntryId, useCurrentTrack, useIsPlaying, usePlaybackActions, useWordsStarted } from '../playback';
import { Icon } from '../ui';
import { selectionFeedback } from './design';
import { lyricLines, lyricSpans } from './lyrics';
import { useTrackLyrics } from './useTrackLyrics';
import { usePlayerSettled } from './visibility';
import { Visualizer } from './Visualizer';
import { setVisualizerSettings, useVisualizerSettings } from './visualizerSettings';
import { deskRotation, type Rotation } from './deskRotation';

type Props = { open: boolean; close: () => void; covered?: boolean; light?: boolean };

/** Lives with the backdrop. Even after the first expand, a collapsed player owns no sensors or GPU view. */
export const PhoneVisualizer = memo(function PhoneVisualizer({ open, close, covered, light }: Props) {
  const { backdrop, landscape } = useVisualizerSettings();
  const settled = usePlayerSettled({ untilClosed: true });
  const [root] = useSegments();
  const entry = useCurrentEntryId();
  const shown = settled && root === '(tabs)' && !covered && !!entry;
  useEffect(() => { if (open && !shown) close(); }, [open, shown, close]);
  if (!shown || (!backdrop && !landscape && !open) || !nativeVisualizer()) return null;
  return <Presentation open={open} close={close} light={light} />;
});

function Presentation({ open, close, light }: Props) {
  const { backdrop, landscape } = useVisualizerSettings();
  const active = useAppActive();
  const [rotation, setRotation] = useState<Rotation>(0);
  const [dismissed, setDismissed] = useState(false);
  const angle = landscape || open ? rotation : 0;
  const full = open || (angle !== 0 && !dismissed);
  const dismiss = () => {
    if (angle !== 0) setDismissed(true);
    close();
  };
  const turn = useCallback((next: Rotation) => {
    if (next === 0) setDismissed(false);
    setRotation(next);
  }, []);
  return <>
    {(landscape || open) && active && <DeskSensor onTurn={turn} />}
    {!full && active && backdrop && <View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: light ? 0.14 : 0.75 }]}>
      <Visualizer dim={light ? 0 : 1} backdrop />
    </View>}
    {full && <FullScreen rotation={angle} close={dismiss} />}
  </>;
}

/** Rotate the stage alone. The rest of the app, including the playing queue underneath, stays in portrait. */
function DeskSensor({ onTurn }: { onTurn: (angle: Rotation) => void }) {
  const { sensor } = useAnimatedSensor(SensorType.GRAVITY, { interval: 180 });
  useAnimatedReaction(
    () => deskRotation(sensor.value.x, sensor.value.y),
    (angle, previous) => {
      if (angle !== null && angle !== previous) scheduleOnRN(onTurn, angle);
    },
  );
  return null;
}

type FullScreenProps = { rotation: Rotation; close: () => void };

function FullScreen(props: FullScreenProps) {
  // The iOS modal controller snapshots the previous status bar and the JS setting at presentation.
  // Wait until it is on screen to request a change, then restore the player's bar on unmount.
  const [shown, setShown] = useState(Platform.OS !== 'ios');
  return <Modal animationType="fade" onRequestClose={props.close} onShow={() => setShown(true)}
    hardwareAccelerated statusBarTranslucent navigationBarTranslucent>
    {shown && <StatusBar hidden animated />}
    <Theatre {...props} />
  </Modal>;
}

function Theatre({ rotation, close }: FullScreenProps) {
  const playing = useIsPlaying();
  const track = useCurrentTrack();
  const actions = usePlaybackActions();
  const [lyrics, setLyrics] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [reader, setReader] = useState(true);
  const fade = useRef(new Animated.Value(1)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reduceMotion = useReducedMotion();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const [frame, setFrame] = useState({ width: window.width, height: window.height });
  const { width, height } = frame;
  const wide = rotation !== 0 || width > height;
  const safe = rotation !== 0 ? Math.max(insets.top, insets.bottom, 24) : Math.max(insets.left, insets.right, 12);
  useEffect(() => {
    let waiting = true;
    void AccessibilityInfo.isScreenReaderEnabled().then(value => { if (waiting) setReader(value); });
    const changed = AccessibilityInfo.addEventListener('screenReaderChanged', value => {
      waiting = false;
      setReader(value);
    });
    return () => { waiting = false; changed.remove(); };
  }, []);
  const wake = useCallback(() => {
    clearTimeout(timer.current);
    setHidden(false);
    if (playing && !reader) timer.current = setTimeout(() => setHidden(true), 4500);
  }, [playing, reader]);
  useEffect(() => {
    wake();
    return () => clearTimeout(timer.current);
  }, [wake, rotation]);
  useEffect(() => {
    Animated.timing(fade, { toValue: hidden ? 0 : 1, duration: reduceMotion ? 0 : hidden ? 420 : 160, useNativeDriver: true }).start();
  }, [fade, hidden, reduceMotion]);

  return <View style={styles.screen} onAccessibilityEscape={close} onLayout={({ nativeEvent: { layout } }) => {
    if (width !== layout.width || height !== layout.height) setFrame({ width: layout.width, height: layout.height });
  }}>
    <View style={rotation === 0 ? StyleSheet.absoluteFill : {
      position: 'absolute', width: height, height: width, top: (height - width) / 2, left: (width - height) / 2,
      transform: [{ rotate: `${rotation}deg` }],
    }}>
      <Visualizer dim={lyrics ? 0.9 : hidden ? 0 : 0.5} />
      <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={() => {
        if (hidden) wake();
        else if (!reader) setHidden(true);
      }} />
      {lyrics && <Caption wide={wide} />}
      <Animated.View style={[styles.chrome, { opacity: fade, paddingHorizontal: safe,
        paddingTop: rotation ? 10 : insets.top + 6, paddingBottom: rotation ? 12 : insets.bottom + 14 }]}
        onTouchStart={wake} pointerEvents={hidden ? 'none' : 'box-none'}
        accessibilityElementsHidden={hidden} importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}>
        <LinearGradient pointerEvents="none" colors={['rgba(0,0,0,0.84)', 'rgba(0,0,0,0.58)', 'transparent']}
          locations={[0, 0.68, 1]} style={[styles.shade, { top: 0, height: (rotation ? 0 : insets.top) + 124 }]} />
        <LinearGradient pointerEvents="none" colors={['transparent', 'rgba(0,0,0,0.66)', 'rgba(0,0,0,0.88)']}
          locations={[0, 0.4, 1]} style={[styles.shade, { bottom: 0, height: (rotation ? 0 : insets.bottom) + (wide ? 112 : 196) }]} />
        <View style={styles.header}>
          <Control label="Close visualizer" icon="xmark" onPress={close} />
          <SceneSwitcher />
          <Control selected={lyrics} label={lyrics ? 'Hide lyrics' : 'Show lyrics'} icon="quote.bubble" onPress={() => setLyrics(!lyrics)} />
        </View>
        <View style={[styles.footer, wide && styles.row]}>
          <View style={wide && styles.info}>
            <Text style={[styles.title, wide && styles.align]} numberOfLines={1}>{track?.title}</Text>
            <Text style={[styles.artist, wide && styles.align]} numberOfLines={1}>{track?.artistCredit}</Text>
          </View>
          <View style={styles.buttons}>
            <Control icon="backward.end.fill" label="Previous track" onPress={actions.previous} />
            <Control icon={playing ? 'pause.fill' : 'play.fill'} label={playing ? 'Pause' : 'Play'} large onPress={actions.playPause} />
            <Control icon="forward.end.fill" label="Next track" onPress={actions.next} />
          </View>
        </View>
      </Animated.View>
    </View>
  </View>;
}

function SceneSwitcher() {
  const { scene } = useVisualizerSettings();
  const current = visualizerScene(scene);
  const step = (delta: number) => {
    const count = VISUALIZER_SCENES.length;
    const next = VISUALIZER_SCENES[(current.index + delta + count) % count]!;
    if (Platform.OS === 'android') haptics.segmentTick();
    else selectionFeedback();
    setVisualizerSettings({ scene: next.id });
    announce(next.name);
  };
  return <View style={styles.switcher}>
    <Control label="Previous visualizer" icon="chevron.left" onPress={() => step(-1)} />
    <Text style={styles.scene} numberOfLines={1} adjustsFontSizeToFit>{current.name}</Text>
    <Control label="Next visualizer" icon="chevron.right" onPress={() => step(1)} />
  </View>;
}

function Control({ icon, label, large, selected, onPress }: {
  icon: string; label: string; large?: boolean; selected?: boolean; onPress: () => void;
}) {
  const size = large ? 30 : 21;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected }} onPress={onPress}
    style={({ pressed }) => [styles.button, large && styles.large, selected && styles.selected, pressed && styles.pressed]}>
    {/* Wide iOS SF Symbols (`backward.end.fill`, `forward.end.fill`) shrink inside a square SymbolView box. */}
    <Icon name={icon} size={size} color={selected ? '#16141b' : 'white'}
      style={Platform.OS === 'ios' ? { width: Math.round(size * 1.4) } : undefined} />
  </Pressable>;
}

function Caption({ wide }: { wide: boolean }) {
  const lyrics = useTrackLyrics(useCurrentTrack());
  const { synced, lines } = useMemo(() => lyricLines(lyrics.data), [lyrics.data]);
  const index = useActiveLyricLine(lines, 100, synced);
  const line = lines[index];
  const sung = useWordsStarted(line?.words);
  if (!line && (synced || lyrics.isLoading)) return null;
  return <View pointerEvents="none" style={styles.caption}>
    <Text numberOfLines={wide ? 3 : 6} adjustsFontSizeToFit style={styles.lyric}>
      {line ? lyricSpans(line.text, line.words, sung).map((span, i) =>
        <Text key={i} style={!span.sung && styles.dim}>{span.text}</Text>) : 'No synced lyrics'}
    </Text>
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#090810' },
  chrome: { ...StyleSheet.absoluteFill, justifyContent: 'space-between' },
  shade: { position: 'absolute', left: 0, right: 0 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  switcher: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, width: 224, borderRadius: 24, backgroundColor: 'rgba(255,255,255,0.13)' },
  scene: { flex: 1, fontSize: 17, fontWeight: '600', textAlign: 'center', color: 'white' },
  footer: { gap: 14, paddingHorizontal: 12 },
  row: { flexDirection: 'row', alignItems: 'center' },
  info: { flex: 1 },
  title: { fontSize: 19, fontWeight: '600', textAlign: 'center', color: 'white' },
  artist: { fontSize: 16, textAlign: 'center', color: 'rgba(255,255,255,0.75)' },
  align: { textAlign: 'left' },
  buttons: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16 },
  button: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  large: { width: 64, height: 64, borderRadius: 32, backgroundColor: 'rgba(255,255,255,0.18)' },
  selected: { backgroundColor: 'white' },
  pressed: { opacity: 0.65 },
  caption: { ...StyleSheet.absoluteFill, justifyContent: 'center', paddingHorizontal: '10%' },
  lyric: { fontSize: 34, lineHeight: 42, fontWeight: '700', textAlign: 'center', color: 'white', textShadowColor: '#0009', textShadowRadius: 15 },
  dim: { color: 'rgba(255,255,255,0.5)' },
});
