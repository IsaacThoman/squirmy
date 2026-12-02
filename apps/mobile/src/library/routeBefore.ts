/** As much of a navigation state as `routeBefore` reads. */
type State = { routes: readonly { key?: string; name: string; state?: State }[] };

/**
 * The name of the route under the route `key` in its stack, found in the whole navigation
 * state `root`, or undefined when it is the stack's first. Read from the state being rendered:
 * `navigation.getState()` during a render can still return the stack as it was some
 * navigations ago, which named a page long gone ("‹ Artist" over an album opened from the
 * Library) until the page drew again.
 */
export function routeBefore(root: State | undefined, key: string): string | undefined {
  const stack = root && stackWith(root, key);
  if (!stack) return undefined;
  return stack.routes[stack.routes.findIndex(route => route.key === key) - 1]?.name.split('/')[0];
}

function stackWith(state: State, key: string): State | undefined {
  if (state.routes.some(route => route.key === key)) return state;
  for (const route of state.routes) {
    const found = route.state && stackWith(route.state, key);
    if (found) return found;
  }
  return undefined;
}
