import { Platform } from 'react-native';
import { SheetFrame, SheetInfo, SheetNote, SheetRow, SheetRows } from '../SheetUI';
import { displayAddress, serverVersion } from './address';
import { unsavedSignIn } from './AccountProvider';
import { appLine, useAccountSheet, useListeningNow } from './accountSheetModel';
import { accountTitle } from './storageUsage';
import { useShowsUploads } from './uploads';
import { materialGalleryEnabled } from '../dev/gallery';

/** The account sheet on iOS and the Apple TV (Android's is AccountSheet.android.tsx). */
export function AccountSheet() {
  const sheet = useAccountSheet();
  const { router, state, unsaved, others, kept, keptLine } = sheet;
  const showUploads = useShowsUploads(Platform.OS === 'ios');
  if (state.status !== 'signedIn') return null;
  const { server, user } = state;

  return (
    <SheetFrame title="Account" onClose={sheet.close}>
      <SheetInfo icon="person.crop.circle.fill" title={user.displayName ?? user.username}
        subtitle={[user.displayName && user.username, user.role === 'admin' ? 'Admin' : 'Member'].filter(Boolean).join(' · ')} />
      <SheetInfo icon="server.rack" title={server.name} subtitle={displayAddress(server.url)} address />
      {unsaved && <SheetNote error>{unsavedSignIn}</SheetNote>}
      {/* The other accounts saved on this phone, to open without signing in again. */}
      <SheetRows>
        {others.map(account => <SheetRow key={account.key} title={accountTitle(account)} icon="person.crop.circle"
          subtitle={account.signedIn ? account.server.name : `${account.server.name} · Signed out`}
          onPress={sheet.switchTo(account.key)} />)}
        <SheetRow title="Add Account" subtitle="Another server, or someone else on this one" icon="person.crop.circle.badge.plus"
          onPress={sheet.addAccount} />
      </SheetRows>
      <SheetRows>
        {/* Opened over this sheet, so closing them comes back here. */}
        <SheetRow title="Settings" subtitle="Volume, streaming quality, scrobbling" icon="gearshape" onPress={() => router.push('/settings')} />
        {Platform.OS === 'ios' && <SheetRow title="Sign in a Device…" subtitle="Approve a code from an Apple TV, Apple Watch or speaker"
          icon="appletv" onPress={() => router.push('/pair')} />}
        <SheetRow title="Downloads" subtitle={kept ? keptLine : 'Music kept on this device'} icon="arrow.down.circle"
          onPress={() => router.push('/downloads')} />
        {showUploads && <SheetRow title="Your Uploads" subtitle="Manage the music you uploaded to this server" icon="square.and.arrow.up"
          onPress={() => router.push('/your-uploads')} />}
        {__DEV__ && <SheetRow title="Engine test bench" subtitle="Development builds only" icon="waveform"
          onPress={() => router.push('/dev/engine')} />}
        {materialGalleryEnabled && <SheetRow title="Material gallery" subtitle="Android components and tokens" icon="square.grid.2x2"
          onPress={() => router.push('/dev/material')} />}
        <SheetRow title="Sign Out" icon="rectangle.portrait.and.arrow.right" destructive onPress={sheet.confirmSignOut} />
      </SheetRows>
      {Platform.OS === 'ios' && !Platform.isTV && <ListeningNow />}
      <SheetNote mark>{`${appLine()}\nServer ${serverVersion(server.version).toLowerCase()}`}</SheetNote>
    </SheetFrame>
  );
}

function ListeningNow() {
  const items = useListeningNow();
  if (!items.length) return null;
  return <SheetRows title="Listening now">
    {items.map(({ username, displayName, track, albumTitle }) => <SheetInfo key={username} icon="headphones"
      title={displayName ?? username} subtitle={[track.title, track.artistCredit, albumTitle].filter(Boolean).join(' · ')} />)}
  </SheetRows>;
}
