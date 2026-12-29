import { milkdropPreset } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';
import { useIsFocused, useRouter, type Href } from 'expo-router';
import { memo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, Text, View } from 'react-native';
import { useAddedBy, useAppActive, useLoading, usePlaybackState } from '../../playback';
import { whereItPlays } from '../../player/session';
import { useCurrentTrackHeart } from '../../player/useCurrentTrackHeart';
import { usePlaybackStatus } from '../../player/usePlaybackStatus';
import { Icon } from '../../ui';
import { Button, SystemButton } from '../Button';
import { SidebarPill, TabRoot, useSidebarChrome } from '../Sidebar';
import { colors, tv, type } from '../theme';
import { nativeVisualizer } from '../../../modules/audio-engine';
import { Visualizer } from '../../player/Visualizer';
import { Artwork } from '../Artwork';
import { ExplicitMark } from '../ExplicitMark';
import { Focusable } from '../Focusable';
import { Menu } from '../Menu';
import { nowPlayingMenu } from '../menuModel';
import { useTrackMenu } from '../menus';
import { Ambience } from './Ambience';
import { QueuePane } from './QueuePane';
import { GuestCode, guestCodeHeight, guestCodeSize } from './GuestCode';
import { ink } from './ink';
import { Controls } from './Controls';
import { Lyrics } from './Lyrics';
import { canIdle, containerTitle, displayView, statusLine, togglePanel } from './model';
import { Scrubber, type ScrubberRef } from './Scrubber';
import { QualityBadge } from './TrackInfo';
import { useChrome } from './useChrome';
import { useGuestCode } from './useGuestCode';
import { useMenuKey } from './useMenuKey';
import { useNowPlayingView } from './viewSetting';

/** One stage for the current song, lyrics and queue. Changing the layout leaves the visualizer mounted. */
export function NowPlayingScreen() {
  const { current } = usePlaybackState();
  return <TabRoot pill={!current}>{current ? <Playing /> : <NothingPlaying />}</TabRoot>;
}

const coverSize = 558;
const coverTop = 136;
const compactSize = 94;
const compactTop = 806 - compactSize;
const compactIdleTop = 1080 - 60 - compactSize;
const coverMiddle = coverTop + coverSize / 2;
const paneWidth = 830;
const columnCenter = tv.gutter + paneWidth / 2;

