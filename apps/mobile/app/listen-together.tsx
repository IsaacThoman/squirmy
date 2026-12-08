import { ListenTogetherSheet } from '../src/ListenTogetherSheet';
import { SheetScheme } from '../src/SheetUI';

/** In the scheme of what opened it: Now Playing's cover while the player is open. */
export default function ListenTogetherRoute() {
  return <SheetScheme><ListenTogetherSheet /></SheetScheme>;
}
export { SheetError as ErrorBoundary } from '../src/ScreenError';
