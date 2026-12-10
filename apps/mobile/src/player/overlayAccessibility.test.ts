import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const files = [
  new URL('../Player.ios.tsx', import.meta.url),
  new URL('../Player.tsx', import.meta.url),
  new URL('./PlayerError.tsx', import.meta.url),
];

function ariaModalElementsWithoutViewIsModal(url: URL): string[] {
  const path = decodeURIComponent(url.pathname);
  const name = path.split('/').pop() ?? path;
  const source = ts.createSourceFile(path, ts.sys.readFile(path) ?? '', ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const missing: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const attrs = node.attributes.properties.filter(ts.isJsxAttribute).map(attr => attr.name.getText(source));
      if (attrs.includes('aria-modal') && !attrs.includes('accessibilityViewIsModal')) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        missing.push(`${name}:${line}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return missing;
}

describe('Now Playing modal VoiceOver isolation', () => {
  it('sets accessibilityViewIsModal alongside aria-modal on every player overlay', () => {
    const missing = files.flatMap(ariaModalElementsWithoutViewIsModal);
    expect(missing).toEqual([]);
  });
});
