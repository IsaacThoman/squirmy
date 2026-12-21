import type { TrackSummary } from '@squirmy/contracts';
import { useIsFocused, useRouter, type Href } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, Text, TVFocusGuideView, View } from 'react-native';
import { useLoading, usePlaybackState } from '../../playback';
import { whereItPlays } from '../../player/session';
import { useCurrentTrackHeart } from '../../player/useCurrentTrackHeart';
import { usePlaybackStatus } from '../../player/usePlaybackStatus';
import { Icon } from '../../ui';
import { Button, SystemButton } from '../Button';
import { TabRoot, useSidebarChrome } from '../Sidebar';
import { colors, tv, type } from '../theme';
import { nativeVisualizer } from '../../../modules/audio-engine';
import { Visualizer } from '../../player/Visualizer';
import { useVisualizerSettings } from '../../player/visualizerSettings';
import { Ambience } from './Ambience';
import { Carousel, coverMiddle, coverSize, sideLeft, type CoverRef } from './Carousel';
import { ink } from './ink';
import { Modes, Panels } from './Controls';
import { Lyrics } from './Lyrics';
import { canIdle, carouselSlots, containerTitle, coverPick, showingLyrics, showingVisualizer, statusLine, togglePanel, type Chrome, type PanelButton, type Slot } from './model';
import { Scrubber } from './Scrubber';
import { QualityBadge } from './TrackInfo';
import { useChrome } from './useChrome';
import { useMenuKey } from './useMenuKey';
import { useNowPlayingView } from './viewSetting';

/**
 * Now Playing, a tab of its own as in the system's music app: over a backdrop made from the song's
 * colours, the queue as covers from left to right, the lyrics beside the cover, or the cover
 * alone, or a visualizer with optional lyrics, with the transport under them. Left alone while music plays, the controls fade and
 * leave the covers. When another device plays, this is its remote: the same screen, saying where.
 */
export function NowPlayingScreen() {
  const { current } = usePlaybackState();
  // The sidebar opens over it as over any tab; it has no pill, as the system's has none here.
  return <TabRoot pill={false}>{current ? <Playing /> : <NothingPlaying />}</TabRoot>;
}

