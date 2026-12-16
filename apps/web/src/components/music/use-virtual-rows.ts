import { defaultRangeExtractor, observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

/** Fixed-height rows in a scroller shared with headings and other content. */
export function useVirtualRows({
  list, scroller, count, rowHeight, focused, pinned, getItemKey, overscan = 8,
}: {
  list: RefObject<HTMLElement | null>
  scroller: HTMLElement | null
  count: number
  rowHeight: number
  overscan?: number
  focused?: number
  pinned?: number
  getItemKey?: (index: number) => string
}) {
  const [margin, setMargin] = useState(0)
  useLayoutEffect(() => {
    const element = list.current
    if (!scroller || !element) return
    const measure = () => setMargin(element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    // A changing header or queue history can move the list without resizing the viewport.
    for (let node: Element | null = element; node && node !== scroller; node = node.parentElement) {
      for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) observer.observe(sibling)
    }
    return () => observer.disconnect()
  }, [count, list, scroller])

  // oxlint-disable-next-line react/incompatible-library -- the virtualizer re-renders on scroll by design
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller,
    estimateSize: () => rowHeight,
    getItemKey,
    overscan,
    scrollMargin: margin,
    initialRect: { width: 1024, height: 900 },
    // A pane that is still opening can report an empty viewport before it gets its height.
    observeElementRect: (instance, onRect) => observeElementRect(instance, rect => {
      if (rect.height > 0) onRect(rect)
    }),
    // Keep the shell's Back/Forward scroll restoration, and the queue's placement on Now Playing.
    initialOffset: () => scroller?.scrollTop ?? 0,
    // Lists share a scroller with other sections (e.g. the queue's History and Previous); never let
    // a newly mounted virtualizer scroll the container back to a stale initialOffset when it attaches.
    scrollToFn: () => {},
    rangeExtractor: range => {
      const indexes = new Set(defaultRangeExtractor(range))
      if (pinned !== undefined && pinned >= 0 && pinned < count) indexes.add(pinned)
      if (focused !== undefined) {
        // The adjacent rows give Tab and Shift+Tab somewhere to go even after manual scrolling.
        for (let index = focused - 1; index <= focused + 1; index++) {
          if (index >= 0 && index < count) indexes.add(index)
        }
      }
      return [...indexes].sort((a, b) => a - b)
    },
  })
  // The virtualizer keeps the sizes it estimated; a new row height (the display density changed) places every row again.
  const placedBy = useRef(rowHeight)
  useLayoutEffect(() => {
    if (placedBy.current === rowHeight) return
    placedBy.current = rowHeight
    virtualizer.measure()
  }, [rowHeight, virtualizer])
  return virtualizer
}
