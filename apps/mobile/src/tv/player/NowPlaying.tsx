import type { TrackSummary } from '@squirmy/contracts';
import type { VisualizerModeId } from '@squirmy/visualizers';
import { useIsFocused, useRouter, type Href } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, Text, TVFocusGuideView, useTVEventHandler, View, type TVRemoteEvent } from 'react-native';
import { tvMenuModule } from '../../../modules/tv-menu';
import { useLoading, usePlaybackState } from '../../playback';
import { whereItPlays } from '../../player/session';
import { useCurrentTrackHeart } from '../../player/useCurrentTrackHeart';
import { usePlaybackStatus } from '../../player/usePlaybackStatus';
import {
  cycleVisualizerMode,
  setVisualizerMode,
  setVisualizerShowLyrics,
  useVisualizerSettings,
} from '../../player/visualizerSettings';
import { Icon } from '../../ui';
import { Artwork } from '../Artwork';
import { Button, SystemButton } from '../Button';
import { TabRoot, useSidebarChrome } from '../Sidebar';
import { colors, tv, type } from '../theme';
import { Ambience } from './Ambience';
import { Carousel, coverMiddle, coverSize, sideLeft, type CoverRef } from './Carousel';
import { ink } from './ink';
import { Modes, Panels } from './Controls';
import { Lyrics } from './Lyrics';
import {
  canIdle,
  carouselSlots,
  containerTitle,
  coverPick,
  statusLine,
  togglePanel,
  visualizerModeStep,
  type Chrome,
  type Panel,
  type Slot,
} from './model';
import { Scrubber } from './Scrubber';
import { QualityBadge } from './TrackInfo';
import { useChrome } from './useChrome';
import { useMenuKey } from './useMenuKey';
import { useNowPlayingView } from './viewSetting';
import { VisualizerStage } from './VisualizerStage';

/**
 * Now Playing, a tab of its own as in the system's music app: over a backdrop made from the song's
 * colours, the queue as covers from left to right, the lyrics beside the cover, or the cover
 * alone, with the transport under them. Left alone while music plays, the controls fade and
 * leave the covers. When another device plays, this is its remote: the same screen, saying where.
 */
export function NowPlayingScreen() {
  const { current } = usePlaybackState();
  // The sidebar opens over it as over any tab; it has no pill, as the system's has none here.
  return <TabRoot pill={false}>{current ? <Playing /> : <NothingPlaying />}</TabRoot>;
}

/** A swipe or D-pad click can emit two events back-to-back; advance one visualizer mode per gesture. */
const modeSwitchGapMs = 220;

