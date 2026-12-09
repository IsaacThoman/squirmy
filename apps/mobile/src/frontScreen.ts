/**
 * The key of the front screen of the stack under the tab route `tabKey`, read from the
 * navigation state being rendered (`useNavigationState`). While a stack renders a push,
 * `navigation.getState()` still returns the stack before it, so a page just pushed would
 * not count as front yet.
 */
export function frontScreen(state: { routes: readonly { key: string; state?: unknown }[] }, tabKey: string): string | undefined {
  const stack = state.routes.find(one => one.key === tabKey)?.state as { index?: number; routes?: readonly { key?: string }[] } | undefined;
  if (!stack?.routes?.length) return undefined;
  return stack.routes[stack.index ?? stack.routes.length - 1]?.key;
}

/** Home and Library keep their lists current while a detail covers their root. */
export function keepsCollectionOrder(tab: string, screen: string): boolean {
  return screen === 'index' && (tab === '(home)' || tab === '(library)');
}
