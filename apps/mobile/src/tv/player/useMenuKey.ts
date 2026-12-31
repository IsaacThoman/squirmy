import { useEffect, useRef } from 'react';
import { BackHandler } from 'react-native';
import { useSidebarActions, useSidebarChrome } from '../Sidebar';
import { acquireTVMenuKey } from '../tvMenuKey';

/** One press, however many times it is reported. */
const pressGapMs = 300;

/**
 * While `active`, the remote's Menu button calls `onMenu` instead of what Menu does on a tab's
 * first page (open the sidebar), as Menu closes an open panel before it leaves a screen in the
 * system's apps. Hold it only while there is something to close: the rest of the time Menu is
 * the sidebar's. In the tabs the sidebar keeps the Menu key for the app meanwhile and this only
 * takes the press; outside them (the devices panel over the tabs) this takes the key too.
 */
export function useMenuKey(active: boolean, onMenu: () => void) {
  const sidebar = useSidebarActions();
  const chrome = useSidebarChrome();
  const native = chrome?.native;
  const latest = useRef(onMenu);
  latest.current = onMenu;
  const open = useRef(false);
  open.current = chrome?.isOpen ?? false;
  useEffect(() => {
    if (!active) return;
    sidebar?.setMenuOwner(() => latest.current());
    if (native) return () => sidebar?.setMenuOwner(null);
    // Outside the tabs no sidebar holds the key: take a ref-counted hold while here.
    const releaseKey = sidebar ? null : acquireTVMenuKey();
    let last = 0;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      // An open sidebar over the screen closes first.
      if (open.current) return false;
      const now = Date.now();
      if (now - last >= pressGapMs) latest.current();
      last = now;
      return true;
    });
    return () => {
      subscription.remove();
      sidebar?.setMenuOwner(null);
      releaseKey?.();
    };
  }, [active, sidebar, native]);
}
