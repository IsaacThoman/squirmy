// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TabWindowInsets } from './library/contentWidth';
import { canGoBackInStack, PageError } from './ScreenError';

const backMock = vi.fn();
const state = {
  routeKey: 'index-1',
  routes: [{ key: 'index-1' }] as { key: string }[],
};

vi.mock('expo-router', () => ({
  useRouter: () => ({ back: backMock }),
}));
vi.mock('expo-router/react-navigation', () => ({
  useRoute: () => ({ key: state.routeKey }),
  useNavigationState: <T,>(selector: (navState: { routes: readonly { key: string }[] }) => T) =>
    selector({ routes: state.routes }),
}));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios', isTV: false },
  useWindowDimensions: () => ({ width: 466 }),
  StyleSheet: { create: <T,>(styles: T) => styles },
  View: ({ children, style }: { children?: React.ReactNode; style: unknown[] }) => <div style={Object.assign({}, ...style)}>{children}</div>,
}));
vi.mock('./closeSheet', () => ({ closeSheet: vi.fn() }));
vi.mock('./library/AlbumButtons', () => ({
  BrowseBackButton: ({ onPress }: { onPress: () => void }) => <button onClick={onPress}>Back</button>,
}));
vi.mock('./library/shared', () => ({
  gutter: 22,
  EmptyState: ({ title, description, action }: { title: string; description: string; action?: { title: string; onPress: () => void } }) => (
    <div>
      <h1>{title}</h1>
      <p>{description}</p>
      {action && <button onClick={action.onPress}>{action.title}</button>}
    </div>
  ),
}));
vi.mock('./SheetUI', () => ({ SheetAction: () => null, SheetFrame: () => null, SheetNote: () => null }));
vi.mock('./tabChrome', () => ({ useFloatingNav: () => ({ contentTop: 0, inTabBar: false, top: 0 }) }));
vi.mock('./theme', () => ({ createThemedStyles: () => () => ({}) }));

describe('canGoBackInStack', () => {
  it('is false on a root route and true once another route is pushed onto the stack', () => {
    expect(canGoBackInStack({ routes: [{ key: 'search-index' }] }, 'search-index')).toBe(false);
    expect(canGoBackInStack({ routes: [{ key: 'search-index' }, { key: 'album-1' }] }, 'album-1')).toBe(true);
    expect(canGoBackInStack({ routes: [{ key: 'search-index' }, { key: 'album-1' }] }, 'search-index')).toBe(false);
    expect(canGoBackInStack(undefined, 'search-index')).toBe(false);
  });
});

describe('PageError', () => {
  afterEach(cleanup);
  beforeEach(() => {
    backMock.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('hides the Back button on a root tab route', () => {
    state.routeKey = 'search-index';
    state.routes = [{ key: 'search-index' }];
    render(<PageError error={new Error('boom')} retry={async () => undefined} />);
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    expect(screen.getByText('This page hit an error. Try again.')).toBeTruthy();
  });

  it('keeps Back reachable beside the system controls on a pushed stack route', () => {
    state.routeKey = 'album-1';
    state.routes = [{ key: 'search-index' }, { key: 'album-1' }];
    const { container } = render(<TabWindowInsets value={{ top: 0, left: 84, right: 0, bottom: 34 }}>
      <PageError error={new Error('boom')} retry={async () => undefined} />
    </TabWindowInsets>);
    expect(container.firstElementChild).toHaveProperty('style.marginLeft', '84px');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(backMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText('This page hit an error. Try again, or go back.')).toBeTruthy();
  });
});
