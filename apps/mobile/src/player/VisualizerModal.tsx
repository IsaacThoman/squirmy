import { formatSampleRate, LYRIC_GAP, streamFormat } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';
import {
  getVisualizerMode,
  VISUALIZER_MODES,
  type VisualizerModeId,
} from '@squirmy/visualizers';
import { LinearGradient } from 'expo-linear-gradient';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  GestureDetector,
  GestureHandlerRootView,
  useCompetingGestures,
  usePanGesture,
  useTapGesture,
} from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import NativeAudio from '../../modules/audio-engine';
import { useTrackSonic } from '../data/queries';
import { displayFontScale, secondaryFontScale } from '../fontScale';
import { VisualizerSurface } from '../native/VisualizerSurface';
import {
  useActiveLyricLine,
  useIsPlaying,
  useLoading,
  usePlaybackActions,
  usePlaybackSignal,
} from '../playback';
import { ArtworkSurface, radii } from '../theme';
import { Cover, Icon } from '../ui';
import { selectionFeedback } from './design';
import { playPauseLabel } from './loading';
import { lyricLines } from './lyrics';
import { useTrackLyrics } from './useTrackLyrics';
import { usePlayerShown } from './visibility';
import {
  cycleVisualizerMode,
  setVisualizerMode,
  setVisualizerShowLyrics,
  useVisualizerSettings,
} from './visualizerSettings';

const CHROME_AUTO_HIDE_MS = 4000;
const MODE_HUD_DURATION_MS = 2000;
const CHROME_FADE_MS = 240;
const HUD_FADE_MS = 200;
const MONO_FONT = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });

export type VisualizerModalProps = {
  visible: boolean;
  track: TrackSummary | undefined;
  onClose: () => void;
};

/**
 * Optional ambient Liquid Aura GPU backdrop for Now Playing on iOS and Android.
 * Isolated as a leaf so visualizer setting changes never re-render the surrounding player tree.
 */
export const AmbientVisualizerBackdrop = memo(function AmbientVisualizerBackdrop({
  track,
  suppressed = false,
  lightMode = false,
  overlayDim = 0,
}: {
  track: TrackSummary | undefined;
  suppressed?: boolean;
  lightMode?: boolean;
  overlayDim?: number;
}) {
  const { ambientBackdrop } = useVisualizerSettings();
  const reduceMotion = useReducedMotion();
  const playerShown = usePlayerShown();
  if (!ambientBackdrop || reduceMotion || !playerShown) return null;
  return (
    <VisualizerSurface
      mode="liquid-aura"
      track={track}
      visible={playerShown && !suppressed}
      ambient
      lightMode={lightMode}
      overlayDim={overlayDim}
    />
  );
});

/**
 * Watches physical device orientation while Now Playing is visible on phones and opens/closes
 * the full-screen desk visualizer on landscape/portrait transitions.
 * Isolated as a leaf so toggling visualizer settings never re-renders Now Playing.
 */
export const AutoLandscapeVisualizerWatcher = memo(function AutoLandscapeVisualizerWatcher({
  enabled,
  open,
  openedByRotation,
  onOpenByRotation,
  onClose,
}: {
  /** Platform guard (iPhone on iOS, phone on Android). */
  enabled: boolean;
  open: boolean;
  openedByRotation: boolean;
  onOpenByRotation: () => void;
  onClose: () => void;
}) {
  const playerShown = usePlayerShown();
  const { landscapeVisualizer } = useVisualizerSettings();
  const openRef = useRef(open);
  openRef.current = open;
  const byRotationRef = useRef(openedByRotation);
  byRotationRef.current = openedByRotation;
  const onOpenRef = useRef(onOpenByRotation);
  onOpenRef.current = onOpenByRotation;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Close the modal automatically if Now Playing collapses underneath it.
  useEffect(() => {
    if (!playerShown && openRef.current) {
      onCloseRef.current();
    }
  }, [playerShown]);

  const watchActive = enabled && playerShown && landscapeVisualizer;
  useEffect(() => {
    if (!watchActive || !NativeAudio?.setOrientationWatchEnabled) return;
    const subscription = NativeAudio.addListener('onDeviceOrientation', ({ orientation }) => {
      if (orientation === 'landscape') {
        if (!openRef.current) onOpenRef.current();
      } else if (orientation === 'portrait') {
        if (openRef.current && byRotationRef.current) onCloseRef.current();
      }
    });
    NativeAudio.setOrientationWatchEnabled(true);
    return () => {
      subscription.remove();
      NativeAudio?.setOrientationWatchEnabled?.(false);
    };
  }, [watchActive]);

  return null;
});

