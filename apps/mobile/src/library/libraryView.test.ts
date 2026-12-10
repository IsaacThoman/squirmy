// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const saved = vi.hoisted(() => new Map<string, string>());
vi.mock('../data/accountStorage', () => ({
  accountItem: (key: string) => ({ read: () => saved.get(key), write: (v: string) => saved.set(key, v) }),
}));
import { useLibraryCategory } from './libraryView';

afterEach(() => { cleanup(); saved.clear(); });

it('remembers the Android Library chip across mounts, including a cleared filter', () => {
  const mount = (persist = true) => renderHook(() => useLibraryCategory(persist));
  const first = mount();
  act(() => first.result.current[1]('Artists'));
  first.unmount();
  const catalog = mount(false);
  expect(catalog.result.current[0]).toBe('Library');
  act(() => catalog.result.current[1]('Songs'));
  catalog.unmount();
  const restored = mount();
  expect(restored.result.current[0]).toBe('Artists');
  act(() => restored.result.current[1]('Library'));
  restored.unmount();
  expect(mount().result.current[0]).toBe('Library');
});
