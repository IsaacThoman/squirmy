import { useRouter } from 'expo-router';
import { closeSheet } from '../closeSheet';
import { AccountPagesSheet } from './AccountPages';
import { AudioFormatPage } from './SettingsPage';

/** Audio Format opened as a sheet of its own (a link to it); Settings pushes the same page inside its sheet. */
export function AudioFormatScreen() {
  const router = useRouter();
  return <AccountPagesSheet><AudioFormatPage onClose={() => closeSheet(router)} /></AccountPagesSheet>;
}
