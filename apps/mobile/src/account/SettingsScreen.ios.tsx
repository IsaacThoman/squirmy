import { useRouter } from 'expo-router';
import { closeSheet } from '../closeSheet';
import { AccountPagesSheet } from './AccountPages';
import { SettingsPage } from './SettingsPage';

/** Settings opened as a sheet of its own (the account sheet pushes the same page inside itself). */
export function SettingsScreen() {
  const router = useRouter();
  return <AccountPagesSheet><SettingsPage onClose={() => closeSheet(router)} /></AccountPagesSheet>;
}
