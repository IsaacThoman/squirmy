import { availableLyricAlternates, shownLyricAlternates } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';
import { useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTrackLyrics } from './useTrackLyrics';
import { secondaryFontScale } from '../fontScale';
import { useActiveLyricLine, usePlaybackActions } from '../playback';
import { createThemedStyles, useColors } from '../theme';
import { Icon } from '../ui';
import { LyricButton } from './Controls';
import { SungLyricButton } from './SungLyric';
import LyricsEmpty from './LyricsEmpty';
import { selectionFeedback } from './design';
import { lineInView, lyricLines, shouldAnimateLyricMove, type LyricScrollState } from './lyrics';
import { usePlayerShown } from './visibility';

/** Just past the lyrics panel's fade-out, so hiding the page resets browsing only once it is off screen. */
const hideFadeMs = 250;

/** What Now Playing can tell the lyrics page: a touch on the transport, which keeps it up. */
export type LyricsHandle = { touchControls: () => void };

export type LyricsProps = {
  /** The song whose lyrics the page shows: the one playing, held while the page is hidden. */
  track: TrackSummary | undefined;
  selected: boolean;
  ref?: Ref<LyricsHandle>;
  /** A side pane has its own room, so the transport can stay visible beside it. */
  keepControls?: boolean;
  /** In a side pane, the middle of the cover beside it, in points from the page's top: the sung line is centred on it. */
  coverMiddle?: number;
  /** The page hides the transport while lyrics play untouched, and shows it again; see `lyricsChrome`. */
  onControlsHidden?: (hidden: boolean) => void;
};

/**
 * Lyrics under Now Playing's transport, which stays up. iOS has its own page, drawn as Apple
 * Music's: `LyricsPage.ios.tsx`.
 */
