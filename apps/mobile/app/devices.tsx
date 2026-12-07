import { DeviceSheet } from '../src/SessionSheets';
import { SheetScheme } from '../src/SheetUI';

/** In the scheme of what opened it: Now Playing's cover while the player is open. */
export default function DevicesRoute() {
  return <SheetScheme><DeviceSheet /></SheetScheme>;
}
export { SheetError as ErrorBoundary } from '../src/ScreenError';
