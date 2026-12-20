import { Pressable, StyleSheet, View } from 'react-native';
import { materialGalleryEnabled } from '../dev/gallery';
import { Text, gutter, haptics, list, shape, state as stateLayer, useM3Colors, withAlpha } from '../material';
import { useMenuSheet } from '../MenuSheet';
import { SheetFrame, SheetInfo, SheetNote, SheetRow, SheetRows } from '../SheetUI';
import { Icon } from '../ui';
import { displayAddress, serverVersion } from './address';
import { unsavedSignIn } from './AccountProvider';
import { appLine, useAccountSheet, useListeningNow } from './accountSheetModel';
import { protocolNames, type Server } from './server';
import { accountTitle } from './storageUsage';
import { useShowsUploads } from './uploads';

/**
 * The account sheet on Android, after Google's account switcher: the account in use in a card
 * with its server, the other accounts saved on this phone under it to switch to in one tap, then
 * the app's own places (Settings, Downloads, Your uploads, Sign in a device), Sign out in the error
 * colour, who is listening now, and the app's version.
 */
export function AccountSheet() {
  const sheet = useAccountSheet();
  const { router, state, unsaved, others, kept, keptLine } = sheet;
  const external = state.status === 'signedIn' ? state.server.external : undefined;
  const isExternal = Boolean(external);
  const showRatings = !isExternal || external?.kind === 'subsonic' || external?.kind === 'plex';
  const canDownload = !external || external.canDownload;
  const showUploads = useShowsUploads(!isExternal);
  const accountMenu = useMenuSheet();
  const colors = useM3Colors();
  if (state.status !== 'signedIn') return null;
  const { server, user } = state;
  const name = user.displayName ?? user.username;
  const roleOrProtocol = external ? protocolNames[external.kind] : user.role === 'admin' ? 'Admin' : 'Member';
  const libraryName = external?.libraryId ? external.libraries?.find(item => item.id === external.libraryId)?.name : undefined;
  const serverTitle = libraryName ? `${server.name} · ${libraryName}` : server.name;

  return (
    <>
      <SheetFrame title="Account" onClose={sheet.close}>
        <View style={[styles.card, { backgroundColor: colors.surfaceContainerHigh }]}>
          <View style={styles.current} accessible
            accessibilityLabel={`${name}, ${roleOrProtocol}, on ${serverTitle}, ${displayAddress(server.url)}`}>
            <Avatar name={name} size={56} />
            <View style={styles.flex}>
              <Text variant="titleLargeEmphasized" numberOfLines={1}>{name}</Text>
              <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={1}>
                {[user.displayName && user.username, roleOrProtocol].filter(Boolean).join(' · ')}
              </Text>
            </View>
          </View>
          <View style={[styles.server, { backgroundColor: colors.surfaceContainerHighest }]} accessible={false}>
            <Icon name="server.rack" size={20} color={colors.onSurfaceVariant} />
            <View style={styles.flex}>
              <Text variant="labelLarge" numberOfLines={1}>{serverTitle}</Text>
              <Text variant="bodySmall" color={colors.onSurfaceVariant} numberOfLines={1} ellipsizeMode="middle">{displayAddress(server.url)}</Text>
            </View>
          </View>
          {unsaved && <SheetNote error>{unsavedSignIn}</SheetNote>}
          {/* The other accounts saved on this phone, to open without signing in again; hold to remove. */}
          {others.map(account => {
            const title = accountTitle(account);
            const subtitle = account.signedIn ? serverSummary(account.server) : `${serverSummary(account.server)} · Signed out`;
            return <SwitcherRow key={account.key} title={title} subtitle={subtitle} avatar={title}
              onPress={sheet.switchTo(account.key)}
              onLongPress={() => {
                haptics.longPress();
                accountMenu.open(title, [{
                  title: 'Remove account',
                  icon: 'person.crop.circle.badge.minus',
                  destructive: true,
                  onPress: () => sheet.removeAccount(account),
                }], subtitle);
              }} />;
          })}
          <SwitcherRow title="Add account" subtitle="Another server, or someone else on this one" icon="person.crop.circle.badge.plus"
            onPress={sheet.addAccount} />
        </View>
        <SheetRows>
          {/*
            Full pages take the sheet's place, as Google's account menus hand over to Settings: back
            from them returns to the app (following the finger), not to this sheet. Sign in a device is a
            sheet of its own that takes this one's place rather than stacking on it.
          */}
          <SheetRow title="Settings" subtitle={!isExternal ? 'Playback, library, account' : showRatings ? 'Playback, library, storage' : 'Playback, storage'} icon="gearshape"
            onPress={() => router.replace('/settings')} />
          {(canDownload || sheet.kept) && <SheetRow title="Downloads" subtitle={kept ? keptLine : 'Music kept on this device'} icon="arrow.down.circle"
            onPress={() => router.replace('/downloads')} />}
          {showUploads && <SheetRow title="Your uploads" subtitle="Manage the music you uploaded to this server" icon="icloud.and.arrow.up"
            onPress={() => router.replace('/your-uploads')} />}
          {!isExternal && <SheetRow title="Sign in a device…" subtitle="Approve a code from an Apple TV, Apple Watch or speaker" icon="appletv"
            onPress={() => router.replace('/pair')} />}
          {__DEV__ && <SheetRow title="Engine test bench" subtitle="Development builds only" icon="waveform"
            onPress={() => router.push('/dev/engine')} />}
          {materialGalleryEnabled && <SheetRow title="Material gallery" subtitle="Android components and tokens" icon="square.grid.2x2"
            onPress={() => router.push('/dev/material')} />}
        </SheetRows>
        <SheetRows>
          <SheetRow title="Sign out" icon="rectangle.portrait.and.arrow.right" destructive onPress={sheet.confirmSignOut} />
        </SheetRows>
        {!isExternal && <ListeningNow />}
        <SheetNote mark>{versionNote(server)}</SheetNote>
      </SheetFrame>
      {accountMenu.sheet}
    </>
  );
}