function Playing() {
  const focused = useIsFocused();
  const { session, track, actions, output, remote, detached, signal, jam, canJam } = usePlaybackState();
  const { heart, toggle: toggleHeart } = useCurrentTrackHeart();
  const display = useNowPlayingView();
  const { view, setView, backdrop, mode, presetId, autoCycle, cycleSeconds } = display;
  const visual = backdrop && !!nativeVisualizer();
  const { panel, artwork, lyrics, queue } = displayView(view, visual);
  const canHost = canJam && !detached;
  const [showCode] = useGuestCode(jam);
  const codeId = showCode && canHost ? jam?.id : undefined;
  const centered = artwork === 'center';
  const compact = artwork === 'compact';
  const sidebar = useSidebarChrome();
  const visible = focused && !sidebar?.isOpen;
  const failed = session.current?.state === 'failed';
  const { chrome, controls, scrubber, awake, scrubberAwake, wake, hide } = useChrome(visible, canIdle({ playing: session.playing, failed }));
  const idle = chrome === 'idle';
  const shift = useIdleShift(visible && idle);
  const active = useAppActive();
  const milkdrop = active && visible && visual && mode === 'milkdrop';
  const cycle = milkdrop && autoCycle && session.playing && !failed && !shift.reduceMotion;
  const likedCount = display.likedPresets.length;
  const advance = useEffectEvent(display.cycleNextPreset);
  useEffect(() => {
    if (!cycle) return;
    const timer = setTimeout(() => advance(), cycleSeconds * 1000);
    return () => clearTimeout(timer);
  }, [cycle, cycleSeconds, presetId, display.cycleSource, display.randomize, likedCount]);
  const position = useRef<ScrubberRef>(null);
  const focusScrubber = useCallback(() => position.current?.requestTVFocus(), []);
  const exitLyrics = useCallback(() => {
    wake();
    focusScrubber();
  }, [wake, focusScrubber]);
  const inStage = useRef(false);
  const menu = nowPlayingMenu(track?.id, useTrackMenu(track));
  const addedBy = useAddedBy(session.current ?? {});
  const elsewhere = remote && !output.isThisDevice;
  const where = whereItPlays(output, session.playing ? 'Playing' : 'Paused');
  const artist = [track?.artistCredit, addedBy && `Added by ${addedBy}`].filter(Boolean).join(' · ');
  const source = containerTitle(session.context, track?.album?.title, session.current);

  // Back leaves long lists in one press. Back again dismisses the buttons, then opens the sidebar.
  useMenuKey(focused && chrome === 'shown', () => {
    if (inStage.current) focusScrubber();
    else hide();
  });
  useEffect(() => {
    if (visible && chrome !== 'shown') focusScrubber();
  }, [visible, chrome, focusScrubber]);

  const split = centered && panel !== 'none';
  const showCaption = compact || (!centered && panel === 'none');
  const lyricTop = idle ? 0 : 104;
  // Beside a panel the cover stands on the code's side, so it makes room there.
  const albumLeft = split && codeId ? tv.gutter + guestCodeSize + 60 : (split ? columnCenter : 960) - coverSize / 2;
  const albumOffset = useArtworkOffset(albumLeft, centered && !shift.reduceMotion);
  const captionTop = compact && idle ? compactIdleTop : compactTop;
  const captionOffset = useArtworkOffset(captionTop, compact && !shift.reduceMotion);
  // The code sits in the corner. The controls send it up beside the cover, or above the small caption.
  const captionShown = showCaption && (compact || !visual || !idle);
  const codeTop = captionShown ? captionTop - 32 - guestCodeHeight : idle ? 1080 - 60 - guestCodeHeight : coverTop + coverSize - guestCodeSize;
  const codeOffset = useArtworkOffset(codeTop, codeId !== undefined && !shift.reduceMotion);
  const lyricBottom = compact ? captionTop - 12 : idle ? 1080 : 782;
  const lyricCenter = centered ? coverMiddle : compact ? 390 : 464;
  return <View style={styles.screen}>
    {visible && visual
      ? <Visualizer mode={mode} presetId={presetId} blendSeconds={shift.reduceMotion ? 0 : undefined} dim={panel !== 'none' ? 0.78 : centered ? 0.4 : idle ? 0 : 0.22} />
      : <Ambience artwork={track?.album?.artwork} />}
    <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ translateX: shift.x }, { translateY: shift.y }] }]}>
      <Animated.View style={[styles.header, milkdrop && styles.headerWithPreset, { opacity: controls }]}>
        <Status awake={awake} remote={elsewhere} where={where} detached={detached}
          fallback={source} song={!centered && !showCaption ? [track?.title, artist].filter(Boolean).join(' · ') : undefined} />
        <QualityBadge signal={signal} />
      </Animated.View>
      <View style={StyleSheet.absoluteFill} pointerEvents="box-none"
        onFocusCapture={() => { inStage.current = true; }} onBlurCapture={() => { inStage.current = false; }}>
        {centered && <Animated.View style={[styles.album, { left: albumLeft, transform: [{ translateX: albumOffset }] }]}>
          <Menu actions={menu.actions} onAction={menu.onAction} title={track?.title}>
            <Focusable scale={1} shadow={false} onPress={() => { if (awake()) actions.playPause(); }}
              accessibilityLabel={[`Now playing, ${track?.title ?? ''}`, artist].filter(Boolean).join(', ')}
              accessibilityHint="Select to play or pause. Hold for song options.">
              <Artwork artwork={track?.album?.artwork} size={coverSize} radius={18} dim={failed} style={styles.shadow} />
            </Focusable>
          </Menu>
          <Caption track={track} artist={artist} />
        </Animated.View>}
        {showCaption && <Animated.View style={[styles.compact, { top: captionTop, transform: [{ translateY: captionOffset }], opacity: compact || !visual ? 1 : controls }]}>
          {compact && <Artwork size={compactSize} radius={9} artwork={track?.album?.artwork} focusEffect={false} />}
          <Caption track={track} artist={artist} small />
        </Animated.View>}
        {lyrics && <View style={[styles.lyrics, { top: lyricTop }, centered ? styles.right : styles.soloLyrics]}>
          <Lyrics track={track} live={visible} idle={idle} controls={controls} awake={awake} onExitToControls={exitLyrics} height={lyricBottom - lyricTop} middle={lyricCenter - lyricTop} />
        </View>}
        {queue && <View style={[styles.queue, centered || compact ? styles.right : styles.soloQueue]}>
          <QueuePane awake={awake} idle={chrome !== 'shown'} live={visible} />
        </View>}
      </View>
      {codeId && <GuestCode key={codeId} id={codeId} artwork={track?.album?.artwork} top={codeTop} offset={codeOffset} />}
    </Animated.View>
    {milkdrop && <PresetCaption key={presetId} id={presetId} reduceMotion={shift.reduceMotion} />}
    <SidebarPill fixed hidden={chrome !== 'shown'} />
    <View style={styles.controls}>
      <Animated.View style={[styles.buttons, { opacity: controls }]}>
        <Controls track={track} shuffle={session.shuffle} repeat={session.repeat} autoplay={session.autoplay}
          heart={heart} onHeart={toggleHeart} actions={actions} awake={awake} live={visible}
          artwork={artwork} visualizer={display} hosting={canHost ? Boolean(jam) : undefined} queue={queue} lyrics={lyrics} outputIcon={output.icon} elsewhere={elsewhere || detached}
          onPanel={pressed => setView(togglePanel(view, pressed))}
          onArtwork={art => setView({ ...view, artwork: art })} />
      </Animated.View>
      <Scrubber ref={position} opacity={scrubber} awake={scrubberAwake} disabled={failed} live={visible} hasTVPreferredFocus />
    </View>
  </View>;
}

