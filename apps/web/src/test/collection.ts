import { waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

/** The page's own Play (or Pause) or Shuffle, once its songs are there: a row can be named like its album. */
export function collectionButton(action: 'Play' | 'Pause' | 'Shuffle'): Promise<HTMLElement> {
  return waitFor(() => {
    const header = document.querySelector<HTMLElement>('[data-collection-playback]')
    if (!header) throw new Error('The page has no Play and Shuffle')
    const button = within(header).getByRole('button', { name: new RegExp(`^${action} `) })
    if (button.hasAttribute('disabled')) throw new Error(`${action} is disabled`)
    return button
  })
}

/** Plays or shuffles the collection on the page as a whole. */
export async function playCollection(action: 'Play' | 'Shuffle' = 'Play') {
  await userEvent.click(await collectionButton(action))
}
