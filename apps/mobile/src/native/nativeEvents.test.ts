import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// react-native-tvos registers these as bubbling events on every view (`BaseViewConfig.ios.js`).
// Declaring any of them as an Expo direct event (`EventDispatcher` / `View { Events(...) }`)
// throws `Invariant Violation: Event cannot be both direct and bubbling` on mount.
const bubblingEvents = new Set([
  'onPress', 'onChange', 'onFocus', 'onBlur', 'onSubmitEditing', 'onEndEditing', 'onKeyPress',
  'onTouchStart', 'onTouchMove', 'onTouchCancel', 'onTouchEnd', 'onClick',
]);

const modulesRoot = decodeURIComponent(new URL('../../modules', import.meta.url).pathname);

function swiftFiles(): string[] {
  return ts.sys.readDirectory(modulesRoot, ['.swift'], ['Tests', 'build', '.build'], undefined);
}

function collidingEvents(path: string, source: string): string[] {
  const hits: string[] = [];
  const relative = path.slice(modulesRoot.length + 1);
  const lines = source.split('\n');
  lines.forEach((line, index) => {
    const dispatcher = line.match(/\b(?:let|var)\s+(\w+)\s*=\s*EventDispatcher\s*\(/);
    if (dispatcher && bubblingEvents.has(dispatcher[1]!)) {
      hits.push(`${relative}:${index + 1} (${dispatcher[1]})`);
    }
    const eventsCall = line.match(/\bEvents\s*\(([^)]*)\)/);
    if (eventsCall) {
      for (const match of eventsCall[1]!.matchAll(/"(\w+)"/g)) {
        if (bubblingEvents.has(match[1]!)) hits.push(`${relative}:${index + 1} (${match[1]})`);
      }
    }
  });
  return hits;
}

describe('native module view events', () => {
  it('scans the iOS/tvOS Swift modules', () => {
    expect(swiftFiles().length).toBeGreaterThan(5);
  });

  it('never declares a direct view event that collides with a React Native bubbling event', () => {
    const collisions = swiftFiles().flatMap(path => collidingEvents(path, ts.sys.readFile(path) ?? ''));
    expect(collisions).toEqual([]);
  });
});
