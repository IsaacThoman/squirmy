import { useEffect, useRef, type ComponentRef } from 'react';
import { AccessibilityInfo, Platform, type View } from 'react-native';

/** Move TalkBack to a visible control as its layer opens, after the tree exposes it. */
export function useTalkBackFocus(visible: boolean, focusOnMount = true) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const previous = useRef(focusOnMount ? false : visible);
  useEffect(() => {
    const opened = visible && !previous.current;
    if (!visible) previous.current = false;
    if (Platform.OS !== 'android' || !opened) return;
    let active = true;
    void AccessibilityInfo.isScreenReaderEnabled().then(enabled => {
      if (!active) return;
      previous.current = true;
      if (enabled && ref.current) AccessibilityInfo.sendAccessibilityEvent(ref.current, 'focus');
    });
    return () => { active = false; };
  }, [visible]);
  return ref;
}
