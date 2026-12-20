import type { SignalPath, TrackSummary } from '@squirmy/contracts';
import { getVisualizerMode, type VisualizerModeId } from '@squirmy/visualizers';
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, Platform, StyleSheet, Text, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useLyrics, useTrackSonic } from '../../data/queries';
import { VisualizerSurface } from '../../native/VisualizerSurface';
import { useIsPlaying, useLoading } from '../../playback';
import { lyricLines } from '../../player/lyrics';
import { Icon } from '../../ui';
import { Artwork } from '../Artwork';
import { ExplicitMark } from '../ExplicitMark';
import { NowIndicator } from '../NowIndicator';
import { tv, type } from '../theme';
import { coverMiddle, coverSize, sideLeft } from './Carousel';
import { ink } from './ink';
import { Lyrics } from './Lyrics';
import {
  studioScopeReadout,
  visualizerModeBannerTitle,
  visualizerOverlayDim,
  type Chrome,
} from './model';

/** How long the top-center mode banner stays up after a mode switch. */
const BANNER_HOLD_MS = 2400;
const coverTop = 170;
const centreLeft = (1920 - coverSize) / 2;
const toSide = sideLeft - centreLeft;
const settleBy = 40;
const monoFont = Platform.select({ ios: 'Menlo', default: 'monospace' });

export type VisualizerStageProps = {
  mode: VisualizerModeId;
  track: TrackSummary | undefined;
  signal: SignalPath | null;
  deviceName: string | null;
  remote: boolean;
  focused: boolean;
  chrome: Chrome;
  settled: Animated.Value;
  shift: { x: Animated.Value; y: Animated.Value };
  showLyrics: boolean;
  liveTelemetry: boolean;
  onLiveTelemetryChange: (live: boolean) => void;
  lyricsHeight: number;
  /** Bumped whenever the mode banner should pop up (mode switch or entering visualizer). */
  bannerNonce: number;
  /** Status line (notices, slow loading, remote device). */
  status: ReactNode;
};

/**
 * Full-screen tvOS Metal visualizer stage for Now Playing.
 * Renders the GPU `VisualizerSurface` behind mode-specific overlays (Cover Stage artwork + title,
 * Studio Scope monospace signal-path readout, optional synced lyrics, and a transient top-center
 * mode banner), with OLED burn-in idle shift on every stationary overlay.
 */
export const VisualizerStage = memo(function VisualizerStage({
  mode,
  track,
  signal,
  deviceName,
  remote,
  focused,
  chrome,
  settled,
  shift,
  showLyrics,
  liveTelemetry,
  onLiveTelemetryChange,
  lyricsHeight,
  bannerNonce,
  status,
}: VisualizerStageProps) {
  const lyrics = useLyrics(showLyrics ? track : undefined);
  const hasLyrics = useMemo(() => {
    if (!showLyrics || !lyrics.data || lyrics.data.instrumental) return false;
    return lyricLines(lyrics.data).lines.length > 0;
  }, [lyrics.data, showLyrics]);
  const lyricsVisible = showLyrics && hasLyrics;
  const overlayDim = visualizerOverlayDim({ chrome, showLyrics: lyricsVisible });
  const isCoverStage = mode === 'cover-stage';
  const isStudioScope = mode === 'studio-scope';

  return <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
    <VisualizerSurface
      mode={mode}
      track={track}
      visible={focused}
      overlayDim={overlayDim}
      onLiveTelemetryChange={onLiveTelemetryChange}
    />
    <Animated.View
      pointerEvents="box-none"
      style={[StyleSheet.absoluteFill, { transform: [{ translateX: shift.x }, { translateY: shift.y }] }]}
    >
      {isStudioScope && (
        <StudioScopeHud
          trackId={focused ? track?.id : undefined}
          signal={signal}
          deviceName={deviceName}
          remote={remote}
          liveTelemetry={liveTelemetry}
          chrome={chrome}
        />
      )}
      {isCoverStage && (
        <CoverStageOverlay
          track={track}
          lyricsVisible={lyricsVisible}
          settled={settled}
          status={status}
        />
      )}
      {lyricsVisible && (
        <VisualizerLyrics
          track={track}
          live={focused}
          height={lyricsHeight}
          besideCover={isCoverStage}
        />
      )}
      {!isCoverStage && (
        <View pointerEvents="box-none" style={styles.floatingStatus}>
          {status}
        </View>
      )}
    </Animated.View>
    <ModeBanner
      mode={mode}
      liveTelemetry={liveTelemetry}
      trigger={bannerNonce}
      lowered={isStudioScope}
    />
  </View>;
});

