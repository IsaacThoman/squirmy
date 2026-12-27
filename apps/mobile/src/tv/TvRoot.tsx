import { QueryClientProvider } from '@tanstack/react-query';
import { DarkTheme, Stack, ThemeProvider, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { AccountProvider, createQueryClient, useAccount } from '../account/AccountProvider';
import { KeptArtworkProvider } from '../data/artwork';
import { LibraryProvider } from '../data/library';
import { RealtimeProvider } from '../data/realtime';
import { DownloadsProvider } from '../downloads/DownloadsProvider';
import { PlaybackProvider } from '../playback';
import { PlayerTransitionProvider } from '../player/transition';
import { usePlaybackStatus } from '../player/usePlaybackStatus';
import { StreamingCacheProvider } from '../streamingCache/StreamingCacheProvider';
import { OwnPlaylistsProvider } from './menus';
import { RemoteTransport } from './player/RemoteTransport';
import { colors, tv, type } from './theme';

// Sheets and the devices panel opened from a restored route still get the tabs beneath them.
export const unstable_settings = { anchor: '(tabs)' };

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

const theme = { ...DarkTheme, colors: { ...DarkTheme.colors, background: colors.background, card: colors.background } };

/** The Apple TV app: the phone app's providers, with the TV's own screens over them. */
export function TvRootLayout() {
  const [queryClient] = useState(createQueryClient);
  return <ThemeProvider value={theme}>
    <QueryClientProvider client={queryClient}>
      {/* The phone's song actions close its player through this; the TV has no such sheet to close. */}
      <PlayerTransitionProvider>
        <AccountProvider>
          <RealtimeProvider>
            <LibraryProvider>
              <DownloadsProvider>
                <StreamingCacheProvider>
                  <KeptArtworkProvider>
                    <PlaybackProvider>
                      <OwnPlaylistsProvider>
                        <Routes />
                      </OwnPlaylistsProvider>
                    </PlaybackProvider>
                  </KeptArtworkProvider>
                </StreamingCacheProvider>
              </DownloadsProvider>
            </LibraryProvider>
          </RealtimeProvider>
        </AccountProvider>
      </PlayerTransitionProvider>
    </QueryClientProvider>
  </ThemeProvider>;
}

/** Connect, then sign in, then the app; each step is the only one reachable until it is done. */
function Routes() {
  const { state } = useAccount();
  const restoring = state.status === 'restoring';
  const signedIn = state.status === 'signedIn';
  useEffect(() => {
    if (!restoring) SplashScreen.hide();
  }, [restoring]);
  if (restoring) return null;
  return <>
    {signedIn && <RemoteTransport />}
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background }, animation: 'fade' }}>
      <Stack.Protected guard={state.status === 'connect'}>
        <Stack.Screen name="connect" />
      </Stack.Protected>
      <Stack.Protected guard={state.status === 'signIn'}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
      <Stack.Protected guard={state.status === 'pending'}>
        <Stack.Screen name="pending" />
      </Stack.Protected>
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="devices" options={{ presentation: 'transparentModal', animation: 'fade', contentStyle: { backgroundColor: 'transparent' } }} />
        <Stack.Screen name="listen-together" options={{ presentation: 'transparentModal', animation: 'fade', contentStyle: { backgroundColor: 'transparent' } }} />
        <Stack.Screen name="track-info" options={{ presentation: 'transparentModal', animation: 'fade', contentStyle: { backgroundColor: 'transparent' } }} />
      </Stack.Protected>
    </Stack>
    {signedIn && <PlaybackFeedback />}
  </>;
}

/** Away from the player, show its one-off messages for the same five seconds. */
function PlaybackFeedback() {
  const status = usePlaybackStatus();
  const segments: readonly string[] = useSegments();
  if (!status || status.lasting || segments[1] === 'now-playing') return null;
  return <View pointerEvents="none" focusable={false} style={styles.feedback}>
    <Text style={type.bodyStrong} numberOfLines={2}>{status.message}</Text>
    {status.detail && <Text style={type.caption} numberOfLines={2}>{status.detail}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  feedback: {
    position: 'absolute', bottom: 60, right: tv.gutter, maxWidth: 900,
    backgroundColor: 'rgba(28,28,30,0.96)', borderColor: colors.hairline, borderWidth: 1,
    borderRadius: 28, paddingHorizontal: 32, paddingVertical: 20, gap: 6,
  },
});
