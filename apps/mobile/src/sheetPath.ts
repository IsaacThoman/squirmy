/** SwiftUI removes the top value from the path before its slide back finishes. */
export type SheetPath = { path: string[]; leaving?: string };

type Change =
  | { type: 'push'; page: string }
  | { type: 'pop'; to?: string[] }
  | { type: 'disappear'; page: string };

export function changeSheetPath(state: SheetPath, change: Change): SheetPath {
  const { path } = state;
  switch (change.type) {
    case 'push':
      // A second tap before the row slides away must not register the same destination twice.
      return path.includes(change.page) ? state : { path: [...path, change.page] };
    case 'pop': {
      // Back can skip several levels through the back button's menu. Only the top page is visible.
      const to = change.to ?? path.slice(0, -1);
      if (to.length >= path.length || to.some((page, i) => page !== path[i])) return state;
      return { path: to, leaving: path.at(-1) };
    }
    case 'disappear':
      // A push covers a page too. Keep that page, including any edits, for the trip back.
      return state.leaving === change.page ? { path } : state;
  }
}