const CoverStageOverlay = memo(function CoverStageOverlay({
  track,
  lyricsVisible,
  settled,
  status,
}: {
  track: TrackSummary | undefined;
  lyricsVisible: boolean;
  settled: Animated.Value;
  status: ReactNode;
}) {
  const aside = useRef(new Animated.Value(lyricsVisible ? 1 : 0)).current;
  useEffect(() => {
    Animated.spring(aside, {
      toValue: lyricsVisible ? 1 : 0,
      speed: 12,
      bounciness: 0,
      useNativeDriver: true,
    }).start();
  }, [aside, lyricsVisible]);
  const translateX = aside.interpolate({ inputRange: [0, 1], outputRange: [0, toSide] });
  const translateY = settled.interpolate({ inputRange: [0, 1], outputRange: [0, settleBy] });

  return <Animated.View
    pointerEvents="box-none"
    style={[styles.coverStage, { transform: [{ translateX }, { translateY }] }]}
  >
    <View style={styles.coverFrame}>
      <Artwork artwork={track?.album?.artwork} size={coverSize} radius={22} focusEffect={false} />
    </View>
    <View style={styles.coverWords}>
      <View style={styles.titleLine}>
        <PlayingMark color={ink.text} />
        <Text numberOfLines={1} style={styles.coverTitle}>{track?.title ?? ''}</Text>
        {track?.explicit && <ExplicitMark color={ink.muted} />}
      </View>
      {track?.artistCredit ? <Text numberOfLines={1} style={styles.coverArtist}>{track.artistCredit}</Text> : null}
    </View>
    <View pointerEvents="box-none" style={styles.coverStatus}>
      {status}
    </View>
  </Animated.View>;
});

function PlayingMark({ color }: { color: string }) {
  const playing = useIsPlaying();
  const loading = useLoading();
  return <NowIndicator playing={playing} loading={loading !== 'none'} color={color} />;
}

const VisualizerLyrics = memo(function VisualizerLyrics({
  track,
  live,
  height,
  besideCover,
}: {
  track: TrackSummary | undefined;
  live: boolean;
  height: number;
  besideCover: boolean;
}) {
  const appear = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(appear, { toValue: 1, duration: 360, useNativeDriver: true }).start();
  }, [appear]);
  return <Animated.View style={[besideCover ? styles.lyricsBeside : styles.lyricsCentered, { opacity: appear }]}>
    <Lyrics track={track} live={live} height={height} middle={coverMiddle} />
  </Animated.View>;
});

const StudioScopeHud = memo(function StudioScopeHud({
  trackId,
  signal,
  deviceName,
  remote,
  liveTelemetry,
  chrome,
}: {
  trackId: string | undefined;
  signal: SignalPath | null;
  deviceName: string | null;
  remote: boolean;
  liveTelemetry: boolean;
  chrome: Chrome;
}) {
  const sonic = useTrackSonic(trackId).data;
  const readout = useMemo(
    () => studioScopeReadout({ signal, sonic, deviceName, remote, liveTelemetry }),
    [deviceName, liveTelemetry, remote, signal, sonic],
  );
  const pathText = readout.format.join(' · ');
  const sonicText = readout.sonic.join(' · ');
  const deviceTag = remote && readout.deviceName ? `${readout.deviceName} · ${readout.sourceLabel}` : readout.sourceLabel;

  return <View
    pointerEvents="none"
    accessible
    accessibilityLabel={['Audio telemetry', pathText, sonicText, deviceTag].filter(Boolean).join(', ')}
    style={[styles.scopeHud, chrome !== 'shown' && styles.scopeHudIdle]}
  >
    {pathText ? <Text numberOfLines={1} style={styles.scopePrimary}>{pathText}</Text> : null}
    {sonicText ? <>
      {pathText ? <View style={styles.scopeDivider} /> : null}
      <Text numberOfLines={1} style={styles.scopeSecondary}>{sonicText}</Text>
    </> : null}
    {(pathText || sonicText) ? <View style={styles.scopeDivider} /> : null}
    <View style={styles.scopeSource}>
      <View style={[styles.scopeDot, readout.liveSync ? styles.scopeDotLive : styles.scopeDotLocal]} />
      <Text numberOfLines={1} style={[styles.scopeTag, readout.liveSync && styles.scopeTagLive]}>{deviceTag}</Text>
    </View>
  </View>;
});

const ModeBanner = memo(function ModeBanner({
  mode,
  liveTelemetry,
  trigger,
  lowered,
}: {
  mode: VisualizerModeId;
  liveTelemetry: boolean;
  trigger: number;
  lowered: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const [shown, setShown] = useState(trigger > 0);
  const opacity = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(-10)).current;

  useEffect(() => {
    if (trigger <= 0) return;
    setShown(true);
    opacity.stopAnimation();
    translateY.stopAnimation();
    if (reduceMotion) {
      opacity.setValue(1);
      translateY.setValue(0);
    } else {
      Animated.parallel([
        Animated.timing(opacity, { toValue: 1, duration: 180, useNativeDriver: true }),
        Animated.timing(translateY, { toValue: 0, duration: 180, useNativeDriver: true }),
      ]).start();
    }
    const timer = setTimeout(() => {
      if (reduceMotion) {
        opacity.setValue(0);
        setShown(false);
        return;
      }
      Animated.parallel([
        Animated.timing(opacity, { toValue: 0, duration: 450, useNativeDriver: true }),
        Animated.timing(translateY, { toValue: -8, duration: 450, useNativeDriver: true }),
      ]).start(({ finished }) => {
        if (finished) setShown(false);
      });
    }, BANNER_HOLD_MS);
    return () => {
      clearTimeout(timer);
      opacity.stopAnimation();
      translateY.stopAnimation();
    };
  }, [mode, opacity, reduceMotion, translateY, trigger]);

  if (!shown) return null;
  const info = getVisualizerMode(mode);
  const heading = visualizerModeBannerTitle(mode);

  return <View pointerEvents="none" style={[styles.bannerWrap, lowered && styles.bannerLowered]}>
    <Animated.View
      accessibilityLiveRegion="polite"
      accessibilityLabel={[heading, info.description, liveTelemetry ? 'Live sync' : null].filter(Boolean).join('. ')}
      style={[styles.banner, { opacity, transform: [{ translateY }] }]}
    >
      <View style={styles.bannerHeader}>
        <Icon name="sparkles" size={24} color={ink.text} />
        <Text numberOfLines={1} style={styles.bannerTitle}>{heading}</Text>
        {liveTelemetry && <View style={styles.livePill}>
          <Icon name="dot.radiowaves.left.and.right" size={18} color="#7AF0BE" />
          <Text style={styles.liveText}>Live sync</Text>
        </View>}
      </View>
      <Text numberOfLines={2} style={styles.bannerDescription}>{info.description}</Text>
    </Animated.View>
  </View>;
});

