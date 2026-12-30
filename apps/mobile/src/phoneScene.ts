import { createContext, useEffect, useState } from 'react';

export type PhoneScene = {
  isActive(): Promise<boolean>;
  addListener(name: 'onActivityChange', listener: (event: { active: boolean }) => void): { remove(): void };
};

export const PhoneSceneActive = createContext<boolean | undefined>(undefined);

/** Start the phone UI on its first activation. Keep its stack mounted across locks and interruptions. */
export function usePhoneScene(native: PhoneScene | null, hasWindow: boolean) {
  const [active, setActive] = useState<boolean | undefined>(native ? false : undefined);
  const [mounted, setMounted] = useState(!native || hasWindow);
  useEffect(() => {
    if (!native) return;
    let disposed = false;
    let receivedEvent = false;
    const update = (next: boolean) => {
      if (disposed) return;
      if (next) setMounted(true);
      setActive(next);
    };
    const subscription = native.addListener('onActivityChange', event => {
      receivedEvent = true;
      update(event.active);
    });
    void native.isActive().then(next => {
      if (!receivedEvent) update(next);
    }).catch(() => {
      // Leave a usable phone UI if a native bridge reload interrupted the initial read.
      if (!disposed && !receivedEvent) {
        setMounted(true);
        setActive(undefined);
      }
    });
    return () => {
      disposed = true;
      subscription.remove();
    };
  }, [native]);
  return { active, mounted };
}
