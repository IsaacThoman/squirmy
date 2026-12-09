import { Dimensions } from 'react-native';
import { reactStats } from './monitors';

/**
 * Finds what is on screen from React's own tree (the roots the commit hook saw), so scenarios
 * can press a button or aim a real gesture at a row without the XCTest accessibility queries
 * that would cost the app's main thread while it is measured.
 */

type Fiber = {
  tag: number;
  type: unknown;
  memoizedProps: Record<string, unknown> | string | null;
  stateNode: unknown;
  child: Fiber | null;
  sibling: Fiber | null;
  return: Fiber | null;
};

const HostComponent = 5;
const HostText = 6;

export type Rect = { x: number; y: number; width: number; height: number };

/** What to look for: a text's whole content, an accessibility label, a test id, or any of them by pattern. */
export type Match = string | RegExp;

function matches(value: unknown, match: Match): boolean {
  if (typeof value !== 'string') return false;
  return typeof match === 'string' ? value === match : match.test(value);
}

function roots(): Fiber[] {
  return ((reactStats()?.roots ?? []) as { current: Fiber }[]).map(root => root.current);
}

function* walk(fiber: Fiber | null): Generator<Fiber> {
  const stack: Fiber[] = [];
  if (fiber) stack.push(fiber);
  while (stack.length) {
    const node = stack.pop()!;
    yield node;
    // Children in order: push the last first.
    const children: Fiber[] = [];
    for (let child = node.child; child; child = child.sibling) children.push(child);
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]!);
  }
}

function props(fiber: Fiber): Record<string, unknown> {
  return fiber.memoizedProps && typeof fiber.memoizedProps === 'object' ? fiber.memoizedProps : {};
}

/** Host fibers whose text, accessibility label or test id matches, in tree order. */
function candidates(match: Match): Fiber[] {
  const found: Fiber[] = [];
  for (const root of roots()) {
    for (const fiber of walk(root)) {
      if (fiber.tag === HostText && matches(fiber.memoizedProps, match)) {
        let host = fiber.return;
        while (host && host.tag !== HostComponent) host = host.return;
        if (host) found.push(host);
      } else if (fiber.tag === HostComponent) {
        const { accessibilityLabel, testID, nativeID, placeholder } = props(fiber);
        if (matches(accessibilityLabel, match) || matches(testID, match) || matches(nativeID, match) || matches(placeholder, match)) found.push(fiber);
      } else {
        // A component drawn natively (a SwiftUI button) is found by the label its props give it.
        const { label, accessibilityLabel } = props(fiber);
        if (matches(label, match) || matches(accessibilityLabel, match)) found.push(fiber);
      }
    }
  }
  return found;
}

type PublicInstance = { measureInWindow(callback: (x: number, y: number, width: number, height: number) => void): void };

function publicInstance(fiber: Fiber): PublicInstance | null {
  const node = fiber.stateNode as { canonical?: { publicInstance?: PublicInstance } } | null;
  return node?.canonical?.publicInstance ?? null;
}

function measure(fiber: Fiber): Promise<Rect | null> {
  let host: Fiber | null = fiber;
  if (fiber.tag !== HostComponent) {
    host = null;
    for (const node of walk(fiber.child)) {
      if (node.tag === HostComponent) { host = node; break; }
    }
  }
  const instance = host && publicInstance(host);
  if (!instance) return Promise.resolve(null);
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), 500);
    instance.measureInWindow((x, y, width, height) => {
      clearTimeout(timer);
      resolve({ x, y, width, height });
    });
  });
}

function onScreen(rect: Rect | null): rect is Rect {
  if (!rect || rect.width <= 0 || rect.height <= 0) return false;
  const { width, height } = Dimensions.get('window');
  return rect.x < width && rect.y < height && rect.x + rect.width > 0 && rect.y + rect.height > 0;
}

/** Every match that is laid out on screen now, with its frame in window points. */
export async function findAll(match: Match): Promise<{ fiber: Fiber; rect: Rect }[]> {
  const found: { fiber: Fiber; rect: Rect }[] = [];
  for (const fiber of candidates(match)) {
    const rect = await measure(fiber);
    if (onScreen(rect)) found.push({ fiber, rect });
  }
  return found;
}

