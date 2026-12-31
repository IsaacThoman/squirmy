import { useRouter, type ErrorBoundaryProps } from 'expo-router';
import { useNavigationState, useRoute } from 'expo-router/react-navigation';
import { Component, useEffect, type ErrorInfo, type ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { closeSheet } from './closeSheet';
import { BrowseBackButton } from './library/AlbumButtons';
import { useBrowseFrame } from './library/contentWidth';
import { EmptyState, gutter } from './library/shared';
import { SheetAction, SheetFrame, SheetNote } from './SheetUI';
import { useFloatingNav } from './tabChrome';
import { createThemedStyles } from './theme';

/**
 * Notes which part of the app a render error replaced. React Native reports the error itself
 * (LogBox in development, a soft exception in a release build); this says where it showed.
 */
export function logRenderError(where: string, error: unknown, componentStack?: string | null) {
  console.warn(`${where} hit an error and shows Try again in its place.`, error, ...componentStack ? [componentStack] : []);
}

/** Logs `error` once, when the fallback that replaced `where` first shows. */
function useLogged(where: string, error: unknown) {
  useEffect(() => logRenderError(where, error), [where, error]);
}

/** Whether `routeKey` has a screen behind it in its own stack (not a parent tab's history). */
export function canGoBackInStack(state: { routes: readonly { key: string }[] } | undefined, routeKey: string): boolean {
  return Boolean(state && state.routes.findIndex(route => route.key === routeKey) > 0);
}

/**
 * A page that hit an error, in place of the page: the back button when there is a page to go
 * back to, as a page that failed to load has, and a way to try again. Exported by every
 * browse route as its `ErrorBoundary`, so an error in one page leaves the tabs, the other
 * pages and the player as they were.
 */
export function PageError({ error, retry }: ErrorBoundaryProps) {
  const styles = useStyles();
  const { margins } = useBrowseFrame();
  const router = useRouter();
  const route = useRoute();
  const floatingNav = useFloatingNav(8);
  const { contentTop: top } = floatingNav;
  useLogged('A page', error);
  // Read the page's own stack state via `useNavigationState` rather than `navigation.canGoBack()`,
  // which warns during render and walks up to the parent tab navigator on a root tab.
  const back = useNavigationState(state => canGoBackInStack(state, route.key));
  return <View style={[styles.page, margins, { paddingTop: top + 8 }]}>
    {/* In the tab bar's row on iPad, as on the pages; above the message everywhere else. */}
    {back && <View style={[styles.nav, floatingNav.inTabBar && [styles.inTabBar, { top: floatingNav.top }]]}>
      <BrowseBackButton onPress={() => router.back()} />
    </View>}
    <EmptyState icon="exclamationmark.triangle" title={somethingWrong}
      description={back ? 'This page hit an error. Try again, or go back.' : 'This page hit an error. Try again.'}
      action={{ title: tryAgain, onPress: () => void retry() }} />
  </View>;
}

/** A sheet that hit an error, in place of what it shows: its close button, and a way to try again. */
export function SheetError({ error, retry }: ErrorBoundaryProps) {
  const router = useRouter();
  useLogged('A sheet', error);
  return <SheetFrame title={somethingWrong} onClose={() => closeSheet(router)}>
    <SheetNote error>This hit an error. Try again, or close it.</SheetNote>
    <SheetAction title={tryAgain} onPress={() => void retry()} />
  </SheetFrame>;
}

/** The whole app hit an error outside any page (a layout, a provider): a way to start it again. */
export function AppError({ error, retry }: ErrorBoundaryProps) {
  const styles = useStyles();
  useLogged('The app', error);
  return <View style={[styles.page, styles.centered]}>
    <EmptyState icon="exclamationmark.triangle" title={somethingWrong}
      description="Squirmy hit an error. Try again, or close and reopen the app if it keeps happening."
      action={{ title: tryAgain, onPress: () => void retry() }} />
  </View>;
}

type BoundaryProps = {
  /** Names the part of the app, for the log. */
  where: string;
  fallback: (props: { error: unknown; retry: () => void }) => ReactNode;
  children: ReactNode;
};

/** Keeps an error in one part of the app that is not a route, such as Now Playing, from taking down the rest. */
export class ErrorBoundary extends Component<BoundaryProps, { error: unknown; failed: boolean }> {
  state = { error: null as unknown, failed: false };

  static getDerivedStateFromError(error: unknown) {
    return { error, failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    logRenderError(this.props.where, error, info.componentStack);
  }

  retry = () => this.setState({ error: null, failed: false });

  render() {
    return this.state.failed ? this.props.fallback({ error: this.state.error, retry: this.retry }) : this.props.children;
  }
}

/** A failure's title: title case on iOS, as Apple's are ("Something Went Wrong"). */
const somethingWrong = Platform.OS === 'ios' && !Platform.isTV ? 'Something Went Wrong' : 'Something went wrong';

/** Try again, as a button is named on each platform: title case on iOS. */
const tryAgain = Platform.OS === 'ios' && !Platform.isTV ? 'Try Again' : 'Try again';

const useStyles = createThemedStyles(colors => StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  centered: { justifyContent: 'center' },
  nav: { paddingHorizontal: gutter, alignItems: 'flex-start' },
  inTabBar: { position: 'absolute', left: 0, zIndex: 2 },
}));
