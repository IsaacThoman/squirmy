import { describe, expect, it } from 'vitest';
import { routeBefore } from './routeBefore';

type Route = { key: string; name: string; state?: { routes: Route[] } };
const route = (key: string, name: string, state?: { routes: Route[] }): Route => ({ key, name, ...(state ? { state } : {}) });
const tabs = (...library: Route[]) => ({
  routes: [route('t', '(tabs)', { routes: [route('h', '(home)', { routes: [route('hi', 'index')] }), route('l', '(library)', { routes: library })] })],
});

describe('routeBefore', () => {
  it('names the route under this one in its own stack', () => {
    const root = tabs(route('i', 'index'), route('a', 'album/[id]'), route('r', 'artist/[id]'));
    expect(routeBefore(root, 'a')).toBe('index');
    // Another page pushed over this one does not change what it goes back to.
    expect(routeBefore(root, 'r')).toBe('album');
  });

  it('has nothing for a stack’s first route, or a route not in the state', () => {
    const root = tabs(route('i', 'index'));
    expect(routeBefore(root, 'i')).toBeUndefined();
    expect(routeBefore(root, 'gone')).toBeUndefined();
    expect(routeBefore(undefined, 'i')).toBeUndefined();
  });
});
