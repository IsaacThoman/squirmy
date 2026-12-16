import { useRouter } from 'expo-router';
import { closeSheet } from '../closeSheet';
import { useAccount } from './AccountProvider';
import { AccountPagesSheet } from './AccountPages';
import { AudioFormatPage } from './SettingsPage';

/** Audio Format opened as a sheet of its own (a link to it); Settings pushes the same page inside its sheet. */
export function AudioFormatScreen() {
  const router = useRouter();
  const { state } = useAccount();
  if (state.status === 'signedIn' && state.server.external) return null;
  return <AccountPagesSheet><AudioFormatPage onClose={() => closeSheet(router)} /></AccountPagesSheet>;
}