function Playing() {
  const focused = useIsFocused();
  const { session, queue, track, actions, output, remote, detached, signal } = usePlaybackState();
  const { heart, toggle: toggleHeart } = useCurrentTrackHeart();
  const [panel, setPanel] = useNowPlayingView();
  const visualizer = useVisualizerSettings();
  const sidebar = useSidebarChrome();
  const [liveTelemetry, setLiveTelemetry] = useState(false);
  const [bannerNonce, setBannerNonce] = useState(() => (panel === 'visualizer' ? 1 : 0));
  const failed = session.current?.state === 'failed';

  const panelRef = useRef(panel);
  panelRef.current = panel;
  const sidebarOpenRef = useRef(Boolean(sidebar?.isOpen));
  sidebarOpenRef.current = Boolean(sidebar?.isOpen);
  const visualizerRef = useRef(visualizer);
  visualizerRef.current = visualizer;

  // In visualizer mode while controls are hidden, left/right switches modes without waking full chrome.
  const ignoreWake = useCallback((eventType: string) => (
    panelRef.current === 'visualizer' && !sidebarOpenRef.current && visualizerModeStep(eventType) !== null
  ), []);

  const { chrome, controls, scrubber, settled, awake, hide } = useChrome(
    focused,
    canIdle({ playing: session.playing, failed }),
    ignoreWake,
  );
  const shift = useIdleShift(focused && chrome === 'idle' && panel !== 'lyrics');
  const { current, autoplay } = session;
  const { history, manual, queue: upNext, autoplayQueue } = queue;
  const slots = useMemo(() => carouselSlots({ current, autoplay }, { history, manual, queue: upNext, autoplayQueue }),
    [autoplay, autoplayQueue, current, history, manual, upNext]);

  const [cover, setCover] = useState<CoverRef | null>(null);

  useEffect(() => {
    if (panel !== 'visualizer') setLiveTelemetry(false);
  }, [panel]);

  // The cover moves aside for the lyrics, which fade in beside it; the queue's covers fade in around it.
  const aside = useRef(new Animated.Value(panel === 'lyrics' ? 1 : 0)).current;
  const spread = useRef(new Animated.Value(panel === 'queue' ? 1 : 0)).current;
  useEffect(() => {
    Animated.parallel([
      Animated.spring(aside, { toValue: panel === 'lyrics' ? 1 : 0, speed: 12, bounciness: 0, useNativeDriver: true }),
      Animated.timing(spread, { toValue: panel === 'queue' ? 1 : 0, duration: panel === 'queue' ? 380 : 220, useNativeDriver: true }),
    ]).start();
  }, [aside, panel, spread]);
  // Menu hides the controls; once they are hidden it is the system's again.
  useMenuKey(focused && chrome === 'shown', hide);
  const onPanel = useCallback((pressed: Exclude<Panel, 'none'>) => {
    const next = togglePanel(panel, pressed);
    setPanel(next);
    if (next === 'visualizer') setBannerNonce(count => count + 1);
  }, [panel, setPanel]);

  const onSelectVisualizerMode = useCallback((mode: VisualizerModeId) => {
    setVisualizerMode(mode);
    setBannerNonce(count => count + 1);
  }, []);

  const onCycleVisualizerMode = useCallback((direction: 1 | -1 = 1) => {
    cycleVisualizerMode(direction);
    setBannerNonce(count => count + 1);
  }, []);

  const onToggleVisualizerLyrics = useCallback(() => {
    setVisualizerShowLyrics(!visualizerRef.current.showLyrics);
  }, []);

  const remoteGuard = useRef({ focused, chrome });
  remoteGuard.current = { focused, chrome };
  const lastModeSwitch = useRef(0);
  useTVEventHandler(useCallback((event: TVRemoteEvent) => {
    if (!remoteGuard.current.focused || panelRef.current !== 'visualizer') return;
    if (remoteGuard.current.chrome === 'shown' || sidebarOpenRef.current) return;
    if (tvMenuModule()?.isMenuOpen()) return;
    const step = visualizerModeStep(event.eventType);
    if (step === null) return;
    // Key presses report keyDown (0) and keyUp (1); act once on release or on swipes.
    if (event.eventKeyAction !== undefined && String(event.eventKeyAction) === '0') return;
    const now = Date.now();
    if (now - lastModeSwitch.current < modeSwitchGapMs) return;
    lastModeSwitch.current = now;
    onCycleVisualizerMode(step);
  }, [onCycleVisualizerMode]));

  const onSelect = useCallback(({ entry, offset }: Slot, picked: TrackSummary | undefined) => {
    switch (coverPick(offset)) {
      case 'playPause': return actions.playPause();
      case 'previous': return actions.previousTrack();
      case 'queueEntry': return actions.playQueueEntry(entry.id);
      case 'again': if (picked) actions.playNow(picked);
    }
  }, [actions]);

  const elsewhere = remote && !output.isThisDevice;
  const where = whereItPlays(output, session.playing ? 'Playing' : 'Paused');
  const toSide = aside.interpolate({ inputRange: [0, 1], outputRange: [0, sideLeft - (1920 - coverSize) / 2] });
  const statusNode = <Status remote={elsewhere} where={where} detached={detached} />;
  const showTrackBadge = panel === 'visualizer' && visualizer.mode !== 'cover-stage' && Boolean(track);

  return <View style={styles.screen}>
    <Ambience artwork={track?.album?.artwork} track={track} active={panel !== 'visualizer'} />
    {panel === 'visualizer' ? (
      <VisualizerStage
        mode={visualizer.mode}
        track={track}
        signal={signal}
        deviceName={output.name ?? null}
        remote={elsewhere}
        focused={focused}
        chrome={chrome}
        settled={settled}
        shift={shift}
        showLyrics={visualizer.showLyrics}
        liveTelemetry={liveTelemetry}
        onLiveTelemetryChange={setLiveTelemetry}
        lyricsHeight={lyricsReach[chrome]}
        bannerNonce={bannerNonce}
        status={statusNode}
      />
    ) : <>
      <Animated.View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { transform: [{ translateX: shift.x }, { translateY: shift.y }] }]}>
        <Animated.Text numberOfLines={1} style={[styles.container, {
          // The lyrics take the top of the screen; the line gives way to them, as in the system's lyrics.
          opacity: aside.interpolate({ inputRange: [0, 0.5], outputRange: [1, 0], extrapolate: 'clamp' }),
          transform: [{ translateY: settled.interpolate({ inputRange: [0, 1], outputRange: [0, 20] }) }],
        }]}>
          {containerTitle(session.context, track?.album?.title)}
        </Animated.Text>
        <Carousel slots={slots} manual={manual.length} context={upNext.length} suggested={autoplay ? autoplayQueue.length : 0} view={panel}
          spread={spread} aside={aside} settled={settled} awake={awake} onSelect={onSelect} onCurrentCover={setCover} />
        <Animated.View style={[styles.status, { transform: [{ translateX: toSide }, { translateY: settled.interpolate({ inputRange: [0, 1], outputRange: [0, 40] }) }] }]}>
          {statusNode}
        </Animated.View>
      </Animated.View>
      {/* Alone, the cover is in the middle, not above the buttons at the right: up from them leads to it. */}
      {panel === 'none' && cover && <TVFocusGuideView destinations={[cover]} style={styles.toCover} />}
      {panel === 'lyrics' && <PanelView>
        <Lyrics track={track} live={focused} height={lyricsReach[chrome]} middle={coverMiddle} />
      </PanelView>}
    </>}
    <View style={styles.controls}>
      <Animated.View style={{ opacity: controls }}>
        <Modes
          track={track}
          shuffle={session.shuffle}
          repeat={session.repeat}
          autoplay={session.autoplay}
          songOnly={panel === 'lyrics'}
          heart={heart}
          onHeart={toggleHeart}
          actions={actions}
          awake={awake}
          live={focused}
          leading={showTrackBadge && track ? <VisualizerTrackBadge track={track} liveTelemetry={liveTelemetry} /> : undefined}
        />
      </Animated.View>
      <Animated.View style={[styles.scrubber, { opacity: scrubber }]}>
        <Scrubber awake={awake} disabled={failed} live={focused} hasTVPreferredFocus />
      </Animated.View>
      {/* Centred under the progress bar, in the bottom row's empty middle, where the elapsed time riding the playhead cannot reach it. */}
      <Animated.View pointerEvents="none" style={[styles.badge, { opacity: scrubber }]}>
        <QualityBadge signal={signal} />
      </Animated.View>
      <Animated.View style={{ opacity: controls }}>
        <Panels
          panel={panel}
          onPanel={onPanel}
          visualizerMode={visualizer.mode}
          visualizerShowLyrics={visualizer.showLyrics}
          onSelectVisualizerMode={onSelectVisualizerMode}
          onCycleVisualizerMode={onCycleVisualizerMode}
          onToggleVisualizerLyrics={onToggleVisualizerLyrics}
          outputIcon={output.icon}
          elsewhere={elsewhere || detached}
          awake={awake}
        />
      </Animated.View>
    </View>
  </View>;
}

