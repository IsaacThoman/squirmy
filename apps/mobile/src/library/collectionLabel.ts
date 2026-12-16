/**
 * What a screen reader says for a collection's tile or row: its title, whether it is pinned,
 * and its subtitle. Shared by both platforms' `BrowseControls`.
 */
export function collectionLabel({ title, subtitle, pinned, download }: { title: string; subtitle: string; pinned?: boolean; download?: string }): string {
  return [title, pinned && 'Pinned', subtitle, download].filter(Boolean).join(', ');
}
