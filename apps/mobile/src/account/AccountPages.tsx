import type { ReactNode } from 'react';
import { DownloadsPage } from '../downloads/DownloadsPage';
import { SheetPage, SheetStack, useSheetNavigation } from '../SheetStack';
import { useAccount } from './AccountProvider';
import { DeleteAccountPage } from './DeleteAccountPage';
import { PairingSteps, pairingTitle } from './PairTvSheet';
import { AudioFormatPage, CrossfadePage, EqualizerPage, NormalizationPage, PasskeysPage, SettingsPage, StoragePage, WatchPage } from './SettingsPage';
import { UploadAlbumPage, UploadsPage } from './UploadsPage';

/*
 * iOS only: the pages the account sheet pushes inside itself (Settings, Downloads, Your Uploads,
 * Sign in a Device) and the pages those push in turn. A sheet opened on its own (Library's
 * Downloads, a link to Settings) is a stack of these too, so a page behaves the same wherever
 * it shows.
 */

/** The page pushed for `page`, a `SheetLink`'s value. */
export function accountPage(page: string): ReactNode {
  switch (page) {
    case 'settings': return <SettingsPage />;
    case 'settings/normalization': return <NormalizationPage />;
    case 'settings/audio-format': return <AudioFormatPage />;
    case 'settings/crossfade': return <CrossfadePage />;
    case 'settings/equalizer': return <EqualizerPage />;
    case 'settings/passkeys': return <PasskeysPage />;
    case 'settings/storage': return <StoragePage />;
    case 'settings/watch': return <WatchPage />;
    case 'delete-account': return <DeleteAccountPage />;
    case 'downloads': return <DownloadsPage />;
    case 'uploads': return <UploadsPage />;
    case 'pair': return <PairPage />;
  }
  if (page.startsWith('uploads/')) return <UploadAlbumPage albumId={page.slice('uploads/'.length)} />;
  return null;
}

/** A sheet whose first page is `children`, pushing the account pages. */
export function AccountPagesSheet({ children }: { children: ReactNode }) {
  return <SheetStack pages={accountPage}>{children}</SheetStack>;
}

/** Sign in a Device, pushed from the account sheet; approving goes back to it. */
function PairPage() {
  const { state } = useAccount();
  const { pop } = useSheetNavigation();
  if (state.status !== 'signedIn') return null;
  return <SheetPage title={pairingTitle}>
    <PairingSteps account={state.user.displayName ?? state.user.username} onDone={pop} />
  </SheetPage>;
}
