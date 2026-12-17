import type { ReactNode } from 'react';
import { DownloadsPage } from '../downloads/DownloadsPage';
import { SheetPage, SheetStack, useSheetNavigation } from '../SheetStack';
import { useAccount } from './AccountProvider';
import { DeleteAccountPage } from './DeleteAccountPage';
import { equalizerPage } from './EqualizerPage';
import { PairingSteps, pairingTitle } from './PairTvSheet';
import {
  AppearancePage, AudioFormatPage, CrossfadePage, LibrarySettingsPage, NormalizationPage, PasskeysPage, PrivacyPage,
  ScrobblingPage, SettingsPage, StoragePage, StreamingQualityPage, WatchPage,
} from './SettingsPage';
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
    case 'settings/audio-format': return <SquirmyOnly><AudioFormatPage /></SquirmyOnly>;
    case 'settings/streaming-quality': return <StreamingQualityPage />;
    case 'settings/normalization': return <NormalizationPage />;
    case 'settings/crossfade': return <CrossfadePage />;
    case 'settings/library': return <SquirmyOnly><LibrarySettingsPage /></SquirmyOnly>;
    case 'settings/appearance': return <AppearancePage />;
    case 'settings/privacy': return <SquirmyOnly><PrivacyPage /></SquirmyOnly>;
    case 'settings/scrobbling': return <SquirmyOnly><ScrobblingPage /></SquirmyOnly>;
    case 'settings/passkeys': return <SquirmyOnly><PasskeysPage /></SquirmyOnly>;
    case 'settings/storage': return <StoragePage />;
    case 'settings/watch': return <SquirmyOnly><WatchPage /></SquirmyOnly>;
    case 'delete-account': return <SquirmyOnly><DeleteAccountPage /></SquirmyOnly>;
    case 'downloads': return <DownloadsGate><DownloadsPage /></DownloadsGate>;
    case 'uploads': return <SquirmyOnly><UploadsPage /></SquirmyOnly>;
    case 'pair': return <SquirmyOnly><PairPage /></SquirmyOnly>;
  }
  if (page.startsWith('uploads/')) return <SquirmyOnly><UploadAlbumPage albumId={page.slice('uploads/'.length)} /></SquirmyOnly>;
  return equalizerPage(page);
}

/** A sheet whose first page is `children`, pushing the account pages. */
export function AccountPagesSheet({ children }: { children: ReactNode }) {
  return <SheetStack pages={accountPage}>{children}</SheetStack>;
}

/** Squirmy-only pages stay unmounted for external music servers so they never run Squirmy queries. */
function SquirmyOnly({ children }: { children: ReactNode }) {
  const { state } = useAccount();
  if (state.status !== 'signedIn' || state.server.external) return null;
  return children;
}

/** Revoked download permission still allows removal of songs already on this device. */
function DownloadsGate({ children }: { children: ReactNode }) {
  const { state } = useAccount();
  if (state.status !== 'signedIn') return null;
  return children;
}

/** Sign in a Device, pushed from the account sheet; approving goes back to it. */
function PairPage() {
  const { state } = useAccount();
  const { pop } = useSheetNavigation();
  if (state.status !== 'signedIn' || state.server.external) return null;
  return <SheetPage title={pairingTitle}>
    <PairingSteps account={state.user.displayName ?? state.user.username} onDone={pop} />
  </SheetPage>;
}
