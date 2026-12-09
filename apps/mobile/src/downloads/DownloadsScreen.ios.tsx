import { useRouter } from 'expo-router';
import { AccountPagesSheet } from '../account/AccountPages';
import { closeSheet } from '../closeSheet';
import { DownloadsPage } from './DownloadsPage';

/** Downloads opened as a sheet of its own, from Library (the account sheet pushes the same page inside itself). */
export function DownloadsScreen() {
  const router = useRouter();
  return <AccountPagesSheet><DownloadsPage onClose={() => closeSheet(router)} /></AccountPagesSheet>;
}