const styles = StyleSheet.create({
  coverStage: {
    position: 'absolute',
    top: coverTop,
    left: centreLeft,
    width: coverSize,
    alignItems: 'center',
  },
  coverFrame: {
    borderRadius: 22,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    shadowColor: '#000000',
    shadowOpacity: 0.72,
    shadowRadius: 48,
    shadowOffset: { width: 0, height: 24 },
  },
  coverWords: {
    marginTop: 20,
    width: coverSize,
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
  },
  titleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    maxWidth: '100%',
  },
  coverTitle: {
    ...type.body,
    fontSize: 31,
    fontWeight: '600',
    color: ink.text,
    flexShrink: 1,
    textAlign: 'center',
    textShadowColor: 'rgba(0,0,0,0.75)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 12,
  },
  coverArtist: {
    ...type.body,
    fontSize: 28,
    color: ink.muted,
    textAlign: 'center',
    textShadowColor: 'rgba(0,0,0,0.75)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 10,
  },
  coverStatus: {
    marginTop: 14,
    width: 640,
    alignItems: 'center',
  },
  floatingStatus: {
    position: 'absolute',
    top: 724,
    left: (1920 - 760) / 2,
    width: 760,
    alignItems: 'center',
  },
  lyricsBeside: {
    position: 'absolute',
    top: 0,
    left: sideLeft + coverSize + 168,
    right: 180,
  },
  lyricsCentered: {
    position: 'absolute',
    top: 0,
    left: 340,
    right: 340,
  },
  scopeHud: {
    position: 'absolute',
    top: 48,
    left: tv.gutter,
    maxWidth: 1760,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: 16,
    backgroundColor: 'rgba(10, 12, 16, 0.68)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    opacity: 0.96,
  },
  scopeHudIdle: {
    opacity: 0.68,
  },
  scopePrimary: {
    fontFamily: monoFont,
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: 0.6,
    color: ink.text,
    fontVariant: ['tabular-nums'],
  },
  scopeSecondary: {
    fontFamily: monoFont,
    fontSize: 19,
    fontWeight: '500',
    letterSpacing: 0.5,
    color: 'rgba(255,255,255,0.78)',
    fontVariant: ['tabular-nums'],
  },
  scopeDivider: {
    width: 1,
    height: 18,
    backgroundColor: 'rgba(255,255,255,0.22)',
  },
  scopeSource: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  scopeDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  scopeDotLive: {
    backgroundColor: '#5CE1A6',
  },
  scopeDotLocal: {
    backgroundColor: 'rgba(255,255,255,0.68)',
  },
  scopeTag: {
    fontFamily: monoFont,
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: 0.8,
    color: 'rgba(255,255,255,0.82)',
  },
  scopeTagLive: {
    color: '#7AF0BE',
  },
  bannerWrap: {
    position: 'absolute',
    top: 52,
    left: tv.gutter,
    right: tv.gutter,
    alignItems: 'center',
  },
  bannerLowered: {
    top: 122,
  },
  banner: {
    maxWidth: 860,
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 32,
    paddingVertical: 18,
    borderRadius: 28,
    backgroundColor: 'rgba(18, 18, 24, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    shadowColor: '#000000',
    shadowOpacity: 0.45,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
  },
  bannerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  bannerTitle: {
    ...type.callout,
    fontSize: 30,
    fontWeight: '700',
    color: ink.text,
    fontVariant: ['tabular-nums'],
  },
  bannerDescription: {
    ...type.caption,
    fontSize: 23,
    color: ink.muted,
    textAlign: 'center',
  },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 4,
    borderRadius: 16,
    backgroundColor: 'rgba(52, 211, 153, 0.18)',
    borderWidth: 1,
    borderColor: 'rgba(122, 240, 190, 0.36)',
  },
  liveText: {
    fontSize: 20,
    fontWeight: '600',
    color: '#A7F3D0',
  },
});