/** Compact track identity tucked above the left of the scrubber while controls show in visualizer modes. */
const VisualizerTrackBadge = memo(function VisualizerTrackBadge({
  track,
  liveTelemetry,
}: {
  track: TrackSummary;
  liveTelemetry: boolean;
}) {
  return <View pointerEvents="none" style={styles.trackBadge}>
    <Artwork artwork={track.album?.artwork} size={56} radius={10} focusEffect={false} />
    <View style={styles.trackBadgeWords}>
      <Text numberOfLines={1} style={styles.trackBadgeTitle}>{track.title}</Text>
      {track.artistCredit ? <Text numberOfLines={1} style={styles.trackBadgeArtist}>{track.artistCredit}</Text> : null}
    </View>
    {liveTelemetry && <View style={styles.liveChip}>
      <Icon name="dot.radiowaves.left.and.right" size={18} color="#7AF0BE" />
      <Text style={styles.liveChipText}>Live sync</Text>
    </View>}
  </View>;
});

/**
 * How far down the screen the lyrics reach: to just above the controls while they show, above
 * the progress bar alone after Menu, and near the bottom once everything but the covers has faded.
 */
const lyricsReach: Record<Chrome, number> = { shown: 790, menu: 880, idle: 1040 };

const idleOffsets = [[3, 2], [-2, 4], [-4, -2], [2, -3]] as const;

/** Move the artwork and labels slightly during extended idle playback. */
function useIdleShift(idle: boolean) {
  const x = useRef(new Animated.Value(0)).current;
  const y = useRef(new Animated.Value(0)).current;
  const [reduceMotion, setReduceMotion] = useState(true);
  useEffect(() => {
    let listening = true;
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', enabled => {
      listening = false;
      setReduceMotion(enabled);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(enabled => {
      if (listening) setReduceMotion(enabled);
    }, () => undefined);
    return () => { listening = false; subscription.remove(); };
  }, []);
  useEffect(() => {
    if (!idle || reduceMotion) {
      x.setValue(0);
      y.setValue(0);
      return;
    }
    let step = 0;
    const timer = setInterval(() => {
      const [nextX, nextY] = idleOffsets[step++ % idleOffsets.length]!;
      Animated.parallel([
        Animated.timing(x, { toValue: nextX, duration: 1800, useNativeDriver: true, isInteraction: false }),
        Animated.timing(y, { toValue: nextY, duration: 1800, useNativeDriver: true, isInteraction: false }),
      ]).start();
    }, 60_000);
    return () => {
      clearInterval(timer);
      x.stopAnimation();
      y.stopAnimation();
    };
  }, [idle, reduceMotion, x, y]);
  return { x, y };
}