function Playing() {
  const focused = useIsFocused();
  const { session, queue, track, actions, output, remote, detached, signal } = usePlaybackState();
  const { heart, toggle: toggleHeart } = useCurrentTrackHeart();
  const [stored, setPanel] = useNowPlayingView();
  const { backdrop } = useVisualizerSettings();
  const available = !!nativeVisualizer();
  const panel = !available && showingVisualizer(stored) ? (showingLyrics(stored) ? 'lyrics' : 'none') : stored;
  const visual = showingVisualizer(panel);
  const lyrics = showingLyrics(panel);
  const sidebar = useSidebarChrome();
  const visible = focused && !sidebar?.isOpen;
  const failed = session.current?.state === 'failed';
  const { chrome, controls, scrubber, settled, awake, hide } = useChrome(focused, canIdle({ playing: session.playing, failed }));
  const shift = useIdleShift(focused && chrome === 'idle' && !lyrics);
  const { current, autoplay } = session;
  const { history, manual, queue: upNext, autoplayQueue } = queue;
  const slots = useMemo(() => carouselSlots({ current, autoplay }, { history, manual, queue: upNext, autoplayQueue }),
    [autoplay, autoplayQueue, current, history, manual, upNext]);

  const [cover, setCover] = useState<CoverRef | null>(null);

  // The cover moves aside for the lyrics, which fade in beside it; the queue's covers fade in around it.
  const aside = useRef(new Animated.Value(lyrics ? 1 : 0)).current;
  const spread = useRef(new Animated.Value(panel === 'queue' ? 1 : 0)).current;
  useEffect(() => {
    Animated.parallel([
      Animated.spring(aside, { toValue: lyrics ? 1 : 0, speed: 12, bounciness: 0, useNativeDriver: true }),
      Animated.timing(spread, { toValue: panel === 'queue' ? 1 : 0, duration: panel === 'queue' ? 380 : 220, useNativeDriver: true }),
    ]).start();
  }, [aside, lyrics, panel, spread]);
  // Menu hides the controls; once they are hidden it is the system's again.
  useMenuKey(focused && chrome === 'shown', hide);
  const onPanel = useCallback((pressed: PanelButton) => setPanel(togglePanel(panel, pressed)), [panel, setPanel]);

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
  return <View style={styles.screen}>
    {visible && available && (visual || backdrop)
      ? <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, {
        transform: [{ translateX: shift.x }, { translateY: shift.y }, { scale: 1.01 }],
      }]}>
        <Visualizer backdrop={!visual} dim={!visual || lyrics ? 1 : chrome === 'idle' ? 0 : 0.6} />
      </Animated.View>
      : <Ambience artwork={track?.album?.artwork} />}
    <Animated.View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { transform: [{ translateX: shift.x }, { translateY: shift.y }] }]}>
      {visual ? <Animated.Text numberOfLines={1} style={[styles.visualTrack, lyrics && styles.visualAside, { opacity: controls }]}>
        {[track?.title, track?.artistCredit].filter(Boolean).join(' · ')}
      </Animated.Text> : <>
        <Animated.Text numberOfLines={1} style={[styles.container, {
          // The lyrics take the top of the screen; the line gives way to them, as in the system's lyrics.
          opacity: aside.interpolate({ inputRange: [0, 0.5], outputRange: [1, 0], extrapolate: 'clamp' }),
          transform: [{ translateY: settled.interpolate({ inputRange: [0, 1], outputRange: [0, 20] }) }],
        }]}>
          {containerTitle(session.context, track?.album?.title)}
        </Animated.Text>
        <Carousel slots={slots} manual={manual.length} context={upNext.length} suggested={autoplay ? autoplayQueue.length : 0} view={panel}
          spread={spread} aside={aside} settled={settled} awake={awake} onSelect={onSelect} onCurrentCover={setCover} />
      </>}
      <Animated.View style={[styles.status, { opacity: visual ? controls : 1, transform: [{ translateX: toSide }, { translateY: settled.interpolate({ inputRange: [0, 1], outputRange: [0, 40] }) }] }]}>
        <Status remote={elsewhere} where={where} detached={detached} />
      </Animated.View>
    </Animated.View>
    {/* Alone, the cover is in the middle, not above the buttons at the right: up from them leads to it. */}
    {panel === 'none' && cover && <TVFocusGuideView destinations={[cover]} style={styles.toCover} />}
    {lyrics && <PanelView>
      <Lyrics track={track} live={focused} height={lyricsReach[chrome]} middle={coverMiddle} />
    </PanelView>}
    <View style={styles.controls}>
      <Animated.View style={{ opacity: controls }}>
        <Modes track={track} shuffle={session.shuffle} repeat={session.repeat} autoplay={session.autoplay} songOnly={lyrics}
          heart={heart} onHeart={toggleHeart} actions={actions} awake={awake} live={focused} />
      </Animated.View>
      <Animated.View style={[styles.scrubber, { opacity: scrubber }]}>
        <Scrubber awake={awake} disabled={failed} live={focused} hasTVPreferredFocus />
      </Animated.View>
      {/* Centred under the progress bar, in the bottom row's empty middle, where the elapsed time riding the playhead cannot reach it. */}
      <Animated.View pointerEvents="none" style={[styles.badge, { opacity: scrubber }]}>
        <QualityBadge signal={signal} />
      </Animated.View>
      <Animated.View style={{ opacity: controls }}>
        <Panels panel={panel} onPanel={onPanel} outputIcon={output.icon} elsewhere={elsewhere || detached} awake={awake} />
      </Animated.View>
    </View>
  </View>;
}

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
  visualTrack: { ...type.callout, position: 'absolute', top: 64, left: tv.gutter, right: tv.gutter, textAlign: 'center', color: ink.text },
  visualAside: { right: 1060 },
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
});
