/**
 * iOS: where a tab's own title and buttons go when the iPad's tabs float at the top of the window.
 * Kept free of React Native so the rule can be tested on its own.
 */

/** Room kept between a tab's title or buttons and the tab bar, past what `tabBarWidth` keeps already. */
export const tabRowClearance = 12;
/**
 * The widest the buttons of a tab's title row get: the Library's four in one glass group
 * (`navGroupSlot` each). Offline it drops ＋ for the offline mark, which takes less.
 */
export const tabRowButtonsWidth = 4 * 44;
/** The narrowest a title may be beside the tabs: "Library" and its chevron, shrunk as far as the title shrinks. */
export const minTabRowTitle = 120;
/**
 * The title's size beside the tabs: the large title's, which stays as large as Home's, the
 * Library's and Search's are on the iPhone, centred on the 44-point tab bar. It never grows with
 * the text size there (the tab bar doesn't either); at the accessibility sizes the title goes back
 * under the tabs instead.
 */
export const tabRowTitleSize = 34;
/** Between the tab bar's row and the first content under it: as much as a pushed page keeps there. */
export const tabRowContentGap = 12;

/**
 * The width a tab's title has beside the tabs, or null when it goes under them: on the iPhone, in
 * a narrow window (the tabs at the bottom), at the accessibility text sizes, or where the title
 * and the widest buttons do not both fit either side of the tabs with `tabRowClearance` to spare.
 * `side` is the width either side of the tab bar (`useFloatingNav`).
 */
export function tabRowTitleWidth({ inTabBar, side, gutter, accessibilitySize }: {
  inTabBar: boolean; side: number; gutter: number; accessibilitySize: boolean;
}): number | null {
  if (!inTabBar || accessibilitySize) return null;
  const room = Math.floor(side - gutter - tabRowClearance);
  return room >= minTabRowTitle && room >= tabRowButtonsWidth ? room : null;
}
