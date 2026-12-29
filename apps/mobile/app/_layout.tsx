import { QueryClientProvider } from '@tanstack/react-query';
import { requireOptionalNativeModule } from 'expo';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useMemo, useState, type ComponentType } from 'react';
import { DynamicColorIOS, Platform, PlatformColor } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { AccountProvider, createQueryClient, useAccount } from '../src/account/AccountProvider';
import { CarPlayController } from '../src/carplay/CarPlayController';
import { LibraryProvider } from '../src/data/library';
import { KeptArtworkProvider } from '../src/data/artwork';
import { LibraryStoreProvider } from '../src/library-store/LibraryStoreProvider';
import { RealtimeProvider } from '../src/data/realtime';
import { DialogHost } from '../src/dialog';
import { DownloadsProvider } from '../src/downloads/DownloadsProvider';
import Player from '../src/Player';
import { materialGalleryEnabled } from '../src/dev/gallery';
import { MaterialThemeProvider } from '../src/material/MaterialTheme';
import { ShareLinkDialogHost } from '../src/library/ShareLinkDialog';
import { PlayerErrorBoundary } from '../src/player/PlayerError';
import { PlayerTransitionProvider } from '../src/player/transition';
import { usePhoneScene, PhoneSceneActive, type PhoneScene } from '../src/phoneScene';
import { TabWindowInsets } from '../src/tabChrome';
import { PlaybackProvider } from '../src/playback';
import { noScrollEdgeEffects } from '../src/scrollEdgeEffects';
import { StreamingCacheProvider } from '../src/streamingCache/StreamingCacheProvider';
import { SystemSurfaces } from '../src/surfaces/SystemSurfaces';
import { AppBackPolicy, KeyboardBack } from '../src/systemBack';
import { useBackgroundColor } from '../src/backgroundColor';
import { AppBackground, iosSheetColors, useAppearance, useColors } from '../src/theme';
import { WatchCompanion } from '../src/watch/WatchCompanion';

// Sheets opened by a link or a restored route still get the tabs beneath them.
export const unstable_settings = { anchor: '(tabs)' };

// Pages and sheets have their own; this catches what fails outside them, such as a provider.
export { AppError as ErrorBoundary } from '../src/ScreenError';

// Held until the stored session and the saved lists are read, so launch never flashes the wrong screen.
void SplashScreen.preventAutoHideAsync();

const phoneScene = requireOptionalNativeModule<PhoneScene>('SquirmyPhoneScene');

const ActivityResume: ComponentType | null = Platform.OS === 'android'
  ? (require('../src/player/MediaResumeRoot.android') as typeof import('../src/player/MediaResumeRoot.android')).ActivityResume
  : null;

// Bench builds (EXPO_PUBLIC_SQUIRMY_BENCH=1, src/dev/bench) run scenarios named in the launch
// environment. The condition is inlined when bundling, so other builds leave the runner out.
const BenchRunner: ComponentType | null = process.env.EXPO_PUBLIC_SQUIRMY_BENCH === '1'
  ? (require('../src/dev/bench/BenchRunner') as typeof import('../src/dev/bench/BenchRunner')).BenchRunner
  : null;

if (process.env.EXPO_PUBLIC_SQUIRMY_BENCH === '1') {
  const g = globalThis as { __squirmyBenchLaunchMarks?: Record<string, number> };
  g.__squirmyBenchLaunchMarks = { ...(g.__squirmyBenchLaunchMarks ?? {}), rootEvalAt: Date.now() };
}

export default function RootLayout() {
  const { color } = useBackgroundColor();
  // Native alerts and forms always use the system's surfaces, even with a custom page colour.
  const { accent } = useColors();
  useEffect(() => {
    if (Platform.OS === 'ios' && !Platform.isTV) (require('../modules/menus') as typeof import('../modules/menus')).setWindowTint(accent);
  }, [accent]);
  return <AppBackground value={color}><MaterialThemeProvider><Root /></MaterialThemeProvider></AppBackground>;
}

