import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { tileLines } from './tileLines';

// The native list draws most tiles (`BrowseCells.swift`) and works out their heights without
// measuring them (`BrowseMetrics.swift`), so its line counts must be the SwiftUI tiles' too.
// The mobile app has no Node types; TypeScript's own file system calls stand in for `node:fs`.
const metricsPath = decodeURIComponent(new URL('../../modules/lists/ios/BrowseMetrics.swift', import.meta.url).pathname);

function nativeLines(name: 'titleLines' | 'subtitleLines') {
  const source = ts.sys.readFile(metricsPath) ?? '';
  const match = new RegExp(`static func ${name}\\(_ category: UIContentSizeCategory\\) -> Int \\{ large\\(category\\) \\? (\\d+) : (\\d+) \\}`).exec(source);
  return match ? { large: Number(match[1]), regular: Number(match[2]) } : undefined;
}

describe('tile lines', () => {
  it('gives a title two lines and a subtitle one', () => {
    expect(tileLines(false)).toEqual({ title: 2, subtitle: 1 });
  });

  it('gives each one more line at accessibility sizes', () => {
    expect(tileLines(true)).toEqual({ title: 3, subtitle: 2 });
  });

  it('matches the native list tiles', () => {
    expect(nativeLines('titleLines')).toEqual({ large: tileLines(true).title, regular: tileLines(false).title });
    expect(nativeLines('subtitleLines')).toEqual({ large: tileLines(true).subtitle, regular: tileLines(false).subtitle });
  });
});