function PresetCaption({ id, reduceMotion }: { id: string; reduceMotion: boolean }) {
  const preset = milkdropPreset(id);
  const opacity = useRef(new Animated.Value(1)).current;
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (reduceMotion) return setShown(false);
      Animated.timing(opacity, { toValue: 0, duration: 400, useNativeDriver: true, isInteraction: false })
        .start(({ finished }) => { if (finished) setShown(false); });
    }, 3500);
    return () => { clearTimeout(timer); opacity.stopAnimation(); };
  }, [opacity, reduceMotion]);
  if (!shown) return null;
  return <Animated.View pointerEvents="none" style={[styles.preset, { opacity }]}>
    <Text numberOfLines={1} style={styles.presetName}>{preset.name}</Text>
    <Text numberOfLines={1} style={styles.presetAuthor}>{preset.author}</Text>
  </Animated.View>;
}

function Caption({ track, artist, small }: { track?: TrackSummary; artist: string; small?: boolean }) {
  return <View style={small ? styles.smallWords : styles.words}>
    <View style={styles.titleLine}>
      <Text numberOfLines={1} style={[styles.title, small && styles.smallTitle]}>{track?.title}</Text>
      {track?.explicit && <ExplicitMark color={ink.muted} />}
    </View>
    <Text numberOfLines={1} style={[styles.artist, small && styles.smallArtist]}>{artist}</Text>
  </View>;
}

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
  return { x, y, reduceMotion };
}

// Lay out the focus target at its destination immediately, then slide the cover into place.
function useArtworkOffset(position: number, animate: boolean) {
  const previous = useRef<number | undefined>(undefined);
  const offset = useRef(new Animated.Value(0)).current;
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = animate ? position : undefined;
    offset.setValue(animate && from !== undefined ? from - position : 0);
    if (animate && from !== undefined && from !== position) {
      Animated.timing(offset, { toValue: 0, duration: 300, useNativeDriver: true }).start();
    }
  }, [position, animate, offset]);
  return offset;
}