function Root() {
  const colors = useColors();
  const darkBackground = useAppearance() === 'dark';
  const theme = darkBackground ? DarkTheme : DefaultTheme;
  const [queryClient] = useState(createQueryClient);

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.background }}>
      <ThemeProvider value={theme}>
        <QueryClientProvider client={queryClient}>
          <PlayerTransitionProvider>
            <AccountProvider>
              <RealtimeProvider>
                <LibraryStoreProvider>
                  <LibraryProvider>
                    <DownloadsProvider>
                      <StreamingCacheProvider>
                        <KeptArtworkProvider>
                          <PlaybackProvider>
                            {ActivityResume && <ActivityResume />}
                            <CarPlayController />
                            <StatusBar style={darkBackground ? 'light' : 'dark'} />
                            <WatchCompanion />
                            {BenchRunner && <BenchRunner />}
                            <PhoneWindow />
                          </PlaybackProvider>
                        </KeptArtworkProvider>
                      </StreamingCacheProvider>
                    </DownloadsProvider>
                  </LibraryProvider>
                </LibraryStoreProvider>
              </RealtimeProvider>
            </AccountProvider>
          </PlayerTransitionProvider>
        </QueryClientProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

function PhoneWindow() {
  const { mounted, active } = usePhoneScene(phoneScene, initialWindowMetrics != null);
  const insets = useSafeAreaInsets();
  const [routesMounted, setRoutesMounted] = useState(false);
  return <>
    {mounted && <PhoneSceneActive.Provider value={active}>
      <TabWindowInsets.Provider value={insets}>
        <Routes onMountChange={setRoutesMounted} />
        <DialogHost />
      </TabWindowInsets.Provider>
    </PhoneSceneActive.Provider>}
    <SystemSurfaces phoneMounted={routesMounted} />
  </>;
}

/**
 * Connect, then sign in, then the app. Each step is the only one reachable until it is done; an
 * account an admin has not approved yet waits on its own screen.
 */
function Routes({ onMountChange }: { onMountChange: (mounted: boolean) => void }) {
  const colors = useColors();
  const { state } = useAccount();
  const restoring = state.status === 'restoring';
  const nativeAuth = Platform.OS === 'ios' && !Platform.isTV;
  const signedIn = state.status === 'signedIn';
  const sheetBackground = Platform.OS === 'ios' ? PlatformColor('secondarySystemBackgroundColor') : colors.sheet;
  const legacySheet = { ...sheetOptions, contentStyle: { backgroundColor: sheetBackground } };
  // iOS sheets (src/SheetStack.tsx) are the system's: half height or full, the same opaque gray at both.
  const sheet = Platform.OS === 'ios' ? iosSheetOptions : legacySheet;
  // The song sheets draw a Compose bottom sheet on Android (src/library/TrackSheets.tsx), which
  // opens in its own window: above Now Playing, with its drag, scrim and predictive back.
  const trackSheet = Platform.OS === 'android' ? composeSheetHost : sheet;
  // Android opens a settings-like screen as a full page under a top app bar, as its own settings do; iOS as a full-height sheet.
  const tall = Platform.OS === 'android' ? pageOptions : iosFullSheetOptions;

  useEffect(() => {
    // Expo seeds navigation keys even on a car-only launch. Release links only after
    // the phone Stack has committed and registered its navigator.
    onMountChange(!restoring);
    if (!restoring) {
      SplashScreen.hide();
      if (process.env.EXPO_PUBLIC_SQUIRMY_BENCH === '1') {
        const g = globalThis as { __squirmyBenchLaunchMarks?: Record<string, number> };
        if (!g.__squirmyBenchLaunchMarks?.splashHideAt) {
          g.__squirmyBenchLaunchMarks = { ...(g.__squirmyBenchLaunchMarks ?? {}), splashHideAt: Date.now() };
        }
      }
    }
  }, [restoring, onMountChange]);
  const stackScreenOptions = useMemo(() => ({
    headerShown: false,
    contentStyle: { backgroundColor: colors.background },
    scrollEdgeEffects: noScrollEdgeEffects,
  }), [colors.background]);

  if (restoring) return null;
  return <>
    <Stack screenOptions={stackScreenOptions}>
      <Stack.Protected guard={state.status === 'connect' || (nativeAuth && state.status === 'signIn')}>
        <Stack.Screen name="connect" options={authOptions} />
      </Stack.Protected>
      <Stack.Protected guard={!nativeAuth && state.status === 'signIn'}>
        <Stack.Screen name="sign-in" options={authOptions} />
      </Stack.Protected>
      <Stack.Protected guard={state.status === 'pending'}>
        <Stack.Screen name="pending" options={authOptions} />
      </Stack.Protected>
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="(tabs)" options={authOptions} />
        <Stack.Screen name="devices" options={sheet} />
        <Stack.Screen name="listen-together" options={Platform.OS === 'ios' ? tall : sheet} />
        <Stack.Screen name="track-actions" options={trackSheet} />
        <Stack.Screen name="track-info" options={trackSheet} />
        <Stack.Screen name="track-credits" options={trackSheet} />
        <Stack.Screen name="add-to-playlist" options={trackSheet} />
        <Stack.Protected guard={nativeAuth}>
          <Stack.Screen name="add-account" options={iosFullSheetOptions} />
        </Stack.Protected>
        <Stack.Screen name="account" options={Platform.OS === 'ios' ? tall : sheet} />
        <Stack.Screen name="pair" options={sheet} />
        <Stack.Screen name="settings/index" options={tall} />
        <Stack.Screen name="settings/[section]" options={tall} />
        <Stack.Screen name="audio-format" options={tall} />
        <Stack.Screen name="downloads" options={tall} />
        <Stack.Screen name="your-uploads" options={tall} />
        {/* Android's Compose sheet, iOS's alert with a field: either way the route only hosts it. */}
        <Stack.Screen name="name-playlist" options={composeSheetHost} />
        {/* Android: a full-screen dialog, as Material's long forms are. */}
        {/* A long form, so the page sheet; a swipe down with changes still asks first (usePreventRemove). */}
        <Stack.Screen name="custom-mix" options={tall} />
        <Stack.Screen name="delete-account" options={tall} />
        <Stack.Protected guard={__DEV__}>
          <Stack.Screen name="dev/engine" options={{ presentation: 'modal' }} />
        </Stack.Protected>
        <Stack.Protected guard={materialGalleryEnabled}>
          <Stack.Screen name="dev/material" />
          <Stack.Screen name="dev/material-bench" />
        </Stack.Protected>
      </Stack.Protected>
    </Stack>
    {/* Android's Now Playing is part of the tabs screen (MaterialTabs), so the sheets above it in this stack show over it. */}
    {signedIn && Platform.OS !== 'android' && <PlayerErrorBoundary><Player /></PlayerErrorBoundary>}
    {signedIn && <ShareLinkDialogHost />}
    {Platform.OS === 'android' && <AppBackPolicy />}
    {Platform.OS === 'android' && <KeyboardBack />}
  </>;
}

