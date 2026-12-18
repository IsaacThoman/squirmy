import { useEffect, useRef, useState } from 'react';

/** Volume commands while a slider is dragged go out at most this often. */
const intervalMs = 150;

/**
 * A volume slider's value: what the finger sets while it drags, the session's otherwise.
 * Changes reach `send` at a steady pace and the last one always arrives.
 */
export function useVolumeSlider(value: number, send: (value: number) => void) {
  const [draft, setDraft] = useState<number | null>(null);
  const sendTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(value);
  const lastSent = useRef<number | null>(null);
  const sender = useRef(send);
  sender.current = send;
  useEffect(() => () => {
    if (sendTimer.current) clearTimeout(sendTimer.current);
    if (settleTimer.current) clearTimeout(settleTimer.current);
  }, []);
  const change = (next: number) => {
    latest.current = next;
    setDraft(next);
    // Keep the dragged value on screen until dragging has been idle for `intervalMs` so a lagging
    // server echo never snaps the slider back mid-drag.
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => {
      settleTimer.current = null;
      setDraft(null);
    }, intervalMs);
    if (sendTimer.current) return;
    lastSent.current = next;
    sender.current(next);
    sendTimer.current = setTimeout(() => {
      sendTimer.current = null;
      if (lastSent.current !== latest.current) {
        lastSent.current = latest.current;
        sender.current(latest.current);
      }
    }, intervalMs);
  };
  return [draft ?? value, change] as const;
}
