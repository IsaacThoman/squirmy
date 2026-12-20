import { Button, ConfirmationDialog, HStack, Section, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityElement, accessibilityLabel, background, clipShape, font, foregroundStyle, frame, lineLimit, minimumScaleFactor, truncationMode,
} from '@expo/ui/swift-ui/modifiers';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Platform } from 'react-native';
import { ActionMenu, type MenuEntry } from '../native/ActionMenu';
import { plainButton } from '../native/Controls';
import { SheetInfo, SheetNote, SheetRow, SheetRows } from '../SheetUI';
import { SheetLink, SheetPage, SheetRowLabel } from '../SheetStack';
import { useColors } from '../theme';
import { displayAddress, serverHost, serverVersion, shownServerVersion } from './address';
import { unsavedSignIn } from './AccountProvider';
import { AccountPagesSheet } from './AccountPages';
import { appLine, useAccountSheet, useListeningNow } from './accountSheetModel';
import { protocolNames, type Server } from './server';
import { accountTitle } from './storageUsage';
import { useShowsUploads } from './uploads';
import { materialGalleryEnabled } from '../dev/gallery';

/**
 * The account sheet on iOS (Android's is AccountSheet.android.tsx), as Apple's account sheets
 * are: a card with who and where, then the other accounts, then what the account has (Settings,
 * Downloads, Your Uploads, Sign in a Device), each pushed inside this sheet, so one close leaves
 * it. Sign Out asks from its own row.
 */
export function AccountSheet() {
  const colors = useColors();
  const sheet = useAccountSheet();
  const { router, state, unsaved, others, keptSongs } = sheet;
  const external = state.status === 'signedIn' ? state.server.external : undefined;
  const isExternal = Boolean(external);
  const canDownload = !external || external.canDownload;
  const showUploads = useShowsUploads(!isExternal);
  if (state.status !== 'signedIn') return null;
  const { server, user } = state;
  const name = user.displayName ?? user.username;

  return <AccountPagesSheet>
    <SheetPage title="Account" onClose={sheet.close}>
      <Section>
        <HStack spacing={14} modifiers={[accessibilityElement('combine')]}>
          <Text modifiers={[font({ textStyle: 'title2', weight: 'semibold' }), foregroundStyle('#FFFFFF'), frame({ width: 56, height: 56 }),
            background(colors.muted), clipShape('circle')]}>{initial(name)}</Text>
          <VStack alignment="leading" spacing={2}>
            <Text modifiers={[font({ textStyle: 'title3', weight: 'semibold' }), lineLimit(1)]}>{name}</Text>
            <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(colors.muted), lineLimit(1)]}>{serverSummary(server)}</Text>
            {/* On one line, shrunk then shortened in the middle: wrapped, SwiftUI hyphenates a host name. */}
            <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(colors.muted), lineLimit(1), minimumScaleFactor(0.7),
              truncationMode('middle')]}>{Platform.isTV ? displayAddress(server.url) : serverHost(server.url)}</Text>
          </VStack>
          <Spacer minLength={0} />
        </HStack>
      </Section>
      {unsaved && <SheetNote error>{unsavedSignIn}</SheetNote>}
      {/* The other accounts saved on this phone, to open without signing in again; hold to remove. */}
      <SheetRows>
        {others.map(account => <ActionMenu key={account.key} trigger="longPress" entries={accountMenu}
          onSelect={() => sheet.removeAccount(account)}
          anchor={<SheetRow title={accountTitle(account)} icon="person.crop.circle"
            subtitle={account.signedIn ? serverSummary(account.server) : `${serverSummary(account.server)} · Signed Out`}
            onPress={sheet.switchTo(account.key)} />} />)}
        <SheetRow title="Add Account" icon="person.crop.circle.badge.plus" onPress={sheet.addAccount} />
      </SheetRows>
      <Section>
        <SheetLink page="settings" title="Settings" icon="gearshape" />
        {(canDownload || sheet.kept) && <SheetLink page="downloads" title="Downloads" icon="arrow.down.circle" value={keptSongs} />}
        {showUploads && <SheetLink page="uploads" title="Your Uploads" icon="square.and.arrow.up" />}
        {!isExternal && <SheetLink page="pair" title="Sign In a Device" icon="appletv" />}
        {__DEV__ && <SheetRow title="Engine Test Bench" icon="waveform" onPress={() => router.push('/dev/engine')} />}
        {materialGalleryEnabled && <SheetRow title="Material Gallery" icon="square.grid.2x2" onPress={() => router.push('/dev/material')} />}
      </Section>
      <Section><SignOutRow prompt={sheet.signOutPrompt()} /></Section>
      {!Platform.isTV && !isExternal && <ListeningNow />}
      <SheetNote mark>{versionNote(server)}</SheetNote>
    </SheetPage>
  </AccountPagesSheet>;
}

const accountMenu: readonly MenuEntry[] = [
  { id: 'remove', title: 'Remove Account', icon: 'person.crop.circle.badge.minus', destructive: true },
];

/** Server name with protocol and selected library for external servers, for the card and switcher. */
function serverSummary(server: Server): string {
  const external = server.external;
  if (!external) return server.name;
  const protocol = protocolNames[external.kind];
  const library = external.libraryId ? external.libraries?.find(item => item.id === external.libraryId)?.name : undefined;
  return [
    server.name,
    server.name.toLowerCase() === protocol.toLowerCase() ? null : protocol,
    library,
  ].filter(Boolean).join(' · ');
}

function versionNote(server: Server): string {
  const formatVersion = Platform.isTV ? serverVersion : shownServerVersion;
  if (!server.external) return `${appLine()}\nServer ${formatVersion(server.version).toLowerCase()}`;
  const label = protocolNames[server.external.kind];
  const version = server.version.trim();
  return version ? `${appLine()}\n${label} ${formatVersion(version).toLowerCase()}` : `${appLine()}\n${label}`;
}

/** The first letter of a name, for its monogram. */
function initial(name: string): string {
  return [...name.trim()][0]?.toLocaleUpperCase() ?? '?';
}

/** Sign Out, which asks in a confirmation dialog that grows from the row (no Cancel: a tap outside cancels). */
function SignOutRow({ prompt }: { prompt: ReturnType<ReturnType<typeof useAccountSheet>['signOutPrompt']> }) {
  const [asking, setAsking] = useState(false);
  if (!prompt) return null;
  return <ConfirmationDialog title={prompt.title} titleVisibility="visible" isPresented={asking} onIsPresentedChange={setAsking}>
    <ConfirmationDialog.Trigger>
      <Button onPress={() => { void Haptics.selectionAsync(); setAsking(true); }} modifiers={[plainButton, accessibilityLabel('Sign Out')]}>
        <SheetRowLabel title="Sign Out" icon="rectangle.portrait.and.arrow.right" destructive />
      </Button>
    </ConfirmationDialog.Trigger>
    <ConfirmationDialog.Actions>
      <Button label="Sign Out" role="destructive" onPress={prompt.signOut} />
    </ConfirmationDialog.Actions>
    <ConfirmationDialog.Message>
      <Text>{prompt.message}</Text>
    </ConfirmationDialog.Message>
  </ConfirmationDialog>;
}

function ListeningNow() {
  const items = useListeningNow();
  if (!items.length) return null;
  return <SheetRows title="Listening Now">
    {items.map(({ username, displayName, track, albumTitle }) => <SheetInfo key={username} icon="headphones"
      title={displayName ?? username} subtitle={[track.title, track.artistCredit, albumTitle].filter(Boolean).join(' · ')} />)}
  </SheetRows>;
}
