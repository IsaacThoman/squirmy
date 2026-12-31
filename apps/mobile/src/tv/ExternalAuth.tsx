import type { PlexServerChoice } from '@squirmy/client-core';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useAccount, type LibraryChoice } from '../account/AccountProvider';
import { usePlexConnection, usePlexLinkCode, useQuickConnectCode } from '../account/useLinkCode';
import { AuthCard, Note } from './AuthCard';
import { Button } from './Button';
import { Focusable } from './Focusable';
import { useMenuKey } from './player/useMenuKey';
import { colors, type } from './theme';

type Back = { onBack: () => void };

/** Leave a library choice without signing in, including revoking an unused media server token. */
export function LibraryPicker({ choice, folders, onBack }: Back & { choice: LibraryChoice; folders?: boolean }) {
  const selected = useRef(false);
  useEffect(() => () => {
    if (!selected.current) choice.cancel();
  }, [choice]);
  const select = (id?: string) => {
    if (selected.current) return;
    selected.current = true;
    void choice.select(id);
  };
  const back = () => {
    // Back can win while the selected library's cache is being restored.
    if (selected.current) choice.cancel();
    onBack();
  };
  useMenuKey(true, back);
  return <AuthCard title="Music Library" message="Choose the music to browse on this Apple TV." compact>
    {folders && <Button label="All Music Folders" hasTVPreferredFocus onPress={() => select()} />}
    {choice.libraries.map((library, i) => <Button key={library.id} label={library.name}
      hasTVPreferredFocus={!folders && i === 0} onPress={() => select(library.id)} />)}
    <Button label="Back" onPress={back} />
  </AuthCard>;
}

function LinkCode({ title, code, message, error, onBack, onRetry }: Back & {
  title: string; code: string; message: string; error: string; onRetry: () => void;
}) {
  useMenuKey(true, onBack);
  return <AuthCard title={title} message={error || message}>
    {error ? <Button label="Get a New Code" prominent hasTVPreferredFocus onPress={onRetry} />
      : code ? <Text style={styles.code}>{code}</Text> : <ActivityIndicator color={colors.secondary} />}
    <Button label="Back" onPress={onBack} />
  </AuthCard>;
}

export function QuickConnect({ onBack, onRetry, onChoice }: Back & { onRetry: () => void; onChoice: (choice: LibraryChoice) => void }) {
  const { code, error } = useQuickConnectCode(onChoice);
  return <LinkCode title="Quick Connect" code={code} error={error} onBack={onBack} onRetry={onRetry}
    message="Open Quick Connect in Jellyfin on a device where you’re signed in. Enter this code to approve this Apple TV." />;
}

export function PlexLink({ onBack }: Back) {
  const [attempt, setAttempt] = useState(0);
  return <PlexApproval key={attempt} onBack={onBack} onRetry={() => setAttempt(n => n + 1)} />;
}

function PlexApproval({ onBack, onRetry }: Back & { onRetry: () => void }) {
  const [servers, setServers] = useState<PlexServerChoice[]>([]);
  const { code, error } = usePlexLinkCode(setServers);
  if (servers.length) return <PlexServers servers={servers} onBack={onBack} />;
  return <LinkCode title="Link with Plex" code={code} error={error} onBack={onBack} onRetry={onRetry}
    message="Go to plex.tv/link on your phone or computer and enter this code to approve Squirmy." />;
}

function PlexServers({ servers, onBack }: Back & { servers: PlexServerChoice[] }) {
  const { cancelLogin } = useAccount();
  const [libraries, setLibraries] = useState<LibraryChoice | null>(null);
  const { busy, error, choose, back } = usePlexConnection(setLibraries, onBack);
  useMenuKey(!libraries, back);
  if (libraries) return <LibraryPicker choice={libraries} onBack={() => { cancelLogin(); setLibraries(null); }} />;
  return <AuthCard title="Plex Media Server" compact message={busy ? 'Connecting…' : 'Choose an address reachable from your Apple TV. HTTPS keeps the connection private.'}>
    <Note text={error} error />
    {busy ? <ActivityIndicator color={colors.secondary} />
      : servers.map((server, i) => <Focusable key={server.url} accessibilityLabel={server.name + ', ' + server.url}
        accessibilityRole="button" hasTVPreferredFocus={i === 0} onPress={() => void choose(server)} scale={1.04}
        liftStyle={({ focused }) => [styles.server, focused && styles.focused]}>
        {({ focused }) => <View>
          <Text style={[type.bodyStrong, focused && styles.ink]}>{server.name}</Text>
          <Text style={[type.caption, focused && styles.ink]}>{server.url}</Text>
        </View>}
      </Focusable>)}
    <Button label={busy ? 'Cancel Connection' : 'Back'} hasTVPreferredFocus={busy} onPress={back} />
  </AuthCard>;
}

const styles = StyleSheet.create({
  code: { ...type.title1, textAlign: 'center', fontVariant: ['tabular-nums'], letterSpacing: 6, marginVertical: 24 },
  server: { paddingVertical: 20, paddingHorizontal: 40, borderRadius: 20, backgroundColor: colors.platter },
  focused: { backgroundColor: colors.focused },
  ink: { color: colors.onFocused },
});
