import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// Artist pages on iOS must allow pull-down / swipe-down dismissal just like album and playlist
// pages, both when opened via the native zoom transition and when pushed normally. Keeping
// `usePreventZoomTransitionDismissal`, a velocity gate in `expo-router`'s zoom callback, or a
// `squirmy-pull-stretches` opt-out in `react-native-screens` prevents swipe-down from closing
// artist pages on iPhone and iPad.

const libraryRoot = decodeURIComponent(new URL('.', import.meta.url).pathname);
const repoRoot = decodeURIComponent(new URL('../../../../', import.meta.url).pathname);

function read(path: string): string {
  const contents = ts.sys.readFile(path);
  expect(contents, `Expected ${path} to exist`).toBeDefined();
  return contents!;
}

function parseTsx(path: string): ts.SourceFile {
  return ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

describe('iOS artist pull-down dismissal', () => {
  it('does not prevent zoom transition dismissal or mark the artist banner to block pull-down', () => {
    for (const file of ['PageChrome.ios.tsx', 'PageChrome.tsx', 'Pages.tsx']) {
      const source = parseTsx(`${libraryRoot}${file}`);
      const forbiddenCalls: string[] = [];
      const forbiddenIds: string[] = [];
      const visit = (node: ts.Node) => {
        if (ts.isIdentifier(node) && node.text === 'usePreventZoomTransitionDismissal') {
          forbiddenCalls.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
        }
        if (ts.isStringLiteral(node) && node.text === 'squirmy-pull-stretches') {
          forbiddenIds.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      expect(forbiddenCalls).toEqual([]);
      expect(forbiddenIds).toEqual([]);
    }
  });

  it('keeps ZoomTarget inside HeroBanner so artist pages zoom open and closed into their tile', () => {
    const source = parseTsx(`${libraryRoot}PageChrome.ios.tsx`);
    let heroBanner: ts.FunctionDeclaration | undefined;
    const findHero = (node: ts.Node) => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === 'HeroBanner') heroBanner = node;
      ts.forEachChild(node, findHero);
    };
    findHero(source);
    expect(heroBanner).toBeDefined();

    let hasZoomTarget = false;
    const findZoomTarget = (node: ts.Node) => {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(source) === 'ZoomTarget') {
        hasZoomTarget = true;
      }
      ts.forEachChild(node, findZoomTarget);
    };
    findZoomTarget(heroBanner!);
    expect(hasZoomTarget).toBe(true);
  });

  it('leaves expo-router interactive zoom dismissal ungated while preserving native list zoom sources', () => {
    const patch = read(`${repoRoot}patches/expo-router+58.0.32.patch`);
    expect(patch).toContain('enum LinkZoomExternalSources');
    expect(patch).not.toContain('interactiveDismissShouldBegin');
    expect(patch).not.toContain('velocity.dy');
  });

  it('returns to the zoomed page on a native tab press without stripping its zoom target', () => {
    // NativeBottomTabsRouter clears nested zoom IDs on NAVIGATE and PUSH, remounting
    // the destination. A native tab press must select the existing stack via JUMP_TO.
    const patch = read(`${repoRoot}patches/expo-router+58.0.32.patch`);
    expect(patch).toMatch(/^\+\s*navigateSync: .*TabActions\.jumpTo\(name\)/m);
  });

  it('does not exclude artist banners from non-zoomed pull-down dismissal in react-native-screens', () => {
    const patch = read(`${repoRoot}patches/react-native-screens+4.30.1.patch`);
    expect(patch).toContain('isPullDownSwipe:');
    expect(patch).not.toContain('squirmy-pull-stretches');
  });
});
