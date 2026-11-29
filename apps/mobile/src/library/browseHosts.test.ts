import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// Every SwiftUI host in the browse controls is drawn inside a page that scrolls under the status
// bar. React Native already keeps those pages clear of the screen's insets. A host that also
// takes the container safe area can keep its content moved down by the inset after scrolling
// back. The Library's filter chips then landed on the sort row under them.

// The mobile app has no Node types; TypeScript's own file system calls stand in for `node:fs`.
const path = decodeURIComponent(new URL('./BrowseControls.ios.tsx', import.meta.url).pathname);

function hosts() {
  const source = ts.createSourceFile(path, ts.sys.readFile(path) ?? '', ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: { line: number; ignoresSafeArea: boolean }[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(source) === 'Host') {
      const attribute = node.attributes.properties.find(property =>
        ts.isJsxAttribute(property) && property.name.getText(source) === 'ignoreSafeArea');
      const value = attribute && ts.isJsxAttribute(attribute) && attribute.initializer && ts.isStringLiteral(attribute.initializer)
        ? attribute.initializer.text : undefined;
      found.push({ line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, ignoresSafeArea: value === 'container' });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('browse control hosts', () => {
  it('reads the browse controls', () => {
    expect(hosts().length).toBeGreaterThan(5);
  });

  it('ignore the container safe area', () => {
    expect(hosts().filter(host => !host.ignoresSafeArea).map(host => `BrowseControls.ios.tsx:${host.line}`)).toEqual([]);
  });
});