/** The first match on screen; throws when there is none. */
export async function find(match: Match, index = 0): Promise<{ fiber: Fiber; rect: Rect }> {
  const all = await findAll(match);
  const hit = all[index];
  if (!hit) throw new Error(`Nothing on screen matches ${String(match)}${index ? ` (#${index})` : ''}`);
  return hit;
}

/** The centre of the first match on screen. */
export async function centre(match: Match, index = 0): Promise<{ x: number; y: number }> {
  const { rect } = await find(match, index);
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/**
 * Calls the `onPress` (or another handler named in `handlers`) of the nearest component above
 * the first match on screen: what a tap does, minus the touch's way through the native view.
 * `offscreen` takes the first match mounted anywhere instead: an entry of a closed native menu
 * (a page's ⋯), which SwiftUI draws only once the menu opens, so it has no frame to find.
 */
export async function press(match: Match, { index = 0, handlers = ['onPress'], args = [], offscreen = false }: {
  index?: number; handlers?: string[]; args?: unknown[]; offscreen?: boolean;
} = {}): Promise<void> {
  const fiber = offscreen ? candidates(match)[index] : (await find(match, index)).fiber;
  if (!fiber) throw new Error(`Nothing mounted matches ${String(match)}${index ? ` (#${index})` : ''}`);
  for (let node: Fiber | null = fiber; node; node = node.return) {
    for (const handler of handlers) {
      const fn = props(node)[handler];
      if (typeof fn === 'function') {
        (fn as (...a: unknown[]) => void)(...args);
        return;
      }
    }
  }
  throw new Error(`No ${handlers.join('/')} above ${String(match)}`);
}

function componentName(fiber: Fiber): string | undefined {
  const type = fiber.type as { displayName?: string; name?: string; type?: { name?: string }; render?: { name?: string } } | null;
  if (!type || typeof type !== 'object' && typeof type !== 'function') return undefined;
  return type.displayName ?? type.name ?? type.type?.name ?? type.render?.name;
}

/** The frames of each mounted component named `name` on screen: its first host view's. */
export async function findComponent(name: string): Promise<{ fiber: Fiber; rect: Rect }[]> {
  const found: { fiber: Fiber; rect: Rect }[] = [];
  for (const root of roots()) {
    for (const fiber of walk(root)) {
      if (fiber.tag === HostComponent || fiber.tag === HostText || componentName(fiber) !== name) continue;
      let host: Fiber | null = null;
      for (const node of walk(fiber.child)) {
        if (node.tag === HostComponent) { host = node; break; }
      }
      const rect = host && await measure(host);
      if (onScreen(rect)) found.push({ fiber, rect });
    }
  }
  return found;
}

/**
 * The props of the first component named `name` on screen, or with `offscreen` the first mounted
 * one: a component that draws no view of its own (one that only sets the navigation bar) has no frame.
 */
export async function componentProps(name: string, { offscreen = false } = {}): Promise<Record<string, unknown>> {
  if (offscreen) {
    for (const root of roots()) {
      for (const fiber of walk(root)) {
        if (fiber.tag !== HostComponent && fiber.tag !== HostText && componentName(fiber) === name) return props(fiber);
      }
    }
    throw new Error(`No ${name} mounted`);
  }
  const [hit] = await findComponent(name);
  if (!hit) throw new Error(`No ${name} on screen`);
  return props(hit.fiber);
}

/** Calls handler `prop` of the first component named `name` on screen (a SwiftUI picker's `onChange`, say). */
export async function call(name: string, prop: string, ...args: unknown[]): Promise<void> {
  const fn = (await componentProps(name))[prop];
  if (typeof fn !== 'function') throw new Error(`${name} has no ${prop}`);
  (fn as (...a: unknown[]) => void)(...args);
}

/** Whether something matching is on screen now. */
export async function visible(match: Match): Promise<boolean> {
  return (await findAll(match)).length > 0;
}

/** Props of the nearest component above the first match that has a prop named `name`. */
export async function propAbove(match: Match, name: string, index = 0): Promise<unknown> {
  const { fiber } = await find(match, index);
  for (let node: Fiber | null = fiber; node; node = node.return) {
    if (name in props(node)) return props(node)[name];
  }
  return undefined;
}

/**
 * The id of the first native list mounted whose id starts with `name` (`useListId`): its tiles
 * are UIKit cells, which the React tree can't find, but the list can say where they are.
 */
export function nativeListId(name: string): string | undefined {
  for (const root of roots()) {
    for (const fiber of walk(root)) {
      const { listId } = props(fiber);
      if (typeof listId === 'string' && listId.startsWith(`${name}-`)) return listId;
    }
  }
  return undefined;
}
