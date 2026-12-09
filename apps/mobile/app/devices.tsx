import { DevicePicker } from '../src/DevicePicker';
import { SheetScheme } from '../src/SheetUI';

/** In the scheme of what opened it: Now Playing's cover while the player is open. */
export default function DevicesRoute() {
  return <SheetScheme><DevicePicker /></SheetScheme>;
}
export { SheetError as ErrorBoundary } from '../src/ScreenError';
