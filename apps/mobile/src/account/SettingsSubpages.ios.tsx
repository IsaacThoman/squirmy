import { useRouter } from 'expo-router';
import { closeSheet } from '../closeSheet';
import { AccountPagesSheet } from './AccountPages';
import { EqualizerPage } from './EqualizerPage';
import {
  CrossfadePage, LibrarySettingsPage, NormalizationPage, PasskeysPage, PrivacyPage, ScrobblingPage, StoragePage, StreamingQualityPage,
} from './SettingsPage';
import { useAccount } from './AccountProvider';

/*
 * iOS wrappers for the standalone settings subpage routes (Android pushes these routes from
 * SettingsScreen; iOS normally pushes the same pages inside the Settings sheet stack).
 * Every standalone root passes `onClose` so deep links and restored routes keep a close button.
 */

function useExternal(): boolean {
  const { state } = useAccount();
  return state.status === 'signedIn' && Boolean(state.server.external);
}

export function StreamingQualityScreen() {
  const router = useRouter();
  return <AccountPagesSheet><StreamingQualityPage onClose={() => closeSheet(router)} /></AccountPagesSheet>;
}

export function NormalizationScreen() {
  const router = useRouter();
  return <AccountPagesSheet><NormalizationPage onClose={() => closeSheet(router)} /></AccountPagesSheet>;
}

export function EqualizerScreen() {
  const router = useRouter();
  return <AccountPagesSheet><EqualizerPage onClose={() => closeSheet(router)} /></AccountPagesSheet>;
}

export function CrossfadeScreen() {
  const router = useRouter();
  return <AccountPagesSheet><CrossfadePage onClose={() => closeSheet(router)} /></AccountPagesSheet>;
}

export function LibrarySettingsScreen() {
  const router = useRouter();
  if (useExternal()) return null;
  return <AccountPagesSheet><LibrarySettingsPage onClose={() => closeSheet(router)} /></AccountPagesSheet>;
}

export function PrivacyScreen() {
  const router = useRouter();
  if (useExternal()) return null;
  return <AccountPagesSheet><PrivacyPage onClose={() => closeSheet(router)} /></AccountPagesSheet>;
}

export function ScrobblingScreen() {
  const router = useRouter();
  if (useExternal()) return null;
  return <AccountPagesSheet><ScrobblingPage onClose={() => closeSheet(router)} /></AccountPagesSheet>;
}

export function StorageScreen() {
  const router = useRouter();
  return <AccountPagesSheet><StoragePage onClose={() => closeSheet(router)} /></AccountPagesSheet>;
}

export function PasskeysScreen() {
  const router = useRouter();
  if (useExternal()) return null;
  return <AccountPagesSheet><PasskeysPage onClose={() => closeSheet(router)} /></AccountPagesSheet>;
}
