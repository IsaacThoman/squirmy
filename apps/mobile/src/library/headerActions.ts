import type { AlbumNavProps } from './AlbumButtons';
import type { RowAction } from './BrowseControls';

/**
 * Where a collection page's actions go on Android (`PageChrome.tsx`): the heart, the download
 * and the ⋮ menu stay in the top app bar, in that order; reordering, sharing and the audio
 * format (`AlbumNavProps.role`) move into the ⋮ menu, as Google's own apps keep them there.
 */
export type HeaderActionPlan = {
  /** The bar's buttons before ⋮. */
  bar: AlbumNavProps[];
  /** The ⋮ button, when the page has one or has something to move into it. */
  menu?: AlbumNavProps;
  /** Reordering a playlist's songs: an entry in ⋮, and while it is on, the page's contextual bar. */
  reorder?: AlbumNavProps;
  /** Moved into ⋮, in this order. */
  moved: AlbumNavProps[];
};

export function planHeaderActions(nav: readonly (AlbumNavProps | false | null | undefined)[]): HeaderActionPlan {
  const buttons = nav.filter((button): button is AlbumNavProps => Boolean(button));
  const menu = buttons.find(button => button.icon === 'ellipsis');
  const bar = buttons.filter(button => button !== menu && !button.role);
  const reorder = buttons.find(button => button.role === 'reorder');
  const moved = buttons.filter(button => button.role && button !== menu);
  if (menu || !moved.length) return { bar, menu, reorder, moved };
  // Nothing else to put in a menu: one is made for what moved.
  const title = moved.map(button => button.label).join(', ');
  return { bar, menu: { icon: 'ellipsis', label: `More options, ${title}`, menu: [] }, reorder, moved };
}

/** What a moved button is called in ⋮, by what it does rather than its spoken label. */
export function movedTitle(button: AlbumNavProps): string {
  switch (button.role) {
    case 'reorder': return 'Reorder songs';
    case 'share': return 'Share';
    case 'versions': return button.failed ? 'Audio format: try again' : 'Audio format';
    default: return button.label;
  }
}

/**
 * The ⋮ menu with the moved buttons in it: after what plays and edits the collection, before
 * a destructive end (Delete Playlist), which keeps its place last. A moved button with choices
 * (the audio format) runs `openChoices` instead of its own press.
 */
export function overflowMenu(menu: readonly RowAction[], moved: readonly AlbumNavProps[], openChoices: (button: AlbumNavProps) => void): RowAction[] {
  if (!moved.length) return [...menu];
  const entries: RowAction[] = moved.map(button => ({
    title: movedTitle(button),
    icon: button.role === 'reorder' ? 'arrow.up.arrow.down' : button.role === 'share' ? 'square.and.arrow.up' : 'square.stack',
    onPress: button.choices ? () => openChoices(button) : button.onPress ?? noop,
  }));
  const end = menu.findIndex(action => action.destructive);
  const at = end < 0 ? menu.length : end;
  return [...menu.slice(0, at), ...entries, ...menu.slice(at)];
}

const noop = () => undefined;
