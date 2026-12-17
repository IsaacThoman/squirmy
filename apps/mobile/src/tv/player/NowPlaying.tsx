import { useIsFocused, useRouter, type Href } from 'expo-router';
import { memo, useEffect, useRef } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLoading, usePlaybackState } from '../../playback';
import { whereItPlays } from '../../player/session';
import { nextEntry } from '../../player/skipSwipe';
import { usePlaybackStatus } from '../../player/usePlaybackStatus';
import { Icon } from '../../ui';
import { useBackgroundBlurSetting, useIdleStageSetting, useLightsOut, useTvAccessibility } from '../appearance';
import { Button, SystemButton } from '../Button';
import { TabRoot, useSidebarChrome } from '../Sidebar';
import { colors, tv, type } from '../theme';
import { Ambience } from './Ambience';
import { ArtistPoster, Carousel } from './Carousel';
import { Controls } from './Controls';
import { ink } from './ink';
import { PartyDock, usePartyQrDock } from './ListenTogetherPanel';
import { Lyrics } from './Lyrics';
import { canIdle, statusLine } from './model';
import { QueueList } from './QueueList';
import { Scrubber } from './Scrubber';
import { useChrome } from './useChrome';
import { useMenuKey } from './useMenuKey';
import { useNowPlayingView } from './viewSetting';

export function NowPlayingScreen() {
  const { current } = usePlaybackState();
  return <TabRoot pill={false} hideMiniPlayer>{current ? <Playing /> : <NothingPlaying />}</TabRoot>;
}

function Playing() {
  const onScreen = useIsFocused();
  const sidebar = useSidebarChrome();
  const focused = onScreen && !sidebar?.isOpen;
  const { session, queue, track, output, remote, detached, jam } = usePlaybackState();
  const [view] = useNowPlayingView();
  const [stage] = useIdleStageSetting();
  const [blur] = useBackgroundBlurSetting();
  const [lightsOut] = useLightsOut();
  const [dock] = usePartyQrDock();
  const failed = session.current?.state === 'failed';
  const { chrome, controls, settled, awake, hide, wake } = useChrome(focused && canIdle({ playing: session.playing, failed }));
  const visible = chrome === 'shown';
  const idle = chrome === 'idle';
  const shift = useIdleShift(focused && idle);
  const artist = idle && view === 'artwork' && stage === 'artist' && blur && !lightsOut ? track?.artists[0]?.id : null;
  const where = whereItPlays(output, session.playing ? 'Playing' : 'Paused');
  useMenuKey(focused && visible, hide);
  return <View style={styles.screen}>
    <Ambience artwork={track?.album?.artwork} />
    <View style={StyleSheet.absoluteFill}>
      <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ translateX: shift.x }, { translateY: shift.y }] }]}>
        <Carousel track={track} view={view} dock={dock} idle={idle} visible={visible} settled={settled} awake={awake} failed={failed} />
        {view === 'lyrics' && <View style={[styles.panel, dock && styles.docked]}>
          <Lyrics track={track} live={focused} height={visible ? 810 : 1040} middle={idle ? 434 : 340} />
        </View>}
        {view === 'queue' && <View style={[styles.panel, styles.queue, dock && styles.docked, !visible && styles.expanded]}>
          <QueueList awake={awake} focusable={visible} />
        </View>}
      </Animated.View>
      {artist && track && <ArtistPoster key={artist} artistId={artist} track={track} />}
      <Animated.View style={[styles.controls, { opacity: lightsOut ? Animated.multiply(controls, 0.78) : controls }]} pointerEvents={visible ? 'auto' : 'none'} accessibilityElementsHidden={!visible}>
        <View style={[styles.status, view !== 'artwork' && styles.splitStatus]}>
          <Status remote={remote && !output.isThisDevice} where={where} detached={detached} />
        </View>
        <Scrubber key={session.current?.id} awake={awake} disabled={failed} live={focused && visible} hasTVPreferredFocus={visible && focused} />
        <Controls visible={visible} awake={awake} />
      </Animated.View>
    </View>
    {jam && dock && focused && <PartyDock jam={jam} next={nextEntry({ ...session, ...queue })} />}
    {/* A dedicated focus target consumes Select while the native buttons are hidden. */}
    {!visible && focused && <Pressable style={StyleSheet.absoluteFill} hasTVPreferredFocus accessibilityLabel="Show playback controls"
      tvParallaxProperties={{ enabled: false }} onPress={wake} />}
  </View>;
}

const idleOffsets = [[3, 2], [-2, 4], [-4, -2], [2, -3]] as const;

/** Move the artwork and labels slightly during extended idle playback. */
function useIdleShift(idle: boolean) {
  const x = useRef(new Animated.Value(0)).current;
  const y = useRef(new Animated.Value(0)).current;
  const { reduceMotion } = useTvAccessibility();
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
  status: { position: 'absolute', bottom: '100%', left: 240, right: 240, alignItems: 'center', marginBottom: 12 },
  splitStatus: { left: 50, right: 1200 },
  statusLine: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  statusText: { fontSize: 23, color: ink.muted, flexShrink: 1, textAlign: 'center' },
  notice: { color: ink.text, fontWeight: '600' },
  statusDetail: { color: ink.muted, fontWeight: '500' },
  panel: { position: 'absolute', top: 0, left: 760, right: 120 },
  queue: { top: 72, bottom: 280, right: 96, overflow: 'hidden' },
  docked: { right: 340 },
  expanded: { bottom: 60 },
  controls: { position: 'absolute', left: 0, right: 0, bottom: 66, gap: 26 },
  nothing: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 24, paddingHorizontal: tv.gutter },
  nothingTitle: { ...type.title1, color: ink.text },
  nothingDetail: { ...type.body, color: ink.muted, textAlign: 'center', marginBottom: 20 },
});