/** Server name with protocol and selected library for external servers, for the switcher. */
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
  if (!server.external) return `${appLine()}\nServer ${serverVersion(server.version).toLowerCase()}`;
  const label = protocolNames[server.external.kind];
  const version = server.version.trim();
  return version ? `${appLine()}\n${label} ${serverVersion(version).toLowerCase()}` : `${appLine()}\n${label}`;
}

/** A person's initial in a `primaryContainer` circle, as Google's account avatars without a photo. */
function Avatar({ name, size }: { name: string; size: number }) {
  const colors = useM3Colors();
  return <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2, backgroundColor: colors.primaryContainer }]}>
    <Text variant={size > 40 ? 'headlineSmall' : 'titleMedium'} color={colors.onPrimaryContainer} maxFontSizeMultiplier={1}>
      {Array.from(name.trim())[0]?.toUpperCase() ?? '?'}
    </Text>
  </View>;
}

/** A row of the switcher: another account (its avatar) or Add account (an icon). */
function SwitcherRow({ title, subtitle, avatar, icon, onPress, onLongPress }: {
  title: string; subtitle: string; avatar?: string; icon?: string; onPress: () => void; onLongPress?: () => void;
}) {
  const colors = useM3Colors();
  return <Pressable accessibilityRole="button" onPress={onPress} onLongPress={onLongPress} style={styles.switcherRow}
    android_ripple={{ color: withAlpha(colors.onSurface, stateLayer.pressed), foreground: true }}>
    {avatar ? <Avatar name={avatar} size={list.avatar} /> : <View style={[styles.avatar, styles.addIcon]}>
      <Icon name={icon ?? 'person.crop.circle'} size={24} color={colors.onSurfaceVariant} />
    </View>}
    <View style={styles.flex}>
      <Text variant="bodyLarge" numberOfLines={1}>{title}</Text>
      <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={2}>{subtitle}</Text>
    </View>
  </Pressable>;
}

function ListeningNow() {
  const items = useListeningNow();
  if (!items.length) return null;
  return <SheetRows title="Listening now">
    {items.map(({ username, displayName, track, albumTitle }) => <SheetInfo key={username} icon="headphones"
      title={displayName ?? username} subtitle={[track.title, track.artistCredit, albumTitle].filter(Boolean).join(' · ')} />)}
  </SheetRows>;
}

const styles = StyleSheet.create({
  card: { borderRadius: shape.extraLarge, paddingVertical: 8, overflow: 'hidden' },
  current: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: gutter, paddingVertical: 12 },
  server: { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: gutter, marginBottom: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: shape.medium },
  flex: { flex: 1, gap: 2 },
  avatar: { alignItems: 'center', justifyContent: 'center' },
  addIcon: { width: list.avatar, height: list.avatar },
  switcherRow: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: list.height.two, paddingHorizontal: gutter, paddingVertical: 8 },
});