/**
 * Full-screen & auto-landscape GPU visualizer modal for iOS and Android.
 * Supports tap-to-toggle auto-hiding chrome, horizontal swipe mode cycling, mode-specific stage
 * polish (Studio Scope telemetry pill, Cover Stage floating art), and synced lyrics overlay.
 */
export function VisualizerModal({ visible, track, onClose }: VisualizerModalProps) {
  // Unlock landscape orientation on Android while the full-screen visualizer is open.
  useEffect(() => {
    if (!visible) return;
    NativeAudio?.setLandscapeUnlocked?.(true);
    return () => {
      NativeAudio?.setLandscapeUnlocked?.(false);
    };
  }, [visible]);

  return (
    <Modal
      visible={visible}
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape']}
      onRequestClose={onClose}
    >
      {visible ? <VisualizerStage track={track} onClose={onClose} /> : null}
    </Modal>
  );
}

function VisualizerStage({ track, onClose }: { track: TrackSummary | undefined; onClose: () => void }) {
  const settings = useVisualizerSettings();
  const playing = useIsPlaying();
  const loading = useLoading();
  const actions = usePlaybackActions();
  const reduceMotion = useReducedMotion();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const isLandscape = width > height;

  const [controlsVisible, setControlsVisible] = useState(true);
  const [activityTick, setActivityTick] = useState(0);
  const [liveTelemetry, setLiveTelemetry] = useState(false);
  const [modeHudVisible, setModeHudVisible] = useState(false);
  const hudTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const lyricsQuery = useTrackLyrics(settings.showLyrics ? track : undefined);
  const { lines, synced } = useMemo(() => lyricLines(lyricsQuery.data), [lyricsQuery.data]);
  const hasSyncedLyrics = synced && lines.length > 0;
  const activeLyricIndex = useActiveLyricLine(
    hasSyncedLyrics ? lines : undefined,
    250,
    settings.showLyrics && hasSyncedLyrics,
  );
  const showLyricsOverlay = settings.showLyrics && hasSyncedLyrics;

  const isStudioScope = settings.mode === 'studio-scope';
  const isCoverStage = settings.mode === 'cover-stage';
  const modeInfo = getVisualizerMode(settings.mode);
  const modeIndex = Math.max(0, VISUALIZER_MODES.findIndex(m => m.id === settings.mode));

  const overlayDim = showLyricsOverlay
    ? (controlsVisible ? 0.52 : 0.36)
    : (controlsVisible ? 0.28 : 0);

  // Auto-hide chrome after 4 seconds while playing.
  useEffect(() => {
    if (!controlsVisible || !playing) return;
    const timer = setTimeout(() => setControlsVisible(false), CHROME_AUTO_HIDE_MS);
    return () => clearTimeout(timer);
  }, [controlsVisible, playing, activityTick]);

  // Clean up mode HUD timer on unmount.
  useEffect(() => () => {
    if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
  }, []);

  const bumpActivity = useCallback(() => {
    setControlsVisible(true);
    setActivityTick(tick => tick + 1);
  }, []);

  const showModeHud = useCallback(() => {
    setModeHudVisible(true);
    if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
    hudTimerRef.current = setTimeout(() => setModeHudVisible(false), MODE_HUD_DURATION_MS);
  }, []);

  const toggleControls = useCallback(() => {
    setControlsVisible(visible => !visible);
    setActivityTick(tick => tick + 1);
  }, []);

  const handleCycleMode = useCallback((direction: 1 | -1) => {
    selectionFeedback();
    cycleVisualizerMode(direction);
    showModeHud();
  }, [showModeHud]);

  const handleSelectMode = useCallback((mode: VisualizerModeId) => {
    selectionFeedback();
    setVisualizerMode(mode);
    bumpActivity();
    showModeHud();
  }, [bumpActivity, showModeHud]);

  const handleToggleLyrics = useCallback(() => {
    selectionFeedback();
    setVisualizerShowLyrics(!settings.showLyrics);
    bumpActivity();
  }, [bumpActivity, settings.showLyrics]);

  const handleClose = useCallback(() => {
    selectionFeedback();
    onClose();
  }, [onClose]);

  const handleTransport = useCallback((run: () => void) => () => {
    selectionFeedback();
    run();
    bumpActivity();
  }, [bumpActivity]);

  const chromeOpacity = useSharedValue(1);
  useEffect(() => {
    chromeOpacity.set(
      reduceMotion
        ? (controlsVisible ? 1 : 0)
        : withTiming(controlsVisible ? 1 : 0, { duration: CHROME_FADE_MS }),
    );
  }, [chromeOpacity, controlsVisible, reduceMotion]);

  const modeHudOpacity = useSharedValue(0);
  useEffect(() => {
    modeHudOpacity.set(
      reduceMotion
        ? (modeHudVisible ? 1 : 0)
        : withTiming(modeHudVisible ? 1 : 0, { duration: HUD_FADE_MS }),
    );
  }, [modeHudOpacity, modeHudVisible, reduceMotion]);

  const chromeStyle = useAnimatedStyle(() => ({ opacity: chromeOpacity.value }));
  const modeHudStyle = useAnimatedStyle(() => ({ opacity: modeHudOpacity.value }));

  const swipeGesture = usePanGesture({
    activeOffsetX: [-24, 24],
    failOffsetY: [-24, 24],
    onDeactivate: event => {
      'worklet';
      if (event.canceled) return;
      if (event.translationX <= -48 || event.velocityX <= -500) {
        scheduleOnRN(handleCycleMode, 1);
      } else if (event.translationX >= 48 || event.velocityX >= 500) {
        scheduleOnRN(handleCycleMode, -1);
      }
    },
  });

  const tapGesture = useTapGesture({
    maxDistance: 12,
    onActivate: () => {
      'worklet';
      scheduleOnRN(toggleControls);
    },
  });

  const stageGesture = useCompetingGestures(swipeGesture, tapGesture);

  const sideLeft = Math.max(16, insets.left + 12);
  const sideRight = Math.max(16, insets.right + 12);
  const topSafe = insets.top + 8;
  const bottomSafe = Math.max(16, insets.bottom + 10);
  const usableWidth = Math.max(160, width - sideLeft - sideRight);
  const usableHeight = Math.max(160, height - topSafe - bottomSafe);

  const coverSize = isLandscape
    ? Math.max(88, Math.round(Math.min(usableHeight * 0.62, usableWidth * (showLyricsOverlay ? 0.34 : 0.42), 260)))
    : Math.max(88, Math.round(Math.min(usableWidth - 56, usableHeight * (showLyricsOverlay ? 0.34 : 0.44), 280)));

  const currentLyric = activeLyricIndex >= 0 ? lines[activeLyricIndex] : null;
  const nextLyric = activeLyricIndex >= 0 ? lines[activeLyricIndex + 1] : lines[0];
  const prevIcon = Platform.OS === 'android' ? 'backward.end.fill' : 'backward.fill';
  const nextIcon = Platform.OS === 'android' ? 'forward.end.fill' : 'forward.fill';

  return (
    <ArtworkSurface dark>
      <StatusBar barStyle="light-content" animated />
      <GestureHandlerRootView style={styles.root}>
        <View
          style={styles.root}
          accessibilityViewIsModal
          onAccessibilityEscape={handleClose}
        >
          {/* Full-screen native GPU visualizer canvas */}
          <VisualizerSurface
            mode={settings.mode}
            track={track}
            visible
            overlayDim={overlayDim}
            onLiveTelemetryChange={setLiveTelemetry}
          />

          {/* Interactive gesture layer behind floating chrome */}
          <GestureDetector gesture={stageGesture}>
            <View collapsable={false} style={StyleSheet.absoluteFill} />
          </GestureDetector>

          {/* Top HUD stack: Studio Scope signal-path readout & brief mode-switch indicator */}
          <View
            pointerEvents="none"
            style={[
              styles.hudStack,
              {
                top: topSafe + (controlsVisible ? 58 : 8),
                left: sideLeft,
                right: sideRight,
              },
            ]}
          >
            {isStudioScope && <StudioScopePill trackId={track?.id} liveTelemetry={liveTelemetry} />}
            <Animated.View style={[styles.modeHudPill, modeHudStyle]}>
              <Text maxFontSizeMultiplier={secondaryFontScale} numberOfLines={1} style={styles.modeHudText}>
                {modeInfo.name} · {modeIndex + 1}/{VISUALIZER_MODES.length}
              </Text>
              {liveTelemetry && <LiveSyncChip compact />}
            </Animated.View>
          </View>

          {/* Center stage: Cover Stage floating art & synced lyrics overlay */}
          <View
            pointerEvents="none"
            style={[
              styles.centerStage,
              {
                paddingTop: topSafe + (isLandscape ? 48 : 72),
                paddingBottom: bottomSafe + (isLandscape ? 92 : 132),
                paddingLeft: sideLeft,
                paddingRight: sideRight,
              },
            ]}
          >
            {isCoverStage ? (
              <View style={[styles.coverStageLayout, isLandscape && showLyricsOverlay && styles.coverStageLandscape]}>
                <View style={styles.coverColumn}>
                  <View style={[styles.coverFrame, { borderRadius: radii.heroCover }]}>
                    <Cover
                      artwork={track?.album?.artwork}
                      size={coverSize}
                      radius={radii.heroCover}
                      holdPrevious
                    />
                  </View>
                  {!controlsVisible && track && (
                    <View style={[styles.coverCaption, { maxWidth: coverSize + 40 }]}>
                      <Text
                        numberOfLines={1}
                        maxFontSizeMultiplier={displayFontScale}
                        style={styles.coverTitle}
                      >
                        {track.title}
                      </Text>
                      {track.artistCredit ? (
                        <Text
                          numberOfLines={1}
                          maxFontSizeMultiplier={secondaryFontScale}
                          style={styles.coverArtist}
                        >
                          {track.artistCredit}
                        </Text>
                      ) : null}
                    </View>
                  )}
                </View>
                {showLyricsOverlay && (
                  <View style={isLandscape ? styles.coverLyricsAside : styles.lyricsStripSlot}>
                    <SyncedLyricsStrip
                      currentText={currentLyric?.text ?? null}
                      nextText={nextLyric?.text ?? null}
                      landscape={isLandscape}
                      alignLeft={isLandscape}
                    />
                  </View>
                )}
              </View>
            ) : (
              showLyricsOverlay && (
                <View style={styles.lyricsBottomAnchor}>
                  <SyncedLyricsStrip
                    currentText={currentLyric?.text ?? null}
                    nextText={nextLyric?.text ?? null}
                    landscape={isLandscape}
                  />
                </View>
              )
            )}
          </View>

          {/* Auto-hiding top & bottom chrome */}
          <Animated.View
            pointerEvents={controlsVisible ? 'box-none' : 'none'}
            accessibilityElementsHidden={!controlsVisible}
            importantForAccessibility={controlsVisible ? 'auto' : 'no-hide-descendants'}
            style={[StyleSheet.absoluteFill, chromeStyle]}
          >
            {/* Top bar */}
            <View pointerEvents="box-none" style={styles.topBarWrap}>
              <LinearGradient
                pointerEvents="none"
                colors={['rgba(0,0,0,0.72)', 'rgba(0,0,0,0.34)', 'rgba(0,0,0,0)']}
                style={StyleSheet.absoluteFill}
              />
              <View
                style={[
                  styles.topBar,
                  {
                    paddingTop: topSafe,
                    paddingLeft: sideLeft,
                    paddingRight: sideRight,
                  },
                ]}
              >
                <View style={styles.trackMeta}>
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={displayFontScale}
                    style={styles.topTitle}
                  >
                    {track?.title ?? 'Not Playing'}
                  </Text>
                  {track?.artistCredit ? (
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={secondaryFontScale}
                      style={styles.topArtist}
                    >
                      {track.artistCredit}
                    </Text>
                  ) : null}
                </View>
                <View style={styles.topActions}>
                  {liveTelemetry && <LiveSyncChip />}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={settings.showLyrics ? 'Hide lyrics' : 'Show lyrics'}
                    accessibilityState={{ selected: settings.showLyrics }}
                    onPress={handleToggleLyrics}
                    style={({ pressed }) => [
                      styles.iconButton,
                      settings.showLyrics && styles.iconButtonSelected,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Icon
                      name="quote.bubble"
                      size={20}
                      color={settings.showLyrics ? '#0A0A0F' : '#FFFFFF'}
                    />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Close visualizer"
                    onPress={handleClose}
                    style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
                  >
                    <Icon name="xmark" size={20} color="#FFFFFF" />
                  </Pressable>
                </View>
              </View>
            </View>

            {/* Bottom bar: mode pills + compact transport */}
            <View pointerEvents="box-none" style={styles.bottomBarWrap}>
              <LinearGradient
                pointerEvents="none"
                colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.52)', 'rgba(0,0,0,0.84)']}
                style={StyleSheet.absoluteFill}
              />
              <View
                style={[
                  styles.bottomBar,
                  isLandscape && styles.bottomBarLandscape,
                  {
                    paddingBottom: bottomSafe,
                    paddingLeft: sideLeft,
                    paddingRight: sideRight,
                  },
                ]}
              >
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.modeRow}
                  style={isLandscape ? styles.modeScrollLandscape : styles.modeScroll}
                >
                  {VISUALIZER_MODES.map(mode => {
                    const selected = settings.mode === mode.id;
                    return (
                      <Pressable
                        key={mode.id}
                        accessibilityRole="radio"
                        accessibilityLabel={mode.name}
                        accessibilityState={{ checked: selected }}
                        onPress={() => handleSelectMode(mode.id)}
                        style={({ pressed }) => [
                          styles.modePill,
                          selected && styles.modePillSelected,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text
                          maxFontSizeMultiplier={secondaryFontScale}
                          style={[styles.modePillText, selected && styles.modePillTextSelected]}
                        >
                          {mode.shortName}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>

                <View style={styles.transportRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Previous track"
                    onPress={handleTransport(actions.previous)}
                    style={({ pressed }) => [styles.transportButton, pressed && styles.pressed]}
                  >
                    <Icon name={prevIcon} size={24} color="#FFFFFF" />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={playPauseLabel(playing, loading)}
                    accessibilityState={{ busy: loading !== 'none' }}
                    onPress={handleTransport(actions.playPause)}
                    style={({ pressed }) => [styles.playButton, pressed && styles.pressed]}
                  >
                    {loading !== 'none' ? (
                      <ActivityIndicator size="small" color="#0A0A0F" />
                    ) : (
                      <Icon name={playing ? 'pause.fill' : 'play.fill'} size={24} color="#0A0A0F" />
                    )}
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Next track"
                    onPress={handleTransport(actions.next)}
                    style={({ pressed }) => [styles.transportButton, pressed && styles.pressed]}
                  >
                    <Icon name={nextIcon} size={24} color="#FFFFFF" />
                  </Pressable>
                </View>
              </View>
            </View>
          </Animated.View>
        </View>
      </GestureHandlerRootView>
    </ArtworkSurface>
  );
}

/** Monospace signal-path telemetry pill shown in Studio Scope mode. */
const StudioScopePill = memo(function StudioScopePill({
  trackId,
  liveTelemetry,
}: {
  trackId: string | undefined;
  liveTelemetry: boolean;
}) {
  const signal = usePlaybackSignal();
  const sonic = useTrackSonic(trackId).data;

  const segments = useMemo(() => {
    const parts: string[] = [];
    const format = streamFormat(signal);
    if (format) parts.push(format.label);
    const sampleRate = signal?.delivery.sampleRate ?? (!signal?.delivery.transcoded ? signal?.source?.sampleRate : null) ?? null;
    if (sampleRate) parts.push(formatSampleRate(sampleRate));
    const bitDepth = signal?.delivery.bitDepth ?? (!signal?.delivery.transcoded ? signal?.source?.bitDepth : null) ?? null;
    if (bitDepth) parts.push(`${bitDepth}-bit`);
    const bpm = sonic?.bpm ?? sonic?.files.find(file => file.bpm !== null)?.bpm ?? null;
    if (bpm) parts.push(`${Math.round(bpm)} BPM`);
    const keyText = sonic?.camelot
      ? (sonic.key ? `${sonic.camelot} ${sonic.key}` : sonic.camelot)
      : sonic?.key ?? null;
    if (keyText) parts.push(keyText);
    return parts;
  }, [signal, sonic]);

  if (!segments.length && !liveTelemetry) return null;

  return (
    <View
      accessible
      accessibilityLabel={[...segments, liveTelemetry ? 'Live sync' : null].filter(Boolean).join(', ')}
      style={styles.scopePill}
    >
      {segments.length > 0 && (
        <Text maxFontSizeMultiplier={secondaryFontScale} numberOfLines={2} style={styles.scopeText}>
          {segments.join(' · ')}
        </Text>
      )}
      {liveTelemetry && <LiveSyncChip compact />}
    </View>
  );
});

const LiveSyncChip = memo(function LiveSyncChip({ compact = false }: { compact?: boolean }) {
  return (
    <View style={[styles.liveSyncChip, compact && styles.liveSyncCompact]}>
      <View style={styles.liveSyncDot} />
      <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.liveSyncText}>
        Live sync
      </Text>
    </View>
  );
});

const SyncedLyricsStrip = memo(function SyncedLyricsStrip({
  currentText,
  nextText,
  landscape,
  alignLeft = false,
}: {
  currentText: string | null;
  nextText: string | null;
  landscape: boolean;
  alignLeft?: boolean;
}) {
  const activeDisplay = currentText === LYRIC_GAP ? '•••' : currentText;
  const nextDisplay = nextText === LYRIC_GAP ? '•••' : nextText;
  if (!activeDisplay && !nextDisplay) return null;

  return (
    <View style={[styles.lyricsCard, alignLeft && styles.lyricsCardLeft]}>
      {activeDisplay ? (
        <Text
          maxFontSizeMultiplier={displayFontScale}
          numberOfLines={3}
          style={[
            styles.lyricActive,
            landscape && styles.lyricActiveLandscape,
            alignLeft && styles.lyricAlignLeft,
          ]}
        >
          {activeDisplay}
        </Text>
      ) : null}
      {nextDisplay ? (
        <Text
          maxFontSizeMultiplier={secondaryFontScale}
          numberOfLines={2}
          style={[
            styles.lyricNext,
            landscape && styles.lyricNextLandscape,
            alignLeft && styles.lyricAlignLeft,
          ]}
        >
          {nextDisplay}
        </Text>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#05050A' },
  hudStack: {
    position: 'absolute',
    alignItems: 'center',
    gap: 8,
  },
  modeHudPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: 'rgba(10, 10, 16, 0.74)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.2)',
  },
  modeHudText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: 0.1,
  },
  scopePill: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(6, 10, 14, 0.72)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.18)',
  },
  scopeText: {
    color: '#E6F5EC',
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.3,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
  },
  liveSyncChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(16, 185, 129, 0.2)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(52, 211, 153, 0.45)',
  },
  liveSyncCompact: {
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  liveSyncDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#34D399',
  },
  liveSyncText: {
    color: '#A7F3D0',
    fontSize: 11,
    fontWeight: '600',
  },
  centerStage: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'center',
    alignItems: 'center',
  },
  coverStageLayout: {
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 20,
  },
  coverStageLandscape: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 28,
  },
  coverColumn: {
    alignItems: 'center',
    gap: 12,
  },
  coverFrame: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.2)',
    shadowColor: '#000000',
    shadowOpacity: 0.65,
    shadowRadius: 28,
    shadowOffset: { width: 0, height: 14 },
    elevation: 16,
  },
  coverCaption: {
    alignItems: 'center',
    gap: 2,
  },
  coverTitle: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
    textShadowColor: 'rgba(0, 0, 0, 0.75)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 8,
  },
  coverArtist: {
    color: 'rgba(255, 255, 255, 0.76)',
    fontSize: 14,
    fontWeight: '500',
    textAlign: 'center',
    textShadowColor: 'rgba(0, 0, 0, 0.75)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 6,
  },
  coverLyricsAside: {
    flex: 1,
    maxWidth: 460,
  },
  lyricsStripSlot: {
    width: '100%',
    maxWidth: 520,
  },
  lyricsBottomAnchor: {
    width: '100%',
    maxWidth: 560,
    marginTop: 'auto',
  },
  lyricsCard: {
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderRadius: 18,
    backgroundColor: 'rgba(8, 8, 14, 0.44)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    alignItems: 'center',
    gap: 6,
  },
  lyricsCardLeft: {
    alignItems: 'flex-start',
  },
  lyricActive: {
    color: '#FFFFFF',
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '700',
    textAlign: 'center',
    textShadowColor: 'rgba(0, 0, 0, 0.85)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 8,
  },
  lyricActiveLandscape: {
    fontSize: 22,
    lineHeight: 28,
  },
  lyricNext: {
    color: 'rgba(255, 255, 255, 0.6)',
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '500',
    textAlign: 'center',
  },
  lyricNextLandscape: {
    fontSize: 16,
    lineHeight: 22,
  },
  lyricAlignLeft: {
    textAlign: 'left',
  },
  topBarWrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingBottom: 16,
  },
  trackMeta: {
    flex: 1,
    minWidth: 0,
  },
  topTitle: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  topArtist: {
    color: 'rgba(255, 255, 255, 0.72)',
    fontSize: 13,
    fontWeight: '500',
    marginTop: 1,
  },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(15, 15, 24, 0.56)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.18)',
  },
  iconButtonSelected: {
    backgroundColor: '#FFFFFF',
    borderColor: '#FFFFFF',
  },
  bottomBarWrap: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
  },
  bottomBar: {
    paddingTop: 28,
    gap: 14,
  },
  bottomBarLandscape: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 20,
    gap: 16,
  },
  modeScroll: {
    flexGrow: 0,
  },
  modeScrollLandscape: {
    flex: 1,
  },
  modeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 2,
  },
  modePill: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: 'rgba(15, 15, 24, 0.62)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.18)',
  },
  modePillSelected: {
    backgroundColor: '#FFFFFF',
    borderColor: '#FFFFFF',
  },
  modePillText: {
    color: 'rgba(255, 255, 255, 0.86)',
    fontSize: 13,
    fontWeight: '600',
  },
  modePillTextSelected: {
    color: '#0A0A0F',
  },
  transportRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 20,
  },
  transportButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(15, 15, 24, 0.56)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.16)',
  },
  playButton: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
  },
  pressed: {
    opacity: 0.65,
  },
});
