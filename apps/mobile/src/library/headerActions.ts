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
    case 'timeRange': return button.failed ? 'Time range: try again' : 'Time range';
    default: return button.label;
  }
}

/**
 * The ⋮ menu with the moved buttons in it: after what plays and edits the collection, before
 * a destructive end (Delete Playlist), which keeps its place last. A moved button with choices
 * (the audio format) runs `openChoices` instead of its own press (Android's choice sheet); with
 * `submenus` (iOS) its choices are a submenu in the menu, the one in force checked in it. A
 * refused pick says so on the page (`FailureLine`).
 */
export function overflowMenu(menu: readonly RowAction[], moved: readonly AlbumNavProps[], openChoices: (button: AlbumNavProps) => void,
  { submenus = false }: { submenus?: boolean } = {}): RowAction[] {
  if (!moved.length) return [...menu];
  const entries: RowAction[] = moved.map(button => (submenus && (button.role === 'versions' || button.role === 'timeRange') && button.choices ? {
    title: button.role === 'timeRange' ? 'Time range' : 'Audio format',
    icon: button.role === 'timeRange' ? 'clock' : 'square.stack',
    onPress: noop,
    choices: button.choices,
  } : {
    title: movedTitle(button),
    icon: button.role === 'reorder' ? 'arrow.up.arrow.down'
      : button.role === 'share' ? 'square.and.arrow.up'
        : button.role === 'timeRange' ? 'clock'
          : 'square.stack',
    onPress: button.choices ? () => openChoices(button) : button.onPress ?? noop,
    // iOS's Share, a submenu of how long its link works.
    ...button.role === 'share' && button.menu ? { children: button.menu } : {},
  }));
  const end = menu.findIndex(action => action.destructive);
  const at = end < 0 ? menu.length : end;
  return [...menu.slice(0, at), ...entries, ...menu.slice(at)];
}

const noop = () => undefined;

/**
 * Where a collection page's actions go on iPhone and iPad (`PageChrome.ios.tsx`): one glass
 * group in the top bar's trailing corner, the heart, the download and ⋯ in that order.
 * Reordering, sharing and an album's Audio Format move into ⋯, as on Android, the format as a
 * submenu of its choices; while a pick is on its way ⋯ spins. While a playlist's songs are
 * reordered the bar shows `done` alone.
 */
export function planNavGroup(nav: readonly (AlbumNavProps | false | null | undefined)[]): { group: AlbumNavProps[]; done?: AlbumNavProps } {
  const buttons = nav.filter((button): button is AlbumNavProps => Boolean(button));
  const reorder = buttons.find(button => button.role === 'reorder');
  if (reorder?.selected) return { group: [], done: reorder };
  const moved = buttons.filter(button => button.role === 'reorder' || button.role === 'share' || button.role === 'versions' || button.role === 'timeRange');
  const kept = buttons.filter(button => !moved.includes(button));
  if (!moved.length) return { group: kept };
  const busy = moved.some(button => button.busy);
  const menu = kept.find(button => button.icon === 'ellipsis');
  // A ⋯ that is busy (a playlist being deleted) offers nothing until it is done.
  if (menu && !menu.menu) return { group: kept };
  if (!menu) {
    return { group: [...kept, {
      icon: 'ellipsis', label: `More options, ${moved.map(button => button.label).join(', ')}`,
      menu: overflowMenu([], moved, noop, { submenus: true }), ...busy ? { busy } : {},
    }] };
  }
  return { group: kept.map(button => (button === menu
    ? { ...menu, menu: overflowMenu(menu.menu!, moved, noop, { submenus: true }), ...busy ? { busy } : {} }
    : button)) };
}

/** An entry of an anchored menu (`DropdownMenu`'s `MenuEntry`): `divider` starts a group. */
export type AnchoredEntry = { title: string; icon: string; onPress: () => void; destructive?: boolean; divider?: boolean };

/** The most actions under a sheet's quick row that still open as an anchored menu rather than a sheet. */
export const anchoredMenuLimit = 3;

/**
 * A ⋮ menu with few actions as an anchored menu (`DropdownMenu`), or null when it should be a
 * sheet. A sheet for three rows took half the screen (an artist's Similar songs, Share and
 * Block), so a menu with `anchoredMenuLimit` or fewer actions beside its quick row opens from
 * its button instead, in groups: what plays (the quick row's actions, as items), the rest, then
 * what is destructive (Block artist), each after a divider.
 */
export function anchoredMenu(menu: readonly RowAction[]): AnchoredEntry[] | null {
  const quick = menu.filter(action => action.quick);
  const rest = menu.filter(action => !action.quick);
  if (!menu.length || rest.length > anchoredMenuLimit) return null;
  const groups = [quick, rest.filter(action => !action.destructive), rest.filter(action => action.destructive)]
    .filter(group => group.length > 0);
  return groups.flatMap((group, index) => group.map((action, at): AnchoredEntry => ({
    title: action.title, icon: action.icon, onPress: action.onPress,
    ...action.destructive ? { destructive: true } : null,
    ...index > 0 && at === 0 ? { divider: true } : null,
  })));
}
