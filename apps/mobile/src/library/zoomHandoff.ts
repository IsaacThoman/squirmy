import type { Href } from 'expo-router';
import { createContext } from 'react';

/*
 * Android's container transform from a tile into the page it opens is native
 * (`ScreenStackZoom.kt` in the react-native-screens patch). JavaScript only names the views:
 * the tile's cover is the source, the page it opens and the view its cover lands on find it by
 * the same key. These are the `nativeID`s the native side looks for.
 */

/** How long a pressed tile waits for its page: a later push came from somewhere else. */
export const zoomWaitMs = 1500;

/** A route's identity for matching a tile to the page it pushed. */
export function hrefKey(href: Href): string {
  if (typeof href === 'string') return href;
  const params = href.params ? Object.entries(href.params).sort(([a], [b]) => a.localeCompare(b)) : [];
  return `${href.pathname}?${params.map(([name, value]) => `${name}=${String(value)}`).join('&')}`;
}

/** The source's id: its cover's corner radius in dp travels with it, which the page's clip starts from. */
export function zoomSourceId(key: string, radius: number): string {
  return `squirmy.zoom|${Math.max(0, Math.round(radius * 10) / 10)}|${key}`;
}

export const zoomPageId = (key: string) => `squirmy.zoom-page|${key}`;
export const zoomTargetId = (key: string) => `squirmy.zoom-target|${key}`;

let pending: { key: string; href: string; at: number } | null = null;

/** A tile was pressed: the page it pushes grows out of the source named `key`. */
export function markZoom(key: string, href: Href, now = Date.now()): void {
  pending = { key, href: hrefKey(href), at: now };
}

/** The key of the tile that pushed `href` just now, once (the page's first render asks). */
export function takeZoom(href: Href, now = Date.now()): string | null {
  const mark = pending;
  if (!mark || mark.href !== hrefKey(href) || now - mark.at > zoomWaitMs) return null;
  pending = null;
  return mark.key;
}

/** The zoom key of the page being drawn, for its `ZoomTarget`; null when no tile opened it. */
export const ZoomPageContext = createContext<string | null>(null);
