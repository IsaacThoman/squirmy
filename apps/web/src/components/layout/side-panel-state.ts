/** What the panel beside the page shows. */
export type SidePanelPane = 'queue' | 'lyrics'

/** The panel is docked beside the page from this width; below it, Queue and Lyrics open Now Playing. */
export const SIDE_PANEL_QUERY = '(width >= 1280px)'

const PANEL_KEY = 'squirmy.panel'

export function readSidePanel(): SidePanelPane | null {
  try {
    const saved = localStorage.getItem(PANEL_KEY)
    return saved === 'queue' || saved === 'lyrics' ? saved : null
  } catch {
    return null
  }
}

export function writeSidePanel(pane: SidePanelPane | null) {
  try {
    if (pane) localStorage.setItem(PANEL_KEY, pane)
    else localStorage.removeItem(PANEL_KEY)
  } catch {
    // The preference is optional.
  }
}
