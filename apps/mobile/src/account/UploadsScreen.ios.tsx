import { useRouter } from 'expo-router';
import { closeSheet } from '../closeSheet';
import { AccountPagesSheet } from './AccountPages';
import { UploadsPage } from './UploadsPage';

/** Your Uploads opened as a sheet of its own (the account sheet pushes the same page inside itself). */
export function UploadsScreen() {
  const router = useRouter();
  return <AccountPagesSheet><UploadsPage onClose={() => closeSheet(router)} /></AccountPagesSheet>;
}