/** The lyrics, fading in to the right of the cover. */
function PanelView({ children }: { children: ReactNode }) {
  const appear = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(appear, { toValue: 1, duration: 380, delay: 120, useNativeDriver: true }).start();
  }, [appear]);
  return <Animated.View style={[styles.panel, { opacity: appear, transform: [{ translateX: appear.interpolate({ inputRange: [0, 1], outputRange: [60, 0] }) }] }]}>
    {children}
  </Animated.View>;
}

/**
 * The line under the titles: what playback has to report, a song slow to load, or where the
 * music plays when it is not here. It reads the status store itself, so a notice redraws only it.
 * A notice that can be taken back (a song removed from the queue, the queue cleared) has its
 * button beside it, as on the phone.
 */
const Status = memo(function Status({ remote, where, detached }: { remote: boolean; where: string; detached: boolean }) {
  const notice = usePlaybackStatus();
  const loading = useLoading();
  const line = statusLine({ notice, slow: loading === 'slow', remote, where, detached });
  if (!line) return null;
  return <View accessibilityLiveRegion="polite" style={styles.statusLine}>
    {line.tone === 'quiet' && remote && <Icon name="airplay.audio" size={26} color={ink.muted} />}
    <Text numberOfLines={2} style={[styles.statusText, line.tone === 'notice' && styles.notice]}>
      {line.text}{line.detail ? <Text style={styles.statusDetail}>{`\n${line.detail}`}</Text> : null}
    </Text>
    {line.tone === 'notice' && notice?.action && <SystemButton label={notice.action.label} onPress={notice.action.run} />}
  </View>;
});

/** Nothing in the session: a calm page with the way back to music. */
function NothingPlaying() {
  const router = useRouter();
  return <View style={styles.screen}>
    <Ambience artwork={null} />
    <View style={styles.nothing}>
      <Icon name="music.note" size={110} color={ink.muted} />
      <Text style={styles.nothingTitle}>Not Playing</Text>
      <Text style={styles.nothingDetail}>Choose an album, a playlist or a song, and it plays here.</Text>
      <Button label="Go to Home" icon="house.fill" hasTVPreferredFocus onPress={() => router.navigate('/(tabs)/(home)' as Href)} />
    </View>
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background, overflow: 'hidden' },
  container: { position: 'absolute', top: 72, left: 360, right: 360, textAlign: 'center', fontSize: 28, lineHeight: 35, fontWeight: '500', color: ink.text },
  status: { position: 'absolute', top: 808, left: (1920 - 640) / 2, width: 640, alignItems: 'center' },
  statusLine: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  statusText: { ...type.callout, fontSize: 27, color: ink.muted, textAlign: 'center' },
  notice: { color: ink.text, fontWeight: '600' },
  statusDetail: { color: ink.muted, fontWeight: '500' },
  // From the top of the screen: the lyrics fade out at their own edges, down to `lyricsReach`.
  panel: { position: 'absolute', top: 0, left: sideLeft + coverSize + 168, right: 180 },
  // Above the buttons at the right of the controls; a press up from them lands on it.
  toCover: { position: 'absolute', left: 1250, right: tv.gutter, top: 780, height: 16 },
  controls: { position: 'absolute', left: 0, right: 0, top: 803 },
  scrubber: { marginTop: 17, marginBottom: 16 },
  badge: { position: 'absolute', left: 0, right: 0, top: 70 + 17 + 70 + 16, height: 70, alignItems: 'center', justifyContent: 'center' },
  nothing: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 24, paddingHorizontal: tv.gutter },
  nothingTitle: { ...type.title1, color: ink.text },
  nothingDetail: { ...type.body, color: ink.muted, textAlign: 'center', marginBottom: 20 },
  trackBadge: { flexDirection: 'row', alignItems: 'center', gap: 16, maxWidth: 920 },
  trackBadgeWords: { flexShrink: 1, minWidth: 0 },
  trackBadgeTitle: { ...type.body, fontSize: 27, fontWeight: '600', color: ink.text },
  trackBadgeArtist: { ...type.caption, fontSize: 23, color: ink.muted },
  liveChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 5,
    borderRadius: 16,
    backgroundColor: 'rgba(52, 211, 153, 0.18)',
    borderWidth: 1,
    borderColor: 'rgba(122, 240, 190, 0.36)',
  },
  liveChipText: { fontSize: 20, fontWeight: '600', color: '#A7F3D0' },
});