const authOptions = { animation: 'fade' } as const;

/**
 * A full page pushed over the app (Android's settings screens), on the same shared axis X as
 * pushes within a tab (react-native-screens' default animation, patched to Material's).
 */
const pageOptions = { presentation: 'card', animation: 'default' } as const;

const sheetOptions = {
  presentation: 'formSheet',
  sheetAllowedDetents: 'fitToContents',
  sheetGrabberVisible: true,
  sheetCornerRadius: 34,
} as const;

/**
 * The fill of every iOS sheet, opaque at every height (`iosSheetColors`; its rows are in
 * src/SheetStack.tsx). tvOS keeps the system's.
 */
const iosSheetBackground = Platform.OS === 'ios' && !Platform.isTV ? DynamicColorIOS(iosSheetColors.background) : 'transparent';

/**
 * iOS sheets set no corner radius, so the system shapes them, and the one opaque fill at every
 * height. Their content is a SwiftUI navigation stack (src/SheetStack.tsx).
 */
const iosSheetOptions = {
  presentation: 'formSheet' as const,
  sheetAllowedDetents: [0.5, 1],
  sheetGrabberVisible: true,
  contentStyle: { backgroundColor: iosSheetBackground },
};

/**
 * Account, Settings and the other long forms: the system's page sheet, full height on iPhone
 * and centred on iPad, as Apple's account and settings sheets are. Not react-native-screens'
 * form sheet on iPad: it leaves its content its own height, so a form's end drew past the sheet.
 */
const iosFullSheetOptions = {
  presentation: 'modal' as const,
  contentStyle: { backgroundColor: iosSheetBackground },
};

/**
 * A route whose screen only hosts a sheet in its own window: it shows nothing itself and leaves
 * the screen beneath it attached (react-native-screens keeps the screen under a transparent
 * modal), so neither appears nor goes with an animation of its own.
 */
const composeSheetHost = {
  presentation: 'transparentModal',
  animation: 'none',
  contentStyle: { backgroundColor: 'transparent' },
} as const;
