import { dynamicTypeSize, listStyle, scrollContentBackground, scrollDisabled, useScrollGeometryChange } from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';
import { Platform } from 'react-native';

/**
 * A native list is sized from its rows' real heights, read from its scroll geometry, so rows
 * grow with the reader's text size. That reading needs iOS 18; before it, rows keep one
 * height and their text stops growing where it still fits (the list's minimum row height
 * grows with the text too, and past the limit the last row would be cut off).
 */
export const measuresRows = parseInt(String(Platform.Version), 10) >= 18;

/** A native list drawn whole inside the page, which scrolls it: plain, see-through, not scrolling itself. */
export const listModifiers = [listStyle('plain'), scrollContentBackground('hidden'), scrollDisabled(),
  ...(measuresRows ? [] : [dynamicTypeSize({ max: 'xxLarge' })])];

/**
 * The height for the host of a native list of `rows` rows: what the list's content measures,
 * once it has been laid out, and until then `rowHeight` a row. `modifiers` go on the list.
 */
export function useListHeight(rows: number, rowHeight: number) {
  const [measured, setMeasured] = useState<number | null>(null);
  const modifier = useScrollGeometryChange(measuresRows ? geometry => {
    const height = Math.ceil(geometry.contentHeight);
    if (height > 0) setMeasured(previous => (previous === height ? previous : height));
  } : undefined);
  return { height: measured ?? rows * rowHeight, modifiers: modifier ? [modifier] : [] };
}
