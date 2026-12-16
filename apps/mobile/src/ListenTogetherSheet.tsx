import { queryKeys } from '@squirmy/contracts';
import { useQuery } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform, Share, View } from 'react-native';
import { useSignedInApi } from './account/AccountProvider';
import { closeSheet } from './closeSheet';
import { showAlert } from './dialog';
import { titleCase } from './dialogButtons';
import { announce } from './inlineFeedback';
import { useJam, usePlaybackState } from './playback';
import { guestCount, jamDescription, jamFailure, jamLibraryLabel, jamLibraryNote, useJamRun } from './player/jam';
import { SheetAction, SheetFrame, SheetInfo, SheetLoading, SheetNote, SheetPicture, SheetRow, SheetRows, SheetSwitch } from './SheetUI';
import { deviceNoun } from './thisDevice';

const ios = Platform.OS === 'ios';
const label = (text: string) => ios ? titleCase(text) : text;

export function ListenTogetherSheet() {
  const router = useRouter();
  // Opened from the device picker on Android, it took that sheet's place; back returns to it.
  const { from } = useLocalSearchParams<{ from?: string }>();
  const back = Platform.OS === 'android' && from === 'devices' ? () => router.replace('/devices') : undefined;
  const jam = useJam();
  const close = () => closeSheet(router);
  return (
    <SheetFrame title={label(jam ? 'Listening together' : 'Listen together')} onClose={close} onBack={back}>
      <JamContent onDone={close} canStart />
    </SheetFrame>
  );
}

// Keep the request alive when the session update arrives before the reply to End.
export function JamContent({ onDone, canStart }: { onDone: () => void; canStart?: boolean }) {
  const { jam, canJam, detached, connection } = usePlaybackState();
  const { busy, failure, failedRequest, run } = useJamRun();
  if (detached) return <SheetNote>{`This ${deviceNoun()} plays separately. Rejoin your other devices to listen together.`}</SheetNote>;
  if (!canJam) return <SheetNote>{connection === 'online'
    ? jamFailure('unsupported')
    : 'Connect to your server to listen together.'}</SheetNote>;
  if (!jam) return canStart ? <>
    <SheetNote>{jamDescription}</SheetNote>
    <SheetAction title={busy?.action === 'start' ? 'Starting…' : label('Start listening together')} disabled={busy !== null}
      onPress={() => void run({ action: 'start' })} />
    {failure && <SheetNote error>{failure}</SheetNote>}
  </> : <SheetNote>This listening session has ended.</SheetNote>;

  const remove = (userId: string, name: string) => showAlert(`Remove ${name}?`, 'They’ll disconnect and the link and QR code will change. Other guests stay connected.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Remove', style: 'destructive', onPress: () => void run({ action: 'remove', userId }) },
  ], { sheet: true });
  const rotate = () => showAlert('Create a new link?', 'The old link and QR code will stop working. Current guests stay connected.', [
    { text: 'Cancel', style: 'cancel' },
    { text: label('Create new link'), onPress: () => void run({ action: 'rotate' }) },
  ], { sheet: true });
  const end = () => showAlert('End this session?', 'Guests will disconnect and the link will stop working. Your playback and queue stay as they are.', [
    { text: 'Cancel', style: 'cancel' },
    { text: label('End session'), style: 'destructive', onPress: () => void run({ action: 'end' }, onDone) },
  ], { sheet: true });

  return <>
    {jam.allowLibraryEdits !== undefined && <>
      <SheetRows footer={jamLibraryNote(jam.allowLibraryEdits)}>
        <SheetSwitch label={jamLibraryLabel} value={jam.allowLibraryEdits} disabled={busy !== null}
          onChange={allowed => void run({ action: 'setLibraryEdits', allowed })} />
      </SheetRows>
      {failure && failedRequest?.action === 'setLibraryEdits' && failedRequest.allowed !== jam.allowLibraryEdits && <SheetNote error>{failure}</SheetNote>}
    </>}
    <JamLink key={jam.id} id={jam.id} />
    <SheetRows title={guestCount(jam)}>
      {jam.members.map(member => member.userId === jam.hostUserId
        ? <SheetInfo key={member.userId} icon="crown.fill" title={member.name} subtitle="Host" />
        : <SheetRow key={member.userId} title={member.name} icon="person.crop.circle.badge.minus" hint="Remove guest"
          busy={busy?.action === 'remove' && busy.userId === member.userId} onPress={() => remove(member.userId, member.name)} />)}
    </SheetRows>
    <SheetRows>
      <SheetRow title={label('New link')} icon="arrow.triangle.2.circlepath" busy={busy?.action === 'rotate'} onPress={rotate} />
      <SheetRow title={label('End session')} icon="stop.circle" destructive busy={busy?.action === 'end'} onPress={end} />
    </SheetRows>
    {failure && failedRequest?.action !== 'setLibraryEdits' && <SheetNote error>{failure}</SheetNote>}
  </>;
}

const codeSize = 208;

/** The host's link stays in memory only while shown. A new id resets the QR code and copy feedback together. */
function JamLink({ id }: { id: string }) {
  const api = useSignedInApi();
  const link = useQuery({ queryKey: queryKeys.jamLink(id), queryFn: () => api!.sessions.jamLink(), enabled: Boolean(api), retry: false, gcTime: 0 });
  const [copied, setCopied] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [codeFailed, setCodeFailed] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timeout = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(timeout);
  }, [copied]);

  if (!link.data) return link.isError ? <>
    <SheetNote error>Couldn’t load the link.</SheetNote>
    <SheetAction title={label('Try again')} onPress={() => void link.refetch()} />
  </> : <SheetLoading label="Loading QR code" />;

  const { url, qrCodeDataUrl } = link.data;
  const copy = async () => {
    setFailure(undefined);
    const ok = await Clipboard.setStringAsync(url).catch(() => false);
    setCopied(ok);
    if (ok) announce('Link copied');
    else setFailure('Couldn’t copy the link. Try sharing it instead.');
  };
  const share = async () => {
    setFailure(undefined);
    try {
      await Share.share(ios ? { url } : { message: url });
    } catch {
      setFailure('Couldn’t share the link. Try copying it instead.');
    }
  };
  const code = <View style={{ width: codeSize, height: codeSize, backgroundColor: 'white', borderRadius: 12, padding: 8 }}>
    <Image source={{ uri: qrCodeDataUrl }} cachePolicy="none" style={{ flex: 1 }} accessible accessibilityLabel="Scan to control playback"
      onError={() => setCodeFailed(true)} />
  </View>;
  return <>
    {codeFailed ? <SheetNote error>Couldn’t display the QR code. Share the link instead.</SheetNote> : <SheetPicture>{code}</SheetPicture>}
    <SheetRows footer={jamDescription}>
      <SheetRow title={copied ? 'Copied' : label('Copy link')} icon={copied ? 'checkmark' : 'doc.on.doc'} onPress={() => void copy()} />
      <SheetRow title={label('Share link')} icon="square.and.arrow.up" onPress={() => void share()} />
    </SheetRows>
    {failure && <SheetNote error>{failure}</SheetNote>}
  </>;
}
