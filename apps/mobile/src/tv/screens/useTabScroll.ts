import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, type ComponentRef, type RefObject } from 'react';
import type { FlatList, NativeScrollEvent, NativeSyntheticEvent, ScrollView, View } from 'react-native';
import { focusMemory } from '../Focusable';
import { useSidebarActions } from '../Sidebar';

/** How far a page scrolls before the sidebar's pill makes way for it. */
const scrolledAfter = 40;

/** A tab's first page: a list, or a plain scroll view. */
type Scrollable = Pick<FlatList<unknown>, 'scrollToOffset'> | Pick<ComponentRef<typeof ScrollView>, 'scrollTo'>;

/**
 * Tells the sidebar how far a tab's first page has scrolled, so its pill makes way, and lets
 * Menu scroll the page back to its top before it opens the sidebar. Only while the tab is on
 * screen: every tab's first page stays mounted, so leaving it hands both back, and a tab that
 * does not scroll is never taken for scrolled. Returns the page's `onScroll`.
 */
export function useTabScroll(list: RefObject<Scrollable | null>, enabled = true, onScrollToTop?: () => void) {
  const actions = useSidebarActions();
  const scrolled = useRef(false);
  const onScreen = useRef(false);
  useFocusEffect(useCallback(() => {
    if (!enabled) return;
    onScreen.current = true;
    actions?.setScrolled(scrolled.current);
    actions?.setScrollToTop(() => {
      const view = list.current;
      // A focus request during an animated scroll can be rejected while its target is off screen.
      const animated = !onScrollToTop;
      if (view && 'scrollToOffset' in view) view.scrollToOffset({ offset: 0, animated });
      else view?.scrollTo({ y: 0, animated });
      if (onScrollToTop) {
        scrolled.current = false;
        actions.setScrolled(false);
        onScrollToTop();
      }
    });
    return () => {
      onScreen.current = false;
      actions?.setScrollToTop(null);
      actions?.setScrolled(false);
    };
  }, [actions, enabled, list, onScrollToTop]));
  return useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!enabled) return;
    const now = event.nativeEvent.contentOffset.y > scrolledAfter;
    if (now === scrolled.current) return;
    scrolled.current = now;
    if (onScreen.current) actions?.setScrolled(now);
  }, [actions, enabled]);
}

export type FocusView = ComponentRef<typeof View> & { requestTVFocus?: () => void };

/** Give UIKit a frame to apply the new scroll offsets before asking for the first descendant. */
export function focusAfterScroll(ref: RefObject<{ requestTVFocus?: () => void } | null>, remember = true) {
  requestAnimationFrame(() => {
    if (!ref.current) return;
    if (remember) focusMemory.last = ref.current;
    ref.current.requestTVFocus?.();
  });
}
