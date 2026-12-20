/**
 * Links from the widgets and the Live Activity (`squirmy://album/<id>`, `squirmy://now-playing`,
 * `squirmy://downloads`, `squirmy://`). The router is told to leave them (`app/+native-intent.tsx`),
 * and `SystemSurfaces` follows them once the app is signed in. Plain logic, tested without React Native.
 */

export type WidgetPage = 'album' | 'artist' | 'playlist' | 'songs';

export type WidgetLink =
  | { kind: 'page'; page: WidgetPage; id: string }
  | { kind: 'downloads' }
  | { kind: 'nowPlaying' }
  | { kind: 'home' };

const pages = new Set<string>(['album', 'artist', 'playlist', 'songs']);
const anyScheme = /^[a-z][a-z0-9+.-]*:\/\//i;
const appScheme = /^squirmy(?:-[a-z0-9+.-]+)?:\/\//i;

/** The link's path, without the app scheme and surrounding slashes: `album/<id>`. */
function pathOf(url: string): string {
  return url.replace(appScheme, '').replace(/^\/+/, '').split(/[?#]/)[0]?.replace(/\/+$/, '') ?? '';
}

/** What a link from a widget opens; null for any other link. */
export function widgetLink(url: string): WidgetLink | null {
  const hasAppScheme = appScheme.test(url);
  if (!hasAppScheme && anyScheme.test(url)) return null;
  const path = pathOf(url);
  if (!path) return hasAppScheme ? { kind: 'home' } : null;
  if (path === 'now-playing') return { kind: 'nowPlaying' };
  if (path === 'downloads') return { kind: 'downloads' };
  const [page, id, ...rest] = path.split('/');
  if (!page || !id || rest.length || !pages.has(page)) return null;
  try {
    return { kind: 'page', page: page as WidgetPage, id: decodeURIComponent(id) };
  } catch {
    return null;
  }
}

/** The route for the router: none for a widget's link, which `SystemSurfaces` follows; any other link as it came. */
export function systemPath(url: string): string | null {
  return widgetLink(url) ? null : url;
}
