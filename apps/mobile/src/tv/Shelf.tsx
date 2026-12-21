import { useCallback, useImperativeHandle, useRef, useState, type ComponentRef, type ReactElement, type Ref, type RefObject } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TVFocusGuideView, View } from 'react-native';
import { createInkStyles } from './ink';
import { focusAfterScroll, type FocusView } from './screens/useTabScroll';
import { tv, type } from './theme';

export type ShelfHandle = { focusFirst: (remember?: boolean) => void };

type Props<T> = {
  ref?: Ref<ShelfHandle>;
  /** Real focusable node of the first tile, when available, so `focusFirst()` targets it directly. */
  firstRef?: RefObject<ComponentRef<typeof Pressable> | null>;
  title?: string;
  items: readonly T[];
  keyOf: (item: T, index: number) => string;
  render: (item: T, index: number) => ReactElement;
  /** Room the focus lift needs above and below the tiles. */
  lift?: number;
  gap?: number;
};

/**
 * A titled row of tiles that scrolls sideways as focus moves along it. Coming back to the row
 * returns to the tile last focused in it, as the system's shelves do.
 */
export function Shelf<T>({ ref, firstRef, title, items, keyOf, render, lift = 40, gap = tv.tileGap }: Props<T>) {
  const styles = useStyles();
  const list = useRef<FlatList<T>>(null);
  const first = useRef<FocusView>(null);
  const [atStart, setAtStart] = useState(false);
  useImperativeHandle(ref, () => ({
    focusFirst(remember = true) {
      list.current?.scrollToOffset({ offset: 0, animated: false });
      focusAfterScroll(firstRef?.current ? (firstRef as RefObject<{ requestTVFocus?: () => void } | null>) : first, remember);
    },
  }), [firstRef]);
  const renderItem = useCallback(({ item, index }: { item: T; index: number }) => {
    const tile = render(item, index);
    if (index !== 0) return tile;
    return <View collapsable={false} ref={first} onFocusCapture={() => setAtStart(true)} onBlurCapture={() => setAtStart(false)}>
      {tile}
    </View>;
  }, [render]);
  if (!items.length) return null;
  return <View style={styles.shelf}>
    {title ? <Text accessibilityRole="header" style={styles.title}>{title}</Text> : null}
    {/* A left-edge guide must never win over the previous tile, even when that tile is off screen. */}
    <TVFocusGuideView autoFocus trapFocusLeft={!atStart} style={{ marginVertical: -lift }}>
      <FlatList
        ref={list}
        horizontal
        data={items as T[]}
        keyExtractor={keyOf}
        renderItem={renderItem}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: tv.gutter, paddingVertical: lift, gap }}
        style={styles.list}
        initialNumToRender={8}
        windowSize={5}
        removeClippedSubviews={false}
      />
    </TVFocusGuideView>
  </View>;
}

const useStyles = createInkStyles(ink => StyleSheet.create({
  shelf: { marginBottom: tv.shelfGap },
  title: { ...type.section, color: ink.sectionTitle, marginHorizontal: tv.gutter, marginBottom: 32 },
  list: { overflow: 'visible' },
}));