export default function LyricsPage({ track, selected }: LyricsProps) {
  const colors = useColors();
  const styles = useStyles();
  const shown = usePlayerShown();
  const visible = selected && shown;
  const actions = usePlaybackActions();
  const lyrics = useTrackLyrics(track);
  const { lines, synced } = useMemo(() => lyricLines(lyrics.data), [lyrics.data]);
  const alternates = useMemo(() => availableLyricAlternates(lines), [lines]);
  const [shownAlternates, setShownAlternates] = useState({ translation: true, romanized: false });
  const sung = useActiveLyricLine(synced ? lines : undefined, 250, shown && synced);
  const active = synced ? Math.max(0, sung) : -1;
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const lineCenters = useRef<number[]>([]);
  const contentHeight = useRef(0);
  const [viewport, setViewport] = useState(0);
  // Whether the active line has been laid out. Lines lay out after the page appears, and while
  // paused the active line never changes, so without this the page would open on the first
  // lines with the current one somewhere below.
  const [placed, setPlaced] = useState(0);
  // Scrolling by hand stops the page following the song, so a reader can look ahead or back;
  // "Back to current line" resumes it, and so does scrolling back to the sung line, tapping a
  // line or leaving the page. No timer pulls a reader back while they read.
  const [following, setFollowing] = useState(true);
  const momentum = useRef(false);
  const follows = following || !synced;
  const [lingering, setLingering] = useState(visible);
  if (visible && !lingering) setLingering(true);
  const drawn = visible || (shown && lingering);
  const lastScrolled = useRef<LyricScrollState | null>(null);

  useEffect(() => {
    if (!shown) {
      lastScrolled.current = null;
      setLingering(false);
      setFollowing(true);
      return;
    }
    if (visible || !lingering) return;
    const timer = setTimeout(() => {
      setLingering(false);
      setFollowing(true);
    }, hideFadeMs);
    return () => clearTimeout(timer);
  }, [visible, shown, lingering]);

  useEffect(() => {
    if (!shown) return;
    if (!follows) {
      if (lastScrolled.current) lastScrolled.current = { sung: active, following: false };
      return;
    }
    const center = lineCenters.current[active];
    if (!viewport || center === undefined) return;
    const animate = shouldAnimateLyricMove(lastScrolled.current, { sung: active, following: follows }, drawn);
    lastScrolled.current = { sung: active, following: follows };
    scroll.current?.scrollTo({ y: Math.max(0, center - viewport * 0.33), animated: animate });
  }, [active, shown, drawn, viewport, placed, follows]);

  const browse = () => setFollowing(false);
  const settle = (offset: number) => {
    if (lineInView(lineCenters.current[active], offset, viewport)) setFollowing(true);
  };

  return (
    <View style={styles.lyricPage}>
      {alternates.length > 0 && <View style={styles.alternates}>
        {alternates.map(({ field, label }) => <Pressable key={field} accessibilityRole="togglebutton"
          accessibilityState={{ checked: shownAlternates[field] }}
          onPress={() => { selectionFeedback(); setShownAlternates(current => ({ ...current, [field]: !current[field] })); }}
          style={[styles.alternate, shownAlternates[field] && { backgroundColor: colors.overlay }]}>
          <Text style={{ color: shownAlternates[field] ? colors.text : colors.muted, fontWeight: '600' }}>{label}</Text>
        </Pressable>)}
      </View>}
      {lines.length ? (
        <ScrollView
          ref={scroll}
          contentInsetAdjustmentBehavior="never"
          onLayout={(event) => setViewport(event.nativeEvent.layout.height)}
          onContentSizeChange={(_, height) => {
            if (contentHeight.current === height) return;
            contentHeight.current = height;
            setPlaced(count => count + 1);
          }}
          contentContainerStyle={{ paddingTop: 22, paddingBottom: viewport * 0.6 }}
          showsVerticalScrollIndicator={false}
          onScrollBeginDrag={browse}
          onMomentumScrollBegin={() => { momentum.current = true; }}
          // A drag that ends without a fling has come to rest; one with a fling rests when its momentum ends.
          onScrollEndDrag={({ nativeEvent }) => {
            momentum.current = false;
            if (!nativeEvent.velocity?.y) settle(nativeEvent.contentOffset.y);
          }}
          onMomentumScrollEnd={({ nativeEvent }) => {
            if (!momentum.current) return;
            momentum.current = false;
            settle(nativeEvent.contentOffset.y);
          }}
        >
          {lines.map((line, index) => (
            <View key={index} onLayout={(event) => {
              const { y, height } = event.nativeEvent.layout;
              const center = y + height / 2;
              const changed = lineCenters.current[index] !== center;
              lineCenters.current[index] = center;
              if (changed && index === active) setPlaced(count => count + 1);
            }}>
              {synced && index === active && line.words?.length
                ? <SungLyricButton line={line.text} words={line.words} translation={shownLyricAlternates(line, shownAlternates).join('\n')} active live={shown}
                  onPress={() => { selectionFeedback(); setFollowing(true); actions.seek(line.startMs!); }} />
                : <LyricButton line={line.text} translation={shownLyricAlternates(line, shownAlternates).join('\n')} active={!synced || index === active}
                  onPress={line.startMs === null ? undefined : () => { selectionFeedback(); setFollowing(true); actions.seek(line.startMs!); }} />}
            </View>
          ))}
        </ScrollView>
      ) : <LyricsEmpty lyrics={lyrics} track={track} />}
      {lines.length > 0 && !follows && (
        <Pressable accessibilityRole="button" onPress={() => { selectionFeedback(); setFollowing(true); }}
          style={({ pressed }) => [styles.backToLine, pressed && styles.pressed]}>
          <Icon name="arrow.up.arrow.down" size={14} color={colors.accent} />
          <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.backToLineText}>Back to current line</Text>
        </Pressable>
      )}
    </View>
  );
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  lyricPage: { flex: 1, paddingHorizontal: 25 },
  alternates: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginBottom: 4 },
  alternate: { justifyContent: 'center', borderRadius: 20, minHeight: 44, paddingHorizontal: 12 },
  // Floats over the lyrics' bottom edge, clear of the lines' own touches, 44 pt tall.
  backToLine: { position: 'absolute', bottom: 12, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44,
    paddingHorizontal: 18, borderRadius: 22, backgroundColor: colors.sheet, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.stroke },
  backToLineText: { color: colors.accent, fontSize: 15, fontWeight: '700' },
  pressed: { opacity: 0.65 },
}));
