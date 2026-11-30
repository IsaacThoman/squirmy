import type { Artwork } from '@squirmy/contracts'
import { createContext, useContext, useLayoutEffect, type Dispatch, type SetStateAction } from 'react'

/** The page that claimed the backdrop, and its artwork. */
export type BackdropClaim = { owner: object; artwork: Artwork }

/** Set by the shell, which draws the backdrop behind the page and gives the page the artwork palette. */
export const PageBackdropContext = createContext<Dispatch<SetStateAction<BackdropClaim | null>> | null>(null)

/**
 * Puts the page on `artwork`'s colors (`ArtworkBackdrop`, behind the whole pane, still while it
 * scrolls) until it unmounts or passes null. A page that follows another claims it in the same
 * commit as the last one lets go, so the colors go from one cover's to the next's, not by the
 * theme's page. Outside the shell (tests, the kitchen sink) it does nothing.
 */
export function usePageBackdrop(artwork: Artwork | null | undefined) {
  const set = useContext(PageBackdropContext)
  const id = artwork?.id
  const color = artwork?.color ?? null
  const thumbhash = artwork?.thumbhash ?? null
  useLayoutEffect(() => {
    if (!set || id === undefined) return
    const owner = {}
    set({ owner, artwork: { id, color, thumbhash } })
    return () => set(current => (current?.owner === owner ? null : current))
  }, [set, id, color, thumbhash])
}
