import type { Href } from 'expo-router';
import { useCallback, useMemo, useRef } from 'react';
import { Lists, type ListMenuEntry, type NativeListProps } from '../../modules/lists';
import { findRowAction, rowMenuEntries } from './menuEntries';
import { handOff, previewTargetId } from '../data/handoff';
import { prefetchPage } from '../data/queries';
import type { RowAction } from '../library/BrowseControls';
import type { Collection } from '../library/collections';
import { unavailableOpacity, useColors } from '../theme';
import { browseZoomId, zoomHref } from './browseList';

/**
 * What a tile or row of a native browse list is: a collection, which opens its page zooming out
 * of its cover (`onSelect` runs first, as Search notes what was opened), or something that only
 * runs (`onPress`, a station). `actions` is its menu, worked out as the menu opens.
 */
export type BrowseTarget = {
  collection?: Collection;
  onSelect?: () => void;
  onPress?: () => void;
};

/** The palette a native list draws in (`ListTheme`), as JSON: the app's own colours. */
export function useListTheme(): string {
  const colors = useColors();
  return useMemo(() => JSON.stringify({
    text: colors.text, muted: colors.muted, quiet: colors.quiet, accent: colors.accent, onAccent: colors.onAccent, danger: colors.danger,
    chip: colors.chip, surface: colors.surface, fadedTitle: colors.fadedTitle, fadedCredit: colors.fadedCredit, fadedOpacity: unavailableOpacity,
    stroke: colors.stroke, nowPlaying: colors.nowPlaying,
  }), [colors]);
}

/**
 * What a native browse list's tiles and rows do: a tap opens the collection's page, zooming out
 * of its cover, with the summary it shows handed to the page (`handOff`); a finger landing on it
 * starts loading that page; a long press (or a row's ⋯) asks for its menu, built as it opens from
 * the collection's state then (`actionsFor`), and runs the entry chosen. `find` names what a key
 * is, from the list as it is now.
 */
export function useBrowseEvents(listId: string, { find, actionsFor, onOpen, onTitleAction }: {
  find: (key: string) => BrowseTarget | undefined;
  actionsFor: (target: BrowseTarget) => readonly RowAction[];
  onOpen: (href: Href) => void;
  onTitleAction?: (item: string) => void;
}): Pick<NativeListProps, 'onAction' | 'onMenuRequest'> {
  // The latest of each, without making the handlers new on every render.
  const latest = useRef({ find, actionsFor, onOpen, onTitleAction });
  latest.current = { find, actionsFor, onOpen, onTitleAction };
  /** What each menu that opened offered, by the key of what it was for, until it opens again. */
  const menus = useRef(new Map<string, readonly RowAction[]>());

  const onAction = useCallback<NativeListProps['onAction']>(({ nativeEvent: event }) => {
    const { find: lookup, onOpen: open, onTitleAction: titleAction } = latest.current;
    switch (event.type) {
      case 'open': {
        const target = lookup(event.id);
        if (!target) return;
        if (target.onPress) return target.onPress();
        const collection = target.collection;
        if (!collection) return;
        target.onSelect?.();
        if (collection.preview) handOff(collection.preview);
        open(zoomHref(collection.href, browseZoomId(listId, event.item, event.id)));
        return;
      }
      case 'pressIn': {
        const preview = lookup(event.id)?.collection?.preview;
        const id = preview ? previewTargetId(preview) : null;
        if (preview && id) prefetchPage(preview.kind, id);
        return;
      }
      case 'select': {
        const actions = menus.current.get(event.item);
        if (actions) findRowAction(actions, event.id)?.onPress();
        return;
      }
      case 'action': {
        titleAction?.(event.item);
        return;
      }
    }
  }, [listId]);

  const onMenuRequest = useCallback<NativeListProps['onMenuRequest']>(({ nativeEvent }) => {
    const target = latest.current.find(nativeEvent.item);
    const actions = target ? latest.current.actionsFor(target) : [];
    menus.current.set(nativeEvent.item, actions);
    // In sections, named by their titles, as they are unique in a menu (as `ActionMenu`'s are).
    const entries: ListMenuEntry[] = rowMenuEntries(actions);
    void Lists?.provideMenu(nativeEvent.request, JSON.stringify(entries));
  }, []);

  return useMemo(() => ({ onAction, onMenuRequest }), [onAction, onMenuRequest]);
}
