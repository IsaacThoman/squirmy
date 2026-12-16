import type { LyricWord } from '@squirmy/contracts';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, FadeIn, ReduceMotion } from 'react-native-reanimated';
import { displayFontScale } from '../fontScale';
import { useM3Colors, withAlpha } from '../material';
import { useIsPlaying, useWordsStarted } from '../playback';
import type { LyricButtonProps } from './Controls';
import { wordFadeMs, wordLightsUp } from './lyricsMotion';
import { keepTogether, keepWordsTogether } from './lyricBreaks';
import { comingWordAlpha, lyricBreakStrategy, lyricPressDelay, lyricText } from './lyricText';

/** Which words are lit, and how long the newest takes to light up (0: it is lit already). */
type Lighting = { count: number; fadeMs: number };

/**
 * The sung line of lyrics that time their words, lit word by word as each starts (Android; iOS
 * has its own). The words are drawn twice, in two identical texts that wrap alike: underneath,
 * the words sung so far lit and the rest dim; on top, only the newest word, fading in on the UI
 * thread over about as long as it is sung. React renders once a word (`useWordsStarted`), never
 * per frame. A seek, or a word starting while paused, shows the words at once.
 *
 * `endMs`, when the line has one, is when the next line starts: how long its last word lasts.
 */
export function SungLyricButton({ words, live = true, endMs, line, active, onPress, onPressIn, onPressOut, translation }: Omit<LyricButtonProps, 'words' | 'sung'> & {
  words: readonly LyricWord[];
  live?: boolean;
  endMs?: number | null;
}) {
  const colors = useM3Colors();
  const playing = useIsPlaying();
  const count = useWordsStarted(words, active && live);
  // Derived from the last count seen, during render, so the first frame of a new word is already right.
  const [lighting, setLighting] = useState<Lighting & { words: readonly LyricWord[]; live: boolean }>({ words, live, count, fadeMs: 0 });
  let current: Lighting = lighting;
  if (lighting.words !== words || lighting.count !== count || lighting.live !== live) {
    // Revealing the page catches up immediately, even if just one word passed while hidden.
    const fades = lighting.words === words && lighting.live && wordLightsUp(lighting.count, count, playing && live);
    current = { count, fadeMs: fades ? wordFadeMs(words, count, endMs) : 0 };
    setLighting({ words, live, ...current });
  }
  const lit = colors.onSurface;
  const coming = withAlpha(lit, comingWordAlpha);
  // The overlay's other words: the text colour at no alpha. Never 'transparent', whose colour
  // (0) Android's text takes for no colour at all and draws black once the overlay has faded in.
  const hidden = withAlpha(lit, 0);
  const fading = current.fadeMs > 0;
  // Under a fading word, the dim text it lights up from.
  const litBelow = fading ? current.count - 1 : current.count;

  // Joined where the phrase runs on, so it never breaks mid-phrase (`keepWordsTogether`).
  const texts = useMemo(() => keepWordsTogether(words.map(word => word.text)), [words]);
  const content = <>
    <View>
      <Text maxFontSizeMultiplier={displayFontScale} textBreakStrategy={lyricBreakStrategy} style={[lyricText.line, { color: lit }]}>
        {texts.map((text, index) => <Text key={index} style={{ color: index < litBelow ? lit : coming }}>{text}</Text>)}
      </Text>
      {fading && <Animated.Text key={current.count} maxFontSizeMultiplier={displayFontScale} accessible={false}
        importantForAccessibility="no-hide-descendants" textBreakStrategy={lyricBreakStrategy}
        entering={FadeIn.duration(current.fadeMs).easing(Easing.out(Easing.quad)).reduceMotion(ReduceMotion.Never)}
        style={[lyricText.line, styles.overlay, { color: hidden }]}>
        {words.map((_, index) => <Text key={index} style={{ color: index === current.count - 1 ? lit : hidden }}>{texts[index]}</Text>)}
      </Animated.Text>}
    </View>
    {translation ? <Text maxFontSizeMultiplier={displayFontScale} textBreakStrategy={lyricBreakStrategy}
      style={[lyricText.translation, { color: colors.onSurfaceVariant }]}>{keepTogether(translation)}</Text> : null}
  </>;
  if (!onPress) return <View style={lyricText.row} accessible accessibilityLabel={line}>{content}</View>;
  return <Pressable accessibilityRole="button" accessibilityLabel={translation ? `${line}\n${translation}` : line} accessibilityHint="Seek to this line"
    accessibilityState={{ selected: active }} onPress={onPress} onPressIn={onPressIn} onPressOut={onPressOut} unstable_pressDelay={lyricPressDelay}
    style={lyricText.row}>
    {content}
  </Pressable>;
}

const styles = StyleSheet.create({
  overlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
});