/**
 * The header: what playback has to report, a song slow to load, or where the
 * music plays when it is not here. It reads the status store itself, so a notice redraws only it.
 * A notice that can be taken back (a song removed from the queue, the queue cleared) has its
 * button beside it, as on the phone.
 */
const Status = memo(function Status({ awake, remote, where, detached, fallback, song }: { awake: () => boolean; song?: string; remote: boolean; where: string; detached: boolean; fallback: string }) {
  const notice = usePlaybackStatus();
  const loading = useLoading();
  const line = statusLine({ notice, slow: loading === 'slow', remote, where, detached });
  if (!line) return <Text numberOfLines={1} style={styles.source}>{song || fallback}</Text>;
  return <View accessibilityLiveRegion="polite" style={styles.statusLine}>
    {song && line.tone === 'quiet' && <Text numberOfLines={1} style={styles.source}>{song}</Text>}
    {line.tone === 'quiet' && remote && <Icon name="airplay.audio" size={26} color={ink.muted} />}
    <Text numberOfLines={2} style={[styles.statusText, line.tone === 'notice' && styles.notice]}>
      {line.text}{line.detail ? <Text style={styles.statusDetail}>{`\n${line.detail}`}</Text> : null}
    </Text>
    {line.tone === 'notice' && notice?.action && <SystemButton label={notice.action.label} onPress={() => { if (awake()) notice.action?.run(); }} />}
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
  header: { position: 'absolute', top: 40, height: 62, left: 320, right: 320, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 18 },
  headerWithPreset: { left: 580, right: 580 },
  preset: { position: 'absolute', top: 34, right: tv.gutter, maxWidth: 480, paddingVertical: 8, paddingHorizontal: 24,
    borderRadius: 40, backgroundColor: 'rgba(0,0,0,0.58)', alignItems: 'center' },
  presetName: { ...type.caption, color: ink.text },
  presetAuthor: { ...type.footnote, color: ink.muted },
  source: { ...type.caption, color: ink.muted, flexShrink: 1 },
  album: { position: 'absolute', top: coverTop, width: coverSize },
  shadow: { shadowColor: colors.shadow, shadowOpacity: 0.38, shadowOffset: { width: 0, height: 20 }, shadowRadius: 32 },
  words: { marginTop: 22, gap: 4 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { ...type.title3, fontSize: 42, letterSpacing: -0.8, color: ink.text, flexShrink: 1 },
  artist: { ...type.body, fontSize: 31, color: ink.muted },
  compact: { position: 'absolute', left: tv.gutter, width: paneWidth, height: compactSize, flexDirection: 'row', alignItems: 'center', gap: 22 },
  smallWords: { flex: 1, gap: 4 },
  smallTitle: { fontSize: 34 },
  smallArtist: { fontSize: 26 },
  lyrics: { position: 'absolute', width: paneWidth },
  queue: { position: 'absolute', width: paneWidth, top: 88, height: 702 },
  right: { right: tv.gutter },
  soloLyrics: { left: 400, width: 1120 },
  soloQueue: { left: (1920 - paneWidth) / 2 },
  controls: { position: 'absolute', left: 0, right: 0, top: 806, height: 236, justifyContent: 'center' },
  buttons: { ...StyleSheet.absoluteFill },
  statusLine: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  statusText: { ...type.callout, flexShrink: 1, fontSize: 27, color: ink.muted, textAlign: 'center' },
  notice: { color: ink.text, fontWeight: '600' },
  statusDetail: { color: ink.muted, fontWeight: '500' },
  nothing: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 24, paddingHorizontal: tv.gutter },
  nothingTitle: { ...type.title1, color: ink.text },
  nothingDetail: { ...type.body, color: ink.muted, textAlign: 'center', marginBottom: 20 },
});
