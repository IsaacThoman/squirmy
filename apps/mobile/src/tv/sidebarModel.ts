import { cleanA11yLabel } from './format';

/**
 * What the remote's Menu button does on a tab's first page, kept apart from the views so it can
 * be tested. With the sidebar open it collapses the sidebar and focus goes back to the page, as
 * it does in the system's apps. With the sidebar closed, a screen with something of its own to
 * close (Now Playing's controls) takes the press; otherwise a page scrolled down goes back to its
 * top, and a page at its top opens the sidebar.
 */
export type SidebarMenuPress = 'close' | 'owner' | 'scrollToTop' | 'open';

export function sidebarMenuPress({ open, owned, scrolled }: {
  open: boolean;
  /** A screen handles Menu itself for now (`useMenuKey`). */
  owned: boolean;
  /** The page is scrolled away from its top and can scroll back. */
  scrolled: boolean;
}): SidebarMenuPress {
  if (open) return 'close';
  if (owned) return 'owner';
  return scrolled ? 'scrollToTop' : 'open';
}

/** Clean spoken label for the collapsed sidebar pill. */
export function sidebarPillLabel(tabLabel?: string | null): string {
  const cleanTab = cleanA11yLabel([tabLabel]);
  return cleanTab ? `${cleanTab}, open the sidebar` : 'Open the sidebar';
}
