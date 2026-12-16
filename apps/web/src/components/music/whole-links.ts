type LinkBox = { element: HTMLElement; multiline: boolean; hasCut: boolean }

let sharedLinkObserver: ResizeObserver | null = null
let sharedLinkObserverCtor: typeof ResizeObserver | null = null
const observedLinkBoxes = new WeakMap<Element, LinkBox>()

function getLinkObserver(): ResizeObserver | null {
  if (typeof ResizeObserver === 'undefined') return null
  if (sharedLinkObserver && sharedLinkObserverCtor === ResizeObserver) return sharedLinkObserver
  sharedLinkObserverCtor = ResizeObserver
  sharedLinkObserver = new ResizeObserver(entries => {
    // Batch all DOM reads across every resized line before writing any attributes.
    const updates: { link: HTMLAnchorElement; cut: boolean }[] = []
    for (const { target } of entries) {
      const box = observedLinkBoxes.get(target)
      if (!box) continue
      const element = box.element
      // Fast path: when a laid-out line does not overflow, every link in it is whole.
      if (element.clientWidth > 0 && element.scrollWidth <= element.clientWidth + 0.5 &&
        (!box.multiline || element.scrollHeight <= element.clientHeight + 0.5)) {
        if (box.hasCut) {
          box.hasCut = false
          for (const link of element.querySelectorAll('a')) updates.push({ link, cut: false })
        }
        continue
      }
      const bounds = element.getBoundingClientRect()
      let cut = false
      for (const link of element.querySelectorAll('a')) {
        if (!cut) {
          const rect = link.getBoundingClientRect()
          cut = rect.right > bounds.right + 0.5 || (box.multiline && (rect.bottom > bounds.bottom + 0.5 || !rect.height))
        }
        updates.push({ link, cut })
      }
      box.hasCut = cut
    }
    for (const { link, cut } of updates) {
      if (cut) {
        if (link.getAttribute('tabindex') !== '-1') link.setAttribute('tabindex', '-1')
      } else if (link.hasAttribute('tabindex')) {
        link.removeAttribute('tabindex')
      }
    }
  })
  return sharedLinkObserver
}

/**
 * Keeps links cut short by an ellipsis out of the Tab order without forcing a second React
 * render per row. One shared ResizeObserver watches all mounted lines and skips measurement
 * whenever a line does not overflow.
 */
export function observeWholeLinks(lines: (HTMLElement | null)[], multiline = false) {
  const observer = getLinkObserver()
  if (!observer) return
  for (const line of lines) {
    if (!line) continue
    observedLinkBoxes.set(line, { element: line, multiline, hasCut: false })
    observer.observe(line)
  }
  return () => {
    for (const line of lines) {
      if (!line) continue
      observer.unobserve(line)
      // React can reuse a cut link after its text changes. Its new observer starts uncut.
      if (observedLinkBoxes.get(line)?.hasCut) {
        for (const link of line.querySelectorAll('a[tabindex="-1"]')) link.removeAttribute('tabindex')
      }
      observedLinkBoxes.delete(line)
    }
  }
}
