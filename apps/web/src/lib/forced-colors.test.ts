import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(import.meta.dirname, '../index.css'), 'utf8')

// jsdom has no forced colors, so this keeps the rules themselves: a browser audit is in the pull request.
describe('focus in forced colors', () => {
  const start = css.indexOf('\n@media (forced-colors: active) {')
  const block = css.slice(start, css.indexOf('\n}\n', start))

  it('draws an outline for focus, a card’s link and the current menu item, outside every layer', () => {
    // A top-level rule (no indentation) is in no `@layer`, so it wins over the `outline-none` utility.
    expect(start).toBeGreaterThan(-1)
    expect(block).toMatch(/\n {2}:focus-visible[^{]*\{\s*outline: 2px solid Highlight;/)
    expect(block).toMatch(/after\\:ring-2:focus-visible \{\s*outline: none;\s*&::after \{ outline: 2px solid Highlight; \}/)
    expect(block).toMatch(/\[data-highlighted\],\s*\[role='option'\]\[aria-selected='true'\][^{]*\{\s*outline: 2px solid Highlight;/)
  })
})
