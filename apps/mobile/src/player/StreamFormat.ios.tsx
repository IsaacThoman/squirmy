import { formatPillAlpha, streamFormat } from '@squirmy/client-core';
import { useRouter } from 'expo-router';
import { memo, useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useCanPlay } from '../downloads/DownloadsProvider';
import { secondaryFontScale } from '../fontScale';
import { FormatPill } from '../FormatPill';
import { useCurrentTrack, usePlaybackSignal } from '../playback';
import { createThemedStyles } from '../theme';
import { Icon } from '../ui';
import { useStatusLines } from './usePlaybackStatus';

/**
 * What plays, in the pill between the times: drawn again when that changes, not with each tick of
 * the clock. Offline, a song that isn't on the phone says so there instead, in a pill of the same
 * kind, rather than over its artist.
 */
export const StreamFormat = memo(function StreamFormat() {
  const router = useRouter();
  const styles = useStyles();
  const signal = usePlaybackSignal();
  const { aside } = useStatusLines();
  // Said when playback paused on a song that isn't on the phone, the aside stays until playback
  // resumes: it shows only while it is still true, not over another song or once back online.
  const playable = useCanPlay(useCurrentTrack());
  const format = useMemo(() => streamFormat(signal), [signal]);
  if (aside && !playable) {
    return <View accessible accessibilityLabel={aside.message} style={styles.asidePill}>
      <Icon name="wifi.slash" size={10} color={styles.asideLabel.color} />
      {/* At the largest sizes it shrinks a little to fit between the times, then is cut short. */}
      <Text maxFontSizeMultiplier={secondaryFontScale} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}
        style={styles.asideLabel}>{offlineAside}</Text>
    </View>;
  }
  return <FormatPill format={format} onPress={() => router.push('/track-info')} />;
});

/** The short form of the offline aside, for the pill; VoiceOver reads the whole sentence. */
const offlineAside = 'Not Available Offline';

const useStyles = createThemedStyles(colors => StyleSheet.create({
  // As the format pill (`FormatPill`): the text's colour, translucent, with a symbol.
  asidePill: {
    flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '100%', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 9,
    backgroundColor: `${colors.text}${formatPillAlpha.fill}`,
  },
  asideLabel: { flexShrink: 1, color: `${colors.text}${formatPillAlpha.label}`, fontSize: 11, lineHeight: 14, fontWeight: '600' },
}));
