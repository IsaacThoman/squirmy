import type { ShareExpiry } from '@squirmy/contracts';

/**
 * A share link waiting on Android's dialog (`ShareLinkDialogHost`): what is shared, and how to
 * make its link once a lifetime is chosen. `create` resolves to the link's address, or rejects
 * with what went wrong.
 */
export type ShareLinkRequest = { id: number; title: string; create: (expiresIn: ShareExpiry) => Promise<string> };

let current: ShareLinkRequest | null = null;
let nextId = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(listener => listener());

/**
 * Asks for a link from anywhere, a menu action included (it is not React code). A newer request
 * replaces one still open: only one dialog shows.
 */
export function requestShareLink(request: Omit<ShareLinkRequest, 'id'>): ShareLinkRequest {
  current = { ...request, id: ++nextId };
  changed();
  return current;
}

/** Closes the request `id`, unless a newer one has replaced it. */
export function closeShareLink(id: number) {
  if (current?.id !== id) return;
  current = null;
  changed();
}

export function currentShareLink(): ShareLinkRequest | null {
  return current;
}

/** For `useSyncExternalStore`. */
export function subscribeShareLink(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
